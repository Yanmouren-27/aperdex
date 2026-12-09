"""Chinese-CLIP vision & text inference engine with AMD NPU, DirectML, CoreML & CPU routing."""

from __future__ import annotations

import atexit
import functools
import json
import os
import platform
import re
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from multiprocessing.shared_memory import SharedMemory
from pathlib import Path
from typing import Any, Optional

import numpy as np
from PIL import Image
from tokenizers import Tokenizer

from app.npu_telemetry import NpuTelemetry, find_driver_store_dir
from app.search_query import build_query_prompts

ROOT_DIR = Path(__file__).resolve().parent.parent
# When the desktop shell runs a downloaded code update, the app code lives outside the
# installed bundle, so the bundled models folder is located through this variable.
BUNDLE_ROOT_DIR = Path(os.environ.get("APERDEX_BUNDLE_ROOT") or ROOT_DIR)
MODELS_DIR = BUNDLE_ROOT_DIR / "models"
DATA_DIR = Path(os.environ.get("APERDEX_DATA_DIR") or (ROOT_DIR / "data"))
USER_MODELS_DIR = DATA_DIR / "models"
NPU_CACHE_DIR = DATA_DIR / "npu_cache"


def resolve_model_path(filename: str) -> Path:
    """Resolve model artifact path, checking writable user models dir before bundled models."""
    user_candidate = USER_MODELS_DIR / filename
    if user_candidate.exists():
        return user_candidate
    bundled = MODELS_DIR / filename
    if bundled.exists():
        return bundled
    return user_candidate if os.environ.get("APERDEX_DATA_DIR", "").strip() else bundled


def writable_models_dir() -> Path:
    """Return writable directory for on-demand downloaded capability pack weights."""
    if os.environ.get("APERDEX_DATA_DIR", "").strip():
        return USER_MODELS_DIR
    return MODELS_DIR
NPU_PY = ROOT_DIR / ".npu-py313" / "python.exe"
XRT_PYXRT = ROOT_DIR / ".xrt-sdk" / "xrt" / "python" / "pyxrt.pyd"
NPU_WORKER_SCRIPT = Path(__file__).resolve().parent / "npu_xrt_worker.py"

_VISION_SLOT_BYTES = 197 * 768 * 4
_VISION_SLOT0_OFFSET = 0
_VISION_SLOT1_OFFSET = _VISION_SLOT_BYTES
_TEXT_IN_OFFSET = 2 * _VISION_SLOT_BYTES
_TEXT_IN_BYTES = 768 * 4
_EMBED_SLOT0_OFFSET = _TEXT_IN_OFFSET + _TEXT_IN_BYTES
_EMBED_SLOT_BYTES = 512 * 4
_EMBED_SLOT1_OFFSET = _EMBED_SLOT0_OFFSET + _EMBED_SLOT_BYTES
_SHM_TOTAL_BYTES = _EMBED_SLOT1_OFFSET + _EMBED_SLOT_BYTES
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)

MAX_TEXT_LEN = 52
CLIP_MEAN = np.array([0.48145466, 0.4578275, 0.40821073], dtype=np.float32).reshape(1, 1, 3)
CLIP_STD = np.array([0.26862954, 0.26130258, 0.27577711], dtype=np.float32).reshape(1, 1, 3)


def _setup_runtime_dlls() -> None:
    venv_site = ROOT_DIR / ".venv" / "Lib" / "site-packages"
    candidates = [
        venv_site / "onnxruntime" / "capi",
        venv_site / "waic_deps",
        venv_site / "flexmlrt" / "lib",
        venv_site / "flexml" / "flexml_extras" / "lib",
    ]
    try:
        candidates.insert(0, find_driver_store_dir())
    except FileNotFoundError:
        pass

    for folder in candidates:
        if folder.exists():
            os.environ["PATH"] = str(folder) + os.pathsep + os.environ.get("PATH", "")
            if hasattr(os, "add_dll_directory"):
                os.add_dll_directory(str(folder))


def preprocess_image(pil_img: Image.Image) -> np.ndarray:
    """Convert an RGB image to static [1, 3, 224, 224] float32 Chinese-CLIP input."""
    rgb = pil_img if pil_img.mode == "RGB" else pil_img.convert("RGB")
    resized = rgb.resize((224, 224), Image.Resampling.BICUBIC)
    arr = np.asarray(resized, dtype=np.float32) / 255.0
    norm = (arr - CLIP_MEAN) / CLIP_STD
    chw = np.transpose(norm, (2, 0, 1))[np.newaxis, ...]
    return np.ascontiguousarray(chw, dtype=np.float32)


@dataclass(frozen=True)
class DmlAdapter:
    device_id: int
    name: str
    vendor: str
    is_discrete: bool
    high_perf_index: int


def _clean_gpu_name(name: str) -> str:
    cleaned = re.sub(r"\((?:R|TM)\)", "", name or "", flags=re.IGNORECASE)
    return " ".join(cleaned.split()) or "DirectML 显卡"


def _infer_vendor(vendor_raw: str, desc: str) -> str:
    text = f"{vendor_raw} {desc}".lower()
    if "nvidia" in text or "geforce" in text or "rtx" in text or "gtx" in text or "quadro" in text:
        return "nvidia"
    if "intel" in text or "iris" in text or "uhd" in text or "arc " in text:
        return "intel"
    if "amd" in text or "advanced micro" in text or "radeon" in text:
        return "amd"
    return "other"


def _safe_int(value: Any, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def list_dml_adapters(ort_module: Any) -> list[DmlAdapter]:
    """List usable DirectML hardware GPUs, sorted from highest-perf to lowest-perf."""
    if not hasattr(ort_module, "get_ep_devices"):
        return []
    try:
        raw_devices = ort_module.get_ep_devices()
    except Exception:
        return []

    parsed: list[DmlAdapter] = []
    for dev in raw_devices:
        if getattr(dev, "ep_name", "") != "DmlExecutionProvider":
            continue
        device = getattr(dev, "device", None)
        meta = (getattr(device, "metadata", None) or {}) if device is not None else {}
        desc = str(meta.get("Description") or "").strip()
        desc_lower = desc.lower()
        if "basic render" in desc_lower or "microsoft basic" in desc_lower or "warp" in desc_lower:
            continue

        vendor_raw = str(getattr(device, "vendor", "") or "")
        vendor = _infer_vendor(vendor_raw, desc)
        clean_name = _clean_gpu_name(desc)

        disc_raw = meta.get("Discrete")
        if disc_raw is not None:
            is_discrete = str(disc_raw).strip() == "1"
        else:
            is_discrete = vendor == "nvidia"

        parsed.append(
            DmlAdapter(
                device_id=_safe_int(meta.get("DxgiAdapterNumber"), 0),
                name=clean_name,
                vendor=vendor,
                is_discrete=is_discrete,
                high_perf_index=_safe_int(meta.get("DxgiHighPerformanceIndex"), 999),
            )
        )

    parsed.sort(key=lambda a: (a.high_perf_index, a.device_id))
    deduped: list[DmlAdapter] = []
    seen: set[tuple[str, bool]] = set()
    for adapter in parsed:
        key = (adapter.name.lower(), adapter.is_discrete)
        if key not in seen:
            seen.add(key)
            deduped.append(adapter)
    return deduped


def npu_artifacts_present() -> bool:
    """Return True if compiled AMD Phoenix 12-core NPU worker & artifacts exist."""
    return all(
        p.exists()
        for p in (
            NPU_PY,
            XRT_PYXRT,
            NPU_WORKER_SCRIPT,
            MODELS_DIR / "phoenix_gemm_4c.xclbin",
            MODELS_DIR / "phoenix_gemm_4c_insts.bin",
            MODELS_DIR / "vision_backbone_npu2.onnx",
            MODELS_DIR / "text_backbone_npu.onnx",
            MODELS_DIR / "npu_blocks_weights.npz",
        )
    )


def select_dml_adapter(
    ort_module: Any,
    *,
    has_npu: bool = False,
    preference: Optional[str] = None,
) -> DmlAdapter:
    """Pick the best DirectML GPU adapter based on hardware layout and PHOTO_GPU_PREF."""
    adapters = list_dml_adapters(ort_module)
    if not adapters:
        return DmlAdapter(0, "DirectML 显卡", "other", False, 0)

    pref_raw = (
        preference if preference is not None else os.environ.get("PHOTO_GPU_PREF", "auto")
    ).strip()
    pref = pref_raw.lower()
    if pref.startswith("gpu:"):
        pref = pref[4:].strip()

    if pref and pref != "auto":
        if pref.isdigit():
            target_id = int(pref)
            for ad in adapters:
                if ad.device_id == target_id:
                    return ad
        exact = next((ad for ad in adapters if ad.name.lower() == pref), None)
        if exact is not None:
            return exact
        if pref in {"intel", "iris"}:
            return (
                next((ad for ad in adapters if ad.vendor == "intel" and not ad.is_discrete), None)
                or next((ad for ad in adapters if ad.vendor == "intel"), None)
                or next((ad for ad in adapters if not ad.is_discrete), None)
                or adapters[0]
            )
        if pref in {"amd", "radeon"}:
            return (
                next((ad for ad in adapters if ad.vendor == "amd" and not ad.is_discrete), None)
                or next((ad for ad in adapters if ad.vendor == "amd"), None)
                or next((ad for ad in adapters if not ad.is_discrete), None)
                or adapters[0]
            )
        if pref in {"integrated", "igpu", "power_save", "quiet"}:
            return next((ad for ad in adapters if not ad.is_discrete), adapters[0])
        if pref == "nvidia":
            return (
                next((ad for ad in adapters if ad.vendor == "nvidia" and ad.is_discrete), None)
                or next((ad for ad in adapters if ad.vendor == "nvidia"), None)
                or next((ad for ad in adapters if ad.is_discrete), None)
                or adapters[0]
            )
        if pref in {"discrete", "dgpu", "performance", "high"}:
            return next((ad for ad in adapters if ad.is_discrete), adapters[0])
        match = next((ad for ad in adapters if pref in ad.name.lower()), None)
        if match is not None:
            return match

    if has_npu:
        # Pair AMD NPU with the integrated GPU (e.g. Radeon 780M) so dGPU stays idle.
        return (
            next((ad for ad in adapters if ad.vendor == "amd" and not ad.is_discrete), None)
            or next((ad for ad in adapters if not ad.is_discrete), None)
            or adapters[0]
        )

    # Without NPU (e.g. Intel i7 + RTX 3060 + Iris Xe), prefer discrete GPU first, then iGPU.
    return (
        next((ad for ad in adapters if ad.vendor == "nvidia" and ad.is_discrete), None)
        or next((ad for ad in adapters if ad.is_discrete), None)
        or next((ad for ad in adapters if not ad.is_discrete), None)
        or adapters[0]
    )


@functools.lru_cache(maxsize=1)
def get_apple_chip_name() -> str:
    """Detect human-readable Apple chip name on macOS (e.g. 'Apple M2 Pro')."""
    if sys.platform == "darwin":
        try:
            proc = subprocess.run(
                ["sysctl", "-n", "machdep.cpu.brand_string"],
                capture_output=True,
                text=True,
                timeout=2,
            )
            brand = re.sub(r"\((?:R|TM)\)", "", proc.stdout or "", flags=re.IGNORECASE)
            brand = " ".join(brand.split())
            if brand:
                return brand
        except Exception:
            pass
    if platform.machine().lower() in {"arm64", "aarch64"}:
        return "Apple Silicon"
    return "macOS CoreML"


def coreml_provider_options(*, static_shapes: bool = True) -> dict[str, str]:
    """Build CoreML Execution Provider runtime options for ONNX Runtime on macOS."""
    return {
        "ModelFormat": "MLProgram",
        "MLComputeUnits": "ALL",
        "RequireStaticInputShapes": "1" if static_shapes else "0",
        "EnableOnSubgraphs": "0",
    }


def list_device_options(
    ort_module: Any = None, *, telemetry: Optional[NpuTelemetry] = None
) -> list[dict[str, Any]]:
    """Build user-friendly selectable device options for the current host."""
    if ort_module is None:
        _setup_runtime_dlls()
        import onnxruntime as ort_module

    tele = telemetry if telemetry is not None else NpuTelemetry(cache_ttl_s=60.0)
    has_npu = tele.available and npu_artifacts_present()
    available_eps = set(ort_module.get_available_providers())
    adapters = list_dml_adapters(ort_module) if "DmlExecutionProvider" in available_eps else []
    has_coreml = "CoreMLExecutionProvider" in available_eps
    apple_chip = get_apple_chip_name() if has_coreml else ""

    if has_npu:
        auto_desc = "优先启用 AMD 锐龙 NPU 协同加速"
    elif adapters:
        auto_gpu = select_dml_adapter(ort_module, has_npu=False, preference="auto")
        auto_desc = f"默认使用 {auto_gpu.name}"
    elif has_coreml:
        auto_desc = f"默认使用 {apple_chip} CoreML 加速"
    else:
        auto_desc = "使用处理器运行"

    options: list[dict[str, Any]] = [
        {"id": "auto", "label": "自动选择（推荐）", "desc": auto_desc}
    ]
    if has_npu:
        options.append(
            {
                "id": "npu",
                "label": "AMD 锐龙 NPU 硬件加速",
                "desc": "低功耗协同运行，不唤醒独立显卡",
            }
        )
    for ad in adapters:
        options.append(
            {
                "id": f"gpu:{ad.name}",
                "label": ad.name,
                "desc": "独立显卡 · 高速处理" if ad.is_discrete else "集成核显 · 安静省电",
            }
        )
    if has_coreml:
        options.append(
            {
                "id": "coreml",
                "label": f"{apple_chip} 硬件加速",
                "desc": "Apple 神经引擎与 GPU（CoreML）· 快速省电",
            }
        )
    options.append(
        {
            "id": "cpu",
            "label": "处理器模式",
            "desc": "兼容模式 · 仅使用处理器",
        }
    )
    return options


class _XrtNpuClient:
    """Zero-copy double-buffered SharedMemory bridge to the persistent NPU Phoenix worker."""

    def __init__(self) -> None:
        self.shm = SharedMemory(create=True, size=_SHM_TOTAL_BYTES)
        self.vision_slots = [
            np.ndarray((197, 768), dtype=np.float32, buffer=self.shm.buf, offset=off)
            for off in (_VISION_SLOT0_OFFSET, _VISION_SLOT1_OFFSET)
        ]
        self.text_in = np.ndarray(
            (768,), dtype=np.float32, buffer=self.shm.buf, offset=_TEXT_IN_OFFSET
        )
        self.embed_slots = [
            np.ndarray((512,), dtype=np.float32, buffer=self.shm.buf, offset=off)
            for off in (_EMBED_SLOT0_OFFSET, _EMBED_SLOT1_OFFSET)
        ]
        self.proc = subprocess.Popen(
            [str(NPU_PY), "-u", str(NPU_WORKER_SCRIPT), "--shm-name", self.shm.name],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            creationflags=_NO_WINDOW,
        )
        ready_line = self.proc.stdout.readline() if self.proc.stdout else ""
        if not ready_line:
            err = self.proc.stderr.read() if self.proc.stderr else ""
            self.close()
            raise RuntimeError(f"NPU worker failed to start: {err[:300]}")
        info = json.loads(ready_line)
        if info.get("status") != "ready":
            self.close()
            raise RuntimeError(f"Unexpected NPU worker handshake: {info}")
        self.worker_pid = int(info["pid"])
        self.npu_cols = int(info.get("cols", 1))
        self.npu_cores = int(info.get("cores", 4))
        self.subs_per_image = int(info.get("subs_per_image", 25))
        atexit.register(self.close)

    def _send_cmd(self, cmd: str) -> None:
        if self.proc.poll() is not None or self.proc.stdin is None or self.proc.stdout is None:
            raise RuntimeError("NPU worker exited unexpectedly")
        self.proc.stdin.write(f"{cmd}\n")
        self.proc.stdin.flush()

    def _recv_slot(self, slot: int, cmd: str) -> np.ndarray:
        if self.proc.stdout is None:
            raise RuntimeError("NPU worker stdout closed")
        line = self.proc.stdout.readline()
        if not line:
            raise RuntimeError("No response from NPU worker")
        resp = json.loads(line)
        if resp.get("status") != "ok":
            raise RuntimeError(f"NPU worker error ({cmd}): {resp.get('error')}")
        return np.array(self.embed_slots[slot], dtype=np.float32, copy=True)

    def send_vision_async(self, slot: int, hidden_197x768: np.ndarray) -> None:
        self.vision_slots[slot][:] = hidden_197x768.reshape(197, 768)
        self._send_cmd(f"VISION_HEAD {slot}")

    def recv_vision_async(self, slot: int) -> np.ndarray:
        return self._recv_slot(slot, f"VISION_HEAD {slot}")

    def run_vision_head(self, hidden_197x768: np.ndarray) -> np.ndarray:
        self.send_vision_async(0, hidden_197x768)
        return self.recv_vision_async(0)

    def run_text_proj(self, cls_768: np.ndarray) -> np.ndarray:
        self.text_in[:] = cls_768.reshape(768)
        self._send_cmd("TEXT_PROJ")
        return self._recv_slot(0, "TEXT_PROJ")

    def close(self) -> None:
        proc = getattr(self, "proc", None)
        if proc is not None and proc.poll() is None:
            try:
                if proc.stdin:
                    proc.stdin.write("SHUTDOWN\n")
                    proc.stdin.flush()
                proc.wait(timeout=2)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        shm = getattr(self, "shm", None)
        if shm is not None:
            try:
                shm.close()
            except Exception:
                pass
            try:
                shm.unlink()
            except Exception:
                pass
            self.shm = None


class NpuClipEngine:
    """Thread-safe Chinese-CLIP encoder supporting AMD NPU -> DirectML GPU -> CoreML -> CPU."""

    def __init__(self, device_pref: Optional[str] = None) -> None:
        _setup_runtime_dlls()
        import onnxruntime as ort

        if hasattr(ort, "set_default_logger_severity"):
            ort.set_default_logger_severity(3)

        self._ort = ort
        self.device_pref = (
            device_pref.strip()
            if device_pref is not None and device_pref.strip()
            else (os.environ.get("PHOTO_GPU_PREF", "auto").strip() or "auto")
        )
        self.telemetry = NpuTelemetry(cache_ttl_s=1.0)
        self._infer_lock = threading.Lock()
        self._bench_lock = threading.Lock()
        self._query_cache_lock = threading.Lock()
        self._query_cache: dict[str, np.ndarray] = {}
        self._npu_client: _XrtNpuClient | None = None
        self._cpu_vision_sess: Any = None
        self._default_vision_path = resolve_model_path("vision_encoder.onnx")
        self._bench_state: dict[str, Any] = {
            "running": False,
            "progress": 0.0,
            "processed": 0,
        }

        self._total_images = 0
        self._total_infer_ms = 0.0
        self.dml_device_id: Optional[int] = None
        self.npu_cols = 0
        self.npu_cores = 0
        self.npu_subs_per_image = 0
        self.active_device_name = "CPU"
        self.accel_mode = "cpu_fallback"
        self.accel_label = "处理器模式"

        vision_path = resolve_model_path("vision_encoder.onnx")
        text_path = resolve_model_path("text_encoder.onnx")
        tok_path = resolve_model_path("tokenizer.json")
        if not vision_path.exists() or not text_path.exists() or not tok_path.exists():
            raise FileNotFoundError(
                "Core search models are missing; download the core pack first."
            )

        self.tokenizer = Tokenizer.from_file(str(tok_path))
        self.pad_id = self.tokenizer.token_to_id("[PAD]")
        if self.pad_id is None:
            self.pad_id = 0

        self.text_sess = None
        self.vision_sess = self._create_vision_session(ort, vision_path, text_path)
        self.vision_input_name = self.vision_sess.get_inputs()[0].name

        if self.text_sess is None:
            txt_opts = ort.SessionOptions()
            txt_opts.log_severity_level = 3
            self.text_sess = ort.InferenceSession(
                str(text_path),
                sess_options=txt_opts,
                providers=["CPUExecutionProvider"],
            )

    def get_device_options(self) -> list[dict[str, Any]]:
        return list_device_options(self._ort, telemetry=self.telemetry)

    def _create_vision_session(
        self, ort: Any, default_vision_path: Path, default_text_path: Path
    ) -> Any:
        pref_lower = self.device_pref.lower()
        if pref_lower == "cpu":
            self.accel_mode = "cpu_fallback"
            self.accel_label = "处理器模式"
            self.active_device_name = "CPU"
            return ort.InferenceSession(
                str(default_vision_path), providers=["CPUExecutionProvider"]
            )

        available = ort.get_available_providers()
        # Path A: Real AMD NPU Phoenix (1-column IRON AIE2) + iGPU/CPU backbone hybrid.
        if pref_lower in {"auto", "npu"} and self.telemetry.available and npu_artifacts_present():
            client: _XrtNpuClient | None = None
            try:
                client = _XrtNpuClient()
                self.telemetry.set_tracked_pids({os.getpid(), client.worker_pid})

                if "DmlExecutionProvider" in available:
                    adapter = select_dml_adapter(ort, has_npu=True)
                    self.dml_device_id = adapter.device_id
                    v_opts = ort.SessionOptions()
                    v_opts.enable_mem_pattern = False
                    v_opts.log_severity_level = 3
                    v_providers: list[Any] = [
                        ("DmlExecutionProvider", {"device_id": adapter.device_id}),
                        "CPUExecutionProvider",
                    ]
                else:
                    v_opts = ort.SessionOptions()
                    v_opts.log_severity_level = 3
                    v_providers = ["CPUExecutionProvider"]

                v_sess = ort.InferenceSession(
                    str(MODELS_DIR / "vision_backbone_npu2.onnx"),
                    sess_options=v_opts,
                    providers=v_providers,
                )
                txt_opts = ort.SessionOptions()
                txt_opts.log_severity_level = 3
                t_sess = ort.InferenceSession(
                    str(MODELS_DIR / "text_backbone_npu.onnx"),
                    sess_options=txt_opts,
                    providers=["CPUExecutionProvider"],
                )

                dummy = np.zeros((1, 3, 224, 224), dtype=np.float32)
                hidden = v_sess.run(None, {v_sess.get_inputs()[0].name: dummy})[0]
                _ = client.run_vision_head(hidden[0])
                dummy_ids = np.zeros((1, MAX_TEXT_LEN), dtype=np.int64)
                dummy_mask = np.ones((1, MAX_TEXT_LEN), dtype=np.int64)
                t_hidden = t_sess.run(
                    None, {"input_ids": dummy_ids, "attention_mask": dummy_mask}
                )[0]
                _ = client.run_text_proj(t_hidden[0])

                snap = self.telemetry.snapshot(force=True)
                if snap.get("app_context_active") and snap.get("app_pid_submissions", 0) > 0:
                    self._npu_client = client
                    self.text_sess = t_sess
                    self.npu_cols = client.npu_cols
                    self.npu_cores = client.npu_cores
                    self.npu_subs_per_image = client.subs_per_image
                    self.accel_mode = "npu"
                    self.accel_label = f"AMD 锐龙 NPU 硬件加速（{self.npu_cores} 核并行）"
                    self.active_device_name = str(
                        snap.get("device_name") or "AMD Ryzen AI NPU"
                    )
                    return v_sess
                client.close()
                self.telemetry.set_tracked_pids({os.getpid()})
                self.dml_device_id = None
            except Exception:
                if client is not None:
                    client.close()
                self.telemetry.set_tracked_pids({os.getpid()})
                self.dml_device_id = None

        # Path B: Generic DirectML GPU (RTX 3060 / Intel Iris Xe / AMD Radeon).
        if "DmlExecutionProvider" in available:
            try:
                gpu_pref = (
                    self.device_pref[4:]
                    if pref_lower.startswith("gpu:")
                    else self.device_pref
                )
                if pref_lower == "npu":
                    gpu_pref = "auto"
                adapter = select_dml_adapter(
                    ort,
                    has_npu=(self.telemetry.available and npu_artifacts_present()),
                    preference=gpu_pref,
                )
                sess_opts = ort.SessionOptions()
                sess_opts.enable_mem_pattern = False
                sess_opts.log_severity_level = 3
                sess = ort.InferenceSession(
                    str(default_vision_path),
                    sess_options=sess_opts,
                    providers=[
                        ("DmlExecutionProvider", {"device_id": adapter.device_id}),
                        "CPUExecutionProvider",
                    ],
                )
                dummy = np.zeros((1, 3, 224, 224), dtype=np.float32)
                sess.run(None, {sess.get_inputs()[0].name: dummy})
                self.dml_device_id = adapter.device_id
                self.active_device_name = adapter.name
                self.accel_mode = "dml_gpu"
                self.accel_label = f"{adapter.name} 加速"
                return sess
            except Exception:
                self.dml_device_id = None

        # Path B2: Apple Silicon / macOS CoreML (Neural Engine + GPU).
        if (
            pref_lower in {"auto", "coreml", "apple", "metal", "mps"}
            and "CoreMLExecutionProvider" in available
        ):
            coreml_sess = None
            sess_opts = ort.SessionOptions()
            sess_opts.enable_mem_pattern = False
            sess_opts.log_severity_level = 3
            for ep_spec in (
                ("CoreMLExecutionProvider", coreml_provider_options(static_shapes=True)),
                "CoreMLExecutionProvider",
            ):
                try:
                    cand = ort.InferenceSession(
                        str(default_vision_path),
                        sess_options=sess_opts,
                        providers=[ep_spec, "CPUExecutionProvider"],
                    )
                    dummy = np.zeros((1, 3, 224, 224), dtype=np.float32)
                    cand.run(None, {cand.get_inputs()[0].name: dummy})
                    coreml_sess = cand
                    break
                except Exception:
                    coreml_sess = None
            if coreml_sess is not None:
                chip = get_apple_chip_name()
                self.active_device_name = chip
                self.accel_mode = "coreml"
                self.accel_label = f"{chip} 硬件加速"
                return coreml_sess

        # Path C: CPU fallback.
        self.accel_mode = "cpu_fallback"
        self.accel_label = "处理器模式"
        self.active_device_name = "CPU"
        return ort.InferenceSession(str(default_vision_path), providers=["CPUExecutionProvider"])

    def close(self) -> None:
        if self._npu_client is not None:
            self._npu_client.close()
            self._npu_client = None

    @property
    def avg_image_ms(self) -> float:
        if self._total_images == 0:
            return 0.0
        return round(self._total_infer_ms / self._total_images, 2)

    def get_benchmark_state(self) -> dict[str, Any]:
        with self._bench_lock:
            return dict(self._bench_state)

    @staticmethod
    def _l2_normalize(vec: np.ndarray) -> np.ndarray:
        arr = np.asarray(vec, dtype=np.float32)
        if not np.isfinite(arr).all():
            return arr
        norm = float(np.linalg.norm(arr))
        return (arr / norm) if norm > 1e-8 else arr

    @staticmethod
    def _is_valid_embedding(vec: np.ndarray) -> bool:
        arr = np.asarray(vec, dtype=np.float32)
        return arr.size > 0 and bool(np.isfinite(arr).all()) and float(np.linalg.norm(arr)) > 1e-6

    def _encode_tensor_cpu_fallback(self, tensor: np.ndarray) -> np.ndarray:
        """Fallback to CPU ONNX session if NPU/DirectML returns non-finite values."""
        if self._cpu_vision_sess is None:
            opts = self._ort.SessionOptions()
            opts.log_severity_level = 3
            self._cpu_vision_sess = self._ort.InferenceSession(
                str(self._default_vision_path),
                sess_options=opts,
                providers=["CPUExecutionProvider"],
            )
        inp_name = self._cpu_vision_sess.get_inputs()[0].name
        out = self._cpu_vision_sess.run(None, {inp_name: tensor})[0]
        return self._l2_normalize(out[0].astype(np.float32))

    def encode_tensor(self, tensor: np.ndarray) -> tuple[np.ndarray, float]:
        t0 = time.perf_counter()
        with self._infer_lock:
            out = self.vision_sess.run(None, {self.vision_input_name: tensor})[0]
            if self._npu_client is not None:
                vec = self._npu_client.run_vision_head(out[0])
            else:
                vec = out[0].astype(np.float32)
            normed = self._l2_normalize(vec)
            if not self._is_valid_embedding(normed):
                normed = self._encode_tensor_cpu_fallback(tensor)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self._total_images += 1
        self._total_infer_ms += elapsed_ms
        return normed, elapsed_ms

    def encode_tensors_batch(self, tensors: list[np.ndarray]) -> tuple[list[np.ndarray], float]:
        """Encode a batch using double-buffered iGPU/NPU pipelining when active."""
        if not tensors:
            return [], 0.0
        if self._npu_client is None or len(tensors) == 1:
            vecs: list[np.ndarray] = []
            total_ms = 0.0
            for t in tensors:
                v, ms = self.encode_tensor(t)
                vecs.append(v)
                total_ms += ms
            return vecs, total_ms

        t0 = time.perf_counter()
        results: list[np.ndarray] = []
        client = self._npu_client
        with self._infer_lock:
            first_hidden = self.vision_sess.run(
                None, {self.vision_input_name: tensors[0]}
            )[0]
            client.send_vision_async(0, first_hidden[0])
            in_flight_slot: Optional[int] = 0
            try:
                for idx in range(1, len(tensors)):
                    next_slot = idx % 2
                    hidden = self.vision_sess.run(
                        None, {self.vision_input_name: tensors[idx]}
                    )[0]
                    assert in_flight_slot is not None
                    vec = client.recv_vision_async(in_flight_slot)
                    normed = self._l2_normalize(vec)
                    if not self._is_valid_embedding(normed):
                        normed = self._encode_tensor_cpu_fallback(tensors[idx - 1])
                    results.append(normed)
                    client.send_vision_async(next_slot, hidden[0])
                    in_flight_slot = next_slot
            finally:
                if in_flight_slot is not None:
                    last_vec = client.recv_vision_async(in_flight_slot)
                    normed_last = self._l2_normalize(last_vec)
                    if not self._is_valid_embedding(normed_last):
                        normed_last = self._encode_tensor_cpu_fallback(tensors[-1])
                    results.append(normed_last)

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self._total_images += len(results)
        self._total_infer_ms += elapsed_ms
        return results, elapsed_ms

    def encode_image(self, pil_img: Image.Image) -> tuple[np.ndarray, float]:
        return self.encode_tensor(preprocess_image(pil_img))

    def encode_text(self, query: str) -> np.ndarray:
        enc = self.tokenizer.encode(query)
        ids = list(enc.ids[:MAX_TEXT_LEN])
        mask = [1] * len(ids)
        if len(ids) < MAX_TEXT_LEN:
            pad_len = MAX_TEXT_LEN - len(ids)
            ids.extend([int(self.pad_id)] * pad_len)
            mask.extend([0] * pad_len)

        id_arr = np.asarray([ids], dtype=np.int64)
        mask_arr = np.asarray([mask], dtype=np.int64)
        with self._infer_lock:
            out = self.text_sess.run(
                None,
                {"input_ids": id_arr, "attention_mask": mask_arr},
            )[0]
            if self._npu_client is not None:
                vec = self._npu_client.run_text_proj(out[0])
            else:
                vec = out[0].astype(np.float32)
        return self._l2_normalize(vec)

    def encode_query(self, query: str) -> np.ndarray:
        """Encode a search query via weighted prompt ensembling with LRU-style cache."""
        clean = " ".join(query.strip().split())
        prompts = build_query_prompts(clean)
        if not prompts:
            return self.encode_text(query)

        with self._query_cache_lock:
            cached = self._query_cache.get(clean)
            if cached is not None:
                return cached.copy()

        acc: Optional[np.ndarray] = None
        for prompt_text, weight in prompts:
            vec = self.encode_text(prompt_text)
            weighted = vec.astype(np.float32) * float(weight)
            acc = weighted if acc is None else (acc + weighted)

        assert acc is not None
        out = self._l2_normalize(acc.astype(np.float32))
        with self._query_cache_lock:
            if len(self._query_cache) >= 128:
                oldest = next(iter(self._query_cache))
                self._query_cache.pop(oldest, None)
            self._query_cache[clean] = out.copy()
        return out

    def run_npu_benchmark(self, seconds: float = 10.0) -> dict[str, Any]:
        """Run continuous pipelined vision inferences while measuring live hardware telemetry."""
        before = self.telemetry.snapshot(force=True)
        sub_before = int(before.get("app_pid_submissions", 0))
        synthetic = np.random.default_rng(7).standard_normal((1, 3, 224, 224)).astype(np.float32)

        with self._bench_lock:
            self._bench_state = {"running": True, "progress": 0.0, "processed": 0}

        t0 = time.perf_counter()
        processed = 0
        try:
            if self._npu_client is not None:
                client = self._npu_client
                with self._infer_lock:
                    first = self.vision_sess.run(None, {self.vision_input_name: synthetic})[0]
                    client.send_vision_async(0, first[0])
                    cur_slot: Optional[int] = 0
                    idx = 1
                    try:
                        while True:
                            elapsed = time.perf_counter() - t0
                            if elapsed >= seconds:
                                break
                            next_slot = idx % 2
                            hidden = self.vision_sess.run(
                                None, {self.vision_input_name: synthetic}
                            )[0]
                            assert cur_slot is not None
                            _ = client.recv_vision_async(cur_slot)
                            processed += 1
                            client.send_vision_async(next_slot, hidden[0])
                            cur_slot = next_slot
                            idx += 1
                            with self._bench_lock:
                                self._bench_state = {
                                    "running": True,
                                    "progress": min(1.0, elapsed / seconds),
                                    "processed": processed,
                                }
                    finally:
                        if cur_slot is not None:
                            _ = client.recv_vision_async(cur_slot)
                            processed += 1
            else:
                while True:
                    elapsed = time.perf_counter() - t0
                    if elapsed >= seconds:
                        break
                    with self._infer_lock:
                        self.vision_sess.run(None, {self.vision_input_name: synthetic})
                    processed += 1
                    with self._bench_lock:
                        self._bench_state = {
                            "running": True,
                            "progress": min(1.0, elapsed / seconds),
                            "processed": processed,
                        }
        finally:
            total_s = max(0.01, time.perf_counter() - t0)
            with self._bench_lock:
                self._bench_state = {"running": False, "progress": 1.0, "processed": processed}

        after = self.telemetry.snapshot(force=True)
        sub_after = int(after.get("app_pid_submissions", 0))
        return {
            "accel_mode": self.accel_mode,
            "accel_label": self.accel_label,
            "npu_cores": self.npu_cores,
            "images_processed": processed,
            "elapsed_s": round(total_s, 2),
            "imgs_per_sec": round(processed / total_s, 1),
            "avg_ms": round((total_s * 1000.0) / max(1, processed), 1),
            "npu_submissions_before": sub_before,
            "npu_submissions_after": sub_after,
            "npu_submissions_delta": max(0, sub_after - sub_before),
        }
