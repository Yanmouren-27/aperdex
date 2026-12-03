"""Compute SHA256 hashes from GitHub Release assets and update Winget + Homebrew manifests."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
REPO = "Yanmouren-27/aperdex"


def sha256_url(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "Aperdex-Release-Hasher/1.5"})
    h = hashlib.sha256()
    with urllib.request.urlopen(req, timeout=120) as resp:
        while True:
            chunk = resp.read(512 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest().upper()


def update_manifests(version: str, win_sha256: str, mac_sha256: str) -> None:
    ver_clean = version.lstrip("v")
    wg_dir = ROOT_DIR / "packaging" / "winget"
    dl_base = f"https://github.com/{REPO}/releases/download/v{ver_clean}"
    for yml in wg_dir.glob("Yanmouren.Aperdex*.yaml"):
        txt = yml.read_text(encoding="utf-8")
        txt = re.sub(r"PackageVersion:\s*\S+", f"PackageVersion: {ver_clean}", txt)
        if yml.name.endswith(".installer.yaml"):
            txt = re.sub(
                r"InstallerUrl:\s*\S+",
                f"InstallerUrl: {dl_base}/Aperdex.Setup.{ver_clean}.exe",
                txt,
            )
            txt = re.sub(
                r"InstallerSha256:\s*\S+",
                f"InstallerSha256: {win_sha256.upper()}",
                txt,
            )
        yml.write_text(txt, encoding="utf-8")

    cask = ROOT_DIR / "packaging" / "homebrew" / "Casks" / "aperdex.rb"
    ctxt = cask.read_text(encoding="utf-8")
    ctxt = re.sub(r'version\s+"[^"]+"', f'version "{ver_clean}"', ctxt)
    ctxt = re.sub(r'sha256\s+"[^"]+"', f'sha256 "{mac_sha256.lower()}"', ctxt)
    cask.write_text(ctxt, encoding="utf-8")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--tag", default="latest", help="Release tag such as v1.4.0 or latest")
    args = ap.parse_args()

    api_url = (
        f"https://api.github.com/repos/{REPO}/releases/latest"
        if args.tag == "latest"
        else f"https://api.github.com/repos/{REPO}/releases/tags/{args.tag}"
    )
    req = urllib.request.Request(api_url, headers={"User-Agent": "Aperdex-Release-Hasher/1.5"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        rel = json.loads(resp.read().decode("utf-8"))

    tag = str(rel["tag_name"])
    ver = tag.lstrip("v")
    assets = {str(a["name"]): str(a["browser_download_url"]) for a in rel.get("assets", [])}
    win_name = f"Aperdex.Setup.{ver}.exe"
    mac_name = f"Aperdex-{ver}-arm64.dmg"
    if win_name not in assets or mac_name not in assets:
        raise SystemExit(f"Expected {win_name} and {mac_name} in {list(assets)}")

    print(f"Hashing {win_name} ...")
    win_sha = sha256_url(assets[win_name])
    print(f"Hashing {mac_name} ...")
    mac_sha = sha256_url(assets[mac_name])
    update_manifests(ver, win_sha, mac_sha)
    print(f"Updated Winget & Homebrew manifests for v{ver}:\n  EXE={win_sha}\n  DMG={mac_sha}")


if __name__ == "__main__":
    main()
