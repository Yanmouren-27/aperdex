"""Tests for persona-driven overhaul: Collections, Screenshots/OCR, Person search, and Privacy."""

from __future__ import annotations

import io
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

import app.server as srv
from app.indexer import PhotoIndexer, _paginate_search_results


class _StubEngine:
    accel_mode = "cpu"
    accel_label = "CPU"
    active_device_name = "StubCPU"
    device_pref = "auto"
    npu_cores = 0
    avg_image_ms = 5.0
    dml_device_id = None

    class _Telemetry:
        def snapshot(self) -> dict[str, object]:
            return {
                "device_name": "StubCPU",
                "app_context_active": False,
                "app_npu_submissions": 0,
                "total_device_submissions": 0,
                "npu_memory_mb": 0.0,
                "npu_driver_ok": False,
            }

    telemetry = _Telemetry()

    def get_benchmark_state(self) -> dict[str, object]:
        return {"running": False, "progress": 0.0, "processed": 0}

    def get_device_options(self) -> list[dict[str, object]]:
        return []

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
        return vec, 3.0

    def encode_text(self, text: str) -> np.ndarray:
        vec = np.zeros(16, dtype=np.float32)
        vec[0] = 1.0
        return vec


def _make_image_bytes(
    color: tuple[int, int, int], fmt: str = "JPEG", size: tuple[int, int] = (240, 160)
) -> bytes:
    rng = np.random.default_rng(7)
    noise = rng.integers(-16, 17, size=(size[1], size[0], 3), dtype=np.int16)
    base = np.array(color, dtype=np.int16).reshape(1, 1, 3)
    arr = np.clip(base + noise, 0, 255).astype(np.uint8)
    buf = io.BytesIO()
    Image.fromarray(arr, mode="RGB").save(buf, format=fmt)
    return buf.getvalue()


def _make_seeded_indexer(tmp_path: Path) -> tuple[PhotoIndexer, list[int]]:
    album = tmp_path / "album"
    album.mkdir()
    (album / "DSC0001.JPG").write_bytes(_make_image_bytes((220, 80, 60), "JPEG"))
    (album / "Screenshot_2026_05_01.png").write_bytes(_make_image_bytes((40, 110, 210), "PNG"))
    (album / "receipt_hotel.jpg").write_bytes(_make_image_bytes((230, 225, 220), "JPEG"))

    idx = PhotoIndexer(
        db_path=tmp_path / "data" / "test.db",
        thumbs_dir=tmp_path / "data" / "thumbs",
        faces_dir=tmp_path / "data" / "faces",
        video_thumbs_dir=tmp_path / "data" / "vthumbs",
        engine=_StubEngine(),
    )
    idx.sync_folders([album])

    # Seed OCR text on receipt_hotel.jpg and a face cluster on DSC0001.JPG
    photos = idx.browse(limit=20)
    by_name = {p["filename"]: p["id"] for p in photos}
    receipt_id = by_name["receipt_hotel.jpg"]
    camera_id = by_name["DSC0001.JPG"]
    ss_id = by_name["Screenshot_2026_05_01.png"]

    with idx._db_lock, idx._connect() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO photo_ocr (photo_id, mtime_ns, ocr_text) VALUES (?, 1, ?)",
            (receipt_id, "北京希尔顿酒店 增值税电子普通发票 金额 880.00元 订单号 ORD-20260501"),
        )
        emb = np.ones(16, dtype=np.float32)
        emb /= np.linalg.norm(emb)
        conn.execute(
            "INSERT INTO persons (id, name, cover_face_id, photo_count, rep_embedding) "
            "VALUES (1, '测试人物', 101, 1, ?)",
            (emb.tobytes(),),
        )
        conn.execute(
            "INSERT INTO photo_faces "
            "(id, photo_id, person_id, det_score, bbox_json, face_size_px, sharpness, embedding) "
            "VALUES (101, ?, 1, 0.99, '[0,0,50,50]', 50.0, 100.0, ?)",
            (camera_id, emb.tobytes()),
        )
        conn.commit()
    (idx.faces_dir / "101.webp").write_bytes(b"RIFFfakewebp")
    idx.reload_memory_index()
    return idx, [camera_id, ss_id, receipt_id]


def test_collections_screenshots_person_filter_and_privacy(tmp_path: Path, monkeypatch) -> None:
    idx, (camera_id, ss_id, receipt_id) = _make_seeded_indexer(tmp_path)
    stub = _StubEngine()
    monkeypatch.setattr(srv, "get_indexer", lambda: idx)
    monkeypatch.setattr(srv, "get_engine", lambda: stub)
    monkeypatch.setattr(srv, "_engine", stub)
    monkeypatch.setattr(srv, "_require_core_models", lambda: None)

    client = TestClient(srv.app)

    # 1. Status exposes total_screenshots and collections
    st = client.get("/api/status").json()
    assert st["total_photos"] == 3
    assert st["total_screenshots"] == 2  # Screenshot PNG + OCR-rich receipt
    assert st["total_collections"] == 0

    # 2. asset_kind filtering separates real photos vs screenshots/docs
    ss_res = client.get("/api/search", params={"asset_kind": "screenshots"}).json()
    ss_ids = {p["id"] for p in ss_res["results"]}
    assert ss_ids == {ss_id, receipt_id}
    assert ss_res["total_in_scope"] == 2

    ph_res = client.get("/api/search", params={"asset_kind": "photos"}).json()
    ph_ids = {p["id"] for p in ph_res["results"]}
    assert ph_ids == {camera_id}

    # 3. Lightbox meta returns full OCR text and is_screenshot flag
    meta = client.get(f"/api/photo/{receipt_id}/meta").json()
    assert "ORD-20260501" in meta["ocr_text"]
    assert meta["is_screenshot"] is True

    # 4. Collections CRUD + collection_id filter in /api/search
    created = client.post(
        "/api/collections",
        json={"name": "京都灵感板", "photo_ids": [camera_id, ss_id]},
    ).json()
    cid = created["collection"]["id"]
    assert created["collection"]["photo_count"] == 2

    col_search = client.get("/api/search", params={"collection_id": cid}).json()
    assert {p["id"] for p in col_search["results"]} == {camera_id, ss_id}

    renamed = client.patch(f"/api/collections/{cid}", json={"name": "东京建筑灵感"}).json()
    assert renamed["collection"]["name"] == "东京建筑灵感"

    added = client.post(f"/api/collections/{cid}/photos", json={"photo_ids": [receipt_id]}).json()
    assert added["collection"]["photo_count"] == 3

    removed = client.post(
        f"/api/collections/{cid}/photos/remove", json={"photo_ids": [ss_id]}
    ).json()
    assert removed["collection"]["photo_count"] == 2

    deleted = client.delete(f"/api/collections/{cid}").json()
    assert deleted["deleted"] is True
    assert client.get("/api/collections").json()["collections"] == []

    # 5. Unified search person_id filter (browse + text search)
    per_browse = client.get("/api/search", params={"person_id": 1}).json()
    assert [p["id"] for p in per_browse["results"]] == [camera_id]

    per_search = client.get("/api/search", params={"q": "海边", "person_id": 1}).json()
    assert [p["id"] for p in per_search["results"]] == [camera_id]

    # 6. Privacy summary & one-click clear-faces (photos untouched!)
    priv = client.get("/api/privacy/summary").json()
    assert priv["offline_only"] is True
    assert priv["total_people"] == 1
    assert priv["total_photos"] == 3

    cleared = client.post("/api/privacy/clear-faces").json()
    assert cleared["cleared_faces"] == 1
    assert cleared["cleared_people"] == 1
    assert cleared["total_people"] == 0
    assert not (idx.faces_dir / "101.webp").exists()
    assert idx.total_photos == 3


def test_corrupt_nan_embeddings_detected_and_repaired(tmp_path: Path) -> None:
    idx, (camera_id, ss_id, _receipt_id) = _make_seeded_indexer(tmp_path)
    assert idx.has_corrupt_embeddings() is False

    # Poison one photo embedding with NaN values to simulate a driver/NPU glitch
    nan_blob = np.full(16, np.nan, dtype=np.float32).tobytes()
    with idx._db_lock, idx._connect() as conn:
        conn.execute("UPDATE photos SET embedding = ? WHERE id = ?", (nan_blob, camera_id))
        conn.commit()
    idx.reload_memory_index()
    assert idx.has_corrupt_embeddings() is True

    # Automatic repair restores finite normalized embeddings from thumbnail/original
    res = idx.repair_corrupt_embeddings(_StubEngine())
    assert res["repaired_photos"] == 1
    assert idx.has_corrupt_embeddings() is False

    # Also verify sync_folders does not skip a row whose embedding is NaN
    with idx._db_lock, idx._connect() as conn:
        conn.execute("UPDATE photos SET embedding = ? WHERE id = ?", (nan_blob, ss_id))
        conn.commit()
    idx.reload_memory_index()
    assert idx.has_corrupt_embeddings() is True
    idx.sync_folders()
    assert idx.has_corrupt_embeddings() is False


def test_people_and_search_confidence_tiering(tmp_path: Path, monkeypatch) -> None:
    import app.server as srv

    idx, (camera_id, ss_id, receipt_id) = _make_seeded_indexer(tmp_path)
    # Seed 3 people:
    # - person 1: 3 photos (unnamed) -> high confidence
    # - person 2: 2 photos (named "Alice") -> high confidence
    # - person 3: 2 photos (unnamed) -> low confidence
    with idx._db_lock, idx._connect() as conn:
        conn.execute("DELETE FROM persons")
        rep_blob = np.ones(16, dtype=np.float32).tobytes()
        for pid, name, cnt in ((101, "", 3), (102, "Alice", 2), (103, "", 2)):
            conn.execute(
                """
                INSERT INTO persons (id, name, cover_face_id, photo_count, rep_embedding)
                VALUES (?, ?, ?, ?, ?)
                """,
                (pid, name, pid * 10, cnt, rep_blob),
            )
        conn.commit()
    idx.reload_memory_index()

    monkeypatch.setattr(srv, "get_indexer", lambda: idx)
    monkeypatch.setattr(srv, "get_engine", lambda: _StubEngine())
    with TestClient(srv.app) as client:
        res = client.get("/api/people")
        assert res.status_code == 200
        body = res.json()
        assert body["high_confidence_count"] == 2
        assert body["low_confidence_count"] == 1
        by_id = {p["id"]: p for p in body["people"]}
        assert by_id[101]["confidence"] == "high"
        assert by_id[102]["confidence"] == "high"
        assert by_id[103]["confidence"] == "low"

        # Mock search_photos returning mixed high + low confidence results
        def _fake_search(*_args, **kwargs):
            hits = [
                {"id": camera_id, "match_pct": 88, "confidence": "high"},
                {"id": ss_id, "match_pct": 52, "confidence": "low"},
                {"id": receipt_id, "match_pct": 48, "confidence": "low"},
            ]
            return _paginate_search_results(
                hits,
                offset=kwargs.get("offset", 0),
                limit=kwargs.get("limit", len(hits)),
                confidence=kwargs.get("confidence"),
                with_tier_counts=kwargs.get("with_tier_counts", False),
            )

        monkeypatch.setattr(idx, "search_photos", _fake_search)

        hi_only = client.get("/api/search", params={"q": "night", "include_low_confidence": "0"})
        assert hi_only.status_code == 200
        hi_body = hi_only.json()
        assert [r["id"] for r in hi_body["results"]] == [camera_id]
        assert hi_body["low_confidence_count"] == 2

        full_res = client.get("/api/search", params={"q": "night", "include_low_confidence": "1"})
        assert full_res.status_code == 200
        full_body = full_res.json()
        assert len(full_body["results"]) == 3
        assert full_body["low_confidence_count"] == 0

        lo_only = client.get(
            "/api/search",
            params={"q": "night", "include_low_confidence": "0", "only_low_confidence": "1"},
        )
        assert lo_only.status_code == 200
        lo_body = lo_only.json()
        assert [r["id"] for r in lo_body["results"]] == [ss_id, receipt_id]
        assert lo_body["low_confidence_count"] == 2

        # When ALL matches are low-confidence, include_low_confidence=0 returns 0 primary items
        # and keeps all low-confidence items folded behind low_confidence_count.
        def _fake_all_low(*_args, **kwargs):
            hits = [
                {"id": ss_id, "match_pct": 61, "confidence": "low"},
                {"id": receipt_id, "match_pct": 57, "confidence": "low"},
            ]
            return _paginate_search_results(
                hits,
                offset=kwargs.get("offset", 0),
                limit=kwargs.get("limit", len(hits)),
                confidence=kwargs.get("confidence"),
                with_tier_counts=kwargs.get("with_tier_counts", False),
            )

        monkeypatch.setattr(idx, "search_photos", _fake_all_low)
        zero_hi = client.get("/api/search", params={"q": "building", "include_low_confidence": "0"})
        assert zero_hi.status_code == 200
        zero_body = zero_hi.json()
        assert zero_body["results"] == []
        assert zero_body["low_confidence_count"] == 2


def test_search_confidence_pagination_keeps_all_tiered_results(
    tmp_path: Path, monkeypatch
) -> None:
    idx, _photo_ids = _make_seeded_indexer(tmp_path)
    stub = _StubEngine()
    monkeypatch.setattr(srv, "get_indexer", lambda: idx)
    monkeypatch.setattr(srv, "get_engine", lambda: stub)
    monkeypatch.setattr(srv, "_require_core_models", lambda: None)

    ranked = [
        {"id": photo_id, "confidence": "low" if photo_id % 2 else "high"}
        for photo_id in range(1, 301)
    ]

    def _fake_search(*_args, **kwargs):
        return _paginate_search_results(
            ranked,
            offset=kwargs["offset"],
            limit=kwargs["limit"],
            confidence=kwargs["confidence"],
            with_tier_counts=kwargs["with_tier_counts"],
        )

    monkeypatch.setattr(idx, "search_photos", _fake_search)

    with TestClient(srv.app) as client:
        high = client.get(
            "/api/search",
            params={"q": "night", "include_low_confidence": "0", "limit": 60},
        )
        assert high.status_code == 200
        assert high.json()["low_confidence_count"] == 150
        assert high.json()["total_in_scope"] == 150

        first = client.get(
            "/api/search",
            params={
                "q": "night",
                "include_low_confidence": "0",
                "only_low_confidence": "1",
                "limit": 120,
                "offset": 0,
            },
        )
        second = client.get(
            "/api/search",
            params={
                "q": "night",
                "include_low_confidence": "0",
                "only_low_confidence": "1",
                "limit": 120,
                "offset": 120,
            },
        )

    first_body = first.json()
    second_body = second.json()
    assert first.status_code == second.status_code == 200
    assert len(first_body["results"]) == 120
    assert first_body["has_more"] is True
    assert first_body["total_in_scope"] == first_body["low_confidence_count"] == 150
    assert len(second_body["results"]) == 30
    assert second_body["has_more"] is False
    all_ids = [item["id"] for item in first_body["results"] + second_body["results"]]
    assert all_ids == list(range(1, 301, 2))

    def _fake_videos(*_args, **kwargs):
        return _paginate_search_results(
            ranked,
            offset=kwargs["offset"],
            limit=kwargs["limit"],
            confidence=kwargs["confidence"],
            with_tier_counts=kwargs["with_tier_counts"],
        )

    monkeypatch.setattr(idx, "search_videos", _fake_videos)
    with TestClient(srv.app) as client:
        video_page = client.get(
            "/api/videos/search",
            params={
                "q": "night",
                "include_low_confidence": "0",
                "only_low_confidence": "1",
                "limit": 120,
                "offset": 120,
            },
        )
    video_body = video_page.json()
    assert video_page.status_code == 200
    assert len(video_body["results"]) == 30
    assert video_body["total_in_scope"] == video_body["low_confidence_count"] == 150
    assert video_body["has_more"] is False

    def _fake_person_photos(*_args, **kwargs):
        return _paginate_search_results(
            ranked,
            offset=kwargs["offset"],
            limit=kwargs["limit"],
            confidence=kwargs["confidence"],
            with_tier_counts=kwargs["with_tier_counts"],
        )

    monkeypatch.setattr(idx, "person_photos", _fake_person_photos)
    with TestClient(srv.app) as client:
        person_page = client.get(
            "/api/people/1/photos",
            params={
                "q": "night",
                "include_low_confidence": "0",
                "only_low_confidence": "1",
                "limit": 120,
                "offset": 120,
            },
        )
    person_body = person_page.json()
    assert person_page.status_code == 200
    assert len(person_body["results"]) == 30
    assert person_body["total_in_scope"] == person_body["low_confidence_count"] == 150
    assert person_body["has_more"] is False


