"""Build self-contained macOS portable Release archives (lite + full) on macOS hosts."""

from __future__ import annotations

import argparse
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tarfile
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT_DIR / "dist"
CACHE_DIR = DIST_DIR / "_cache"
STAGING_ROOT = DIST_DIR / "staging_macos"
PKG_NAME = "aperdex"

PYTHON_STANDALONE_API = (
    "https://api.github.com/repos/astral-sh/python-build-standalone/releases/latest"
)

RUNTIME_PACKAGES = [
    "numpy<2",
    "fastapi",
    "uvicorn",
    "pillow",
    "pillow-heif",
    "tokenizers",
    "onnxruntime",
    "av",
    "opencv-python-headless<4.12",
]

CORE_MODEL_FILES = [
    "vision_encoder.onnx",
    "text_encoder.onnx",
    "tokenizer.json",
    "face_det_yunet.onnx",
    "face_rec_arcface.onnx",
    "face_landmark_106.onnx",
    "ocr_det_v4.onnx",
    "ocr_rec_v4.onnx",
]


def _default_arch() -> str:
    machine = platform.machine().lower()
    return "arm64" if machine in {"arm64", "aarch64"} else "x86_64"


def _resolve_python_standalone_asset(arch: str) -> tuple[str, str]:
    triple = "aarch64-apple-darwin" if arch == "arm64" else "x86_64-apple-darwin"
    pattern = re.compile(
        rf"^cpython-3\.12\.\d+\+.*-{re.escape(triple)}-install_only_stripped\.tar\.gz$"
    )
    headers = {"User-Agent": "aperdex-macos-builder"}
    token = (os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN") or "").strip()
    if token:
        headers["Authorization"] = f"Bearer {token}"

    try:
        req = urllib.request.Request(PYTHON_STANDALONE_API, headers=headers)
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        for asset in data.get("assets", []):
            name = str(asset.get("name") or "")
            if pattern.match(name):
                return name, str(asset["browser_download_url"])
    except Exception as exc:
        print(f"[warn] GitHub API lookup failed ({exc}); using pinned 20261124 release", flush=True)

    fallback_name = f"cpython-3.12.16+20261124-{triple}-install_only_stripped.tar.gz"
    fallback_url = (
        "https://github.com/astral-sh/python-build-standalone/releases/download/20261124/"
        f"{fallback_name}"
    )
    return fallback_name, fallback_url


def _download_cached(url: str, dest: Path) -> Path:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 1_000_000:
        print(f"[cache] {dest.name} ({dest.stat().st_size // 1024} KB)", flush=True)
        return dest
    tmp = dest.with_suffix(".tmp")
    curl_bin = shutil.which("curl") or "curl"
    print(f"[dl] {url} -> {dest.name} ...", flush=True)
    proc = subprocess.run(
        [
            curl_bin,
            "-fSL",
            "--connect-timeout",
            "20",
            "--retry",
            "4",
            "--retry-delay",
            "2",
            "-o",
            str(tmp),
            url,
        ],
        capture_output=False,
    )
    if proc.returncode != 0 or not tmp.exists() or tmp.stat().st_size < 1_000_000:
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"Failed to download {url}")
    tmp.replace(dest)
    return dest


def _prepare_embedded_runtime(runtime_dir: Path, arch: str) -> Path:
    asset_name, download_url = _resolve_python_standalone_asset(arch)
    tar_path = _download_cached(download_url, CACHE_DIR / asset_name)

    if runtime_dir.exists():
        shutil.rmtree(runtime_dir)
    runtime_dir.mkdir(parents=True, exist_ok=True)

    extract_tmp = runtime_dir.parent / "_py_extract"
    if extract_tmp.exists():
        shutil.rmtree(extract_tmp)
    extract_tmp.mkdir(parents=True, exist_ok=True)

    with tarfile.open(tar_path, "r:gz") as tf:
        tf.extractall(extract_tmp, filter="tar")

    inner_py = extract_tmp / "python"
    if not inner_py.is_dir():
        raise FileNotFoundError(f"Expected 'python/' directory inside {asset_name}")
    shutil.rmtree(runtime_dir)
    shutil.move(str(inner_py), str(runtime_dir))
    shutil.rmtree(extract_tmp, ignore_errors=True)

    py_exe = runtime_dir / "bin" / "python3"
    if not py_exe.exists():
        raise FileNotFoundError(f"Missing standalone python3 binary at {py_exe}")

    isolated_env = {**os.environ, "PYTHONNOUSERSITE": "1", "PIP_USER": "0"}
    subprocess.run(
        [
            str(py_exe),
            "-m",
            "pip",
            "install",
            "--no-cache-dir",
            "--no-warn-script-location",
            "--ignore-installed",
            *RUNTIME_PACKAGES,
        ],
        env=isolated_env,
        check=True,
    )

    for pycache in runtime_dir.rglob("__pycache__"):
        shutil.rmtree(pycache, ignore_errors=True)
    return py_exe


def _copy_app_files(pkg_dir: Path) -> None:
    app_src = ROOT_DIR / "app"
    app_dst = pkg_dir / "app"
    shutil.copytree(
        app_src,
        app_dst,
        ignore=shutil.ignore_patterns("__pycache__", "*.pyc"),
    )

    scripts_dst = pkg_dir / "scripts"
    scripts_dst.mkdir(parents=True, exist_ok=True)
    for script_name in ("download_aux_models.py", "export_model.py", "index_folder.py"):
        src = ROOT_DIR / "scripts" / script_name
        if src.exists():
            shutil.copy2(src, scripts_dst / script_name)

    for root_file in (
        "启动照片搜索.command",
        "README.md",
        "README.zh-CN.md",
        "CHANGELOG.md",
        "LICENSE",
        "pyproject.toml",
    ):
        src = ROOT_DIR / root_file
        if src.exists():
            dst = pkg_dir / root_file
            shutil.copy2(src, dst)
            if root_file.endswith(".command"):
                os.chmod(dst, 0o755)

    (pkg_dir / "data").mkdir(parents=True, exist_ok=True)
    (pkg_dir / "models").mkdir(parents=True, exist_ok=True)


def _tar_directory(pkg_dir: Path, tar_out: Path) -> None:
    if tar_out.exists():
        tar_out.unlink()
    DIST_DIR.mkdir(parents=True, exist_ok=True)
    print(f"[tar.gz] Writing {tar_out.name} ...", flush=True)
    with tarfile.open(tar_out, "w:gz", compresslevel=6) as tf:
        tf.add(pkg_dir, arcname=pkg_dir.name)
    mb = round(tar_out.stat().st_size / (1024 * 1024), 1)
    print(f"[ok] Built {tar_out} ({mb} MB)", flush=True)


def build_macos_release(
    version: str,
    arch: str,
    *,
    reuse_runtime: bool = False,
    skip_full: bool = False,
) -> tuple[Path, Path | None]:
    if sys.platform != "darwin":
        raise RuntimeError("build_macos_release.py must be executed on a macOS host")

    ver_tag = version if version.startswith("v") else f"v{version}"
    pkg_dir = STAGING_ROOT / PKG_NAME
    runtime_dir = pkg_dir / "runtime"
    if reuse_runtime and (runtime_dir / "bin" / "python3").exists():
        for sub in ("app", "scripts", "models", "data"):
            target = pkg_dir / sub
            if target.exists():
                shutil.rmtree(target)
        print("[cache] Reusing prepared macOS runtime/", flush=True)
    else:
        if STAGING_ROOT.exists():
            shutil.rmtree(STAGING_ROOT)
        pkg_dir.mkdir(parents=True, exist_ok=True)
        _prepare_embedded_runtime(runtime_dir, arch)

    _copy_app_files(pkg_dir)

    lite_tar = DIST_DIR / f"{PKG_NAME}-{ver_tag}-macos-{arch}-lite.tar.gz"
    _tar_directory(pkg_dir, lite_tar)

    if skip_full:
        return lite_tar, None

    models_src = ROOT_DIR / "models"
    models_dst = pkg_dir / "models"
    missing = [fname for fname in CORE_MODEL_FILES if not (models_src / fname).exists()]
    if missing:
        raise FileNotFoundError(f"Missing core models for full Release: {missing}")

    for fname in CORE_MODEL_FILES:
        shutil.copy2(models_src / fname, models_dst / fname)

    full_tar = DIST_DIR / f"{PKG_NAME}-{ver_tag}-macos-{arch}-full.tar.gz"
    _tar_directory(pkg_dir, full_tar)
    return lite_tar, full_tar


def main() -> None:
    parser = argparse.ArgumentParser(description="Build portable macOS Release archives")
    parser.add_argument("--version", default="v1.4.0", help="Release tag (e.g. v1.4.0)")
    parser.add_argument("--arch", choices=("arm64", "x86_64"), default=_default_arch())
    parser.add_argument(
        "--reuse-runtime",
        action="store_true",
        help="Reuse existing staging runtime/ when only app code changed",
    )
    parser.add_argument(
        "--skip-full",
        action="store_true",
        help="Build only the lite archive without bundled models",
    )
    args = parser.parse_args()
    build_macos_release(
        args.version,
        args.arch,
        reuse_runtime=args.reuse_runtime,
        skip_full=args.skip_full,
    )


if __name__ == "__main__":
    main()
