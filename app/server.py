"""FastAPI backend for Local AMD NPU Semantic Photo, Face, Flaw, and Video Search."""

from __future__ import annotations

import ipaddress
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.cutout_engine import CutoutEngine
from app.face_analyzer import FaceAnalyzer
from app.folder_discovery import FolderDiscoverer
from app.folder_picker import pick_folder_subprocess
from app.folder_watcher import FolderWatcher
from app.indexer import PhotoIndexer, normalize_dir_path
from app.model_manager import ModelManager
from app.npu_engine import NpuClipEngine, list_device_options
from app.ocr_analyzer import LocalOcrAnalyzer
from app.raw_utils import (
    RAW_IMAGE_EXTS,
    STANDARD_IMAGE_EXTS,
    TRANSCODE_PREVIEW_EXTS,
    load_preview_jpeg_bytes,
)
from app.trash_utils import move_to_trash
from app.updater import UpdateManager

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = (
    Path(os.environ["APERDEX_DATA_DIR"]).resolve()
    if os.environ.get("APERDEX_DATA_DIR", "").strip()
    else ROOT_DIR / "data"
)
THUMBS_DIR = DATA_DIR / "thumbs"
FACES_DIR = DATA_DIR / "faces"
VIDEO_THUMBS_DIR = DATA_DIR / "video_thumbs"
STATIC_DIR = Path(__file__).resolve().parent / "static"
DB_PATH = DATA_DIR / "photos.db"

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_PLATFORM = sys.platform


def _reveal_windows_native(target: Path) -> bool:
    """Open Explorer and highlight exact file via Shell COM API with foreground focus."""
    import ctypes
    import ctypes.wintypes

    resolved = target.resolve()
    user32 = ctypes.windll.user32
    ole32 = ctypes.windll.ole32
    shell32 = ctypes.windll.shell32

    try:
        user32.AllowSetForegroundWindow(ctypes.c_uint(0xFFFFFFFF))
    except Exception:
        pass

    shell32.ILCreateFromPathW.argtypes = [ctypes.c_wchar_p]
    shell32.ILCreateFromPathW.restype = ctypes.c_void_p
    shell32.ILFree.argtypes = [ctypes.c_void_p]
    shell32.SHOpenFolderAndSelectItems.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint,
        ctypes.c_void_p,
        ctypes.c_ulong,
    ]
    shell32.SHOpenFolderAndSelectItems.restype = ctypes.c_long

    hr_init = ole32.CoInitializeEx(None, 0x2)
    pidl = shell32.ILCreateFromPathW(str(resolved))
    if not pidl:
        if hr_init in (0, 1):
            ole32.CoUninitialize()
        return False

    try:
        hr = shell32.SHOpenFolderAndSelectItems(pidl, 0, None, 0)
    finally:
        shell32.ILFree(pidl)
        if hr_init in (0, 1):
            ole32.CoUninitialize()

    if hr != 0:
        return False

    folder_hint = resolved.parent.name.lower()
    enum_t = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.wintypes.HWND, ctypes.wintypes.LPARAM)
    matched: list[int] = []

    def _find_explorer(hwnd: int, _lp: int) -> bool:
        if not user32.IsWindowVisible(hwnd):
            return True
        cls_buf = ctypes.create_unicode_buffer(64)
        user32.GetClassNameW(hwnd, cls_buf, 64)
        if cls_buf.value == "CabinetWClass":
            title_buf = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(hwnd, title_buf, 256)
            if not folder_hint or folder_hint in title_buf.value.lower():
                matched.append(hwnd)
        return True

    user32.EnumWindows(enum_t(_find_explorer), 0)
    if matched:
        hwnd = matched[0]
        user32.ShowWindow(hwnd, 9)
        user32.BringWindowToTop(hwnd)
        user32.SetForegroundWindow(hwnd)
    return True


def _reveal_in_file_manager(target: Path) -> None:
    """Reveal a local photo or video file in Windows Explorer, macOS Finder, or Linux FM."""
    if _PLATFORM == "win32":
        if _reveal_windows_native(target):
            return
        resolved = target.resolve()
        # Pass unescaped string so /select,"path" is never corrupted by CreateProcess list quoting.
        subprocess.Popen(f'explorer.exe /select,"{resolved}"', creationflags=_NO_WINDOW)
    elif _PLATFORM == "darwin":
        subprocess.Popen(["open", "-R", str(target)])
    else:
        subprocess.Popen(["xdg-open", str(target.parent)])

_engine: Optional[NpuClipEngine] = None
_face_analyzer: Optional[FaceAnalyzer] = None
_ocr_analyzer: Optional[LocalOcrAnalyzer] = None
_cutout_engine: Optional[CutoutEngine] = None
_cutout_lock = threading.Lock()
_anime_pack_lock = threading.Lock()
_indexer: Optional[PhotoIndexer] = None
_model_manager: Optional[ModelManager] = None
_folder_watcher: Optional[FolderWatcher] = None
_folder_discoverer: Optional[FolderDiscoverer] = None
_update_manager: Optional[UpdateManager] = None
_update_stop: Optional[threading.Event] = None
_custom_switched = False
_engine_lock = threading.Lock()
_bg_executor: Optional[ThreadPoolExecutor] = ThreadPoolExecutor(max_workers=1)
_bg_executor_lock = threading.Lock()
_benchmark_lock = threading.Lock()
_index_jobs_lock = threading.Lock()
_index_jobs = {"queued": 0, "running": False, "manual_pending": False, "revision": 0, "error": None}

_ALLOWED_LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]", "testserver"}


def _is_lan_enabled() -> bool:
    return os.environ.get("APERDEX_ALLOW_LAN", "").strip().lower() in ("1", "true", "yes", "on")


def _is_allowed_host(host_name: str) -> bool:
    if not host_name or host_name in _ALLOWED_LOCAL_HOSTS:
        return True
    extra = os.environ.get("APERDEX_ALLOWED_HOSTS", "").strip()
    if extra:
        allowed_extra = {h.strip().lower() for h in extra.split(",") if h.strip()}
        if "*" in allowed_extra or host_name in allowed_extra:
            return True
    if _is_lan_enabled():
        if host_name.endswith(".local") or host_name.endswith(".lan"):
            return True
        clean_ip = host_name.strip("[]")
        try:
            ip_obj = ipaddress.ip_address(clean_ip)
            if ip_obj.is_loopback or ip_obj.is_private or ip_obj.is_link_local:
                return True
            if isinstance(ip_obj, ipaddress.IPv4Address) and (
                ip_obj in ipaddress.ip_network("100.64.0.0/10")
            ):
                return True
        except ValueError:
            pass
    return False


def _submit_bg_task(fn: Any, *args: Any) -> Any:
    global _bg_executor
    with _bg_executor_lock:
        if _bg_executor is None:
            _bg_executor = ThreadPoolExecutor(max_workers=1)
        return _bg_executor.submit(fn, *args)


def _require_core_models() -> None:
    if not get_model_manager().is_core_ready() and _engine is None:
        raise HTTPException(
            status_code=503,
            detail="核心搜图模型尚未下载，请先在「能力包」中完成下载。",
        )


def _require_not_syncing(idx: PhotoIndexer) -> None:
    if idx.is_syncing or idx.get_progress().get("indexing"):
        raise HTTPException(status_code=409, detail="正在后台同步索引中，请稍候再试")


def get_model_manager() -> ModelManager:
    global _model_manager
    if _model_manager is None:
        _model_manager = ModelManager()
    return _model_manager


def get_ocr_analyzer() -> Optional[LocalOcrAnalyzer]:
    global _ocr_analyzer
    if _ocr_analyzer is None:
        cand = LocalOcrAnalyzer()
        if cand.available:
            _ocr_analyzer = cand
    return _ocr_analyzer


def get_indexer() -> PhotoIndexer:
    global _indexer
    if _indexer is None:
        _indexer = PhotoIndexer(
            db_path=DB_PATH,
            thumbs_dir=THUMBS_DIR,
            faces_dir=FACES_DIR,
            video_thumbs_dir=VIDEO_THUMBS_DIR,
            ocr_analyzer=get_ocr_analyzer(),
        )
    return _indexer


def get_face_analyzer() -> FaceAnalyzer:
    global _face_analyzer
    with _engine_lock:
        if _face_analyzer is None:
            dml_id = _engine.dml_device_id if _engine is not None else None
            force_cpu = _engine.accel_mode == "cpu_fallback" if _engine is not None else False
            _face_analyzer = FaceAnalyzer(dml_device_id=dml_id, force_cpu=force_cpu)
            get_indexer().face_analyzer = _face_analyzer
        return _face_analyzer


def get_folder_watcher() -> Optional[FolderWatcher]:
    return _folder_watcher


def _resolve_saved_device_pref(idx: PhotoIndexer) -> Optional[str]:
    saved = (idx.get_meta("device_preference", "") or "").strip()
    if not saved:
        return None
    valid_ids = {opt["id"] for opt in list_device_options()}
    return saved if saved in valid_ids else None


def _build_engine_and_faces(
    idx: PhotoIndexer, device_pref: Optional[str]
) -> tuple[NpuClipEngine, Optional[FaceAnalyzer]]:
    new_eng = NpuClipEngine(device_pref=device_pref)
    try:
        new_face: Optional[FaceAnalyzer] = FaceAnalyzer(
            dml_device_id=new_eng.dml_device_id,
            force_cpu=(new_eng.accel_mode == "cpu_fallback"),
        )
    except Exception:
        new_face = None
    if new_eng.accel_mode == "npu":
        hist_base = int(idx.get_meta("historical_npu_submissions", "0") or 0)
        new_eng.telemetry.set_historical_base(hist_base)
    return new_eng, new_face


def get_engine() -> NpuClipEngine:
    global _engine, _face_analyzer
    with _engine_lock:
        if _engine is None:
            idx = get_indexer()
            saved_pref = _resolve_saved_device_pref(idx)
            _engine, new_face = _build_engine_and_faces(idx, saved_pref)
            if _face_analyzer is None:
                _face_analyzer = new_face
            idx.engine = _engine
            idx.face_analyzer = _face_analyzer
            if idx.ocr_analyzer is None:
                idx.ocr_analyzer = get_ocr_analyzer()
        return _engine


def _persist_npu_counter() -> None:
    if _engine is None or _engine.accel_mode != "npu":
        return
    idx = get_indexer()
    snap = _engine.telemetry.snapshot()
    idx.set_meta("historical_npu_submissions", str(snap.get("app_npu_submissions", 0)))


class FolderRequest(BaseModel):
    folder: str


class FolderBatchRequest(BaseModel):
    folders: list[str]


class IndexingControlRequest(BaseModel):
    paused: Optional[bool] = None
    low_power: Optional[bool] = None


class PhotoCullRequest(BaseModel):
    rating: Optional[int] = None
    rejected: Optional[bool] = None


class RenamePersonRequest(BaseModel):
    name: str


class SwitchDeviceRequest(BaseModel):
    device: str


class SimilarGroupDismissRequest(BaseModel):
    group_key: str


class PersonMergeRequest(BaseModel):
    source_ids: list[int]
    target_id: int
    name: Optional[str] = None


class PersonRejectMergeRequest(BaseModel):
    person_a_id: Optional[int] = None
    person_b_id: Optional[int] = None
    person_ids: Optional[list[int]] = None


class UpdateSettingsRequest(BaseModel):
    auto_check: bool


class AutoWatchRequest(BaseModel):
    enabled: bool


class FavoriteRequest(BaseModel):
    photo_ids: list[int]
    favorite: bool


class TagsUpdateRequest(BaseModel):
    photo_ids: list[int]
    add_tags: list[str] = []
    remove_tags: list[str] = []


class ExportPhotosRequest(BaseModel):
    photo_ids: list[int]
    dest_dir: Optional[str] = None


class TrashPhotosRequest(BaseModel):
    photo_ids: list[int]


class CollectionCreateRequest(BaseModel):
    name: str
    photo_ids: list[int] = []
    description: str = ""


class CollectionRenameRequest(BaseModel):
    name: str
    description: Optional[str] = None


class CollectionPhotosRequest(BaseModel):
    photo_ids: list[int]


def _list_model_packs() -> list[dict[str, Any]]:
    packs = get_model_manager().list_packs()
    for pack in packs:
        if pack["id"] == "anime" and pack["installed"]:
            pack["analysis"] = get_indexer().anime_status()
    return packs


def _on_pack_ready(pack_id: str) -> None:
    global _face_analyzer, _ocr_analyzer
    idx = get_indexer()
    if pack_id == "core":
        try:
            get_engine()
        except Exception:
            pass
    elif pack_id == "faces":
        with _engine_lock:
            _face_analyzer = None
        try:
            idx.face_analyzer = get_face_analyzer()
        except Exception:
            idx.face_analyzer = None
        if idx.face_analyzer is not None and idx.total_photos > 0 and (
            get_model_manager().is_core_ready() or _engine is not None
        ):
            _queue_index_sync(None)
    elif pack_id == "ocr":
        _ocr_analyzer = None
        idx.ocr_analyzer = get_ocr_analyzer()
        if idx.ocr_analyzer is not None and idx.total_photos > 0 and (
            get_model_manager().is_core_ready() or _engine is not None
        ):
            _queue_index_sync(None)
    elif pack_id == "anime":
        with _anime_pack_lock:
            analyzer = get_model_manager().anime_tagger()
            if analyzer is not None:
                idx.set_anime_analyzer(analyzer)
                _submit_bg_task(idx.analyze_pending_anime)


def get_update_manager() -> UpdateManager:
    global _update_manager
    if _update_manager is None:
        update_dir = os.environ.get("APERDEX_UPDATE_DIR", "").strip()
        _update_manager = UpdateManager(
            shell_version=os.environ.get("APERDEX_SHELL_VERSION", "").strip() or None,
            shell_kind=os.environ.get("APERDEX_SHELL_KIND", "").strip() or "source",
            update_dir=Path(update_dir) if update_dir else None,
        )
    return _update_manager


def _auto_update_check_enabled() -> bool:
    return (get_indexer().get_meta("auto_update_check", "1") or "1") != "0"


def _update_check_loop(stop: threading.Event) -> None:
    """Quietly look for a new release shortly after start, then every 12 hours."""
    if stop.wait(25):
        return
    while not stop.is_set():
        try:
            if _auto_update_check_enabled():
                get_update_manager().check()
        except Exception:
            pass
        if stop.wait(12 * 3600):
            return


@asynccontextmanager
async def _lifespan(_app: FastAPI) -> AsyncIterator[None]:
    global _engine, _face_analyzer, _ocr_analyzer, _cutout_engine, _folder_watcher, _bg_executor
    global _update_stop
    idx = get_indexer()
    mm = get_model_manager()
    if mm.is_pack_installed("anime"):
        _on_pack_ready("anime")
    if mm.is_core_ready():
        def _warm_engine_and_repair() -> None:
            try:
                eng = get_engine()
                if idx.has_corrupt_embeddings():
                    idx.repair_corrupt_embeddings(eng)
            except Exception:
                pass

        threading.Thread(target=_warm_engine_and_repair, daemon=True).start()
    auto_enabled = (idx.get_meta("auto_watch_enabled", "1") or "1") != "0"
    _folder_watcher = FolderWatcher(
        get_folders=lambda: [f["folder"] for f in idx.get_folders()],
        is_busy=lambda: (
            idx.is_syncing
            or bool(idx.get_progress().get("indexing"))
            or not mm.is_core_ready()
        ),
        on_folders_changed=lambda changed: _queue_index_sync(changed),
        interval_sec=30.0,
        enabled=auto_enabled,
    )
    _folder_watcher.start()
    _ = idx.total_photos
    if idx.total_photos > 0:
        threading.Thread(target=idx.backfill_pending_colors, daemon=True).start()
        threading.Thread(target=idx.backfill_pending_exif, daemon=True).start()
    _update_stop = threading.Event()
    threading.Thread(target=_update_check_loop, args=(_update_stop,), daemon=True).start()
    try:
        yield
    finally:
        _update_stop.set()
        idx.set_anime_analyzer(None)
        with _cutout_lock:
            if _cutout_engine is not None:
                _cutout_engine.close()
                _cutout_engine = None
        if _folder_watcher is not None:
            _folder_watcher.stop()
            _folder_watcher = None
        with _bg_executor_lock:
            if _bg_executor is not None:
                _bg_executor.shutdown(wait=False)
                _bg_executor = None
        with _engine_lock:
            if _engine is not None:
                _persist_npu_counter()
                _engine.close()
                _engine = None
            _face_analyzer = None
            _ocr_analyzer = None
            idx.engine = None
            idx.face_analyzer = None
            idx.ocr_analyzer = None


app = FastAPI(title="Aperdex · 本地照片检索", docs_url=None, redoc_url=None, lifespan=_lifespan)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


def _extract_host_name(raw_host: str) -> str:
    host = raw_host.strip().lower()
    if not host:
        return ""
    if host.startswith("["):
        end = host.find("]")
        return host[: end + 1] if end != -1 else host
    return host.split(":", 1)[0]


@app.middleware("http")
async def _local_security_and_cache_headers(request: Request, call_next):
    host_header = request.headers.get("host", "")
    if host_header:
        host_name = _extract_host_name(host_header)
        if not _is_allowed_host(host_name):
            return JSONResponse({"detail": "Forbidden host"}, status_code=403)

    req_token = os.environ.get("APERDEX_ACCESS_TOKEN", "").strip()
    if req_token:
        auth_hdr = (request.headers.get("authorization") or "").strip()
        bearer = auth_hdr[7:].strip() if auth_hdr.lower().startswith("bearer ") else ""
        q_tok = request.query_params.get("token", "").strip()
        c_tok = (request.cookies.get("aperdex_token") or "").strip()
        if req_token not in (bearer, q_tok, c_tok):
            return JSONResponse(
                {"detail": "Unauthorized: valid APERDEX_ACCESS_TOKEN required"},
                status_code=401,
            )

    if request.method in ("POST", "PUT", "DELETE", "PATCH"):
        sec_fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
        if sec_fetch_site and sec_fetch_site not in ("same-origin", "same-site", "none"):
            return JSONResponse({"detail": "Cross-site mutation rejected"}, status_code=403)
        origin = (request.headers.get("origin") or "").strip()
        if origin and origin.lower() != "null":
            parsed_origin = urllib.parse.urlparse(origin)
            origin_host = (parsed_origin.hostname or "").lower()
            if not _is_allowed_host(origin_host):
                return JSONResponse({"detail": "Cross-origin mutation rejected"}, status_code=403)

    resp = await call_next(request)
    if request.url.path.startswith("/static/"):
        resp.headers.setdefault("Cache-Control", "no-cache")
    return resp


def _static_version_tag(filename: str) -> str:
    try:
        return str((STATIC_DIR / filename).stat().st_mtime_ns)
    except OSError:
        return "1"


@app.get("/", include_in_schema=False)
def read_root() -> Response:
    html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    css_v = _static_version_tag("styles.css")
    i18n_v = _static_version_tag("i18n.js")
    js_v = _static_version_tag("app.js")
    update_v = _static_version_tag("software-update.js")
    html = html.replace('href="/static/styles.css"', f'href="/static/styles.css?v={css_v}"')
    html = html.replace('src="/static/i18n.js"', f'src="/static/i18n.js?v={i18n_v}"')
    html = html.replace('src="/static/app.js"', f'src="/static/app.js?v={js_v}"')
    html = html.replace(
        'src="/static/software-update.js"', f'src="/static/software-update.js?v={update_v}"'
    )
    return Response(
        content=html,
        media_type="text/html; charset=utf-8",
        headers={"Cache-Control": "no-store, must-revalidate"},
    )


@app.get("/api/status")
def api_status() -> dict[str, Any]:
    idx = get_indexer()
    eng = _engine
    if eng is not None:
        hw = eng.telemetry.snapshot()
        bench = eng.get_benchmark_state()
        npu_ready = True
        accel_mode = eng.accel_mode
        accel_label = eng.accel_label
        device_name = (
            (hw.get("device_name") or eng.active_device_name)
            if accel_mode == "npu"
            else eng.active_device_name
        )
        avg_ms = round(
            eng.avg_image_ms if _custom_switched else (eng.avg_image_ms or idx.avg_image_ms), 1
        )
        device_pref = eng.device_pref
        devices = eng.get_device_options()
        npu_cores = eng.npu_cores
    else:
        hist = int(idx.get_meta("historical_npu_submissions", "0") or 0)
        hw = {
            "device_name": "",
            "app_context_active": False,
            "app_npu_submissions": hist,
            "total_device_submissions": 0,
            "npu_memory_mb": 0.0,
            "npu_driver_ok": False,
        }
        bench = {"running": False, "progress": 0.0, "processed": 0}
        npu_ready = False
        accel_mode = "loading"
        accel_label = "正在初始化视觉模型…"
        device_name = ""
        avg_ms = round(idx.avg_image_ms, 1)
        device_pref = idx.get_meta("device_preference", "auto") or "auto"
        devices = []
        npu_cores = 0

    mm = get_model_manager()
    core_ready = mm.is_core_ready()
    folders = idx.get_folders()
    watcher_snap = (
        _folder_watcher.snapshot()
        if _folder_watcher is not None
        else {
            "enabled": (idx.get_meta("auto_watch_enabled", "1") or "1") != "0",
            "watching_count": len(folders),
            "last_auto_sync_at": 0,
        }
    )

    indexing = _index_status(idx)
    collections = idx.list_collections()
    return {
        "npu_ready": npu_ready,
        "models_ready": core_ready,
        "packs": _list_model_packs(),
        "auto_watch": watcher_snap,
        "update": get_update_manager().status(include_notes=False),
        "accel_mode": accel_mode,
        "accel_label": accel_label,
        "device_name": device_name,
        "device_pref": device_pref,
        "npu_cores": npu_cores,
        "devices": devices,
        "app_context_active": hw["app_context_active"],
        "app_npu_submissions": hw["app_npu_submissions"],
        "total_device_submissions": hw["total_device_submissions"],
        "npu_memory_mb": hw["npu_memory_mb"],
        "avg_image_ms": avg_ms,
        "total_photos": idx.total_photos,
        "total_videos": idx.total_videos,
        "total_people": idx.total_people,
        "total_flaws": idx.total_flaws,
        "total_ocr_photos": idx.total_ocr_photos,
        "total_screenshots": idx.count_screenshots(),
        "total_collections": len(collections),
        "collections": collections,
        "total_similar_groups": idx.cached_similar_groups_count,
        "total_favorites": idx.total_favorites,
        "rejected_summary": idx.rejected_summary(),
        "tags": idx.list_tags(),
        "locations": idx.list_locations()[:24],
        "lan_enabled": _is_lan_enabled(),
        "folders": folders,
        "indexing": indexing,
        "benchmark": bench,
    }


@app.get("/api/search")
def api_search(
    q: str = Query(default=""),
    folder: Optional[str] = Query(default=None),
    limit: int = Query(default=60, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    mode: str = Query(default="latest"),
    fold_similar: bool = Query(default=False),
    favorites_only: bool = Query(default=False),
    tag: Optional[str] = Query(default=None),
    location: Optional[str] = Query(default=None),
    orientation: Optional[str] = Query(default=None),
    file_kind: Optional[str] = Query(default=None),
    date_from: Optional[str] = Query(default=None),
    date_to: Optional[str] = Query(default=None),
    ym: Optional[str] = Query(default=None),
    cull: Optional[str] = Query(default=None),
    color: Optional[str] = Query(default=None),
    asset_kind: Optional[str] = Query(default=None),
    collection_id: Optional[int] = Query(default=None),
    person_id: Optional[int] = Query(default=None),
    include_videos: bool = Query(default=False),
    include_low_confidence: bool = Query(default=True),
    only_low_confidence: bool = Query(default=False),
) -> dict[str, Any]:
    idx = get_indexer()
    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    query_text = q.strip()

    if not query_text:
        results = idx.browse(
            folder=norm_folder,
            limit=limit,
            mode=mode,
            offset=offset,
            fold_similar=fold_similar,
            favorites_only=favorites_only,
            tag=tag,
            location=location,
            orientation=orientation,
            file_kind=file_kind,
            date_from=date_from,
            date_to=date_to,
            ym=ym,
            cull=cull,
            color=color,
            asset_kind=asset_kind,
            collection_id=collection_id,
            person_id=person_id,
        )
        scope_count = idx.count_dedup_photos(
            folder=norm_folder,
            fold_similar=fold_similar,
            favorites_only=favorites_only,
            tag=tag,
            location=location,
            orientation=orientation,
            file_kind=file_kind,
            date_from=date_from,
            date_to=date_to,
            ym=ym,
            cull=cull,
            color=color,
            asset_kind=asset_kind,
            collection_id=collection_id,
            person_id=person_id,
        )
        return {
            "query": "",
            "results": results,
            "total_in_scope": scope_count,
            "has_more": (mode != "random") and ((offset + len(results)) < scope_count),
            "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
        }

    _require_core_models()

    eng = get_engine()
    if include_low_confidence and not only_low_confidence:
        raw_hits = idx.search_photos(
            query_text,
            eng,
            folder=norm_folder,
            limit=limit + 1,
            offset=offset,
            fold_similar=fold_similar,
            favorites_only=favorites_only,
            tag=tag,
            location=location,
            orientation=orientation,
            file_kind=file_kind,
            date_from=date_from,
            date_to=date_to,
            ym=ym,
            cull=cull,
            color=color,
            asset_kind=asset_kind,
            collection_id=collection_id,
            person_id=person_id,
        )
        has_more = len(raw_hits) > limit
        results = raw_hits[:limit]
        low_confidence_count = 0
        total_in_scope = offset + len(results) + (1 if has_more else 0)
    else:
        all_hits = idx.search_photos(
            query_text,
            eng,
            folder=norm_folder,
            limit=max(offset + limit + 1, 240),
            offset=0,
            fold_similar=fold_similar,
            favorites_only=favorites_only,
            tag=tag,
            location=location,
            orientation=orientation,
            file_kind=file_kind,
            date_from=date_from,
            date_to=date_to,
            ym=ym,
            cull=cull,
            color=color,
            asset_kind=asset_kind,
            collection_id=collection_id,
            person_id=person_id,
        )
        high_hits = [r for r in all_hits if r.get("confidence", "high") == "high"]
        low_hits = [r for r in all_hits if r.get("confidence", "high") != "high"]
        if only_low_confidence:
            results = low_hits[offset : offset + limit]
            has_more = (offset + limit) < len(low_hits)
            low_confidence_count = len(low_hits)
            total_in_scope = len(low_hits)
        else:
            results = high_hits[offset : offset + limit]
            has_more = (offset + limit) < len(high_hits)
            low_confidence_count = len(low_hits)
            total_in_scope = len(high_hits)
    video_matches_count = 0
    if (
        include_videos
        and offset == 0
        and idx.total_videos > 0
        and collection_id is None
        and person_id is None
        and (not asset_kind or asset_kind in ("all", "photos"))
    ):
        try:
            v_payload = idx.search_videos(
                query_text=query_text,
                engine=eng,
                folder=norm_folder,
                limit=24,
                offset=0,
            )
            v_all = v_payload.get("results") or []
            v_hi = [v for v in v_all if v.get("confidence", "high") == "high"]
            video_matches_count = len(v_hi)
        except Exception:
            video_matches_count = 0
    resp: dict[str, Any] = {
        "query": query_text,
        "results": results,
        "total_in_scope": total_in_scope,
        "has_more": has_more,
        "low_confidence_count": low_confidence_count,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
    }
    if include_videos:
        resp["video_matches_count"] = video_matches_count
    return resp


@app.get("/api/timeline")
def api_timeline(
    folder: Optional[str] = Query(default=None),
    favorites_only: bool = Query(default=False),
    tag: Optional[str] = Query(default=None),
    location: Optional[str] = Query(default=None),
    orientation: Optional[str] = Query(default=None),
    file_kind: Optional[str] = Query(default=None),
    cull: Optional[str] = Query(default=None),
    color: Optional[str] = Query(default=None),
    asset_kind: Optional[str] = Query(default=None),
    collection_id: Optional[int] = Query(default=None),
    person_id: Optional[int] = Query(default=None),
) -> dict[str, Any]:
    idx = get_indexer()
    norm_folder = normalize_dir_path(folder) if folder else None
    months = idx.list_timeline_months(
        folder=norm_folder,
        favorites_only=favorites_only,
        tag=tag,
        location=location,
        orientation=orientation,
        file_kind=file_kind,
        cull=cull,
        color=color,
        asset_kind=asset_kind,
        collection_id=collection_id,
        person_id=person_id,
    )
    return {"months": months}


def get_cutout_engine() -> CutoutEngine:
    global _cutout_engine
    with _cutout_lock:
        if _cutout_engine is not None:
            return _cutout_engine
        eng = get_model_manager().cutout_engine()
        if eng is None:
            raise HTTPException(
                status_code=409,
                detail="cutout_pack_missing",
            )
        _cutout_engine = eng
        return _cutout_engine


def _load_pil_for_cutout(photo: dict[str, Any]):
    from PIL import Image, ImageOps

    p_path = Path(photo["path"])
    if p_path.is_file():
        ext = p_path.suffix.lower()
        if ext in RAW_IMAGE_EXTS or ext in TRANSCODE_PREVIEW_EXTS:
            raw_jpg = load_preview_jpeg_bytes(p_path, max_edge=2048)
            import io as _io

            return Image.open(_io.BytesIO(raw_jpg)).convert("RGB")
        with Image.open(p_path) as im:
            im = ImageOps.exif_transpose(im)
            if max(im.size) > 2400:
                im.thumbnail((2400, 2400), Image.Resampling.LANCZOS)
            return im.convert("RGB")
    thumb = THUMBS_DIR / f"{photo['id']}.webp"
    if thumb.is_file():
        with Image.open(thumb) as im:
            return im.convert("RGB")
    raise HTTPException(status_code=404, detail="找不到原片或缓存图像")


def _render_cutout_png(photo: dict[str, Any]) -> bytes:
    cache_dir = DATA_DIR / "cutouts"
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_path = cache_dir / f"{photo['id']}_{photo['mtime_ns']}.png"
    if cache_path.is_file() and cache_path.stat().st_size > 0:
        return cache_path.read_bytes()
    engine = get_cutout_engine()
    img = _load_pil_for_cutout(photo)
    png_bytes = engine.remove_background(img)
    tmp = cache_path.with_suffix(".png.tmp")
    tmp.write_bytes(png_bytes)
    tmp.replace(cache_path)
    return png_bytes


@app.get("/api/photo/{photo_id}/meta")
def api_photo_meta(photo_id: int) -> dict[str, Any]:
    idx = get_indexer()
    photo = idx.get_photo(photo_id)
    if photo is None:
        raise HTTPException(status_code=404, detail="找不到该照片")
    ex = idx.ensure_photo_exif(photo_id)
    return {
        "photo_id": photo_id,
        "camera": ex.get("camera", ""),
        "lens": ex.get("lens", ""),
        "exposure": ex.get("exposure", ""),
        "palette": photo.get("palette") or [],
        "ocr_text": idx.get_photo_ocr_text(photo_id),
        "collection_ids": photo.get("collection_ids") or [],
        "is_screenshot": bool(photo.get("is_screenshot")),
    }


@app.get("/api/collections")
def api_collections_list() -> dict[str, Any]:
    idx = get_indexer()
    return {"collections": idx.list_collections()}


@app.post("/api/collections")
def api_collections_create(req: CollectionCreateRequest) -> dict[str, Any]:
    idx = get_indexer()
    try:
        created = idx.create_collection(
            req.name, photo_ids=req.photo_ids, description=req.description
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"collection": created, "collections": idx.list_collections()}


@app.patch("/api/collections/{collection_id}")
def api_collections_rename(collection_id: int, req: CollectionRenameRequest) -> dict[str, Any]:
    idx = get_indexer()
    try:
        updated = idx.rename_collection(collection_id, req.name, description=req.description)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="找不到该收藏集") from exc
    return {"collection": updated, "collections": idx.list_collections()}


@app.delete("/api/collections/{collection_id}")
def api_collections_delete(collection_id: int) -> dict[str, Any]:
    idx = get_indexer()
    if not idx.delete_collection(collection_id):
        raise HTTPException(status_code=404, detail="找不到该收藏集")
    return {"deleted": True, "collections": idx.list_collections()}


@app.post("/api/collections/{collection_id}/photos")
def api_collections_add_photos(
    collection_id: int, req: CollectionPhotosRequest
) -> dict[str, Any]:
    idx = get_indexer()
    try:
        updated = idx.add_photos_to_collection(collection_id, req.photo_ids)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="找不到该收藏集") from exc
    return {"collection": updated, "collections": idx.list_collections()}


@app.delete("/api/collections/{collection_id}/photos")
@app.post("/api/collections/{collection_id}/photos/remove")
def api_collections_remove_photos(
    collection_id: int, req: CollectionPhotosRequest
) -> dict[str, Any]:
    idx = get_indexer()
    try:
        updated = idx.remove_photos_from_collection(collection_id, req.photo_ids)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="找不到该收藏集") from exc
    return {"collection": updated, "collections": idx.list_collections()}


@app.get("/api/privacy/summary")
def api_privacy_summary() -> dict[str, Any]:
    idx = get_indexer()
    db_file = Path(idx.db_path)
    db_bytes = db_file.stat().st_size if db_file.is_file() else 0
    return {
        "offline_only": True,
        "lan_enabled": _is_lan_enabled(),
        "data_dir": str(db_file.parent),
        "db_size_mb": round(db_bytes / (1024 * 1024), 1),
        "total_photos": idx.total_photos,
        "total_people": idx.total_people,
        "total_ocr_photos": idx.total_ocr_photos,
        "total_screenshots": idx.count_screenshots(),
    }


@app.post("/api/privacy/clear-faces")
def api_privacy_clear_faces() -> dict[str, Any]:
    idx = get_indexer()
    _require_not_syncing(idx)
    res = idx.clear_face_data()
    return {**res, "total_people": idx.total_people}


@app.post("/api/photos/{photo_id}/cutout")
def api_photo_cutout(photo_id: int) -> Response:
    idx = get_indexer()
    photo = idx.get_photo(photo_id)
    if photo is None:
        raise HTTPException(status_code=404, detail="找不到该照片")
    png_bytes = _render_cutout_png(photo)
    return Response(content=png_bytes, media_type="image/png")


@app.post("/api/photos/{photo_id}/cutout/save")
def api_photo_cutout_save(photo_id: int) -> dict[str, Any]:
    idx = get_indexer()
    photo = idx.get_photo(photo_id)
    if photo is None:
        raise HTTPException(status_code=404, detail="找不到该照片")
    png_bytes = _render_cutout_png(photo)
    src = Path(photo["path"])
    out_dir = src.parent if src.parent.is_dir() else (Path.home() / "Pictures")
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = src.stem or f"photo_{photo_id}"
    out_path = out_dir / f"{stem}_cutout.png"
    counter = 2
    while out_path.exists():
        out_path = out_dir / f"{stem}_cutout_{counter}.png"
        counter += 1
    out_path.write_bytes(png_bytes)
    return {"path": str(out_path), "filename": out_path.name}


@app.post("/api/indexing/control")
def api_indexing_control(req: IndexingControlRequest) -> dict[str, Any]:
    idx = get_indexer()
    if req.paused is not None:
        idx.set_indexing_paused(req.paused)
    if req.low_power is not None:
        idx.set_low_power_mode(req.low_power)
    return _index_status(idx)


@app.post("/api/photos/{photo_id}/cull")
def api_photo_cull(photo_id: int, req: PhotoCullRequest) -> dict[str, Any]:
    idx = get_indexer()
    try:
        return idx.set_photo_cull(photo_id, rating=req.rating, rejected=req.rejected)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail="找不到该照片") from exc


@app.get("/api/photos/rejected/summary")
def api_rejected_summary() -> dict[str, Any]:
    return get_indexer().rejected_summary()


@app.post("/api/photos/rejected/trash")
def api_rejected_trash() -> dict[str, Any]:
    idx = get_indexer()
    _require_not_syncing(idx)
    summary = idx.rejected_summary()
    photo_ids = list(summary["photo_ids"])
    if not photo_ids:
        return {"trashed": 0, "freed_bytes": 0, "failed": [], "rejected_summary": summary}
    trashed_ids: list[int] = []
    touched_folders: set[str] = set()
    freed_bytes = 0
    failed: list[str] = []
    for pid in photo_ids:
        photo = idx.get_photo(pid)
        if photo is None:
            continue
        p_path = Path(photo["path"])
        try:
            if p_path.exists():
                move_to_trash(p_path)
            trashed_ids.append(pid)
            freed_bytes += int(photo.get("size_bytes") or 0)
            if photo.get("folder"):
                touched_folders.add(str(photo["folder"]))
            for raw_sib in _find_paired_raw_siblings(p_path):
                try:
                    sib_sz = raw_sib.stat().st_size if raw_sib.exists() else 0
                    move_to_trash(raw_sib)
                    freed_bytes += int(sib_sz)
                except Exception as exc:
                    failed.append(f"{raw_sib.name}: {str(exc)[:80]}")
        except Exception as exc:
            failed.append(f"{photo['filename']}: {str(exc)[:80]}")
    if trashed_ids:
        idx.remove_photo_ids(trashed_ids)
    if _folder_watcher is not None and touched_folders:
        _folder_watcher.refresh_baseline(list(touched_folders))
    return {
        "trashed": len(trashed_ids),
        "freed_bytes": freed_bytes,
        "failed": failed,
        "rejected_summary": idx.rejected_summary(),
    }


@app.get("/api/similar/{photo_id}")
def api_similar(
    photo_id: int,
    folder: Optional[str] = Query(default=None),
    limit: int = Query(default=48, ge=1, le=120),
) -> dict[str, Any]:
    idx = get_indexer()
    anchor = idx.get_photo(photo_id)
    if anchor is None:
        raise HTTPException(status_code=404, detail="找不到该照片记录")
    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    results = idx.similar_photos(photo_id, folder=norm_folder, limit=limit)
    return {
        "anchor": anchor,
        "results": results,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


@app.get("/api/photo/{photo_id}")
def api_photo(photo_id: int, thumb: int = Query(default=1)) -> Response:
    idx = get_indexer()
    photo = idx.get_photo(photo_id)
    if photo is None:
        raise HTTPException(status_code=404, detail="找不到该照片")

    if thumb == 1:
        thumb_path = THUMBS_DIR / f"{photo_id}.webp"
        if thumb_path.exists():
            return FileResponse(
                thumb_path,
                media_type="image/webp",
                headers={"Cache-Control": "public, max-age=86400"},
            )

    file_path = Path(photo["path"])
    if not file_path.exists():
        raise HTTPException(status_code=404, detail="原图文件已被移动或删除")

    if file_path.suffix.lower() in TRANSCODE_PREVIEW_EXTS:
        try:
            jpeg_bytes = load_preview_jpeg_bytes(file_path)
        except Exception as exc:
            raise HTTPException(status_code=422, detail=f"无法解码照片预览：{exc}") from exc
        return Response(
            content=jpeg_bytes,
            media_type="image/jpeg",
            headers={"Cache-Control": "public, max-age=3600"},
        )
    return FileResponse(file_path, headers={"Cache-Control": "public, max-age=3600"})


@app.post("/api/reveal/{photo_id}")
def api_reveal(photo_id: int) -> dict[str, str]:
    idx = get_indexer()
    photo = idx.get_photo(photo_id)
    if photo is None:
        raise HTTPException(status_code=404, detail="找不到该照片")
    target = Path(photo["path"])
    if not target.exists():
        raise HTTPException(status_code=404, detail="文件已不在原路径")
    _reveal_in_file_manager(target)
    return {"status": "ok"}


@app.get("/api/people")
def api_people() -> dict[str, Any]:
    idx = get_indexer()
    people = idx.list_people()
    hi_cnt = sum(1 for p in people if p.get("confidence", "high") == "high")
    return {
        "people": people,
        "high_confidence_count": hi_cnt,
        "low_confidence_count": len(people) - hi_cnt,
    }


@app.get("/api/people/similar")
def api_people_similar(
    min_sim: float = Query(default=0.42, ge=0.30, le=0.95),
    limit: int = Query(default=12, ge=1, le=50),
) -> dict[str, Any]:
    idx = get_indexer()
    return {"suggestions": idx.suggest_similar_people(min_sim=min_sim, limit=limit)}


@app.post("/api/people/merge")
def api_people_merge(req: PersonMergeRequest) -> dict[str, Any]:
    idx = get_indexer()
    merged = idx.merge_persons(
        source_ids=req.source_ids,
        target_id=req.target_id,
        new_name=req.name,
    )
    if merged is None:
        raise HTTPException(status_code=404, detail="找不到对应的人物分组")
    return {"person": merged, "total_people": idx.total_people}


@app.post("/api/people/reject-merge")
def api_people_reject_merge(req: PersonRejectMergeRequest) -> dict[str, Any]:
    idx = get_indexer()
    if req.person_ids and len(req.person_ids) >= 2:
        count = idx.reject_person_merge_group(req.person_ids)
        if count <= 0:
            raise HTTPException(status_code=404, detail="找不到对应的人物分组")
        return {"rejected": True, "pairs": count}
    if req.person_a_id is None or req.person_b_id is None:
        raise HTTPException(status_code=400, detail="请提供至少两位人物标识")
    ok = idx.reject_person_merge(req.person_a_id, req.person_b_id)
    if not ok:
        raise HTTPException(status_code=404, detail="找不到对应的人物分组")
    return {"rejected": True, "pairs": 1}


@app.get("/api/people/graph")
def api_people_graph(
    min_shared: int = Query(default=1, ge=1, le=50),
    folder: Optional[str] = Query(default=None),
) -> dict[str, Any]:
    idx = get_indexer()
    return idx.get_people_graph(min_shared=min_shared, folder=folder)


@app.get("/api/people/co-photos")
def api_people_co_photos(
    person_a: int = Query(...),
    person_b: int = Query(...),
    folder: Optional[str] = Query(default=None),
    limit: int = Query(default=80, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    idx = get_indexer()
    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    payload = idx.co_occurrence_photos(
        person_a=person_a,
        person_b=person_b,
        folder=norm_folder,
        limit=limit,
        offset=offset,
    )
    if payload["person_a"] is None or payload["person_b"] is None:
        raise HTTPException(status_code=404, detail="找不到对应的人物分组")
    return {
        **payload,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


@app.get("/api/people/{person_id}/photos")
def api_person_photos(
    person_id: int,
    q: str = Query(default=""),
    folder: Optional[str] = Query(default=None),
    limit: int = Query(default=80, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    fold_similar: bool = Query(default=False),
    include_low_confidence: bool = Query(default=True),
    only_low_confidence: bool = Query(default=False),
) -> dict[str, Any]:
    idx = get_indexer()
    person = idx.get_person(person_id)
    if person is None:
        raise HTTPException(status_code=404, detail="找不到该人物分组")

    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    query_text = q.strip()
    if query_text:
        _require_core_models()
    low_confidence_count = 0
    if query_text and (not include_low_confidence or only_low_confidence):
        all_results = idx.person_photos(
            person_id=person_id,
            query_text=query_text,
            engine=get_engine(),
            folder=norm_folder,
            limit=max(offset + limit + 1, 200),
            offset=0,
            fold_similar=fold_similar,
        )
        hi = [r for r in all_results if r.get("confidence", "high") == "high"]
        lo = [r for r in all_results if r.get("confidence", "high") != "high"]
        if only_low_confidence:
            results = lo[offset : offset + limit]
            has_more = (offset + limit) < len(lo)
            total_scope = len(lo)
            low_confidence_count = len(lo)
        else:
            results = hi[offset : offset + limit]
            has_more = (offset + limit) < len(hi)
            total_scope = len(hi)
            low_confidence_count = len(lo)
    else:
        raw_results = idx.person_photos(
            person_id=person_id,
            query_text=query_text,
            engine=get_engine() if query_text else None,
            folder=norm_folder,
            limit=limit + 1 if query_text else limit,
            offset=offset,
            fold_similar=fold_similar,
        )
        if query_text:
            has_more = len(raw_results) > limit
            results = raw_results[:limit]
            total_scope = offset + len(results) + (1 if has_more else 0)
        else:
            results = raw_results
            total_scope = idx.count_person_photos(
                person_id, folder=norm_folder, fold_similar=fold_similar
            )
            has_more = (offset + len(results)) < total_scope
    return {
        "person": person,
        "query": query_text,
        "results": results,
        "total_in_scope": total_scope,
        "has_more": has_more,
        "low_confidence_count": low_confidence_count,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


@app.post("/api/people/{person_id}/rename")
def api_person_rename(person_id: int, req: RenamePersonRequest) -> dict[str, Any]:
    idx = get_indexer()
    updated = idx.rename_person(person_id, req.name)
    if updated is None:
        raise HTTPException(status_code=404, detail="找不到该人物分组")
    return {"person": updated}


@app.get("/api/face/{face_id}")
def api_face(face_id: int) -> FileResponse:
    avatar_path = get_indexer().faces_dir / f"{face_id}.webp"
    if not avatar_path.exists():
        raise HTTPException(status_code=404, detail="找不到人物头像")
    return FileResponse(
        avatar_path,
        media_type="image/webp",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@app.get("/api/videos/search")
def api_videos_search(
    q: str = Query(default=""),
    folder: Optional[str] = Query(default=None),
    limit: int = Query(default=60, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    include_low_confidence: bool = Query(default=True),
    only_low_confidence: bool = Query(default=False),
) -> dict[str, Any]:
    idx = get_indexer()
    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    query_text = q.strip()
    if query_text:
        _require_core_models()
    if query_text and (not include_low_confidence or only_low_confidence):
        payload = idx.search_videos(
            query_text=query_text,
            engine=get_engine(),
            folder=norm_folder,
            limit=max(offset + limit + 1, 120),
            offset=0,
        )
        all_v = payload["results"]
        hi = [v for v in all_v if v.get("confidence", "high") == "high"]
        lo = [v for v in all_v if v.get("confidence", "high") != "high"]
        if only_low_confidence:
            return {
                "query": query_text,
                "results": lo[offset : offset + limit],
                "total_in_scope": len(lo),
                "has_more": (offset + limit) < len(lo),
                "low_confidence_count": len(lo),
                "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
            }
        return {
            "query": query_text,
            "results": hi[offset : offset + limit],
            "total_in_scope": len(hi),
            "has_more": (offset + limit) < len(hi),
            "low_confidence_count": len(lo),
            "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
        }
    payload = idx.search_videos(
        query_text=query_text,
        engine=get_engine() if query_text else None,
        folder=norm_folder,
        limit=limit,
        offset=offset,
    )
    return {
        "query": query_text,
        "results": payload["results"],
        "total_in_scope": payload["total_in_scope"],
        "has_more": payload.get("has_more", False),
        "low_confidence_count": 0,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


@app.get("/api/video/frame/{frame_id}")
def api_video_frame(frame_id: int) -> FileResponse:
    thumb_path = get_indexer().get_video_frame_path(frame_id)
    if not thumb_path.exists():
        raise HTTPException(status_code=404, detail="找不到视频预览图")
    return FileResponse(
        thumb_path,
        media_type="image/webp",
        headers={"Cache-Control": "public, max-age=86400"},
    )


_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


@app.get("/api/video/stream/{video_id}")
def api_video_stream(video_id: int, request: Request) -> Response:
    video = get_indexer().get_video(video_id)
    if video is None:
        raise HTTPException(status_code=404, detail="找不到该视频记录")
    target = Path(video["path"])
    if not target.exists():
        raise HTTPException(status_code=404, detail="原视频文件已被移动或删除")
    media_map = {
        ".mp4": "video/mp4",
        ".m4v": "video/mp4",
        ".mov": "video/quicktime",
        ".webm": "video/webm",
        ".mkv": "video/x-matroska",
        ".avi": "video/x-msvideo",
    }
    media_type = media_map.get(str(video["ext"]).lower(), "video/mp4")
    file_size = target.stat().st_size
    range_hdr = (request.headers.get("range") or "").strip()

    if range_hdr:
        m = _RANGE_RE.match(range_hdr)
        if m:
            s_str, e_str = m.group(1), m.group(2)
            if s_str == "" and e_str != "":
                suffix_len = int(e_str)
                start = max(0, file_size - suffix_len)
                end = file_size - 1
            else:
                start = int(s_str) if s_str else 0
                end = int(e_str) if e_str else file_size - 1
            if start >= file_size or start > end:
                return Response(
                    status_code=416,
                    headers={
                        "Content-Range": f"bytes */{file_size}",
                        "Accept-Ranges": "bytes",
                    },
                )
            end = min(end, file_size - 1)
            chunk_len = end - start + 1

            def _iter_range(p: Path, offset: int, length: int):
                with p.open("rb") as fh:
                    fh.seek(offset)
                    rem = length
                    while rem > 0:
                        data = fh.read(min(256 * 1024, rem))
                        if not data:
                            break
                        rem -= len(data)
                        yield data

            return StreamingResponse(
                _iter_range(target, start, chunk_len),
                status_code=206,
                media_type=media_type,
                headers={
                    "Content-Range": f"bytes {start}-{end}/{file_size}",
                    "Accept-Ranges": "bytes",
                    "Content-Length": str(chunk_len),
                },
            )

    return FileResponse(
        target,
        media_type=media_type,
        headers={"Accept-Ranges": "bytes"},
    )


@app.post("/api/video/reveal/{video_id}")
def api_video_reveal(video_id: int) -> dict[str, str]:
    video = get_indexer().get_video(video_id)
    if video is None:
        raise HTTPException(status_code=404, detail="找不到该视频")
    target = Path(video["path"])
    if not target.exists():
        raise HTTPException(status_code=404, detail="文件已不在原路径")
    _reveal_in_file_manager(target)
    return {"status": "ok"}


@app.get("/api/flaws")
def api_flaws(
    kind: str = Query(default="all"),
    folder: Optional[str] = Query(default=None),
    limit: int = Query(default=80, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    idx = get_indexer()
    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    payload = idx.list_flaws(kind=kind, folder=norm_folder, limit=limit, offset=offset)
    return {
        "kind": kind,
        "results": payload["results"],
        "counts": payload["counts"],
        "total_in_scope": payload.get("total_matching", len(payload["results"])),
        "has_more": payload.get("has_more", False),
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


@app.get("/api/similar-groups")
def api_similar_groups(
    folder: Optional[str] = Query(default=None),
    limit: int = Query(default=15, ge=1, le=60),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    idx = get_indexer()
    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    payload = idx.list_similar_groups(folder=norm_folder, limit=limit, offset=offset)
    return {
        **payload,
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


@app.post("/api/similar-groups/dismiss")
def api_similar_groups_dismiss(req: SimilarGroupDismissRequest) -> dict[str, Any]:
    idx = get_indexer()
    ok = idx.dismiss_similar_group(req.group_key)
    if not ok:
        raise HTTPException(status_code=400, detail="无效的分组标识")
    return {"dismissed": True, "total_similar_groups": idx.total_similar_groups}


@app.post("/api/flaws/{photo_id}/dismiss")
def api_flaw_dismiss(photo_id: int) -> dict[str, int]:
    idx = get_indexer()
    return {"dismissed": idx.dismiss_flaw(photo_id)}


def _index_status(idx: PhotoIndexer) -> dict[str, Any]:
    with _index_jobs_lock:
        return {
            **idx.get_progress(),
            **{key: _index_jobs[key] for key in ("queued", "running", "revision", "error")},
        }


def _queue_index_sync(folders: Optional[list[str]], *, manual: bool = False) -> bool:
    with _index_jobs_lock:
        if manual and _index_jobs["manual_pending"]:
            return False
        if not _index_jobs["queued"] and not _index_jobs["running"]:
            _index_jobs["error"] = None
        _index_jobs["queued"] += 1
        if manual:
            _index_jobs["manual_pending"] = True
        try:
            _submit_bg_task(_run_sync_in_bg, folders, manual)
        except Exception:
            _index_jobs["queued"] -= 1
            if manual:
                _index_jobs["manual_pending"] = False
            raise
        return True


def _run_sync_in_bg(folders: Optional[list[str]], manual: bool) -> None:
    with _index_jobs_lock:
        _index_jobs["queued"] -= 1
        _index_jobs["running"] = True
    error = None
    try:
        idx = get_indexer()
        with idx._progress_lock:
            idx._progress["last_error"] = None
        idx.engine = get_engine()
        if idx.face_analyzer is None:
            try:
                idx.face_analyzer = get_face_analyzer()
            except Exception:
                pass
        idx.sync_folders(folders)
        error = idx.get_progress().get("last_error")
        _persist_npu_counter()
    except Exception as exc:
        error = str(exc)[:160] or type(exc).__name__
    finally:
        with _index_jobs_lock:
            if error:
                _index_jobs["error"] = error
            _index_jobs["running"] = False
            _index_jobs["revision"] += 1
            if manual:
                _index_jobs["manual_pending"] = False


@app.post("/api/folders/add")
def api_folders_add(req: FolderRequest) -> dict[str, Any]:
    _require_core_models()
    raw = req.folder.strip().strip('"').strip("'")
    if not raw:
        raise HTTPException(status_code=400, detail="请输入有效的文件夹路径")
    target = Path(raw)
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=400, detail="文件夹不存在或无法访问")
    idx = get_indexer()
    norm = idx.register_folder(target)
    if _folder_watcher is not None:
        _folder_watcher.refresh_baseline([norm])
    _queue_index_sync([norm])
    return {"folder": norm, "name": Path(norm).name or norm}


def get_folder_discoverer() -> FolderDiscoverer:
    global _folder_discoverer
    if _folder_discoverer is None:
        _folder_discoverer = FolderDiscoverer()
    return _folder_discoverer


@app.get("/api/folders/discover")
def api_folders_discover(
    refresh: bool = Query(default=False),
    limit: int = Query(default=10, ge=1, le=20),
) -> dict[str, Any]:
    idx = get_indexer()
    indexed = [f["folder"] for f in idx.get_folders()]
    return get_folder_discoverer().discover(
        indexed_folders=indexed,
        limit=limit,
        refresh=refresh,
    )


@app.post("/api/folders/add-batch")
def api_folders_add_batch(req: FolderBatchRequest) -> dict[str, Any]:
    _require_core_models()
    idx = get_indexer()
    added: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in req.folders:
        raw = str(item).strip().strip('"').strip("'")
        if not raw:
            continue
        target = Path(raw)
        if not target.exists() or not target.is_dir():
            continue
        norm = idx.register_folder(target)
        if norm in seen:
            continue
        seen.add(norm)
        added.append({"folder": norm, "name": Path(norm).name or norm})
    if not added:
        raise HTTPException(status_code=400, detail="未找到可添加的有效文件夹")
    norms = [a["folder"] for a in added]
    if _folder_watcher is not None:
        _folder_watcher.refresh_baseline(norms)
    _queue_index_sync(norms)
    return {"added": added, "count": len(added)}


@app.post("/api/folders/remove")
def api_folders_remove(req: FolderRequest) -> dict[str, Any]:
    idx = get_indexer()
    _require_not_syncing(idx)
    removed = idx.remove_folder(req.folder)
    return {"removed_photos": removed, "folders": idx.get_folders()}


@app.post("/api/folders/pick")
def api_folders_pick() -> dict[str, Any]:
    _require_core_models()
    try:
        chosen = pick_folder_subprocess()
    except OSError as exc:
        raise HTTPException(status_code=500, detail=f"无法打开系统文件夹选择窗口：{exc}") from exc
    if not chosen:
        return {"cancelled": True}
    target = Path(chosen)
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=400, detail="所选文件夹不存在或无法访问")
    idx = get_indexer()
    norm = idx.register_folder(target)
    if _folder_watcher is not None:
        _folder_watcher.refresh_baseline([norm])
    _queue_index_sync([norm])
    return {"cancelled": False, "folder": norm, "name": Path(norm).name or norm}


@app.post("/api/reindex")
def api_reindex() -> dict[str, str]:
    _require_core_models()
    queued = _queue_index_sync(None, manual=True)
    return {"status": "queued" if queued else "already_queued"}


@app.post("/api/benchmark")
def api_benchmark() -> JSONResponse:
    _require_core_models()
    if not _benchmark_lock.acquire(blocking=False):
        raise HTTPException(status_code=409, detail="正在压测中，请稍候")
    try:
        eng = get_engine()
        res = eng.run_npu_benchmark(seconds=10.0)
        _persist_npu_counter()
        return JSONResponse(res)
    finally:
        _benchmark_lock.release()


@app.post("/api/device")
def api_switch_device(req: SwitchDeviceRequest) -> dict[str, Any]:
    global _engine, _face_analyzer, _custom_switched
    _require_core_models()
    idx = get_indexer()
    if idx.is_syncing or idx.get_progress().get("indexing") or _benchmark_lock.locked():
        raise HTTPException(status_code=409, detail="正在后台扫描或压测中，请稍候再切换计算设备")

    target = req.device.strip()
    cur_options = _engine.get_device_options() if _engine is not None else list_device_options()
    valid_ids = {opt["id"] for opt in cur_options}
    if target not in valid_ids:
        raise HTTPException(status_code=400, detail="不支持的计算设备选项")

    with _engine_lock:
        if _engine is not None:
            _persist_npu_counter()
            _engine.close()
            _engine = None
        _face_analyzer = None
        new_eng, new_face = _build_engine_and_faces(idx, target)
        _engine = new_eng
        _face_analyzer = new_face
        idx.engine = new_eng
        idx.face_analyzer = new_face
        idx.set_meta("device_preference", target)
        _custom_switched = True

    hw = new_eng.telemetry.snapshot()
    device_name = (
        (hw.get("device_name") or new_eng.active_device_name)
        if new_eng.accel_mode == "npu"
        else new_eng.active_device_name
    )
    return {
        "device_pref": new_eng.device_pref,
        "accel_mode": new_eng.accel_mode,
        "accel_label": new_eng.accel_label,
        "device_name": device_name,
        "npu_cores": new_eng.npu_cores,
        "devices": new_eng.get_device_options(),
    }


@app.get("/api/models/packs")
def api_model_packs() -> dict[str, Any]:
    return {"packs": _list_model_packs()}


@app.post("/api/models/packs/{pack_id}/download")
def api_model_pack_download(pack_id: str) -> dict[str, Any]:
    mm = get_model_manager()
    try:
        started = mm.start_download(pack_id, on_complete=_on_pack_ready)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"started": started, "packs": _list_model_packs()}


@app.delete("/api/models/packs/{pack_id}")
def api_model_pack_remove(pack_id: str) -> dict[str, Any]:
    global _face_analyzer, _ocr_analyzer
    mm = get_model_manager()
    idx = get_indexer()
    if pack_id == "anime":
        with _anime_pack_lock:
            if not mm.is_pack_installed(pack_id):
                raise HTTPException(status_code=409, detail="Anime pack is not installed")
            idx.set_anime_analyzer(None)
            try:
                removed = mm.remove_pack(pack_id)
            except ValueError as exc:
                idx.set_anime_analyzer(mm.anime_tagger())
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        return {"removed": removed, "packs": _list_model_packs()}
    if pack_id == "cutout":
        global _cutout_engine
        with _cutout_lock:
            if _cutout_engine is not None:
                _cutout_engine.close()
                _cutout_engine = None
    _require_not_syncing(idx)
    if pack_id == "faces":
        with _engine_lock:
            _face_analyzer = None
            idx.face_analyzer = None
    elif pack_id == "ocr":
        _ocr_analyzer = None
        idx.ocr_analyzer = None
    try:
        removed = mm.remove_pack(pack_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"removed": removed, "packs": _list_model_packs()}


@app.get("/api/update/status")
def api_update_status() -> dict[str, Any]:
    return {**get_update_manager().status(), "auto_check": _auto_update_check_enabled()}


@app.post("/api/update/check")
def api_update_check() -> dict[str, Any]:
    return {**get_update_manager().check(), "auto_check": _auto_update_check_enabled()}


@app.post("/api/update/download")
def api_update_download() -> dict[str, Any]:
    mgr = get_update_manager()
    try:
        started = mgr.start_download()
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {"started": started, **mgr.status()}


@app.post("/api/update/settings")
def api_update_settings(req: UpdateSettingsRequest) -> dict[str, Any]:
    get_indexer().set_meta("auto_update_check", "1" if req.auto_check else "0")
    return {"auto_check": bool(req.auto_check)}


@app.post("/api/settings/auto-watch")
def api_set_auto_watch(req: AutoWatchRequest) -> dict[str, Any]:
    idx = get_indexer()
    idx.set_meta("auto_watch_enabled", "1" if req.enabled else "0")
    watcher = get_folder_watcher()
    if watcher is not None:
        watcher.set_enabled(req.enabled)
        return watcher.snapshot()
    return {"enabled": bool(req.enabled), "watching_count": 0, "last_auto_sync_at": 0}


@app.get("/api/tags")
def api_list_tags() -> dict[str, Any]:
    idx = get_indexer()
    return {"tags": idx.list_tags(), "total_favorites": idx.total_favorites}


@app.get("/api/locations")
def api_list_locations() -> dict[str, Any]:
    idx = get_indexer()
    return {"locations": idx.list_locations()}


@app.post("/api/photos/favorite")
def api_photos_favorite(req: FavoriteRequest) -> dict[str, Any]:
    idx = get_indexer()
    updated = idx.set_favorites(req.photo_ids, req.favorite)
    return {"updated": updated, "total_favorites": idx.total_favorites}


@app.post("/api/photos/tags")
def api_photos_tags(req: TagsUpdateRequest) -> dict[str, Any]:
    idx = get_indexer()
    res = idx.update_tags(req.photo_ids, add_tags=req.add_tags, remove_tags=req.remove_tags)
    return res


@app.post("/api/photos/export")
def api_photos_export(req: ExportPhotosRequest) -> dict[str, Any]:
    idx = get_indexer()
    ids = sorted({int(pid) for pid in req.photo_ids if int(pid) > 0})
    if not ids:
        raise HTTPException(status_code=400, detail="请先选择要导出的照片")

    raw_dest = (req.dest_dir or "").strip().strip('"').strip("'")
    if not raw_dest:
        try:
            picked = pick_folder_subprocess()
        except OSError as exc:
            raise HTTPException(status_code=500, detail=f"无法打开导出目录选择器：{exc}") from exc
        if not picked:
            return {"cancelled": True, "exported": 0}
        raw_dest = picked

    dest_root = Path(raw_dest)
    if not dest_root.is_absolute():
        raise HTTPException(status_code=400, detail="导出目录必须是绝对路径")
    resolved_dest = dest_root.resolve()
    if resolved_dest == resolved_dest.parent:
        raise HTTPException(status_code=400, detail="不能直接导出到磁盘根目录")
    try:
        resolved_dest.mkdir(parents=True, exist_ok=True)
    except OSError as exc:
        raise HTTPException(status_code=400, detail=f"无法创建导出目录：{exc}") from exc

    exported = 0
    missing = 0
    failed: list[str] = []
    for pid in ids:
        photo = idx.get_photo(pid)
        if photo is None:
            missing += 1
            continue
        src = Path(photo["path"])
        if not src.exists():
            missing += 1
            continue
        target = resolved_dest / src.name
        counter = 1
        while target.exists():
            target = resolved_dest / f"{src.stem}_{counter}{src.suffix}"
            counter += 1
        try:
            shutil.copy2(src, target)
            exported += 1
        except OSError as exc:
            failed.append(f"{src.name}: {exc}")

    if _folder_watcher is not None and exported > 0:
        norm_dest = normalize_dir_path(resolved_dest)
        watched = [f["folder"] for f in idx.get_folders()]
        hit_watched = [wf for wf in watched if norm_dest == wf or norm_dest.startswith(wf + os.sep)]
        if hit_watched:
            _folder_watcher.refresh_baseline(hit_watched)

    return {
        "cancelled": False,
        "dest_dir": str(resolved_dest),
        "exported": exported,
        "missing": missing,
        "failed": failed,
    }


def _find_paired_raw_siblings(photo_path: Path) -> list[Path]:
    """Return same-stem RAW files alongside a standard JPEG/HEIC/PNG photo."""
    if photo_path.suffix.lower() not in STANDARD_IMAGE_EXTS:
        return []
    parent = photo_path.parent
    if not parent.is_dir():
        return []
    stem_low = photo_path.stem.lower()
    siblings: list[Path] = []
    try:
        with os.scandir(parent) as it:
            for entry in it:
                if not entry.is_file(follow_symlinks=False):
                    continue
                cand = Path(entry.path)
                if cand.stem.lower() == stem_low and cand.suffix.lower() in RAW_IMAGE_EXTS:
                    siblings.append(cand)
    except OSError:
        return []
    return siblings


@app.post("/api/photos/trash")
def api_photos_trash(req: TrashPhotosRequest) -> dict[str, Any]:
    idx = get_indexer()
    _require_not_syncing(idx)
    ids = sorted({int(pid) for pid in req.photo_ids if int(pid) > 0})
    if not ids:
        raise HTTPException(status_code=400, detail="请先选择要移入回收站的照片")

    trashed_ids: list[int] = []
    paired_trashed = 0
    failed: list[str] = []
    touched_folders: set[str] = set()
    for pid in ids:
        photo = idx.get_photo(pid)
        if photo is None:
            continue
        if photo.get("folder"):
            touched_folders.add(str(photo["folder"]))
        p = Path(photo["path"])
        if not p.exists():
            trashed_ids.append(pid)
            continue
        try:
            move_to_trash(p)
            trashed_ids.append(pid)
        except Exception as exc:
            failed.append(f"{p.name}: {exc}")
            continue

        for raw_sib in _find_paired_raw_siblings(p):
            try:
                move_to_trash(raw_sib)
                paired_trashed += 1
            except Exception as exc:
                failed.append(f"{raw_sib.name}: {exc}")

    removed_index = idx.remove_photo_ids(trashed_ids) if trashed_ids else 0
    if _folder_watcher is not None and touched_folders:
        _folder_watcher.refresh_baseline(list(touched_folders))
    if not trashed_ids and failed:
        raise HTTPException(status_code=500, detail=failed[0])
    return {
        "trashed": len(trashed_ids),
        "paired_trashed": paired_trashed,
        "removed_index": removed_index,
        "failed": failed,
        "total_photos": idx.total_photos,
    }
