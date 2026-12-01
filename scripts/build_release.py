"""Build self-contained Windows x64 portable Release zip archives (lite + full)."""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT_DIR / "dist"
CACHE_DIR = DIST_DIR / "_cache"
STAGING_ROOT = DIST_DIR / "staging"
PKG_NAME = "aperdex"

PYTHON_EMBED_URL = "https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip"
GET_PIP_URL = "https://bootstrap.pypa.io/get-pip.py"

RUNTIME_PACKAGES = [
    "numpy<2",
    "fastapi",
    "uvicorn",
    "pillow",
    "pillow-heif",
    "tokenizers",
    "onnxruntime-directml>=1.22.0",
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


def _download_cached(urls: list[str] | str, dest: Path) -> Path:
    url_list = [urls] if isinstance(urls, str) else urls
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    if dest.exists() and dest.stat().st_size > 100_000:
        print(f"[cache] {dest.name} ({dest.stat().st_size // 1024} KB)", flush=True)
        return dest
    tmp = dest.with_suffix(".tmp")
    for url in url_list:
        print(f"[dl] {url} -> {dest.name} ...", flush=True)
        proc = subprocess.run(
            [
                "curl.exe",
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
        if proc.returncode == 0 and tmp.exists() and tmp.stat().st_size > 100_000:
            tmp.replace(dest)
            return dest
        tmp.unlink(missing_ok=True)
    raise RuntimeError(f"Failed to download {dest.name} from {url_list}")


def _prepare_embedded_runtime(runtime_dir: Path) -> Path:
    embed_zip = _download_cached(
        [
            PYTHON_EMBED_URL,
            "https://mirrors.huaweicloud.com/python/3.12.10/python-3.12.10-embed-amd64.zip",
            "https://npmmirror.com/mirrors/python/3.12.10/python-3.12.10-embed-amd64.zip",
        ],
        CACHE_DIR / "python-3.12.10-embed-amd64.zip",
    )
    get_pip = _download_cached(
        [
            GET_PIP_URL,
            "https://mirrors.aliyun.com/pypi/get-pip.py",
        ],
        CACHE_DIR / "get-pip.py",
    )

    if runtime_dir.exists():
        shutil.rmtree(runtime_dir)
    runtime_dir.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(embed_zip, "r") as zf:
        zf.extractall(runtime_dir)

    pth_files = list(runtime_dir.glob("python*._pth"))
    if not pth_files:
        raise FileNotFoundError(f"Missing ._pth file in {runtime_dir}")
    pth_path = pth_files[0]
    pth_path.write_text(
        "python312.zip\n.\n..\nLib\\site-packages\nimport site\n",
        encoding="utf-8",
    )

    py_exe = runtime_dir / "python.exe"
    isolated_env = {**os.environ, "PYTHONNOUSERSITE": "1", "PIP_USER": "0"}
    subprocess.run(
        [str(py_exe), str(get_pip), "--no-warn-script-location"],
        env=isolated_env,
        check=True,
    )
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

    # Trim bytecode caches so zip archives stay compact while keeping pip/runtime intact.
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
        "启动照片搜索.bat",
        "README.md",
        "README.zh-CN.md",
        "CHANGELOG.md",
        "LICENSE",
        "pyproject.toml",
    ):
        src = ROOT_DIR / root_file
        if src.exists():
            shutil.copy2(src, pkg_dir / root_file)

    (pkg_dir / "data").mkdir(parents=True, exist_ok=True)
    (pkg_dir / "models").mkdir(parents=True, exist_ok=True)


def _zip_directory(pkg_dir: Path, zip_out: Path) -> None:
    if zip_out.exists():
        zip_out.unlink()
    parent_len = len(str(pkg_dir.parent)) + 1
    print(f"[zip] Writing {zip_out.name} ...", flush=True)
    with zipfile.ZipFile(zip_out, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for root, dirs, files in os.walk(pkg_dir):
            dirs.sort()
            files.sort()
            if not dirs and not files:
                arc_dir = root[parent_len:].replace("\\", "/") + "/"
                zf.writestr(arc_dir, "")
            for fname in files:
                full = Path(root) / fname
                arc = str(full)[parent_len:].replace("\\", "/")
                zf.write(full, arc)
    mb = round(zip_out.stat().st_size / (1024 * 1024), 1)
    print(f"[ok] Built {zip_out} ({mb} MB)", flush=True)


def build_release(version: str, reuse_runtime: bool = False) -> tuple[Path, Path]:
    ver_tag = version if version.startswith("v") else f"v{version}"
    pkg_dir = STAGING_ROOT / PKG_NAME
    runtime_dir = pkg_dir / "runtime"
    if reuse_runtime and (runtime_dir / "python.exe").exists():
        for sub in ("app", "scripts", "models", "data"):
            target = pkg_dir / sub
            if target.exists():
                shutil.rmtree(target)
        print("[cache] Reusing prepared embedded runtime/", flush=True)
    else:
        if STAGING_ROOT.exists():
            shutil.rmtree(STAGING_ROOT)
        pkg_dir.mkdir(parents=True, exist_ok=True)
        _prepare_embedded_runtime(runtime_dir)

    _copy_app_files(pkg_dir)

    lite_zip = DIST_DIR / f"{PKG_NAME}-{ver_tag}-win64-lite.zip"
    _zip_directory(pkg_dir, lite_zip)

    models_src = ROOT_DIR / "models"
    models_dst = pkg_dir / "models"
    for fname in CORE_MODEL_FILES:
        src = models_src / fname
        if not src.exists():
            raise FileNotFoundError(f"Missing core model for full Release: {src}")
        shutil.copy2(src, models_dst / fname)

    full_zip = DIST_DIR / f"{PKG_NAME}-{ver_tag}-win64-full.zip"
    _zip_directory(pkg_dir, full_zip)
    return lite_zip, full_zip


def main() -> None:
    parser = argparse.ArgumentParser(description="Build portable Windows Release zips")
    parser.add_argument("--version", default="v1.2.0", help="Release tag (e.g. v1.2.0)")
    parser.add_argument(
        "--reuse-runtime",
        action="store_true",
        help="Reuse existing dist/staging runtime/ when only app code changed",
    )
    args = parser.parse_args()
    build_release(args.version, reuse_runtime=args.reuse_runtime)


if __name__ == "__main__":
    main()
