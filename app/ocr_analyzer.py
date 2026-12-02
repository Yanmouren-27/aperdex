"""Local offline PP-OCRv4 text detection and recognition using ONNX Runtime CPU."""

from __future__ import annotations

import math
import os
import threading
from pathlib import Path
from typing import Any, Optional

import cv2
import numpy as np
from PIL import Image

from app.npu_engine import MODELS_DIR, _setup_runtime_dlls, resolve_model_path

DET_MODEL_NAME = "ocr_det_v4.onnx"
REC_MODEL_NAME = "ocr_rec_v4.onnx"

_DET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32)
_DET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32)
_MAX_DET_SIDE = 960
_DET_THRESH = 0.30
_DET_BOX_THRESH = 0.50
_DET_UNCLIP_RATIO = 1.5
_MAX_BOXES_PER_IMAGE = 48
_REC_IMG_H = 48
_REC_MAX_W = 640
_REC_BATCH_SIZE = 8
_REC_CONF_THRESH = 0.55
_MAX_OCR_CHARS = 2000


def _order_quad_points(pts: np.ndarray) -> np.ndarray:
    """Order 4 points consistently as [top-left, top-right, bottom-right, bottom-left]."""
    pts_f = pts.astype(np.float32)
    s = pts_f.sum(axis=1)
    diff = np.diff(pts_f, axis=1).ravel()
    ordered = np.zeros((4, 2), dtype=np.float32)
    ordered[0] = pts_f[int(np.argmin(s))]
    ordered[2] = pts_f[int(np.argmax(s))]
    ordered[1] = pts_f[int(np.argmin(diff))]
    ordered[3] = pts_f[int(np.argmax(diff))]
    return ordered


def _box_mean_score(prob_map: np.ndarray, box: np.ndarray) -> float:
    h, w = prob_map.shape[:2]
    xmin = max(0, min(w - 1, int(math.floor(float(box[:, 0].min())))))
    xmax = max(0, min(w - 1, int(math.ceil(float(box[:, 0].max())))))
    ymin = max(0, min(h - 1, int(math.floor(float(box[:, 1].min())))))
    ymax = max(0, min(h - 1, int(math.ceil(float(box[:, 1].max())))))
    if xmax <= xmin or ymax <= ymin:
        return 0.0
    mask = np.zeros((ymax - ymin + 1, xmax - xmin + 1), dtype=np.uint8)
    shifted = np.round(box).astype(np.int32)
    shifted[:, 0] -= xmin
    shifted[:, 1] -= ymin
    cv2.fillPoly(mask, [shifted], 1)
    region = prob_map[ymin : ymax + 1, xmin : xmax + 1]
    return float(cv2.mean(region, mask=mask)[0])


class LocalOcrAnalyzer:
    """Thread-safe offline OCR extractor for screenshots, receipts, slides, and signs."""

    def __init__(self, models_dir: Optional[Path] = None) -> None:
        if models_dir is None or Path(models_dir) == MODELS_DIR:
            self.det_path = resolve_model_path(DET_MODEL_NAME)
            self.rec_path = resolve_model_path(REC_MODEL_NAME)
            self.models_dir = self.det_path.parent
        else:
            self.models_dir = Path(models_dir)
            self.det_path = self.models_dir / DET_MODEL_NAME
            self.rec_path = self.models_dir / REC_MODEL_NAME
        self._lock = threading.Lock()
        self._det_sess: Any = None
        self._rec_sess: Any = None
        self._det_input_name = ""
        self._rec_input_name = ""
        self._charset: list[str] = []

    @property
    def available(self) -> bool:
        return self.det_path.exists() and self.rec_path.exists()

    def _ensure_sessions(self) -> bool:
        if self._det_sess is not None and self._rec_sess is not None:
            return True
        if not self.available:
            return False

        with self._lock:
            if self._det_sess is not None and self._rec_sess is not None:
                return True
            _setup_runtime_dlls()
            import onnxruntime as ort

            opts = ort.SessionOptions()
            opts.log_severity_level = 3
            opts.intra_op_num_threads = min(4, max(1, (os.cpu_count() or 4) // 2))

            det_sess = ort.InferenceSession(
                str(self.det_path), sess_options=opts, providers=["CPUExecutionProvider"]
            )
            rec_sess = ort.InferenceSession(
                str(self.rec_path), sess_options=opts, providers=["CPUExecutionProvider"]
            )

            meta = rec_sess.get_modelmeta().custom_metadata_map
            raw_chars = str(meta.get("character") or "")
            if raw_chars:
                char_lines = raw_chars.splitlines()
            else:
                keys_file = self.models_dir / "ppocr_keys_v1.txt"
                if not keys_file.exists():
                    raise FileNotFoundError(
                        f"Missing OCR character dictionary in {self.rec_path} or {keys_file}"
                    )
                char_lines = keys_file.read_text(encoding="utf-8").splitlines()

            self._charset = ["blank", *char_lines, " "]
            self._det_input_name = det_sess.get_inputs()[0].name
            self._rec_input_name = rec_sess.get_inputs()[0].name
            self._det_sess = det_sess
            self._rec_sess = rec_sess
            return True

    def _detect_boxes(self, img_bgr: np.ndarray) -> list[np.ndarray]:
        h, w = img_bgr.shape[:2]
        if h < 8 or w < 8:
            return []

        ratio = min(1.0, float(_MAX_DET_SIDE) / float(max(h, w)))
        det_h = max(32, int(round((h * ratio) / 32.0)) * 32)
        det_w = max(32, int(round((w * ratio) / 32.0)) * 32)
        resized = cv2.resize(img_bgr, (det_w, det_h), interpolation=cv2.INTER_LINEAR)

        x = (resized.astype(np.float32) / 255.0 - _DET_MEAN) / _DET_STD
        x = np.transpose(x, (2, 0, 1))[np.newaxis, ...].astype(np.float32)

        with self._lock:
            pred = self._det_sess.run(None, {self._det_input_name: x})[0][0, 0]

        bitmap = (pred > _DET_THRESH).astype(np.uint8)
        contours, _ = cv2.findContours(bitmap, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        scale_x = float(w) / float(det_w)
        scale_y = float(h) / float(det_h)

        boxes_with_pos: list[tuple[int, float, np.ndarray]] = []
        for cnt in contours:
            rect = cv2.minAreaRect(cnt)
            (cx, cy), (rw, rh), angle = rect
            if min(rw, rh) < 3.0:
                continue

            base_box = cv2.boxPoints(rect)
            if _box_mean_score(pred, base_box) < _DET_BOX_THRESH:
                continue

            area = rw * rh
            peri = 2.0 * (rw + rh)
            dist = (area * _DET_UNCLIP_RATIO) / max(peri, 1e-4)
            exp_rect = ((cx, cy), (rw + 2.0 * dist, rh + 2.0 * dist), angle)
            exp_box = cv2.boxPoints(exp_rect)

            exp_box[:, 0] = np.clip(exp_box[:, 0] * scale_x, 0.0, float(w))
            exp_box[:, 1] = np.clip(exp_box[:, 1] * scale_y, 0.0, float(h))
            ordered = _order_quad_points(exp_box)

            crop_w = int(
                round(
                    max(
                        float(np.linalg.norm(ordered[1] - ordered[0])),
                        float(np.linalg.norm(ordered[2] - ordered[3])),
                    )
                )
            )
            crop_h = int(
                round(
                    max(
                        float(np.linalg.norm(ordered[3] - ordered[0])),
                        float(np.linalg.norm(ordered[2] - ordered[1])),
                    )
                )
            )
            if crop_w < 4 or crop_h < 4:
                continue

            top_bucket = int(round(float(ordered[0, 1]) / 12.0))
            left_x = float(ordered[0, 0])
            boxes_with_pos.append((top_bucket, left_x, ordered))

        boxes_with_pos.sort(key=lambda item: (item[0], item[1]))
        return [item[2] for item in boxes_with_pos[:_MAX_BOXES_PER_IMAGE]]

    @staticmethod
    def _warp_crop(img_bgr: np.ndarray, box: np.ndarray) -> np.ndarray:
        crop_w = max(
            4,
            int(
                round(
                    max(
                        float(np.linalg.norm(box[1] - box[0])),
                        float(np.linalg.norm(box[2] - box[3])),
                    )
                )
            ),
        )
        crop_h = max(
            4,
            int(
                round(
                    max(
                        float(np.linalg.norm(box[3] - box[0])),
                        float(np.linalg.norm(box[2] - box[1])),
                    )
                )
            ),
        )
        dst = np.array(
            [[0, 0], [crop_w, 0], [crop_w, crop_h], [0, crop_h]],
            dtype=np.float32,
        )
        mat = cv2.getPerspectiveTransform(box.astype(np.float32), dst)
        crop = cv2.warpPerspective(
            img_bgr,
            mat,
            (crop_w, crop_h),
            borderMode=cv2.BORDER_REPLICATE,
            flags=cv2.INTER_CUBIC,
        )
        if crop_h / max(1.0, float(crop_w)) >= 1.5:
            crop = np.rot90(crop)
        return crop

    def _recognize_crops(self, crops: list[np.ndarray]) -> list[str]:
        lines_out: list[str] = []
        charset_len = len(self._charset)
        for start in range(0, len(crops), _REC_BATCH_SIZE):
            chunk = crops[start : start + _REC_BATCH_SIZE]
            norm_tensors: list[np.ndarray] = []
            max_w = 1
            for crop in chunk:
                ch, cw = crop.shape[:2]
                target_w = min(_REC_MAX_W, max(1, int(math.ceil(_REC_IMG_H * (cw / max(1, ch))))))
                resized = cv2.resize(crop, (target_w, _REC_IMG_H), interpolation=cv2.INTER_LINEAR)
                norm = (resized.astype(np.float32) / 255.0 - 0.5) / 0.5
                chw = np.transpose(norm, (2, 0, 1))
                norm_tensors.append(chw)
                if target_w > max_w:
                    max_w = target_w

            batch = np.zeros((len(norm_tensors), 3, _REC_IMG_H, max_w), dtype=np.float32)
            for idx, tensor in enumerate(norm_tensors):
                w_cur = tensor.shape[2]
                batch[idx, :, :, :w_cur] = tensor

            with self._lock:
                probs = self._rec_sess.run(None, {self._rec_input_name: batch})[0]

            pred_idxs = probs.argmax(axis=-1)
            pred_confs = probs.max(axis=-1)

            for b in range(len(chunk)):
                row_idx = pred_idxs[b]
                row_conf = pred_confs[b]
                chars: list[str] = []
                confs: list[float] = []
                prev_id = -1
                for step_i, cid_np in enumerate(row_idx):
                    cid = int(cid_np)
                    if cid > 0 and cid != prev_id and cid < charset_len:
                        chars.append(self._charset[cid])
                        confs.append(float(row_conf[step_i]))
                    prev_id = cid

                text = "".join(chars).strip()
                if text and confs and (sum(confs) / len(confs)) >= _REC_CONF_THRESH:
                    lines_out.append(text)
        return lines_out

    def extract_text(self, pil_img: Image.Image) -> str:
        """Detect and recognize visible Chinese/English text lines from a PIL image."""
        if not self._ensure_sessions():
            return ""
        rgb = pil_img if pil_img.mode == "RGB" else pil_img.convert("RGB")
        img_bgr = cv2.cvtColor(np.asarray(rgb, dtype=np.uint8), cv2.COLOR_RGB2BGR)
        boxes = self._detect_boxes(img_bgr)
        if not boxes:
            return ""
        crops = [self._warp_crop(img_bgr, b) for b in boxes]
        lines = self._recognize_crops(crops)
        joined = " ".join(" ".join(lines).split())
        return joined[:_MAX_OCR_CHARS]
