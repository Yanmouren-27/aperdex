"""Native OS folder picker (Windows File Explorer IFileOpenDialog, Finder, Tk)."""

from __future__ import annotations

import ctypes
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Optional

DIALOG_TITLE = "选择要加入 Aperdex 的照片文件夹"
_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)
_IS_WINDOWS = sys.platform == "win32"
_IS_DARWIN = sys.platform == "darwin"


class _GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", ctypes.c_ulong),
        ("Data2", ctypes.c_ushort),
        ("Data3", ctypes.c_ushort),
        ("Data4", ctypes.c_ubyte * 8),
    ]


def _make_guid(ole32: Any, guid_str: str) -> _GUID:
    guid = _GUID()
    ole32.CLSIDFromString(ctypes.c_wchar_p(guid_str), ctypes.byref(guid))
    return guid


def pick_folder_windows(title: str = DIALOG_TITLE) -> Optional[str]:
    """Open modern Windows File Explorer folder picker on an STA thread with topmost owner."""
    import ctypes.wintypes

    ole32 = ctypes.windll.ole32
    user32 = ctypes.windll.user32

    try:
        user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
        user32.SetProcessDpiAwarenessContext.restype = ctypes.c_bool
        user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    except Exception:
        pass

    clsid_file_open = _make_guid(ole32, "{DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7}")
    iid_file_open = _make_guid(ole32, "{D57C7288-D4AD-4768-BE02-9D969532D960}")
    clsctx_inproc_server = 1
    coinit_apartment_threaded = 0x2
    fos_pickfolders = 0x20
    fos_forcefilesystem = 0x40
    fos_pathmustexist = 0x800
    sigdn_filesyspath = 0x80058000
    ws_ex_topmost = 0x00000008

    hr_init = ole32.CoInitializeEx(None, coinit_apartment_threaded)
    did_init = hr_init in (0, 1)
    try:
        dlg = ctypes.c_void_p()
        hr = ole32.CoCreateInstance(
            ctypes.byref(clsid_file_open),
            None,
            clsctx_inproc_server,
            ctypes.byref(iid_file_open),
            ctypes.byref(dlg),
        )
        if hr != 0 or not dlg.value:
            return None

        vtbl = ctypes.cast(
            ctypes.cast(dlg, ctypes.POINTER(ctypes.c_void_p))[0],
            ctypes.POINTER(ctypes.c_void_p),
        )
        release = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(vtbl[2])
        show = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.wintypes.HWND)(vtbl[3])
        set_options = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.c_uint)(vtbl[9])
        get_options = ctypes.WINFUNCTYPE(
            ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint)
        )(vtbl[10])
        set_title = ctypes.WINFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.c_wchar_p)(vtbl[17])
        get_result = ctypes.WINFUNCTYPE(
            ctypes.c_long, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p)
        )(vtbl[20])

        opts = ctypes.c_uint(0)
        get_options(dlg, ctypes.byref(opts))
        set_options(
            dlg, opts.value | fos_pickfolders | fos_forcefilesystem | fos_pathmustexist
        )
        set_title(dlg, title)

        user32.CreateWindowExW.restype = ctypes.wintypes.HWND
        owner = user32.CreateWindowExW(
            ws_ex_topmost, "STATIC", "", 0, 0, 0, 1, 1, None, None, None, None
        )
        try:
            hr_show = show(dlg, owner)
        finally:
            if owner:
                user32.DestroyWindow(owner)

        chosen: Optional[str] = None
        if hr_show == 0:
            item = ctypes.c_void_p()
            if get_result(dlg, ctypes.byref(item)) == 0 and item.value:
                ivtbl = ctypes.cast(
                    ctypes.cast(item, ctypes.POINTER(ctypes.c_void_p))[0],
                    ctypes.POINTER(ctypes.c_void_p),
                )
                i_release = ctypes.WINFUNCTYPE(ctypes.c_ulong, ctypes.c_void_p)(ivtbl[2])
                get_display_name = ctypes.WINFUNCTYPE(
                    ctypes.c_long,
                    ctypes.c_void_p,
                    ctypes.c_uint,
                    ctypes.POINTER(ctypes.c_wchar_p),
                )(ivtbl[5])
                path_ptr = ctypes.c_wchar_p()
                if (
                    get_display_name(item, sigdn_filesyspath, ctypes.byref(path_ptr)) == 0
                    and path_ptr.value
                ):
                    chosen = str(path_ptr.value)
                    ole32.CoTaskMemFree(path_ptr)
                i_release(item)
        release(dlg)
        return chosen
    finally:
        if did_init:
            ole32.CoUninitialize()


def pick_folder_subprocess(timeout: int = 300) -> Optional[str]:
    """Run native OS folder picker in a dedicated subprocess and return the selected path."""
    if _IS_WINDOWS:
        real_py = getattr(sys, "_base_executable", sys.executable)
        with tempfile.TemporaryDirectory() as tmp_dir:
            out_file = Path(tmp_dir) / "picked_folder.txt"
            try:
                subprocess.run(
                    [real_py, str(Path(__file__).resolve()), str(out_file)],
                    stdin=subprocess.DEVNULL,
                    capture_output=True,
                    creationflags=_NO_WINDOW,
                    timeout=timeout,
                )
            except subprocess.TimeoutExpired:
                return None
            if out_file.exists():
                return out_file.read_text(encoding="utf-8-sig").strip() or None
            return None

    if _IS_DARWIN:
        osa = (
            "try\n"
            '  tell application "System Events" to activate\n'
            f'  POSIX path of (choose folder with prompt "{DIALOG_TITLE}")\n'
            "on error number -128\n"
            '  return ""\n'
            "end try"
        )
        try:
            proc = subprocess.run(
                ["osascript", "-e", osa],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
            )
        except subprocess.TimeoutExpired:
            return None
        if proc.returncode != 0:
            return None
        chosen = proc.stdout.strip()
        if len(chosen) > 1:
            chosen = chosen.rstrip("/")
        return chosen or None

    tk_script = (
        "import tkinter as tk; from tkinter import filedialog; "
        "root = tk.Tk(); root.withdraw(); root.attributes('-topmost', True); "
        "path = filedialog.askdirectory(mustexist=True, title='选择要加入 Aperdex 的照片文件夹'); "
        "print(path or '', end='')"
    )
    try:
        proc = subprocess.run(
            [sys.executable, "-c", tk_script],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=_NO_WINDOW,
            timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        return None
    return proc.stdout.strip() or None


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit(2)
    picked = pick_folder_windows()
    if picked:
        Path(sys.argv[1]).write_text(picked, encoding="utf-8")
