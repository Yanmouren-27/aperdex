"""Cross-platform safe move-to-trash helpers (never permanently deletes files)."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
import urllib.parse
from pathlib import Path

_PLATFORM = os.name


def move_to_trash(target: Path) -> None:
    """Move a file safely into the OS Recycle Bin / Trash without permanent deletion."""
    resolved = target.resolve()
    if not resolved.exists():
        raise FileNotFoundError(f"File not found: {resolved}")

    if _PLATFORM == "nt":
        _win_move_to_trash(resolved)
        return
    if sys.platform == "darwin":
        _mac_move_to_trash(resolved)
        return
    _freedesktop_move_to_trash(resolved)


def _win_move_to_trash(resolved: Path) -> None:
    import ctypes
    from ctypes import wintypes

    class _SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [
            ("hwnd", wintypes.HWND),
            ("wFunc", ctypes.c_uint),
            ("pFrom", wintypes.LPCWSTR),
            ("pTo", wintypes.LPCWSTR),
            ("fFlags", ctypes.c_uint16),
            ("fAnyOperationsAborted", wintypes.BOOL),
            ("hNameMappings", ctypes.c_void_p),
            ("lpszProgressTitle", wintypes.LPCWSTR),
        ]

    fo_delete = 0x0003
    fof_silent = 0x0004
    fof_allow_undo = 0x0040
    fof_no_confirmation = 0x0010
    fof_no_error_ui = 0x0400
    flags = fof_allow_undo | fof_no_confirmation | fof_no_error_ui | fof_silent

    from_buf = ctypes.create_unicode_buffer(str(resolved) + "\0\0")
    op = _SHFILEOPSTRUCTW(
        hwnd=None,
        wFunc=fo_delete,
        pFrom=ctypes.cast(from_buf, wintypes.LPCWSTR),
        pTo=None,
        fFlags=flags,
        fAnyOperationsAborted=False,
        hNameMappings=None,
        lpszProgressTitle=None,
    )
    rc = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if rc != 0 or op.fAnyOperationsAborted:
        raise OSError(f"Windows Recycle Bin operation failed with code {rc}")


def _mac_move_to_trash(resolved: Path) -> None:
    proc = subprocess.run(
        [
            "osascript",
            "-e",
            "on run argv",
            "-e",
            'tell application "Finder" to delete POSIX file (item 1 of argv)',
            "-e",
            "end run",
            "--",
            str(resolved),
        ],
        capture_output=True,
        text=True,
        timeout=15,
    )
    if proc.returncode != 0:
        raise OSError(proc.stderr.strip() or "Finder Trash operation failed")


def _freedesktop_move_to_trash(resolved: Path) -> None:
    data_home = Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
    trash_dir = data_home / "Trash"
    files_dir = trash_dir / "files"
    info_dir = trash_dir / "info"
    files_dir.mkdir(parents=True, exist_ok=True)
    info_dir.mkdir(parents=True, exist_ok=True)

    dest = files_dir / resolved.name
    stem = resolved.stem
    suffix = resolved.suffix
    idx = 1
    while dest.exists() or (info_dir / f"{dest.name}.trashinfo").exists():
        dest = files_dir / f"{stem}_{idx}{suffix}"
        idx += 1

    info_path = info_dir / f"{dest.name}.trashinfo"
    del_date = time.strftime("%Y-%m-%dT%H:%M:%S")
    quoted = urllib.parse.quote(str(resolved))
    info_path.write_text(
        f"[Trash Info]\nPath={quoted}\nDeletionDate={del_date}\n",
        encoding="utf-8",
    )
    shutil.move(str(resolved), str(dest))
