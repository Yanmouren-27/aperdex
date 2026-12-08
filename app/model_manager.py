"""On-demand capability pack manager for lightweight installers & modular local models."""

from __future__ import annotations

import hashlib
import shutil
import threading
import urllib.request
import zipfile
from collections.abc import Callable
from pathlib import Path
from typing import Any, Optional

from app.anime_tagger import ANIME_FILES, ANIME_REPO, ANIME_REVISION, AnimeTagger
from app.cutout_engine import CUTOUT_FILES, CUTOUT_REPO, CUTOUT_REVISION, CutoutEngine
from app.npu_engine import MODELS_DIR, USER_MODELS_DIR, resolve_model_path, writable_models_dir

GITHUB_MODELS_TAG = "v1.4.0"
GITHUB_MODELS_BASE = f"https://github.com/Yanmouren-27/aperdex/releases/download/{GITHUB_MODELS_TAG}"

PACK_SPECS: dict[str, dict[str, Any]] = {
    "core": {
        "id": "core",
        "required": True,
        "size_mb": 719,
        "name_zh": "核心搜图与视频画面",
        "name_en": "Core Search & Video Scenes",
        "desc_zh": "本地自然语言搜图、以图找相似、相似分组及视频画面搜索（必需）。",
        "desc_en": "Offline text-to-photo search, similarity lookup, groups, and video search.",
        "files": ["vision_encoder.onnx", "text_encoder.onnx", "tokenizer.json"],
        "archive_urls": [
            f"{GITHUB_MODELS_BASE}/aperdex-core-models.zip",
            "https://github.com/Yanmouren-27/aperdex/releases/latest/download/aperdex-core-models.zip",
        ],
    },
    "faces": {
        "id": "faces",
        "required": False,
        "size_mb": 171,
        "name_zh": "人物面孔与合照图谱",
        "name_en": "People, Faces & Graph",
        "desc_zh": "自动人脸归类、按人物名搜图、疑似同一人合并及合照关系图谱（可选）。",
        "desc_en": "Local face clustering, named people search, merge suggestions, and graph.",
        "files": ["face_det_yunet.onnx", "face_rec_arcface.onnx", "face_landmark_106.onnx"],
        "downloads": [
            (
                "face_det_yunet.onnx",
                "opencv/face_detection_yunet",
                "face_detection_yunet_2023mar.onnx",
            ),
            ("face_rec_arcface.onnx", "immich-app/buffalo_l", "recognition/model.onnx"),
            ("face_landmark_106.onnx", "public-data/insightface", "models/buffalo_l/2d106det.onnx"),
        ],
    },
    "ocr": {
        "id": "ocr",
        "required": False,
        "size_mb": 16,
        "name_zh": "画面文字识别",
        "name_en": "In-Image Text Recognition",
        "desc_zh": "识别截图、票据、聊天记录与招牌里的中英文文字（可选，仅 16 MB）。",
        "desc_en": "Extracts Chinese and English text from screenshots, receipts, and signs.",
        "files": ["ocr_det_v4.onnx", "ocr_rec_v4.onnx"],
        "downloads": [
            ("ocr_det_v4.onnx", "SWHL/RapidOCR", "PP-OCRv4/ch_PP-OCRv4_det_infer.onnx"),
            ("ocr_rec_v4.onnx", "SWHL/RapidOCR", "PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx"),
        ],
    },
    "anime": {
        "id": "anime",
        "required": False,
        "size_mb": 379,
        "name_zh": "二次元图像识别",
        "name_en": "Anime & Illustration Search",
        "desc_zh": "离线识别发色、服饰、猫耳和部分角色，补强照片搜索。后台分析已有图库。",
        "desc_en": "Recognizes hair colors, outfits, ears, and some characters in illustrations. "
        "Analyzes existing photos locally after download.",
        "files": [entry[0] for entry in ANIME_FILES],
    },
    "cutout": {
        "id": "cutout",
        "required": False,
        "size_mb": 109,
        "name_zh": "一键离线抠图",
        "name_en": "Offline Subject Cutout",
        "desc_zh": "离线抠出人像、宠物、商品或插画主体，一键保存透明底图。",
        "desc_en": "Cleanly removes backgrounds offline for portraits, pets, objects, and art.",
        "files": [entry[0] for entry in CUTOUT_FILES],
    },
}


class ModelManager:
    """Inspect, download with progress, and remove optional local capability packs."""

    def __init__(self, target_dir: Optional[Path] = None) -> None:
        self._explicit_dir = Path(target_dir) if target_dir is not None else None
        self._lock = threading.Lock()
        self._state: dict[str, dict[str, Any]] = {
            pid: {"downloading": False, "progress_pct": 0.0, "error": ""}
            for pid in PACK_SPECS
        }

    def _dest_dir(self) -> Path:
        if self._explicit_dir is not None:
            return self._explicit_dir
        return writable_models_dir()

    def _find_file(self, filename: str) -> Path:
        if self._explicit_dir is not None:
            return self._explicit_dir / filename
        return resolve_model_path(filename)

    def is_pack_installed(self, pack_id: str) -> bool:
        spec = PACK_SPECS.get(pack_id)
        if not spec:
            return False
        if pack_id == "anime":
            try:
                return all(
                    self._find_file(name).stat().st_size == size
                    for name, _, size, _ in ANIME_FILES
                )
            except OSError:
                return False
        if pack_id == "cutout":
            try:
                return all(
                    self._find_file(name).stat().st_size == size
                    for name, _, size, _ in CUTOUT_FILES
                )
            except OSError:
                return False
        for fname in spec["files"]:
            p = self._find_file(fname)
            if not p.exists() or p.stat().st_size <= 0:
                return False
        return True

    def anime_tagger(self) -> Optional[AnimeTagger]:
        if not self.is_pack_installed("anime"):
            return None
        return AnimeTagger(*(self._find_file(entry[0]) for entry in ANIME_FILES))

    def cutout_engine(self) -> Optional[CutoutEngine]:
        if not self.is_pack_installed("cutout"):
            return None
        return CutoutEngine(self._find_file(CUTOUT_FILES[0][0]))

    def is_core_ready(self) -> bool:
        return self.is_pack_installed("core")

    def list_packs(self) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        with self._lock:
            snap = {k: dict(v) for k, v in self._state.items()}
        for pid, spec in PACK_SPECS.items():
            installed = self.is_pack_installed(pid)
            st = snap[pid]
            out.append(
                {
                    "id": pid,
                    "required": bool(spec["required"]),
                    "size_mb": int(spec["size_mb"]),
                    "name_zh": spec["name_zh"],
                    "name_en": spec["name_en"],
                    "desc_zh": spec["desc_zh"],
                    "desc_en": spec["desc_en"],
                    "installed": installed,
                    "downloading": bool(st["downloading"]),
                    "progress_pct": 100.0 if installed else float(st["progress_pct"]),
                    "error": st["error"],
                }
            )
        return out

    @staticmethod
    def _stream_download(
        urls: list[str], dest: Path, progress_cb: Callable[[float], None],
        *, expected_size: int = 0, expected_sha256: str = "",
    ) -> None:
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".tmp")
        last_err: Optional[Exception] = None
        for url in urls:
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "Aperdex/1.4"})
                with urllib.request.urlopen(req, timeout=30) as resp:
                    ctype = str(resp.headers.get("Content-Type") or "").lower()
                    if "text/html" in ctype:
                        raise ValueError(f"Unexpected HTML response ({ctype}) from {url}")
                    total = expected_size or int(resp.headers.get("Content-Length") or 0)
                    digest = hashlib.sha256() if expected_sha256 else None
                    done = 0
                    first_chunk = True
                    with open(tmp, "wb") as f:
                        while True:
                            chunk = resp.read(256 * 1024)
                            if not chunk:
                                break
                            if first_chunk:
                                first_chunk = False
                                head = chunk[:256].lstrip().lower()
                                if head.startswith((b"<!doctype html", b"<html")):
                                    raise ValueError(f"HTML error page returned from {url}")
                            done += len(chunk)
                            if expected_size and done > expected_size:
                                raise ValueError("Model asset exceeds the expected size")
                            f.write(chunk)
                            if digest is not None:
                                digest.update(chunk)
                            if total > 0:
                                progress_cb(min(0.99, done / total))
                if expected_size and done != expected_size:
                    raise ValueError("Model asset size does not match")
                if digest is not None and digest.hexdigest() != expected_sha256:
                    raise ValueError("Model asset checksum does not match")
                if tmp.exists() and (expected_size or tmp.stat().st_size > 10_000):
                    tmp.replace(dest)
                    return
                raise ValueError(f"Downloaded payload too small ({done} bytes)")
            except Exception as exc:
                last_err = exc
            finally:
                tmp.unlink(missing_ok=True)
        raise RuntimeError(f"Download failed ({last_err or 'network error'})")

    def _run_download(
        self, pack_id: str, on_complete: Optional[Callable[[str], None]] = None
    ) -> None:
        spec = PACK_SPECS[pack_id]
        dest_dir = self._dest_dir()
        dest_dir.mkdir(parents=True, exist_ok=True)

        def set_prog(pct: float) -> None:
            with self._lock:
                self._state[pack_id]["progress_pct"] = round(max(0.0, min(99.5, pct)), 1)

        try:
            if pack_id == "core":
                zip_dest = dest_dir / "aperdex-core-models.zip"
                try:
                    self._stream_download(
                        list(spec["archive_urls"]),
                        zip_dest,
                        lambda frac: set_prog(frac * 92.0),
                    )
                    set_prog(94.0)
                    with zipfile.ZipFile(zip_dest, "r") as zf:
                        for member in zf.namelist():
                            base = Path(member).name
                            if not base or member.endswith("/"):
                                continue
                            if base.endswith((".onnx", ".onnx.data", ".json")):
                                tmp = dest_dir / f"{base}.tmp"
                                with zf.open(member) as src, open(tmp, "wb") as dst:
                                    shutil.copyfileobj(src, dst)
                                tmp.replace(dest_dir / base)
                finally:
                    zip_dest.unlink(missing_ok=True)
            elif pack_id in ("anime", "cutout"):
                entries = ANIME_FILES if pack_id == "anime" else CUTOUT_FILES
                repo = ANIME_REPO if pack_id == "anime" else CUTOUT_REPO
                rev = ANIME_REVISION if pack_id == "anime" else CUTOUT_REVISION
                total = sum(entry[2] for entry in entries)
                completed = 0
                for local_name, remote_name, size, digest in entries:
                    target = dest_dir / local_name
                    present = target.is_file() and target.stat().st_size == size
                    if present:
                        with target.open("rb") as model_file:
                            actual = hashlib.file_digest(model_file, "sha256").hexdigest()
                        present = actual == digest
                    if not present:
                        relative = f"{repo}/resolve/{rev}/{remote_name}"
                        self._stream_download(
                            [f"https://hf-mirror.com/{relative}",
                             f"https://huggingface.co/{relative}"],
                            target,
                            lambda frac, c=completed, s=size: set_prog(
                                (c + frac * s) / total * 100.0
                            ),
                            expected_size=size,
                            expected_sha256=digest,
                        )
                    completed += size
                    set_prog(completed / total * 100.0)
            else:
                downloads = list(spec["downloads"])
                n = len(downloads)
                for i, (local_name, repo_id, remote_path) in enumerate(downloads):
                    target = dest_dir / local_name
                    if target.exists() and target.stat().st_size > 50_000:
                        set_prog(((i + 1) / n) * 100.0)
                        continue
                    urls = [
                        f"https://huggingface.co/{repo_id}/resolve/main/{remote_path}",
                        f"https://hf-mirror.com/{repo_id}/resolve/main/{remote_path}",
                    ]
                    self._stream_download(
                        urls,
                        target,
                        lambda frac, idx=i: set_prog(((idx + frac) / n) * 100.0),
                    )
            if not self.is_pack_installed(pack_id):
                raise RuntimeError(f"Pack '{pack_id}' files are incomplete after download")
            with self._lock:
                self._state[pack_id]["downloading"] = False
                self._state[pack_id]["progress_pct"] = 100.0
                self._state[pack_id]["error"] = ""
            if on_complete is not None:
                on_complete(pack_id)
        except Exception as exc:
            with self._lock:
                self._state[pack_id]["downloading"] = False
                self._state[pack_id]["error"] = str(exc)

    def start_download(
        self, pack_id: str, on_complete: Optional[Callable[[str], None]] = None
    ) -> bool:
        if pack_id not in PACK_SPECS:
            raise ValueError(f"Unknown pack: {pack_id}")
        with self._lock:
            if self._state[pack_id]["downloading"]:
                return False
            self._state[pack_id]["downloading"] = True
            self._state[pack_id]["progress_pct"] = 1.0
            self._state[pack_id]["error"] = ""
        threading.Thread(
            target=self._run_download,
            args=(pack_id, on_complete),
            daemon=True,
        ).start()
        return True

    def remove_pack(self, pack_id: str) -> bool:
        spec = PACK_SPECS.get(pack_id)
        if not spec:
            raise ValueError(f"Unknown pack: {pack_id}")
        if spec["required"]:
            raise ValueError("Core pack cannot be removed")
        with self._lock:
            if self._state[pack_id]["downloading"]:
                raise ValueError("Pack is currently downloading")
            self._state[pack_id]["progress_pct"] = 0.0
            self._state[pack_id]["error"] = ""

        dirs = (
            [self._explicit_dir]
            if self._explicit_dir is not None
            else [USER_MODELS_DIR, MODELS_DIR]
        )
        removed = False
        try:
            for fname in spec["files"]:
                for d in dirs:
                    for candidate in (d / fname, d / f"{fname}.data"):
                        if candidate.exists():
                            candidate.unlink(missing_ok=True)
                            removed = True
        except PermissionError as exc:
            raise ValueError(
                "Pack files are read-only or currently in use and cannot be removed"
            ) from exc
        except OSError as exc:
            raise ValueError(f"Failed to remove pack files: {exc}") from exc
        return removed
