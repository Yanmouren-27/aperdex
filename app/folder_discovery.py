"""Fast local photo-folder discovery (Everything / Spotlight / concurrent scanner)."""

from __future__ import annotations

import concurrent.futures
import ctypes
import ntpath
import os
import posixpath
import shutil
import subprocess
import sys
import threading
import time
from collections import Counter
from pathlib import Path
from typing import Any, Iterable, Optional

IMAGE_EXTS = {
    ".jpg", ".jpeg", ".png", ".webp", ".bmp", ".heic", ".heif",
    ".arw", ".cr2", ".cr3", ".nef", ".dng", ".raf", ".orf", ".rw2", ".pef", ".srw",
}
VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".avi", ".m4v", ".webm"}
MEDIA_EXTS = IMAGE_EXTS | VIDEO_EXTS

_SKIP_DIR_NAMES = {
    "windows", "program files", "program files (x86)", "programdata", "appdata",
    "system volume information", "perflogs", "recovery", "msocache", "intel", "amd",
    "nvidia", "drivers", "boot", "efi", "hiberfil.sys", "pagefile.sys", "swapfile.sys",
    "node_modules", "__pycache__", "venv", "env", "site-packages", "dist", "build",
    "target", "vendor", "cache", "caches", "code cache", "gpucache", "shadercache",
    "temp", "tmp", "thumbnails", "thumbs", "thumb", "icons", "icon", "emojis", "emoji",
    "stickers", "textures", "sprites", "shaders", "assets", "resources", "res",
    "steamapps", "steam", "epic games", "riot games", "ubisoft", "blizzard", "wegame",
    "mihoyo", "hoyogame", "genshin impact", "star rail", "zenlesszonezero",
    "android", "gradle", "cargo", "rustup", "huggingface", "torch", "models",
    "mozilla", "google", "microsoft", "adobe", "jetbrains", "vscode", "cursor",
    "customemotion", "fav", "general", "msgattach", "filecache", "avatar", "headimg",
    "library", "applications", "system", "usr", "var", "etc", "bin", "sbin", "opt",
    "private", "dev", "proc", "sys", "run",
}

_SKIP_PATH_FRAGMENTS = (
    "/appdata/", "/program files/", "/program files (x86)/", "/programdata/",
    "/windows/", "/node_modules/", "/.git/", "/.venv/", "/__pycache__/",
    "/filestorage/cache/", "/filestorage/thumb/", "/filestorage/customemotion/",
    "/site-packages/", "/steamapps/", "/recycle.bin/", "/$recycle.bin/",
    "/library/caches/", "/library/application support/",
)


def _path_mod(path: str):
    if "\\" in path and "/" not in path:
        return ntpath
    if path.startswith("/") and "\\" not in path:
        return posixpath
    return os.path


def _norm_key(path: str | Path) -> str:
    s = str(path)
    mod = _path_mod(s)
    return mod.normcase(mod.normpath(s))


def _is_noise_dirname(name: str) -> bool:
    if not name:
        return True
    low = name.lower()
    if low.startswith(".") or low.startswith("$"):
        return True
    return low in _SKIP_DIR_NAMES


def _is_noise_path(path: str) -> bool:
    low = path.replace("\\", "/").lower()
    if not low.endswith("/"):
        low += "/"
    for frag in _SKIP_PATH_FRAGMENTS:
        if frag in low:
            return True
    parts = [p for p in low.split("/") if p]
    # Skip drive letter at index 0 on Windows (e.g. "c:")
    check_parts = parts[1:] if parts and parts[0].endswith(":") else parts
    for part in check_parts:
        if _is_noise_dirname(part):
            return True
    return False


def _find_everything_cli() -> Optional[str]:
    if sys.platform != "win32":
        return None
    found = shutil.which("es") or shutil.which("es.exe")
    if found:
        return found
    pf86 = os.environ.get("ProgramFiles(x86)", r"C:\Program Files (x86)")
    candidates = [
        Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Everything" / "es.exe",
        Path(pf86) / "Everything" / "es.exe",
        Path(os.environ.get("LOCALAPPDATA", "")) / "Everything" / "es.exe",
        Path.home() / "scoop" / "shims" / "es.exe",
    ]
    for cand in candidates:
        try:
            if cand.is_file():
                return str(cand)
        except OSError:
            continue
    return None


def _discover_via_everything(timeout: float = 3.5) -> Optional[tuple[Counter[str], Counter[str]]]:
    es = _find_everything_cli()
    if not es:
        return None
    ext_list = ";".join(ext.lstrip(".") for ext in sorted(MEDIA_EXTS))
    cmd = [es, "-n", "180000", f"ext:{ext_list}"]
    kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "encoding": "utf-8",
        "errors": "ignore",
        "timeout": timeout,
    }
    if sys.platform == "win32" and hasattr(subprocess, "CREATE_NO_WINDOW"):
        kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
    try:
        proc = subprocess.run(cmd, **kwargs)
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0 or not proc.stdout.strip():
        return None
    return _aggregate_file_lines(proc.stdout.splitlines())


def _discover_via_spotlight(timeout: float = 4.0) -> Optional[tuple[Counter[str], Counter[str]]]:
    if sys.platform != "darwin" or not shutil.which("mdfind"):
        return None
    query = "kMDItemContentTypeTree == 'public.image' || kMDItemContentTypeTree == 'public.movie'"
    try:
        proc = subprocess.run(
            ["mdfind", query],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="ignore",
            timeout=timeout,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0 or not proc.stdout.strip():
        return None
    return _aggregate_file_lines(proc.stdout.splitlines())


def _aggregate_file_lines(lines: Iterable[str]) -> tuple[Counter[str], Counter[str]]:
    photos: Counter[str] = Counter()
    videos: Counter[str] = Counter()
    for raw in lines:
        line = raw.strip()
        if not line:
            continue
        ext = os.path.splitext(line)[1].lower()
        if ext not in MEDIA_EXTS:
            continue
        parent = _path_mod(line).dirname(line)
        if not parent or _is_noise_path(parent):
            continue
        if ext in VIDEO_EXTS:
            videos[parent] += 1
        else:
            photos[parent] += 1
    return photos, videos


def _windows_fixed_drives() -> list[Path]:
    if sys.platform != "win32":
        return []
    drives: list[Path] = []
    try:
        kernel32 = ctypes.windll.kernel32
        mask = kernel32.GetLogicalDrives()
        for bit in range(26):
            if not (mask & (1 << bit)):
                continue
            letter = chr(ord("A") + bit)
            root = f"{letter}:\\"
            # DRIVE_FIXED == 3, DRIVE_REMOVABLE == 2
            dtype = kernel32.GetDriveTypeW(root)
            if dtype in (2, 3):
                drives.append(Path(root))
    except Exception:
        return []
    return drives


def default_scan_roots() -> list[Path]:
    """Return high-signal roots for fast photo discovery without scanning OS internals."""
    home = Path.home()
    roots: list[Path] = []
    seen: set[str] = set()

    def _add(p: Path) -> None:
        try:
            if not p.is_dir():
                return
            key = _norm_key(p)
            if key in seen:
                return
            seen.add(key)
            roots.append(p)
        except OSError:
            pass

    for name in ("Pictures", "Desktop", "Downloads", "Videos", "Documents", "OneDrive"):
        _add(home / name)

    if sys.platform == "win32":
        sys_drive = os.path.splitdrive(os.environ.get("SystemRoot", r"C:\Windows"))[0].upper()
        for drv in _windows_fixed_drives():
            if os.path.splitdrive(str(drv))[0].upper() == sys_drive:
                # On system drive, scan user profile subfolders (skipping noise) + non-OS top dirs.
                try:
                    for entry in os.scandir(drv):
                        if entry.is_dir(follow_symlinks=False):
                            low = entry.name.lower()
                            if low == "users" or _is_noise_dirname(entry.name):
                                continue
                            _add(Path(entry.path))
                except OSError:
                    pass
            else:
                _add(drv)
    else:
        _add(home)
    return roots


def _discover_via_scan(
    roots: Optional[list[Path]] = None,
    *,
    time_budget_sec: float = 3.5,
    max_dirs: int = 24000,
    max_depth: int = 7,
) -> tuple[Counter[str], Counter[str], bool]:
    scan_roots = roots if roots is not None else default_scan_roots()
    deadline = time.monotonic() + max(0.3, time_budget_sec)
    photos: Counter[str] = Counter()
    videos: Counter[str] = Counter()
    lock = threading.Lock()
    visited_dirs = 0
    truncated = False

    def _scan_root(root: Path) -> tuple[Counter[str], Counter[str]]:
        nonlocal visited_dirs, truncated
        local_photos: Counter[str] = Counter()
        local_videos: Counter[str] = Counter()
        stack: list[tuple[str, int]] = [(str(root), 0)]
        while stack:
            if time.monotonic() >= deadline:
                with lock:
                    truncated = True
                break
            cur_dir, depth = stack.pop()
            with lock:
                if visited_dirs >= max_dirs:
                    truncated = True
                    break
                visited_dirs += 1
            p_cnt = 0
            v_cnt = 0
            try:
                with os.scandir(cur_dir) as it:
                    for entry in it:
                        try:
                            if entry.is_dir(follow_symlinks=False):
                                if depth < max_depth and not _is_noise_dirname(entry.name):
                                    stack.append((entry.path, depth + 1))
                            elif entry.is_file(follow_symlinks=False):
                                ext = os.path.splitext(entry.name)[1].lower()
                                if ext in VIDEO_EXTS:
                                    v_cnt += 1
                                elif ext in IMAGE_EXTS:
                                    p_cnt += 1
                        except OSError:
                            continue
            except OSError:
                continue
            if p_cnt:
                local_photos[cur_dir] += p_cnt
            if v_cnt:
                local_videos[cur_dir] += v_cnt
        return local_photos, local_videos

    workers = min(6, max(1, len(scan_roots)))
    with concurrent.futures.ThreadPoolExecutor(max_workers=workers) as pool:
        futures = [pool.submit(_scan_root, root) for root in scan_roots]
        for fut in concurrent.futures.as_completed(futures):
            try:
                lp, lv = fut.result()
                photos.update(lp)
                videos.update(lv)
            except Exception:
                continue
    return photos, videos, truncated


def _is_already_indexed(folder: str, indexed_norms: list[str]) -> bool:
    norm = _norm_key(folder)
    sep = _path_mod(folder).sep
    for idx in indexed_norms:
        if norm == idx:
            return True
        prefix = idx if idx.endswith(sep) else idx + sep
        if norm.startswith(prefix):
            return True
    return False


def build_recommendations(
    photos: Counter[str],
    videos: Counter[str],
    *,
    indexed_folders: Iterable[str] = (),
    limit: int = 10,
    min_count: int = 5,
) -> list[dict[str, Any]]:
    all_dirs = set(photos.keys()) | set(videos.keys())
    indexed_norms = [_norm_key(p) for p in indexed_folders if p]
    raw_items: list[dict[str, Any]] = []
    for folder in all_dirs:
        p_cnt = int(photos.get(folder, 0))
        v_cnt = int(videos.get(folder, 0))
        total = p_cnt + v_cnt
        if total <= 0:
            continue
        mod = _path_mod(folder)
        norm_path = mod.normpath(folder)
        name = mod.basename(norm_path) or norm_path
        raw_items.append(
            {
                "path": norm_path,
                "name": name,
                "count": total,
                "photo_count": p_cnt,
                "video_count": v_cnt,
                "already_added": _is_already_indexed(norm_path, indexed_norms),
            }
        )

    filtered = [item for item in raw_items if item["count"] >= min_count]
    if len(filtered) < 3:
        filtered = raw_items
    filtered.sort(key=lambda item: (item["already_added"], -item["count"], item["path"].lower()))
    return filtered[: max(1, int(limit))]


class FolderDiscoverer:
    """Caches discovered photo folders so reopening the picker is instant."""

    def __init__(
        self,
        *,
        cache_ttl_sec: float = 300.0,
        roots: Optional[list[Path]] = None,
        enable_external_index: bool = True,
    ) -> None:
        self._cache_ttl = cache_ttl_sec
        self._roots = roots
        self._enable_external = enable_external_index
        self._lock = threading.Lock()
        self._cached_at = 0.0
        self._cached_photos: Counter[str] = Counter()
        self._cached_videos: Counter[str] = Counter()
        self._cached_source = "scan"
        self._cached_ms = 0
        self._cached_truncated = False

    def discover(
        self,
        *,
        indexed_folders: Iterable[str] = (),
        limit: int = 10,
        refresh: bool = False,
    ) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            cache_valid = (
                not refresh
                and self._cached_at > 0.0
                and (now - self._cached_at) < self._cache_ttl
            )
            if cache_valid:
                photos = self._cached_photos
                videos = self._cached_videos
                source = self._cached_source
                scanned_ms = self._cached_ms
                truncated = self._cached_truncated
            else:
                photos = None
                videos = None
                source = "scan"
                scanned_ms = 0
                truncated = False

        if photos is None or videos is None:
            t0 = time.monotonic()
            ext_res = None
            if self._enable_external and self._roots is None:
                if sys.platform == "win32":
                    ext_res = _discover_via_everything()
                    if ext_res is not None:
                        source = "everything"
                elif sys.platform == "darwin":
                    ext_res = _discover_via_spotlight()
                    if ext_res is not None:
                        source = "spotlight"

            if ext_res is not None:
                photos, videos = ext_res
                truncated = False
            else:
                source = "scan"
                photos, videos, truncated = _discover_via_scan(self._roots)
            scanned_ms = int((time.monotonic() - t0) * 1000)

            with self._lock:
                self._cached_at = time.monotonic()
                self._cached_photos = photos
                self._cached_videos = videos
                self._cached_source = source
                self._cached_ms = scanned_ms
                self._cached_truncated = truncated

        folders = build_recommendations(
            photos,
            videos,
            indexed_folders=indexed_folders,
            limit=limit,
        )
        return {
            "folders": folders,
            "source": source,
            "scanned_ms": scanned_ms,
            "truncated": truncated,
        }
