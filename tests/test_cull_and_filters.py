from __future__ import annotations

from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from app.indexer import PhotoIndexer


def _insert_photo(
    idx: PhotoIndexer,
    folder: Path,
    name: str,
    *,
    width: int,
    height: int,
    taken_at: str,
    ext: str = ".jpg",
    size_bytes: int = 1024,
) -> int:
    path = folder / name
    Image.new("RGB", (max(8, width // 40), max(8, height // 40)), (80, 120, 160)).save(
        path, format="JPEG"
    )
    stat = path.stat()
    emb = np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32).tobytes()
    with idx._db_lock, idx._connect() as conn:
        cur = conn.execute(
            """INSERT INTO photos (path, folder, album_name, filename, ext, mtime_ns, size_bytes,
                                    width, height, taken_at, embedding)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                str(path),
                str(folder),
                "Album",
                name,
                ext,
                stat.st_mtime_ns,
                size_bytes,
                width,
                height,
                taken_at,
                emb,
            ),
        )
        conn.commit()
    return int(cur.lastrowid)


def test_combined_filters_timeline_culling_and_indexing_controls(tmp_path: Path, monkeypatch):
    import app.server as srv

    idx = PhotoIndexer(tmp_path / "photos.db", tmp_path / "thumbs")
    p_land_raw = _insert_photo(
        idx, tmp_path, "shot_a.arw", width=4000, height=2600,
        taken_at="2026-04-12 10:00:00", ext=".arw", size_bytes=20_000_000,
    )
    p_port_jpg = _insert_photo(
        idx, tmp_path, "shot_b.jpg", width=2000, height=3000,
        taken_at="2026-03-08 15:30:00", ext=".jpg", size_bytes=3_500_000,
    )
    p_sq_jpg = _insert_photo(
        idx, tmp_path, "shot_c.jpg", width=2000, height=2000,
        taken_at="2025-11-20 09:00:00", ext=".jpg", size_bytes=2_000_000,
    )
    idx.reload_memory_index()

    monkeypatch.setattr(srv, "_indexer", idx)
    client = TestClient(srv.app)

    # Combined filters
    r_raw = client.get("/api/search?orientation=landscape&file_kind=raw")
    assert r_raw.status_code == 200
    assert [p["id"] for p in r_raw.json()["results"]] == [p_land_raw]

    r_port = client.get("/api/search?orientation=portrait&ym=2026-03")
    assert r_port.status_code == 200
    assert [p["id"] for p in r_port.json()["results"]] == [p_port_jpg]

    r_sq = client.get("/api/search?orientation=square&ym=2025")
    assert r_sq.status_code == 200
    assert [p["id"] for p in r_sq.json()["results"]] == [p_sq_jpg]

    # Timeline months
    r_tl = client.get("/api/timeline")
    assert r_tl.status_code == 200
    assert [m["ym"] for m in r_tl.json()["months"]] == ["2026-04", "2026-03", "2025-11"]

    # Indexing pause & low-power toggle
    r_ctl = client.post("/api/indexing/control", json={"paused": True, "low_power": True})
    assert r_ctl.status_code == 200
    assert r_ctl.json()["paused"] is True
    assert r_ctl.json()["low_power"] is True
    assert idx.get_meta("index_low_power") == "1"
    client.post("/api/indexing/control", json={"paused": False, "low_power": False})

    # Culling marks: rate + reject + summary + trash rejected
    r_star = client.post(f"/api/photos/{p_land_raw}/cull", json={"rating": 4})
    assert r_star.status_code == 200
    assert r_star.json()["rating"] == 4 and r_star.json()["rejected"] is False

    r_rej = client.post(f"/api/photos/{p_port_jpg}/cull", json={"rejected": True})
    assert r_rej.status_code == 200
    assert r_rej.json()["rejected"] is True
    assert r_rej.json()["rejected_summary"]["count"] == 1
    assert r_rej.json()["rejected_summary"]["total_bytes"] == 3_500_000

    assert [p["id"] for p in client.get("/api/search?cull=rated").json()["results"]] == [p_land_raw]
    assert [p["id"] for p in client.get("/api/search?cull=rejected").json()["results"]] == [
        p_port_jpg
    ]

    trashed_paths: list[Path] = []
    monkeypatch.setattr(srv, "move_to_trash", lambda p: trashed_paths.append(Path(p)))
    r_clean = client.post("/api/photos/rejected/trash")
    assert r_clean.status_code == 200
    assert r_clean.json()["trashed"] == 1
    assert r_clean.json()["freed_bytes"] == 3_500_000
    assert r_clean.json()["rejected_summary"]["count"] == 0
    assert len(trashed_paths) == 1
    assert idx.get_photo(p_port_jpg) is None
