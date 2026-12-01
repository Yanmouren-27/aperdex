"""Download local face detection, recognition, and 106-point landmark ONNX models."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT_DIR / "models"

MODEL_SPECS = [
    (
        "face_det_yunet.onnx",
        "opencv/face_detection_yunet",
        "face_detection_yunet_2023mar.onnx",
    ),
    (
        "face_rec_arcface.onnx",
        "immich-app/buffalo_l",
        "recognition/model.onnx",
    ),
    (
        "face_landmark_106.onnx",
        "public-data/insightface",
        "models/buffalo_l/2d106det.onnx",
    ),
    (
        "ocr_det_v4.onnx",
        "SWHL/RapidOCR",
        "PP-OCRv4/ch_PP-OCRv4_det_infer.onnx",
    ),
    (
        "ocr_rec_v4.onnx",
        "SWHL/RapidOCR",
        "PP-OCRv4/ch_PP-OCRv4_rec_infer.onnx",
    ),
]


def _download_with_curl(repo_id: str, remote_path: str, dest: Path) -> None:
    tmp = dest.with_suffix(".tmp")
    hf_url = f"https://huggingface.co/{repo_id}/resolve/main/{remote_path}"
    mirror_url = f"https://hf-mirror.com/{repo_id}/resolve/main/{remote_path}"
    urls = (
        [hf_url, mirror_url]
        if os.environ.get("GITHUB_ACTIONS") == "true"
        else [mirror_url, hf_url]
    )
    curl_bin = shutil.which("curl.exe") or shutil.which("curl") or "curl"
    for url in urls:
        print(f"  curl -> {url}", flush=True)
        proc = subprocess.run(
            [
                curl_bin,
                "-fSL",
                "--connect-timeout",
                "15",
                "--max-time",
                "180",
                "--retry",
                "5",
                "--retry-delay",
                "2",
                "-o",
                str(tmp),
                url,
            ],
            capture_output=False,
        )
        if proc.returncode == 0 and tmp.exists() and tmp.stat().st_size > 50_000:
            tmp.replace(dest)
            return
        tmp.unlink(missing_ok=True)
    raise RuntimeError(f"Failed to download {repo_id}/{remote_path}")


def ensure_aux_models() -> None:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    for local_name, repo_id, remote_path in MODEL_SPECS:
        dest = MODELS_DIR / local_name
        if dest.exists() and dest.stat().st_size > 50_000:
            kb = dest.stat().st_size // 1024
            print(f"[ok] {local_name} already present ({kb} KB)", flush=True)
            continue
        print(f"[dl] {local_name} <- {repo_id}/{remote_path} ...", flush=True)
        try:
            _download_with_curl(repo_id, remote_path, dest)
        except Exception as exc:
            print(f"  curl failed ({exc}); trying huggingface_hub ...", flush=True)
            from huggingface_hub import hf_hub_download

            cached = hf_hub_download(repo_id=repo_id, filename=remote_path)
            tmp = dest.with_suffix(".tmp")
            shutil.copy2(cached, tmp)
            tmp.replace(dest)
        print(f"[ok] saved {local_name} ({dest.stat().st_size // 1024} KB)", flush=True)


if __name__ == "__main__":
    ensure_aux_models()
    sys.exit(0)
