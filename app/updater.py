"""In-app update checks and small code-only ("overlay") updates for the desktop app."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import threading
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Optional

from app.version import __version__

REPO = "Yanmouren-27/aperdex"
MIRROR_BASE = "https://dl.yanmouren.cc"
GITHUB_BASE = f"https://github.com/{REPO}"

_TAG_RE = re.compile(r"^v\d+\.\d+\.\d+$")
_SHA_RE = re.compile(r"^[0-9a-f]{64}$")
_VER_RE = re.compile(r"^v?(\d+)\.(\d+)\.(\d+)$")
_VERSION_DECL_RE = re.compile(r'__version__\s*=\s*"(\d+\.\d+\.\d+)"')


def parse_version(text: str) -> tuple[int, int, int]:
    m = _VER_RE.match(str(text).strip())
    if not m:
        raise ValueError(f"Invalid version: {text!r}")
    return int(m.group(1)), int(m.group(2)), int(m.group(3))


def is_newer(candidate: str, current: str) -> bool:
    return parse_version(candidate) > parse_version(current)


def _default_open(url: str, timeout: float, method: str = "GET") -> Any:
    req = urllib.request.Request(
        url, method=method, headers={"User-Agent": f"Aperdex/{__version__}"}
    )
    return urllib.request.urlopen(req, timeout=timeout)


def normalize_manifest(data: dict[str, Any], tag: str) -> dict[str, Any]:
    """Validate a release manifest and reduce it to the fields the app uses."""
    if not _TAG_RE.match(tag):
        raise ValueError(f"Invalid release tag: {tag!r}")
    version = str(data.get("version", "")).strip()
    parse_version(version)
    if f"v{version}" != tag:
        raise ValueError("Manifest version does not match release tag")
    min_shell = str(data.get("min_shell") or version).strip()
    parse_version(min_shell)

    overlay: Optional[dict[str, Any]] = None
    raw_overlay = data.get("overlay")
    if isinstance(raw_overlay, dict):
        name = str(raw_overlay.get("name", ""))
        sha = str(raw_overlay.get("sha256", "")).lower()
        size = int(raw_overlay.get("size") or 0)
        if (
            name == f"aperdex-app-{version}.zip"
            and _SHA_RE.fullmatch(sha)
            and 0 < size <= 64 * 1024**2
        ):
            overlay = {"name": name, "sha256": sha, "size": size}

    return {
        "version": version,
        "tag": tag,
        "min_shell": min_shell,
        "notes_zh": str(data.get("notes_zh") or "")[:3000],
        "notes_en": str(data.get("notes_en") or "")[:3000],
        "overlay": overlay,
        "release_url": f"{GITHUB_BASE}/releases/tag/{tag}",
    }


def _safe_extract(zip_path: Path, dest: Path) -> None:
    """Extract only `app/...` entries and refuse anything that escapes `dest`."""
    dest = dest.resolve()
    with zipfile.ZipFile(zip_path) as zf:
        for info in zf.infolist():
            name = info.filename.replace("\\", "/")
            if name.endswith("/"):
                continue
            if not name.startswith("app/") or ".." in name.split("/"):
                raise ValueError(f"Unexpected entry in update package: {info.filename}")
            target = (dest / name).resolve()
            if dest != target and dest not in target.parents:
                raise ValueError(f"Unsafe path in update package: {info.filename}")
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)


class UpdateManager:
    """Checks for new releases and stages code-only updates for the desktop shell."""

    def __init__(
        self,
        *,
        current_version: str = __version__,
        shell_version: Optional[str] = None,
        shell_kind: str = "source",
        update_dir: Optional[Path] = None,
        opener: Any = None,
    ) -> None:
        self.current_version = current_version
        self.shell_version = shell_version
        self.shell_kind = shell_kind
        self.update_dir = Path(update_dir) if update_dir else None
        self._open = opener or _default_open
        self._lock = threading.Lock()
        self._check_lock = threading.Lock()
        self._latest: Optional[dict[str, Any]] = None
        self._checked_at = 0
        self._check_error = ""
        self._checking = False
        self._dl: dict[str, Any] = {
            "state": "idle",
            "progress_pct": 0.0,
            "error": "",
            "version": "",
        }

    # ---- helpers -------------------------------------------------------------------------

    def _get_json(self, url: str, timeout: float) -> dict[str, Any]:
        with self._open(url, timeout) as resp:
            payload = json.loads(resp.read(512 * 1024).decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("Unexpected update manifest format")
        return payload

    def _pending_version(self) -> str:
        """Version of an already downloaded update that is waiting for a restart."""
        if self.update_dir is None:
            return ""
        try:
            active = json.loads((self.update_dir / "active.json").read_text(encoding="utf-8"))
            ver = str(active.get("version", ""))
            if is_newer(ver, self.current_version) and Path(active.get("dir", "")).is_dir():
                return ver
        except (OSError, ValueError):
            pass
        return ""

    def _mode(self, latest: Optional[dict[str, Any]]) -> Optional[str]:
        if not latest or not is_newer(latest["version"], self.current_version):
            return None
        overlay = latest.get("overlay")
        shell_ok = False
        if self.shell_version:
            try:
                shell_ok = parse_version(latest["min_shell"]) <= parse_version(self.shell_version)
            except ValueError:
                shell_ok = False
        if overlay and self.update_dir is not None and shell_ok:
            return "overlay"
        if self.shell_kind == "nsis":
            return "shell"
        return "manual"

    # ---- public API ----------------------------------------------------------------------

    def check(self) -> dict[str, Any]:
        """Query the mirror (then GitHub) for the newest release; never raises."""
        if not self._check_lock.acquire(blocking=False):
            return self.status()
        with self._lock:
            self._checking = True
        try:
            latest, error = self._fetch_latest()
            with self._lock:
                self._latest = latest
                self._check_error = error
                self._checked_at = int(time.time())
        finally:
            with self._lock:
                self._checking = False
            self._check_lock.release()
        return self.status()

    def _fetch_latest(self) -> tuple[Optional[dict[str, Any]], str]:
        not_ready = 0
        last_error = ""
        try:
            data = self._get_json(f"{MIRROR_BASE}/latest.json", 8)
            tag = str(data.get("tag") or f'v{data.get("version", "")}')
            return normalize_manifest(data, tag), ""
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                not_ready += 1
            last_error = f"HTTP {exc.code}"
        except Exception as exc:  # noqa: BLE001 - any network/format problem falls back to GitHub
            last_error = str(exc)[:160]

        try:
            with self._open(f"{GITHUB_BASE}/releases/latest", 10, "HEAD") as resp:
                tag = str(resp.geturl()).rstrip("/").rsplit("/", 1)[-1]
            if not _TAG_RE.match(tag):
                return None, "No published release found"
            data = self._get_json(f"{GITHUB_BASE}/releases/download/{tag}/update-manifest.json", 10)
            return normalize_manifest(data, tag), ""
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                not_ready += 1
            last_error = f"HTTP {exc.code}"
        except Exception as exc:  # noqa: BLE001
            last_error = str(exc)[:160]

        if not_ready >= 2:
            return None, ""  # newest release is still being assembled; stay quiet
        return None, last_error or "Update check failed"

    def status(self, include_notes: bool = True) -> dict[str, Any]:
        with self._lock:
            latest = dict(self._latest) if self._latest else None
            dl = dict(self._dl)
            checking = self._checking
            checked_at = self._checked_at
            check_error = self._check_error
        pending = self._pending_version()
        mode = self._mode(latest)
        covered = bool(
            pending and latest and parse_version(pending) >= parse_version(latest["version"])
        )
        available = bool(mode) and not covered
        latest_out: Optional[dict[str, Any]] = None
        if latest and mode:
            latest_out = {
                "version": latest["version"],
                "release_url": latest["release_url"],
                "size_mb": round((latest["overlay"] or {}).get("size", 0) / (1024 * 1024), 1)
                if latest.get("overlay")
                else 0,
            }
            if include_notes:
                latest_out["notes_zh"] = latest["notes_zh"]
                latest_out["notes_en"] = latest["notes_en"]
        return {
            "current_version": self.current_version,
            "shell_version": self.shell_version or "",
            "shell_kind": self.shell_kind,
            "checking": checking,
            "last_checked_at": checked_at,
            "check_error": check_error,
            "available": available,
            "mode": mode if available else None,
            "latest": latest_out,
            "download": dl,
            "pending_restart": bool(pending),
            "pending_version": pending,
        }

    def start_download(self) -> bool:
        """Begin downloading the code-only update in the background."""
        with self._lock:
            latest = dict(self._latest) if self._latest else None
            if self._dl["state"] == "downloading":
                return False
            if self._mode(latest) != "overlay" or latest is None:
                raise ValueError("No code-only update is available for this installation")
            self._dl = {
                "state": "downloading",
                "progress_pct": 1.0,
                "error": "",
                "version": latest["version"],
            }
        threading.Thread(target=self._run_download, args=(latest,), daemon=True).start()
        return True

    def _set_progress(self, pct: float) -> None:
        with self._lock:
            self._dl["progress_pct"] = round(max(1.0, min(99.0, pct)), 1)

    def _run_download(self, latest: dict[str, Any]) -> None:
        assert self.update_dir is not None
        overlay = latest["overlay"]
        tag, name = latest["tag"], overlay["name"]
        staging = self.update_dir / "staging"
        try:
            shutil.rmtree(staging, ignore_errors=True)
            staging.mkdir(parents=True, exist_ok=True)
            part = staging / f"{name}.part"
            urls = [
                f"{MIRROR_BASE}/asset/{tag}/{name}",
                f"{GITHUB_BASE}/releases/download/{tag}/{name}",
            ]
            last_err: Optional[Exception] = None
            for url in urls:
                try:
                    self._download_verified(url, part, overlay)
                    last_err = None
                    break
                except Exception as exc:  # noqa: BLE001
                    last_err = exc
            if last_err is not None:
                raise last_err

            unpacked = staging / "unpacked"
            _safe_extract(part, unpacked)
            server_py = unpacked / "app" / "server.py"
            version_py = unpacked / "app" / "version.py"
            if not server_py.is_file() or not version_py.is_file():
                raise ValueError("Update package is incomplete")
            m = _VERSION_DECL_RE.search(version_py.read_text(encoding="utf-8"))
            if not m or m.group(1) != latest["version"]:
                raise ValueError("Update package version does not match the release")

            versions_dir = self.update_dir / "versions"
            versions_dir.mkdir(parents=True, exist_ok=True)
            final_dir = versions_dir / latest["version"]
            shutil.rmtree(final_dir, ignore_errors=True)
            os.replace(unpacked, final_dir)

            active_tmp = self.update_dir / "active.json.tmp"
            active_tmp.write_text(
                json.dumps(
                    {
                        "version": latest["version"],
                        "dir": str(final_dir),
                        "min_shell": latest["min_shell"],
                        "activated_at": int(time.time()),
                    }
                ),
                encoding="utf-8",
            )
            os.replace(active_tmp, self.update_dir / "active.json")
            shutil.rmtree(staging, ignore_errors=True)
            with self._lock:
                self._dl.update({"state": "ready", "progress_pct": 100.0, "error": ""})
        except Exception as exc:  # noqa: BLE001
            shutil.rmtree(staging, ignore_errors=True)
            with self._lock:
                self._dl.update({"state": "error", "error": str(exc)[:200]})

    def _download_verified(self, url: str, dest: Path, overlay: dict[str, Any]) -> None:
        expected = int(overlay["size"])
        sha = hashlib.sha256()
        done = 0
        with self._open(url, 30) as resp, open(dest, "wb") as out:
            total = int(resp.headers.get("Content-Length") or expected)
            while True:
                chunk = resp.read(256 * 1024)
                if not chunk:
                    break
                out.write(chunk)
                sha.update(chunk)
                done += len(chunk)
                if done > expected + 1024 * 1024:
                    raise ValueError("Update package is larger than announced")
                self._set_progress(done / max(1, total) * 95.0)
        if done != expected or sha.hexdigest() != overlay["sha256"]:
            dest.unlink(missing_ok=True)
            raise ValueError("Update package failed integrity check")
