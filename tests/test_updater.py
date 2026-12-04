from __future__ import annotations

import hashlib
import io
import json
import zipfile

import pytest

from app.updater import MIRROR_BASE, UpdateManager, _safe_extract


def code_zip(version):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("app/server.py", "# fixture")
        zf.writestr("app/version.py", f'__version__ = "{version}"')
    return buf.getvalue()


class Response(io.BytesIO):
    def __init__(self, body, url):
        super().__init__(body)
        self.url = url
        self.headers = {"Content-Length": str(len(body))}

    def geturl(self):
        return self.url


@pytest.mark.parametrize("min_shell,kind,mode", [
    ("1.5.0", "nsis", "overlay"), ("1.6.0", "nsis", "shell"),
    ("1.6.0", "portable", "manual"), ("1.5.0", "mac", "overlay"),
])
def test_check_uses_raw_mirror_manifest(tmp_path, min_shell, kind, mode):
    blob = code_zip("1.6.0")
    manifest = dict(version="1.6.0", min_shell=min_shell, notes_zh="更新", overlay=dict(
        name="aperdex-app-1.6.0.zip", size=len(blob), sha256=hashlib.sha256(blob).hexdigest(),
    ))

    def open_url(url, timeout):
        assert url == f"{MIRROR_BASE}/latest.json"
        return Response(json.dumps(manifest).encode(), url)

    mgr = UpdateManager(current_version="1.5.0", shell_version="1.5.0", shell_kind=kind,
                        update_dir=tmp_path, opener=open_url)
    status = mgr.check()
    assert status["mode"] == mode
    assert status["latest"]["notes_zh"] == "更新"


def test_overlay_falls_back_to_github_and_stages_verified_package(tmp_path):
    blob = code_zip("1.6.0")
    overlay = dict(
        name="aperdex-app-1.6.0.zip", size=len(blob), sha256=hashlib.sha256(blob).hexdigest()
    )
    calls = []

    def open_url(url, timeout, method="GET"):
        calls.append((url, method))
        if url.startswith(MIRROR_BASE):
            if url.endswith(".json"):
                raise OSError("mirror offline")
            return Response(b"x" * len(blob), url)
        if method == "HEAD":
            return Response(b"", url.replace("latest", "tag/v1.6.0"))
        if url.endswith(".json"):
            data = dict(version="1.6.0", min_shell="1.5.0", overlay=overlay)
            return Response(json.dumps(data).encode(), url)
        return Response(blob, url)

    mgr = UpdateManager(
        current_version="1.5.0", shell_version="1.5.0", update_dir=tmp_path, opener=open_url
    )
    assert mgr.check()["mode"] == "overlay"
    mgr._run_download(dict(version="1.6.0", tag="v1.6.0", min_shell="1.5.0", overlay=overlay))
    status = mgr.status()
    assert status["pending_version"] == "1.6.0"
    assert status["download"]["state"] == "ready"
    assert (tmp_path / "versions/1.6.0/app/server.py").is_file()
    assert calls[-2][0].startswith(MIRROR_BASE)
    assert calls[-1][0].startswith("https://github.com/")


def test_unexpected_zip_entry_is_rejected(tmp_path):
    path = tmp_path / "bad.zip"
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("app/../outside.py", "anything")
    with pytest.raises(ValueError, match="Unexpected entry"):
        _safe_extract(path, tmp_path / "staging")
