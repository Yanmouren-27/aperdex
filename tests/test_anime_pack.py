from __future__ import annotations

import io
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from app.anime_tagger import AnimeQuery, AnimeTagger
from app.indexer import PhotoIndexer
from app.model_manager import ModelManager


def test_query_aliases_and_character_names():
    tags = ("blue_hair", "cat_ears", "power_(chainsaw_man)")
    assert AnimeQuery("蓝发猫耳").boost(tags) > AnimeQuery("蓝发").boost(tags) > 0
    assert AnimeQuery("蓝发校服").boost(tags) == 0
    assert AnimeQuery("cat ears").boost(tags) > 0
    assert AnimeQuery("power chainsaw man").boost(tags) > 0
    assert AnimeQuery("chair").boost(tags) == 0


def test_anime_model_input_bgr_and_white_transparency():
    img = Image.new("RGBA", (12, 6), (255, 0, 0, 255))
    img.putpixel((0, 0), (0, 0, 0, 0))
    x = AnimeTagger.prepare_image(img, 12)
    assert x.shape == (1, 12, 12, 3)
    assert x.dtype == np.float32 and x.flags.c_contiguous
    assert x[0, 3, 0].tolist() == [255, 255, 255]
    assert x[0, 3, 6].tolist() == [0, 0, 255]
    assert x[0, 0, 5].tolist() == [255, 255, 255]


class FixedEngine:
    def encode_query(self, text):
        return np.array([1.0, 0.0], dtype=np.float32)


class FakeTagger:
    def __init__(self):
        self.calls = 0
        self.closed = False

    def predict(self, image):
        self.calls += 1
        return ("blue_hair", "cat_ears") if image.getpixel((0, 0))[2] == 255 else ()

    def close(self):
        self.closed = True


def add_photo(index, folder, name, color, embedding):
    path = folder / name
    Image.new("RGB", (90, 90), color).save(path)
    stat = path.stat()
    with index._db_lock, index._connect() as conn:
        cur = conn.execute(
            """INSERT INTO photos (path, folder, album_name, filename, ext, mtime_ns, size_bytes,
                                    width, height, taken_at, embedding)
               VALUES (?, ?, ?, ?, '.png', ?, ?, 90, 90, '2026-01-01', ?)""",
            (str(path), str(folder), "Album", name, stat.st_mtime_ns, stat.st_size,
             np.asarray(embedding, dtype=np.float32).tobytes()),
        )
    return cur.lastrowid


def test_install_backfill_restart_stale_retag_and_unload(tmp_path):
    db = tmp_path / "photos.db"
    idx = PhotoIndexer(db, tmp_path / "thumbs")
    anime = add_photo(idx, tmp_path, "a.png", "blue", (0.8, 0.6))
    photo = add_photo(idx, tmp_path, "b.png", "red", (1.0, 0.0))
    idx.reload_memory_index()
    engine = FixedEngine()
    def search():
        return [row["id"] for row in idx.search_photos("蓝发猫耳", engine)]

    assert search()[0] == photo
    model = FakeTagger()
    idx.set_anime_analyzer(model)
    assert idx.analyze_pending_anime() == 2
    assert model.calls == 2
    assert search()[0] == anime
    assert idx.analyze_pending_anime() == 0
    assert model.calls == 2
    idx.set_anime_analyzer(None)
    assert model.closed and search()[0] == photo

    idx = PhotoIndexer(db, tmp_path / "thumbs")
    model = FakeTagger()
    idx.set_anime_analyzer(model)
    assert search()[0] == anime
    with idx._db_lock, idx._connect() as conn:
        path = Path(conn.execute("SELECT path FROM photos WHERE id=?", (anime,)).fetchone()[0])
        Image.new("RGB", (90, 90), "red").save(path)
        conn.execute("UPDATE photos SET mtime_ns=? WHERE id=?", (path.stat().st_mtime_ns, anime))
    idx.reload_memory_index()
    assert search()[0] == photo
    assert idx.analyze_pending_anime() == 1 and model.calls == 1
    assert search()[0] == photo


def test_checksummed_download_does_not_activate_incorrect_payload(tmp_path, monkeypatch):
    class Response(io.BytesIO):
        headers = {}

    monkeypatch.setattr("urllib.request.urlopen", lambda *args, **kwargs: Response(b"wrong"))
    target = tmp_path / "file.onnx"
    with pytest.raises(RuntimeError, match="checksum"):
        ModelManager._stream_download(
            ["https://example.com/file"], target, lambda fraction: None,
            expected_size=5, expected_sha256="0" * 64,
        )
    assert not target.exists()
    assert not list(tmp_path.iterdir())
