"""FastAPI backend for Local AMD NPU Semantic Photo, Face, Flaw, and Video Search."""

from __future__ import annotations

import base64
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import AsyncIterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from app.face_analyzer import FaceAnalyzer
from app.indexer import PhotoIndexer, normalize_dir_path
from app.npu_engine import NpuClipEngine, list_device_options
from app.ocr_analyzer import LocalOcrAnalyzer
from app.raw_utils import RAW_IMAGE_EXTS, load_preview_jpeg_bytes

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
THUMBS_DIR = DATA_DIR / "thumbs"
FACES_DIR = DATA_DIR / "faces"
VIDEO_THUMBS_DIR = DATA_DIR / "video_thumbs"
STATIC_DIR = Path(__file__).resolve().parent / "static"
DB_PATH = DATA_DIR / "photos.db"

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_IS_WINDOWS = sys.platform == "win32"

_engine: Optional[NpuClipEngine] = None
_face_analyzer: Optional[FaceAnalyzer] = None
_ocr_analyzer: Optional[LocalOcrAnalyzer] = None
_indexer: Optional[PhotoIndexer] = None
_custom_switched = False
_engine_lock = threading.Lock()
_bg_executor = ThreadPoolExecutor(max_workers=1)
_benchmark_lock = threading.Lock()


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


class RenamePersonRequest(BaseModel):
    name: str


class SwitchDeviceRequest(BaseModel):
    device: str


@asynccontextmanager
async def _lifespan(_app: FastAPI) -> AsyncIterator[None]:
    global _engine, _face_analyzer
    idx = get_indexer()
    threading.Thread(target=get_engine, daemon=True).start()
    _ = idx.total_photos
    try:
        yield
    finally:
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


@app.get("/", include_in_schema=False)
def read_root() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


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

    return {
        "npu_ready": npu_ready,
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
        "folders": idx.get_folders(),
        "indexing": idx.get_progress(),
        "benchmark": bench,
    }


@app.get("/api/search")
def api_search(
    q: str = Query(default=""),
    folder: Optional[str] = Query(default=None),
    limit: int = Query(default=60, ge=1, le=200),
    mode: str = Query(default="latest"),
) -> dict[str, Any]:
    idx = get_indexer()
    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    query_text = q.strip()

    if not query_text:
        results = idx.browse(folder=norm_folder, limit=limit, mode=mode)
        folders = idx.get_folders()
        scope_count = (
            next((f["count"] for f in folders if f["folder"] == norm_folder), 0)
            if norm_folder
            else idx.total_photos
        )
        return {
            "query": "",
            "results": results,
            "total_in_scope": scope_count,
            "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
        }

    eng = get_engine()
    results = idx.search_photos(query_text, eng, folder=norm_folder, limit=limit)
    return {
        "query": query_text,
        "results": results,
        "total_in_scope": len(results),
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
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

    if file_path.suffix.lower() in RAW_IMAGE_EXTS:
        jpeg_bytes = load_preview_jpeg_bytes(file_path)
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
    if os.name == "nt":
        subprocess.Popen(
            ["explorer.exe", f'/select,"{target}"'],
            creationflags=_NO_WINDOW,
        )
    return {"status": "ok"}


@app.get("/api/people")
def api_people() -> dict[str, Any]:
    idx = get_indexer()
    return {"people": idx.list_people()}


@app.get("/api/people/{person_id}/photos")
def api_person_photos(
    person_id: int,
    q: str = Query(default=""),
    folder: Optional[str] = Query(default=None),
    limit: int = Query(default=80, ge=1, le=200),
) -> dict[str, Any]:
    idx = get_indexer()
    person = idx.get_person(person_id)
    if person is None:
        raise HTTPException(status_code=404, detail="找不到该人物分组")

    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    query_text = q.strip()
    results = idx.person_photos(
        person_id=person_id,
        query_text=query_text,
        engine=get_engine() if query_text else None,
        folder=norm_folder,
        limit=limit,
    )
    return {
        "person": person,
        "query": query_text,
        "results": results,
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
) -> dict[str, Any]:
    idx = get_indexer()
    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    query_text = q.strip()
    payload = idx.search_videos(
        query_text=query_text,
        engine=get_engine() if query_text else None,
        folder=norm_folder,
        limit=limit,
    )
    return {
        "query": query_text,
        "results": payload["results"],
        "total_in_scope": payload["total_in_scope"],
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


@app.get("/api/video/stream/{video_id}")
def api_video_stream(video_id: int) -> FileResponse:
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
    return FileResponse(
        target,
        media_type=media_map.get(str(video["ext"]).lower(), "video/mp4"),
    )


@app.post("/api/video/reveal/{video_id}")
def api_video_reveal(video_id: int) -> dict[str, str]:
    video = get_indexer().get_video(video_id)
    if video is None:
        raise HTTPException(status_code=404, detail="找不到该视频")
    target = Path(video["path"])
    if not target.exists():
        raise HTTPException(status_code=404, detail="文件已不在原路径")
    if os.name == "nt":
        subprocess.Popen(
            ["explorer.exe", f'/select,"{target}"'],
            creationflags=_NO_WINDOW,
        )
    return {"status": "ok"}


@app.get("/api/flaws")
def api_flaws(
    kind: str = Query(default="all"),
    folder: Optional[str] = Query(default=None),
    limit: int = Query(default=80, ge=1, le=200),
) -> dict[str, Any]:
    idx = get_indexer()
    norm_folder = normalize_dir_path(folder) if folder else None
    t0 = time.perf_counter()
    payload = idx.list_flaws(kind=kind, folder=norm_folder, limit=limit)
    return {
        "kind": kind,
        "results": payload["results"],
        "counts": payload["counts"],
        "elapsed_ms": round((time.perf_counter() - t0) * 1000, 1),
    }


@app.post("/api/flaws/{photo_id}/dismiss")
def api_flaw_dismiss(photo_id: int) -> dict[str, int]:
    idx = get_indexer()
    return {"dismissed": idx.dismiss_flaw(photo_id)}


def _run_sync_in_bg(folders: Optional[list[str]] = None) -> None:
    idx = get_indexer()
    try:
        eng = get_engine()
        idx.engine = eng
        if idx.face_analyzer is None:
            try:
                idx.face_analyzer = get_face_analyzer()
            except Exception:
                pass
        idx.sync_folders(folders)
        _persist_npu_counter()
    except Exception as exc:
        with idx._progress_lock:
            idx._progress["indexing"] = False
            idx._progress["last_error"] = str(exc)[:160]


def _build_windows_folder_picker_ps(output_file: str) -> str:
    escaped = output_file.replace("'", "''")
    return (
        "$outFile = '" + escaped + "'\n"
        "$ProgressPreference = 'SilentlyContinue'\n"
        "Add-Type -AssemblyName System.Windows.Forms\n"
        "Add-Type -AssemblyName System.Drawing\n"
        'Add-Type @"\n'
        "using System;\n"
        "using System.Runtime.InteropServices;\n"
        "public static class WinFg {\n"
        '    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();\n'
        '    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId('
        "IntPtr hWnd, out uint pid);\n"
        '    [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();\n'
        '    [DllImport("user32.dll")] public static extern bool AttachThreadInput('
        "uint idAttach, uint idAttachTo, bool fAttach);\n"
        '    [DllImport("user32.dll")] public static extern bool SetForegroundWindow('
        "IntPtr hWnd);\n"
        '    [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);\n'
        '    [DllImport("user32.dll")] public static extern bool SetWindowPos('
        "IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);\n"
        "    public static void ForceFront(IntPtr hWnd) {\n"
        "        IntPtr fg = GetForegroundWindow();\n"
        "        uint dummy;\n"
        "        uint fgTid = GetWindowThreadProcessId(fg, out dummy);\n"
        "        uint curTid = GetCurrentThreadId();\n"
        "        if (fgTid != 0 && fgTid != curTid) { AttachThreadInput(curTid, fgTid, true); }\n"
        "        SetWindowPos(hWnd, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);\n"
        "        BringWindowToTop(hWnd);\n"
        "        SetForegroundWindow(hWnd);\n"
        "        if (fgTid != 0 && fgTid != curTid) { AttachThreadInput(curTid, fgTid, false); }\n"
        "    }\n"
        "}\n"
        '"@\n'
        "[System.Windows.Forms.Application]::EnableVisualStyles()\n"
        "$f = New-Object System.Windows.Forms.Form\n"
        "$f.TopMost = $true\n"
        "$f.ShowInTaskbar = $true\n"
        "$f.Text = '选择照片文件夹'\n"
        "$f.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::None\n"
        "$f.Size = New-Object System.Drawing.Size(1, 1)\n"
        "$f.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen\n"
        "$f.Opacity = 0.01\n"
        "$f.Show()\n"
        "[WinFg]::ForceFront($f.Handle)\n"
        "$d = New-Object System.Windows.Forms.FolderBrowserDialog\n"
        "$d.Description = '选择要加入搜索的照片文件夹'\n"
        "try {\n"
        "    if ($d.ShowDialog($f) -eq [System.Windows.Forms.DialogResult]::OK "
        "-and $d.SelectedPath) {\n"
        "        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)\n"
        "        [System.IO.File]::WriteAllText($outFile, $d.SelectedPath, $utf8NoBom)\n"
        "    }\n"
        "} finally {\n"
        "    $f.Dispose()\n"
        "}\n"
    )


def _pick_folder_dialog() -> Optional[str]:
    if _IS_WINDOWS:
        ps_exe = (
            shutil.which("powershell.exe")
            or shutil.which("powershell")
            or r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
        )
        with tempfile.TemporaryDirectory() as tmp_dir:
            out_file = Path(tmp_dir) / "picked_folder.txt"
            ps_script = _build_windows_folder_picker_ps(str(out_file))
            encoded = base64.b64encode(ps_script.encode("utf-16le")).decode("ascii")
            try:
                subprocess.run(
                    [
                        ps_exe,
                        "-NoProfile",
                        "-NonInteractive",
                        "-STA",
                        "-EncodedCommand",
                        encoded,
                    ],
                    stdin=subprocess.DEVNULL,
                    capture_output=True,
                    creationflags=_NO_WINDOW,
                    timeout=300,
                )
            except subprocess.TimeoutExpired:
                return None
            except OSError as exc:
                raise HTTPException(
                    status_code=500, detail=f"无法打开系统文件夹选择窗口：{exc}"
                ) from exc
            if out_file.exists():
                return out_file.read_text(encoding="utf-8-sig").strip() or None
            return None

    script = (
        "import tkinter as tk; from tkinter import filedialog; "
        "root = tk.Tk(); root.withdraw(); root.attributes('-topmost', True); "
        "path = filedialog.askdirectory(mustexist=True, title='选择要加入搜索的照片文件夹'); "
        "print(path or '', end='')"
    )
    try:
        proc = subprocess.run(
            [sys.executable, "-c", script],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=_NO_WINDOW,
            timeout=300,
        )
    except subprocess.TimeoutExpired:
        return None
    except OSError as exc:
        raise HTTPException(
            status_code=500, detail=f"无法打开系统文件夹选择窗口：{exc}"
        ) from exc
    return proc.stdout.strip() or None


@app.post("/api/folders/add")
def api_folders_add(req: FolderRequest) -> dict[str, Any]:
    raw = req.folder.strip().strip('"').strip("'")
    if not raw:
        raise HTTPException(status_code=400, detail="请输入有效的文件夹路径")
    target = Path(raw)
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=400, detail="文件夹不存在或无法访问")
    idx = get_indexer()
    norm = idx.register_folder(target)
    _bg_executor.submit(_run_sync_in_bg, [norm])
    return {"folder": norm, "name": Path(norm).name or norm}


@app.post("/api/folders/remove")
def api_folders_remove(req: FolderRequest) -> dict[str, Any]:
    idx = get_indexer()
    removed = idx.remove_folder(req.folder)
    return {"removed_photos": removed}


@app.post("/api/folders/pick")
def api_folders_pick() -> dict[str, Any]:
    chosen = _pick_folder_dialog()
    if not chosen:
        return {"cancelled": True}
    target = Path(chosen)
    if not target.exists() or not target.is_dir():
        raise HTTPException(status_code=400, detail="所选文件夹不存在或无法访问")
    idx = get_indexer()
    norm = idx.register_folder(target)
    _bg_executor.submit(_run_sync_in_bg, [norm])
    return {"cancelled": False, "folder": norm, "name": Path(norm).name or norm}


@app.post("/api/reindex")
def api_reindex() -> dict[str, str]:
    _bg_executor.submit(_run_sync_in_bg, None)
    return {"status": "started"}


@app.post("/api/benchmark")
def api_benchmark() -> JSONResponse:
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
    idx = get_indexer()
    if idx.get_progress().get("indexing") or _benchmark_lock.locked():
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
