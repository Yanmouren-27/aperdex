# Changelog

All notable changes to **Aperdex** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- **macOS support (Apple Silicon & Intel)**:
  - Apple Silicon `CoreMLExecutionProvider` hardware acceleration (`Apple M*` chip detection, `MLProgram` + Neural Engine/GPU routing, and CoreML face inference fallback) alongside Intel Mac CPU support.
  - Native macOS **Finder** integration: reliable `osascript` folder picker (`System Events`) and `"Reveal in Finder"` (`open -R`) for photos and videos.
  - Native **HEIC / HEIF** decoding and browser JPEG preview transcoding via `pillow-heif`, plus `__MACOSX` folder skip filtering.
  - Double-click macOS launcher `启动照片搜索.command`, portable macOS bundler `scripts/build_macos_release.py`, `macos-latest` CI matrix, and `.github/workflows/release-macos.yml`.
- Bilingual documentation: English-primary [README.md](README.md) paired with [README.zh-CN.md](README.zh-CN.md), including comparison table, upgrade guide, FAQ, and roadmap.
- Demo showcase visuals in `docs/assets/` (animated demo GIF + Light, Dark, Semantic Search, and Local OCR screenshots rendered from public sample images).
- GitHub issue templates for bug reports and feature requests, plus this `CHANGELOG.md`.

## [1.1.3] - 2026-11-30

### Fixed
- Replaced the legacy folder dialog with a native modern Windows 11 File Explorer folder picker (`IFileOpenDialog` via `ctypes` COM with Per-Monitor V2 DPI scaling and topmost focus).
- Removed the temporary in-page manual path input modal.

## [1.1.2] - 2026-11-30

### Fixed
- Raised folder picker focus above browser windows and added a temporary fallback path dialog (superseded by the native File Explorer picker in `v1.1.3`).

## [1.1.1] - 2026-11-30

### Fixed
- Fixed a Windows PowerShell 5.1 property crash and GBK `stderr` decoding issue in the folder picker, plus cross-platform CI test mocking.

## [1.1.0] - 2026-11-30

### Added
- **Hybrid semantic search**: natural-language query parsing for time/season ranges, named people, and camera codes/filenames, paired with prompt ensembling and adaptive low-relevance noise cutoff.
- **Local offline OCR (`PP-OCRv4` ONNX)**: automatic Chinese/English text indexing for screenshots, receipts, slides, and tickets (~15 MB model, incremental indexing, exact text boost).

## [1.0.1] - 2026-11-29

### Fixed
- Enforced native CRLF line endings for Windows `.bat` launchers in Git blobs and raw GitHub downloads via `.gitattributes` and added regression checks.

## [1.0.0] - 2026-11-29

### Added
- Initial open-source release as **Aperdex**.
- Completely offline local photo, face, and video search with Web UI (`127.0.0.1:8765`).
- Automatic hardware acceleration priority: **AMD Ryzen AI NPU → Windows DirectML GPU → CPU fallback**, with one-click live device switching.
- Face detection and clustering (`YuNet` + `ArcFace`), video frame keyframe search with timestamp jump, blur/exposure/blink flaw screening, and RAW+JPEG / duplicate folding.
- Self-contained portable Windows x64 Release packages (`win64-full` and `win64-lite`).
