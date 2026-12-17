"""Install the MediaStore plugin and its read-only permissions in a Tauri Android project."""

from __future__ import annotations

import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

TAURI_DIR = Path(__file__).resolve().parents[1] / "mobile" / "src-tauri"
ANDROID_NS = "http://schemas.android.com/apk/res/android"
TOOLS_NS = "http://schemas.android.com/tools"
ANDROID = "{" + ANDROID_NS + "}"
TOOLS = "{" + TOOLS_NS + "}"
ET.register_namespace("android", ANDROID_NS)
ET.register_namespace("tools", TOOLS_NS)


def write_if_changed(path: Path, content: str) -> bool:
    if path.exists() and path.read_text(encoding="utf-8") == content:
        return False
    path.write_text(content, encoding="utf-8")
    return True


def patch_android_manifest(manifest_path: Path) -> bool:
    parser = ET.XMLParser(target=ET.TreeBuilder(insert_comments=True))
    manifest = ET.parse(manifest_path, parser=parser).getroot()
    app = manifest.find("application")
    if app is None:
        raise RuntimeError(f"Missing application in {manifest_path}")
    # Never include the local index and thumbnails in Android cloud backup.
    app.set(ANDROID + "allowBackup", "false")
    app.set(ANDROID + "icon", "@drawable/aperdex_launcher")
    app.attrib.pop(ANDROID + "requestLegacyExternalStorage", None)
    # Strip ONNX Runtime's optional telemetry ContentProvider; Aperdex is strictly offline.
    ort_telemetry = "ai.onnxruntime.TelemetryInitializer"
    if not any(
        p.get(ANDROID + "name") == ort_telemetry for p in app.findall("provider")
    ):
        provider = ET.SubElement(app, "provider")
        provider.set(ANDROID + "name", ort_telemetry)
        provider.set(ANDROID + "authorities", "${applicationId}.ort-telemetry-init")
        provider.set(TOOLS + "node", "remove")
    permissions = ET.parse(TAURI_DIR / "permissions" / "AndroidManifest.permissions.xml")
    entries = permissions.findall("uses-permission")
    replace = {p.get(ANDROID + "name") for p in entries}
    replace.add("android.permission.ACCESS_MEDIA_LOCATION")  # legacy patch
    for node in manifest.findall("uses-permission"):
        if node.get(ANDROID + "name") in replace:
            manifest.remove(node)
    for i, node in enumerate(entries):
        manifest.insert(i, node)
    ET.indent(manifest, space="    ")
    xml = (
        '<?xml version="1.0" encoding="utf-8"?>\n'
        + ET.tostring(manifest, encoding="unicode")
        + "\n"
    )
    return write_if_changed(manifest_path, xml)


ORT_ANDROID_DEP = 'implementation("com.microsoft.onnxruntime:onnxruntime-android:1.31.1")'
JNI_EXCLUDES_MARKER = "// aperdex: exclude unused 32-bit jniLibs"


def patch_android_gradle(gradle_path: Path) -> bool:
    if not gradle_path.is_file():
        return False
    text = gradle_path.read_text(encoding="utf-8")
    updated = text
    if ORT_ANDROID_DEP not in updated:
        updated = re.sub(
            r"(dependencies\s*\{\r?\n)",
            rf"\1    {ORT_ANDROID_DEP}\n",
            updated,
            count=1,
        )
    if JNI_EXCLUDES_MARKER not in updated:
        snippet = (
            f"    {JNI_EXCLUDES_MARKER}\n"
            '    packaging {\n'
            '        jniLibs {\n'
            '            excludes += setOf("**/armeabi-v7a/**", "**/x86/**")\n'
            '        }\n'
            '    }\n'
        )
        updated = re.sub(
            r"(buildFeatures\s*\{\r?\n[^\}]*\}\r?\n)",
            rf"\1{snippet}",
            updated,
            count=1,
        )
    return write_if_changed(gradle_path, updated)


def patch_android_project(android_root: Path) -> dict[str, bool]:
    main = android_root / "app" / "src" / "main"
    manifest = main / "AndroidManifest.xml"
    gradle = android_root / "app" / "build.gradle.kts"
    activity = next((main / "java").rglob("MainActivity.kt"), None)
    if activity is None:
        raise FileNotFoundError(f"Missing MainActivity.kt under {main}")
    content = activity.read_text(encoding="utf-8")
    package = re.search(r"^package ([\w.]+)", content, re.MULTILINE)
    if not package or package[1] != "cc.yanmouren.aperdex.mobile":
        raise ValueError("Unexpected app package. Check the Rust gallery plugin registration.")
    # Remove the old automatic permission request only from projects patched by this script.
    updated = content.replace("    requestGalleryPermissionIfNeeded()\n", "")
    plugin = (TAURI_DIR / "android" / "GalleryPlugin.kt").read_text(encoding="utf-8")
    icon = main / "res" / "drawable-nodpi" / "aperdex_launcher.png"
    icon.parent.mkdir(parents=True, exist_ok=True)
    png = (TAURI_DIR / "icons" / "128x128@2x.png").read_bytes()
    if not icon.exists() or icon.read_bytes() != png:
        icon.write_bytes(png)
    return {
        "manifest_patched": patch_android_manifest(manifest),
        "gradle_patched": patch_android_gradle(gradle),
        "activity_patched": write_if_changed(activity, updated),
        "gallery_installed": write_if_changed(activity.with_name("GalleryPlugin.kt"), plugin),
    }


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    root = Path(args[0]) if args else TAURI_DIR / "gen" / "android"
    print(f"Patched Android project at {root}: {patch_android_project(root)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
