"""Fetch Ryzen AI 1.9.0 core wheels via HTTP Range from official MSI zip and install into .venv."""

from __future__ import annotations

import shutil
import struct
import subprocess
import tempfile
import zlib
from pathlib import Path

ZIP_URL = "https://download.amd.com/opendownload/RyzenAI/1.9.0/ryzen-ai-1.9.0-msi.zip"
ROOT_DIR = Path(__file__).resolve().parent.parent
VENV_PY = ROOT_DIR / ".venv" / "Scripts" / "python.exe"

# Verified Zip64 offsets and exact uncompressed file sizes from ryzen-ai-1.9.0.msi
CAB_SLICES = [
    ("ryzenai_7.cab", 5107839381, 303283728, {
        307779597: "onnxruntime_vitisai-1.30.0-py3-none-win_amd64.whl",
    }),
    ("ryzenai_6.cab", 5023792160, 84047178, {
        86136414: "onnxruntime_providers_ryzenai-1.9.0-py3-none-win_amd64.whl",
    }),
    ("ryzenai_11.cab", 1251236953, 17982104, {
        4012666: "voe-1.9.0-py3-none-win_amd64.whl",
        1504397: "ryzenai_onnx_utils-1.9.0-py3-none-win_amd64.whl",
    }),
    ("ryzenai_12.cab", 1269219101, 562583043, {
        581478401: "waic-1.9.0-py3-none-win_amd64.whl",
    }),
    ("ryzenai_3.cab", 3648761675, 108275194, {
        42621218: "flexml-1.9.0-py3-none-win_amd64.whl",
        68198466: "flexmlrt-1.9.0-py3-none-win_amd64.whl",
    }),
    ("ryzenai_4.cab", 3757036912, 118665089, {
        119513691: "llvm_aie-1.9.0-py3-none-win_amd64.whl",
    }),
    ("ryzenai_2.cab", 3141621010, 440483504, {
        443532769: "cardano-1.9.0-py3-none-win_amd64.whl",
    }),
]


def fetch_range(start: int, end: int) -> bytes:
    with tempfile.NamedTemporaryFile(suffix=".bin", delete=False) as tf:
        tmp_path = Path(tf.name)
    try:
        subprocess.run(
            [
                "curl.exe",
                "-fSL",
                "--retry",
                "5",
                "--retry-delay",
                "2",
                "--retry-all-errors",
                "-r",
                f"{start}-{end}",
                "-A",
                "Mozilla/5.0",
                "-o",
                str(tmp_path),
                ZIP_URL,
            ],
            check=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        return tmp_path.read_bytes()
    finally:
        tmp_path.unlink(missing_ok=True)


def main() -> None:
    work_dir = Path(tempfile.gettempdir()) / "ryzenai_19_wheels"
    work_dir.mkdir(parents=True, exist_ok=True)
    wheel_paths: list[Path] = []

    for cab_name, lh_off, comp_sz, size_map in CAB_SLICES:
        target_whls = [work_dir / whl for whl in size_map.values()]
        if all(p.exists() and p.stat().st_size > 100000 for p in target_whls):
            print(f"[cached] {cab_name} -> {[p.name for p in target_whls]}")
            wheel_paths.extend(target_whls)
            continue

        extract_dir = work_dir / f"ex_{cab_name[:-4]}"
        # Reuse already-extracted directory if present
        if not extract_dir.exists() or not any(extract_dir.iterdir()):
            print(f"Downloading {cab_name} ({comp_sz / 1048576:.1f} MB compressed)...")
            hdr = fetch_range(lh_off, lh_off + 255)
            fn_len, ex_len = struct.unpack_from("<HH", hdr, 26)
            data_start = lh_off + 30 + fn_len + ex_len
            compressed = fetch_range(data_start, data_start + comp_sz - 1)
            cab_bytes = zlib.decompress(compressed, -15)

            cab_path = work_dir / cab_name
            cab_path.write_bytes(cab_bytes)
            extract_dir.mkdir(exist_ok=True)
            subprocess.run(
                ["expand.exe", str(cab_path), "-F:*", str(extract_dir)],
                check=True,
                stdout=subprocess.DEVNULL,
            )
            cab_path.unlink(missing_ok=True)
        else:
            print(f"[reusing extracted] {extract_dir}")

        extracted_by_size = {f.stat().st_size: f for f in extract_dir.iterdir() if f.is_file()}
        for expected_sz, whl_name in size_map.items():
            src = extracted_by_size.get(expected_sz)
            if src is None:
                found = {k: v.name for k, v in extracted_by_size.items()}
                raise FileNotFoundError(
                    f"Size {expected_sz} for {whl_name} not found in {cab_name}; found={found}"
                )
            dst = work_dir / whl_name
            shutil.move(str(src), str(dst))
            wheel_paths.append(dst)
            print(f"  ready: {dst.name} ({dst.stat().st_size / 1048576:.1f} MB)")

        shutil.rmtree(extract_dir, ignore_errors=True)

    print("Installing Ryzen AI 1.9.0 wheels into .venv...")
    subprocess.run(
        [
            str(VENV_PY),
            "-m",
            "pip",
            "install",
            "--no-deps",
            *[str(p) for p in wheel_paths],
        ],
        check=True,
    )
    print("Done installing Ryzen AI 1.9.0 wheels.")


if __name__ == "__main__":
    main()
