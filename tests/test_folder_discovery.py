from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from app.folder_discovery import FolderDiscoverer, _aggregate_file_lines, build_recommendations
from app.indexer import PhotoIndexer


def _touch_photos(directory: Path, count: int, ext: str = ".jpg") -> None:
    directory.mkdir(parents=True, exist_ok=True)
    for i in range(count):
        (directory / f"img_{i}{ext}").write_bytes(b"\xff\xd8\xff\xd9")


def test_folder_discovery_ranks_by_count_skips_noise_and_marks_indexed(tmp_path: Path):
    trips = tmp_path / "Trips"
    portraits = tmp_path / "Portraits"
    noise = tmp_path / "node_modules" / "pkg"
    cache = tmp_path / "Cache" / "imgs"

    _touch_photos(trips, 12)
    _touch_photos(portraits, 7)
    _touch_photos(noise, 50)
    _touch_photos(cache, 40)

    discoverer = FolderDiscoverer(roots=[tmp_path], enable_external_index=False)
    res = discoverer.discover(indexed_folders=[str(trips)], limit=5)

    assert res["source"] == "scan"
    names = [f["name"] for f in res["folders"]]
    assert "pkg" not in names
    assert "imgs" not in names
    # Unadded folder comes first, already-added folder is marked and placed after.
    assert names[:2] == ["Portraits", "Trips"]
    assert res["folders"][0]["already_added"] is False
    assert res["folders"][0]["count"] == 7
    assert res["folders"][1]["already_added"] is True
    assert res["folders"][1]["count"] == 12


def test_aggregate_everything_lines_filters_noise_paths():
    lines = [
        r"D:\Photos\Kyoto\a.jpg",
        r"D:\Photos\Kyoto\b.arw",
        r"D:\Photos\Kyoto\c.mp4",
        r"C:\Users\me\AppData\Local\Temp\x.png",
        r"D:\Code\proj\node_modules\foo\icon.png",
        r"D:\Photos\Single\one.jpg",
    ]
    photos, videos = _aggregate_file_lines(lines)
    recs = build_recommendations(photos, videos, limit=5, min_count=2)
    assert len(recs) == 2
    assert recs[0]["name"] == "Kyoto"
    assert recs[0]["photo_count"] == 2
    assert recs[0]["video_count"] == 1
    assert recs[0]["count"] == 3

    posix_lines = [
        "/Users/me/Photos/Kyoto/a.jpg",
        "/Users/me/Photos/Kyoto/b.mp4",
        "/Users/me/Library/Caches/foo/x.png",
    ]
    p_photos, p_videos = _aggregate_file_lines(posix_lines)
    p_recs = build_recommendations(p_photos, p_videos, limit=5, min_count=2)
    assert len(p_recs) == 1
    assert p_recs[0]["name"] == "Kyoto"
    assert p_recs[0]["count"] == 2


def test_discover_and_batch_add_api(tmp_path: Path, monkeypatch):
    import app.server as srv

    a = tmp_path / "AlbumA"
    b = tmp_path / "AlbumB"
    _touch_photos(a, 6)
    _touch_photos(b, 8)

    idx = PhotoIndexer(tmp_path / "photos.db", tmp_path / "thumbs")
    discoverer = FolderDiscoverer(roots=[tmp_path], enable_external_index=False)
    queued: list[list[str]] = []

    monkeypatch.setattr(srv, "_indexer", idx)
    monkeypatch.setattr(srv, "_folder_discoverer", discoverer)
    monkeypatch.setattr(srv, "_require_core_models", lambda: None)
    monkeypatch.setattr(
        srv, "_queue_index_sync", lambda folders, **_kw: queued.append(folders) or True
    )

    client = TestClient(srv.app)
    r = client.get("/api/folders/discover?refresh=1")
    assert r.status_code == 200
    data = r.json()
    assert [f["name"] for f in data["folders"][:2]] == ["AlbumB", "AlbumA"]

    r_add = client.post("/api/folders/add-batch", json={"folders": [str(a), str(b)]})
    assert r_add.status_code == 200
    assert r_add.json()["count"] == 2
    assert len(queued) == 1 and len(queued[0]) == 2

    r_after = client.get("/api/folders/discover")
    assert r_after.status_code == 200
    assert all(f["already_added"] for f in r_after.json()["folders"])
