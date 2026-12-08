"""Optional offline subject cutout (background removal) via BiRefNet-Lite ONNX."""

from __future__ import annotations

import io
import os
import sys
import threading
from pathlib import Path

import numpy as np
from PIL import Image

from app.npu_engine import _setup_runtime_dlls

# MIT-licensed BiRefNet-Lite FP16 ONNX export on Hugging Face.
CUTOUT_REPO = "onnx-community/BiRefNet_lite-ONNX"
CUTOUT_REVISION = "de15b22ba131738a16dff04aab8bdf8dc32e3ac1"
CUTOUT_FILES = (
    (
        "cutout_birefnet_lite_fp16.onnx",
        "onnx/model_fp16.onnx",
        114538221,
        "d39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402",
    ),
)

_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 3, 1, 1)
_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 3, 1, 1)


def _select_cutout_providers() -> list[str]:
    try:
        import onnxruntime as ort

        avail = set(ort.get_available_providers())
    except Exception:
        return ["CPUExecutionProvider"]
    ordered: list[str] = []
    if sys.platform == "win32" and "DmlExecutionProvider" in avail:
        ordered.append("DmlExecutionProvider")
    elif sys.platform == "darwin" and "CoreMLExecutionProvider" in avail:
        ordered.append("CoreMLExecutionProvider")
    ordered.append("CPUExecutionProvider")
    return ordered


def _sigmoid(x: np.ndarray) -> np.ndarray:
    x_clip = np.clip(x.astype(np.float32, copy=False), -30.0, 30.0)
    return 1.0 / (1.0 + np.exp(-x_clip))


class CutoutEngine:
    """Lazy-loaded offline subject segmentation engine returning RGBA PNG bytes."""

    def __init__(self, model_path: Path) -> None:
        self.model_path = Path(model_path)
        self._lock = threading.Lock()
        self._closed = False
        self._session = None
        self._input_name = ""
        self._input_is_fp16 = False
        self._edge = 1024

    @staticmethod
    def prepare_tensor(
        image: Image.Image, edge: int = 1024, *, as_fp16: bool = False
    ) -> np.ndarray:
        rgb = image.convert("RGB").resize((edge, edge), Image.Resampling.BILINEAR)
        arr = np.asarray(rgb, dtype=np.float32) / 255.0
        nchw = np.transpose(arr, (2, 0, 1))[None, :, :, :]
        norm = (nchw - _MEAN) / _STD
        dtype = np.float16 if as_fp16 else np.float32
        return np.ascontiguousarray(norm.astype(dtype))

    @staticmethod
    def apply_mask_to_png(image: Image.Image, mask_logits: np.ndarray) -> bytes:
        arr = np.asarray(mask_logits, dtype=np.float32)
        while arr.ndim > 2:
            arr = arr[0]
        if float(arr.min()) < -0.05 or float(arr.max()) > 1.05:
            prob = _sigmoid(arr)
        else:
            prob = np.clip(arr, 0.0, 1.0)
        lo, hi = float(prob.min()), float(prob.max())
        if hi - lo > 1e-4:
            prob = (prob - lo) / (hi - lo)
        alpha_small = Image.fromarray(
            np.clip(np.round(prob * 255.0), 0, 255).astype(np.uint8), mode="L"
        )
        rgba = image.convert("RGBA")
        alpha = alpha_small.resize(rgba.size, Image.Resampling.LANCZOS)
        rgba.putalpha(alpha)
        buf = io.BytesIO()
        rgba.save(buf, format="PNG", optimize=True)
        return buf.getvalue()

    def _ensure_session(self) -> None:
        if self._session is not None:
            return
        _setup_runtime_dlls()
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.log_severity_level = 3
        options.intra_op_num_threads = min(6, max(1, (os.cpu_count() or 4) // 2))
        providers = _select_cutout_providers()
        try:
            session = ort.InferenceSession(
                str(self.model_path), sess_options=options, providers=providers
            )
        except Exception:
            session = ort.InferenceSession(
                str(self.model_path), sess_options=options, providers=["CPUExecutionProvider"]
            )
        inp = session.get_inputs()[0]
        self._input_name = inp.name
        self._input_is_fp16 = "float16" in str(inp.type).lower()
        shape = inp.shape
        if len(shape) == 4 and isinstance(shape[2], int) and shape[2] > 0:
            self._edge = int(shape[2])
        else:
            self._edge = 1024
        self._session = session

    def remove_background(self, image: Image.Image) -> bytes:
        with self._lock:
            if self._closed:
                raise RuntimeError("Cutout engine closed")
            self._ensure_session()
            tensor = self.prepare_tensor(
                image, self._edge, as_fp16=self._input_is_fp16
            )
            outputs = self._session.run(None, {self._input_name: tensor})
            raw_mask = outputs[-1]
        return self.apply_mask_to_png(image, raw_mask)

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._session = None
