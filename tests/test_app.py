"""Automated tests for local NPU photo search backend, E: RAW handling, and UI copy rules."""

from __future__ import annotations

import io
import re
import subprocess
import sys
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from app.face_analyzer import cluster_face_embeddings
from app.indexer import PhotoIndexer, scan_folder_images
from app.quality_analyzer import analyze_photo_quality
from app.raw_utils import extract_arw_preview_bytes, load_photo_and_meta, load_preview_jpeg_bytes
from app.server import app, get_indexer

ROOT_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = ROOT_DIR / "app" / "static"


class _StubEngine:
    """Deterministic unit-test stub embedding red-dominant vs blue-dominant images."""

    accel_mode = "cpu"

    def close(self) -> None:
        return None

    def encode_image(self, pil_img: Image.Image) -> tuple[np.ndarray, float]:
        arr = np.asarray(pil_img.resize((16, 16)), dtype=np.float32)
        mean_rgb = arr.mean(axis=(0, 1))
        vec = np.zeros(16, dtype=np.float32)
        vec[0] = float(mean_rgb[0])
        vec[1] = float(mean_rgb[1])
        vec[2] = float(mean_rgb[2])
        vec /= float(np.linalg.norm(vec) or 1.0)
        return vec, 4.2


def _make_jpeg_bytes(color: tuple[int, int, int], size: tuple[int, int] = (240, 160)) -> bytes:
    # Subtle textured pixels so compressed test JPEGs exceed MIN_FILE_BYTES (4 KB) like real photos
    rng = np.random.default_rng(42)
    noise = rng.integers(-18, 19, size=(size[1], size[0], 3), dtype=np.int16)
    base = np.array(color, dtype=np.int16).reshape(1, 1, 3)
    arr = np.clip(base + noise, 0, 255).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(arr, mode="RGB").save(buf, format="JPEG", quality=92)
    return buf.getvalue()


def test_scan_deduplicates_arw_when_jpg_present(tmp_path: Path) -> None:
    album = tmp_path / "album"
    album.mkdir()
    jpg_bytes = _make_jpeg_bytes((200, 50, 50))
    # Paired RAW+JPG -> only JPG kept
    (album / "DSC0001.JPG").write_bytes(jpg_bytes)
    (album / "DSC0001.ARW").write_bytes(b"\x00" * 64 + jpg_bytes + b"\x00" * 64)
    # Solo ARW -> kept
    solo_jpg = _make_jpeg_bytes((40, 80, 220), (300, 200))
    (album / "DSC0002.ARW").write_bytes(b"\x00" * 64 + solo_jpg + b"\x00" * 64)
    # macOS resource fork sidecar -> skipped
    (album / "._DSC0001.JPG").write_bytes(b"\x00\x05\x16\x07" * 1024)
    # Webpage assets folder -> skipped
    assets = album / "saved_files"
    assets.mkdir()
    (assets / "icon.jpg").write_bytes(jpg_bytes)

    found = [p.name for p in scan_folder_images(album)]
    assert found == ["DSC0001.JPG", "DSC0002.ARW"]


def test_arw_embedded_preview_extraction(tmp_path: Path) -> None:
    inner = _make_jpeg_bytes((30, 180, 90), (320, 240))
    # Sony ARW embeds both a small thumbnail and a full-HD preview; largest >= 24KB must win
    small = _make_jpeg_bytes((10, 10, 10), (160, 120))
    big = _make_jpeg_bytes((90, 140, 210), (1920, 1080))
    arw_path = tmp_path / "DSC06263.ARW"
    arw_path.write_bytes(
        b"II*\x00" + b"\x00" * 512 + small + b"\x00" * 128 + big + b"\x00" * 128 + inner
    )

    extracted = extract_arw_preview_bytes(arw_path)
    assert extracted == big
    img, meta = load_photo_and_meta(arw_path)
    assert img.size == (1920, 1080)
    assert meta["width"] == 1920
    assert meta["height"] == 1080


def test_arw_tiff_orientation_rotates_portrait_preview(tmp_path: Path) -> None:
    import struct

    # Build minimal little-endian TIFF header with IFD0 Orientation=8 and DateTime tag=306
    date_bytes = b"2026:11:06 15:43:57\x00"
    ifd0_offset = 8
    n_entries = 2
    date_offset = ifd0_offset + 2 + n_entries * 12 + 4
    hdr = struct.pack("<2sHI", b"II", 42, ifd0_offset)
    ifd = (
        struct.pack("<H", n_entries)
        + struct.pack("<HHII", 274, 3, 1, 8)
        + struct.pack("<HHII", 306, 2, len(date_bytes), date_offset)
        + struct.pack("<I", 0)
    )
    preview = _make_jpeg_bytes((120, 90, 200), (480, 270))
    arw_path = tmp_path / "DSC_PORTRAIT.ARW"
    arw_path.write_bytes(hdr + ifd + date_bytes + b"\x00" * 64 + preview)

    img, meta = load_photo_and_meta(arw_path)
    assert img.size == (270, 480)
    assert meta["width"] == 270
    assert meta["height"] == 480
    assert meta["taken_at"] == "2026-11-06 15:43:57"


def test_incremental_indexing_and_similarity_search(tmp_path: Path) -> None:
    photos_dir = tmp_path / "photos"
    photos_dir.mkdir()
    (photos_dir / "red_1.jpg").write_bytes(_make_jpeg_bytes((230, 20, 20), (240, 240)))
    (photos_dir / "red_2.jpg").write_bytes(_make_jpeg_bytes((220, 35, 30), (240, 240)))
    (photos_dir / "blue_1.jpg").write_bytes(_make_jpeg_bytes((20, 40, 230), (240, 240)))
    # Tiny icon should be ignored (<80px)
    (photos_dir / "tiny.jpg").write_bytes(_make_jpeg_bytes((255, 255, 255), (48, 48)))

    indexer = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_StubEngine(),
    )
    res1 = indexer.sync_folders([photos_dir])
    assert res1["indexed"] == 3
    assert indexer.total_photos == 3

    # Second sync with unchanged files should do zero work
    res2 = indexer.sync_folders([photos_dir])
    assert res2["indexed"] == 0

    red1 = next(p for p in indexer.browse() if p["filename"] == "red_1.jpg")
    sim = indexer.similar_photos(red1["id"])
    assert sim[0]["filename"] == "red_2.jpg"


def test_duplicate_copies_collapsed_in_browse_and_search(tmp_path: Path) -> None:
    album_a = tmp_path / "album_a"
    album_b = tmp_path / "album_b"
    album_a.mkdir()
    album_b.mkdir()

    red_bytes = _make_jpeg_bytes((230, 20, 20), (240, 240))
    blue_bytes = _make_jpeg_bytes((20, 40, 230), (240, 240))
    (album_a / "DSC0001.JPG").write_bytes(red_bytes)
    (album_a / "DSC0001 (1).JPG").write_bytes(red_bytes)
    (album_b / "DSC0001.JPG").write_bytes(red_bytes)
    (album_a / "DSC0002.JPG").write_bytes(blue_bytes)

    indexer = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_StubEngine(),
    )
    res = indexer.sync_folders([album_a, album_b])
    assert res["total_photos"] == 4

    browsed = indexer.browse(limit=20)
    assert len(browsed) == 2
    assert {p["filename"] for p in browsed} == {"DSC0001.JPG", "DSC0002.JPG"}

    q_vec = np.zeros(16, dtype=np.float32)
    q_vec[0] = 1.0
    searched = indexer.search_by_vector(q_vec, limit=20)
    assert len(searched) == 2
    assert {p["filename"] for p in searched} == {"DSC0001.JPG", "DSC0002.JPG"}

    dsc1 = next(p for p in browsed if p["filename"] == "DSC0001.JPG")
    sim = indexer.similar_photos(dsc1["id"], limit=20)
    assert [p["filename"] for p in sim] == ["DSC0002.JPG"]


def test_quality_analyzer_flaws_and_bokeh_night_guards() -> None:
    import cv2

    # 1. Motion/focus blurred photo with real high-contrast structure -> flagged as blur
    rng = np.random.default_rng(7)
    sharp_arr = np.full((320, 480, 3), 40, dtype=np.uint8)
    sharp_arr[60:260, 80:400] = 210
    sharp_arr[120:200, 160:320] = 60
    blur_arr = cv2.GaussianBlur(sharp_arr, (31, 31), 9.0)
    blur_res = analyze_photo_quality(Image.fromarray(blur_arr, mode="RGB"))
    assert blur_res is not None
    assert "blur" in blur_res["flaw_tags"]

    # 2. Shallow-DOF bokeh (smooth gray background + sharp textured center subject) -> normal
    bokeh_arr = np.full((320, 480, 3), 120, dtype=np.uint8)
    bokeh_arr[90:210, 160:300] = rng.integers(20, 240, size=(120, 140, 3), dtype=np.uint8)
    assert analyze_photo_quality(Image.fromarray(bokeh_arr, mode="RGB")) is None

    # 3. Crushed dark frame -> underexposed, but night shot with neon highlight -> normal
    dark_arr = rng.integers(2, 16, size=(320, 480, 3), dtype=np.uint8)
    dark_res = analyze_photo_quality(Image.fromarray(dark_arr, mode="RGB"))
    assert dark_res is not None
    assert dark_res["flaw_type"] == "underexposed"

    night_arr = dark_arr.copy()
    night_arr[40:90, 200:260] = 240
    assert analyze_photo_quality(Image.fromarray(night_arr, mode="RGB")) is None

    # 4. Blown-out overexposed photo -> overexposed
    bright_arr = np.full((320, 480, 3), 253, dtype=np.uint8)
    over_res = analyze_photo_quality(Image.fromarray(bright_arr, mode="RGB"))
    assert over_res is not None
    assert over_res["flaw_type"] == "overexposed"


def test_face_clustering_and_rename_persistence(tmp_path: Path) -> None:
    def _vec(seed_idx: int, jitter: float = 0.0) -> np.ndarray:
        v = np.zeros(512, dtype=np.float32)
        v[seed_idx] = 1.0
        v[seed_idx + 10] = jitter
        return v / float(np.linalg.norm(v))

    faces = [
        {
            "face_id": 1,
            "photo_id": 101,
            "dedup_sig": (100, 1, 1, b"a"),
            "det_score": 0.94,
            "face_size_px": 90.0,
            "sharpness": 120.0,
            "embedding": _vec(0, 0.01),
        },
        {
            "face_id": 2,
            "photo_id": 102,
            "dedup_sig": (101, 1, 1, b"b"),
            "det_score": 0.92,
            "face_size_px": 80.0,
            "sharpness": 95.0,
            "embedding": _vec(0, 0.03),
        },
        {
            "face_id": 3,
            "photo_id": 103,
            "dedup_sig": (102, 1, 1, b"c"),
            "det_score": 0.91,
            "face_size_px": 64.0,
            "sharpness": 85.0,
            "embedding": _vec(1, 0.02),
        },
        {
            "face_id": 4,
            "photo_id": 104,
            "dedup_sig": (103, 1, 1, b"d"),
            "det_score": 0.90,
            "face_size_px": 60.0,
            "sharpness": 80.0,
            "embedding": _vec(1, 0.04),
        },
        {
            "face_id": 5,
            "photo_id": 105,
            "dedup_sig": (104, 1, 1, b"e"),
            "det_score": 0.93,
            "face_size_px": 75.0,
            "sharpness": 90.0,
            "embedding": _vec(2, 0.0),
        },
    ]
    clusters = cluster_face_embeddings(
        faces, person_names=[{"name": "小明", "rep_embedding": _vec(0, 0.02)}]
    )
    assert len(clusters) == 2
    assert clusters[0]["name"] == "小明"
    assert clusters[0]["photo_count"] == 2
    assert clusters[1]["name"] == ""

    import sqlite3

    indexer = PhotoIndexer(
        db_path=tmp_path / "db_face" / "photos.db",
        thumbs_dir=tmp_path / "db_face" / "thumbs",
    )
    with sqlite3.connect(indexer.db_path) as conn:
        for pid, r in enumerate([101, 102], start=1):
            conn.execute(
                "INSERT INTO photos VALUES "
                "(?, ?, 'd', 'd', ?, '.jpg', 1, ?, 100, 100, '2026-01-01', ?)",
                (r, f"d/{pid}.jpg", f"{pid}.jpg", 100 + pid, _vec(0)[:16].tobytes()),
            )
            conn.execute(
                "INSERT INTO photo_faces "
                "(photo_id, det_score, bbox_json, face_size_px, sharpness, is_blink, embedding) "
                "VALUES (?, 0.94, '[0.1,0.1,0.5,0.5]', 80.0, 100.0, 0, ?)",
                (r, _vec(0, 0.01 * pid).tobytes()),
            )
        conn.commit()
    indexer.reload_memory_index()
    assert indexer.recluster_faces() == 1
    per = indexer.list_people()[0]
    renamed = indexer.rename_person(per["id"], "测试同学")
    assert renamed is not None and renamed["display_name"] == "测试同学"
    # Name must survive a full re-cluster
    assert indexer.recluster_faces() == 1
    assert indexer.list_people()[0]["display_name"] == "测试同学"


def test_video_indexing_search_and_range_stream(tmp_path: Path) -> None:
    import sqlite3

    import av

    vid_dir = tmp_path / "clips"
    vid_dir.mkdir()
    mp4_path = vid_dir / "sample.mp4"

    # Build a synthetic 2.4-second textured MP4 (>16 KB): red first half, blue second half
    rng = np.random.default_rng(9)
    with av.open(str(mp4_path), mode="w") as container:
        stream = container.add_stream("mpeg4", rate=5)
        stream.width = 320
        stream.height = 240
        stream.pix_fmt = "yuv420p"
        for i in range(12):
            base = np.array((230, 20, 20) if i < 6 else (20, 40, 235), dtype=np.int16)
            noise = rng.integers(-20, 21, size=(240, 320, 3), dtype=np.int16)
            arr = np.clip(base + noise, 0, 255).astype(np.uint8)
            frame = av.VideoFrame.from_ndarray(arr, format="rgb24")
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode():
            container.mux(packet)

    indexer = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_StubEngine(),
    )
    res = indexer.sync_folders([vid_dir], analyze_photos=False, index_videos=True)
    assert res["videos_indexed"] == 1
    assert indexer.total_videos == 1

    # Query with blue vector -> best timestamp must point into second half (~1.0s+)
    blue_q = np.zeros(16, dtype=np.float32)
    blue_q[2] = 1.0
    v_search = indexer.search_videos(query_vec=blue_q, limit=10)
    assert v_search["total_in_scope"] == 1
    hit = v_search["results"][0]
    assert hit["best_timestamp_sec"] >= 0.8

    # Verify video endpoints (frame WebP & HTTP 206 Range streaming) via TestClient
    import app.server as srv

    orig_idx = srv._indexer
    try:
        srv._indexer = indexer
        with TestClient(app) as client:
            frame_resp = client.get(f"/api/video/frame/{hit['best_frame_id']}")
            assert frame_resp.status_code == 200
            assert frame_resp.headers["content-type"] == "image/webp"

            stream_resp = client.get(
                f"/api/video/stream/{hit['id']}",
                headers={"Range": "bytes=0-63"},
            )
            assert stream_resp.status_code == 206
            assert len(stream_resp.content) == 64

            # Also verify flaw dismiss endpoint
            with sqlite3.connect(indexer.db_path) as conn:
                conn.execute(
                    "INSERT INTO photos VALUES "
                    "(99, 'x.jpg', 'x', 'x', 'x.jpg', '.jpg', 1, 100, 100, 100, '2026-01-01', ?)",
                    (blue_q.tobytes(),),
                )
                conn.execute(
                    "INSERT INTO photo_flaws VALUES (99, 'blur', 'blur', 0.8, '疑似模糊虚焦', 0)"
                )
                conn.commit()
            indexer.reload_memory_index()
            assert indexer.list_flaws()["counts"]["blur"] == 1
            dis = client.post("/api/flaws/99/dismiss")
            assert dis.status_code == 200
            assert indexer.list_flaws()["counts"]["blur"] == 0
    finally:
        srv._indexer = orig_idx


def test_frontend_title_and_zero_technical_jargon() -> None:
    html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    js = (STATIC_DIR / "app.js").read_text(encoding="utf-8")
    i18n_js = (STATIC_DIR / "i18n.js").read_text(encoding="utf-8")
    css = (STATIC_DIR / "styles.css").read_text(encoding="utf-8")
    assert "<title>Aperdex · 本地照片检索</title>" in html

    banned = (
        "ONNX",
        "VitisAI",
        "VAIML",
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
    )
    combined = f"{html}\n{js}\n{i18n_js}\n{css}"
    for term in banned:
        hit = re.search(rf"\b{term}\b", combined, flags=re.IGNORECASE)
        assert not hit, f"Found banned jargon: {term}"


def test_live_server_endpoints_and_e_drive_index() -> None:
    idx = get_indexer()
    if idx.total_photos == 0:
        return
    with TestClient(app) as client:
        home = client.get("/")
        assert home.status_code == 200
        assert "<title>Aperdex · 本地照片检索</title>" in home.text

        status = client.get("/api/status").json()
        assert status["total_photos"] == idx.total_photos
        assert status["total_videos"] == idx.total_videos
        assert status["total_people"] == idx.total_people
        assert len(status["folders"]) >= 1

        assert client.get("/api/people").status_code == 200
        assert client.get("/api/videos/search?limit=6").status_code == 200
        assert client.get("/api/flaws?limit=6").status_code == 200

        # Verify browsing and Chinese semantic search both return valid results
        browse = client.get("/api/search?limit=12").json()
        assert len(browse["results"]) > 0
        sample_id = browse["results"][0]["id"]

        has_valid_embs = idx._emb_matrix is not None and bool(
            np.isfinite(idx._emb_matrix).all(axis=1).any()
        )
        sem_resp = client.get("/api/search?q=城市街景&limit=12")
        assert sem_resp.status_code == 200
        if has_valid_embs:
            assert len(sem_resp.json()["results"]) > 0

        sim_resp = client.get(f"/api/similar/{sample_id}?limit=8")
        assert sim_resp.status_code == 200
        if has_valid_embs:
            assert len(sim_resp.json()["results"]) > 0

        thumb = client.get(f"/api/photo/{sample_id}?thumb=1")
        assert thumb.status_code == 200
        assert thumb.headers["content-type"].startswith("image/")

        # Also verify Sony .ARW full preview decoding serves browser-friendly JPEG
        arw_sample = next(
            (p for p in idx.browse(limit=5000) if p["ext"] == ".arw" and Path(p["path"]).exists()),
            None,
        )
        if arw_sample is not None:
            arw_full = client.get(f"/api/photo/{arw_sample['id']}?thumb=0")
            assert arw_full.status_code == 200
            assert arw_full.headers["content-type"] == "image/jpeg"
            assert arw_full.content[:2] == b"\xff\xd8"


def test_npu_hybrid_engine_accuracy_and_telemetry() -> None:
    from app.npu_engine import MODELS_DIR, NPU_PY, NpuClipEngine

    xclbin_path = MODELS_DIR / "phoenix_gemm_4c.xclbin"
    ref_path = MODELS_DIR / "reference_embeddings.npz"
    if not NPU_PY.exists() or not xclbin_path.exists() or not ref_path.exists():
        return

    ref = np.load(ref_path)
    eng = NpuClipEngine(device_pref="npu")
    try:
        assert eng.accel_mode == "npu"
        assert eng.npu_cores >= 4
        s0 = eng.telemetry.snapshot(force=True)
        assert s0.get("app_context_active") is True
        sub0 = int(s0.get("app_pid_submissions", 0))

        batch_vecs, _ = eng.encode_tensors_batch(
            [ref["pixel_values"][i : i + 1] for i in range(len(ref["pixel_values"]))]
        )
        txt_vec = eng.encode_text(str(ref["queries"][0]))

        for idx, vec in enumerate(batch_vecs):
            img_cos = float(np.dot(vec, ref["image_embeds"][idx]))
            assert img_cos >= 0.995, f"Low image cosine[{idx}]: {img_cos}"
        txt_cos = float(np.dot(txt_vec, ref["text_embeds"][0]))
        assert txt_cos >= 0.999, f"Low text cosine: {txt_cos}"

        s1 = eng.telemetry.snapshot(force=True)
        assert s1.get("app_context_active") is True
        expected_delta = len(ref["pixel_values"]) * eng.npu_subs_per_image + 1
        assert int(s1.get("app_pid_submissions", 0)) - sub0 == expected_delta
    finally:
        eng.close()


def _make_fake_ep_device(ep_name: str, vendor: str, meta: dict[str, str]) -> object:
    from types import SimpleNamespace

    return SimpleNamespace(
        ep_name=ep_name,
        device=SimpleNamespace(vendor=vendor, metadata=meta),
    )


def test_telemetry_graceful_when_amd_npu_missing(monkeypatch) -> None:
    import app.npu_telemetry as nt

    def _raise_not_found() -> Path:
        raise FileNotFoundError("no kipudrv")

    monkeypatch.setattr(nt, "find_driver_store_dir", _raise_not_found)
    tele = nt.NpuTelemetry(base_historical_submissions=42)
    assert tele.available is False
    snap = tele.snapshot(force=True)
    assert snap["npu_driver_ok"] is False
    assert snap["device_name"] == ""
    assert snap["app_context_active"] is False
    assert snap["app_npu_submissions"] == 42


def test_select_dml_adapter_dell_7620_and_amd_8845h(monkeypatch) -> None:
    from types import SimpleNamespace

    import app.npu_engine as ne

    dell_devices = [
        _make_fake_ep_device(
            "DmlExecutionProvider",
            "Intel",
            {
                "Description": "Intel(R) Iris(R) Xe Graphics",
                "Discrete": "0",
                "DxgiAdapterNumber": "0",
                "DxgiHighPerformanceIndex": "1",
            },
        ),
        _make_fake_ep_device(
            "DmlExecutionProvider",
            "NVIDIA",
            {
                "Description": "NVIDIA GeForce RTX 3060 Laptop GPU",
                "Discrete": "1",
                "DxgiAdapterNumber": "1",
                "DxgiHighPerformanceIndex": "0",
            },
        ),
        _make_fake_ep_device(
            "DmlExecutionProvider",
            "Microsoft",
            {
                "Description": "Microsoft Basic Render Driver",
                "Discrete": "0",
                "DxgiAdapterNumber": "2",
                "DxgiHighPerformanceIndex": "2",
            },
        ),
    ]
    dell_ort = SimpleNamespace(get_ep_devices=lambda: dell_devices)

    monkeypatch.delenv("PHOTO_GPU_PREF", raising=False)
    auto_ad = ne.select_dml_adapter(dell_ort, has_npu=False)
    assert auto_ad.device_id == 1
    assert auto_ad.name == "NVIDIA GeForce RTX 3060 Laptop GPU"
    assert auto_ad.is_discrete is True

    for pref in ("iris", "integrated", "intel"):
        igpu_ad = ne.select_dml_adapter(dell_ort, has_npu=False, preference=pref)
        assert igpu_ad.device_id == 0
        assert igpu_ad.name == "Intel Iris Xe Graphics"
        assert igpu_ad.is_discrete is False

    amd_devices = [
        _make_fake_ep_device(
            "DmlExecutionProvider",
            "Advanced Micro Devices, Inc.",
            {
                "Description": "AMD Radeon 780M Graphics",
                "Discrete": "0",
                "DxgiAdapterNumber": "0",
                "DxgiHighPerformanceIndex": "1",
            },
        ),
        _make_fake_ep_device(
            "DmlExecutionProvider",
            "NVIDIA",
            {
                "Description": "NVIDIA GeForce RTX 4060 Laptop GPU",
                "Discrete": "1",
                "DxgiAdapterNumber": "1",
                "DxgiHighPerformanceIndex": "0",
            },
        ),
        _make_fake_ep_device(
            "DmlExecutionProvider",
            "Advanced Micro Devices, Inc.",
            {
                "Description": "AMD Radeon 780M Graphics",
                "Discrete": "0",
                "DxgiAdapterNumber": "3",
                "DxgiHighPerformanceIndex": "3",
            },
        ),
    ]
    amd_ort = SimpleNamespace(get_ep_devices=lambda: amd_devices)
    amd_ad = ne.select_dml_adapter(amd_ort, has_npu=True, preference="auto")
    assert amd_ad.device_id == 0
    assert amd_ad.name == "AMD Radeon 780M Graphics"
    assert amd_ad.is_discrete is False


def test_engine_and_status_fallback_without_amd_npu(tmp_path: Path, monkeypatch) -> None:
    import onnxruntime as ort_real
    from fastapi.testclient import TestClient

    import app.npu_engine as ne
    import app.npu_telemetry as nt
    import app.server as srv

    models_dir = tmp_path / "models"
    models_dir.mkdir(parents=True, exist_ok=True)
    for fname in ("vision_encoder.onnx", "text_encoder.onnx", "tokenizer.json"):
        (models_dir / fname).write_bytes(b"stub")

    seen_providers: list[object] = []

    class FakeSessionOptions:
        def __init__(self) -> None:
            self.enable_mem_pattern = True
            self.log_severity_level = 0

    class FakeIO:
        def __init__(self, name: str) -> None:
            self.name = name

    class FakeInferenceSession:
        def __init__(self, path: str, sess_options=None, providers=None) -> None:
            seen_providers.append(providers)
            self._is_text = "text_encoder" in path

        def get_inputs(self):
            return [FakeIO("input_ids" if self._is_text else "pixel_values")]

        def run(self, _outputs, _feeds):
            return [np.ones((1, 512), dtype=np.float32)]

    dell_devices = [
        _make_fake_ep_device(
            "DmlExecutionProvider",
            "Intel",
            {
                "Description": "Intel(R) Iris(R) Xe Graphics",
                "Discrete": "0",
                "DxgiAdapterNumber": "0",
                "DxgiHighPerformanceIndex": "1",
            },
        ),
        _make_fake_ep_device(
            "DmlExecutionProvider",
            "NVIDIA",
            {
                "Description": "NVIDIA GeForce RTX 3060 Laptop GPU",
                "Discrete": "1",
                "DxgiAdapterNumber": "1",
                "DxgiHighPerformanceIndex": "0",
            },
        ),
    ]

    monkeypatch.setattr(ne, "MODELS_DIR", models_dir)
    monkeypatch.setattr(ne, "Tokenizer", type("Tok", (), {"from_file": lambda _p: _DummyTok()}))
    monkeypatch.setattr(
        nt, "find_driver_store_dir", lambda: (_ for _ in ()).throw(FileNotFoundError("no npu"))
    )
    monkeypatch.setattr(ort_real, "SessionOptions", FakeSessionOptions, raising=False)
    monkeypatch.setattr(ort_real, "InferenceSession", FakeInferenceSession, raising=False)
    monkeypatch.setattr(
        ort_real,
        "get_available_providers",
        lambda: ["DmlExecutionProvider", "CPUExecutionProvider"],
    )
    monkeypatch.setattr(ort_real, "get_ep_devices", lambda: dell_devices, raising=False)
    monkeypatch.delenv("PHOTO_GPU_PREF", raising=False)

    eng = ne.NpuClipEngine()
    assert eng.accel_mode == "dml_gpu"
    assert eng.accel_label == "NVIDIA GeForce RTX 3060 Laptop GPU 加速"
    assert eng.active_device_name == "NVIDIA GeForce RTX 3060 Laptop GPU"
    assert eng.dml_device_id == 1
    assert all("CUDAExecutionProvider" not in str(p) for p in seen_providers)

    orig_engine = srv._engine
    orig_idx = srv._indexer
    try:
        srv._engine = eng
        srv._indexer = PhotoIndexer(
            db_path=tmp_path / "db.sqlite",
            thumbs_dir=tmp_path / "thumbs",
            faces_dir=tmp_path / "faces",
            video_thumbs_dir=tmp_path / "vthumbs",
        )
        with TestClient(srv.app) as client:
            st = client.get("/api/status").json()
            assert st["accel_mode"] == "dml_gpu"
            assert st["accel_label"] == "NVIDIA GeForce RTX 3060 Laptop GPU 加速"
            assert st["device_name"] == "NVIDIA GeForce RTX 3060 Laptop GPU"
            assert st["device_pref"] == "auto"
            opt_ids = [o["id"] for o in st["devices"]]
            assert opt_ids == [
                "auto",
                "gpu:NVIDIA GeForce RTX 3060 Laptop GPU",
                "gpu:Intel Iris Xe Graphics",
                "cpu",
            ]

            sw_iris = client.post(
                "/api/device", json={"device": "gpu:Intel Iris Xe Graphics"}
            )
            assert sw_iris.status_code == 200
            iris_data = sw_iris.json()
            assert iris_data["device_pref"] == "gpu:Intel Iris Xe Graphics"
            assert iris_data["accel_mode"] == "dml_gpu"
            assert iris_data["device_name"] == "Intel Iris Xe Graphics"
            assert (
                srv._indexer.get_meta("device_preference") == "gpu:Intel Iris Xe Graphics"
            )

            sw_cpu = client.post("/api/device", json={"device": "cpu"})
            assert sw_cpu.status_code == 200
            assert sw_cpu.json()["accel_mode"] == "cpu_fallback"
            assert sw_cpu.json()["device_name"] == "CPU"

            sw_bad = client.post("/api/device", json={"device": "nonexistent_gpu"})
            assert sw_bad.status_code == 400
    finally:
        srv._engine = orig_engine
        srv._indexer = orig_idx

    monkeypatch.setenv("PHOTO_GPU_PREF", "iris")
    eng_iris = ne.NpuClipEngine()
    assert eng_iris.accel_mode == "dml_gpu"
    assert eng_iris.accel_label == "Intel Iris Xe Graphics 加速"
    assert eng_iris.dml_device_id == 0

    monkeypatch.setattr(ort_real, "get_available_providers", lambda: ["CPUExecutionProvider"])
    eng_cpu = ne.NpuClipEngine()
    assert eng_cpu.accel_mode == "cpu_fallback"
    assert eng_cpu.accel_label == "处理器模式"
    assert eng_cpu.active_device_name == "CPU"


class _DummyTok:
    def token_to_id(self, _tok: str) -> int:
        return 0


def test_no_personal_paths_or_albums_in_repo() -> None:
    repo_root = Path(__file__).resolve().parent.parent
    forbidden = (
        "毕业晚会",
        "香港街景",
        "100MSDCF",
        "250618",
        r"E:\CLIP",
        r"E:\DJI",
    )
    scan_dirs = [
        repo_root / "app",
        repo_root / "scripts",
        repo_root / "tests",
        repo_root / "desktop",
    ]
    files_to_check: list[Path] = [
        repo_root / "README.md",
        repo_root / "README.zh-CN.md",
        repo_root / "CHANGELOG.md",
        repo_root / "启动照片搜索.bat",
        repo_root / "启动照片搜索.command",
    ]
    issue_tpl_dir = repo_root / ".github" / "ISSUE_TEMPLATE"
    if issue_tpl_dir.is_dir():
        files_to_check.extend(sorted(issue_tpl_dir.glob("*.yml")))
    for folder in scan_dirs:
        if folder.is_dir():
            for p in folder.rglob("*"):
                if any(part in {"node_modules", "dist", "bundle"} for part in p.parts):
                    continue
                if p.is_file() and p.suffix.lower() in {".py", ".js", ".html", ".css", ".json"}:
                    files_to_check.append(p)

    for file_path in files_to_check:
        if not file_path.exists():
            continue
        text = file_path.read_text(encoding="utf-8", errors="ignore")
        for needle in forbidden:
            if file_path == Path(__file__).resolve() and needle in text:
                # Ignore the tuple literal inside this guard test itself.
                stripped = text.replace(f'"{needle}"', "").replace(f"r'{needle}'", "")
                assert needle not in stripped, f"Leaked personal string {needle!r} in {file_path}"
            else:
                assert needle not in text, f"Leaked personal string {needle!r} in {file_path}"


def test_batch_launchers_use_crlf_and_parse_cleanly(tmp_path: Path) -> None:
    gitattributes = (ROOT_DIR / ".gitattributes").read_text(encoding="utf-8")
    assert "*.bat -text" in gitattributes
    assert "*.cmd -text" in gitattributes

    bat_files = sorted(
        list(ROOT_DIR.glob("*.bat")) + list(ROOT_DIR.glob("*.cmd")),
        key=lambda p: p.name,
    )
    assert any(p.name == "启动照片搜索.bat" for p in bat_files)

    for bat_file in bat_files:
        raw = bat_file.read_bytes()
        assert not raw.startswith(b"\xef\xbb\xbf"), (
            f"{bat_file.name}: batch launcher must use UTF-8 without BOM"
        )
        assert b"\r\n" in raw and b"\n" not in raw.replace(b"\r\n", b""), (
            f"{bat_file.name}: Windows cmd.exe breaks UTF-8 bat files with LF line endings; "
            r"convert to CRLF (\r\n)"
        )

    if sys.platform == "win32":
        import os

        launcher = ROOT_DIR / "启动照片搜索.bat"
        bat = tmp_path / "启动照片搜索.bat"
        bat.write_bytes(launcher.read_bytes())
        env = os.environ.copy()
        env["APERDEX_PORT"] = "59876"
        res = subprocess.run(
            ["cmd.exe", "/c", f"chcp 936 >nul && call {bat.name}"],
            cwd=tmp_path,
            env=env,
            input=b"\r\n",
            capture_output=True,
            timeout=15,
        )
        stdout = res.stdout.decode("utf-8", errors="replace")
        stderr = res.stderr.decode("utf-8", errors="replace")
        assert stderr.strip() == "", f"cmd.exe stderr was non-empty: {stderr!r}"
        assert "is not recognized" not in stdout, f"cmd.exe misparsed batch line: {stdout!r}"
        assert "未检测到本地视觉模型文件" in stdout, f"Unexpected batch output: {stdout!r}"


def test_search_query_parser_time_person_and_prompts() -> None:
    from datetime import date

    from app.search_query import build_query_prompts, parse_search_query

    people = [{"id": 1, "name": "小明"}, {"id": 2, "name": "小明同学"}, {"id": 3, "name": "Alice"}]

    p1 = parse_search_query("2025年7月 海边 日落", named_people=people, today=date(2026, 5, 1))
    assert p1.years == frozenset({2025})
    assert p1.months == frozenset({7})
    assert p1.semantic_text == "海边 日落"

    p2 = parse_search_query("去年夏天", named_people=people, today=date(2026, 5, 1))
    assert p2.years == frozenset({2025})
    assert p2.season_months == frozenset({6, 7, 8})
    assert p2.semantic_text == "夏天"

    # Camera codes containing 2025 must NOT be misparsed as a year filter.
    p3 = parse_search_query("DSC02025", named_people=people, today=date(2026, 5, 1))
    assert p3.years == frozenset()
    assert "dsc02025" in p3.exact_code_terms
    assert p3.semantic_text == ""

    # Longest named-person match wins cleanly and is stripped from residual text.
    p4 = parse_search_query("小明同学 在海边 alice", named_people=people, today=date(2026, 5, 1))
    assert set(p4.person_ids) == {2, 3}
    assert 1 not in p4.person_ids
    assert p4.semantic_text == "海边"

    cn_prompts = dict(build_query_prompts("海边 日落"))
    assert cn_prompts["海边 日落"] > 1.5
    assert "一张海边 日落的照片" in cn_prompts
    assert "海边" in cn_prompts and "日落" in cn_prompts

    en_prompts = dict(build_query_prompts("sunset beach"))
    assert "a photo of sunset beach" in en_prompts
    assert "sunset" in en_prompts and "beach" in en_prompts


def test_hybrid_search_filters_time_person_filename_and_cuts_noise(tmp_path: Path) -> None:
    import sqlite3
    import struct

    class _Dim512Engine:
        def encode_image(self, pil_img: Image.Image) -> tuple[np.ndarray, float]:
            vec = np.zeros(512, dtype=np.float32)
            vec[10] = 1.0
            return vec, 1.0

        def encode_query(self, query: str) -> np.ndarray:
            vec = np.zeros(512, dtype=np.float32)
            if "猫" in query:
                vec[0] = 1.0
            else:
                vec[20] = 1.0
            return vec

        def encode_text(self, query: str) -> np.ndarray:
            return self.encode_query(query)

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_Dim512Engine(),
    )

    def _pack(v: np.ndarray) -> bytes:
        n = float(np.linalg.norm(v))
        uv = (v / n).astype(np.float32) if n > 0 else v.astype(np.float32)
        return struct.pack(f"<{len(uv)}f", *uv.tolist())

    rng = np.random.default_rng(42)
    base_bg = np.zeros(512, dtype=np.float32)
    base_bg[5] = 0.92
    base_bg[0] = 0.36

    with sqlite3.connect(idx.db_path) as conn:
        for i in range(40):
            pid = i + 1
            if i in (0, 1, 2):
                vec = np.zeros(512, dtype=np.float32)
                vec[0] = 0.95
                vec[1] = 0.05 * (i + 1)
                fname = "DSC06931.JPG" if i == 2 else f"CAT_{i}.JPG"
                taken = "2025-07-29 18:00:00"
            elif i == 3:
                # Deliberately unrelated vector (sim < cutoff) in 2024, but named DSC99999.JPG
                vec = base_bg + rng.normal(0, 0.01, size=512).astype(np.float32)
                fname = "DSC99999.JPG"
                taken = "2024-05-01 10:00:00"
            else:
                vec = base_bg + rng.normal(0, 0.01, size=512).astype(np.float32)
                fname = f"BG_{i:03d}.JPG"
                taken = "2025-07-01 12:00:00" if i % 2 == 0 else "2024-07-01 12:00:00"

            conn.execute(
                """
                INSERT INTO photos(
                    id, path, folder, album_name, filename, ext,
                    mtime_ns, size_bytes, width, height, taken_at, embedding
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pid,
                    rf"D:\Photos\{fname}",
                    r"D:\Photos",
                    "Photos",
                    fname,
                    ".jpg",
                    pid,
                    10000 + pid,
                    100 + pid,
                    100,
                    taken,
                    _pack(vec),
                ),
            )

        # Register named person "小明" covering photo 1 and photo 5
        rep = np.zeros(512, dtype=np.float32)
        rep[0] = 1.0
        conn.execute(
            "INSERT INTO persons(id, name, rep_embedding, cover_face_id, photo_count) "
            "VALUES (1, '小明', ?, 1, 2)",
            (_pack(rep),),
        )
        conn.execute(
            "INSERT INTO photo_faces(id, photo_id, person_id, det_score, bbox_json, "
            "face_size_px, sharpness, is_blink, embedding) "
            "VALUES (1, 1, 1, 0.99, '[0,0,10,10]', 80.0, 120.0, 0, ?)",
            (_pack(rep),),
        )
        conn.execute(
            "INSERT INTO photo_faces(id, photo_id, person_id, det_score, bbox_json, "
            "face_size_px, sharpness, is_blink, embedding) "
            "VALUES (2, 5, 1, 0.99, '[0,0,10,10]', 80.0, 120.0, 0, ?)",
            (_pack(rep),),
        )
        conn.commit()

    idx.reload_memory_index()
    eng = _Dim512Engine()

    # 1. Pure year filter returns only 2025 photos (zero 2024 items).
    res_2025 = idx.search_photos("2025", eng, limit=100)
    assert len(res_2025) > 0
    assert all(p["taken_at"].startswith("2025") for p in res_2025)

    # 2. High-dim semantic search ("猫") cuts off all 37 unrelated background photos.
    res_cat = idx.search_photos("猫", eng, limit=60)
    assert [p["id"] for p in res_cat] == [1, 2, 3]
    assert res_cat[0]["match_pct"] >= 90

    # 3. Exact camera code puts DSC99999.JPG first and is NOT cut off by tail threshold.
    res_code = idx.search_photos("DSC99999", eng, limit=20)
    assert len(res_code) == 1
    assert res_code[0]["filename"] == "DSC99999.JPG"

    # 4. Exact filename + semantic keyword promotes DSC06931.JPG to rank #1.
    res_code_sem = idx.search_photos("dsc06931 猫", eng, limit=20)
    assert res_code_sem[0]["filename"] == "DSC06931.JPG"
    assert res_code_sem[0]["match_pct"] >= 96

    # 5. Named person + semantic query restricts to person's photos ranked semantically.
    res_person_sem = idx.search_photos("小明 猫", eng, limit=20)
    assert {p["id"] for p in res_person_sem} == {1, 5}
    assert res_person_sem[0]["id"] == 1


def test_ocr_search_boost_and_cutoff_bypass(tmp_path: Path) -> None:
    import sqlite3
    import struct

    class _Dim512Engine:
        def encode_query(self, query: str) -> np.ndarray:
            vec = np.zeros(512, dtype=np.float32)
            vec[0] = 1.0
            return vec

        def encode_text(self, query: str) -> np.ndarray:
            return self.encode_query(query)

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_Dim512Engine(),
    )

    def _pack(v: np.ndarray) -> bytes:
        n = float(np.linalg.norm(v))
        uv = (v / n).astype(np.float32) if n > 0 else v.astype(np.float32)
        return struct.pack(f"<{len(uv)}f", *uv.tolist())

    rng = np.random.default_rng(11)
    bg = np.zeros(512, dtype=np.float32)
    bg[3] = 0.98
    bg[0] = 0.15

    with sqlite3.connect(idx.db_path) as conn:
        for i in range(40):
            pid = i + 1
            if i == 0:
                # High visual match without OCR text.
                v = np.zeros(512, dtype=np.float32)
                v[0] = 0.36
                v[2] = 0.93
                fname = "CAT_TOP.JPG"
            elif i == 39:
                # Visually orthogonal screenshot, but carries OCR text.
                v = np.zeros(512, dtype=np.float32)
                v[99] = 1.0
                fname = "SCREENSHOT_NOTE.PNG"
            else:
                v = bg + rng.normal(0, 0.01, size=512).astype(np.float32)
                fname = f"IMG_{i:03d}.JPG"
            conn.execute(
                """
                INSERT INTO photos(
                    id, path, folder, album_name, filename, ext,
                    mtime_ns, size_bytes, width, height, taken_at, embedding
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    pid,
                    rf"D:\Screenshots\{fname}",
                    r"D:\Screenshots",
                    "Screenshots",
                    fname,
                    Path(fname).suffix.lower(),
                    pid,
                    12000 + pid,
                    120 + pid,
                    100,
                    "2026-03-01 12:00:00",
                    _pack(v),
                ),
            )
        conn.execute(
            "INSERT INTO photo_ocr(photo_id, mtime_ns, ocr_text) VALUES (40, 40, ?)",
            ("会议纪要 报销发票 2026 INV202605",),
        )
        conn.commit()

    idx.reload_memory_index()
    assert idx.total_ocr_photos == 1
    eng = _Dim512Engine()

    res_phrase = idx.search_photos("报销发票", eng, limit=20)
    assert len(res_phrase) >= 1
    assert res_phrase[0]["id"] == 40
    assert res_phrase[0]["match_pct"] >= 96
    assert "报销发票" in res_phrase[0]["ocr_text"]

    res_code = idx.search_photos("INV202605", eng, limit=20)
    assert len(res_code) == 1
    assert res_code[0]["id"] == 40
    assert res_code[0]["match_pct"] == 99


def test_real_local_ocr_analyzer_reads_chinese_and_english_screenshot(
    tmp_path: Path,
) -> None:
    import pytest
    from PIL import ImageDraw, ImageFont

    from app.ocr_analyzer import LocalOcrAnalyzer

    ocr = LocalOcrAnalyzer()
    font_path = Path(r"C:\Windows\Fonts\msyh.ttc")
    if not ocr.available or not font_path.exists():
        pytest.skip("Local PP-OCRv4 models or Windows CJK font not present")

    album_dir = tmp_path / "screenshots"
    album_dir.mkdir(parents=True, exist_ok=True)
    shot_path = album_dir / "invoice_note.png"

    img = Image.new("RGB", (900, 380), (248, 250, 252))
    draw = ImageDraw.Draw(img)
    font = ImageFont.truetype(str(font_path), 36)
    draw.text((40, 40), "Aperdex 会议纪要", fill=(20, 24, 32), font=font)
    draw.text((40, 140), "报销发票抬头 星辰科技 INV202605", fill=(20, 24, 32), font=font)
    img.save(shot_path)

    class _RealOcrSearchEngine(_StubEngine):
        def encode_text(self, query: str) -> np.ndarray:
            vec = np.zeros(16, dtype=np.float32)
            vec[0] = 1.0
            return vec

    search_eng = _RealOcrSearchEngine()
    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=search_eng,
        ocr_analyzer=ocr,
    )
    stats = idx.sync_folders([album_dir], analyze_photos=False, index_videos=False, index_ocr=True)
    assert stats["ocr_analyzed"] == 1
    assert stats["total_ocr_photos"] == 1

    hits = idx.search_photos("星辰科技", search_eng, limit=10)
    assert len(hits) == 1
    assert hits[0]["filename"] == "invoice_note.png"
    assert "星辰科技" in hits[0]["ocr_text"]


def test_native_windows_explorer_folder_picker_and_api(
    tmp_path: Path, monkeypatch
) -> None:
    import app.folder_picker as fp
    import app.server as srv

    if sys.platform == "win32":
        import ctypes
        import ctypes.wintypes
        import time

        user32 = ctypes.windll.user32
        gwl_exstyle = -20
        ws_ex_topmost = 0x00000008
        enum_proc_t = ctypes.WINFUNCTYPE(
            ctypes.c_bool, ctypes.wintypes.HWND, ctypes.wintypes.LPARAM
        )

        out_txt = tmp_path / "live_picked.txt"
        real_py = getattr(sys, "_base_executable", sys.executable)
        proc = subprocess.Popen(
            [real_py, str(Path(fp.__file__).resolve()), str(out_txt)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        matched_wins: list[tuple[str, bool]] = []
        try:
            deadline = time.perf_counter() + 4.0
            while time.perf_counter() < deadline:
                found_now: list[tuple[str, bool]] = []

                def _cb(hwnd, _lp, target_pid=proc.pid, bucket=found_now):
                    pid = ctypes.wintypes.DWORD()
                    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                    if pid.value == target_pid and user32.IsWindowVisible(hwnd):
                        buf = ctypes.create_unicode_buffer(256)
                        user32.GetWindowTextW(hwnd, buf, 256)
                        if buf.value:
                            ex = user32.GetWindowLongW(hwnd, gwl_exstyle)
                            bucket.append((buf.value, bool(ex & ws_ex_topmost)))
                    return True

                user32.EnumWindows(enum_proc_t(_cb), 0)
                if any(title == fp.DIALOG_TITLE for title, _ in found_now):
                    matched_wins = found_now
                    break
                if proc.poll() is not None:
                    break
                time.sleep(0.1)
        finally:
            if proc.poll() is None:
                proc.kill()
            _out_b, err_b = proc.communicate(timeout=5)

        assert err_b == b"", f"Native folder picker emitted stderr: {err_b!r}"
        assert any(
            title == fp.DIALOG_TITLE and is_topmost for title, is_topmost in matched_wins
        ), f"Expected topmost File Explorer dialog {fp.DIALOG_TITLE!r}, saw {matched_wins!r}"

    picked_dir = tmp_path / "我的照片相册"
    picked_dir.mkdir(parents=True, exist_ok=True)

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_StubEngine(),
    )
    orig_idx = srv._indexer
    monkeypatch.setattr(srv, "_indexer", idx)
    monkeypatch.setattr(srv, "_engine", _StubEngine())
    monkeypatch.setattr(fp, "_IS_WINDOWS", True)
    monkeypatch.setattr(srv, "_queue_index_sync", lambda *_args, **_kw: True)

    def _fake_run(cmd, **_kwargs):
        Path(cmd[2]).write_text(str(picked_dir), encoding="utf-8")
        return subprocess.CompletedProcess(
            cmd, 0, b"", "错误：非致命提示字节".encode("gbk")
        )

    monkeypatch.setattr(fp.subprocess, "run", _fake_run)
    with TestClient(app) as client:
        resp = client.post("/api/folders/pick")
        assert resp.status_code == 200
        body = resp.json()
        assert body["cancelled"] is False
        assert body["name"] == "我的照片相册"
        assert any(f["folder"] == body["folder"] for f in idx.get_folders())

        def _fake_timeout(cmd, **_kwargs):
            raise subprocess.TimeoutExpired(cmd=cmd, timeout=300)

        monkeypatch.setattr(fp.subprocess, "run", _fake_timeout)
        timeout_resp = client.post("/api/folders/pick")
        assert timeout_resp.status_code == 200
        assert timeout_resp.json() == {"cancelled": True}

        add_quoted = client.post("/api/folders/add", json={"folder": f'"{picked_dir}"'})
        assert add_quoted.status_code == 200
        assert add_quoted.json()["name"] == "我的照片相册"

        add_missing = client.post(
            "/api/folders/add", json={"folder": str(tmp_path / "nonexistent_dir_xyz")}
        )
        assert add_missing.status_code == 400

        home_html = client.get("/").text
        assert 'id="addFolderModal"' not in home_html

    srv._indexer = orig_idx


def test_coreml_device_selection_and_engine_routing(tmp_path: Path, monkeypatch) -> None:
    import onnxruntime as ort_real

    import app.face_analyzer as fa
    import app.npu_engine as ne
    import app.npu_telemetry as nt

    if sys.platform == "darwin":
        chip_real = ne.get_apple_chip_name()
        assert isinstance(chip_real, str) and len(chip_real.strip()) > 0
        assert "CPUExecutionProvider" in ort_real.get_available_providers()

    models_dir = tmp_path / "models"
    models_dir.mkdir(parents=True, exist_ok=True)
    for fname in (
        "vision_encoder.onnx",
        "text_encoder.onnx",
        "tokenizer.json",
        "face_det_yunet.onnx",
        "face_rec_arcface.onnx",
        "face_landmark_106.onnx",
    ):
        (models_dir / fname).write_bytes(b"stub")

    seen_providers: list[object] = []

    class FakeSessionOptions:
        def __init__(self) -> None:
            self.enable_mem_pattern = True
            self.log_severity_level = 0

    class FakeIO:
        def __init__(self, name: str) -> None:
            self.name = name

    class FakeInferenceSession:
        def __init__(self, path: str, sess_options=None, providers=None) -> None:
            seen_providers.append((Path(path).name, providers))
            self._is_text = "text_encoder" in path

        def get_inputs(self):
            return [FakeIO("input_ids" if self._is_text else "pixel_values")]

        def run(self, _outputs, _feeds):
            return [np.ones((1, 512), dtype=np.float32)]

    monkeypatch.setattr(ne, "MODELS_DIR", models_dir)
    monkeypatch.setattr(ne, "Tokenizer", type("Tok", (), {"from_file": lambda _p: _DummyTok()}))
    monkeypatch.setattr(ne, "get_apple_chip_name", lambda: "Apple M3 Pro")
    monkeypatch.setattr(
        nt, "find_driver_store_dir", lambda: (_ for _ in ()).throw(FileNotFoundError("no npu"))
    )
    monkeypatch.setattr(ort_real, "SessionOptions", FakeSessionOptions, raising=False)
    monkeypatch.setattr(ort_real, "InferenceSession", FakeInferenceSession, raising=False)
    monkeypatch.setattr(
        ort_real,
        "get_available_providers",
        lambda: ["CoreMLExecutionProvider", "CPUExecutionProvider"],
    )
    monkeypatch.delenv("PHOTO_GPU_PREF", raising=False)

    opts = ne.list_device_options(ort_real)
    assert [o["id"] for o in opts] == ["auto", "coreml", "cpu"]
    assert opts[1]["label"] == "Apple M3 Pro 硬件加速"

    eng = ne.NpuClipEngine()
    assert eng.accel_mode == "coreml"
    assert eng.accel_label == "Apple M3 Pro 硬件加速"
    assert eng.active_device_name == "Apple M3 Pro"
    assert any("CoreMLExecutionProvider" in str(p) for _, p in seen_providers)

    eng_cpu = ne.NpuClipEngine(device_pref="cpu")
    assert eng_cpu.accel_mode == "cpu_fallback"
    assert eng_cpu.active_device_name == "CPU"

    monkeypatch.setattr(fa.cv2.FaceDetectorYN, "create", lambda *_a, **_kw: object())
    face_calls: list[object] = []

    class FakeFaceSession:
        def __init__(self, _path: str, sess_options=None, providers=None) -> None:
            face_calls.append(providers)
            if providers and "CoreMLExecutionProvider" in str(providers[0]):
                raise RuntimeError("Simulated CoreML unsupported shape")

        def get_inputs(self):
            return [FakeIO("data")]

    monkeypatch.setattr(ort_real, "InferenceSession", FakeFaceSession, raising=False)
    analyzer = fa.FaceAnalyzer(models_dir=models_dir)
    assert analyzer.rec_sess is not None
    assert any("CoreMLExecutionProvider" in str(p) for p in face_calls)
    assert any(p == ["CPUExecutionProvider"] for p in face_calls)


def test_macos_finder_picker_and_reveal_in_finder(tmp_path: Path, monkeypatch) -> None:
    import app.folder_picker as fp
    import app.server as srv

    picked = tmp_path / "Pictures" / "Vacation"
    picked.mkdir(parents=True, exist_ok=True)
    calls: list[list[str]] = []

    def _fake_osascript(cmd, **_kwargs):
        calls.append(list(cmd))
        return subprocess.CompletedProcess(cmd, 0, stdout=f"{picked}/\n", stderr="")

    monkeypatch.setattr(fp, "_IS_WINDOWS", False)
    monkeypatch.setattr(fp, "_IS_DARWIN", True)
    monkeypatch.setattr(fp.subprocess, "run", _fake_osascript)

    chosen = fp.pick_folder_subprocess()
    assert chosen == str(picked)
    assert calls and calls[0][0] == "osascript"
    assert "System Events" in calls[0][2]
    assert "choose folder" in calls[0][2]

    monkeypatch.setattr(
        fp.subprocess,
        "run",
        lambda cmd, **_kwargs: subprocess.CompletedProcess(cmd, 0, stdout="\n", stderr=""),
    )
    assert fp.pick_folder_subprocess() is None

    def _fake_timeout(cmd, **_kwargs):
        raise subprocess.TimeoutExpired(cmd=cmd, timeout=300)

    monkeypatch.setattr(fp.subprocess, "run", _fake_timeout)
    assert fp.pick_folder_subprocess() is None

    popen_calls: list[list[str]] = []
    monkeypatch.setattr(
        srv.subprocess,
        "Popen",
        lambda cmd, **_kwargs: popen_calls.append(list(cmd)),
    )
    sample = picked / "IMG_0001.HEIC"
    sample.write_bytes(b"heic")

    monkeypatch.setattr(srv, "_PLATFORM", "darwin")
    srv._reveal_in_file_manager(sample)
    assert popen_calls[-1] == ["open", "-R", str(sample)]

    monkeypatch.setattr(srv, "_PLATFORM", "linux")
    srv._reveal_in_file_manager(sample)
    assert popen_calls[-1] == ["xdg-open", str(sample.parent)]


def test_heic_loading_and_jpeg_preview_transcode(tmp_path: Path) -> None:
    import pillow_heif

    pillow_heif.register_heif_opener()

    album = tmp_path / "iphone_photos"
    album.mkdir(parents=True, exist_ok=True)
    heic_path = album / "IMG_1001.HEIC"
    # Textured pixels ensure the compressed HEIC exceeds MIN_FILE_BYTES (4 KB) like real photos.
    rng = np.random.default_rng(7)
    arr = rng.integers(20, 235, size=(240, 320, 3), dtype=np.uint8)
    heif_file = pillow_heif.from_pillow(Image.fromarray(arr, mode="RGB"))
    heif_file.save(str(heic_path), quality=92)
    assert heic_path.stat().st_size >= 4096

    found = [p.name for p in scan_folder_images(album)]
    assert found == ["IMG_1001.HEIC"]

    img, meta = load_photo_and_meta(heic_path)
    assert img.mode == "RGB"
    assert img.size == (320, 240)
    assert meta["width"] == 320
    assert meta["height"] == 240

    jpeg_bytes = load_preview_jpeg_bytes(heic_path)
    assert jpeg_bytes[:2] == b"\xff\xd8"


def test_macos_command_launcher_uses_lf_and_valid_syntax() -> None:
    import shutil

    gitattributes = (ROOT_DIR / ".gitattributes").read_text(encoding="utf-8")
    assert "*.command text eol=lf" in gitattributes

    cmd_path = ROOT_DIR / "启动照片搜索.command"
    assert cmd_path.exists()
    raw = cmd_path.read_bytes()
    assert not raw.startswith(b"\xef\xbb\xbf"), "macOS .command launcher must not have UTF-8 BOM"
    assert b"\r" not in raw, "macOS .command launcher must use pure LF line endings"
    assert raw.startswith(b"#!/usr/bin/env bash\n")

    if sys.platform != "win32":
        bash_bin = shutil.which("bash")
        if bash_bin:
            res = subprocess.run([bash_bin, "-n", str(cmd_path)], capture_output=True, text=True)
            assert res.returncode == 0, f"bash -n failed: {res.stderr}"


def test_white_background_not_flagged_overexposed_and_migration(tmp_path: Path) -> None:
    from PIL import ImageDraw

    # White-background UI card/receipt with crisp dark ink should NOT be flagged overexposed
    white_card = Image.new("RGB", (480, 360), (255, 255, 255))
    draw = ImageDraw.Draw(white_card)
    draw.rectangle([40, 40, 440, 88], fill=(32, 41, 59))
    draw.rectangle([40, 120, 320, 146], fill=(15, 23, 42))
    draw.rectangle([40, 170, 260, 196], fill=(71, 85, 105))
    card_flaw = analyze_photo_quality(white_card, [])
    assert card_flaw is None or "overexposed" not in card_flaw["flaw_tags"]

    # Genuinely washed-out blown highlights (smooth blown ramp across bright regions) still flagged
    grad_x = np.linspace(175, 310, 480, dtype=np.float32).clip(0, 255)
    washed = np.tile(grad_x, (360, 1))
    washed_rgb = np.stack([washed, washed, washed], axis=-1).astype(np.uint8)
    washed_im = Image.fromarray(washed_rgb, mode="RGB")
    washed_flaw = analyze_photo_quality(washed_im, [])
    assert washed_flaw is not None and "overexposed" in washed_flaw["flaw_tags"]

    # Migration cleans legacy false-positive overexposed rows while preserving dismissed=1
    album = tmp_path / "shots"
    album.mkdir()
    p_card = album / "white_doc.png"
    p_washed = album / "washed_sky.jpg"
    p_dismissed = album / "ignored_doc.png"
    white_card.save(p_card, compress_level=0)
    washed_im.save(p_washed, quality=98)
    dismissed_card = white_card.copy()
    ImageDraw.Draw(dismissed_card).rectangle([40, 220, 220, 246], fill=(15, 23, 42))
    dismissed_card.save(p_dismissed, compress_level=0)

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_StubEngine(),
    )
    idx.sync_folders([album], analyze_photos=False, index_videos=False, index_ocr=False)
    rows_p = {p["filename"]: p["id"] for p in idx.browse(limit=20)}
    with idx._db_lock, idx._connect() as conn:
        for fn, dis in (("white_doc.png", 0), ("washed_sky.jpg", 0), ("ignored_doc.png", 1)):
            conn.execute(
                "INSERT OR REPLACE INTO photo_flaws "
                "(photo_id, flaw_type, flaw_tags, flaw_score, detail_label, dismissed) "
                "VALUES (?, 'overexposed', 'overexposed', 0.88, '高光过曝', ?)",
                (rows_p[fn], dis),
            )
        conn.execute("DELETE FROM meta WHERE key = 'quality_rules_version'")
        conn.commit()
    idx.reload_memory_index()

    fixed = idx.recheck_overexposed_flaws()
    assert fixed == 1
    remaining = {r["filename"] for r in idx.list_flaws()["results"]}
    assert "white_doc.png" not in remaining
    assert "washed_sky.jpg" in remaining
    assert idx.dismiss_flaw(rows_p["washed_sky.jpg"]) == 1


def test_pagination_offset_and_similar_groups(tmp_path: Path, monkeypatch) -> None:
    import app.server as srv

    album = tmp_path / "burst"
    album.mkdir()
    for k in range(5):
        (album / f"IMG_{k:04d}.jpg").write_bytes(
            _make_jpeg_bytes((190 + k * 2, 40, 40), (320, 240))
        )
    (album / "BLUE_0001.jpg").write_bytes(_make_jpeg_bytes((30, 50, 220), (320, 240)))

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_StubEngine(),
    )
    idx.sync_folders([album], analyze_photos=False, index_videos=False, index_ocr=False)

    page1 = idx.browse(limit=2, offset=0)
    page2 = idx.browse(limit=2, offset=2)
    assert len(page1) == 2 and len(page2) == 2
    assert {p["id"] for p in page1}.isdisjoint({p["id"] for p in page2})

    groups_res = idx.list_similar_groups(limit=10, offset=0)
    assert groups_res["total_groups"] >= 1
    first_grp = groups_res["groups"][0]
    assert first_grp["count"] >= 2
    assert first_grp["photos"][0]["recommended"] is True

    orig_idx = srv._indexer
    monkeypatch.setattr(srv, "_indexer", idx)
    try:
        with TestClient(app) as client:
            r1 = client.get("/api/search", params={"limit": 3, "offset": 0}).json()
            assert len(r1["results"]) == 3
            assert r1["has_more"] is True
            assert r1["total_in_scope"] == 6

            r2 = client.get("/api/search", params={"limit": 3, "offset": 3}).json()
            assert len(r2["results"]) == 3
            assert r2["has_more"] is False

            sg = client.get("/api/similar-groups").json()
            assert len(sg["groups"]) >= 1
            dis = client.post(
                "/api/similar-groups/dismiss", json={"group_key": first_grp["group_key"]}
            )
            assert dis.status_code == 200
            sg_after = client.get("/api/similar-groups").json()
            assert all(
                g["group_key"] != first_grp["group_key"] for g in sg_after["groups"]
            )
    finally:
        srv._indexer = orig_idx


def test_people_merge_persistence_and_co_occurrence_graph(
    tmp_path: Path, monkeypatch
) -> None:
    import app.server as srv

    album = tmp_path / "party"
    album.mkdir()
    for i in range(6):
        (album / f"party_{i}.jpg").write_bytes(
            _make_jpeg_bytes((145 + i * 6, 120, 100), (320, 240))
        )

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_StubEngine(),
    )
    idx.sync_folders([album], analyze_photos=False, index_videos=False, index_ocr=False)
    pids = [p["id"] for p in idx.browse(limit=10)]

    v_a1 = np.zeros(512, dtype=np.float32)
    v_a1[0] = 1.0
    v_a2 = np.zeros(512, dtype=np.float32)
    v_a2[0] = 0.46
    v_a2[1] = float(np.sqrt(1.0 - 0.46**2))
    v_b = np.zeros(512, dtype=np.float32)
    v_b[10] = 1.0

    with idx._db_lock, idx._connect() as conn:
        for pid in pids[:3]:
            conn.execute(
                "INSERT INTO photo_faces "
                "(photo_id, person_id, det_score, bbox_json, face_size_px, "
                "sharpness, is_blink, embedding) VALUES (?, NULL, 0.96, ?, 95.0, 55.0, 0, ?)",
                (pid, "[0.1,0.1,0.3,0.3]", v_a1.tobytes()),
            )
        for pid in pids[3:]:
            conn.execute(
                "INSERT INTO photo_faces "
                "(photo_id, person_id, det_score, bbox_json, face_size_px, "
                "sharpness, is_blink, embedding) VALUES (?, NULL, 0.95, ?, 92.0, 52.0, 0, ?)",
                (pid, "[0.2,0.1,0.4,0.3]", v_a2.tobytes()),
            )
        for pid in pids[1:5]:
            conn.execute(
                "INSERT INTO photo_faces "
                "(photo_id, person_id, det_score, bbox_json, face_size_px, "
                "sharpness, is_blink, embedding) VALUES (?, NULL, 0.94, ?, 90.0, 50.0, 0, ?)",
                (pid, "[0.5,0.1,0.7,0.3]", v_b.tobytes()),
            )
        conn.commit()

    idx.recluster_faces()
    people = idx.list_people()
    assert len(people) == 3

    suggestions = idx.suggest_similar_people(min_sim=0.45)
    assert len(suggestions) >= 1
    members = suggestions[0]["members"]
    assert len(members) >= 2
    assert len(members[0]["sample_photo_ids"]) >= 1

    # Merge the two similar Person A clusters into one named Person
    c1, c2 = members[0]["id"], members[1]["id"]
    merged = idx.merge_persons([c2], c1, new_name="小李")
    assert merged is not None and merged["display_name"] == "小李"
    assert len(idx.list_people()) == 2

    # Persisted merge survives re-clustering!
    idx.recluster_faces()
    names_after = {p["display_name"] for p in idx.list_people()}
    assert "小李" in names_after and len(idx.list_people()) == 2

    # Co-occurrence graph reflects all shared photos between 小李 and the other person
    graph = idx.get_people_graph(min_shared=1)
    assert len(graph["nodes"]) == 2
    assert len(graph["edges"]) == 1
    assert graph["edges"][0]["shared_photos"] >= 3

    orig_idx = srv._indexer
    monkeypatch.setattr(srv, "_indexer", idx)
    try:
        with TestClient(app) as client:
            edge = graph["edges"][0]
            co = client.get(
                "/api/people/co-photos",
                params={"person_a": edge["source"], "person_b": edge["target"]},
            ).json()
            assert co["total_in_scope"] == edge["shared_photos"]
    finally:
        srv._indexer = orig_idx


def test_windows_reveal_command_and_aperture_logo_copy(
    tmp_path: Path, monkeypatch
) -> None:
    import app.server as srv

    sample = tmp_path / "D_drive_sim" / "photo.jpg"
    sample.parent.mkdir(parents=True, exist_ok=True)
    sample.write_bytes(b"jpg")

    popen_cmds: list[object] = []
    monkeypatch.setattr(srv, "_PLATFORM", "win32")
    monkeypatch.setattr(srv, "_reveal_windows_native", lambda _p: False)
    monkeypatch.setattr(
        srv.subprocess,
        "Popen",
        lambda cmd, **_kw: popen_cmds.append(cmd),
    )
    srv._reveal_in_file_manager(sample)
    assert len(popen_cmds) == 1
    assert isinstance(popen_cmds[0], str)
    assert f'explorer.exe /select,"{sample.resolve()}"' == popen_cmds[0]

    html = (STATIC_DIR / "index.html").read_text(encoding="utf-8")
    js = (STATIC_DIR / "app.js").read_text(encoding="utf-8")
    assert '<circle cx="12" cy="12" r="9"' in html
    assert "忽略此提醒" in html
    assert "移除索引" in html
    assert "相似分组" in html
    assert "关系图谱" in html
    assert "折叠相似" in html
    assert "保留正常" not in html
    assert "保留正常" not in js


def test_search_and_browse_fold_similar_photos(tmp_path: Path, monkeypatch) -> None:
    import app.server as srv

    album = tmp_path / "trip"
    album.mkdir()
    for i, col in enumerate(((20, 40, 80), (22, 42, 82), (200, 120, 30))):
        img_bytes = _make_jpeg_bytes(col, (320 + i * 2, 240))
        (album / f"shot_{i}.jpg").write_bytes(img_bytes)

    q_vec = np.zeros(512, dtype=np.float32)
    q_vec[0] = 1.0
    v_dup = np.zeros(512, dtype=np.float32)
    v_dup[0] = 0.985
    v_dup[1] = float(np.sqrt(1.0 - 0.985**2))
    v_other = np.zeros(512, dtype=np.float32)
    v_other[20] = 1.0

    class _SeqEngine(_StubEngine):
        accel_mode = "cpu"

        def __init__(self) -> None:
            self.encode_calls = 0

        def close(self) -> None:
            return None

        def encode_image(self, _pil_img: Image.Image) -> tuple[np.ndarray, float]:
            self.encode_calls += 1
            if self.encode_calls == 1:
                return q_vec.copy(), 2.0
            if self.encode_calls == 2:
                return v_dup.copy(), 2.0
            return v_other.copy(), 2.0

        def encode_text(self, _text: str) -> np.ndarray:
            return q_vec.copy()

    eng = _SeqEngine()
    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=eng,
    )
    idx.sync_folders([album], analyze_photos=False, index_videos=False, index_ocr=False)

    assert idx.count_dedup_photos(fold_similar=False) == 3
    assert idx.count_dedup_photos(fold_similar=True) == 2
    assert len(idx.browse(limit=20, fold_similar=False)) == 3
    folded_browse = idx.browse(limit=20, fold_similar=True)
    assert len(folded_browse) == 2
    stacked = [item for item in folded_browse if item.get("similar_stack_count", 1) > 1]
    assert len(stacked) == 1
    assert stacked[0]["similar_stack_count"] == 2
    assert len(stacked[0]["similar_stack_items"]) == 2

    raw_search = idx.search_photos("sunset", eng, limit=20, fold_similar=False)
    folded_search = idx.search_photos("sunset", eng, limit=20, fold_similar=True)
    assert len(raw_search) >= 2
    assert any(it.get("similar_stack_count", 1) == 2 for it in folded_search)

    orig_idx = srv._indexer
    orig_eng = srv._engine
    monkeypatch.setattr(srv, "_indexer", idx)
    monkeypatch.setattr(srv, "_engine", eng)
    try:
        with TestClient(app) as client:
            res = client.get("/api/search", params={"q": "sunset", "fold_similar": "true"})
            assert res.status_code == 200
            payload = res.json()
            assert any(it.get("similar_stack_count", 1) == 2 for it in payload["results"])

            root_res = client.get("/")
            assert root_res.status_code == 200
            assert "no-store" in root_res.headers.get("cache-control", "").lower()
            assert "/static/styles.css?v=" in root_res.text
            assert "/static/i18n.js?v=" in root_res.text
            assert "/static/app.js?v=" in root_res.text

            static_res = client.get("/static/app.js")
            assert static_res.status_code == 200
            assert "no-cache" in static_res.headers.get("cache-control", "").lower()

            g_empty = client.get(
                "/api/people/graph", params={"folder": str(tmp_path / "other_album")}
            ).json()
            assert g_empty["edges"] == []
    finally:
        srv._indexer = orig_idx
        srv._engine = orig_eng


def test_favorites_tags_export_and_safe_trash(tmp_path: Path, monkeypatch) -> None:
    import app.server as srv

    album = tmp_path / "curation"
    album.mkdir()
    for i, col in enumerate(((210, 40, 40), (40, 210, 40), (40, 40, 210))):
        (album / f"pic_{i}.jpg").write_bytes(_make_jpeg_bytes(col, (320 + i * 4, 240)))

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_StubEngine(),
    )
    idx.sync_folders([album], analyze_photos=False, index_videos=False, index_ocr=False)
    items = idx.browse(limit=10)
    assert len(items) == 3
    p0, p1, p2 = items[0], items[1], items[2]

    orig_idx = srv._indexer
    monkeypatch.setattr(srv, "_indexer", idx)
    trashed_calls: list[Path] = []
    monkeypatch.setattr(srv, "move_to_trash", lambda path: trashed_calls.append(path))

    export_dir = tmp_path / "exported"
    try:
        with TestClient(app) as client:
            fav_res = client.post(
                "/api/photos/favorite", json={"photo_ids": [p0["id"], p1["id"]], "favorite": True}
            )
            assert fav_res.status_code == 200
            assert fav_res.json()["total_favorites"] == 2

            fav_list = client.get("/api/search", params={"favorites_only": "true"}).json()
            assert fav_list["total_in_scope"] == 2

            tag_res = client.post(
                "/api/photos/tags",
                json={"photo_ids": [p0["id"]], "add_tags": ["精选", "人像"]},
            )
            assert tag_res.status_code == 200
            assert {t["tag"] for t in tag_res.json()["tags"]} == {"精选", "人像"}

            by_tag = client.get("/api/search", params={"tag": "精选"}).json()
            assert len(by_tag["results"]) == 1
            assert by_tag["results"][0]["id"] == p0["id"]

            rm_tag = client.post(
                "/api/photos/tags", json={"photo_ids": [p0["id"]], "remove_tags": ["人像"]}
            )
            assert rm_tag.status_code == 200
            assert {t["tag"] for t in rm_tag.json()["tags"]} == {"精选"}

            # Export twice to confirm collision-safe naming
            exp1 = client.post(
                "/api/photos/export",
                json={"photo_ids": [p0["id"]], "dest_dir": str(export_dir)},
            )
            exp2 = client.post(
                "/api/photos/export",
                json={"photo_ids": [p0["id"]], "dest_dir": str(export_dir)},
            )
            assert exp1.status_code == 200 and exp1.json()["exported"] == 1
            assert exp2.status_code == 200 and exp2.json()["exported"] == 1
            assert len(list(export_dir.glob("*.jpg"))) == 2

            tr = client.post("/api/photos/trash", json={"photo_ids": [p2["id"]]})
            assert tr.status_code == 200
            assert tr.json()["trashed"] == 1
            assert len(trashed_calls) == 1
            assert idx.total_photos == 2
    finally:
        srv._indexer = orig_idx


def test_folder_watcher_debounce_and_model_packs_api(tmp_path: Path, monkeypatch) -> None:
    import app.server as srv
    from app.folder_watcher import FolderWatcher
    from app.model_manager import ModelManager

    watched_dir = tmp_path / "incoming"
    watched_dir.mkdir()
    triggered: list[list[str]] = []

    watcher = FolderWatcher(
        get_folders=lambda: [str(watched_dir)],
        is_busy=lambda: False,
        on_folders_changed=lambda dirs: triggered.append(dirs),
        interval_sec=0.05,
        enabled=True,
    )
    # Initial baseline tick records empty directory
    assert watcher.scan_once() == []

    # New image arrives -> tick 1 detects change (pending), tick 2 confirms stable -> triggers sync
    (watched_dir / "new_arrival.jpg").write_bytes(_make_jpeg_bytes((100, 150, 200), (320, 240)))
    assert watcher.scan_once() == []
    assert triggered == []
    assert watcher.scan_once() == [str(watched_dir)]
    assert len(triggered) == 1

    # Pause disables triggers
    watcher.set_enabled(False)
    (watched_dir / "second.jpg").write_bytes(_make_jpeg_bytes((120, 130, 140), (320, 240)))
    assert watcher.scan_once() == []

    # ModelManager isolated temp directory checks
    mdir = tmp_path / "models"
    mdir.mkdir()
    for fname in ("vision_encoder.onnx", "text_encoder.onnx", "tokenizer.json"):
        (mdir / fname).write_bytes(b"stub-model-data")
    mm = ModelManager(target_dir=mdir)
    assert mm.is_core_ready() is True
    packs = {p["id"]: p for p in mm.list_packs()}
    assert packs["core"]["installed"] is True
    assert packs["faces"]["installed"] is False
    assert packs["ocr"]["installed"] is False

    orig_mm = srv._model_manager
    orig_fw = srv._folder_watcher
    monkeypatch.setattr(srv, "_model_manager", mm)
    monkeypatch.setattr(srv, "_folder_watcher", watcher)
    try:
        with TestClient(app) as client:
            pk_res = client.get("/api/models/packs").json()
            by_id = {pack["id"]: pack for pack in pk_res["packs"]}
            assert set(by_id) == {"core", "faces", "ocr", "anime", "cutout"}
            assert by_id["anime"]["required"] is False
            assert by_id["anime"]["installed"] is False
            aw_res = client.post("/api/settings/auto-watch", json={"enabled": True})
            assert aw_res.status_code == 200
            assert aw_res.json()["enabled"] is True
    finally:
        srv._model_manager = orig_mm
        srv._folder_watcher = orig_fw


def test_post_index_faces_pack_backfill(tmp_path: Path) -> None:
    album = tmp_path / "portraits"
    album.mkdir()
    for i in range(2):
        img_bytes = _make_jpeg_bytes((150 + i * 10, 120, 100), (320, 240))
        (album / f"face_{i}.jpg").write_bytes(img_bytes)

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        faces_dir=tmp_path / "data" / "faces",
        engine=_StubEngine(),
        face_analyzer=None,
    )
    # Initial sync runs WITHOUT face_analyzer -> records faces_done = 0
    idx.sync_folders([album], analyze_photos=True, index_videos=False, index_ocr=False)
    assert idx.total_photos == 2
    assert idx.total_people == 0

    class _StubFaceAnalyzer:
        def detect_and_encode(self, _img: Image.Image) -> list[dict]:
            vec = np.zeros(512, dtype=np.float32)
            vec[3] = 1.0
            return [
                {
                    "det_score": 0.96,
                    "bbox_norm": [0.2, 0.2, 0.5, 0.5],
                    "face_size_px": 90.0,
                    "sharpness": 55.0,
                    "is_blink": False,
                    "embedding": vec,
                }
            ]

    # Attach face analyzer later (simulating optional Faces pack download)
    idx.face_analyzer = _StubFaceAnalyzer()
    analyzed = idx.analyze_pending_photos()
    assert analyzed == 2
    assert idx.total_people == 1
    # Running again now sees faces_done = 1 and does 0 redundant work
    assert idx.analyze_pending_photos() == 0


def test_localhost_csrf_and_origin_guard(tmp_path: Path, monkeypatch) -> None:
    import app.server as srv

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        engine=_StubEngine(),
    )
    orig_idx = srv._indexer
    monkeypatch.setattr(srv, "_indexer", idx)
    try:
        with TestClient(app) as client:
            r_bad_host = client.get("/api/status", headers={"Host": "evil.example:8765"})
            assert r_bad_host.status_code == 403

            r_bad_origin = client.post(
                "/api/settings/auto-watch",
                json={"enabled": True},
                headers={"Origin": "https://evil.example"},
            )
            assert r_bad_origin.status_code == 403

            r_cross_site = client.post(
                "/api/settings/auto-watch",
                json={"enabled": True},
                headers={"Sec-Fetch-Site": "cross-site"},
            )
            assert r_cross_site.status_code == 403

            r_ok = client.post(
                "/api/settings/auto-watch",
                json={"enabled": True},
                headers={
                    "Origin": "http://127.0.0.1:8765",
                    "Sec-Fetch-Site": "same-origin",
                },
            )
            assert r_ok.status_code == 200
    finally:
        srv._indexer = orig_idx


def test_paired_raw_trash_and_person_id_stability(tmp_path: Path, monkeypatch) -> None:
    import app.server as srv

    album = tmp_path / "shoot"
    album.mkdir()
    (album / "DSC0001.JPG").write_bytes(_make_jpeg_bytes((180, 90, 90), (320, 240)))
    (album / "DSC0001.ARW").write_bytes(b"fake-raw-bytes")
    (album / "DSC0002.JPG").write_bytes(_make_jpeg_bytes((90, 180, 90), (324, 240)))

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        faces_dir=tmp_path / "data" / "faces",
        engine=_StubEngine(),
    )
    idx.sync_folders([album], analyze_photos=False, index_videos=False, index_ocr=False)
    by_name = {p["filename"]: p["id"] for p in idx.browse(limit=10)}
    assert "DSC0001.JPG" in by_name and "DSC0002.JPG" in by_name

    vec = np.zeros(512, dtype=np.float32)
    vec[5] = 1.0
    with idx._db_lock, idx._connect() as conn:
        for pid in (by_name["DSC0001.JPG"], by_name["DSC0002.JPG"]):
            conn.execute(
                "INSERT INTO photo_faces "
                "(photo_id, person_id, det_score, bbox_json, face_size_px, "
                "sharpness, is_blink, embedding) VALUES (?, NULL, 0.96, ?, 90.0, 50.0, 0, ?)",
                (pid, "[0.2,0.2,0.4,0.4]", vec.tobytes()),
            )
        conn.commit()
    idx.recluster_faces()
    people_before = idx.list_people()
    assert len(people_before) == 1
    orig_person_id = people_before[0]["id"]

    orig_idx = srv._indexer
    monkeypatch.setattr(srv, "_indexer", idx)
    trashed_paths: list[Path] = []
    monkeypatch.setattr(srv, "move_to_trash", lambda p: trashed_paths.append(p))
    try:
        with TestClient(app) as client:
            res = client.post("/api/photos/trash", json={"photo_ids": [by_name["DSC0001.JPG"]]})
            assert res.status_code == 200
            payload = res.json()
            assert payload["trashed"] == 1
            assert payload["paired_trashed"] == 1
            trashed_names = {p.name for p in trashed_paths}
            assert trashed_names == {"DSC0001.JPG", "DSC0001.ARW"}

            people_after = idx.list_people()
            assert len(people_after) == 1
            assert people_after[0]["id"] == orig_person_id
            assert people_after[0]["photo_count"] == 1
    finally:
        srv._indexer = orig_idx


def test_folder_watcher_rename_and_skip_rules(tmp_path: Path) -> None:
    from app.folder_watcher import FolderWatcher, compute_folder_fingerprint

    root = tmp_path / "photos"
    root.mkdir()
    (root / "a.jpg").write_bytes(_make_jpeg_bytes((120, 120, 120), (320, 240)))
    # Ignored system/web/hidden folders & files
    (root / "$RECYCLE.BIN").mkdir()
    (root / "$RECYCLE.BIN" / "trash.jpg").write_bytes(b"x" * 200)
    (root / "page_files").mkdir()
    (root / "page_files" / "icon.jpg").write_bytes(b"x" * 200)
    (root / ".hidden.jpg").write_bytes(b"x" * 200)

    fp1 = compute_folder_fingerprint(root)
    assert fp1[0] == 1

    triggered: list[list[str]] = []
    watcher = FolderWatcher(
        get_folders=lambda: [str(root)],
        is_busy=lambda: False,
        on_folders_changed=lambda dirs: triggered.append(dirs),
        interval_sec=0.05,
        enabled=True,
    )
    assert watcher.scan_once() == []

    # Pure rename (same size, same mtime, same count) must still change fingerprint
    (root / "a.jpg").rename(root / "b.jpg")
    fp2 = compute_folder_fingerprint(root)
    assert fp2[0] == 1 and fp2 != fp1
    assert watcher.scan_once() == []
    assert watcher.scan_once() == [str(root)]
    assert len(triggered) == 1


def test_model_manager_rejects_html_error_page_and_handles_readonly(
    tmp_path: Path, monkeypatch
) -> None:
    import pytest

    from app.model_manager import ModelManager

    class _FakeHtmlResp:
        headers = {"Content-Type": "text/html; charset=utf-8", "Content-Length": "20000"}

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return False

        def read(self, _n: int = -1) -> bytes:
            return b"<!DOCTYPE html><html><body>Not Found</body></html>" * 500

    monkeypatch.setattr(
        "app.model_manager.urllib.request.urlopen", lambda *_a, **_kw: _FakeHtmlResp()
    )
    dest = tmp_path / "dl.onnx"
    with pytest.raises(RuntimeError):
        ModelManager._stream_download(["https://example.invalid/model.onnx"], dest, lambda _p: None)
    assert not dest.exists()

    mdir = tmp_path / "ro_models"
    mdir.mkdir()
    for fname in ("ocr_det_v4.onnx", "ocr_rec_v4.onnx"):
        (mdir / fname).write_bytes(b"stub")
    mm = ModelManager(target_dir=mdir)

    def _raise_perm(*_a, **_kw):
        raise PermissionError("locked")

    monkeypatch.setattr(Path, "unlink", _raise_perm)
    with pytest.raises(ValueError):
        mm.remove_pack("ocr")


def test_multi_person_similar_group_and_batch_reject(tmp_path: Path, monkeypatch) -> None:
    import app.server as srv

    album = tmp_path / "group_merge"
    album.mkdir()
    for i in range(6):
        img_bytes = _make_jpeg_bytes((110 + i * 8, 130, 150), (320, 240))
        (album / f"g_{i}.jpg").write_bytes(img_bytes)

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "photos.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        faces_dir=tmp_path / "data" / "faces",
        engine=_StubEngine(),
    )
    idx.sync_folders([album], analyze_photos=False, index_videos=False, index_ocr=False)
    pids = [p["id"] for p in idx.browse(limit=10)]

    # 3 distinct clusters that are all moderately similar (~0.48) to anchor -> grouped into ONE
    v0 = np.zeros(512, dtype=np.float32)
    v0[0] = 1.0
    v1 = np.zeros(512, dtype=np.float32)
    v1[0] = 0.48
    v1[1] = float(np.sqrt(1.0 - 0.48**2))
    v2 = np.zeros(512, dtype=np.float32)
    v2[0] = 0.47
    v2[2] = float(np.sqrt(1.0 - 0.47**2))

    with idx._db_lock, idx._connect() as conn:
        for pid, vec in (
            (pids[0], v0),
            (pids[1], v0),
            (pids[2], v1),
            (pids[3], v1),
            (pids[4], v2),
            (pids[5], v2),
        ):
            conn.execute(
                "INSERT INTO photo_faces "
                "(photo_id, person_id, det_score, bbox_json, face_size_px, "
                "sharpness, is_blink, embedding) VALUES (?, NULL, 0.95, ?, 90.0, 50.0, 0, ?)",
                (pid, "[0.2,0.2,0.4,0.4]", vec.tobytes()),
            )
        conn.commit()

    idx.recluster_faces()
    assert len(idx.list_people()) == 3

    groups = idx.suggest_similar_people(min_sim=0.42)
    assert len(groups) == 1
    assert len(groups[0]["members"]) == 3
    for m in groups[0]["members"]:
        assert len(m["sample_photo_ids"]) == 2

    member_ids = [m["id"] for m in groups[0]["members"]]
    orig_idx = srv._indexer
    monkeypatch.setattr(srv, "_indexer", idx)
    try:
        with TestClient(app) as client:
            rej = client.post("/api/people/reject-merge", json={"person_ids": member_ids})
            assert rej.status_code == 200
            assert rej.json()["rejected"] is True
            assert rej.json()["pairs"] == 3

            after = client.get("/api/people/similar").json()
            assert after["suggestions"] == []
    finally:
        srv._indexer = orig_idx













def test_reindex_reports_queue_running_and_completion(monkeypatch, tmp_path):
    import app.server as srv

    engine = _StubEngine()
    idx = PhotoIndexer(
        db_path=tmp_path / "photos.db", thumbs_dir=tmp_path / "thumbs", engine=engine
    )
    tasks = []
    monkeypatch.setattr(srv, "_index_jobs", dict.fromkeys(srv._index_jobs, 0) | {"error": None})
    monkeypatch.setattr(srv, "_submit_bg_task", lambda fn, *args: tasks.append((fn, args)))
    monkeypatch.setattr(srv, "_require_core_models", lambda: None)
    monkeypatch.setattr(srv, "get_indexer", lambda: idx)
    monkeypatch.setattr(srv, "get_engine", lambda: engine)
    monkeypatch.setattr(srv, "get_face_analyzer", lambda: None)
    monkeypatch.setattr(srv, "_persist_npu_counter", lambda: None)

    def sync_fails(folders):
        assert folders is None
        assert srv._index_status(idx)["running"] is True
        assert srv.api_reindex()["status"] == "already_queued"
        raise RuntimeError("index test failure")

    monkeypatch.setattr(idx, "sync_folders", sync_fails)
    assert srv.api_reindex()["status"] == "queued"
    assert srv.api_reindex()["status"] == "already_queued"
    assert srv._index_status(idx)["queued"] == 1
    assert len(tasks) == 1
    fn, args = tasks.pop()
    fn(*args)
    status = srv._index_status(idx)
    assert (status["queued"], status["running"], status["revision"], status["error"]) == (
        0, False, 1, "index test failure"
    )

    monkeypatch.setattr(idx, "sync_folders", lambda folders: None)
    assert srv.api_reindex()["status"] == "queued"
    fn, args = tasks.pop()
    fn(*args)
    status = srv._index_status(idx)
    assert (status["queued"], status["running"], status["revision"], status["error"]) == (
        0, False, 2, None
    )
