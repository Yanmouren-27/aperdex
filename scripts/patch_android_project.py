"""Patch generated Tauri 2 Android project with photo permissions and runtime prompt."""

from __future__ import annotations

import sys
from pathlib import Path

PERMISSIONS_BLOCK = """    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />
    <uses-permission
        android:name="android.permission.READ_EXTERNAL_STORAGE"
        android:maxSdkVersion="32" />
    <uses-permission android:name="android.permission.ACCESS_MEDIA_LOCATION" />
"""

MAIN_ACTIVITY_KT = """package {package_name}

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

class MainActivity : TauriActivity() {{
  override fun onCreate(savedInstanceState: Bundle?) {{
    super.onCreate(savedInstanceState)
    requestGalleryPermissionIfNeeded()
  }}

  private fun requestGalleryPermissionIfNeeded() {{
    val perm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {{
      Manifest.permission.READ_MEDIA_IMAGES
    }} else {{
      Manifest.permission.READ_EXTERNAL_STORAGE
    }}
    if (ContextCompat.checkSelfPermission(this, perm) != PackageManager.PERMISSION_GRANTED) {{
      ActivityCompat.requestPermissions(this, arrayOf(perm), 1001)
    }}
  }}
}}
"""


def patch_android_manifest(manifest_path: Path) -> bool:
    text = manifest_path.read_text(encoding="utf-8")
    changed = False

    if "android.permission.READ_MEDIA_IMAGES" not in text:
        anchor = "<application"
        if anchor not in text:
            raise RuntimeError(f"Could not locate {anchor} in {manifest_path}")
        text = text.replace(anchor, f"{PERMISSIONS_BLOCK}\n    {anchor}", 1)
        changed = True

    if 'android:requestLegacyExternalStorage="true"' not in text:
        text = text.replace(
            "<application",
            '<application android:requestLegacyExternalStorage="true"',
            1,
        )
        changed = True

    if changed:
        manifest_path.write_text(text, encoding="utf-8")
    return changed


def patch_main_activity(android_root: Path) -> bool:
    candidates = list(android_root.rglob("MainActivity.kt"))
    if not candidates:
        return False
    kt_path = candidates[0]
    original = kt_path.read_text(encoding="utf-8")
    if "requestGalleryPermissionIfNeeded" in original:
        return False

    pkg_line = next(
        (line.strip() for line in original.splitlines() if line.strip().startswith("package ")),
        "package cc.yanmouren.aperdex.mobile",
    )
    package_name = pkg_line.removeprefix("package ").strip()
    kt_path.write_text(MAIN_ACTIVITY_KT.format(package_name=package_name), encoding="utf-8")
    return True


def patch_android_project(android_root: Path) -> dict[str, bool]:
    manifest = android_root / "app" / "src" / "main" / "AndroidManifest.xml"
    if not manifest.is_file():
        raise FileNotFoundError(f"AndroidManifest.xml not found at {manifest}")
    return {
        "manifest_patched": patch_android_manifest(manifest),
        "activity_patched": patch_main_activity(android_root),
    }


def main(argv: list[str] | None = None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    root = Path(args[0]) if args else Path("mobile/src-tauri/gen/android")
    res = patch_android_project(root)
    print(f"Patched Android project at {root}: {res}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
