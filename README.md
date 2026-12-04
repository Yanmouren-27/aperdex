<div align="center">

# Aperdex

**Zero-cloud desktop AI search for local photos, screenshots, faces, and videos.**

**English** · [简体中文](README.zh-CN.md) · [Website](https://aperdex.yanmouren.cc)

[![Release](https://img.shields.io/github/v/release/Yanmouren-27/aperdex?style=flat-square&color=111827)](https://github.com/Yanmouren-27/aperdex/releases)
[![CI](https://img.shields.io/github/actions/workflow/status/Yanmouren-27/aperdex/ci.yml?branch=main&style=flat-square)](https://github.com/Yanmouren-27/aperdex/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](LICENSE)
![Platform: Windows x64 | macOS](https://img.shields.io/badge/Platform-Windows%20x64%20%7C%20macOS-0078D6?style=flat-square)

<br />

![Aperdex Demo](docs/assets/demo.gif)

</div>

Aperdex turns any Windows PC or Mac into a fast, completely offline visual search engine for your local folders. Search tens of thousands of photos by plain description, pull up screenshots and receipts by the text inside them, jump straight to matching timestamps in local videos, group people by face, screen out blurry or overexposed shots, and browse HEIC and RAW+JPEG pairs folded cleanly together — with zero cloud uploads, zero Docker containers, and zero complex server setup required.

---

## Why Aperdex?

| Capability | **Aperdex** | **Self-Hosted Suites** *(Immich / PhotoPrism)* | **File Explorers** *(Windows Explorer / Everything)* |
| :--- | :--- | :--- | :--- |
| **Setup** | Unzip & double-click portable bundle | Server, Docker, database & background services | Built-in / instant filename scan |
| **100% Offline & Local-Only** | Runs on `127.0.0.1` with zero network calls | Runs on your own server | Local disk only |
| **Semantic Photo Search** | Natural-language CN/EN + time, person & camera filters | Smart search included | Filenames & metadata only |
| **Offline Screenshot OCR** | Built-in bilingual text search inside receipts, slides & chats | Limited / external plugins | Partial Windows Search index |
| **Video Timestamp Jump** | Search frames & jump straight to the matching second | Video transcoding/playback | File-level only |
| **Hardware Acceleration** | AMD Ryzen NPU, DirectML GPU, Apple CoreML & CPU | Server GPU / CPU | CPU only |
| **Original File Safety** | Strictly read-only — never moves, renames, or deletes originals | Manages library storage | Manual file operations |

---

## Key Features

- **Optional Anime & Illustration Search**: install the ~379 MB WD ViT Tagger v3 from Packs. It tags existing and new images offline, improving search for visual details like blue hair, school uniforms, and cat ears. This pack uses the CPU and does not replace core visual search.
- **Hybrid Semantic & Similarity Search**: Describe a scene in plain English or Chinese (*"black puppy"*, *"city night lights"*, *"last summer sunset"*), combine time ranges, named people, or camera codes/filenames, or find visually similar shots from any image. Low-confidence noise is filtered automatically.
- **Offline Text Search inside Images (OCR)**: Automatically extracts Chinese and English text from screenshots, chat logs, slides, receipts, tickets, and street signs using local ONNX models so exact keywords jump right to the top.
- **Face Clustering, Merge & Relationship Graph**: Detects and groups recurring faces locally (`YuNet` + `ArcFace`), suggests similar people to merge (persisted across re-indexing), and builds an interactive co-occurrence graph from group photos — click any connection to view shared photos.
- **Video Frame Search & Timestamp Jump**: Samples keyframes from local videos so you can search inside footage and seek straight to the matching moment in the built-in player.
- **Non-Destructive Flaw Screening & Near-Duplicate Groups**: Surfaces blurry, underexposed, overexposed (with white-background document protection), or eyes-closed shots with one-click *"Ignore"* curation, alongside near-duplicate burst groups with sharpest-frame picks — originals on disk are never touched.
- **Folder Management & Infinite Scroll**: Add or cleanly remove indexed folders without leaving stale data behind, with smooth infinite-scroll browsing across every view.
- **HEIC / RAW + JPEG & Duplicate Folding**: Supports iPhone/Mac `.HEIC`/`.HEIF` photos out of the box, automatically stacks matching camera RAW files (`.ARW`, `.CR2`, `.NEF`, `.DNG`, etc.) with their JPEG pairs, and folds duplicate copies to show the sharpest frame.
- **Auto Hardware Acceleration + Live Switcher**: Automatically picks **AMD Ryzen AI NPU → Windows DirectML GPU (NVIDIA / Intel / AMD, no CUDA needed) → Apple Silicon CoreML → CPU**, with one-click switching right from the top-left pill.

---

## Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshot-light.png" alt="Aperdex Light Mode Gallery" />
      <br /><sub><b>Light Mode Gallery</b> — clean responsive grid with album & hardware pills</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshot-dark.png" alt="Aperdex Dark Mode Gallery" />
      <br /><sub><b>Dark Mode Gallery</b> — one-click theme switch persisted locally</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/assets/screenshot-search.png" alt="Semantic Search Results" />
      <br /><sub><b>Natural-Language Search</b> — sub-millisecond vector ranking with match scores</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/assets/screenshot-ocr.png" alt="Offline OCR Search Results" />
      <br /><sub><b>Local Offline OCR</b> — exact keyword matching inside screenshots & receipts</sub>
    </td>
  </tr>
</table>

---

## Quick Start (Windows Portable Release)

No Python, Git, or CUDA installation is required:

1. Download the latest archive from [GitHub Releases](https://github.com/Yanmouren-27/aperdex/releases):
   - **`aperdex-*-win64-full.zip`** *(Recommended, ~973 MB)* — batteries included: portable Python runtime, DirectML hardware acceleration, and all vision, face, and OCR ONNX models. Works completely offline after unzipping.
   - **`aperdex-*-win64-lite.zip`** *(~142 MB)* — includes the portable Python runtime and acceleration packages without model weights; after unzipping, run:
     ```powershell
     .\runtime\python.exe scripts\export_model.py
     .\runtime\python.exe scripts\download_aux_models.py
     ```
2. Extract the zip file to a folder on your PC (avoiding protected `Program Files` paths).
3. Double-click **`启动照片搜索.bat`** in the root folder. It starts the local server and opens `http://127.0.0.1:8765` in your browser.
4. Click **`+ 添加文件夹`** *(Add Folder)* to choose any local photo/video folders using the native Windows Explorer dialog. Wait for the first scan to finish and start searching.

---

## Quick Start (macOS — Apple Silicon & Intel)

Supports **Apple Silicon (M1 / M2 / M3 / M4 CoreML acceleration)** and **Intel Macs (CPU mode)**, including native **Finder** folder picking / reveal and **HEIC / HEIF** photo decoding:

1. Download **`aperdex-*-macos-arm64-full.tar.gz`** from [GitHub Releases](https://github.com/Yanmouren-27/aperdex/releases) (or clone the repo and run with **Python 3.12** via [Run from Source](#run-from-source)).
2. Double-click **`启动照片搜索.command`** in Finder (if macOS Gatekeeper blocks the first run of an unsigned script, right-click → **Open**, or run `xattr -dr com.apple.quarantine .` once inside the extracted folder).
3. Your default browser opens `http://127.0.0.1:8765` automatically; click **`+ 添加文件夹`** *(Add Folder)* to pick folders from Finder.

> Tip: You can also package a self-contained macOS `.tar.gz` bundle locally with `python3 scripts/build_macos_release.py`.

---

## Upgrading Without Losing Your Index

All scanned photo embeddings, thumbnails, face clusters/names, and OCR text live inside the **`data/`** folder next to the launcher (`data/photos.db`, `data/thumbs/`, `data/faces/`, `data/video_thumbs/`).

When upgrading to a newer portable release:
1. Close any running Aperdex window/terminal.
2. Unzip the new release into a new folder.
3. Copy your old **`data/`** directory into the new release root before launching `启动照片搜索.bat` (Windows) or `启动照片搜索.command` (macOS).

---

## Hardware Acceleration

At startup, Aperdex automatically picks the fastest available local backend in this order:

**AMD Ryzen AI NPU → Windows DirectML GPU (NVIDIA / Intel / AMD) → Apple Silicon CoreML (Neural Engine + GPU) → CPU fallback**

- **Live Switcher**: Click the hardware pill at the top-left of the web UI at any time to switch between Auto, NPU, specific GPUs, or CPU mode (your preference is saved automatically).
- **Environment Variable (Optional)**: Set `PHOTO_GPU_PREF` before launch (`auto`, `nvidia`, `iris`, `amd`, `integrated`, `discrete`, `cpu`).
- **AMD Ryzen 7840 / 8845 Phoenix NPU (Advanced / From Source)**: Run the optional XRT/IRON kernel setup scripts under [Run from Source](#run-from-source) to enable 12-core NPU + GPU cooperative inference.

---

## FAQ

<details>
<summary><b>Windows SmartScreen warns when running the zip or launcher — why?</b></summary>

Open-source releases are not currently code-signed with an expensive commercial EV certificate, so Windows Defender SmartScreen may show *"Windows protected your PC"* on the first launch of `启动照片搜索.bat`. Click **More info → Run anyway** if you downloaded the archive directly from the official [GitHub Releases](https://github.com/Yanmouren-27/aperdex/releases) page, or inspect the entire launcher and Python source code right in this repository.
</details>

<details>
<summary><b>Is Aperdex genuinely 100% offline? Does it upload photos or telemetry?</b></summary>

Yes. With `win64-full.zip`, every vision model (`Chinese-CLIP` ONNX), face model (`YuNet` + `ArcFace`), and OCR model (`PP-OCRv4` ONNX) runs locally inside `127.0.0.1:8765`. There is no account system, no analytics, and no outbound request during indexing or search — you can disconnect Wi-Fi completely and verify in Windows Resource Monitor.
</details>

<details>
<summary><b>Can Aperdex modify, rename, or delete my original photos?</b></summary>

Never. Aperdex treats source folders as strictly read-only. Thumbnails, cropped face avatars, and the SQLite index are stored inside `data/`. Even dismissing an image in the Flaw Screening tab only hides it from the screening list in `photos.db`.
</details>

<details>
<summary><b>What about macOS (Apple Silicon) and Linux?</b></summary>

**macOS (Apple Silicon & Intel)** is supported directly! Apple Silicon Macs (M1–M4) use `CoreMLExecutionProvider` (Neural Engine + GPU), Intel Macs run in CPU mode, and both support Finder folder selection/reveal, `.HEIC`/`.HEIF` photos, and double-click launching via `启动照片搜索.command`. Linux works from source (Python 3.12 CPU mode) and is tested continuously in CI.
</details>

---

## Roadmap

- [x] **macOS (Apple Silicon)** CoreML acceleration, Finder integration, HEIC support & portable packaging
- [x] One-click **English / Chinese UI language toggle** in the web interface
- [x] **Background folder auto-watch**, **on-demand capability packs**, and **favorites / custom tags / batch export / OS Trash curation**
- [ ] Signed Windows installer (`.exe` / Winget manifest) to reduce SmartScreen friction
- [ ] Optional higher-accuracy retrieval model preset (`SigLIP 2`)

Have an idea or ran into a bug? Open an issue with the templates in [`.github/ISSUE_TEMPLATE`](.github/ISSUE_TEMPLATE) — feedback is always welcome.

---

## Run from Source

Requires **Python 3.12** on Windows, macOS, or Linux:

```powershell
# 1. Create and activate virtual environment (installs DirectML runtime on Windows)
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -e ".[dev]"

# 2. Export search model & download face/OCR ONNX models into ./models/
.\.venv\Scripts\python.exe scripts\export_model.py
.\.venv\Scripts\python.exe scripts\download_aux_models.py

# 3. (Optional) AMD Ryzen Phoenix 7840/8845 NPU kernel compilation
.\.venv\Scripts\python.exe scripts\setup_iron_npu.py
.\.venv\Scripts\python.exe scripts\compile_npu_kernels.py
.\.venv\Scripts\python.exe scripts\verify_npu.py

# 4. Run web server or batch-index via CLI
.\.venv\Scripts\python.exe -m uvicorn app.server:app --host 127.0.0.1 --port 8765
.\.venv\Scripts\python.exe scripts\index_folder.py "D:\Photos" "E:\Travel"

# 5. Build portable zips, Electron desktop app, & run lint + tests
.\.venv\Scripts\python.exe scripts\build_release.py --version v1.2.0
cd desktop && npm install && npm start
.\.venv\Scripts\ruff.exe check app scripts tests
.\.venv\Scripts\pytest.exe -q
```

---

## Changelog & License

- See [CHANGELOG.md](CHANGELOG.md) for release notes across every version.
- Released under the [MIT License](LICENSE). All local indexes, thumbnails, face crops, and ONNX weights are excluded by `.gitignore`.
