# Changelog

All notable milestone releases of **Aperdex** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.0] - 2026-12-01

### Added
- **macOS support (Apple Silicon & Intel)**:
  - Apple Silicon `CoreMLExecutionProvider` hardware acceleration (`Apple M*` chip detection, `MLProgram` + Neural Engine/GPU routing, and CoreML face inference fallback) alongside Intel Mac CPU support.
  - Native macOS **Finder** integration: reliable `osascript` folder picker (`System Events`) and `"Reveal in Finder"` (`open -R`) for photos and videos.
  - Native **HEIC / HEIF** decoding and browser JPEG preview transcoding via `pillow-heif` (supported on both Windows and macOS), plus `__MACOSX` folder skip filtering.
  - Double-click macOS launcher `启动照片搜索.command`, portable macOS bundler `scripts/build_macos_release.py`, `macos-latest` CI matrix, and automated macOS Release workflow.
- Bilingual open-source storefront: English-primary [README.md](README.md) paired with [README.zh-CN.md](README.zh-CN.md), public demo GIF & Light/Dark/Search/OCR screenshots in `docs/assets/`, comparison table, upgrade guide, FAQ, and GitHub issue templates.

### Fixed
- Replaced the legacy Windows folder dialog with a native modern Windows 11 File Explorer folder picker (`IFileOpenDialog` via `ctypes` COM with Per-Monitor V2 DPI scaling and topmost focus) and removed the temporary manual path modal.

## [1.1.0] - 2026-11-30

### Added
- **Hybrid semantic search**: natural-language query parsing for time/season ranges, named people, and camera codes/filenames, paired with prompt ensembling and adaptive low-relevance noise cutoff.
- **Local offline OCR (`PP-OCRv4` ONNX)**: automatic Chinese/English text indexing for screenshots, receipts, slides, and tickets (~15 MB model, incremental indexing, exact text boost).

## [1.0.0] - 2026-11-29

### Added
- Initial open-source milestone release as **Aperdex**.
- Completely offline local photo, face, and video search with Web UI (`127.0.0.1:8765`).
- Automatic hardware acceleration priority: **AMD Ryzen AI NPU → Windows DirectML GPU → CPU fallback**, with one-click live device switching.
- Face detection and clustering (`YuNet` + `ArcFace`), video frame keyframe search with timestamp jump, blur/exposure/blink flaw screening, and RAW+JPEG / duplicate folding.
- Self-contained portable Windows x64 Release packages (`win64-full` and `win64-lite`), with native CRLF batch launcher encoding preserved via `.gitattributes`.
