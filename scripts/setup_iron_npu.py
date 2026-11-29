"""Bootstrap portable Python 3.13, XRT 2.21.75 Windows SDK, and IRON (mlir-aie) for NPU Phoenix."""

from __future__ import annotations

import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
NPU_PY_DIR = ROOT_DIR / ".npu-py313"
XRT_SDK_ROOT = ROOT_DIR / ".xrt-sdk"
XRT_DIR = XRT_SDK_ROOT / "xrt"

PYTHON_NUGET_URL = "https://www.nuget.org/api/v2/package/python/3.13.2"
XRT_SDK_URL = "https://github.com/Xilinx/XRT/releases/download/2.21.75/xrt_windows_sdk.zip"
MLIR_AIE_LINKS = "https://github.com/Xilinx/mlir-aie/releases/expanded_assets/v1.4.5"
EUDSL_LINKS = "https://llvm.github.io/eudsl"
PEANO_LINKS = "https://github.com/Xilinx/llvm-aie/releases/expanded_assets/nightly"
PEANO_SPEC = "llvm-aie==22.0.0.2026102001+4f5df13d"

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _run(cmd: list[str], env: dict[str, str] | None = None) -> None:
    print("+", " ".join(cmd), flush=True)
    subprocess.run(cmd, env=env, check=True)


def _download(url: str, dest: Path) -> None:
    if dest.exists() and dest.stat().st_size > 1024 * 1024:
        print(f"[cached] {dest.name} ({dest.stat().st_size / 1048576:.1f} MB)", flush=True)
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(dest.suffix + ".part")
    tmp.unlink(missing_ok=True)
    _run(
        [
            "curl.exe",
            "-fSL",
            "--retry",
            "5",
            "--retry-delay",
            "2",
            "--retry-all-errors",
            "-o",
            str(tmp),
            url,
        ]
    )
    tmp.replace(dest)


def ensure_portable_python313(cache_dir: Path) -> Path:
    py_exe = NPU_PY_DIR / "python.exe"
    if py_exe.exists():
        print(f"[ok] Portable Python 3.13 ready: {py_exe}", flush=True)
        return py_exe

    nupkg = cache_dir / "python.3.13.2.zip"
    _download(PYTHON_NUGET_URL, nupkg)

    tmp_extract = cache_dir / "py313_extract"
    shutil.rmtree(tmp_extract, ignore_errors=True)
    print(f"Extracting {nupkg.name} -> {NPU_PY_DIR} ...", flush=True)
    with zipfile.ZipFile(nupkg, "r") as zf:
        for member in zf.infolist():
            if member.filename.startswith("tools/") and not member.is_dir():
                rel = Path(member.filename[len("tools/") :])
                target = tmp_extract / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(member) as src, open(target, "wb") as dst:
                    shutil.copyfileobj(src, dst)

    if NPU_PY_DIR.exists():
        shutil.rmtree(NPU_PY_DIR)
    shutil.move(str(tmp_extract), str(NPU_PY_DIR))
    if not py_exe.exists():
        raise FileNotFoundError(f"python.exe missing after extraction in {NPU_PY_DIR}")

    # Ensure pip exists inside portable NuGet Python
    _run([str(py_exe), "-m", "ensurepip", "--upgrade"])
    return py_exe


def ensure_xrt_sdk(cache_dir: Path) -> Path:
    pyxrt_pyd = XRT_DIR / "python" / "pyxrt.pyd"
    if pyxrt_pyd.exists():
        print(f"[ok] XRT SDK ready: {XRT_DIR}", flush=True)
        return XRT_DIR

    sdk_zip = cache_dir / "xrt_windows_sdk_2.21.75.zip"
    _download(XRT_SDK_URL, sdk_zip)

    tmp_extract = cache_dir / "xrt_extract"
    shutil.rmtree(tmp_extract, ignore_errors=True)
    print(f"Extracting {sdk_zip.name} -> {XRT_DIR} ...", flush=True)
    with zipfile.ZipFile(sdk_zip, "r") as zf:
        for member in zf.infolist():
            norm = member.filename.replace("\\", "/")
            if norm.startswith("xrt_sdk/xrt/") and not member.is_dir():
                rel = Path(norm[len("xrt_sdk/xrt/") :])
                target = tmp_extract / rel
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(member) as src, open(target, "wb") as dst:
                    shutil.copyfileobj(src, dst)

    XRT_SDK_ROOT.mkdir(parents=True, exist_ok=True)
    if XRT_DIR.exists():
        shutil.rmtree(XRT_DIR)
    shutil.move(str(tmp_extract), str(XRT_DIR))
    if not pyxrt_pyd.exists():
        raise FileNotFoundError(f"pyxrt.pyd not found at {pyxrt_pyd}")
    return XRT_DIR


def _is_module_importable(py_exe: Path, stmt: str) -> bool:
    proc = subprocess.run(
        [str(py_exe), "-c", stmt],
        capture_output=True,
        text=True,
        creationflags=_NO_WINDOW,
    )
    return proc.returncode == 0


def install_iron_packages(py_exe: Path) -> None:
    if _is_module_importable(
        py_exe,
        "import numpy, ml_dtypes, cloudpickle, aie.iron; "
        "assert tuple(int(x) for x in numpy.__version__.split('.')[:2]) >= (2, 5)",
    ):
        print("[ok] mlir_aie / numpy already installed in .npu-py313", flush=True)
    else:
        _run([str(py_exe), "-m", "pip", "install", "--upgrade", "pip"])
        _run(
            [
                str(py_exe),
                "-m",
                "pip",
                "install",
                "numpy>=2.5.3,<3.0",
                "ml_dtypes>=0.6.0",
                "cloudpickle",
            ]
        )
        # Install mlir_aie==1.4.5 alongside eudsl-python-extras
        _run(
            [
                str(py_exe),
                "-m",
                "pip",
                "install",
                "--find-links",
                MLIR_AIE_LINKS,
                "--find-links",
                EUDSL_LINKS,
                "--config-settings=EUDSL_PYTHON_EXTRAS_HOST_PACKAGE_PREFIX=aie",
                "mlir_aie==1.4.5",
            ]
        )

    site_pkg = NPU_PY_DIR / "Lib" / "site-packages"
    peano_installed = (site_pkg / "llvm_aie").is_dir() or (site_pkg / "llvm-aie").is_dir()
    if not peano_installed:
        _run(
            [
                str(py_exe),
                "-m",
                "pip",
                "install",
                "--find-links",
                PEANO_LINKS,
                PEANO_SPEC,
            ]
        )
    else:
        print("[ok] llvm-aie (Peano) already installed in .npu-py313", flush=True)


def fixup_llvm_aie_windows() -> None:
    """Replicate Xilinx/mlir-aie utils/iron_setup.py fixup_llvm_aie_windows."""
    site_pkg = NPU_PY_DIR / "Lib" / "site-packages"
    mlir_prefix = site_pkg / "aie"
    if not (mlir_prefix / "bin" / "llvm-objcopy.exe").exists():
        mlir_prefix = site_pkg / "mlir_aie"

    peano_root = None
    for cand_name in ("llvm-aie", "llvm_aie"):
        cand = site_pkg / cand_name
        if (cand / "lib").is_dir():
            peano_root = cand
            break
    if peano_root is None:
        raise FileNotFoundError(f"llvm-aie package directory not found under {site_pkg}")

    objcopy_candidates = (
        mlir_prefix / "bin" / "llvm-objcopy.exe",
        peano_root / "bin" / "llvm-objcopy.exe",
    )
    objcopy_exe = next((p for p in objcopy_candidates if p.exists()), None)
    if objcopy_exe is None:
        found = list(site_pkg.rglob("llvm-objcopy.exe"))
        if not found:
            raise FileNotFoundError(f"llvm-objcopy.exe not found in {site_pkg}")
        objcopy_exe = found[0]

    toolchains = sorted(p for p in (peano_root / "lib").glob("*-none-unknown-elf") if p.is_dir())
    if not toolchains:
        raise FileNotFoundError(f"No *-none-unknown-elf toolchains under {peano_root / 'lib'}")

    for tc in toolchains:
        for src_name, alias_name in (("c.lib", "libc.a"), ("m.lib", "libm.a")):
            src = tc / src_name
            alias = tc / alias_name
            if not alias.exists():
                if not src.exists():
                    raise FileNotFoundError(f"Missing {src} in {tc}")
                shutil.copy2(src, alias)
                print(f"[fixup] copied {src_name} -> {alias_name} in {tc.name}", flush=True)

        crt1 = tc / "crt1.o"
        if not crt1.exists():
            raise FileNotFoundError(f"Missing {crt1}")
        _run([str(objcopy_exe), "--remove-section=.deplibs", str(crt1)])
        print(f"[fixup] stripped .deplibs from {crt1}", flush=True)


def find_kipudrv_dir() -> Path:
    repo = Path(r"C:\Windows\System32\DriverStore\FileRepository")
    matches = sorted(
        (p for p in repo.glob("kipudrv.inf_amd64_*") if p.is_dir()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not matches:
        raise FileNotFoundError("kipudrv.inf_amd64_* driver directory not found")
    return matches[0]


def smoke_check_pyxrt(py_exe: Path) -> None:
    drv = find_kipudrv_dir()
    xrt_bin = XRT_DIR / "bin"
    xrt_py = XRT_DIR / "python"
    code = f"""
import os, sys
for d in [r"{drv}", r"{xrt_bin}"]:
    if os.path.isdir(d):
        os.add_dll_directory(d)
        os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")
sys.path.insert(0, r"{xrt_py}")
import pyxrt
dev = pyxrt.device(0)
name = dev.get_info(pyxrt.xrt_info_device.name)
bdf = dev.get_info(pyxrt.xrt_info_device.bdf)
print("PYXRT_SMOKE_OK:", repr(name), repr(bdf))
assert "Phoenix" in name or "npu" in name.lower(), f"Unexpected device: {{name!r}}"
import aie.iron as iron
print("IRON_IMPORT_OK:", iron.__file__)
"""
    _run([str(py_exe), "-c", code])


def main() -> None:
    cache_dir = Path(tempfile.gettempdir()) / "iron_npu_cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    py_exe = ensure_portable_python313(cache_dir)
    ensure_xrt_sdk(cache_dir)
    install_iron_packages(py_exe)
    fixup_llvm_aie_windows()
    smoke_check_pyxrt(py_exe)
    print("NPU environment setup completed cleanly!", flush=True)


if __name__ == "__main__":
    main()
