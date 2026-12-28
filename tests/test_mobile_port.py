"""Regression and architecture guards for the Aperdex Route-2 Rust mobile port."""

from __future__ import annotations

import json
import re
import tomllib
from pathlib import Path

from scripts.export_mobile_models import (
    EMBED_DIM,
    TEXT_SHAPE,
    VISION_SHAPE,
    cosine_similarity,
    export_mobile_models,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
MOBILE_DIR = REPO_ROOT / "mobile"
MOBILE_UI_DIR = MOBILE_DIR / "ui"
CORE_DIR = MOBILE_DIR / "aperdex-core"

BANNED_UI_JARGON = (
    "VitisAI",
    "VAIML",
    "ONNX",
    "Cosine",
    "Embedding",
    "QDQ",
    "BF16",
    "FP32",
    "XRT",
    "Laplacian",
    "ArcFace",
    "YuNet",
    "SCRFD",
    "HNSW",
    "Keyframe",
    "Logos",
)


def test_mobile_model_export_generates_verified_manifest(tmp_path: Path) -> None:
    src_models = tmp_path / "src_models"
    src_models.mkdir()
    (src_models / "vision.onnx").write_bytes(b"fake-vision-onnx-weights")
    (src_models / "text.onnx").write_bytes(b"fake-text-onnx-weights")
    (src_models / "tokenizer.json").write_text(
        json.dumps({"model": {"vocab": {"[PAD]": 0, "[CLS]": 101, "[SEP]": 102}}}),
        encoding="utf-8",
    )

    out_dir = tmp_path / "mobile_out"
    manifest = export_mobile_models(
        models_dir=src_models,
        out_dir=out_dir,
        target="all",
        quantize="int8",
        verify_cosine=False,
    )

    manifest_path = out_dir / "mobile-model-manifest.json"
    assert manifest_path.is_file()
    loaded = json.loads(manifest_path.read_text(encoding="utf-8"))
    assert loaded["contracts"]["vision_input_shape"] == VISION_SHAPE
    assert loaded["contracts"]["text_input_shape"] == TEXT_SHAPE
    assert loaded["contracts"]["embedding_dim"] == EMBED_DIM

    roles = {a["role"] for a in loaded["artifacts"]}
    assert {"vision", "text", "tokenizer"}.issubset(roles)
    for art in loaded["artifacts"]:
        assert len(art["sha256"]) == 64
        assert (out_dir / art["filename"]).is_file()
        assert art["size_bytes"] == (out_dir / art["filename"]).stat().st_size

    assert len(manifest["packs"]) == 3
    assert cosine_similarity([1.0, 0.0], [1.0, 0.0]) == 1.0
    assert abs(cosine_similarity([1.0, 0.0], [0.0, 1.0])) < 1e-6


def test_mobile_ffi_header_matches_rust_exports() -> None:
    header = (CORE_DIR / "include" / "aperdex_core.h").read_text(encoding="utf-8")
    ffi_rs = (CORE_DIR / "src" / "ffi.rs").read_text(encoding="utf-8")

    header_fns = set(re.findall(r"\b(aperdex_[a-z0-9_]+)\s*\(", header))
    rust_pat = r'pub\s+unsafe\s+extern\s+"C"\s+fn\s+(aperdex_[a-z0-9_]+)\s*\('
    rust_fns = set(re.findall(rust_pat, ffi_rs))

    assert header_fns, "expected C-ABI declarations in aperdex_core.h"
    assert header_fns == rust_fns, f"C header mismatch: header={header_fns} vs rust={rust_fns}"


def test_mobile_ui_has_zero_banned_jargon_and_required_tabs() -> None:
    html = (MOBILE_UI_DIR / "index.html").read_text(encoding="utf-8")
    js = (MOBILE_UI_DIR / "mobile.js").read_text(encoding="utf-8")
    css = (MOBILE_UI_DIR / "mobile.css").read_text(encoding="utf-8")

    combined = f"{html}\n{js}\n{css}"
    for term in BANNED_UI_JARGON:
        assert term.lower() not in combined.lower(), f"Banned jargon in mobile UI: {term}"

    for tab_id in ("tabPhotos", "tabPeople", "tabCleanup", "tabSettings"):
        assert f'id="{tab_id}"' in html
    for ctrl_id in (
        "accelEngineName",
        "accelBackendSeg",
        "checkUpdateBtn",
        "packsList",
        "scanBanner",
        "settingsScanStats",
    ):
        assert f'id="{ctrl_id}"' in html
    assert "pack-dl-btn" in js and "start_pack_download" in js
    assert "check_app_update" in js and "set_accel_preference" in js
    assert "aperdex://scan-progress" in js and "aperdex://scan-complete" in js


def test_mobile_release_versions_match() -> None:
    tauri = MOBILE_DIR / "src-tauri"
    conf = json.loads((tauri / "tauri.conf.json").read_text(encoding="utf-8"))
    version = conf["version"]
    assert version == "1.6.0-beta.11"
    workspace = tomllib.loads((MOBILE_DIR / "Cargo.toml").read_text(encoding="utf-8"))
    shell = tomllib.loads((tauri / "Cargo.toml").read_text(encoding="utf-8"))
    assert workspace["workspace"]["package"]["version"] == version
    assert shell["package"]["version"] == version
    for filename in ("package.json", "package-lock.json"):
        pkg = json.loads((MOBILE_DIR / filename).read_text(encoding="utf-8"))
        assert pkg["version"] == version
        if filename == "package-lock.json":
            assert pkg["packages"][""]["version"] == version
    assert conf["bundle"]["android"]["versionCode"] >= 1_006_011  # beta.11
    workflow = (REPO_ROOT / ".github/workflows/build-mobile.yml").read_text(encoding="utf-8")
    assert f'default: "mobile-v{version}"' in workflow


def test_tauri_mobile_shell_config_and_permissions_exist() -> None:
    tauri_dir = MOBILE_DIR / "src-tauri"
    conf = json.loads((tauri_dir / "tauri.conf.json").read_text(encoding="utf-8"))
    assert conf["build"]["frontendDist"] == "../ui"
    assert conf["bundle"]["android"]["minSdkVersion"] >= 29
    assert (tauri_dir / "capabilities" / "mobile.json").is_file()
    assert (tauri_dir / "permissions" / "AndroidManifest.permissions.xml").is_file()
    assert (tauri_dir / "permissions" / "Info.plist.permissions.xml").is_file()

    android_xml = (
        tauri_dir / "permissions" / "AndroidManifest.permissions.xml"
    ).read_text(encoding="utf-8")
    ios_plist = (
        tauri_dir / "permissions" / "Info.plist.permissions.xml"
    ).read_text(encoding="utf-8")
    assert "READ_MEDIA_IMAGES" in android_xml
    assert "NSPhotoLibraryUsageDescription" in ios_plist
    assert (tauri_dir / "icons" / "icon.png").is_file()


def test_patch_android_project_installs_media_store_without_auto_prompt(tmp_path: Path) -> None:
    from scripts.patch_android_project import patch_android_project

    manifest_dir = tmp_path / "app" / "src" / "main"
    kt_dir = manifest_dir / "java" / "cc" / "yanmouren" / "aperdex" / "mobile"
    kt_dir.mkdir(parents=True)

    manifest = manifest_dir / "AndroidManifest.xml"
    manifest.write_text(
        '<manifest xmlns:android="http://schemas.android.com/apk/res/android">\n'
        '  <application android:label="Aperdex"></application>\n'
        "</manifest>\n",
        encoding="utf-8",
    )
    kt = kt_dir / "MainActivity.kt"
    kt.write_text(
        "package cc.yanmouren.aperdex.mobile\n\nclass MainActivity : TauriActivity()\n",
        encoding="utf-8",
    )
    gradle = tmp_path / "app" / "build.gradle.kts"
    gradle.write_text(
        "android {\n    buildFeatures {\n        buildConfig = true\n    }\n}\n"
        'dependencies {\n    implementation("androidx.webkit:webkit:1.14.0")\n}\n',
        encoding="utf-8",
    )

    res = patch_android_project(tmp_path)
    assert res["manifest_patched"] is True
    assert res["gradle_patched"] is True
    assert res["proguard_patched"] is True
    assert res["gallery_installed"] is True

    updated_gradle = gradle.read_text(encoding="utf-8")
    assert "com.microsoft.onnxruntime:onnxruntime-android:1.31.1" in updated_gradle
    assert "com.qualcomm.qti:onnxruntime-android-qnn:2.9.0" in updated_gradle
    assert "com.qualcomm.qti:qnn-runtime:2.53.0" in updated_gradle
    assert "useLegacyPackaging = true" in updated_gradle
    assert "**/armeabi-v7a/**" in updated_gradle
    assert "**/x86/**" in updated_gradle
    assert "**/libQnnDsp*.so" in updated_gradle
    assert "**/libQnnGpu.so" in updated_gradle

    proguard = (tmp_path / "app" / "proguard-rules.pro").read_text(encoding="utf-8")
    assert "cc.yanmouren.aperdex.mobile.GalleryPlugin" in proguard
    assert "cc.yanmouren.aperdex.mobile.MainActivity" in proguard
    assert "@app.tauri.annotation.TauriPlugin" in proguard
    assert "@app.tauri.annotation.Command" in proguard
    assert "ai.onnxruntime.**" in proguard
    assert "com.qualcomm.qti.**" in proguard

    updated_xml = manifest.read_text(encoding="utf-8")
    assert "android.permission.READ_MEDIA_IMAGES" in updated_xml
    assert "READ_MEDIA_VISUAL_USER_SELECTED" in updated_xml
    assert "android:requestLegacyExternalStorage" not in updated_xml
    assert 'android:maxSdkVersion="32"' in updated_xml
    assert "ACCESS_MEDIA_LOCATION" not in updated_xml
    assert 'android:allowBackup="false"' in updated_xml
    assert "ai.onnxruntime.TelemetryInitializer" in updated_xml
    assert 'tools:node="remove"' in updated_xml
    assert 'android:name="libcdsprpc.so"' in updated_xml
    assert 'android:name="libadsprpc.so"' in updated_xml
    assert 'android:required="false"' in updated_xml
    assert (manifest_dir / "res" / "drawable-nodpi" / "aperdex_launcher.png").is_file()

    updated_kt = kt.read_text(encoding="utf-8")
    assert "requestGalleryPermissionIfNeeded()" not in updated_kt
    plugin = (kt_dir / "GalleryPlugin.kt").read_text(encoding="utf-8")
    assert "requestGalleryPermissionIfNeeded" in plugin
    assert "Manifest.permission.READ_MEDIA_IMAGES" in plugin
    assert "Media.EXTERNAL_CONTENT_URI" in plugin
    assert "resolver.openFileDescriptor" in plugin
    assert "ADSP_LIBRARY_PATH" in plugin
    assert "ORT_QNN_EP_PATH" in plugin
    assert "ORT_QNN_BACKEND_PATH" in plugin
    assert "APERDEX_QNN_AVAILABLE" in plugin
    assert "Bitmap.Config.HARDWARE" in plugin
    hw_pos = plugin.index("Bitmap.Config.HARDWARE")
    copy_pos = plugin.index("Bitmap.Config.ARGB_8888", hw_pos)
    compress_pos = plugin.index("bitmap.compress(", copy_pos)
    assert hw_pos < copy_pos < compress_pos
    assert not any(patch_android_project(tmp_path).values())
    assert manifest.read_text(encoding="utf-8") == updated_xml


def test_patch_android_gradle_migrates_legacy_jni_block(tmp_path: Path) -> None:
    from scripts.patch_android_project import patch_android_gradle

    gradle = tmp_path / "build.gradle.kts"
    gradle.write_text(
        "android {\n"
        "    buildFeatures {\n"
        "        buildConfig = true\n"
        "    }\n"
        "    // aperdex: exclude unused 32-bit jniLibs\n"
        "    packaging {\n"
        "        jniLibs {\n"
        '            excludes += setOf("**/armeabi-v7a/**", "**/x86/**")\n'
        "        }\n"
        "    }\n"
        "}\n"
        "dependencies {\n"
        '    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.31.1")\n'
        "}\n",
        encoding="utf-8",
    )

    assert patch_android_gradle(gradle) is True
    migrated = gradle.read_text(encoding="utf-8")
    assert "// aperdex: exclude unused 32-bit jniLibs" not in migrated
    assert "useLegacyPackaging = true" in migrated
    assert "**/libQnnDsp*.so" in migrated
    assert "**/libQnnGpu.so" in migrated
    assert "com.qualcomm.qti:onnxruntime-android-qnn:2.9.0" in migrated
    assert "com.qualcomm.qti:qnn-runtime:2.53.0" in migrated
    assert patch_android_gradle(gradle) is False


def test_android_gallery_commands_reach_the_provider() -> None:
    shell = (MOBILE_DIR / "src-tauri" / "src" / "lib.rs").read_text(encoding="utf-8")
    js = (MOBILE_UI_DIR / "mobile.js").read_text(encoding="utf-8")
    html = (MOBILE_UI_DIR / "index.html").read_text(encoding="utf-8")
    assert "/storage/emulated/" not in shell
    assert "lib.index_source(&gallery" in shell
    for command in (
        "gallery_access",
        "open_gallery_settings",
        "scan_device_gallery",
        "clear_face_data",
        "cancel_pack_download",
    ):
        assert f'"{command}"' in js and f"fn {command}(" in shell
    assert "/api/people/clear-faces" in js
    assert "/cancel" in js
    assert 'id="clearFaceDataBtn"' in html
    assert 'id="activeFilterChip"' in html
    assert "res.has_more" in js


def test_mobile_ui_matches_figma_interaction_contracts() -> None:
    html = (MOBILE_UI_DIR / "index.html").read_text(encoding="utf-8")
    js = (MOBILE_UI_DIR / "mobile.js").read_text(encoding="utf-8")
    css = (MOBILE_UI_DIR / "mobile.css").read_text(encoding="utf-8")

    # Never leave expiring Figma MCP asset URLs in committed UI files
    for content in (html, js, css):
        assert "figma.com/api/mcp/asset" not in content

    # Verify all local Figma SVG assets referenced in HTML/JS exist and are non-empty
    assets_dir = MOBILE_UI_DIR / "assets"
    expected_assets = (
        "nav-archive.svg",
        "nav-archive-active.svg",
        "nav-photos.svg",
        "nav-photos-active.svg",
        "nav-people.svg",
        "nav-people-active.svg",
        "ico-search.svg",
        "ico-back.svg",
        "ico-arrow-up-right.svg",
        "ico-info.svg",
        "ico-archive.svg",
        "btn-settings.svg",
        "btn-check.svg",
        "btn-delete.svg",
    )
    for name in expected_assets:
        p = assets_dir / name
        assert p.is_file() and p.stat().st_size > 100, f"Missing/empty SVG asset: {name}"

    # 3+1 floating bottom nav (Organize / Recent / People + detached Search)
    nav_section = html.split('<nav id="bottomNav"', 1)[1].split("</nav>", 1)[0]
    assert nav_section.count('role="tab"') == 3
    assert 'data-tab="tabSettings"' not in nav_section
    assert 'id="openSearchBtn"' in nav_section

    # All 6 Figma screens & interaction anchors
    for anchor_id in (
        "timelineRail",
        "searchOverlay",
        "searchRecommendRow",
        "searchPeopleRow",
        "morphPill",
        "triageOverlay",
        "triageCardFront",
        "triageSearchPill",
        "viewerModal",
        "viewerFilmstrip",
        "viewerArchiveBtn",
        "viewerLocTimePill",
        "viewerInfoSheet",
        "peopleOrbitCanvas",
        "archiveGrid",
        "openSettingsBtn",
        "settingsBackdrop",
    ):
        assert f'id="{anchor_id}"' in html, f"Missing Figma UI anchor: {anchor_id}"

    assert "Swipe left to delete" not in html
    assert 'id="triageUndoBtn"' in html
    assert 'id="triageIndexingNotice"' in html
    assert 'id="peopleAllGrid"' in html
    assert 'class="overlay-screen cleanup-overlay hidden"' in html
    assert "ZOOM_LEVELS = [2, 3, 5, 20]" in js
    assert "extractQueryPill" in js
    assert "submitSearchWithMorph" in js
    assert "archiveCurrentPhotoSet" not in js
    assert "openCollectionPicker" in js
    assert "syncLayerAccessibility" in js
    assert "undoLastTriageAction" in js
    assert "THEME_STORAGE_KEY" in js and "LANG_STORAGE_KEY" in js
    assert "openCleanupOverlay" in js and "closeCleanupOverlay" in js

    # Android WebView guards: prevent vertical chip wrap and dark-sheet nested blur contrast bugs
    assert "white-space: nowrap;" in css
    assert ".frosted-sheet .glass-chip" in css
    assert "backdrop-filter: none;" in css

    # On-device semantic & face pack integration guards
    assert 'pk.id === "mobile_face"' in js
    assert "reload_models" in js
    assert "faceAvatarUrl" in js
    assert "aperdex://models-ready" in js
    shell = (MOBILE_DIR / "src-tauri" / "src" / "lib.rs").read_text(encoding="utf-8")
    assert "open_deferred(" in shell
    assert "aperdex://models-ready" in shell


def test_android_gallery_exif_svg_filter_and_ci_gradle_cache() -> None:
    plugin = (
        MOBILE_DIR / "src-tauri" / "android" / "GalleryPlugin.kt"
    ).read_text(encoding="utf-8")
    assert "android.media.ExifInterface" in plugin
    assert "fun readExif(" in plugin
    assert "image/svg+xml" in plugin
    assert "total_count" in plugin

    android_bridge = (
        MOBILE_DIR / "src-tauri" / "src" / "android_gallery.rs"
    ).read_text(encoding="utf-8")
    assert "fn read_asset_metadata(" in android_bridge
    assert '"readExif"' in android_bridge

    workflow = (
        REPO_ROOT / ".github" / "workflows" / "build-mobile.yml"
    ).read_text(encoding="utf-8")
    assert "gradle/actions/setup-gradle@v4" in workflow


def test_mobile_ui_beta9_data_safety_contracts() -> None:
    """Phase 1/2 redesign guards: safe removal, honest data, no blank resume."""
    html = (MOBILE_UI_DIR / "index.html").read_text(encoding="utf-8")
    js = (MOBILE_UI_DIR / "mobile.js").read_text(encoding="utf-8")
    css = (MOBILE_UI_DIR / "mobile.css").read_text(encoding="utf-8")

    for ctrl_id in (
        "confirmModal",
        "collectionModal",
        "searchResultsGrid",
        "triageUndoBtn",
        "faceRecognitionToggle",
        "restoreRemovedBtn",
        "removePreviewGrid",
        "newPhotosPill",
    ):
        assert f'id="{ctrl_id}"' in html, f"Missing beta.9 control: {ctrl_id}"

    # No fake recommendation placeholders / random fallback photo sets
    assert "slice(-24)" not in js
    # Resume must never blank the whole page
    assert "access-checking" not in css and "access-checking" not in js
    # Similar groups: per-photo selection, not a blind "keep best only"
    assert "sim-check" in js and "keep-best-btn" not in js
    # Removal is remembered across rescans and can be undone in settings
    assert "restore_deleted_photos" in js and "set_face_recognition" in js
    assert "get_photos_by_ids" in js
    # Pre-download NPU preference message (AGENTS TODO #1)
    assert "下载语义或人物模型包后生效" in js

    shell = (MOBILE_DIR / "src-tauri" / "src" / "lib.rs").read_text(encoding="utf-8")
    for cmd in ("set_face_recognition", "restore_deleted_photos", "get_photos_by_ids"):
        assert f"async fn {cmd}" in shell
        assert f"{cmd}," in shell or f"{cmd}\n" in shell


def test_mobile_phase3_and_phase4_contracts() -> None:
    """Phase 3/4 redesign guards: IA, SQLite collections, people home, native share/trash."""
    html = (MOBILE_UI_DIR / "index.html").read_text(encoding="utf-8")
    shell = (MOBILE_DIR / "src-tauri" / "src" / "lib.rs").read_text(encoding="utf-8")
    plugin = (
        MOBILE_DIR / "src-tauri" / "android" / "GalleryPlugin.kt"
    ).read_text(encoding="utf-8")
    android_bridge = (
        MOBILE_DIR / "src-tauri" / "src" / "android_gallery.rs"
    ).read_text(encoding="utf-8")
    patch_script = (REPO_ROOT / "scripts" / "patch_android_project.py").read_text(
        encoding="utf-8"
    )

    for ctrl_id in (
        "collectionGridOverlay",
        "personHomeHero",
        "multiSelectBar",
        "viewerBottomFavBtn",
        "viewerDeleteBtn",
        "actionSheetModal",
        "personMergeModal",
        "settingsAdvancedDetails",
        "photoFilterBar",
    ):
        assert f'id="{ctrl_id}"' in html, f"Missing Phase 3/4 UI control: {ctrl_id}"

    # All 4 primary screens expose a settings trigger reusing btn-settings.svg
    assert html.count("settings-trigger-btn") >= 4
    assert html.count("./assets/btn-settings.svg") >= 4

    for cmd in (
        "list_collections",
        "create_collection",
        "rename_collection",
        "set_collection_cover",
        "delete_collection",
        "update_collection_photos",
        "collection_photos",
        "merge_people",
        "remove_photos_from_person",
        "set_person_hidden",
        "list_hidden_people",
        "share_photos",
    ):
        assert f"async fn {cmd}" in shell, f"Missing async Tauri command: {cmd}"
        assert f"{cmd}," in shell or f"{cmd}\n" in shell, f"Unregistered command: {cmd}"

    # Phase 4 Android native Share, Trash (API 30+), EXIF GPS, lifecycle cleanup
    for needle in (
        "fun shareAssets(",
        "fun trashAssets(",
        "@ActivityCallback",
        "fun onTrashAssetsResult(",
        "createTrashRequest",
        "FLAG_GRANT_READ_URI_PERMISSION",
        "getLatLong",
        "override fun onDestroy(",
    ):
        assert needle in plugin, f"Missing GalleryPlugin hook: {needle}"

    assert "share_assets" in android_bridge and "trash_assets" in android_bridge
    assert "@app.tauri.annotation.ActivityCallback" in patch_script


def test_mobile_prototype_v2_integration_contracts() -> None:
    """Prototype/Fhtml v2 alignment guards + explicit safety reservations."""
    html = (MOBILE_UI_DIR / "index.html").read_text(encoding="utf-8")
    css = (MOBILE_UI_DIR / "mobile.css").read_text(encoding="utf-8")
    js = (MOBILE_UI_DIR / "mobile.js").read_text(encoding="utf-8")
    types_rs = (CORE_DIR / "src" / "types.rs").read_text(encoding="utf-8")
    shell = (MOBILE_DIR / "src-tauri" / "src" / "lib.rs").read_text(encoding="utf-8")

    # Draggable pixel-inversion bottom nav ordered 整理 / 最近 / 人物 + 搜索
    nav_section = html.split('<nav id="bottomNav"', 1)[1].split("</nav>", 1)[0]
    assert "--pill-x" in nav_section and "nav-pill-white-icons" in nav_section
    assert (
        nav_section.index("tabCleanup")
        < nav_section.index("tabPhotos")
        < nav_section.index("tabPeople")
    )
    assert "--pill-x" in css

    # Hand-drawn Keplerian orbital galaxy + self person backend binding
    assert "createHandDrawnOrbitSvg" in js
    assert 'id="personSetSelfBtn"' in html
    assert "async fn set_self_person(" in shell
    assert "set_self_person," in shell
    assert "pub person_ids: Vec<i64>" in types_rs
    assert "pub lat: Option<f64>" in types_rs and "pub lon: Option<f64>" in types_rs
    assert "pub is_self: bool" in types_rs and "pub co_occurring_ids: Vec<i64>" in types_rs

    # Android-IME-safe inline keyword pill mirror (never contentEditable)
    assert 'id="searchInputMirror"' in html
    assert "tokenizeSearchQuery" in js and "search-token-pill" in js
    assert "contenteditable" not in html.lower() and "contenteditable" not in js.lower()

    # Safety reservations enforced (no hidden debug trigger, no fake 16 MB size, optional guide)
    assert "welcome-debug-toggle" not in html and "welcome-debug-toggle" not in js
    assert "16 MB" not in html and "16 MB" not in js
    assert 'id="onboardingModal"' in html
    assert 'id="triageBatchDeleteBtn"' in html
    assert 'id="viewerQuickTriageBtn"' in html


