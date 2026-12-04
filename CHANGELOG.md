# Changelog

All notable milestone releases of **Aperdex** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.5.0] - 2026-12-04

### Added
- **Optional Anime & Illustration Search pack** (~379 MB; WD ViT Tagger v3): downloads on demand and tags new and existing images locally. Illustration details and some character names improve search ranking without replacing the core model. Windows and macOS use the CPU for this pack.
- **In-app updates**: the app checks for new releases in the background (toggle in Packs) and shows release notes with an "Update now" button. Everyday updates are a small code-only package (`aperdex-app-<version>.zip`, a few MB) verified by SHA-256, staged outside the install folder and applied on restart with automatic fallback to the bundled code if it fails to start; Windows installed builds can also update the whole installer in place, and other installs get a one-click link to the download page.
- **Update mirror (`dl.yanmouren.cc`)**: a Cloudflare Worker that forwards GitHub release files and update feeds, tried first with GitHub as automatic fallback.
- **10 major camera RAW formats** (ARW, CR2/CR3, NEF, RAF, DNG, ORF, RW2, PEF, SRW) with JPEG pairing and paired trashing.
- **Native drag-out** of photos/videos into other apps from the desktop shell.
- **Offline EXIF GPS city search** with a built-in 110+ city/sight gazetteer and place filter chips.
- **Large-library memory reduction** (float16 index above 50,000 photos), RFC 9110 `206 Partial Content` video streaming, optional LAN / NAS access (`APERDEX_ALLOW_LAN=1`), manual folder path input (Shift + Add Folder), Winget / Homebrew manifests.

## [1.4.0] - 2026-12-02

### Added
- **Native Electron desktop installers (Windows `.exe` + macOS `.dmg`)**: double-click installation with Aperture icons, splash bootstrap, native OS folder/file dialogs, and zero `.bat`/terminal friction.
- **On-demand capability packs & slim desktop readiness (`能力包`)**: `ModelManager` separates core search (`~719 MB`), faces/graph (`~171 MB`), and OCR (`~16 MB`) packs with live streaming progress, mirror fallback, post-install automatic backfill for existing photos, and safe slim startup when optional/core weights aren't bundled yet.
- **Background folder auto-watch**: pure-Python stdlib `FolderWatcher` silently detects newly added, renamed, or modified photos/videos with two-tick debounce and runs incremental indexing automatically (toggleable in settings).
- **One-click English / Chinese UI (`EN / 中文`)**: full localized interface across navigation, quick search chips, Lightbox metadata, People/Graph, Similar Groups, Quality Check, curation bar, and pack manager in `app/static/i18n.js`.
- **Curation & library workflow**: photo favorites (`★ 收藏`), custom tags (`#标签`) with Lightbox editing and filter pills, multi-select batch actions across Photos, Quality Check, and Similar Groups (favorite/unfavorite, tag, collision-safe original export), and safe cross-platform OS Recycle Bin / Trash removal (`移入回收站`, including paired RAW siblings, never permanent unlink).
- **Multi-person batch merge & photo preview modal**: similar-people suggestions now group multiple related clusters together (up to 10 per group) for one-click batch merging or group dismissal, and clicking any person avatar opens a floating photo preview modal (up to 9 representative photos with zoom-in Lightbox verification).
- **Large-library scaling**: SQLite memory-mapped read pragmas, `photo_favorites` / `photo_tags` composite indexes, streamed pre-allocated NumPy matrix loading inside `reload_memory_index()`, and windowed similar-group clustering for 50k–100k+ photo libraries.
- **Folder removal & index lifecycle maintenance**: remove indexed folders cleanly (`×` on folder pills with non-destructive confirmation) and prune orphaned photos, videos, face crops, empty people clusters, similar groups, favorites, tags, and thumbnails automatically.
- **Infinite scroll pagination**: incremental `IntersectionObserver` loading across Photos, People, Co-occurrence photos, Videos, Flaws, and Similar Groups.
- **Near-duplicate photo grouping (`相似分组`) & search folding (`折叠相似`)**: surface ultra-similar / burst shots grouped together with automatic sharpest-frame recommendation and one-click `"忽略此提醒"`, plus a `"折叠相似"` toggle that collapses redundant similar hits during browse and search with an in-lightbox sibling filmstrip.
- **People co-occurrence graph & merge workflows**: spacious multi-component interactive relationship graph (`关系图谱`) built from group photos with pan/zoom (`适应画布`), smooth avatar node dragging, hover focus isolation, minimum shared-photo threshold filtering, and click-edge shared photo drilldown (`共同合照`), plus `"疑似同一人"` suggestions and manual batch person merging persisted across re-clustering.
- **Electron desktop packaging (`desktop/`)**: native desktop wrapper with Aperture app icons, splash bootstrap, native folder/file dialogs, and automated Windows `.exe` / macOS `.dmg` workflow (`.github/workflows/release-desktop.yml`).

### Fixed & Improved
- Fixed Windows Explorer `"打开所在文件夹"` targeting Desktop / flashing in taskbar via native `SHOpenFolderAndSelectItems` + foreground window focus.
- Click-again toggle to deselect active Quick Search chips, folder pills, and flaw filter pills.
- Eliminated white-background false-positive overexposure warnings on receipts/documents/screenshots (with automatic rule-v2 recheck migration on upgrade) and updated flaw dismiss wording to `"忽略"`.
- Updated top-left brand logo and favicon to a minimalist aperture icon.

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
