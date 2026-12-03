"""Comprehensive unit & integration tests for Aperdex v1.5 upgrades."""

from __future__ import annotations

import io
import os
import struct
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from app.geo_utils import (
    dms_to_decimal,
    resolve_offline_location,
    validate_gps_pair,
)
from app.indexer import (
    PhotoIndexer,
    _matmul_embeddings_chunked,
    _resolve_index_dtype,
    scan_folder_images,
)
from app.raw_utils import RAW_IMAGE_EXTS, extract_raw_preview_bytes, load_photo_and_meta
from app.server import app


class _DummyEngine:
    def encode_tensor(self, tensor: np.ndarray) -> tuple[np.ndarray, float]:
        vec = np.zeros(16, dtype=np.float32)
        vec[0] = float(np.mean(tensor[0, 0]))
        vec[1] = float(np.mean(tensor[0, 1]))
        vec[2] = float(np.mean(tensor[0, 2]))
        vec[3] = 1.0
        norm = float(np.linalg.norm(vec))
        return (vec / norm if norm > 0 else vec), 1.0

    def encode_query(self, text: str) -> np.ndarray:
        vec = np.zeros(16, dtype=np.float32)
        vec[0] = 0.5
        vec[3] = 1.0
        return vec / float(np.linalg.norm(vec))


def _make_jpeg_bytes(width: int = 360, height: int = 240, color=(40, 120, 220)) -> bytes:
    rng = np.random.default_rng(42)
    arr = np.clip(
        np.array(color, dtype=np.int16) + rng.integers(-35, 36, size=(height, width, 3)),
        0,
        255,
    ).astype(np.uint8)
    im = Image.fromarray(arr, mode="RGB")
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=95)
    return buf.getvalue()


def _build_tiff_gps_bytes(lat_deg: int, lat_min: int, lon_deg: int, lon_min: int) -> bytes:
    """Construct a valid little-endian TIFF header with DateTimeOriginal + GPSInfo IFD."""
    buf = bytearray(256)
    struct.pack_into("<4sI", buf, 0, b"II\x2a\x00", 8)
    struct.pack_into("<H", buf, 8, 3)
    struct.pack_into("<HHII", buf, 10, 274, 3, 1, 6)  # Orientation = 6
    struct.pack_into("<HHII", buf, 22, 0x8769, 4, 1, 50)
    struct.pack_into("<HHII", buf, 34, 0x8825, 4, 1, 80)

    dt_bytes = b"2025:07:18 17:30:00\x00"
    buf[160 : 160 + len(dt_bytes)] = dt_bytes
    struct.pack_into("<H", buf, 50, 1)
    struct.pack_into("<HHII", buf, 52, 0x9003, 2, len(dt_bytes), 160)

    struct.pack_into("<H", buf, 80, 4)
    struct.pack_into("<HHI4s", buf, 82, 1, 2, 2, b"N\x00\x00\x00")
    struct.pack_into("<HHII", buf, 94, 2, 5, 3, 184)
    struct.pack_into("<HHI4s", buf, 106, 3, 2, 2, b"E\x00\x00\x00")
    struct.pack_into("<HHII", buf, 118, 4, 5, 3, 208)

    struct.pack_into("<IIIIII", buf, 184, lat_deg, 1, lat_min, 1, 0, 1)
    struct.pack_into("<IIIIII", buf, 208, lon_deg, 1, lon_min, 1, 0, 1)
    return bytes(buf)


def test_ten_vendor_raw_formats_and_sof3_rejection(tmp_path: Path) -> None:
    expected = {".arw", ".cr2", ".cr3", ".nef", ".dng", ".raf", ".orf", ".rw2", ".pef", ".srw"}
    assert expected.issubset(RAW_IMAGE_EXTS)

    rgb_jpg = _make_jpeg_bytes(480, 360, (30, 140, 210))

    # 1. Canon .CR2: contains BOTH a larger fake SOF3 lossless RAW stream AND the RGB preview JPEG.
    tiff_hdr = _build_tiff_gps_bytes(25, 36, 100, 16)  # Dali (25.60N, 100.27E)
    fake_sof3_lossless = (
        b"\xff\xd8\xff\xc3\x00\x0b\x0e\x10\x00\x18\x00\x01\x01\x11\x00"
        + b"\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00"
        + (b"\x55\xaa" * 90_000)
        + b"\xff\xd9"
    )
    assert len(fake_sof3_lossless) > len(rgb_jpg)
    cr2_path = tmp_path / "IMG_8801.CR2"
    cr2_path.write_bytes(tiff_hdr + b"\x00" * 64 + rgb_jpg + b"\x00" * 64 + fake_sof3_lossless)

    im_cr2, meta_cr2 = load_photo_and_meta(cr2_path)
    assert im_cr2.size == (360, 480)
    assert meta_cr2["taken_at"] == "2025-07-18 17:30:00"
    assert meta_cr2["location_zh"] == "大理"
    assert meta_cr2["location_en"] == "Dali"

    # 2. Fujifilm .RAF container (offset @ 84, length @ 88)
    raf_hdr = bytearray(128)
    raf_hdr[:16] = b"FUJIFILMCCD-RAW "
    struct.pack_into(">II", raf_hdr, 84, 128, len(rgb_jpg))
    raf_path = tmp_path / "DSCF1024.RAF"
    raf_path.write_bytes(bytes(raf_hdr) + rgb_jpg + b"\x00" * 4096)
    assert len(extract_raw_preview_bytes(raf_path)) == len(rgb_jpg)

    # 3. Canon .CR3 ISO-BMFF container (ftypcrx + moov/uuid/CMT1 + uuid/PRVW)
    def box(btype: bytes, payload: bytes) -> bytes:
        return struct.pack(">I4s", 8 + len(payload), btype) + payload

    cmt1_tiff = _build_tiff_gps_bytes(34, 41, 135, 30)  # Osaka
    moov_uuid = b"\x85\xc0\xb6\x87\x82\x0f\x11\xe0\x81\x11\xf4\xce\x46\x2b\x6a\x48"
    prvw_uuid = b"\xea\xf4\x2b\x5e\x1c\x98\x4b\x88\xb9\xfb\xb7\xdc\x40\x6e\x4d\x16"
    cr3_bytes = (
        box(b"ftyp", b"crx \x00\x00\x00\x01crx isom")
        + box(b"moov", box(b"uuid", moov_uuid + box(b"CMT1", cmt1_tiff)))
        + box(b"uuid", prvw_uuid + box(b"PRVW", b"\x00" * 8 + rgb_jpg))
    )
    cr3_path = tmp_path / "EOSR5_0099.CR3"
    cr3_path.write_bytes(cr3_bytes)
    im_cr3, meta_cr3 = load_photo_and_meta(cr3_path)
    assert im_cr3.size == (360, 480)
    assert meta_cr3["location_zh"] == "大阪"
    assert meta_cr3["location_en"] == "Osaka"

    # 4. Panasonic .RW2 (II\x55\x00 magic) & Nikon .NEF sibling stacking with .JPG
    rw2_hdr = bytearray(tiff_hdr)
    rw2_hdr[:4] = b"II\x55\x00"
    rw2_path = tmp_path / "P100055.RW2"
    rw2_path.write_bytes(bytes(rw2_hdr) + rgb_jpg)
    im_rw2, meta_rw2 = load_photo_and_meta(rw2_path)
    assert im_rw2.size == (360, 480)
    assert meta_rw2["location_zh"] == "大理"

    nef_twin = tmp_path / "DSC_7777.NEF"
    jpg_twin = tmp_path / "DSC_7777.JPG"
    nef_twin.write_bytes(tiff_hdr + rgb_jpg)
    jpg_twin.write_bytes(rgb_jpg)
    scanned = {p.name for p in scan_folder_images(tmp_path)}
    assert "DSC_7777.JPG" in scanned
    assert "DSC_7777.NEF" not in scanned
    assert {"IMG_8801.CR2", "DSCF1024.RAF", "EOSR5_0099.CR3", "P100055.RW2"}.issubset(scanned)


def test_offline_gps_indexer_search_and_backfill(tmp_path: Path) -> None:
    assert validate_gps_pair(0.0, 0.0) is None
    assert dms_to_decimal(((35, 1), (40, 1), (34, 1)), "N") is not None
    zh, en, toks = resolve_offline_location(47.85, 88.13)
    assert zh == "阿勒泰" and en == "Altay" and "喀纳斯" in toks

    album = tmp_path / "trip"
    album.mkdir()
    rgb_jpg = _make_jpeg_bytes(480, 360, (220, 120, 40))
    dali_dng = album / "SUMMER_001.DNG"
    dali_dng.write_bytes(_build_tiff_gps_bytes(25, 36, 100, 16) + rgb_jpg)

    rgb_jpg_tokyo = _make_jpeg_bytes(440, 320, (50, 185, 110))
    tokyo_nef = album / "AUTUMN_002.NEF"
    tokyo_nef.write_bytes(_build_tiff_gps_bytes(35, 40, 139, 39) + rgb_jpg_tokyo)

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_DummyEngine(),
    )
    idx.sync_folders([album], analyze_photos=False, index_videos=False, index_ocr=False)
    locs = idx.list_locations()
    assert {x["location_zh"] for x in locs} == {"大理", "东京"}

    hits_dali = idx.search_photos("2025 大理", _DummyEngine())
    assert len(hits_dali) == 1
    assert hits_dali[0]["filename"] == "SUMMER_001.DNG"

    hits_alias = idx.search_photos("洱海", _DummyEngine())
    assert len(hits_alias) == 1
    assert hits_alias[0]["filename"] == "SUMMER_001.DNG"

    browsed_tokyo = idx.browse(location="东京")
    assert len(browsed_tokyo) == 1
    assert browsed_tokyo[0]["filename"] == "AUTUMN_002.NEF"

    # Simulate legacy v1.4 DB missing photo_locations rows and verify backfill_missing_gps()
    with idx._connect() as conn:
        conn.execute("DELETE FROM photo_locations")
        conn.commit()
    idx.reload_memory_index()
    assert idx.list_locations() == []
    updated = idx.backfill_missing_gps()
    assert updated == 2
    assert {x["location_zh"] for x in idx.list_locations()} == {"大理", "东京"}


def test_fp16_chunked_matmul_and_lan_security(monkeypatch, tmp_path: Path) -> None:
    rng = np.random.default_rng(123)
    mat32 = rng.standard_normal((5000, 64)).astype(np.float32)
    mat32 /= np.linalg.norm(mat32, axis=1, keepdims=True)
    q = rng.standard_normal(64).astype(np.float32)
    q /= float(np.linalg.norm(q))

    mat16 = mat32.astype(np.float16)
    ref = mat32 @ q
    chunked = _matmul_embeddings_chunked(mat16, q, chunk_rows=777)
    assert chunked.dtype == np.float32
    assert float(np.max(np.abs(ref - chunked))) < 1e-3

    monkeypatch.setenv("APERDEX_INDEX_DTYPE", "auto")
    assert _resolve_index_dtype(1000) == np.dtype(np.float32)
    assert _resolve_index_dtype(50_000) == np.dtype(np.float16)

    import app.server as srv

    idx = PhotoIndexer(
        db_path=tmp_path / "sdata" / "photos.db",
        thumbs_dir=tmp_path / "sdata" / "thumbs",
        engine=_DummyEngine(),
    )
    orig_idx = srv._indexer
    try:
        srv._indexer = idx
        with TestClient(app) as client:
            r_block = client.get("/api/locations", headers={"Host": "192.168.1.50:8765"})
            assert r_block.status_code == 403

            monkeypatch.setenv("APERDEX_ALLOW_LAN", "1")
            r_lan = client.get("/api/locations", headers={"Host": "192.168.1.50:8765"})
            assert r_lan.status_code == 200
            r_mdns = client.get("/api/locations", headers={"Host": "home-nas.local:8765"})
            assert r_mdns.status_code == 200
            r_evil = client.get("/api/locations", headers={"Host": "evil.example.com"})
            assert r_evil.status_code == 403

            monkeypatch.setenv("APERDEX_ACCESS_TOKEN", "secret123")
            assert client.get("/api/locations").status_code == 401
            assert (
                client.get(
                    "/api/locations", headers={"Authorization": "Bearer secret123"}
                ).status_code
                == 200
            )
    finally:
        srv._indexer = orig_idx
        os.environ.pop("APERDEX_ALLOW_LAN", None)
        os.environ.pop("APERDEX_ACCESS_TOKEN", None)
