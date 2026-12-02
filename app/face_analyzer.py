"""Local face detection, 512-d ArcFace embedding, 106-pt blink detection, and clustering."""

from __future__ import annotations

import math
import threading
from pathlib import Path
from typing import Any, Optional

import cv2
import numpy as np
from PIL import Image

from app.npu_engine import (
    MODELS_DIR,
    _setup_runtime_dlls,
    coreml_provider_options,
    npu_artifacts_present,
    resolve_model_path,
    select_dml_adapter,
)
from app.npu_telemetry import NpuTelemetry
from app.quality_analyzer import BLINK_EAR_THRESHOLD

ARCFACE_DST5 = np.array(
    [
        [38.2946, 51.6963],
        [73.5318, 51.5014],
        [56.0252, 71.7366],
        [41.5493, 92.3655],
        [70.7299, 92.2041],
    ],
    dtype=np.float32,
)

FACE_ANALYSIS_MAX_EDGE = 480
AVATAR_SIZE = 160


def _rotated_eye_ar(eye_pts: np.ndarray) -> float:
    left_idx = int(np.argmin(eye_pts[:, 0]))
    right_idx = int(np.argmax(eye_pts[:, 0]))
    dx = float(eye_pts[right_idx, 0] - eye_pts[left_idx, 0])
    dy = float(eye_pts[right_idx, 1] - eye_pts[left_idx, 1])
    ang = math.atan2(dy, max(1e-4, dx))
    c, s = math.cos(-ang), math.sin(-ang)
    rot = eye_pts @ np.array([[c, -s], [s, c]], dtype=np.float32).T
    width = float(np.ptp(rot[:, 0]))
    height = float(np.ptp(rot[:, 1]))
    return height / max(1e-4, width)


def save_face_avatar(
    pil_img: Image.Image,
    bbox_norm: list[float] | tuple[float, float, float, float],
    dest_path: Path,
) -> None:
    """Save a crisp 160x160 head-and-shoulders WebP avatar from a normalized face box."""
    img = pil_img if pil_img.mode == "RGB" else pil_img.convert("RGB")
    w, h = img.size
    nx0, ny0, nx1, ny1 = bbox_norm
    fx, fy = nx0 * w, ny0 * h
    fw, fh = max(8.0, (nx1 - nx0) * w), max(8.0, (ny1 - ny0) * h)

    cx = fx + fw * 0.5
    cy = fy + fh * 0.46
    side = max(fw, fh) * 1.85
    half = side * 0.5

    x0 = max(0, int(round(cx - half)))
    y0 = max(0, int(round(cy - half)))
    x1 = min(w, int(round(cx + half)))
    y1 = min(h, int(round(cy + half)))

    # Keep crop square whenever possible by expanding the shorter side if near boundary.
    cw, ch = max(8, x1 - x0), max(8, y1 - y0)
    if cw != ch:
        target = min(w, h, max(cw, ch))
        x0 = max(0, min(w - target, int(round(cx - target * 0.5))))
        y0 = max(0, min(h - target, int(round(cy - target * 0.5))))
        x1 = x0 + target
        y1 = y0 + target

    crop = img.crop((x0, y0, x1, y1)).resize(
        (AVATAR_SIZE, AVATAR_SIZE), Image.Resampling.LANCZOS
    )
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest_path.with_suffix(".tmp.webp")
    crop.save(tmp, format="WEBP", quality=85, method=2)
    tmp.replace(dest_path)


class FaceAnalyzer:
    """Detects faces, computes 512-d ArcFace identity vectors, and checks blink state."""

    def __init__(
        self,
        models_dir: Optional[Path] = None,
        dml_device_id: Optional[int] = None,
        force_cpu: bool = False,
    ) -> None:
        if models_dir is None or Path(models_dir) == MODELS_DIR:
            det_path = resolve_model_path("face_det_yunet.onnx")
            rec_path = resolve_model_path("face_rec_arcface.onnx")
            lm_path = resolve_model_path("face_landmark_106.onnx")
        else:
            base = Path(models_dir)
            det_path = base / "face_det_yunet.onnx"
            rec_path = base / "face_rec_arcface.onnx"
            lm_path = base / "face_landmark_106.onnx"
        for req in (det_path, rec_path, lm_path):
            if not req.exists():
                raise FileNotFoundError(
                    f"Missing face model {req}; run scripts/download_aux_models.py first."
                )

        _setup_runtime_dlls()
        import onnxruntime as ort

        self._lock = threading.Lock()
        self.detector = cv2.FaceDetectorYN.create(
            str(det_path), "", (320, 320), 0.78, 0.35, 50
        )

        opts = ort.SessionOptions()
        opts.enable_mem_pattern = False
        opts.log_severity_level = 3

        rec_sess = None
        lm_sess = None
        if not force_cpu and "DmlExecutionProvider" in ort.get_available_providers():
            try:
                if dml_device_id is None:
                    has_npu = NpuTelemetry(cache_ttl_s=60.0).available and npu_artifacts_present()
                    dev_id = select_dml_adapter(ort, has_npu=has_npu).device_id
                else:
                    dev_id = dml_device_id
                dml_providers: list[Any] = [
                    ("DmlExecutionProvider", {"device_id": dev_id}),
                    "CPUExecutionProvider",
                ]
                rec_sess = ort.InferenceSession(
                    str(rec_path), sess_options=opts, providers=dml_providers
                )
                lm_sess = ort.InferenceSession(
                    str(lm_path), sess_options=opts, providers=dml_providers
                )
            except Exception:
                rec_sess = None
                lm_sess = None

        if (
            not force_cpu
            and (rec_sess is None or lm_sess is None)
            and "CoreMLExecutionProvider" in ort.get_available_providers()
        ):
            try:
                coreml_providers: list[Any] = [
                    ("CoreMLExecutionProvider", coreml_provider_options(static_shapes=True)),
                    "CPUExecutionProvider",
                ]
                rec_sess = ort.InferenceSession(
                    str(rec_path), sess_options=opts, providers=coreml_providers
                )
                lm_sess = ort.InferenceSession(
                    str(lm_path), sess_options=opts, providers=coreml_providers
                )
            except Exception:
                rec_sess = None
                lm_sess = None

        if rec_sess is None or lm_sess is None:
            cpu_providers = ["CPUExecutionProvider"]
            rec_sess = ort.InferenceSession(
                str(rec_path), sess_options=opts, providers=cpu_providers
            )
            lm_sess = ort.InferenceSession(
                str(lm_path), sess_options=opts, providers=cpu_providers
            )

        self.rec_sess = rec_sess
        self.rec_input = self.rec_sess.get_inputs()[0].name

        self.lm_sess = lm_sess
        self.lm_input = self.lm_sess.get_inputs()[0].name

    def _align_face_112(
        self, rgb: np.ndarray, kps5: np.ndarray, box: tuple[float, float, float, float]
    ) -> np.ndarray:
        M, _ = cv2.estimateAffinePartial2D(kps5, ARCFACE_DST5, method=cv2.LMEDS)
        if M is not None:
            aligned = cv2.warpAffine(
                rgb, M, (112, 112), flags=cv2.INTER_LINEAR, borderValue=0
            )
        else:
            fx, fy, fw, fh = box
            h, w = rgb.shape[:2]
            x0, y0 = max(0, int(fx)), max(0, int(fy))
            x1, y1 = min(w, int(fx + fw)), min(h, int(fy + fh))
            crop = rgb[y0:y1, x0:x1]
            aligned = cv2.resize(crop, (112, 112), interpolation=cv2.INTER_LINEAR)
        blob = np.transpose((aligned.astype(np.float32) - 127.5) / 127.5, (2, 0, 1))[None, ...]
        return np.ascontiguousarray(blob, dtype=np.float32)

    def _evaluate_blink(
        self, bgr: np.ndarray, face_row: np.ndarray
    ) -> tuple[bool, float]:
        fx, fy, fw, fh = [float(v) for v in face_row[:4]]
        score = float(face_row[14])
        if score < 0.86 or min(fw, fh) < 52.0:
            return False, 1.0

        eye1 = face_row[4:6]
        eye2 = face_row[6:8]
        nose = face_row[8:10]
        mouth1 = face_row[10:12]
        mouth2 = face_row[12:14]

        iod = float(np.linalg.norm(eye2 - eye1))
        if iod < 12.0:
            return False, 1.0
        roll = abs(
            math.degrees(math.atan2(float(eye2[1] - eye1[1]), max(1e-4, float(eye2[0] - eye1[0]))))
        )
        if roll > 28.0:
            return False, 1.0

        eye_mid = 0.5 * (eye1 + eye2)
        mouth_mid = 0.5 * (mouth1 + mouth2)
        if abs(float(nose[0] - eye_mid[0])) > 0.22 * iod:
            return False, 1.0

        # Reject extreme upward/downward head tilt so downward reading isn't misread as blinking.
        gaze_ratio = float(nose[1] - eye_mid[1]) / max(1.0, float(mouth_mid[1] - nose[1]))
        if gaze_ratio < 0.68 or gaze_ratio > 1.50:
            return False, 1.0

        cx, cy = fx + fw * 0.5, fy + fh * 0.5
        scale = 1.5 * max(fw, fh)
        M = np.array(
            [
                [192.0 / scale, 0.0, 96.0 - cx * 192.0 / scale],
                [0.0, 192.0 / scale, 96.0 - cy * 192.0 / scale],
            ],
            dtype=np.float32,
        )
        crop = cv2.warpAffine(bgr, M, (192, 192), flags=cv2.INTER_LINEAR, borderValue=0)
        blob = np.ascontiguousarray(
            np.transpose(crop.astype(np.float32), (2, 0, 1))[None, ...], dtype=np.float32
        )
        pred = self.lm_sess.run(None, {self.lm_input: blob})[0][0].reshape(-1, 2)
        pts = (pred + 1.0) * 96.0
        ar1 = _rotated_eye_ar(pts[33:43])
        ar2 = _rotated_eye_ar(pts[87:97])
        max_ear = max(ar1, ar2)
        return max_ear < BLINK_EAR_THRESHOLD, round(max_ear, 4)

    def detect_and_encode(self, pil_rgb: Image.Image) -> list[dict[str, Any]]:
        """Detect faces on a normalized image and extract embeddings, sharpness, and blink info."""
        img = pil_rgb if pil_rgb.mode == "RGB" else pil_rgb.convert("RGB")
        if max(img.size) > FACE_ANALYSIS_MAX_EDGE:
            img = img.copy()
            img.thumbnail(
                (FACE_ANALYSIS_MAX_EDGE, FACE_ANALYSIS_MAX_EDGE), Image.Resampling.BILINEAR
            )

        rgb = np.asarray(img, dtype=np.uint8)
        bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
        gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
        h, w = bgr.shape[:2]
        if h < 40 or w < 40:
            return []

        with self._lock:
            self.detector.setInputSize((w, h))
            _, raw_faces = self.detector.detect(bgr)
            if raw_faces is None or len(raw_faces) == 0:
                return []

            results: list[dict[str, Any]] = []
            for row in raw_faces:
                fx, fy, fw, fh = [float(v) for v in row[:4]]
                score = float(row[14])
                face_sz = min(fw, fh)
                if score < 0.78 or face_sz < 20.0:
                    continue

                x0, y0 = max(0, int(round(fx))), max(0, int(round(fy)))
                x1, y1 = min(w, int(round(fx + fw))), min(h, int(round(fy + fh)))
                if x1 - x0 < 12 or y1 - y0 < 12:
                    continue

                face_gray = gray[y0:y1, x0:x1]
                sharpness = float(np.var(cv2.Laplacian(face_gray, cv2.CV_32F, ksize=3)))
                face_luma = float(np.median(face_gray))

                kps5 = row[4:14].reshape(5, 2).astype(np.float32)
                blob = self._align_face_112(rgb, kps5, (fx, fy, fw, fh))
                vec = self.rec_sess.run(None, {self.rec_input: blob})[0][0].astype(np.float32)
                norm = float(np.linalg.norm(vec))
                if norm > 0:
                    vec = vec / norm

                is_blink, blink_ear = self._evaluate_blink(bgr, row)

                results.append(
                    {
                        "det_score": round(score, 4),
                        "bbox_norm": [
                            round(x0 / w, 4),
                            round(y0 / h, 4),
                            round(x1 / w, 4),
                            round(y1 / h, 4),
                        ],
                        "face_size_px": round(face_sz, 1),
                        "sharpness": round(sharpness, 2),
                        "face_luma": round(face_luma, 1),
                        "is_blink": bool(is_blink),
                        "blink_ear": float(blink_ear),
                        "embedding": vec,
                    }
                )
            return results


def cluster_face_embeddings(
    faces: list[dict[str, Any]],
    person_names: Optional[list[dict[str, Any]]] = None,
) -> list[dict[str, Any]]:
    """Cluster face embeddings into recurring people without single-link crowd chaining."""
    core_indices = [
        i
        for i, f in enumerate(faces)
        if float(f["det_score"]) >= 0.84
        and float(f["face_size_px"]) >= 28.0
        and float(f["sharpness"]) >= 18.0
    ]
    if not core_indices:
        return []

    core_embs = np.vstack([faces[i]["embedding"] for i in core_indices]).astype(np.float32)
    sim = core_embs @ core_embs.T
    n_core = len(core_indices)

    core_sigs = [faces[i]["dedup_sig"] for i in core_indices]
    degrees = [0] * n_core
    for r in range(n_core):
        adj_sigs = {
            core_sigs[c] for c in range(n_core) if r != c and float(sim[r, c]) >= 0.56
        }
        degrees[r] = len(adj_sigs)

    seed_order = sorted(
        range(n_core),
        key=lambda r: (
            degrees[r],
            float(faces[core_indices[r]]["det_score"])
            * min(float(faces[core_indices[r]]["face_size_px"]), 120.0),
        ),
        reverse=True,
    )

    assigned = [-1] * n_core
    raw_clusters: list[list[int]] = []

    for seed in seed_order:
        if assigned[seed] != -1:
            continue
        members = [r for r in range(n_core) if assigned[r] == -1 and float(sim[seed, r]) >= 0.50]
        if not members:
            members = [seed]
        centroid = np.mean(core_embs[members], axis=0)
        cnorm = float(np.linalg.norm(centroid))
        if cnorm > 0:
            centroid = centroid / cnorm

        # Refine cluster membership against centroid and release outliers back to pool.
        refined = [r for r in members if float(core_embs[r] @ centroid) >= 0.52]
        if seed not in refined:
            refined.append(seed)
        cid = len(raw_clusters)
        for r in refined:
            assigned[r] = cid
        raw_clusters.append(refined)

    # Compute cluster centroids & merge tight split components cleanly.
    merged_flags = [False] * len(raw_clusters)
    final_groups: list[list[int]] = []

    def _centroid(idxs: list[int]) -> np.ndarray:
        c = np.mean(core_embs[idxs], axis=0)
        n = float(np.linalg.norm(c))
        return c / n if n > 0 else c

    for i in range(len(raw_clusters)):
        if merged_flags[i]:
            continue
        cur = list(raw_clusters[i])
        merged_flags[i] = True
        changed = True
        while changed:
            changed = False
            c_cur = _centroid(cur)
            for j in range(i + 1, len(raw_clusters)):
                if merged_flags[j]:
                    continue
                other = raw_clusters[j]
                c_other = _centroid(other)
                if float(c_cur @ c_other) < 0.56:
                    continue
                pair_mean = float(np.mean(core_embs[cur] @ core_embs[other].T))
                if pair_mean >= 0.50:
                    cur.extend(other)
                    merged_flags[j] = True
                    changed = True
        final_groups.append(cur)

    # Convert core indices back to global face indices and attach qualified secondary faces.
    clusters_global: list[list[int]] = [[core_indices[r] for r in grp] for grp in final_groups]
    used_global = {gi for grp in clusters_global for gi in grp}

    centroids: list[np.ndarray] = []
    for grp in clusters_global:
        c = np.mean([faces[gi]["embedding"] for gi in grp], axis=0).astype(np.float32)
        n = float(np.linalg.norm(c))
        centroids.append(c / n if n > 0 else c)

    if centroids:
        centroid_mat = np.vstack(centroids).astype(np.float32)
        for gi, f in enumerate(faces):
            if gi in used_global:
                continue
            if float(f["det_score"]) < 0.78 or float(f["face_size_px"]) < 24.0:
                continue
            sims = centroid_mat @ f["embedding"]
            best_cid = int(np.argmax(sims))
            if float(sims[best_cid]) >= 0.50:
                clusters_global[best_cid].append(gi)
                used_global.add(gi)

    # Keep only clusters appearing across at least 2 distinct deduplicated photos.
    valid_clusters: list[dict[str, Any]] = []
    for grp in clusters_global:
        unique_sigs = {faces[gi]["dedup_sig"] for gi in grp}
        if len(unique_sigs) < 2:
            continue
        rep = np.mean([faces[gi]["embedding"] for gi in grp], axis=0).astype(np.float32)
        rn = float(np.linalg.norm(rep))
        if rn > 0:
            rep = rep / rn

        best_gi = max(
            grp,
            key=lambda gi: float(faces[gi]["det_score"])
            * (max(1.0, float(faces[gi]["face_size_px"])) ** 0.7)
            * (min(120.0, max(1.0, float(faces[gi]["sharpness"]))) ** 0.3),
        )
        valid_clusters.append(
            {
                "face_ids": [int(faces[gi]["face_id"]) for gi in grp],
                "photo_count": len(unique_sigs),
                "cover_face_id": int(faces[best_gi]["face_id"]),
                "rep_embedding": rep,
                "name": "",
            }
        )

    valid_clusters.sort(key=lambda c: c["photo_count"], reverse=True)

    # Preserve previously assigned user names using greedy similarity matching (>= 0.62).
    if person_names:
        candidates: list[tuple[float, int, int]] = []
        for ci, cl in enumerate(valid_clusters):
            for ni, pn in enumerate(person_names):
                nm = str(pn.get("name", "")).strip()
                if not nm:
                    continue
                sim_val = float(cl["rep_embedding"] @ pn["rep_embedding"])
                if sim_val >= 0.62:
                    candidates.append((sim_val, ci, ni))
        candidates.sort(reverse=True)
        matched_c: set[int] = set()
        matched_n: set[int] = set()
        for _, ci, ni in candidates:
            if ci in matched_c or ni in matched_n:
                continue
            valid_clusters[ci]["name"] = str(person_names[ni]["name"]).strip()
            matched_c.add(ci)
            matched_n.add(ni)

    return valid_clusters
