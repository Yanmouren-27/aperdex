"""Background folder auto-watch daemon with two-tick debounce for incremental sync."""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from app.indexer import SKIP_DIR_NAMES
from app.raw_utils import RAW_IMAGE_EXTS, STANDARD_IMAGE_EXTS
from app.video_utils import SUPPORTED_VIDEO_EXTS

_WATCH_EXTS = STANDARD_IMAGE_EXTS | RAW_IMAGE_EXTS | SUPPORTED_VIDEO_EXTS


def compute_folder_fingerprint(folder: str | Path) -> tuple[int, int, int]:
    """Return (file_count, total_bytes, max_mtime_ns) using fast iterative os.scandir."""
    root = Path(folder)
    if not root.is_dir():
        return (0, 0, 0)

    count = 0
    total_bytes = 0
    max_mtime = 0
    stack = [str(root)]
    while stack:
        cur = stack.pop()
        try:
            with os.scandir(cur) as it:
                for entry in it:
                    name = entry.name
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            if (
                                name.lower() not in SKIP_DIR_NAMES
                                and not name.startswith(".")
                            ):
                                stack.append(entry.path)
                        elif entry.is_file(follow_symlinks=False):
                            if name.startswith("._"):
                                continue
                            dot = name.rfind(".")
                            if dot < 0 or name[dot:].lower() not in _WATCH_EXTS:
                                continue
                            st = entry.stat(follow_symlinks=False)
                            count += 1
                            total_bytes += int(st.st_size)
                            if st.st_mtime_ns > max_mtime:
                                max_mtime = int(st.st_mtime_ns)
                    except OSError:
                        continue
        except OSError:
            continue
    return (count, total_bytes, max_mtime)


class FolderWatcher:
    """Polls registered folders silently and triggers sync when file writes settle."""

    def __init__(
        self,
        get_folders: Callable[[], list[str]],
        is_busy: Callable[[], bool],
        on_folders_changed: Callable[[list[str]], None],
        *,
        interval_sec: float = 10.0,
        enabled: bool = True,
    ) -> None:
        self._get_folders = get_folders
        self._is_busy = is_busy
        self._on_folders_changed = on_folders_changed
        self._interval = max(0.05, float(interval_sec))
        self._enabled = bool(enabled)
        self._stop_event = threading.Event()
        self._lock = threading.Lock()
        self._thread: threading.Thread | None = None
        self._baseline: dict[str, tuple[int, int, int]] = {}
        self._pending: dict[str, tuple[int, int, int]] = {}
        self._last_auto_sync_at = 0

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=2.0)

    def set_enabled(self, enabled: bool) -> None:
        with self._lock:
            self._enabled = bool(enabled)
            if not self._enabled:
                self._pending.clear()

    def snapshot(self) -> dict[str, Any]:
        folders = self._get_folders()
        with self._lock:
            return {
                "enabled": self._enabled,
                "watching_count": len(folders) if self._enabled else 0,
                "last_auto_sync_at": self._last_auto_sync_at,
            }

    def scan_once(self) -> list[str]:
        """Inspect folders once; return settled changed folders on the second stable tick."""
        with self._lock:
            if not self._enabled:
                return []
        if self._is_busy():
            return []

        folders = [f for f in self._get_folders() if Path(f).is_dir()]
        settled: list[str] = []
        active_set = set(folders)

        with self._lock:
            for stale in list(self._baseline):
                if stale not in active_set:
                    self._baseline.pop(stale, None)
                    self._pending.pop(stale, None)

        for folder in folders:
            if self._stop_event.is_set():
                break
            fp = compute_folder_fingerprint(folder)
            with self._lock:
                if folder not in self._baseline:
                    self._baseline[folder] = fp
                    continue
                prev = self._baseline[folder]
                if fp == prev:
                    self._pending.pop(folder, None)
                    continue
                pend = self._pending.get(folder)
                if pend == fp:
                    # Two consecutive ticks saw the exact same new fingerprint -> writes settled.
                    self._baseline[folder] = fp
                    self._pending.pop(folder, None)
                    settled.append(folder)
                else:
                    self._pending[folder] = fp

        if settled and not self._is_busy():
            with self._lock:
                self._last_auto_sync_at = int(time.time())
            self._on_folders_changed(settled)
        return settled

    def _run_loop(self) -> None:
        while not self._stop_event.wait(self._interval):
            try:
                self.scan_once()
            except Exception:
                continue
