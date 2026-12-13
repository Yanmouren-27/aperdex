# Changelog

All notable milestone releases of **Aperdex** are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.6.1] - 2026-12-14

### Fixed
- Restored people suggestions in the search box and added paginated loading for confidence-tiered search results, including low-confidence matches through **Show More**.

## [1.6.0] - 2026-12-09

### Added
- **Darkroom Editorial UI & customizable topbar**: Reorganized navigation around user intent (`Library`, `People`, `Screenshots & Text`, `Collections`, `Cleanup`) with a `+` topbar menu to pin or hide standalone tabs (`Videos`, `Similar Groups`, `Quality Check`), collapsible filter bar, right-gutter timeline rail, two-column Studio Settings modal, and topbar `Offline` local data panel with one-click face-data clearing.
- **Dedicated Screenshots & Text view + Lightbox OCR copy**: Automatically separates screenshots, receipts, and text-heavy captures from life photos, highlights matched text snippets on search cards, and adds selectable full extracted text with one-click copy in the Lightbox.
- **Cross-folder Collections**: Virtual moodboards/collections with 2×2 mosaic cover cards, one-click `Save as Collection` on search/filter results, batch add/remove, and Lightbox collection toggling without copying files.
- **Color-swatch search & offline subject cutout**: Perceptual CIE Lab color palette extraction with silent filter swatches and Lightbox color strips, plus an optional offline subject cutout capability pack (`BiRefNet_lite`) to preview and save transparent PNGs locally.
- **Unified search with person avatar chips & video hit hints**: Pick a person directly inside the search popover to combine with text or color queries, and surface matched video counts inline during photo search.
- **Side-by-side compare, culling, camera EXIF & folder recommendations**: 100% synced 2–4 photo comparison modal, keyboard star/reject culling (`1–5`, `X`) with one-click rejected trash cleanup, camera/lens/exposure EXIF extraction, automatic top photo folder discovery recommendations, and upgraded anime search scoring.

### Fixed
- Guarded `NpuClipEngine` against non-finite hardware outputs with automatic CPU fallback, added automatic startup & sync repair for corrupted embeddings, collapsed `Similar Faces` by default, scaled relationship-graph avatars by photo count, and removed the redundant manual person merge bar.

## [1.5.0] - 2026-12-04

### Added
- **Optional Anime & Illustration Search pack** (~379 MB; WD ViT Tagger v3): downloads on demand and tags new and existing images locally.
- **In-app updates & mirror (`dl.yanmouren.cc`)**: Background update check, SHA-256 verified incremental code packages (`aperdex-app-<version>.zip`), and Cloudflare Worker mirror with automatic GitHub fallback.
- **10 major camera RAW formats** (ARW, CR2/CR3, NEF, RAF, DNG, ORF, RW2, PEF, SRW) with JPEG pairing, **native drag-out** to external apps, **offline EXIF GPS city search**, large-library float16 scaling, RFC 9110 `206` video streaming, optional LAN access, and Winget / Homebrew manifests.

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
