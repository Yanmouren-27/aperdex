<div align="center">

# Aperdex

**Search by scene, text inside images, or people — offline on your own computer.**

**English** · [简体中文](README.zh-CN.md) · [Website](https://aperdex.yanmouren.cc)

[![Release](https://img.shields.io/github/v/release/Yanmouren-27/aperdex?style=flat-square&color=111111)](https://github.com/Yanmouren-27/aperdex/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/Yanmouren-27/aperdex/ci.yml?branch=main&style=flat-square)](https://github.com/Yanmouren-27/aperdex/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-111111.svg?style=flat-square)](LICENSE)

<br />

![Aperdex](site/assets/og.jpg)

</div>

Aperdex is a local desktop photo and video search app for Windows and macOS. Pick your existing folders, let it index once on your machine, and search tens of thousands of photos, screenshots, and videos in milliseconds — with no cloud upload, no account, and no copies of your original files.

---

## What it does

- **Scene, person, and video search**: Describe a scene in English or Chinese, combine a person avatar chip with any query, or search inside local videos and jump straight to the matching second.
- **Screenshots & text kept separate**: Screenshots, receipts, and text-heavy captures are grouped in their own view so your camera roll stays clean. Search any word inside an image and copy the recognized text in one click.
- **Color swatches & Collections**: Pick a color dot to pull photos with matching tones, save any search or selection into virtual cross-folder Collections without copying files, and remove image backgrounds offline with the optional cutout pack.
- **People & relationship graph**: Groups recurring faces locally, suggests look-alike groups for one-click merging, and renders a co-occurrence graph from group photos.
- **Culling & cleanup**: Fold near-duplicate bursts, compare up to 4 shots side by side at 100% zoom, star/reject photos with keyboard shortcuts (`1–5`, `X`), and screen blurry, dark, overexposed, or eyes-closed shots. Cleanup only moves files to the system Trash.
- **Customizable topbar & dark/light themes**: Pin or hide topbar tabs (`Library`, `People`, `Screenshots & Text`, `Collections`, `Cleanup`, `Videos`, `Similar Groups`, `Quality Check`) to match how you browse.
- **Camera formats & metadata**: Reads JPG, PNG, WEBP, BMP, Apple HEIC/HEIF, common video formats, and 10 camera RAW formats (ARW, CR2/CR3, NEF, RAF, DNG, ORF, RW2, PEF, SRW) stacked with matching JPEGs. Displays camera body, lens, exposure, color palette, and offline GPS place names.
- **On-demand packs & in-app updates**: Core search runs offline after the first download; Faces, Text Recognition, Offline Cutout, and Anime/Illustration search can be installed or removed anytime in Settings. Compatible updates install inside the app.

---

## Install

Download the latest desktop build from [GitHub Releases](https://github.com/Yanmouren-27/aperdex/releases/latest):

- **Windows (64-bit)**: `Aperdex.Setup.<version>.exe` (installer) or `Aperdex.<version>.exe` (portable).
- **macOS (Apple Silicon)**: `Aperdex-<version>-arm64.dmg`.

On first launch, install the core search model (~720 MB) inside Settings → Capability Packs, then click **`+ Add Folder`** (or pick from the auto-discovered top photo folders). Everything runs offline after that.

### Run from source

Requires **Python 3.12** (Windows 10/11 x64 or macOS):

```bash
git clone https://github.com/Yanmouren-27/aperdex.git
cd aperdex
python -m venv .venv
# Windows: .venv\Scripts\activate   |   macOS/Linux: source .venv/bin/activate
pip install -e ".[dev]"
uvicorn app.server:app --host 127.0.0.1 --port 8765
```

Then open `http://127.0.0.1:8765` in your browser.

---

## Local data & privacy

- **Read-only indexing**: Original folders are never modified, renamed, or duplicated.
- **Local-only storage**: Index records, thumbnails, and optional face groups live in the local `data/` directory. You can inspect storage usage or clear all local face data anytime from the topbar **`Offline`** panel.
- **Hardware acceleration**: Automatically picks available local hardware (DirectML GPU on Windows, Apple Silicon CoreML on macOS, optional AMD Ryzen AI NPU, or CPU), switchable anytime under **Settings → Background & Speed**.
- **Optional LAN access**: Set `APERDEX_ALLOW_LAN=1` (with `APERDEX_ACCESS_TOKEN` recommended) if you want to reach your library on your home network.

---

## Upgrading & development

- Compatible desktop updates can be applied directly inside **Settings → Software Updates** without re-indexing or re-downloading models (maintainers: see [packaging/cloudflare/README.md](packaging/cloudflare/README.md)).
- Run checks locally:

```bash
ruff check app scripts tests desktop/scripts
pytest -q
```

---

## License

[MIT](LICENSE)
