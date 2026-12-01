"""Image, HEIC/HEIF, and Sony ARW RAW photo loading, metadata extraction & preview helpers."""

from __future__ import annotations

import io
import struct
from datetime import datetime
from pathlib import Path
from typing import Optional

from PIL import Image, ImageOps

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
    HEIF_AVAILABLE = True
except Exception:
    HEIF_AVAILABLE = False

HEIF_IMAGE_EXTS = frozenset({".heic", ".heif"})
_BASE_IMAGE_EXTS = frozenset({".jpg", ".jpeg", ".png", ".webp", ".bmp"})
STANDARD_IMAGE_EXTS = _BASE_IMAGE_EXTS | HEIF_IMAGE_EXTS if HEIF_AVAILABLE else _BASE_IMAGE_EXTS
RAW_IMAGE_EXTS = frozenset({".arw"})
TRANSCODE_PREVIEW_EXTS = RAW_IMAGE_EXTS | HEIF_IMAGE_EXTS
SUPPORTED_IMAGE_EXTS = STANDARD_IMAGE_EXTS | RAW_IMAGE_EXTS

_MIN_EMBEDDED_JPEG_BYTES = 24 * 1024
_READ_HEAD_BYTES = 12 * 1024 * 1024


def extract_arw_preview_bytes(path: Path) -> bytes:
    """Extract the largest embedded JPEG preview from a Sony ARW file."""
    with path.open("rb") as fh:
        # Sony places the full-HD (1920x1080) JPEG preview within the first few MB.
        data = fh.read(_READ_HEAD_BYTES)
        if b"\xff\xd8\xff" not in data:
            data += fh.read()

    best_chunk = b""
    pos = 0
    while True:
        start = data.find(b"\xff\xd8\xff", pos)
        if start == -1:
            break
        end = data.find(b"\xff\xd9", start + 4)
        if end == -1:
            # If the JPEG spanned past _READ_HEAD_BYTES, fall back to full file read.
            if pos == 0 and path.stat().st_size > len(data):
                data = path.read_bytes()
                end = data.find(b"\xff\xd9", start + 4)
            if end == -1:
                break
        chunk = data[start : end + 2]
        if len(chunk) > len(best_chunk) and len(chunk) >= _MIN_EMBEDDED_JPEG_BYTES:
            best_chunk = chunk
        pos = end + 2

    if not best_chunk:
        raise ValueError(f"No embedded JPEG preview found in ARW file: {path}")
    return best_chunk


def _parse_exif_datetime(raw_value: object) -> Optional[str]:
    if not raw_value:
        return None
    text = str(raw_value).strip().rstrip("\x00")
    for fmt in ("%Y:%m:%d %H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S"):
        try:
            return datetime.strptime(text, fmt).strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
    return None


def _read_tiff_exif_meta(path: Path) -> tuple[Optional[str], int]:
    """Read EXIF DateTimeOriginal and IFD0 Orientation directly from TIFF/ARW headers."""
    try:
        with path.open("rb") as fh:
            hdr = fh.read(8)
            if len(hdr) < 8 or hdr[:2] not in (b"II", b"MM"):
                return None, 1
            endian = "<" if hdr[:2] == b"II" else ">"
            ifd0_off = struct.unpack(endian + "I", hdr[4:8])[0]
            fh.seek(ifd0_off)
            cnt_bytes = fh.read(2)
            if len(cnt_bytes) < 2:
                return None, 1
            n_entries = struct.unpack(endian + "H", cnt_bytes)[0]

            orientation = 1
            exif_ifd_off = 0
            date_fallback: Optional[str] = None
            for _ in range(min(n_entries, 128)):
                entry = fh.read(12)
                if len(entry) < 12:
                    break
                tag, typ, cnt, val_or_off = struct.unpack(endian + "HHII", entry)
                if tag == 274:
                    if typ == 3 and endian == ">":
                        orientation = (val_or_off >> 16) & 0xFFFF
                    else:
                        orientation = int(val_or_off & 0xFFFF) or 1
                elif tag == 0x8769:
                    exif_ifd_off = val_or_off
                elif tag == 306 and cnt >= 19:
                    pos = fh.tell()
                    fh.seek(val_or_off)
                    date_fallback = _parse_exif_datetime(fh.read(cnt).decode("ascii", "ignore"))
                    fh.seek(pos)

            taken: Optional[str] = None
            if exif_ifd_off:
                fh.seek(exif_ifd_off)
                sub_cnt_bytes = fh.read(2)
                if len(sub_cnt_bytes) == 2:
                    n_sub = struct.unpack(endian + "H", sub_cnt_bytes)[0]
                    for _ in range(min(n_sub, 128)):
                        entry = fh.read(12)
                        if len(entry) < 12:
                            break
                        tag, _typ, cnt, val_or_off = struct.unpack(endian + "HHII", entry)
                        if tag in (0x9003, 0x9004) and cnt >= 19:
                            pos = fh.tell()
                            fh.seek(val_or_off)
                            taken = _parse_exif_datetime(fh.read(cnt).decode("ascii", "ignore"))
                            fh.seek(pos)
                            if tag == 0x9003 and taken:
                                break
            return taken or date_fallback, orientation
    except Exception:
        return None, 1


def _extract_exif_taken_at_and_orientation(path: Path) -> tuple[Optional[str], int]:
    """Read EXIF DateTimeOriginal / DateTime and TIFF orientation when available."""
    if path.suffix.lower() in RAW_IMAGE_EXTS:
        return _read_tiff_exif_meta(path)
    try:
        with Image.open(path) as im:
            exif = im.getexif()
            orientation = int(exif.get(274, 1) or 1)
            taken = None
            if hasattr(exif, "get_ifd"):
                sub = exif.get_ifd(0x8769)
                if sub:
                    taken = _parse_exif_datetime(sub.get(36867) or sub.get(36868))
            if not taken:
                taken = _parse_exif_datetime(exif.get(36867) or exif.get(306))
            return taken, orientation
    except Exception:
        return None, 1


def load_photo_and_meta(
    path: Path, max_decode_edge: Optional[int] = None
) -> tuple[Image.Image, dict]:
    """Open a JPG/PNG/WebP/BMP or Sony ARW image as RGB PIL Image alongside metadata."""
    stat = path.stat()
    ext = path.suffix.lower()
    exif_taken, orientation = _extract_exif_taken_at_and_orientation(path)

    if ext in RAW_IMAGE_EXTS:
        preview_bytes = extract_arw_preview_bytes(path)
        with Image.open(io.BytesIO(preview_bytes)) as raw_im:
            orig_w, orig_h = raw_im.size
            im = raw_im.copy()
        im_exif = im.getexif()
        if int(im_exif.get(274, 1) or 1) != 1:
            im = ImageOps.exif_transpose(im)
            orig_w, orig_h = im.size
        elif orientation == 6:
            im = im.rotate(270, expand=True)
            orig_w, orig_h = im.size
        elif orientation == 8:
            im = im.rotate(90, expand=True)
            orig_w, orig_h = im.size
        elif orientation == 3:
            im = im.rotate(180, expand=True)
            orig_w, orig_h = im.size
    else:
        with Image.open(path) as src:
            orig_w, orig_h = src.size
            if orientation in (5, 6, 7, 8):
                orig_w, orig_h = orig_h, orig_w
            # Use libjpeg DCT downscaling when decoding huge camera photos for indexing/thumbs
            if max_decode_edge and ext in {".jpg", ".jpeg"} and max(src.size) > max_decode_edge:
                src.draft("RGB", (max_decode_edge, max_decode_edge))
            im = ImageOps.exif_transpose(src)

    if im.mode != "RGB":
        im = im.convert("RGB")

    taken_at = exif_taken or datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S")
    meta = {
        "width": orig_w,
        "height": orig_h,
        "size_bytes": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "taken_at": taken_at,
    }
    return im, meta


def load_preview_jpeg_bytes(path: Path) -> bytes:
    """Return JPEG bytes for serving a browser-viewable full preview (.ARW / .HEIC / .HEIF)."""
    ext = path.suffix.lower()
    if ext in RAW_IMAGE_EXTS:
        exif_taken, orientation = _extract_exif_taken_at_and_orientation(path)
        _ = exif_taken
        raw_bytes = extract_arw_preview_bytes(path)
        if orientation in (3, 6, 8):
            with Image.open(io.BytesIO(raw_bytes)) as im:
                if int(im.getexif().get(274, 1) or 1) == 1:
                    angle = {3: 180, 6: 270, 8: 90}[orientation]
                    rotated = im.rotate(angle, expand=True).convert("RGB")
                    buf = io.BytesIO()
                    rotated.save(buf, format="JPEG", quality=92)
                    return buf.getvalue()
        return raw_bytes
    if ext in HEIF_IMAGE_EXTS:
        with Image.open(path) as im:
            rgb = ImageOps.exif_transpose(im).convert("RGB")
            buf = io.BytesIO()
            rgb.save(buf, format="JPEG", quality=92)
            return buf.getvalue()
    return path.read_bytes()
