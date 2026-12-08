"""Multi-vendor RAW (.ARW/.CR2/.CR3/.NEF/.DNG/.RAF/.ORF/.RW2/.PEF/.SRW), HEIC & EXIF/GPS helpers."""

from __future__ import annotations

import io
import struct
from datetime import datetime
from pathlib import Path
from typing import Optional

from PIL import Image, ImageOps

from app.geo_utils import (
    parse_pil_exif_gps,
    parse_tiff_gps_ifd,
    resolve_offline_location,
    validate_gps_pair,
)

try:
    import pillow_heif

    pillow_heif.register_heif_opener()
    HEIF_AVAILABLE = True
except Exception:
    HEIF_AVAILABLE = False

HEIF_IMAGE_EXTS = frozenset({".heic", ".heif"})
_BASE_IMAGE_EXTS = frozenset({".jpg", ".jpeg", ".png", ".webp", ".bmp"})
STANDARD_IMAGE_EXTS = _BASE_IMAGE_EXTS | HEIF_IMAGE_EXTS if HEIF_AVAILABLE else _BASE_IMAGE_EXTS

RAW_IMAGE_EXTS = frozenset(
    {
        ".arw",  # Sony Alpha
        ".cr2",  # Canon EOS (TIFF-based)
        ".cr3",  # Canon EOS R / modern (ISO-BMFF / CRX)
        ".nef",  # Nikon
        ".dng",  # Adobe / Leica / Apple ProRAW / DJI / Ricoh
        ".raf",  # Fujifilm X / GFX
        ".orf",  # Olympus / OM System
        ".rw2",  # Panasonic Lumix
        ".pef",  # Pentax
        ".srw",  # Samsung
    }
)
TRANSCODE_PREVIEW_EXTS = RAW_IMAGE_EXTS | HEIF_IMAGE_EXTS
SUPPORTED_IMAGE_EXTS = STANDARD_IMAGE_EXTS | RAW_IMAGE_EXTS

_MIN_EMBEDDED_JPEG_BYTES = 16 * 1024
_PREFER_PREVIEW_BYTES = 24 * 1024
_READ_HEAD_BYTES = 24 * 1024 * 1024

_TIFF_LE_MAGICS = (b"II\x2a\x00", b"IIRO", b"IIRS", b"II\x55\x00")
_TIFF_BE_MAGICS = (b"MM\x00\x2a",)


def _find_jpeg_end(data: bytes, start: int) -> int:
    """Walk JPEG marker segments from SOI (start) to its own matching EOI (returns end index)."""
    n = len(data)
    pos = start + 2
    while pos + 1 < n:
        if data[pos] != 0xFF:
            pos += 1
            continue
        while pos < n and data[pos] == 0xFF:
            pos += 1
        if pos >= n:
            return -1
        marker = data[pos]
        pos += 1
        if marker == 0xD9:  # EOI
            return pos
        if marker == 0x00 or (0xD0 <= marker <= 0xD8) or marker == 0x01:
            continue
        if pos + 2 > n:
            return -1
        seg_len = struct.unpack_from(">H", data, pos)[0]
        if seg_len < 2 or pos + seg_len > n:
            return -1
        pos += seg_len
        if marker == 0xDA:  # SOS entropy-coded scan: advance until unescaped FF D9 (or next marker)
            while pos + 1 < n:
                ff = data.find(b"\xff", pos)
                if ff == -1 or ff + 1 >= n:
                    return -1
                nxt = data[ff + 1]
                if nxt == 0x00 or (0xD0 <= nxt <= 0xD7):
                    pos = ff + 2
                    continue
                if nxt == 0xD9:
                    return ff + 2
                pos = ff
                break
    return -1


def _is_decodable_rgb_jpeg(chunk: bytes) -> Optional[tuple[int, int]]:
    """Verify candidate JPEG is a viewable 8-bit image (rejecting SOF3 lossless RAW strips)."""
    if len(chunk) < 2048 or not chunk.startswith(b"\xff\xd8\xff"):
        return None
    try:
        with Image.open(io.BytesIO(chunk)) as im:
            w, h = im.size
            if w < 120 or h < 120:
                return None
            im.draft("RGB", (256, 256))
            im.load()
            return (w, h)
    except Exception:
        return None


def _scan_best_jpeg_in_buffer(data: bytes) -> bytes:
    """Scan binary buffer for embedded JPEGs and return the highest-resolution valid preview."""
    candidates: list[tuple[int, int, int, bytes]] = []
    pos = 0
    n = len(data)
    while pos < n - 4:
        start = data.find(b"\xff\xd8\xff", pos)
        if start == -1:
            break
        end = _find_jpeg_end(data, start)
        if end == -1:
            eoi = data.find(b"\xff\xd9", start + 4)
            end = (eoi + 2) if eoi != -1 else -1
        if end == -1:
            break
        cand = data[start:end]
        if len(cand) >= _MIN_EMBEDDED_JPEG_BYTES:
            dims = _is_decodable_rgb_jpeg(cand)
            if dims is not None:
                is_preferred = 1 if len(cand) >= _PREFER_PREVIEW_BYTES else 0
                candidates.append((is_preferred, dims[0] * dims[1], len(cand), cand))
        pos = end

    if not candidates:
        return b""
    candidates.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
    return candidates[0][3]


def _extract_raf_preview_bytes(data: bytes) -> bytes:
    """Extract embedded JPEG from Fujifilm .RAF container header (offset @ 84, length @ 88)."""
    if len(data) >= 92 and data[:15] == b"FUJIFILMCCD-RAW":
        jpg_off, jpg_len = struct.unpack_from(">II", data, 84)
        if jpg_off > 0 and jpg_len >= _MIN_EMBEDDED_JPEG_BYTES and jpg_off + jpg_len <= len(data):
            chunk = data[jpg_off : jpg_off + jpg_len]
            if _is_decodable_rgb_jpeg(chunk) is not None:
                return chunk
    return _scan_best_jpeg_in_buffer(data)


def _iter_bmff_boxes(data: bytes, start: int = 0, end: Optional[int] = None):
    """Yield (box_type, payload_start, box_end) across an ISO Base Media File Format range."""
    limit = len(data) if end is None else min(end, len(data))
    pos = start
    while pos + 8 <= limit:
        size32 = struct.unpack_from(">I", data, pos)[0]
        btype = data[pos + 4 : pos + 8]
        hdr_len = 8
        if size32 == 1:
            if pos + 16 > limit:
                break
            size = struct.unpack_from(">Q", data, pos + 8)[0]
            hdr_len = 16
        elif size32 == 0:
            size = limit - pos
        else:
            size = size32
        if size < hdr_len or pos + size > limit:
            break
        yield btype, pos + hdr_len, pos + size
        pos += size


def _extract_cr3_preview_bytes(data: bytes) -> bytes:
    """Extract full-size PRVW/THMB embedded JPEG from Canon .CR3 ISO-BMFF container."""
    best_chunk = b""
    best_area = 0
    for btype, p_start, b_end in _iter_bmff_boxes(data, 0, len(data)):
        if btype == b"uuid" and p_start + 16 < b_end:
            for sub_type, sp_start, sb_end in _iter_bmff_boxes(data, p_start + 16, b_end):
                if sub_type == b"PRVW":
                    sub_jpg = _scan_best_jpeg_in_buffer(data[sp_start:sb_end])
                    dims = _is_decodable_rgb_jpeg(sub_jpg) if sub_jpg else None
                    if dims and dims[0] * dims[1] > best_area:
                        best_area = dims[0] * dims[1]
                        best_chunk = sub_jpg
        elif btype == b"moov":
            for sub_type, sp_start, sb_end in _iter_bmff_boxes(data, p_start, b_end):
                if sub_type in (b"THMB", b"uuid"):
                    sub_jpg = _scan_best_jpeg_in_buffer(data[sp_start:sb_end])
                    dims = _is_decodable_rgb_jpeg(sub_jpg) if sub_jpg else None
                    if dims and dims[0] * dims[1] > best_area:
                        best_area = dims[0] * dims[1]
                        best_chunk = sub_jpg
    if best_chunk:
        return best_chunk
    return _scan_best_jpeg_in_buffer(data)


def extract_raw_preview_bytes(path: Path) -> bytes:
    """Extract the highest-resolution viewable embedded JPEG preview from any supported RAW."""
    ext = path.suffix.lower()
    file_size = path.stat().st_size

    if ext == ".raf":
        with path.open("rb") as fh:
            hdr = fh.read(128)
            if len(hdr) >= 92 and hdr[:15] == b"FUJIFILMCCD-RAW":
                jpg_off, jpg_len = struct.unpack_from(">II", hdr, 84)
                if 0 < jpg_off < file_size and _MIN_EMBEDDED_JPEG_BYTES <= jpg_len <= file_size:
                    fh.seek(jpg_off)
                    chunk = fh.read(jpg_len)
                    if _is_decodable_rgb_jpeg(chunk) is not None:
                        return chunk
            fh.seek(0)
            data = fh.read(min(file_size, _READ_HEAD_BYTES))
        res = _extract_raf_preview_bytes(data)
        if res:
            return res

    if ext == ".cr3":
        if file_size <= 64 * 1024 * 1024:
            data = path.read_bytes()
        else:
            with path.open("rb") as fh:
                data = fh.read(_READ_HEAD_BYTES)
        res = _extract_cr3_preview_bytes(data)
        if res:
            return res
        if len(data) < file_size:
            res = _extract_cr3_preview_bytes(path.read_bytes())
            if res:
                return res

    with path.open("rb") as fh:
        data = fh.read(_READ_HEAD_BYTES)
        best = _scan_best_jpeg_in_buffer(data)
        if not best and file_size > len(data):
            data += fh.read()
            best = _scan_best_jpeg_in_buffer(data)

    if not best:
        raise ValueError(f"No decodable embedded JPEG preview found in RAW file: {path}")
    return best


extract_arw_preview_bytes = extract_raw_preview_bytes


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


def _parse_tiff_buffer_meta(
    data: bytes, base: int = 0
) -> tuple[Optional[str], int, Optional[tuple[float, float]]]:
    """Parse (DateTimeOriginal, Orientation, (lat, lon)) from a TIFF header at data[base:]."""
    if base + 8 > len(data):
        return None, 1, None
    magic4 = data[base : base + 4]
    if any(magic4.startswith(m) for m in _TIFF_LE_MAGICS):
        endian = "<"
    elif any(magic4.startswith(m) for m in _TIFF_BE_MAGICS):
        endian = ">"
    else:
        return None, 1, None

    ifd0_rel = struct.unpack_from(endian + "I", data, base + 4)[0]
    ifd0_pos = base + ifd0_rel
    if ifd0_pos + 2 > len(data):
        return None, 1, None

    n_entries = struct.unpack_from(endian + "H", data, ifd0_pos)[0]
    orientation = 1
    exif_ifd_off = 0
    gps_ifd_off = 0
    date_fallback: Optional[str] = None

    pos = ifd0_pos + 2
    for _ in range(min(n_entries, 160)):
        if pos + 12 > len(data):
            break
        tag, typ, cnt, val_or_off = struct.unpack_from(endian + "HHII", data, pos)
        pos += 12
        if tag == 274:
            if typ == 3 and endian == ">":
                orientation = ((val_or_off >> 16) & 0xFFFF) or 1
            else:
                orientation = int(val_or_off & 0xFFFF) or 1
        elif tag == 0x8769:
            exif_ifd_off = val_or_off
        elif tag == 0x8825:
            gps_ifd_off = val_or_off
        elif tag == 306 and cnt >= 19:
            str_pos = base + val_or_off
            if 0 <= str_pos and str_pos + cnt <= len(data):
                date_fallback = _parse_exif_datetime(
                    data[str_pos : str_pos + cnt].decode("ascii", "ignore")
                )

    taken: Optional[str] = None
    if exif_ifd_off:
        sub_pos = base + exif_ifd_off
        if 0 <= sub_pos and sub_pos + 2 <= len(data):
            n_sub = struct.unpack_from(endian + "H", data, sub_pos)[0]
            sub_pos += 2
            for _ in range(min(n_sub, 160)):
                if sub_pos + 12 > len(data):
                    break
                tag, _typ, cnt, val_or_off = struct.unpack_from(endian + "HHII", data, sub_pos)
                sub_pos += 12
                if tag in (0x9003, 0x9004) and cnt >= 19:
                    str_pos = base + val_or_off
                    if 0 <= str_pos and str_pos + cnt <= len(data):
                        cand_dt = _parse_exif_datetime(
                            data[str_pos : str_pos + cnt].decode("ascii", "ignore")
                        )
                        if cand_dt:
                            taken = cand_dt
                            if tag == 0x9003:
                                break

    gps_coords: Optional[tuple[float, float]] = None
    if gps_ifd_off:
        gps_coords = parse_tiff_gps_ifd(data, endian, gps_ifd_off, base=base)

    return taken or date_fallback, orientation, gps_coords


def _read_cr3_exif_meta(
    data: bytes,
) -> tuple[Optional[str], int, Optional[tuple[float, float]]]:
    """Parse Canon .CR3 CMT1 (IFD0), CMT2 (ExifIFD), and CMT4 (GPSInfo) TIFF boxes inside moov."""
    taken: Optional[str] = None
    orientation = 1
    gps_coords: Optional[tuple[float, float]] = None

    for btype, p_start, b_end in _iter_bmff_boxes(data, 0, len(data)):
        if btype != b"moov":
            continue
        for sub_type, sp_start, sb_end in _iter_bmff_boxes(data, p_start, b_end):
            if sub_type == b"uuid" and sp_start + 16 < sb_end:
                for cmt_type, cp_start, cb_end in _iter_bmff_boxes(data, sp_start + 16, sb_end):
                    if cmt_type in (b"CMT1", b"CMT2"):
                        t_dt, t_ori, t_gps = _parse_tiff_buffer_meta(data[cp_start:cb_end], 0)
                        if t_dt and not taken:
                            taken = t_dt
                        if t_ori != 1 and orientation == 1:
                            orientation = t_ori
                        if t_gps and not gps_coords:
                            gps_coords = t_gps
                    elif cmt_type == b"CMT4" and not gps_coords:
                        sub_buf = data[cp_start:cb_end]
                        if len(sub_buf) >= 8 and sub_buf[:2] in (b"II", b"MM"):
                            end_ch = "<" if sub_buf[:2] == b"II" else ">"
                            ifd_off = struct.unpack_from(end_ch + "I", sub_buf, 4)[0]
                            gps_coords = parse_tiff_gps_ifd(sub_buf, end_ch, ifd_off, base=0)
    return taken, orientation, gps_coords


def _extract_exif_meta_and_gps(
    path: Path, preview_jpeg: Optional[bytes] = None
) -> tuple[Optional[str], int, Optional[tuple[float, float]]]:
    """Extract (taken_at, orientation, (lat, lon)) across standard images and all 10 RAW formats."""
    ext = path.suffix.lower()
    if ext in RAW_IMAGE_EXTS:
        try:
            with path.open("rb") as fh:
                head = fh.read(2 * 1024 * 1024)
            if ext == ".cr3" and len(head) >= 12 and head[4:8] == b"ftyp":
                taken, ori, gps = _read_cr3_exif_meta(head)
                if taken or gps or ori != 1:
                    return taken, ori, gps
            elif ext != ".raf":
                taken, ori, gps = _parse_tiff_buffer_meta(head, 0)
                if taken or gps or ori != 1:
                    return taken, ori, gps
        except Exception:
            pass

        if preview_jpeg:
            try:
                with Image.open(io.BytesIO(preview_jpeg)) as pim:
                    exif = pim.getexif()
                    ori = int(exif.get(274, 1) or 1)
                    taken = None
                    if hasattr(exif, "get_ifd"):
                        sub = exif.get_ifd(0x8769)
                        if sub:
                            taken = _parse_exif_datetime(sub.get(36867) or sub.get(36868))
                    if not taken:
                        taken = _parse_exif_datetime(exif.get(36867) or exif.get(306))
                    gps = parse_pil_exif_gps(exif)
                    return taken, ori, gps
            except Exception:
                pass
        return None, 1, None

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
            gps = parse_pil_exif_gps(exif)
            return taken, orientation, gps
    except Exception:
        return None, 1, None


def load_photo_and_meta(
    path: Path, max_decode_edge: Optional[int] = None, *, preserve_alpha: bool = False
) -> tuple[Image.Image, dict]:
    """Open any supported raster/HEIC or RAW image alongside EXIF & offline GPS metadata."""
    stat = path.stat()
    ext = path.suffix.lower()

    if ext in RAW_IMAGE_EXTS:
        preview_bytes = extract_raw_preview_bytes(path)
        exif_taken, orientation, gps_coords = _extract_exif_meta_and_gps(
            path, preview_jpeg=preview_bytes
        )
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
        exif_taken, orientation, gps_coords = _extract_exif_meta_and_gps(path)
        with Image.open(path) as src:
            orig_w, orig_h = src.size
            if orientation in (5, 6, 7, 8):
                orig_w, orig_h = orig_h, orig_w
            if max_decode_edge and ext in {".jpg", ".jpeg"} and max(src.size) > max_decode_edge:
                src.draft("RGB", (max_decode_edge, max_decode_edge))
            im = ImageOps.exif_transpose(src)

    if preserve_alpha and ("A" in im.getbands() or "transparency" in im.info):
        im = im.convert("RGBA")
    elif im.mode != "RGB":
        im = im.convert("RGB")

    taken_at = exif_taken or datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S")
    valid_gps = validate_gps_pair(*(gps_coords or (None, None)))
    lat = valid_gps[0] if valid_gps else None
    lon = valid_gps[1] if valid_gps else None
    loc_zh, loc_en, loc_tokens = resolve_offline_location(lat, lon) if valid_gps else ("", "", "")

    cam_exif = extract_camera_exif(path)
    meta = {
        "width": orig_w,
        "height": orig_h,
        "size_bytes": stat.st_size,
        "mtime_ns": stat.st_mtime_ns,
        "taken_at": taken_at,
        "lat": lat,
        "lon": lon,
        "location_zh": loc_zh,
        "location_en": loc_en,
        "location_tokens": loc_tokens,
        "camera": cam_exif["camera"],
        "lens": cam_exif["lens"],
        "exposure": cam_exif["exposure"],
    }
    return im, meta


def _clean_exif_str(val: object) -> str:
    if val is None:
        return ""
    if isinstance(val, bytes):
        text = val.decode("utf-8", errors="ignore")
    else:
        text = str(val)
    return " ".join(text.replace("\x00", " ").split()).strip()


def _exif_float(val: object) -> Optional[float]:
    if val is None:
        return None
    try:
        if isinstance(val, tuple) and len(val) == 2:
            num, den = float(val[0]), float(val[1])
            return num / den if den != 0 else None
        return float(val)
    except Exception:
        return None


def _format_camera_name(make: str, model: str) -> str:
    mk = _clean_exif_str(make)
    md = _clean_exif_str(model)
    if not mk and not md:
        return ""
    if not mk:
        return md
    if not md:
        return mk
    mk_low = mk.lower()
    md_low = md.lower()
    if md_low.startswith(mk_low) or mk_low.split()[0] in md_low:
        return md
    if mk_low == "apple" and md_low.startswith(("iphone", "ipad")):
        return md
    short_make = mk.split()[0] if mk_low.endswith("corporation") else mk
    return f"{short_make} {md}".strip()


def _format_exposure(
    focal_val: object,
    focal35_val: object,
    fnum_val: object,
    exp_val: object,
    iso_val: object,
) -> str:
    parts: list[str] = []
    focal = _exif_float(focal_val)
    focal35 = _exif_float(focal35_val)
    if focal and focal > 0:
        f_str = f"{int(round(focal))}mm" if abs(focal - round(focal)) < 0.1 else f"{focal:.1f}mm"
        if focal35 and focal35 > 0 and abs(focal35 - focal) >= 2.5:
            f_str = f"{f_str} ({int(round(focal35))}mm)"
        parts.append(f_str)
    elif focal35 and focal35 > 0:
        parts.append(f"{int(round(focal35))}mm")

    fnum = _exif_float(fnum_val)
    if fnum and 0.5 <= fnum <= 64.0:
        ap = f"{int(round(fnum))}" if abs(fnum - round(fnum)) < 0.05 else f"{fnum:.1f}"
        parts.append(f"f/{ap}")

    exp = _exif_float(exp_val)
    if exp and exp > 0:
        if exp >= 0.5:
            sh = f"{int(round(exp))}s" if abs(exp - round(exp)) < 0.05 else f"{exp:.1f}s"
        else:
            denom = max(1, int(round(1.0 / exp)))
            sh = f"1/{denom}s"
        parts.append(sh)

    if isinstance(iso_val, (list, tuple)) and iso_val:
        iso_val = iso_val[0]
    iso_f = _exif_float(iso_val)
    if iso_f and iso_f >= 10:
        parts.append(f"ISO {int(round(iso_f))}")

    return " · ".join(parts)


def _extract_camera_exif_from_pil(exif: object) -> dict[str, str]:
    if not exif:
        return {"camera": "", "lens": "", "exposure": ""}
    make = exif.get(271)
    model = exif.get(272)
    sub = {}
    if hasattr(exif, "get_ifd"):
        try:
            sub = exif.get_ifd(0x8769) or {}
        except Exception:
            sub = {}
    lens = _clean_exif_str(sub.get(42036) or exif.get(42036) or "")
    lens_make = _clean_exif_str(sub.get(42035) or exif.get(42035) or "")
    if lens and lens_make and not lens.lower().startswith(lens_make.lower()):
        if lens_make.lower() not in ("apple", "sony", "canon", "nikon", "fujifilm"):
            lens = f"{lens_make} {lens}"
    camera = _format_camera_name(make, model)
    exposure = _format_exposure(
        sub.get(37386) or exif.get(37386),
        sub.get(41989) or exif.get(41989),
        sub.get(33437) or exif.get(33437),
        sub.get(33434) or exif.get(33434),
        sub.get(34855) or exif.get(34855),
    )
    return {"camera": camera, "lens": lens, "exposure": exposure}


def _read_tiff_camera_exif(data: bytes, tiff_start: int = 0) -> dict[str, str]:
    """Parse Make, Model, LensModel, and exposure tags from TIFF-based RAW headers."""
    empty = {"camera": "", "lens": "", "exposure": ""}
    if tiff_start + 8 > len(data):
        return empty
    endian_mark = data[tiff_start : tiff_start + 2]
    if endian_mark == b"II":
        bo = "<"
    elif endian_mark == b"MM":
        bo = ">"
    else:
        return empty
    if struct.unpack_from(f"{bo}H", data, tiff_start + 2)[0] != 42:
        return empty
    ifd0_off = struct.unpack_from(f"{bo}I", data, tiff_start + 4)[0]

    def _read_ifd_values(off: int, wanted: set[int]) -> dict[int, object]:
        out: dict[int, object] = {}
        pos = tiff_start + off
        if pos + 2 > len(data):
            return out
        count = struct.unpack_from(f"{bo}H", data, pos)[0]
        pos += 2
        type_sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8}
        for _ in range(min(count, 256)):
            if pos + 12 > len(data):
                break
            tag, ftype, fcount = struct.unpack_from(f"{bo}HHI", data, pos)
            val_field = data[pos + 8 : pos + 12]
            pos += 12
            if tag not in wanted:
                continue
            esz = type_sizes.get(ftype, 0)
            if esz == 0 or fcount == 0:
                continue
            total_b = esz * fcount
            if total_b <= 4:
                raw_b = val_field[:total_b]
            else:
                voff = struct.unpack_from(f"{bo}I", val_field, 0)[0]
                vpos = tiff_start + voff
                if vpos + total_b > len(data):
                    continue
                raw_b = data[vpos : vpos + total_b]
            if ftype == 2:
                out[tag] = raw_b.decode("utf-8", errors="ignore").split("\x00", 1)[0].strip()
            elif ftype == 3 and total_b >= 2:
                out[tag] = struct.unpack_from(f"{bo}H", raw_b, 0)[0]
            elif ftype == 4 and total_b >= 4:
                out[tag] = struct.unpack_from(f"{bo}I", raw_b, 0)[0]
            elif ftype == 5 and total_b >= 8:
                out[tag] = struct.unpack_from(f"{bo}II", raw_b, 0)
            elif ftype == 10 and total_b >= 8:
                out[tag] = struct.unpack_from(f"{bo}ii", raw_b, 0)
        return out

    ifd0 = _read_ifd_values(ifd0_off, {271, 272, 34665})
    sub_off = ifd0.get(34665)
    sub = (
        _read_ifd_values(int(sub_off), {33434, 33437, 34855, 37386, 41989, 42035, 42036})
        if isinstance(sub_off, int)
        else {}
    )
    camera = _format_camera_name(str(ifd0.get(271) or ""), str(ifd0.get(272) or ""))
    lens = _clean_exif_str(sub.get(42036) or "")
    exposure = _format_exposure(
        sub.get(37386),
        sub.get(41989),
        sub.get(33437),
        sub.get(33434),
        sub.get(34855),
    )
    return {"camera": camera, "lens": lens, "exposure": exposure}


def extract_camera_exif(path: Path) -> dict[str, str]:
    """Read camera body, lens model, and exposure settings from JPG/HEIC/PNG/RAW files."""
    empty = {"camera": "", "lens": "", "exposure": ""}
    if not path.is_file():
        return empty
    ext = path.suffix.lower()
    if ext in RAW_IMAGE_EXTS:
        try:
            with path.open("rb") as fh:
                head = fh.read(512 * 1024)
            res = _read_tiff_camera_exif(head, 0)
            if res["camera"] or res["lens"] or res["exposure"]:
                return res
        except Exception:
            pass
        try:
            preview = extract_raw_preview_bytes(path)
            if preview:
                with Image.open(io.BytesIO(preview)) as pim:
                    return _extract_camera_exif_from_pil(pim.getexif())
        except Exception:
            pass
        return empty
    try:
        with Image.open(path) as im:
            return _extract_camera_exif_from_pil(im.getexif())
    except Exception:
        return empty


def load_preview_jpeg_bytes(path: Path) -> bytes:
    """Return JPEG bytes for serving a browser-viewable preview (10 RAW formats & HEIC/HEIF)."""
    ext = path.suffix.lower()
    if ext in RAW_IMAGE_EXTS:
        raw_bytes = extract_raw_preview_bytes(path)
        _taken, orientation, _gps = _extract_exif_meta_and_gps(path, preview_jpeg=raw_bytes)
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
