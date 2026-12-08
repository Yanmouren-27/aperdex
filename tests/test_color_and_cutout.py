from __future__ import annotations

import io
from pathlib import Path

import numpy as np
from fastapi.testclient import TestClient
from PIL import Image

from app.color_palette import color_match_score, extract_palette
from app.cutout_engine import CutoutEngine
from app.indexer import PhotoIndexer


def _add_solid_photo(
    idx: PhotoIndexer, folder: Path, name: str, rgb: tuple[int, int, int]
) -> int:
    path = folder / name
    img = Image.new("RGB", (80, 60), rgb)
    img.save(path, format="JPEG")
    stat = path.stat()
    emb = np.array([1.0, 0.0, 0.0, 0.0], dtype=np.float32).tobytes()
    with idx._db_lock, idx._connect() as conn:
        cur = conn.execute(
            """INSERT INTO photos (path, folder, album_name, filename, ext, mtime_ns, size_bytes,
                                    width, height, taken_at, embedding)
               VALUES (?, ?, 'Album', ?, '.jpg', ?, ?, 80, 60, '2026-05-01 12:00:00', ?)""",
            (str(path), str(folder), name, stat.st_mtime_ns, stat.st_size, emb),
        )
        conn.commit()
    return int(cur.lastrowid)


def test_color_palette_extraction_and_search_api(tmp_path: Path, monkeypatch):
    import app.server as srv

    red_pal = extract_palette(Image.new("RGB", (40, 40), (200, 60, 60)), k=5)
    blue_pal = extract_palette(Image.new("RGB", (40, 40), (45, 100, 185)), k=5)
    assert color_match_score("#c84b4b", red_pal) > 0.6
    assert color_match_score("#c84b4b", blue_pal) == 0.0
    assert color_match_score("#3568a8", blue_pal) > 0.6

    idx = PhotoIndexer(tmp_path / "photos.db", tmp_path / "thumbs")
    p_red = _add_solid_photo(idx, tmp_path, "red.jpg", (200, 60, 60))
    p_blue = _add_solid_photo(idx, tmp_path, "blue.jpg", (45, 100, 185))
    idx.reload_memory_index()
    assert idx.backfill_pending_colors() == 2

    monkeypatch.setattr(srv, "_indexer", idx)
    client = TestClient(srv.app)
    res_blue = client.get("/api/search?color=%233568a8")
    assert res_blue.status_code == 200
    items = res_blue.json()["results"]
    assert [p["id"] for p in items] == [p_blue]
    assert len(items[0]["palette"]) >= 1

    res_red = client.get("/api/search?color=%23c84b4b")
    assert [p["id"] for p in res_red.json()["results"]] == [p_red]


def test_cutout_tensor_mask_and_endpoints(tmp_path: Path, monkeypatch):
    import app.server as srv

    img = Image.new("RGB", (64, 48), (120, 180, 90))
    t32 = CutoutEngine.prepare_tensor(img, 32, as_fp16=False)
    t16 = CutoutEngine.prepare_tensor(img, 32, as_fp16=True)
    assert t32.shape == (1, 3, 32, 32) and t32.dtype == np.float32
    assert t16.shape == (1, 3, 32, 32) and t16.dtype == np.float16

    logits = np.full((1, 1, 16, 16), -8.0, dtype=np.float32)
    logits[:, :, 4:12, 4:12] = 8.0
    png_bytes = CutoutEngine.apply_mask_to_png(img, logits)
    out_im = Image.open(io.BytesIO(png_bytes))
    assert out_im.mode == "RGBA" and out_im.size == (64, 48)
    assert out_im.getpixel((0, 0))[3] < 10
    assert out_im.getpixel((32, 24))[3] > 245

    idx = PhotoIndexer(tmp_path / "photos.db", tmp_path / "thumbs")
    pid = _add_solid_photo(idx, tmp_path, "cat.jpg", (180, 140, 100))
    idx.reload_memory_index()

    monkeypatch.setattr(srv, "_indexer", idx)
    monkeypatch.setattr(srv, "DATA_DIR", tmp_path / "data")
    monkeypatch.setattr(srv, "_cutout_engine", None)
    client = TestClient(srv.app)

    class _NoCutoutMM:
        def cutout_engine(self):
            return None

    monkeypatch.setattr(srv, "get_model_manager", lambda: _NoCutoutMM())
    r_missing = client.post(f"/api/photos/{pid}/cutout")
    assert r_missing.status_code == 409
    assert r_missing.json()["detail"] == "cutout_pack_missing"

    class _StubCutout:
        def remove_background(self, image: Image.Image) -> bytes:
            return CutoutEngine.apply_mask_to_png(image, logits)

    monkeypatch.setattr(srv, "_cutout_engine", _StubCutout())
    r_ok = client.post(f"/api/photos/{pid}/cutout")
    assert r_ok.status_code == 200
    assert r_ok.headers["content-type"] == "image/png"

    r_save = client.post(f"/api/photos/{pid}/cutout/save")
    assert r_save.status_code == 200
    saved = Path(r_save.json()["path"])
    assert saved.is_file() and saved.name == "cat_cutout.png"
    r_save2 = client.post(f"/api/photos/{pid}/cutout/save")
    assert Path(r_save2.json()["path"]).name == "cat_cutout_2.png"
