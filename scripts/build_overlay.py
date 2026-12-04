"""Build the small code-only update package and its manifest for a release.

Outputs (in ``dist/`` by default):
  - ``aperdex-app-<version>.zip``  contains only the ``app/`` folder
  - ``update-manifest.json``       version, minimum shell version, size, sha256, release notes
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
NOTES_DIR = ROOT_DIR / "release-notes"


def read_version_info() -> tuple[str, str]:
    text = (ROOT_DIR / "app" / "version.py").read_text(encoding="utf-8")
    ver = re.search(r'__version__\s*=\s*"(\d+\.\d+\.\d+)"', text)
    min_shell = re.search(r'MIN_SHELL_VERSION\s*=\s*"(\d+\.\d+\.\d+)"', text)
    if not ver or not min_shell:
        raise SystemExit("app/version.py must define __version__ and MIN_SHELL_VERSION")
    return ver.group(1), min_shell.group(1)


def changelog_section(version: str) -> str:
    path = ROOT_DIR / "CHANGELOG.md"
    if not path.exists():
        return ""
    text = path.read_text(encoding="utf-8")
    m = re.search(rf"^## \[{re.escape(version)}\][^\n]*\n(.*?)(?=^## \[|\Z)", text, re.S | re.M)
    return m.group(1).strip() if m else ""


def read_notes(version: str, lang: str) -> str:
    path = NOTES_DIR / f"{version}.{lang}.md"
    if path.exists():
        return path.read_text(encoding="utf-8").strip()
    return changelog_section(version) if lang == "en" else ""


def build_zip(zip_path: Path) -> None:
    app_dir = ROOT_DIR / "app"
    with zipfile.ZipFile(zip_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for file in sorted(app_dir.rglob("*")):
            if not file.is_file() or "__pycache__" in file.parts or file.suffix == ".pyc":
                continue
            zf.write(file, file.relative_to(ROOT_DIR).as_posix())


def build(out_dir: Path, expect_tag: str | None = None) -> tuple[Path, Path]:
    version, min_shell = read_version_info()
    if expect_tag and expect_tag.lstrip("v") != version:
        raise SystemExit(f"Release tag {expect_tag} does not match app/version.py ({version})")
    out_dir.mkdir(parents=True, exist_ok=True)
    zip_path = out_dir / f"aperdex-app-{version}.zip"
    build_zip(zip_path)
    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    manifest = {
        "version": version,
        "min_shell": min_shell,
        "overlay": {
            "name": zip_path.name,
            "size": zip_path.stat().st_size,
            "sha256": digest,
        },
        "notes_zh": read_notes(version, "zh-CN"),
        "notes_en": read_notes(version, "en"),
    }
    manifest_path = out_dir / "update-manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[ok] {zip_path.name} ({zip_path.stat().st_size // 1024} KB) sha256={digest[:12]}...")
    return zip_path, manifest_path


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--out", default=str(ROOT_DIR / "dist"))
    ap.add_argument("--expect-tag", default=None, help="Fail if app/version.py does not match")
    args = ap.parse_args()
    build(Path(args.out), args.expect_tag)


if __name__ == "__main__":
    main()
