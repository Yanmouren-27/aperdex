"""Stage self-contained backend runtime + app + ONNX models into desktop/bundle/."""

from __future__ import annotations

import argparse
import os
import shutil
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent.parent
DESKTOP_BUNDLE = ROOT_DIR / "desktop" / "bundle"
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))


def stage_backend(include_models: bool = True, arch: str = "arm64") -> Path:
    """Populate desktop/bundle/ with standalone Python, app code, and optional models."""
    if DESKTOP_BUNDLE.exists():
        shutil.rmtree(DESKTOP_BUNDLE)
    DESKTOP_BUNDLE.mkdir(parents=True, exist_ok=True)

    if os.name == "nt":
        from scripts.build_release import (
            CORE_MODEL_FILES,
            _copy_app_files,
            _prepare_embedded_runtime,
        )

        _copy_app_files(DESKTOP_BUNDLE)
        _prepare_embedded_runtime(DESKTOP_BUNDLE / "python")
    else:
        from scripts.build_macos_release import (
            CORE_MODEL_FILES,
            _copy_app_files,
            _prepare_embedded_runtime,
        )

        _copy_app_files(DESKTOP_BUNDLE)
        _prepare_embedded_runtime(DESKTOP_BUNDLE / "python", arch=arch)

    models_dst = DESKTOP_BUNDLE / "models"
    models_dst.mkdir(parents=True, exist_ok=True)
    if include_models:
        models_src = ROOT_DIR / "models"
        copied = 0
        for name in CORE_MODEL_FILES:
            for candidate in (name, f"{name}.data"):
                src = models_src / candidate
                if src.exists():
                    shutil.copy2(src, models_dst / candidate)
                    copied += 1
        print(f"[stage] Copied {copied} model files into {models_dst}", flush=True)

    print(f"[stage] Ready: {DESKTOP_BUNDLE}", flush=True)
    return DESKTOP_BUNDLE


def main() -> None:
    """CLI entry point for staging the Electron backend bundle."""
    parser = argparse.ArgumentParser(description="Stage Aperdex backend for Electron packaging")
    parser.add_argument("--no-models", action="store_true", help="Skip bundling local ONNX weights")
    parser.add_argument("--arch", default="arm64", choices=("arm64", "x86_64", "x64"))
    args = parser.parse_args()
    stage_backend(include_models=not args.no_models, arch=args.arch)


if __name__ == "__main__":
    main()
