"""Incremental SQLite + in-memory semantic photo, face, flaw, and video indexer."""

from __future__ import annotations

import hashlib
import json
import os
import random
import re
import sqlite3
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

import numpy as np
from PIL import Image

from app.anime_tagger import ANIME_INDEX_VERSION, AnimeQuery, AnimeTagger, parse_stored_tags
from app.color_palette import (
    PALETTE_VERSION,
    color_match_score,
    extract_palette,
    normalize_hex,
    parse_palette,
    serialize_palette,
)
from app.face_analyzer import cluster_face_embeddings, save_face_avatar
from app.npu_engine import preprocess_image
from app.quality_analyzer import QUALITY_RULES_VERSION, analyze_photo_quality
from app.raw_utils import RAW_IMAGE_EXTS, STANDARD_IMAGE_EXTS, load_photo_and_meta
from app.search_query import ParsedQuery, parse_search_query
from app.video_utils import extract_video_keyframes, scan_folder_videos

MIN_FILE_BYTES = 4096
MIN_DIMENSION_PX = 80
THUMB_MAX_EDGE = 480
_COPY_SUFFIX_RE = re.compile(r"\(\d+\)$")



_MATMUL_CHUNK_ROWS = 32768


def _resolve_index_dtype(total_count: int) -> np.dtype:
    """Select float16 vs float32 embedding matrix storage (auto -> float16 at >=50k items)."""
    pref = os.environ.get("APERDEX_INDEX_DTYPE", "auto").strip().lower()
    if pref in ("fp16", "float16", "half"):
        return np.dtype(np.float16)
    if pref in ("fp32", "float32", "full"):
        return np.dtype(np.float32)
    return np.dtype(np.float16) if total_count >= 50_000 else np.dtype(np.float32)


def _matmul_embeddings_chunked(
    matrix: np.ndarray, q_vec: np.ndarray, chunk_rows: int = _MATMUL_CHUNK_ROWS
) -> np.ndarray:
    """Compute matrix @ q_vec in float32 blocks without allocating a full-matrix float32 copy."""
    n = int(matrix.shape[0])
    if n == 0:
        return np.empty((0,), dtype=np.float32)
    q32 = np.nan_to_num(
        np.asarray(q_vec, dtype=np.float32).ravel(), nan=0.0, posinf=0.0, neginf=0.0
    )
    if matrix.dtype == np.float32 and n <= chunk_rows:
        return np.nan_to_num(matrix @ q32, nan=-1.0, posinf=1.0, neginf=-1.0)
    out = np.empty((n,), dtype=np.float32)
    for start in range(0, n, chunk_rows):
        end = min(start + chunk_rows, n)
        block = matrix[start:end]
        if block.dtype != np.float32:
            block = block.astype(np.float32, copy=False)
        out[start:end] = np.nan_to_num(block @ q32, nan=-1.0, posinf=1.0, neginf=-1.0)
    return out


def _encode_query_vec(engine: Any, text: str) -> np.ndarray:
    fn = getattr(engine, "encode_query", None)
    vec = fn(text) if callable(fn) else engine.encode_text(text)
    arr = np.asarray(vec, dtype=np.float32).ravel()
    norm = float(np.linalg.norm(arr))
    return (arr / norm) if norm > 0 else arr


def _extract_ym(taken_at: str) -> tuple[Optional[int], Optional[int]]:
    s = str(taken_at or "").strip()
    if len(s) >= 4 and s[:4].isdigit():
        year = int(s[:4])
        month = (
            int(s[5:7]) if len(s) >= 7 and s[4] in "-/." and s[5:7].isdigit() else None
        )
        if month is not None and not (1 <= month <= 12):
            month = None
        return year, month
    return None, None


def _matches_time(taken_at: str, parsed: ParsedQuery, *, use_season: bool) -> bool:
    year, month = _extract_ym(taken_at)
    if parsed.years and (year is None or year not in parsed.years):
        return False
    if parsed.months and (month is None or month not in parsed.months):
        return False
    if (
        use_season
        and parsed.season_months
        and (month is None or month not in parsed.season_months)
    ):
        return False
    return True


def _lexical_boost(item: dict[str, Any], parsed: ParsedQuery) -> tuple[float, bool]:
    """Score filename, camera code, extension, and folder/album hits."""
    if not parsed.exact_code_terms and not parsed.lexical_terms:
        return 0.0, False

    fname = str(item.get("filename") or "").lower()
    stem = fname.rsplit(".", 1)[0] if "." in fname else fname
    ext = str(item.get("ext") or "").lower()
    folder_low = str(item.get("folder") or "").lower()
    album_low = str(item.get("album_name") or "").lower()
    path_low = str(item.get("path") or "").lower()

    code_boost = 0.0
    exact_hit = False
    for code in parsed.exact_code_terms:
        if code.startswith("."):
            if ext == code:
                code_boost += 0.25
        elif code == "raw":
            if ext in RAW_IMAGE_EXTS:
                code_boost += 0.25
        elif code == fname or code == stem or code in fname:
            code_boost += 0.40
            exact_hit = True

    loc_zh_low = str(item.get("location_zh") or "").lower()
    loc_en_low = str(item.get("location_en") or "").lower()
    loc_tok_low = str(item.get("location_tokens") or "").lower()
    gear_low = f"{item.get('camera') or ''} {item.get('lens') or ''}".lower().strip()

    text_boost = 0.0
    loc_boost = 0.0
    gear_boost = 0.0
    for term in parsed.lexical_terms:
        low = term.lower()
        if low in fname or low in album_low or low in folder_low or low in path_low:
            text_boost += 0.06
        if gear_low and len(low) >= 2 and low in gear_low:
            gear_boost += 0.18
            exact_hit = True
        if loc_zh_low or loc_en_low or loc_tok_low:
            if low == loc_zh_low or low == loc_en_low or low in loc_tok_low.split():
                loc_boost += 0.24
                exact_hit = True
            elif (loc_zh_low and low in loc_zh_low) or (loc_en_low and low in loc_en_low):
                loc_boost += 0.18

    return (
        code_boost + min(0.14, text_boost) + min(0.30, loc_boost) + min(0.28, gear_boost),
        exact_hit,
    )


def _compute_adaptive_cutoff(
    sub_scores: np.ndarray, emb_dim: int, *, min_pool: int = 20
) -> tuple[float, float, float, bool]:
    """Compute distribution-aware noise threshold for high-dim semantic spaces."""
    if emb_dim < 128 or len(sub_scores) < min_pool:
        return -1.0, 0.0, 1.0, False
    median = float(np.median(sub_scores))
    std = max(float(np.std(sub_scores)), 0.008)
    top_score = float(sub_scores.max())
    if top_score < 0.37 and top_score < median + 1.8 * std:
        return top_score + 1.0, median, std, True
    floor = 0.398 if len(sub_scores) >= 200 else 0.34
    cutoff = max(floor, median + 1.5 * std, top_score - 0.055)
    return cutoff, median, std, False


def _compute_high_confidence_cutoff(
    sub_scores: np.ndarray,
    emb_dim: int,
    median: float,
    std: float,
    *,
    min_pool: int = 20,
) -> float:
    """Tighter threshold for primary high-confidence hits; lower hits live behind 'Show more'."""
    if emb_dim < 128 or len(sub_scores) < min_pool:
        return -1.0
    top_score = float(sub_scores.max())
    hi_floor = 0.422 if len(sub_scores) >= 200 else 0.375
    return max(hi_floor, median + 2.2 * std, top_score - 0.032)


def _paginate_search_results(
    results: list[dict[str, Any]],
    *,
    offset: int,
    limit: int,
    confidence: Optional[str] = None,
    with_tier_counts: bool = False,
) -> list[dict[str, Any]] | dict[str, Any]:
    high_count = sum(1 for item in results if item.get("confidence", "high") == "high")
    low_count = len(results) - high_count
    filtered = (
        [item for item in results if item.get("confidence", "high") == confidence]
        if confidence in ("high", "low")
        else results
    )
    start = max(0, int(offset))
    page = filtered[start : start + limit]
    if not with_tier_counts:
        return page
    return {
        "results": page,
        "total_in_scope": len(filtered),
        "has_more": (start + len(page)) < len(filtered),
        "high_confidence_count": high_count,
        "low_confidence_count": low_count,
    }


def _calibrated_match_pct(
    score: float,
    median: float,
    std: float,
    adaptive: bool,
    *,
    exact_hit: bool = False,
    lex_boost: float = 0.0,
) -> int:
    if not np.isfinite(score):
        return 1
    if not np.isfinite(median):
        median = 0.0
    if not np.isfinite(std):
        std = 0.01
    if exact_hit:
        return max(96, min(99, int(round(96 + min(3.0, max(0.0, (score - 0.25) * 10.0))))))
    if not adaptive:
        return max(1, min(99, int(round(((score - 0.24) / 0.28) * 100))))
    z = (score - median) / max(std, 0.008)
    z_pct = 40.0 + (z - 1.5) * 16.0
    raw_pct = ((score - 0.35) / 0.12) * 100.0
    blended = 0.45 * z_pct + 0.55 * raw_pct + min(18.0, lex_boost * 100.0)
    if not np.isfinite(blended):
        return 1
    return max(1, min(99, int(round(blended))))


def _ocr_boost(ocr_text: str, parsed: ParsedQuery) -> tuple[float, bool]:
    """Match recognized photo OCR text against full query phrase, codes, and keywords."""
    if not ocr_text:
        return 0.0, False
    norm_ocr = " ".join(ocr_text.lower().split())
    compact_ocr = norm_ocr.replace(" ", "")

    sem_phrase = " ".join(parsed.semantic_text.lower().split())
    if len(sem_phrase) >= 2 and (
        sem_phrase in norm_ocr or sem_phrase.replace(" ", "") in compact_ocr
    ):
        return 0.38, True

    for code in parsed.exact_code_terms:
        if not code.startswith(".") and code != "raw" and code in compact_ocr:
            return 0.38, True

    hits = 0
    for term in parsed.lexical_terms:
        low = term.lower()
        if low in norm_ocr or low.replace(" ", "") in compact_ocr:
            hits += 1
    if hits > 0:
        return min(0.30, hits * 0.14), False
    return 0.0, False

SKIP_DIR_NAMES = frozenset(
    {
        "$recycle.bin",
        "system volume information",
        "appdata",
        "node_modules",
        "__pycache__",
        "__macosx",
        ".git",
        ".venv",
    }
)


def normalize_dir_path(folder: str | Path) -> str:
    return str(Path(folder).resolve())


def normalize_file_path(path: str | Path) -> str:
    return str(Path(path).resolve())


def scan_folder_images(folder: str | Path) -> list[Path]:
    """Collect valid unique photo files under folder, skipping ._ files & JPG+ARW duplicates."""
    root_path = Path(folder)
    if not root_path.exists() or not root_path.is_dir():
        return []

    collected: list[Path] = []
    for cur_root, dirs, files in os.walk(root_path):
        dirs[:] = sorted(
            d
            for d in dirs
            if not d.startswith(".")
            and not d.startswith("$")
            and d.lower() not in SKIP_DIR_NAMES
            and not d.lower().endswith("_files")
        )

        # Within each directory, prefer standard raster photos over twin Sony .ARW files.
        standard_stems: set[str] = set()
        candidates: list[Path] = []
        for fn in sorted(files):
            if fn.startswith("._") or fn.startswith("."):
                continue
            ext = Path(fn).suffix.lower()
            if ext in STANDARD_IMAGE_EXTS:
                standard_stems.add(Path(fn).stem.lower())
                candidates.append(Path(cur_root) / fn)
            elif ext in RAW_IMAGE_EXTS:
                candidates.append(Path(cur_root) / fn)

        for p in candidates:
            ext = p.suffix.lower()
            if ext in RAW_IMAGE_EXTS and p.stem.lower() in standard_stems:
                continue
            try:
                if p.stat().st_size < MIN_FILE_BYTES:
                    continue
            except OSError:
                continue
            collected.append(p)
    return collected


def _save_webp_thumb(dest_path: Path, img: Image.Image) -> None:
    if max(img.size) > THUMB_MAX_EDGE:
        thumb = img.copy()
        thumb.thumbnail((THUMB_MAX_EDGE, THUMB_MAX_EDGE), Image.Resampling.BILINEAR)
    else:
        thumb = img
    dest_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dest_path.with_suffix(".tmp.webp")
    thumb.save(tmp_path, format="WEBP", quality=82, method=2)
    tmp_path.replace(dest_path)


class PhotoIndexer:
    """Manages SQLite persistence, WebP thumbnails, vector search, faces, flaws, and videos."""

    def __init__(
        self,
        db_path: Path,
        thumbs_dir: Path,
        engine: Optional[Any] = None,
        faces_dir: Optional[Path] = None,
        video_thumbs_dir: Optional[Path] = None,
        face_analyzer: Optional[Any] = None,
        ocr_analyzer: Optional[Any] = None,
    ) -> None:
        self.db_path = Path(db_path)
        self.thumbs_dir = Path(thumbs_dir)
        self.faces_dir = Path(faces_dir) if faces_dir else self.thumbs_dir.parent / "faces"
        self.video_thumbs_dir = (
            Path(video_thumbs_dir)
            if video_thumbs_dir
            else self.thumbs_dir.parent / "video_thumbs"
        )
        self.engine = engine
        self.face_analyzer = face_analyzer
        self.ocr_analyzer = ocr_analyzer
        self._anime_analyzer: Optional[AnimeTagger] = None
        self._anime_lock = threading.Lock()
        self._anime_running = False
        self._anime_status: dict[str, Any] = {}
        self._anime_tags: dict[int, tuple[int, dict[str, float]]] = {}
        self._anime_tag_emb_lock = threading.Lock()
        self._anime_tag_emb_cache: dict[str, np.ndarray] = {}
        self._anime_tag_emb_dim = 0

        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.thumbs_dir.mkdir(parents=True, exist_ok=True)
        self.faces_dir.mkdir(parents=True, exist_ok=True)
        self.video_thumbs_dir.mkdir(parents=True, exist_ok=True)

        self._db_lock = threading.Lock()
        self._index_lock = threading.Lock()
        self._mem_lock = threading.RLock()
        self._progress_lock = threading.Lock()

        self._photos: list[dict[str, Any]] = []
        self._id_to_idx: dict[int, int] = {}
        self._dedup_sigs: list[tuple[int, int, int, bytes]] = []
        self._emb_matrix: np.ndarray = np.empty((0, 0), dtype=np.float32)
        self._avg_image_ms: float = 0.0

        self._persons: list[dict[str, Any]] = []
        self._person_by_id: dict[int, dict[str, Any]] = {}
        self._person_to_photo_ids: dict[int, set[int]] = {}
        self._photo_to_people: dict[int, list[dict[str, Any]]] = {}
        self._photo_to_flaw: dict[int, dict[str, Any]] = {}
        self._photo_to_ocr: dict[int, str] = {}

        self._videos: list[dict[str, Any]] = []
        self._video_by_id: dict[int, dict[str, Any]] = {}
        self._video_dedup_sigs: list[tuple[int, int, int, float]] = []
        self._video_frames: list[dict[str, Any]] = []
        self._video_id_to_frame_indices: dict[int, list[int]] = {}
        self._video_emb_matrix: np.ndarray = np.empty((0, 0), dtype=np.float32)
        self._similar_groups_cache: Optional[list[dict[str, Any]]] = None
        self._similar_cluster_by_photo_id: dict[int, int] = {}
        self._similar_clusters_built: bool = False
        self._dismissed_similar_groups: set[str] = set()
        self._favorite_photo_ids: set[int] = set()
        self._photo_ratings: dict[int, int] = {}
        self._rejected_photo_ids: set[int] = set()
        self._photo_colors: dict[int, tuple[tuple[str, float], ...]] = {}
        self._color_backfill_lock = threading.Lock()
        self._color_backfill_running = False
        self._photo_exif: dict[int, dict[str, str]] = {}
        self._exif_backfill_lock = threading.Lock()
        self._exif_backfill_running = False
        self._collections: list[dict[str, Any]] = []
        self._collection_photo_ids: dict[int, set[int]] = {}
        self._photo_to_collections: dict[int, list[int]] = {}
        self._photo_to_tags: dict[int, list[str]] = {}
        self._tag_to_photo_ids: dict[str, set[int]] = {}
        self._sync_active: bool = False
        self._pause_event = threading.Event()
        self._pause_event.set()
        self._low_power: bool = False

        self._progress: dict[str, Any] = {
            "indexing": False,
            "paused": False,
            "low_power": False,
            "current_album": "",
            "processed": 0,
            "total": 0,
            "speed_per_sec": 0.0,
            "eta_seconds": 0,
            "last_error": None,
        }

        self._init_db()
        self._low_power = self.get_meta("index_low_power", "0") == "1"
        with self._progress_lock:
            self._progress["low_power"] = self._low_power
        self.reload_memory_index()
        self.recheck_overexposed_flaws()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path, check_same_thread=False, timeout=30.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        conn.execute("PRAGMA temp_store=MEMORY;")
        conn.execute("PRAGMA cache_size=-32000;")
        conn.execute("PRAGMA mmap_size=268435456;")
        return conn

    def _init_db(self) -> None:
        with self._db_lock, self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS folders (
                    path TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    added_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS photos (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    path TEXT NOT NULL UNIQUE,
                    folder TEXT NOT NULL,
                    album_name TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    ext TEXT NOT NULL,
                    mtime_ns INTEGER NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    width INTEGER NOT NULL,
                    height INTEGER NOT NULL,
                    taken_at TEXT NOT NULL,
                    embedding BLOB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_photos_folder ON photos(folder);
                CREATE INDEX IF NOT EXISTS idx_photos_taken ON photos(taken_at DESC);
                CREATE TABLE IF NOT EXISTS meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS photo_anime (
                    photo_id INTEGER PRIMARY KEY,
                    mtime_ns INTEGER NOT NULL,
                    version INTEGER NOT NULL,
                    tags TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS photo_analysis_state (
                    photo_id INTEGER PRIMARY KEY,
                    mtime_ns INTEGER NOT NULL,
                    faces_done INTEGER NOT NULL DEFAULT 1
                );
                CREATE TABLE IF NOT EXISTS photo_faces (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    photo_id INTEGER NOT NULL,
                    person_id INTEGER,
                    det_score REAL NOT NULL,
                    bbox_json TEXT NOT NULL,
                    face_size_px REAL NOT NULL,
                    sharpness REAL NOT NULL,
                    is_blink INTEGER NOT NULL DEFAULT 0,
                    embedding BLOB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_faces_photo ON photo_faces(photo_id);
                CREATE INDEX IF NOT EXISTS idx_faces_person ON photo_faces(person_id);
                CREATE TABLE IF NOT EXISTS persons (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL DEFAULT '',
                    cover_face_id INTEGER NOT NULL,
                    photo_count INTEGER NOT NULL DEFAULT 0,
                    rep_embedding BLOB NOT NULL
                );
                CREATE TABLE IF NOT EXISTS person_names (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    rep_embedding BLOB NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS photo_flaws (
                    photo_id INTEGER PRIMARY KEY,
                    flaw_type TEXT NOT NULL,
                    flaw_tags TEXT NOT NULL,
                    flaw_score REAL NOT NULL,
                    detail_label TEXT NOT NULL,
                    dismissed INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS videos (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    path TEXT NOT NULL UNIQUE,
                    folder TEXT NOT NULL,
                    album_name TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    ext TEXT NOT NULL,
                    mtime_ns INTEGER NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    width INTEGER NOT NULL,
                    height INTEGER NOT NULL,
                    duration_sec REAL NOT NULL,
                    taken_at TEXT NOT NULL,
                    cover_frame_id INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_videos_folder ON videos(folder);
                CREATE INDEX IF NOT EXISTS idx_videos_taken ON videos(taken_at DESC);
                CREATE TABLE IF NOT EXISTS video_frames (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    video_id INTEGER NOT NULL,
                    frame_index INTEGER NOT NULL,
                    timestamp_sec REAL NOT NULL,
                    embedding BLOB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_vframes_video ON video_frames(video_id);
                CREATE TABLE IF NOT EXISTS photo_ocr (
                    photo_id INTEGER PRIMARY KEY,
                    mtime_ns INTEGER NOT NULL,
                    ocr_text TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS person_merges (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    rep_a BLOB NOT NULL,
                    rep_b BLOB NOT NULL,
                    target_name TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS person_splits (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    rep_a BLOB NOT NULL,
                    rep_b BLOB NOT NULL,
                    created_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS dismissed_similar_groups (
                    group_key TEXT PRIMARY KEY,
                    dismissed_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS photo_favorites (
                    photo_id INTEGER PRIMARY KEY,
                    created_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS photo_cull (
                    photo_id INTEGER PRIMARY KEY,
                    rating INTEGER NOT NULL DEFAULT 0,
                    rejected INTEGER NOT NULL DEFAULT 0,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS photo_colors (
                    photo_id INTEGER PRIMARY KEY,
                    mtime_ns INTEGER NOT NULL,
                    version INTEGER NOT NULL,
                    palette_json TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS photo_exif (
                    photo_id INTEGER PRIMARY KEY,
                    mtime_ns INTEGER NOT NULL,
                    camera TEXT NOT NULL DEFAULT '',
                    lens TEXT NOT NULL DEFAULT '',
                    exposure TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS collections (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS collection_items (
                    collection_id INTEGER NOT NULL,
                    photo_id INTEGER NOT NULL,
                    added_at INTEGER NOT NULL,
                    PRIMARY KEY (collection_id, photo_id)
                );
                CREATE INDEX IF NOT EXISTS idx_collection_items_photo
                    ON collection_items(photo_id);
                CREATE TABLE IF NOT EXISTS photo_tags (
                    photo_id INTEGER NOT NULL,
                    tag TEXT NOT NULL,
                    created_at INTEGER NOT NULL,
                    PRIMARY KEY (photo_id, tag)
                );
                CREATE INDEX IF NOT EXISTS idx_photos_folder_taken
                    ON photos(folder, taken_at DESC);
                CREATE INDEX IF NOT EXISTS idx_tags_tag
                    ON photo_tags(tag);
                """
            )
            cols = {
                str(r["name"])
                for r in conn.execute("PRAGMA table_info(photo_analysis_state)").fetchall()
            }
            if "faces_done" not in cols:
                conn.execute(
                    "ALTER TABLE photo_analysis_state "
                    "ADD COLUMN faces_done INTEGER NOT NULL DEFAULT 1"
                )
            has_loc_tbl = conn.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='photo_locations'"
            ).fetchone()
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS photo_locations (
                    photo_id INTEGER PRIMARY KEY,
                    mtime_ns INTEGER NOT NULL,
                    lat REAL,
                    lon REAL,
                    location_zh TEXT NOT NULL DEFAULT '',
                    location_en TEXT NOT NULL DEFAULT '',
                    location_tokens TEXT NOT NULL DEFAULT ''
                );
                CREATE INDEX IF NOT EXISTS idx_photo_locations_zh
                    ON photo_locations(location_zh);
                """
            )
            if not has_loc_tbl:
                conn.execute(
                    "INSERT OR REPLACE INTO meta(key, value) VALUES ('gps_backfill_needed', '1')"
                )
            conn.commit()

    def get_meta(self, key: str, default: str = "") -> str:
        with self._db_lock, self._connect() as conn:
            row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
            return str(row["value"]) if row else default

    def set_meta(self, key: str, value: str) -> None:
        with self._db_lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO meta(key, value) VALUES (?, ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, value),
            )
            conn.commit()

    def get_folders(self) -> list[dict[str, Any]]:
        with self._db_lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT f.path, f.name, f.added_at,
                       COALESCE(p.cnt, 0) AS photo_count,
                       COALESCE(v.cnt, 0) AS video_count
                FROM folders f
                LEFT JOIN (
                    SELECT folder, COUNT(*) AS cnt FROM photos GROUP BY folder
                ) p ON p.folder = f.path
                LEFT JOIN (
                    SELECT folder, COUNT(*) AS cnt FROM videos GROUP BY folder
                ) v ON v.folder = f.path
                ORDER BY (photo_count + video_count) DESC, f.added_at ASC
                """
            ).fetchall()
            return [
                {
                    "folder": r["path"],
                    "name": r["name"],
                    "count": int(r["photo_count"]),
                    "video_count": int(r["video_count"]),
                }
                for r in rows
            ]

    def register_folder(self, folder: str | Path) -> str:
        norm = normalize_dir_path(folder)
        name = Path(norm).name or norm
        with self._db_lock, self._connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO folders(path, name, added_at) VALUES (?, ?, ?)",
                (norm, name, int(time.time())),
            )
            conn.commit()
        return norm

    def _delete_photo_rows_tx(
        self, conn: sqlite3.Connection, photo_ids: list[int]
    ) -> list[int]:
        """Delete photos and all dependent DB rows inside an open transaction."""
        if not photo_ids:
            return []
        removed_fids: list[int] = []
        chunk = 400
        for start in range(0, len(photo_ids), chunk):
            part = photo_ids[start : start + chunk]
            ph = ",".join("?" for _ in part)
            face_rows = conn.execute(
                f"SELECT id FROM photo_faces WHERE photo_id IN ({ph})", part
            ).fetchall()
            removed_fids.extend(int(r["id"]) for r in face_rows)
            for tbl in (
                "photo_faces",
                "photo_flaws",
                "photo_analysis_state",
                "photo_ocr",
                "photo_anime",
                "photo_favorites",
                "photo_cull",
                "photo_colors",
                "photo_exif",
                "collection_items",
                "photo_tags",
                "photo_locations",
            ):
                conn.execute(f"DELETE FROM {tbl} WHERE photo_id IN ({ph})", part)
            conn.execute(f"DELETE FROM photos WHERE id IN ({ph})", part)
        return removed_fids

    def _cleanup_deleted_media(
        self,
        removed_pids: list[int],
        removed_fids: list[int],
        removed_vframe_ids: Optional[list[int]] = None,
    ) -> None:
        for pid in removed_pids:
            (self.thumbs_dir / f"{pid}.webp").unlink(missing_ok=True)
        for fid in removed_fids:
            (self.faces_dir / f"{fid}.webp").unlink(missing_ok=True)
        for vfid in removed_vframe_ids or []:
            (self.video_thumbs_dir / f"{vfid}.webp").unlink(missing_ok=True)
        self.reload_memory_index()
        if removed_fids:
            self.recluster_faces()

    def _prune_persons_after_photo_delete_tx(self, conn: sqlite3.Connection) -> None:
        """Update remaining persons counts & covers in place without breaking person IDs."""
        rows = conn.execute("SELECT id, cover_face_id FROM persons").fetchall()
        for pr in rows:
            per_id = int(pr["id"])
            old_cover = int(pr["cover_face_id"])
            cnt_row = conn.execute(
                "SELECT COUNT(DISTINCT photo_id) AS c FROM photo_faces WHERE person_id = ?",
                (per_id,),
            ).fetchone()
            cnt = int(cnt_row["c"]) if cnt_row is not None else 0
            if cnt <= 0:
                conn.execute("DELETE FROM persons WHERE id = ?", (per_id,))
                continue
            cover_exists = conn.execute(
                "SELECT 1 FROM photo_faces WHERE id = ? AND person_id = ?",
                (old_cover, per_id),
            ).fetchone()
            new_cover = old_cover
            if cover_exists is None:
                best = conn.execute(
                    """
                    SELECT id FROM photo_faces
                    WHERE person_id = ?
                    ORDER BY (det_score * 0.5 + sharpness * 0.5) DESC, id ASC
                    LIMIT 1
                    """,
                    (per_id,),
                ).fetchone()
                if best is not None:
                    new_cover = int(best["id"])
            conn.execute(
                "UPDATE persons SET photo_count = ?, cover_face_id = ? WHERE id = ?",
                (cnt, new_cover, per_id),
            )

    def remove_photo_ids(self, photo_ids: list[int]) -> int:
        clean_ids = sorted({int(pid) for pid in photo_ids if int(pid) > 0})
        if not clean_ids:
            return 0
        with self._index_lock:
            existing: list[int] = []
            with self._db_lock, self._connect() as conn:
                chunk = 400
                for start in range(0, len(clean_ids), chunk):
                    part = clean_ids[start : start + chunk]
                    ph = ",".join("?" for _ in part)
                    existing.extend(
                        int(r["id"])
                        for r in conn.execute(
                            f"SELECT id FROM photos WHERE id IN ({ph})", part
                        ).fetchall()
                    )
                removed_fids = self._delete_photo_rows_tx(conn, existing)
                if removed_fids:
                    self._prune_persons_after_photo_delete_tx(conn)
                conn.commit()
            if existing:
                for pid in existing:
                    (self.thumbs_dir / f"{pid}.webp").unlink(missing_ok=True)
                for fid in removed_fids:
                    (self.faces_dir / f"{fid}.webp").unlink(missing_ok=True)
                self.reload_memory_index()
        return len(existing)

    def remove_folder(self, folder: str | Path) -> int:
        norm = normalize_dir_path(folder)
        with self._index_lock:
            with self._db_lock, self._connect() as conn:
                photo_rows = conn.execute(
                    "SELECT id FROM photos WHERE folder = ?", (norm,)
                ).fetchall()
                removed_pids = [int(r["id"]) for r in photo_rows]
                removed_fids = self._delete_photo_rows_tx(conn, removed_pids)

                vid_rows = conn.execute(
                    "SELECT id FROM videos WHERE folder = ?", (norm,)
                ).fetchall()
                removed_vids = [int(r["id"]) for r in vid_rows]
                removed_vframe_ids: list[int] = []
                if removed_vids:
                    chunk = 400
                    for start in range(0, len(removed_vids), chunk):
                        part = removed_vids[start : start + chunk]
                        vh = ",".join("?" for _ in part)
                        vf_rows = conn.execute(
                            f"SELECT id FROM video_frames WHERE video_id IN ({vh})", part
                        ).fetchall()
                        removed_vframe_ids.extend(int(r["id"]) for r in vf_rows)
                        conn.execute(
                            f"DELETE FROM video_frames WHERE video_id IN ({vh})", part
                        )
                    conn.execute("DELETE FROM videos WHERE folder = ?", (norm,))

                conn.execute("DELETE FROM folders WHERE path = ?", (norm,))
                conn.commit()

            self._cleanup_deleted_media(removed_pids, removed_fids, removed_vframe_ids)
        return len(removed_pids)

    def reload_memory_index(self) -> None:
        with self._db_lock, self._connect() as conn:
            total_photo_cnt = int(conn.execute("SELECT COUNT(*) FROM photos").fetchone()[0])
            photo_cur = conn.execute(
                """
                SELECT id, path, folder, album_name, filename, ext,
                       mtime_ns, size_bytes, width, height, taken_at, embedding
                FROM photos
                ORDER BY taken_at DESC, id DESC
                """
            )
            photos: list[dict[str, Any]] = []
            dedup_sigs: list[tuple[int, int, int, bytes]] = []
            id_to_idx: dict[int, int] = {}
            target_dtype = _resolve_index_dtype(total_photo_cnt)
            loc_rows = conn.execute(
                "SELECT photo_id, lat, lon, location_zh, location_en, location_tokens "
                "FROM photo_locations"
            ).fetchall()
            loc_map = {int(lr["photo_id"]): lr for lr in loc_rows}
            matrix: np.ndarray = np.empty((0, 0), dtype=target_dtype)
            row_idx = 0

            for row in photo_cur:
                emb = np.frombuffer(row["embedding"], dtype=np.float32)
                norm = float(np.linalg.norm(emb))
                if norm > 0:
                    emb = emb / norm
                else:
                    emb = emb.copy()
                if matrix.size == 0 and total_photo_cnt > 0:
                    matrix = np.empty((total_photo_cnt, emb.shape[0]), dtype=target_dtype)
                if row_idx >= matrix.shape[0]:
                    extra = np.empty((emb.shape[0],), dtype=target_dtype)
                    matrix = np.vstack([matrix, extra.reshape(1, -1)])
                matrix[row_idx] = emb.astype(target_dtype, copy=False)
                pid = int(row["id"])
                size_b = int(row["size_bytes"])
                w = int(row["width"])
                h = int(row["height"])
                lrow = loc_map.get(pid)
                photos.append(
                    {
                        "id": pid,
                        "path": row["path"],
                        "folder": row["folder"],
                        "album_name": row["album_name"],
                        "filename": row["filename"],
                        "ext": row["ext"],
                        "mtime_ns": int(row["mtime_ns"]),
                        "size_bytes": size_b,
                        "width": w,
                        "height": h,
                        "taken_at": row["taken_at"],
                        "lat": float(lrow["lat"]) if lrow and lrow["lat"] is not None else None,
                        "lon": float(lrow["lon"]) if lrow and lrow["lon"] is not None else None,
                        "location_zh": str(lrow["location_zh"] or "") if lrow else "",
                        "location_en": str(lrow["location_en"] or "") if lrow else "",
                        "location_tokens": str(lrow["location_tokens"] or "") if lrow else "",
                    }
                )
                dedup_sigs.append((size_b, w, h, emb[:8].round(3).tobytes()))
                id_to_idx[pid] = row_idx
                row_idx += 1

            if row_idx < matrix.shape[0]:
                matrix = matrix[:row_idx]

            # Prefer original filenames over numbered " (1)" copies when taken_at ties
            i = 0
            while i < len(photos):
                j = i + 1
                t_val = photos[i]["taken_at"]
                while j < len(photos) and photos[j]["taken_at"] == t_val:
                    j += 1
                if j - i > 1:
                    sub_order = sorted(
                        range(i, j),
                        key=lambda pos: (
                            1
                            if _COPY_SUFFIX_RE.search(Path(photos[pos]["filename"]).stem.strip())
                            else 0,
                            -photos[pos]["id"],
                        ),
                    )
                    if sub_order != list(range(i, j)):
                        photos[i:j] = [photos[pos] for pos in sub_order]
                        dedup_sigs[i:j] = [dedup_sigs[pos] for pos in sub_order]
                        matrix[i:j] = matrix[sub_order]
                        for pos in range(i, j):
                            id_to_idx[photos[pos]["id"]] = pos
                i = j

            person_rows = conn.execute(
                """
                SELECT id, name, cover_face_id, photo_count
                FROM persons
                ORDER BY photo_count DESC, id ASC
                """
            ).fetchall()
            face_link_rows = conn.execute(
                """
                SELECT id, photo_id, person_id
                FROM photo_faces
                WHERE person_id IS NOT NULL
                ORDER BY det_score DESC, id ASC
                """
            ).fetchall()
            flaw_rows = conn.execute(
                """
                SELECT photo_id, flaw_type, flaw_tags, flaw_score, detail_label
                FROM photo_flaws
                WHERE dismissed = 0
                """
            ).fetchall()
            ocr_rows = conn.execute(
                "SELECT photo_id, ocr_text FROM photo_ocr WHERE ocr_text != ''"
            ).fetchall()
            fav_rows = conn.execute("SELECT photo_id FROM photo_favorites").fetchall()
            cull_rows = conn.execute(
                "SELECT photo_id, rating, rejected FROM photo_cull"
            ).fetchall()
            color_rows = conn.execute(
                "SELECT photo_id, palette_json FROM photo_colors WHERE version = ?",
                (PALETTE_VERSION,),
            ).fetchall()
            exif_rows = conn.execute(
                "SELECT photo_id, camera, lens, exposure FROM photo_exif"
            ).fetchall()
            col_rows = conn.execute(
                "SELECT id, name, description, created_at, updated_at "
                "FROM collections ORDER BY updated_at DESC, id DESC"
            ).fetchall()
            col_item_rows = conn.execute(
                "SELECT collection_id, photo_id FROM collection_items "
                "ORDER BY added_at DESC, photo_id DESC"
            ).fetchall()
            tag_rows = conn.execute(
                "SELECT photo_id, tag FROM photo_tags ORDER BY tag ASC, created_at ASC"
            ).fetchall()
            video_rows = conn.execute(
                """
                SELECT id, path, folder, album_name, filename, ext,
                       mtime_ns, size_bytes, width, height, duration_sec, taken_at, cover_frame_id
                FROM videos
                ORDER BY taken_at DESC, id DESC
                """
            ).fetchall()
            vframe_rows = conn.execute(
                """
                SELECT id, video_id, frame_index, timestamp_sec, embedding
                FROM video_frames
                ORDER BY video_id ASC, frame_index ASC
                """
            ).fetchall()
            dismissed_sg_rows = conn.execute(
                "SELECT group_key FROM dismissed_similar_groups"
            ).fetchall()

        persons: list[dict[str, Any]] = []
        person_by_id: dict[int, dict[str, Any]] = {}
        for rank, pr in enumerate(person_rows, start=1):
            pid_person = int(pr["id"])
            custom_name = str(pr["name"] or "").strip()
            item = {
                "id": pid_person,
                "name": custom_name,
                "display_name": custom_name or f"人物 {rank}",
                "cover_face_id": int(pr["cover_face_id"]),
                "photo_count": int(pr["photo_count"]),
            }
            persons.append(item)
            person_by_id[pid_person] = item

        person_to_photo_ids: dict[int, set[int]] = {}
        photo_to_people: dict[int, list[dict[str, Any]]] = {}
        seen_photo_person: set[tuple[int, int]] = set()
        for fr in face_link_rows:
            ph_id = int(fr["photo_id"])
            per_id = int(fr["person_id"])
            if per_id not in person_by_id:
                continue
            person_to_photo_ids.setdefault(per_id, set()).add(ph_id)
            if (ph_id, per_id) in seen_photo_person:
                continue
            seen_photo_person.add((ph_id, per_id))
            per_info = person_by_id[per_id]
            photo_to_people.setdefault(ph_id, []).append(
                {
                    "id": per_id,
                    "name": per_info["display_name"],
                    "face_id": int(fr["id"]),
                }
            )

        photo_to_flaw: dict[int, dict[str, Any]] = {
            int(fl["photo_id"]): {
                "flaw_type": fl["flaw_type"],
                "flaw_tags": fl["flaw_tags"],
                "flaw_score": float(fl["flaw_score"]),
                "detail_label": fl["detail_label"],
            }
            for fl in flaw_rows
        }
        photo_to_ocr: dict[int, str] = {
            int(oc["photo_id"]): str(oc["ocr_text"]) for oc in ocr_rows
        }

        videos: list[dict[str, Any]] = []
        video_by_id: dict[int, dict[str, Any]] = {}
        video_dedup_sigs: list[tuple[int, int, int, float]] = []
        vrows_sorted = list(video_rows)
        vrows_sorted.sort(
            key=lambda r: (
                1 if _COPY_SUFFIX_RE.search(Path(r["filename"]).stem.strip()) else 0,
                -int(r["id"]),
            )
        )
        vrows_sorted.sort(key=lambda r: r["taken_at"], reverse=True)
        for vr in vrows_sorted:
            vid = int(vr["id"])
            sz = int(vr["size_bytes"])
            vw = int(vr["width"])
            vh = int(vr["height"])
            dur = float(vr["duration_sec"])
            vobj = {
                "id": vid,
                "path": vr["path"],
                "folder": vr["folder"],
                "album_name": vr["album_name"],
                "filename": vr["filename"],
                "ext": vr["ext"],
                "mtime_ns": int(vr["mtime_ns"]),
                "size_bytes": sz,
                "width": vw,
                "height": vh,
                "duration_sec": dur,
                "taken_at": vr["taken_at"],
                "cover_frame_id": vr["cover_frame_id"],
            }
            videos.append(vobj)
            video_by_id[vid] = vobj
            video_dedup_sigs.append((sz, vw, vh, round(dur, 1)))

        video_frames: list[dict[str, Any]] = []
        vframe_vecs: list[np.ndarray] = []
        vid_to_fidxs: dict[int, list[int]] = {}
        for vf in vframe_rows:
            emb = np.frombuffer(vf["embedding"], dtype=np.float32)
            norm = float(np.linalg.norm(emb))
            if norm > 0:
                emb = emb / norm
            fidx = len(video_frames)
            vid = int(vf["video_id"])
            video_frames.append(
                {
                    "frame_id": int(vf["id"]),
                    "video_id": vid,
                    "frame_index": int(vf["frame_index"]),
                    "timestamp_sec": float(vf["timestamp_sec"]),
                }
            )
            vframe_vecs.append(emb)
            vid_to_fidxs.setdefault(vid, []).append(fidx)

        v_matrix = (
            np.vstack(vframe_vecs).astype(np.float32)
            if vframe_vecs
            else np.empty((0, 0), dtype=np.float32)
        )

        avg_ms_str = self.get_meta("avg_image_ms", "0")
        try:
            avg_ms = float(avg_ms_str)
        except ValueError:
            avg_ms = 0.0

        favorite_photo_ids = {int(r["photo_id"]) for r in fav_rows}
        photo_ratings: dict[int, int] = {}
        rejected_photo_ids: set[int] = set()
        for cr in cull_rows:
            c_pid = int(cr["photo_id"])
            c_rat = int(cr["rating"] or 0)
            if c_rat > 0:
                photo_ratings[c_pid] = min(5, c_rat)
            if int(cr["rejected"] or 0) != 0:
                rejected_photo_ids.add(c_pid)
        photo_colors: dict[int, tuple[tuple[str, float], ...]] = {}
        for colr in color_rows:
            parsed_pal = parse_palette(str(colr["palette_json"] or ""))
            if parsed_pal:
                photo_colors[int(colr["photo_id"])] = parsed_pal
        photo_exif: dict[int, dict[str, str]] = {}
        for er in exif_rows:
            photo_exif[int(er["photo_id"])] = {
                "camera": str(er["camera"] or ""),
                "lens": str(er["lens"] or ""),
                "exposure": str(er["exposure"] or ""),
            }
        collection_photo_ids: dict[int, set[int]] = {}
        collection_ordered_ids: dict[int, list[int]] = {}
        photo_to_collections: dict[int, list[int]] = {}
        for cir in col_item_rows:
            cid = int(cir["collection_id"])
            cpid = int(cir["photo_id"])
            if cpid not in id_to_idx:
                continue
            collection_photo_ids.setdefault(cid, set()).add(cpid)
            collection_ordered_ids.setdefault(cid, []).append(cpid)
            photo_to_collections.setdefault(cpid, []).append(cid)
        collections_list: list[dict[str, Any]] = []
        for cr in col_rows:
            cid = int(cr["id"])
            pids = collection_ordered_ids.get(cid, [])
            collections_list.append(
                {
                    "id": cid,
                    "name": str(cr["name"]),
                    "description": str(cr["description"] or ""),
                    "photo_count": len(pids),
                    "cover_photo_ids": pids[:4],
                    "created_at": int(cr["created_at"] or 0),
                    "updated_at": int(cr["updated_at"] or 0),
                }
            )
        photo_to_tags: dict[int, list[str]] = {}
        tag_to_photo_ids: dict[str, set[int]] = {}
        for tr in tag_rows:
            t_pid = int(tr["photo_id"])
            t_name = str(tr["tag"]).strip()
            if not t_name:
                continue
            photo_to_tags.setdefault(t_pid, []).append(t_name)
            tag_to_photo_ids.setdefault(t_name, set()).add(t_pid)

        with self._mem_lock:
            self._photos = photos
            self._id_to_idx = id_to_idx
            self._dedup_sigs = dedup_sigs
            self._emb_matrix = matrix
            self._persons = persons
            self._person_by_id = person_by_id
            self._person_to_photo_ids = person_to_photo_ids
            self._photo_to_people = photo_to_people
            self._photo_to_flaw = photo_to_flaw
            self._photo_to_ocr = photo_to_ocr
            self._anime_tags = {
                pid: tags for pid, tags in self._anime_tags.items() if pid in id_to_idx
            }
            self._favorite_photo_ids = favorite_photo_ids
            self._photo_ratings = photo_ratings
            self._rejected_photo_ids = rejected_photo_ids
            self._photo_colors = photo_colors
            self._photo_exif = photo_exif
            self._collections = collections_list
            self._collection_photo_ids = collection_photo_ids
            self._photo_to_collections = photo_to_collections
            for p_item in self._photos:
                ex = photo_exif.get(p_item["id"])
                if ex:
                    p_item["camera"] = ex["camera"]
                    p_item["lens"] = ex["lens"]
                    p_item["exposure"] = ex["exposure"]
            self._photo_to_tags = photo_to_tags
            self._tag_to_photo_ids = tag_to_photo_ids
            self._videos = videos
            self._video_by_id = video_by_id
            self._video_dedup_sigs = video_dedup_sigs
            self._video_frames = video_frames
            self._video_id_to_frame_indices = vid_to_fidxs
            self._video_emb_matrix = v_matrix
            self._dismissed_similar_groups = {str(r["group_key"]) for r in dismissed_sg_rows}
            self._similar_groups_cache = None
            self._similar_cluster_by_photo_id = {}
            self._similar_clusters_built = False
            if avg_ms > 0:
                self._avg_image_ms = avg_ms

    @property
    def is_syncing(self) -> bool:
        return bool(self._sync_active)

    def get_progress(self) -> dict[str, Any]:
        with self._progress_lock:
            snap = dict(self._progress)
            if self._sync_active:
                snap["indexing"] = True
            snap["paused"] = not self._pause_event.is_set()
            snap["low_power"] = self._low_power
            return snap

    def set_indexing_paused(self, paused: bool) -> dict[str, Any]:
        if paused:
            self._pause_event.clear()
        else:
            self._pause_event.set()
        with self._progress_lock:
            self._progress["paused"] = bool(paused)
        return self.get_progress()

    def set_low_power_mode(self, enabled: bool) -> dict[str, Any]:
        self._low_power = bool(enabled)
        self.set_meta("index_low_power", "1" if self._low_power else "0")
        with self._progress_lock:
            self._progress["low_power"] = self._low_power
        return self.get_progress()

    def _wait_if_paused_and_throttle(self, delay_sec: float = 0.08) -> None:
        while not self._pause_event.is_set():
            self._pause_event.wait(timeout=0.25)
        if self._low_power and delay_sec > 0:
            time.sleep(delay_sec)

    def _enrich_photo(self, photo: dict[str, Any]) -> dict[str, Any]:
        pid = photo["id"]
        return {
            **photo,
            "people": list(self._photo_to_people.get(pid, ())),
            "flaw": self._photo_to_flaw.get(pid),
            "ocr_text": self._photo_to_ocr.get(pid, "")[:240],
            "is_favorite": pid in self._favorite_photo_ids,
            "rating": self._photo_ratings.get(pid, 0),
            "rejected": pid in self._rejected_photo_ids,
            "palette": [h for h, _w in self._photo_colors.get(pid, ())],
            "camera": (self._photo_exif.get(pid) or {}).get("camera", ""),
            "lens": (self._photo_exif.get(pid) or {}).get("lens", ""),
            "exposure": (self._photo_exif.get(pid) or {}).get("exposure", ""),
            "is_screenshot": self._is_screenshot_or_doc_locked(photo),
            "collection_ids": list(self._photo_to_collections.get(pid, ())),
            "tags": list(self._photo_to_tags.get(pid, ())),
        }

    def get_photo_ocr_text(self, photo_id: int) -> str:
        with self._mem_lock:
            return str(self._photo_to_ocr.get(photo_id, ""))

    def _is_screenshot_or_doc_locked(self, p: dict[str, Any]) -> bool:
        ext = str(p.get("ext") or "").lower()
        if ext in RAW_IMAGE_EXTS:
            return False
        fname = str(p.get("filename") or "").lower()
        album = str(p.get("album_name") or "").lower()
        markers = (
            "screenshot", "screen_shot", "snip", "pixpin", "snipaste", "sharex",
            "cleanshot", "截屏", "截图", "屏幕截图", "wx_camera", "mmexport",
            "微信图片", "invoice", "receipt", "slide",
        )
        if any(m in fname or m in album for m in markers):
            return True
        ocr_text = self._photo_to_ocr.get(p["id"], "").strip()
        if len(ocr_text) >= 12:
            return True
        ex = self._photo_exif.get(p["id"]) or {}
        if ext == ".png" and not ex.get("camera"):
            return True
        return False

    def count_screenshots(self) -> int:
        seen_sigs: set[tuple[int, int, int, bytes]] = set()
        count = 0
        with self._mem_lock:
            for i, p in enumerate(self._photos):
                if not self._is_screenshot_or_doc_locked(p):
                    continue
                sig = self._dedup_sigs[i]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                count += 1
        return count

    def list_collections(self) -> list[dict[str, Any]]:
        with self._mem_lock:
            return [dict(c) for c in self._collections]

    def _refresh_collections_cache(self) -> None:
        with self._db_lock, self._connect() as conn:
            col_rows = conn.execute(
                "SELECT id, name, description, created_at, updated_at "
                "FROM collections ORDER BY updated_at DESC, id DESC"
            ).fetchall()
            col_item_rows = conn.execute(
                "SELECT collection_id, photo_id FROM collection_items "
                "ORDER BY added_at DESC, photo_id DESC"
            ).fetchall()
        with self._mem_lock:
            id_to_idx = self._id_to_idx
            collection_photo_ids: dict[int, set[int]] = {}
            collection_ordered_ids: dict[int, list[int]] = {}
            photo_to_collections: dict[int, list[int]] = {}
            for cir in col_item_rows:
                cid = int(cir["collection_id"])
                cpid = int(cir["photo_id"])
                if cpid not in id_to_idx:
                    continue
                collection_photo_ids.setdefault(cid, set()).add(cpid)
                collection_ordered_ids.setdefault(cid, []).append(cpid)
                photo_to_collections.setdefault(cpid, []).append(cid)
            collections_list: list[dict[str, Any]] = []
            for cr in col_rows:
                cid = int(cr["id"])
                pids = collection_ordered_ids.get(cid, [])
                collections_list.append(
                    {
                        "id": cid,
                        "name": str(cr["name"]),
                        "description": str(cr["description"] or ""),
                        "photo_count": len(pids),
                        "cover_photo_ids": pids[:4],
                        "created_at": int(cr["created_at"] or 0),
                        "updated_at": int(cr["updated_at"] or 0),
                    }
                )
            self._collections = collections_list
            self._collection_photo_ids = collection_photo_ids
            self._photo_to_collections = photo_to_collections

    def create_collection(
        self, name: str, photo_ids: Iterable[int] = (), description: str = ""
    ) -> dict[str, Any]:
        clean = " ".join(str(name or "").split()).strip()[:60]
        if not clean:
            raise ValueError("收藏集名称不能为空")
        desc = str(description or "").strip()[:200]
        now_ts = int(time.time())
        with self._mem_lock:
            valid_ids = [int(pid) for pid in photo_ids if int(pid) in self._id_to_idx]
        with self._db_lock, self._connect() as conn:
            cur = conn.execute(
                "INSERT INTO collections (name, description, created_at, updated_at) "
                "VALUES (?, ?, ?, ?)",
                (clean, desc, now_ts, now_ts),
            )
            cid = int(cur.lastrowid)
            if valid_ids:
                conn.executemany(
                    "INSERT OR IGNORE INTO collection_items (collection_id, photo_id, added_at) "
                    "VALUES (?, ?, ?)",
                    [(cid, pid, now_ts) for pid in valid_ids],
                )
            conn.commit()
        self._refresh_collections_cache()
        for c in self.list_collections():
            if c["id"] == cid:
                return c
        return {"id": cid, "name": clean, "description": desc, "photo_count": len(valid_ids)}

    def rename_collection(
        self, collection_id: int, name: str, description: Optional[str] = None
    ) -> dict[str, Any]:
        clean = " ".join(str(name or "").split()).strip()[:60]
        if not clean:
            raise ValueError("收藏集名称不能为空")
        now_ts = int(time.time())
        with self._db_lock, self._connect() as conn:
            if description is None:
                cur = conn.execute(
                    "UPDATE collections SET name = ?, updated_at = ? WHERE id = ?",
                    (clean, now_ts, collection_id),
                )
            else:
                cur = conn.execute(
                    "UPDATE collections SET name = ?, description = ?, updated_at = ? WHERE id = ?",
                    (clean, description.strip()[:200], now_ts, collection_id),
                )
            conn.commit()
            if cur.rowcount == 0:
                raise KeyError(collection_id)
        self._refresh_collections_cache()
        for c in self.list_collections():
            if c["id"] == collection_id:
                return c
        raise KeyError(collection_id)

    def delete_collection(self, collection_id: int) -> bool:
        with self._db_lock, self._connect() as conn:
            conn.execute("DELETE FROM collection_items WHERE collection_id = ?", (collection_id,))
            cur = conn.execute("DELETE FROM collections WHERE id = ?", (collection_id,))
            conn.commit()
            deleted = cur.rowcount > 0
        self._refresh_collections_cache()
        return deleted

    def add_photos_to_collection(
        self, collection_id: int, photo_ids: Iterable[int]
    ) -> dict[str, Any]:
        now_ts = int(time.time())
        with self._mem_lock:
            valid_ids = [int(pid) for pid in photo_ids if int(pid) in self._id_to_idx]
        with self._db_lock, self._connect() as conn:
            exists = conn.execute(
                "SELECT 1 FROM collections WHERE id = ?", (collection_id,)
            ).fetchone()
            if exists is None:
                raise KeyError(collection_id)
            if valid_ids:
                conn.executemany(
                    "INSERT OR IGNORE INTO collection_items (collection_id, photo_id, added_at) "
                    "VALUES (?, ?, ?)",
                    [(collection_id, pid, now_ts) for pid in valid_ids],
                )
                conn.execute(
                    "UPDATE collections SET updated_at = ? WHERE id = ?",
                    (now_ts, collection_id),
                )
            conn.commit()
        self._refresh_collections_cache()
        for c in self.list_collections():
            if c["id"] == collection_id:
                return c
        raise KeyError(collection_id)

    def remove_photos_from_collection(
        self, collection_id: int, photo_ids: Iterable[int]
    ) -> dict[str, Any]:
        ids = [int(pid) for pid in photo_ids]
        now_ts = int(time.time())
        with self._db_lock, self._connect() as conn:
            exists = conn.execute(
                "SELECT 1 FROM collections WHERE id = ?", (collection_id,)
            ).fetchone()
            if exists is None:
                raise KeyError(collection_id)
            if ids:
                ph = ",".join("?" for _ in ids)
                conn.execute(
                    f"DELETE FROM collection_items WHERE collection_id = ? AND photo_id IN ({ph})",
                    [collection_id, *ids],
                )
                conn.execute(
                    "UPDATE collections SET updated_at = ? WHERE id = ?",
                    (now_ts, collection_id),
                )
            conn.commit()
        self._refresh_collections_cache()
        for c in self.list_collections():
            if c["id"] == collection_id:
                return c
        raise KeyError(collection_id)

    @staticmethod
    def _is_valid_emb_blob(blob: Any) -> bool:
        if not blob:
            return False
        arr = np.frombuffer(blob, dtype=np.float32)
        if arr.size == 0 or not bool(np.isfinite(arr).all()):
            return False
        return float(np.linalg.norm(arr)) > 1e-6

    def has_corrupt_embeddings(self) -> bool:
        with self._mem_lock:
            if self._emb_matrix.size > 0 and not bool(np.isfinite(self._emb_matrix).all()):
                return True
            if self._video_emb_matrix.size > 0 and not bool(
                np.isfinite(self._video_emb_matrix).all()
            ):
                return True
        return False

    def repair_corrupt_embeddings(self, engine: Any = None) -> dict[str, int]:
        """Re-encode any photos or video frames whose stored embeddings are NaN or zero."""
        eng = engine or self.engine
        if eng is None:
            return {"repaired_photos": 0, "repaired_video_frames": 0}
        with self._db_lock, self._connect() as conn:
            photo_rows = conn.execute("SELECT id, path, embedding FROM photos").fetchall()
            vframe_rows = conn.execute("SELECT id, embedding FROM video_frames").fetchall()
        bad_photos = [
            (int(r["id"]), str(r["path"]))
            for r in photo_rows
            if not self._is_valid_emb_blob(r["embedding"])
        ]
        bad_vframes = [
            int(r["id"])
            for r in vframe_rows
            if not self._is_valid_emb_blob(r["embedding"])
        ]
        if not bad_photos and not bad_vframes:
            return {"repaired_photos": 0, "repaired_video_frames": 0}

        repaired_photos = 0
        pending_p: list[tuple[bytes, int]] = []
        for pid, p_str in bad_photos:
            img = None
            thumb_p = self.thumbs_dir / f"{pid}.webp"
            if thumb_p.is_file():
                try:
                    with Image.open(thumb_p) as im:
                        img = im.convert("RGB")
                except Exception:
                    img = None
            if img is None:
                orig_p = Path(p_str)
                if orig_p.is_file():
                    try:
                        img, _ = load_photo_and_meta(orig_p)
                    except Exception:
                        img = None
            if img is None:
                continue
            try:
                vec, _ = eng.encode_image(img)
                vec32 = np.asarray(vec, dtype=np.float32).ravel()
                if not bool(np.isfinite(vec32).all()) or float(np.linalg.norm(vec32)) <= 1e-6:
                    continue
                pending_p.append((vec32.tobytes(), pid))
                repaired_photos += 1
            except Exception:
                continue
            if len(pending_p) >= 64:
                with self._db_lock, self._connect() as conn:
                    conn.executemany("UPDATE photos SET embedding = ? WHERE id = ?", pending_p)
                    conn.commit()
                pending_p.clear()
        if pending_p:
            with self._db_lock, self._connect() as conn:
                conn.executemany("UPDATE photos SET embedding = ? WHERE id = ?", pending_p)
                conn.commit()

        repaired_vf = 0
        pending_vf: list[tuple[bytes, int]] = []
        for fid in bad_vframes:
            vthumb = self.video_thumbs_dir / f"{fid}.webp"
            if not vthumb.is_file():
                continue
            try:
                with Image.open(vthumb) as im:
                    img = im.convert("RGB")
                vec, _ = eng.encode_image(img)
                vec32 = np.asarray(vec, dtype=np.float32).ravel()
                if not bool(np.isfinite(vec32).all()) or float(np.linalg.norm(vec32)) <= 1e-6:
                    continue
                pending_vf.append((vec32.tobytes(), fid))
                repaired_vf += 1
            except Exception:
                continue
            if len(pending_vf) >= 64:
                with self._db_lock, self._connect() as conn:
                    conn.executemany(
                        "UPDATE video_frames SET embedding = ? WHERE id = ?", pending_vf
                    )
                    conn.commit()
                pending_vf.clear()
        if pending_vf:
            with self._db_lock, self._connect() as conn:
                conn.executemany(
                    "UPDATE video_frames SET embedding = ? WHERE id = ?", pending_vf
                )
                conn.commit()

        if repaired_photos > 0 or repaired_vf > 0:
            self.reload_memory_index()
        return {"repaired_photos": repaired_photos, "repaired_video_frames": repaired_vf}

    def clear_face_data(self) -> dict[str, int]:
        """Privacy control: remove all local face embeddings and person clusters."""
        with self._db_lock, self._connect() as conn:
            f_cnt = int(conn.execute("SELECT COUNT(*) FROM photo_faces").fetchone()[0])
            p_cnt = int(conn.execute("SELECT COUNT(*) FROM persons").fetchone()[0])
            conn.execute("DELETE FROM photo_faces")
            conn.execute("DELETE FROM persons")
            conn.execute("DELETE FROM person_names")
            conn.execute("DELETE FROM person_splits")
            conn.execute("UPDATE photo_analysis_state SET faces_done = 0")
            conn.commit()
        try:
            for item in self.faces_dir.glob("*.webp"):
                item.unlink(missing_ok=True)
        except OSError:
            pass
        self.reload_memory_index()
        return {"cleared_faces": f_cnt, "cleared_people": p_cnt}

    def ensure_photo_exif(self, photo_id: int) -> dict[str, str]:
        """Return cached camera/lens/exposure, reading from disk on-demand if online."""
        from app.raw_utils import extract_camera_exif

        with self._mem_lock:
            existing = self._photo_exif.get(photo_id)
            idx = self._id_to_idx.get(photo_id)
            if idx is None:
                return {"camera": "", "lens": "", "exposure": ""}
            p_item = self._photos[idx]
            path_str = str(p_item["path"])
            mtime_ns = int(p_item["mtime_ns"])
        if existing is not None:
            return dict(existing)
        src = Path(path_str)
        if not src.is_file():
            return {"camera": "", "lens": "", "exposure": ""}
        ex = extract_camera_exif(src)
        with self._db_lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO photo_exif (photo_id, mtime_ns, camera, lens, exposure)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(photo_id) DO UPDATE SET
                    mtime_ns = excluded.mtime_ns,
                    camera = excluded.camera,
                    lens = excluded.lens,
                    exposure = excluded.exposure
                """,
                (photo_id, mtime_ns, ex["camera"], ex["lens"], ex["exposure"]),
            )
            conn.commit()
        with self._mem_lock:
            self._photo_exif[photo_id] = dict(ex)
            i2 = self._id_to_idx.get(photo_id)
            if i2 is not None:
                self._photos[i2]["camera"] = ex["camera"]
                self._photos[i2]["lens"] = ex["lens"]
                self._photos[i2]["exposure"] = ex["exposure"]
        return dict(ex)

    def backfill_pending_exif(self) -> int:
        """Quietly populate camera/lens/exposure EXIF for existing online photos."""
        from app.raw_utils import extract_camera_exif

        with self._exif_backfill_lock:
            if self._exif_backfill_running:
                return 0
            self._exif_backfill_running = True
        completed = 0
        try:
            with self._db_lock, self._connect() as conn:
                rows = conn.execute(
                    """
                    SELECT p.id, p.path, p.mtime_ns FROM photos p
                    LEFT JOIN photo_exif e ON e.photo_id = p.id
                    WHERE e.photo_id IS NULL OR e.mtime_ns != p.mtime_ns
                    ORDER BY p.id DESC
                    """
                ).fetchall()
            if not rows:
                return 0
            for start in range(0, len(rows), 80):
                batch_db: list[tuple[int, int, str, str, str]] = []
                batch_mem: list[tuple[int, dict[str, str]]] = []
                for row in rows[start : start + 80]:
                    pid = int(row["id"])
                    mtime_ns = int(row["mtime_ns"])
                    src = Path(str(row["path"]))
                    if not src.is_file():
                        continue
                    try:
                        ex = extract_camera_exif(src)
                    except Exception:
                        continue
                    batch_db.append((pid, mtime_ns, ex["camera"], ex["lens"], ex["exposure"]))
                    batch_mem.append((pid, ex))
                if batch_db:
                    with self._db_lock, self._connect() as conn:
                        conn.executemany(
                            """
                            INSERT INTO photo_exif (photo_id, mtime_ns, camera, lens, exposure)
                            VALUES (?, ?, ?, ?, ?)
                            ON CONFLICT(photo_id) DO UPDATE SET
                                mtime_ns = excluded.mtime_ns,
                                camera = excluded.camera,
                                lens = excluded.lens,
                                exposure = excluded.exposure
                            """,
                            batch_db,
                        )
                        conn.commit()
                    with self._mem_lock:
                        for pid, ex in batch_mem:
                            self._photo_exif[pid] = ex
                            i2 = self._id_to_idx.get(pid)
                            if i2 is not None:
                                self._photos[i2]["camera"] = ex["camera"]
                                self._photos[i2]["lens"] = ex["lens"]
                                self._photos[i2]["exposure"] = ex["exposure"]
                    completed += len(batch_db)
            return completed
        finally:
            with self._exif_backfill_lock:
                self._exif_backfill_running = False

    def backfill_pending_colors(self) -> int:
        """Extract 5-swatch color palettes from cached thumbnails for existing photos."""
        with self._color_backfill_lock:
            if self._color_backfill_running:
                return 0
            self._color_backfill_running = True
        completed = 0
        try:
            with self._db_lock, self._connect() as conn:
                rows = conn.execute(
                    """
                    SELECT p.id, p.path, p.mtime_ns FROM photos p
                    LEFT JOIN photo_colors c ON c.photo_id = p.id
                    WHERE c.photo_id IS NULL OR c.mtime_ns != p.mtime_ns OR c.version != ?
                    ORDER BY p.id DESC
                    """,
                    (PALETTE_VERSION,),
                ).fetchall()
            if not rows:
                return 0
            for start in range(0, len(rows), 120):
                batch_db: list[tuple[int, int, int, str]] = []
                batch_mem: list[tuple[int, tuple[tuple[str, float], ...]]] = []
                for row in rows[start : start + 120]:
                    pid = int(row["id"])
                    mtime_ns = int(row["mtime_ns"])
                    thumb = self.thumbs_dir / f"{pid}.webp"
                    src = thumb if thumb.is_file() else Path(str(row["path"]))
                    if not src.is_file():
                        continue
                    try:
                        with Image.open(src) as im:
                            pal = extract_palette(im, k=5)
                    except Exception:
                        continue
                    if not pal:
                        continue
                    batch_db.append((pid, mtime_ns, PALETTE_VERSION, serialize_palette(pal)))
                    batch_mem.append((pid, tuple(pal)))
                if batch_db:
                    with self._db_lock, self._connect() as conn:
                        conn.executemany(
                            """
                            INSERT INTO photo_colors (photo_id, mtime_ns, version, palette_json)
                            VALUES (?, ?, ?, ?)
                            ON CONFLICT(photo_id) DO UPDATE SET
                                mtime_ns = excluded.mtime_ns,
                                version = excluded.version,
                                palette_json = excluded.palette_json
                            """,
                            batch_db,
                        )
                        conn.commit()
                    with self._mem_lock:
                        for pid, pal_t in batch_mem:
                            self._photo_colors[pid] = pal_t
                    completed += len(batch_db)
            return completed
        finally:
            with self._color_backfill_lock:
                self._color_backfill_running = False

    def set_photo_cull(
        self,
        photo_id: int,
        *,
        rating: Optional[int] = None,
        rejected: Optional[bool] = None,
    ) -> dict[str, Any]:
        with self._mem_lock:
            if photo_id not in self._id_to_idx:
                raise KeyError(photo_id)
            cur_rating = self._photo_ratings.get(photo_id, 0)
            cur_rejected = photo_id in self._rejected_photo_ids
        new_rating = cur_rating if rating is None else max(0, min(5, int(rating)))
        new_rejected = cur_rejected if rejected is None else bool(rejected)
        if new_rejected:
            new_rating = 0
        elif rating is not None and new_rating > 0:
            new_rejected = False
        now_ts = int(time.time())
        with self._db_lock, self._connect() as conn:
            if new_rating == 0 and not new_rejected:
                conn.execute("DELETE FROM photo_cull WHERE photo_id = ?", (photo_id,))
            else:
                conn.execute(
                    """
                    INSERT INTO photo_cull (photo_id, rating, rejected, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(photo_id) DO UPDATE SET
                        rating = excluded.rating,
                        rejected = excluded.rejected,
                        updated_at = excluded.updated_at
                    """,
                    (photo_id, new_rating, 1 if new_rejected else 0, now_ts),
                )
            conn.commit()
        with self._mem_lock:
            if new_rating > 0:
                self._photo_ratings[photo_id] = new_rating
            else:
                self._photo_ratings.pop(photo_id, None)
            if new_rejected:
                self._rejected_photo_ids.add(photo_id)
            else:
                self._rejected_photo_ids.discard(photo_id)
        return {
            "photo_id": photo_id,
            "rating": new_rating,
            "rejected": new_rejected,
            "rejected_summary": self.rejected_summary(),
        }

    def rejected_summary(self) -> dict[str, Any]:
        with self._mem_lock:
            ids: list[int] = []
            total_bytes = 0
            for pid in self._rejected_photo_ids:
                idx = self._id_to_idx.get(pid)
                if idx is None:
                    continue
                ids.append(pid)
                total_bytes += int(self._photos[idx].get("size_bytes") or 0)
        return {"count": len(ids), "total_bytes": total_bytes, "photo_ids": ids}

    def list_timeline_months(
        self,
        folder: Optional[str] = None,
        favorites_only: bool = False,
        tag: Optional[str] = None,
        location: Optional[str] = None,
        orientation: Optional[str] = None,
        file_kind: Optional[str] = None,
        cull: Optional[str] = None,
        color: Optional[str] = None,
        asset_kind: Optional[str] = None,
        collection_id: Optional[int] = None,
        person_id: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        norm_folder = normalize_dir_path(folder) if folder else None
        clean_tag = tag.strip() if tag else ""
        clean_loc = location.strip().lower() if location else ""
        clean_color = normalize_hex(color or "")
        counts: dict[str, int] = {}
        seen_sigs: set[tuple[int, int, int, bytes]] = set()
        with self._mem_lock:
            tag_ids = self._tag_to_photo_ids.get(clean_tag, set()) if clean_tag else None
            for i, p in enumerate(self._photos):
                if not self._matches_photo_filters_locked(
                    p,
                    norm_folder=norm_folder,
                    favorites_only=favorites_only,
                    tag_ids=tag_ids,
                    clean_loc=clean_loc,
                    orientation=orientation,
                    file_kind=file_kind,
                    cull=cull,
                    color_hex=clean_color,
                    asset_kind=asset_kind,
                    collection_id=collection_id,
                    person_id=person_id,
                ):
                    continue
                sig = self._dedup_sigs[i]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                taken = str(p.get("taken_at") or "")
                ym = taken[:7] if len(taken) >= 7 and taken[4] == "-" else "未知"
                counts[ym] = counts.get(ym, 0) + 1
        items = [
            {
                "ym": ym,
                "year": ym[:4] if len(ym) == 7 else ym,
                "month": ym[5:7] if len(ym) == 7 else "",
                "count": cnt,
            }
            for ym, cnt in counts.items()
        ]
        items.sort(key=lambda x: (x["ym"] != "未知", x["ym"]), reverse=True)
        return items

    def _matches_photo_filters_locked(
        self,
        p: dict[str, Any],
        *,
        norm_folder: Optional[str] = None,
        favorites_only: bool = False,
        tag_ids: Optional[set[int]] = None,
        clean_loc: str = "",
        orientation: Optional[str] = None,
        file_kind: Optional[str] = None,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        ym: Optional[str] = None,
        cull: Optional[str] = None,
        color_hex: str = "",
        asset_kind: Optional[str] = None,
        collection_id: Optional[int] = None,
        person_id: Optional[int] = None,
    ) -> bool:
        pid = p["id"]
        if norm_folder and p["folder"] != norm_folder:
            return False
        if favorites_only and pid not in self._favorite_photo_ids:
            return False
        if tag_ids is not None and pid not in tag_ids:
            return False
        if clean_loc and clean_loc not in (
            str(p.get("location_zh") or "").lower(),
            str(p.get("location_en") or "").lower(),
        ):
            return False
        if orientation:
            ori = orientation.strip().lower()
            w = int(p.get("width") or 0)
            h = int(p.get("height") or 0)
            if ori == "landscape" and not (w > 0 and h > 0 and w > h * 1.05):
                return False
            if ori == "portrait" and not (w > 0 and h > 0 and h > w * 1.05):
                return False
            if ori == "square" and not (w > 0 and h > 0 and abs(w - h) <= max(w, h) * 0.05):
                return False
        if file_kind:
            fk = file_kind.strip().lower()
            ext = str(p.get("ext") or "").lower()
            if fk == "raw" and ext not in RAW_IMAGE_EXTS:
                return False
            if fk == "standard" and ext in RAW_IMAGE_EXTS:
                return False
        taken = str(p.get("taken_at") or "")
        if ym:
            clean_ym = ym.strip()
            if clean_ym and not taken.startswith(clean_ym):
                return False
        if date_from:
            df = date_from.strip()
            if df and taken[:10] < df[:10]:
                return False
        if date_to:
            dt = date_to.strip()
            if dt and taken[:10] > dt[:10]:
                return False
        if cull:
            cf = cull.strip().lower()
            if cf == "rated" and self._photo_ratings.get(pid, 0) <= 0:
                return False
            if cf == "rejected" and pid not in self._rejected_photo_ids:
                return False
            if cf == "hide_rejected" and pid in self._rejected_photo_ids:
                return False
        if color_hex:
            pal = self._photo_colors.get(pid, ())
            if color_match_score(color_hex, pal) <= 0.0:
                return False
        if collection_id is not None:
            col_set = self._collection_photo_ids.get(int(collection_id), set())
            if pid not in col_set:
                return False
        if person_id is not None:
            per_set = self._person_to_photo_ids.get(int(person_id), set())
            if pid not in per_set:
                return False
        if asset_kind:
            ak = asset_kind.strip().lower()
            if ak == "screenshots" and not self._is_screenshot_or_doc_locked(p):
                return False
            if ak == "photos" and self._is_screenshot_or_doc_locked(p):
                return False
        return True

    def get_photo(self, photo_id: int) -> Optional[dict[str, Any]]:
        with self._mem_lock:
            idx = self._id_to_idx.get(photo_id)
            if idx is None:
                return None
            return self._enrich_photo(self._photos[idx])

    def get_video(self, video_id: int) -> Optional[dict[str, Any]]:
        with self._mem_lock:
            v = self._video_by_id.get(video_id)
            return dict(v) if v is not None else None

    def get_video_frame_path(self, frame_id: int) -> Path:
        return self.video_thumbs_dir / f"{frame_id}.webp"

    @property
    def total_photos(self) -> int:
        with self._mem_lock:
            return len(self._photos)

    @property
    def total_videos(self) -> int:
        with self._mem_lock:
            seen: set[tuple[int, int, int, float]] = set()
            for sig in self._video_dedup_sigs:
                seen.add(sig)
            return len(seen)

    @property
    def total_people(self) -> int:
        with self._mem_lock:
            return len(self._persons)

    @property
    def total_favorites(self) -> int:
        with self._mem_lock:
            return len(self._favorite_photo_ids)

    def list_tags(self) -> list[dict[str, Any]]:
        with self._mem_lock:
            out = [
                {"tag": t, "count": len(pids)}
                for t, pids in self._tag_to_photo_ids.items()
                if pids
            ]
        out.sort(key=lambda x: (-int(x["count"]), str(x["tag"])))
        return out

    def list_locations(self) -> list[dict[str, Any]]:
        """Return aggregated offline GPS city counts sorted by photo count descending."""
        counts: dict[str, dict[str, Any]] = {}
        with self._mem_lock:
            seen_sigs: set[tuple[int, int, int, bytes]] = set()
            for i, p in enumerate(self._photos):
                loc_zh = str(p.get("location_zh") or "").strip()
                if not loc_zh:
                    continue
                sig = self._dedup_sigs[i]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                entry = counts.get(loc_zh)
                if entry is None:
                    counts[loc_zh] = {
                        "location": loc_zh,
                        "location_zh": loc_zh,
                        "location_en": str(p.get("location_en") or loc_zh),
                        "count": 1,
                    }
                else:
                    entry["count"] += 1
        out = list(counts.values())
        out.sort(key=lambda item: (-int(item["count"]), str(item["location_zh"])))
        return out

    def backfill_missing_gps(self) -> int:
        """Populate photo_locations for existing indexed photos without re-encoding."""
        from app.geo_utils import resolve_offline_location, validate_gps_pair
        from app.raw_utils import _extract_exif_meta_and_gps, extract_raw_preview_bytes

        with self._db_lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT p.id, p.path, p.ext, p.mtime_ns
                FROM photos p
                LEFT JOIN photo_locations pl ON pl.photo_id = p.id
                WHERE pl.photo_id IS NULL OR pl.mtime_ns != p.mtime_ns
                """
            ).fetchall()
        if not rows:
            self.set_meta("gps_backfill_needed", "0")
            return 0

        upserts: list[tuple[int, int, Optional[float], Optional[float], str, str, str]] = []
        hit_count = 0
        for r in rows:
            p = Path(r["path"])
            pid = int(r["id"])
            mtime_ns = int(r["mtime_ns"])
            if not p.exists():
                continue
            lat, lon, zh, en, toks = None, None, "", "", ""
            try:
                ext = str(r["ext"] or p.suffix).lower()
                preview = extract_raw_preview_bytes(p) if ext == ".raf" else None
                _t, _ori, gps = _extract_exif_meta_and_gps(p, preview_jpeg=preview)
                valid = validate_gps_pair(*(gps or (None, None)))
                if valid:
                    lat, lon = valid
                    zh, en, toks = resolve_offline_location(lat, lon)
                    hit_count += 1
            except Exception:
                pass
            upserts.append((pid, mtime_ns, lat, lon, zh, en, toks))

        if upserts:
            with self._db_lock, self._connect() as conn:
                conn.executemany(
                    "INSERT OR REPLACE INTO photo_locations "
                    "(photo_id, mtime_ns, lat, lon, location_zh, location_en, location_tokens) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?)",
                    upserts,
                )
                conn.commit()
            if hit_count > 0:
                self.reload_memory_index()
        self.set_meta("gps_backfill_needed", "0")
        return hit_count

    def set_favorites(self, photo_ids: list[int], favorite: bool) -> int:
        with self._mem_lock:
            clean = sorted({int(pid) for pid in photo_ids if int(pid) in self._id_to_idx})
        if not clean:
            return 0
        now = int(time.time())
        chunk = 400
        with self._db_lock, self._connect() as conn:
            if favorite:
                conn.executemany(
                    "INSERT OR IGNORE INTO photo_favorites (photo_id, created_at) VALUES (?, ?)",
                    [(pid, now) for pid in clean],
                )
            else:
                for start in range(0, len(clean), chunk):
                    part = clean[start : start + chunk]
                    ph = ",".join("?" for _ in part)
                    conn.execute(f"DELETE FROM photo_favorites WHERE photo_id IN ({ph})", part)
            conn.commit()
        with self._mem_lock:
            if favorite:
                self._favorite_photo_ids.update(clean)
            else:
                self._favorite_photo_ids.difference_update(clean)
            self._similar_groups_cache = None
        return len(clean)

    def update_tags(
        self,
        photo_ids: list[int],
        add_tags: Optional[list[str]] = None,
        remove_tags: Optional[list[str]] = None,
    ) -> dict[str, Any]:
        with self._mem_lock:
            clean_ids = sorted({int(pid) for pid in photo_ids if int(pid) in self._id_to_idx})
        adds = [t.strip()[:32] for t in (add_tags or []) if t.strip()]
        rems = [t.strip()[:32] for t in (remove_tags or []) if t.strip()]
        if not clean_ids or (not adds and not rems):
            return {"updated": 0, "tags": self.list_tags()}

        now = int(time.time())
        chunk = 400
        with self._db_lock, self._connect() as conn:
            if adds:
                conn.executemany(
                    "INSERT OR IGNORE INTO photo_tags (photo_id, tag, created_at) VALUES (?, ?, ?)",
                    [(pid, tag, now) for pid in clean_ids for tag in adds],
                )
            if rems:
                rt = ",".join("?" for _ in rems)
                for start in range(0, len(clean_ids), chunk):
                    part = clean_ids[start : start + chunk]
                    ph = ",".join("?" for _ in part)
                    conn.execute(
                        f"DELETE FROM photo_tags WHERE photo_id IN ({ph}) AND tag IN ({rt})",
                        [*part, *rems],
                    )
            conn.commit()

        with self._mem_lock:
            for pid in clean_ids:
                cur = list(self._photo_to_tags.get(pid, ()))
                cur_set = set(cur)
                for tag in rems:
                    if tag in cur_set:
                        cur_set.discard(tag)
                        cur = [x for x in cur if x != tag]
                        self._tag_to_photo_ids.get(tag, set()).discard(pid)
                for tag in adds:
                    if tag not in cur_set:
                        cur_set.add(tag)
                        cur.append(tag)
                        self._tag_to_photo_ids.setdefault(tag, set()).add(pid)
                if cur:
                    self._photo_to_tags[pid] = cur
                else:
                    self._photo_to_tags.pop(pid, None)
            for tag in list(self._tag_to_photo_ids):
                if not self._tag_to_photo_ids[tag]:
                    self._tag_to_photo_ids.pop(tag, None)
            self._similar_groups_cache = None

        return {"updated": len(clean_ids), "tags": self.list_tags()}

    @property
    def total_flaws(self) -> int:
        with self._mem_lock:
            seen: set[tuple[int, int, int, bytes]] = set()
            cnt = 0
            for i, p in enumerate(self._photos):
                sig = self._dedup_sigs[i]
                if sig in seen:
                    continue
                seen.add(sig)
                if p["id"] in self._photo_to_flaw:
                    cnt += 1
            return cnt

    @property
    def total_ocr_photos(self) -> int:
        with self._mem_lock:
            return len(self._photo_to_ocr)

    @property
    def total_similar_groups(self) -> int:
        return len(self._get_similar_groups())

    @property
    def cached_similar_groups_count(self) -> int:
        """Non-blocking similar-groups count for status polling."""
        with self._mem_lock:
            if self._similar_groups_cache is not None:
                return len(self._similar_groups_cache)
            if self._sync_active or len(self._photos) > 3000:
                return 0
            return len(self._ensure_similar_clusters_locked())

    @property
    def avg_image_ms(self) -> float:
        with self._mem_lock:
            return self._avg_image_ms

    def _save_thumb(self, photo_id: int, img: Image.Image) -> None:
        _save_webp_thumb(self.thumbs_dir / f"{photo_id}.webp", img)

    def _prepare_item(self, folder: str, path: Path) -> Optional[dict[str, Any]]:
        try:
            img, meta = load_photo_and_meta(path, max_decode_edge=960)
        except Exception:
            return None
        if meta["width"] < MIN_DIMENSION_PX or meta["height"] < MIN_DIMENSION_PX:
            return None
        thumb = img.copy()
        thumb.thumbnail((THUMB_MAX_EDGE, THUMB_MAX_EDGE), Image.Resampling.BILINEAR)
        tensor = preprocess_image(img)
        return {
            "folder": folder,
            "album_name": Path(folder).name or folder,
            "path": normalize_file_path(path),
            "filename": path.name,
            "ext": path.suffix.lower(),
            "thumb": thumb,
            "tensor": tensor,
            "meta": meta,
        }

    def sync_folders(
        self,
        folders: Optional[Iterable[str | Path]] = None,
        progress_cb: Optional[Callable[[dict[str, Any]], None]] = None,
        analyze_photos: bool = True,
        index_videos: bool = True,
        index_ocr: bool = True,
    ) -> dict[str, Any]:
        """Incrementally index photos, face clusters, quality flaws, and video keyframes."""
        if self.engine is None:
            raise RuntimeError("NPU inference engine is not attached to PhotoIndexer")

        with self._index_lock:
            self._sync_active = True
            try:
                if folders is None:
                    target_folders = [f["folder"] for f in self.get_folders()]
                else:
                    target_folders = [self.register_folder(f) for f in folders]

                with self._db_lock, self._connect() as conn:
                    existing_rows = conn.execute(
                        "SELECT id, path, folder, mtime_ns, size_bytes, embedding FROM photos"
                    ).fetchall()
                existing_map = {
                    r["path"]: (
                        int(r["id"]),
                        int(r["mtime_ns"]),
                        int(r["size_bytes"]),
                        r["folder"],
                        self._is_valid_emb_blob(r["embedding"]),
                    )
                    for r in existing_rows
                }

                to_process: list[tuple[str, Path]] = []
                seen_in_targets: set[str] = set()
                for folder in target_folders:
                    for p in scan_folder_images(folder):
                        norm_p = normalize_file_path(p)
                        seen_in_targets.add(norm_p)
                        try:
                            st = p.stat()
                        except OSError:
                            continue
                        prev = existing_map.get(norm_p)
                        thumb_ok = (
                            prev is not None and (self.thumbs_dir / f"{prev[0]}.webp").exists()
                        )
                        if (
                            prev is not None
                            and prev[1] == st.st_mtime_ns
                            and prev[2] == st.st_size
                            and prev[3] == folder
                            and prev[4]
                            and thumb_ok
                        ):
                            continue
                        to_process.append((folder, p))

                deleted_ids: list[int] = []
                target_set = set(target_folders)
                for p_str, (pid, _, _, f_str, _) in existing_map.items():
                    if f_str in target_set and p_str not in seen_in_targets:
                        deleted_ids.append(pid)

                deleted_fids: list[int] = []
                if deleted_ids:
                    with self._db_lock, self._connect() as conn:
                        deleted_fids = self._delete_photo_rows_tx(conn, deleted_ids)
                        conn.commit()
                    for pid in deleted_ids:
                        (self.thumbs_dir / f"{pid}.webp").unlink(missing_ok=True)
                    for fid in deleted_fids:
                        (self.faces_dir / f"{fid}.webp").unlink(missing_ok=True)

                total = len(to_process)
                t_start = time.perf_counter()
                indexed_count = 0
                skipped_count = 0
                ms_accum = 0.0

                with self._progress_lock:
                    self._progress = {
                        "indexing": True,
                        "current_album": Path(target_folders[0]).name if target_folders else "",
                        "processed": 0,
                        "total": total,
                        "speed_per_sec": 0.0,
                        "eta_seconds": 0,
                        "last_error": None,
                    }

                if total > 0:
                    pending_batch: list[tuple] = []
                    micro_items: list[tuple[int, str, dict[str, Any]]] = []
                    use_batch_api = hasattr(self.engine, "encode_tensors_batch")

                    def _build_photo_row(item: dict[str, Any], emb: np.ndarray) -> tuple:
                        meta = item["meta"]
                        return (
                            item["path"],
                            item["folder"],
                            item["album_name"],
                            item["filename"],
                            item["ext"],
                            meta["mtime_ns"],
                            meta["size_bytes"],
                            meta["width"],
                            meta["height"],
                            meta["taken_at"],
                            emb.astype(np.float32).tobytes(),
                            item["thumb"],
                            (
                                meta.get("lat"),
                                meta.get("lon"),
                                meta.get("location_zh", ""),
                                meta.get("location_en", ""),
                                meta.get("location_tokens", ""),
                            ),
                        )

                    def _flush_encode_micro(done_count: int) -> None:
                        nonlocal ms_accum, indexed_count, skipped_count
                        if not micro_items:
                            return
                        try:
                            vecs, total_ms = self.engine.encode_tensors_batch(  # type: ignore[union-attr]
                                [m[2]["tensor"] for m in micro_items]
                            )
                            per_ms = total_ms / max(1, len(vecs))
                            for (_sidx, _alb, item), emb in zip(micro_items, vecs):
                                ms_accum += per_ms
                                indexed_count += 1
                                pending_batch.append(_build_photo_row(item, emb))
                        except Exception as batch_exc:
                            for _sidx, _alb, item in micro_items:
                                try:
                                    emb, infer_ms = self.engine.encode_tensor(item["tensor"])  # type: ignore[union-attr]
                                    ms_accum += infer_ms
                                    indexed_count += 1
                                    pending_batch.append(_build_photo_row(item, emb))
                                except Exception as exc:
                                    skipped_count += 1
                                    with self._progress_lock:
                                        self._progress["last_error"] = str(exc or batch_exc)[:160]
                        micro_items.clear()

                    with ThreadPoolExecutor(max_workers=6) as pool:
                        prep_iter = pool.map(
                            lambda pair: self._prepare_item(pair[0], pair[1]), to_process
                        )
                        for step_idx, (pair, item) in enumerate(
                            zip(to_process, prep_iter), start=1
                        ):
                            cur_album = Path(pair[0]).name or pair[0]
                            if item is None:
                                skipped_count += 1
                            elif use_batch_api:
                                micro_items.append((step_idx, cur_album, item))
                                if len(micro_items) >= 8:
                                    _flush_encode_micro(step_idx)
                            else:
                                try:
                                    if hasattr(self.engine, "encode_tensor"):
                                        emb, infer_ms = self.engine.encode_tensor(item["tensor"])
                                    else:
                                        emb, infer_ms = self.engine.encode_image(item["thumb"])
                                    ms_accum += infer_ms
                                    indexed_count += 1
                                    pending_batch.append(_build_photo_row(item, emb))
                                except Exception as exc:
                                    skipped_count += 1
                                    with self._progress_lock:
                                        self._progress["last_error"] = str(exc)[:160]

                            if step_idx == total and micro_items:
                                _flush_encode_micro(step_idx)

                            if len(pending_batch) >= 24 or step_idx == total:
                                if pending_batch:
                                    self._commit_batch(pending_batch)
                                    pending_batch.clear()

                            self._wait_if_paused_and_throttle(0.06)

                            elapsed = max(0.05, time.perf_counter() - t_start)
                            speed = step_idx / elapsed
                            eta = int((total - step_idx) / speed) if speed > 0 else 0
                            with self._progress_lock:
                                self._progress.update(
                                    {
                                        "indexing": True,
                                        "current_album": cur_album,
                                        "processed": step_idx,
                                        "total": total,
                                        "speed_per_sec": round(speed, 1),
                                        "eta_seconds": eta,
                                    }
                                )
                            if progress_cb is not None and (
                                step_idx % 25 == 0 or step_idx == total
                            ):
                                progress_cb(self.get_progress())

                            # Reload early at 24 photos so users see thumbnails immediately!
                            if (step_idx == 24 or step_idx % 60 == 0) and step_idx < total:
                                self.reload_memory_index()

                if indexed_count > 0:
                    avg_ms = ms_accum / indexed_count
                    self._avg_image_ms = round(avg_ms, 2)
                    self.set_meta("avg_image_ms", str(self._avg_image_ms))

                self.reload_memory_index()

                analyzed_count = 0
                if analyze_photos:
                    analyzed_count = self.analyze_pending_photos()
                elif deleted_fids:
                    self.recluster_faces()

                video_stats = {"indexed": 0, "deleted": 0}
                if index_videos and (
                    hasattr(self.engine, "encode_tensor") or hasattr(self.engine, "encode_image")
                ):
                    video_stats = self.sync_videos(target_folders)

                ocr_analyzed = 0
                if (
                    index_ocr
                    and self.ocr_analyzer is not None
                    and getattr(self.ocr_analyzer, "available", True)
                ):
                    ocr_analyzed = self.analyze_pending_ocr(progress_cb=progress_cb)
                    if ocr_analyzed > 0:
                        self.recheck_overexposed_flaws(force=True)

                self.reload_memory_index()
                self.analyze_pending_anime()

                return {
                    "indexed": indexed_count,
                    "skipped": skipped_count,
                    "deleted": len(deleted_ids),
                    "analyzed": analyzed_count,
                    "ocr_analyzed": ocr_analyzed,
                    "total_ocr_photos": self.total_ocr_photos,
                    "videos_indexed": video_stats["indexed"],
                    "videos_deleted": video_stats["deleted"],
                    "total_photos": self.total_photos,
                    "total_videos": self.total_videos,
                    "total_people": self.total_people,
                    "total_flaws": self.total_flaws,
                    "elapsed_s": round(time.perf_counter() - t_start, 2),
                    "avg_image_ms": self._avg_image_ms,
                }
            finally:
                self._sync_active = False
                with self._progress_lock:
                    self._progress["indexing"] = False

    def _commit_analysis_batch(
        self, batch: list[dict[str, Any]]
    ) -> tuple[bool, list[int], list[tuple[int, list[float], Image.Image]]]:
        any_face_change = False
        old_face_ids: list[int] = []
        avatars_to_save: list[tuple[int, list[float], Image.Image]] = []

        with self._db_lock, self._connect() as conn:
            for item in batch:
                pid = item["pid"]
                mtime_ns = item["mtime_ns"]
                img = item["img"]
                faces = item["faces"]
                flaw = item["flaw"]

                old_rows = conn.execute(
                    "SELECT id FROM photo_faces WHERE photo_id = ?", (pid,)
                ).fetchall()
                if old_rows:
                    any_face_change = True
                    old_face_ids.extend(int(r["id"]) for r in old_rows)
                conn.execute("DELETE FROM photo_faces WHERE photo_id = ?", (pid,))

                for f in faces:
                    any_face_change = True
                    cur = conn.execute(
                        """
                        INSERT INTO photo_faces (
                            photo_id, person_id, det_score, bbox_json,
                            face_size_px, sharpness, is_blink, embedding
                        ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            pid,
                            float(f["det_score"]),
                            json.dumps(f["bbox_norm"]),
                            float(f["face_size_px"]),
                            float(f["sharpness"]),
                            1 if f["is_blink"] else 0,
                            np.asarray(f["embedding"], dtype=np.float32).tobytes(),
                        ),
                    )
                    fid = int(cur.lastrowid)
                    if img is not None:
                        avatars_to_save.append((fid, f["bbox_norm"], img))

                if flaw is not None:
                    prev_flaw = conn.execute(
                        "SELECT dismissed FROM photo_flaws WHERE photo_id = ?", (pid,)
                    ).fetchone()
                    dismissed = int(prev_flaw["dismissed"]) if prev_flaw else 0
                    conn.execute(
                        """
                        INSERT INTO photo_flaws (
                            photo_id, flaw_type, flaw_tags, flaw_score, detail_label, dismissed
                        ) VALUES (?, ?, ?, ?, ?, ?)
                        ON CONFLICT(photo_id) DO UPDATE SET
                            flaw_type = excluded.flaw_type,
                            flaw_tags = excluded.flaw_tags,
                            flaw_score = excluded.flaw_score,
                            detail_label = excluded.detail_label
                        """,
                        (
                            pid,
                            flaw["flaw_type"],
                            flaw["flaw_tags"],
                            float(flaw["flaw_score"]),
                            flaw["detail_label"],
                            dismissed,
                        ),
                    )
                else:
                    conn.execute("DELETE FROM photo_flaws WHERE photo_id = ?", (pid,))

                conn.execute(
                    """
                    INSERT INTO photo_analysis_state (photo_id, mtime_ns, faces_done)
                    VALUES (?, ?, ?)
                    ON CONFLICT(photo_id) DO UPDATE SET
                        mtime_ns = excluded.mtime_ns,
                        faces_done = excluded.faces_done
                    """,
                    (pid, mtime_ns, 1 if item.get("faces_done", False) else 0),
                )
            conn.commit()
        return any_face_change, old_face_ids, avatars_to_save

    def analyze_pending_photos(
        self,
        progress_cb: Optional[Callable[[dict[str, Any]], None]] = None,
    ) -> int:
        """Run quality flaw detection and face analysis on photos lacking up-to-date analysis."""
        has_face_analyzer = self.face_analyzer is not None
        where_clause = (
            "s.photo_id IS NULL OR s.mtime_ns != p.mtime_ns OR s.faces_done = 0"
            if has_face_analyzer
            else "s.photo_id IS NULL OR s.mtime_ns != p.mtime_ns"
        )
        with self._db_lock, self._connect() as conn:
            pending_rows = conn.execute(
                f"""
                SELECT p.id, p.path, p.album_name, p.mtime_ns
                FROM photos p
                LEFT JOIN photo_analysis_state s ON s.photo_id = p.id
                WHERE {where_clause}
                ORDER BY p.id ASC
                """
            ).fetchall()

        total = len(pending_rows)
        if total == 0:
            return 0

        t_start = time.perf_counter()
        analyzed = 0
        any_face_change = False
        pending_batch: list[dict[str, Any]] = []

        for step_idx, row in enumerate(pending_rows, start=1):
            pid = int(row["id"])
            mtime_ns = int(row["mtime_ns"])
            album = str(row["album_name"] or "相册")

            img: Optional[Image.Image] = None
            thumb_path = self.thumbs_dir / f"{pid}.webp"
            try:
                if thumb_path.exists():
                    with Image.open(thumb_path) as im:
                        img = im.convert("RGB")
                else:
                    src = Path(row["path"])
                    if src.exists():
                        loaded, _ = load_photo_and_meta(src, max_decode_edge=480)
                        img = loaded
            except Exception:
                img = None

            faces: list[dict[str, Any]] = []
            flaw: Optional[dict[str, Any]] = None
            if img is not None:
                if self.face_analyzer is not None:
                    try:
                        faces = self.face_analyzer.detect_and_encode(img)
                    except Exception:
                        faces = []
                with self._mem_lock:
                    has_ocr = bool(self._photo_to_ocr.get(pid))
                flaw = analyze_photo_quality(img, faces, has_ocr_text=has_ocr)

            pending_batch.append(
                {
                    "pid": pid,
                    "mtime_ns": mtime_ns,
                    "img": img,
                    "faces": faces,
                    "flaw": flaw,
                    "faces_done": has_face_analyzer,
                }
            )
            analyzed += 1

            if len(pending_batch) >= 64 or step_idx == total:
                changed, old_fids, avatars = self._commit_analysis_batch(pending_batch)
                any_face_change = any_face_change or changed
                for old_fid in old_fids:
                    (self.faces_dir / f"{old_fid}.webp").unlink(missing_ok=True)
                for fid, bbox_norm, src_im in avatars:
                    save_face_avatar(src_im, bbox_norm, self.faces_dir / f"{fid}.webp")
                pending_batch.clear()

            elapsed = max(0.05, time.perf_counter() - t_start)
            speed = step_idx / elapsed
            with self._progress_lock:
                self._progress.update(
                    {
                        "indexing": step_idx < total,
                        "current_album": f"分析「{album}」",
                        "processed": step_idx,
                        "total": total,
                        "speed_per_sec": round(speed, 1),
                        "eta_seconds": int((total - step_idx) / speed) if speed > 0 else 0,
                    }
                )
            if progress_cb is not None and (step_idx % 50 == 0 or step_idx == total):
                progress_cb(self.get_progress())

        if any_face_change:
            self.recluster_faces()
        else:
            self.reload_memory_index()
        return analyzed

    def recheck_overexposed_flaws(self, force: bool = False) -> int:
        """Re-evaluate existing overexposed flags under v2 white-background rules."""
        if not force and self.get_meta("quality_rules_version", "") == QUALITY_RULES_VERSION:
            return 0

        with self._db_lock, self._connect() as conn:
            rows = conn.execute(
                """
                SELECT pf.photo_id, pf.flaw_type, pf.flaw_tags, pf.flaw_score,
                       pf.detail_label, p.path, COALESCE(po.ocr_text, '') AS ocr_text
                FROM photo_flaws pf
                JOIN photos p ON p.id = pf.photo_id
                LEFT JOIN photo_ocr po ON po.photo_id = pf.photo_id
                WHERE pf.dismissed = 0 AND pf.flaw_tags LIKE '%overexposed%'
                """
            ).fetchall()

        label_map = {
            "blur": "疑似模糊虚焦",
            "underexposed": "画面过暗",
            "overexposed": "高光过曝",
            "blink": "疑似闭眼",
        }
        updated_rows: list[tuple[int, str, str, float, str]] = []
        delete_ids: list[int] = []

        for r in rows:
            pid = int(r["photo_id"])
            img: Optional[Image.Image] = None
            thumb_path = self.thumbs_dir / f"{pid}.webp"
            try:
                if thumb_path.exists():
                    with Image.open(thumb_path) as im:
                        img = im.convert("RGB")
                else:
                    src = Path(r["path"])
                    if src.exists():
                        img, _ = load_photo_and_meta(src, max_decode_edge=480)
            except Exception:
                img = None
            if img is None:
                continue

            has_ocr = bool(str(r["ocr_text"] or "").strip())
            re_eval = analyze_photo_quality(img, has_ocr_text=has_ocr)
            new_tags = (
                set(str(re_eval["flaw_tags"]).split(",")) if re_eval is not None else set()
            )
            if "overexposed" in new_tags:
                continue

            old_tags = [t for t in str(r["flaw_tags"]).split(",") if t and t != "overexposed"]
            if not old_tags:
                delete_ids.append(pid)
            else:
                new_primary = old_tags[0]
                new_label = " · ".join(label_map.get(t, t) for t in old_tags)
                score_val = float(re_eval["flaw_score"]) if re_eval else float(r["flaw_score"])
                updated_rows.append((pid, new_primary, ",".join(old_tags), score_val, new_label))

        if delete_ids or updated_rows:
            with self._db_lock, self._connect() as conn:
                if delete_ids:
                    ph = ",".join("?" for _ in delete_ids)
                    conn.execute(f"DELETE FROM photo_flaws WHERE photo_id IN ({ph})", delete_ids)
                for pid, ptype, ptags, pscore, plabel in updated_rows:
                    conn.execute(
                        """
                        UPDATE photo_flaws
                        SET flaw_type = ?, flaw_tags = ?, flaw_score = ?, detail_label = ?
                        WHERE photo_id = ?
                        """,
                        (ptype, ptags, pscore, plabel, pid),
                    )
                conn.commit()
            self.reload_memory_index()

        self.set_meta("quality_rules_version", QUALITY_RULES_VERSION)
        return len(delete_ids) + len(updated_rows)

    def set_anime_analyzer(self, analyzer: Optional[AnimeTagger]) -> None:
        with self._anime_lock:
            previous = self._anime_analyzer
            if previous is analyzer:
                return
            self._anime_analyzer = analyzer
            self._anime_status = {}
            with self._db_lock, self._connect() as conn:
                rows = conn.execute(
                    """
                    SELECT a.photo_id, a.mtime_ns, a.tags FROM photo_anime a
                    JOIN photos p ON p.id=a.photo_id
                    AND p.mtime_ns=a.mtime_ns WHERE a.version=? AND a.tags != ''
                    """,
                    (ANIME_INDEX_VERSION,),
                ).fetchall() if analyzer is not None else []
            with self._mem_lock:
                self._anime_tags = {
                    int(row[0]): (int(row[1]), parse_stored_tags(row[2])) for row in rows
                }
        if previous is not None:
            previous.close()

    def _anime_tags_for(self, item: dict[str, Any]) -> dict[str, float]:
        cached = self._anime_tags.get(item["id"])
        return cached[1] if cached is not None and cached[0] == item["mtime_ns"] else {}

    def _match_anime_tags_semantically(
        self, q_vec: np.ndarray, engine: Any
    ) -> dict[str, float]:
        """Match free-form Chinese/English queries against anime tags present in the library."""
        if q_vec.ndim != 1 or q_vec.shape[0] < 128 or not self._anime_tags:
            return {}
        dim = int(q_vec.shape[0])
        ignore = {
            "1girl", "1boy", "2girls", "solo", "highres", "absurdres", "commentary_request",
            "looking_at_viewer", "simple_background", "white_background", "upper_body",
            "photorealistic", "realistic", "photo_(medium)", "cosplay",
        }
        with self._mem_lock:
            freq: dict[str, int] = {}
            for _mtime, tag_map in self._anime_tags.values():
                for tag in tag_map:
                    if tag not in ignore:
                        freq[tag] = freq.get(tag, 0) + 1
        if not freq:
            return {}
        top_tags = sorted(freq.keys(), key=lambda t: freq[t], reverse=True)[:400]

        with self._anime_tag_emb_lock:
            if self._anime_tag_emb_dim != dim:
                self._anime_tag_emb_cache.clear()
                self._anime_tag_emb_dim = dim
            missing = [t for t in top_tags if t not in self._anime_tag_emb_cache]
        # Encode missing tags outside the lock (bounded per call so first search stays fast).
        for tag in missing[:96]:
            label = tag.replace("_", " ").replace("(", " ").replace(")", " ").strip()
            if not label:
                continue
            try:
                vec = _encode_query_vec(engine, label)
            except Exception:
                break
            if vec.ndim == 1 and vec.shape[0] == dim:
                norm = float(np.linalg.norm(vec))
                if norm > 1e-8:
                    vec = (vec / norm).astype(np.float32, copy=False)
                    with self._anime_tag_emb_lock:
                        if self._anime_tag_emb_dim == dim:
                            self._anime_tag_emb_cache[tag] = vec

        q_norm = float(np.linalg.norm(q_vec))
        if q_norm <= 1e-8:
            return {}
        qn = (q_vec / q_norm).astype(np.float32, copy=False)

        with self._anime_tag_emb_lock:
            pairs = [
                (t, self._anime_tag_emb_cache[t])
                for t in top_tags
                if t in self._anime_tag_emb_cache
            ]
        if not pairs:
            return {}
        mat = np.stack([v for _, v in pairs], axis=0)
        sims = mat @ qn
        best = np.flatnonzero(sims >= 0.28)
        if best.size == 0:
            return {}
        ranked = sorted(best.tolist(), key=lambda i: float(sims[i]), reverse=True)[:6]
        return {
            pairs[i][0]: min(1.0, max(0.1, (float(sims[i]) - 0.24) / 0.30))
            for i in ranked
        }

    def anime_status(self) -> dict[str, Any]:
        with self._anime_lock:
            return dict(self._anime_status)

    def analyze_pending_anime(self) -> int:
        """Backfill independently of the core embedding, OCR, and face analysis."""
        with self._anime_lock:
            analyzer = self._anime_analyzer
            if analyzer is None or self._anime_running:
                return 0
            self._anime_running = True
            self._anime_status = {"running": True, "done": 0, "total": 0}
        completed = 0
        try:
            with self._db_lock, self._connect() as conn:
                rows = conn.execute(
                    """
                    SELECT p.id, p.path, p.mtime_ns FROM photos p
                    LEFT JOIN photo_anime a ON a.photo_id=p.id
                    WHERE a.photo_id IS NULL OR a.mtime_ns != p.mtime_ns OR a.version != ?
                    ORDER BY p.id
                    """,
                    (ANIME_INDEX_VERSION,),
                ).fetchall()
            total = len(rows)
            with self._anime_lock:
                if self._anime_analyzer is not analyzer:
                    return 0
                self._anime_status["total"] = total
            for i in range(0, total, 16):
                batch = []
                for row in rows[i:i + 16]:
                    with self._anime_lock:
                        if self._anime_analyzer is not analyzer:
                            return completed
                    photo_id, path, mtime = row
                    try:
                        img, meta = load_photo_and_meta(
                            Path(path), max_decode_edge=640, preserve_alpha=True
                        )
                        if meta["mtime_ns"] != mtime:
                            continue
                    except (OSError, ValueError):
                        # Offline drives or unreadable files are retried on a later scan.
                        continue
                    tags = analyzer.predict(img)
                    batch.append((photo_id, mtime, tags))
                with self._anime_lock:
                    if self._anime_analyzer is not analyzer:
                        return completed
                    current = []
                    with self._db_lock, self._connect() as conn:
                        for photo_id, mtime, tags in batch:
                            cursor = conn.execute(
                                """
                                INSERT INTO photo_anime (photo_id, mtime_ns, version, tags)
                                SELECT id, mtime_ns, ?, ? FROM photos WHERE id=? AND mtime_ns=?
                                ON CONFLICT(photo_id) DO UPDATE SET mtime_ns=excluded.mtime_ns,
                                    version=excluded.version, tags=excluded.tags
                                """,
                                (ANIME_INDEX_VERSION, "\n".join(tags), photo_id, mtime),
                            )
                            if cursor.rowcount:
                                current.append((photo_id, mtime, tags))
                    with self._mem_lock:
                        for photo_id, mtime, tags in current:
                            parsed_tags = parse_stored_tags(tags)
                            if parsed_tags:
                                self._anime_tags[photo_id] = (mtime, parsed_tags)
                            else:
                                self._anime_tags.pop(photo_id, None)
                    completed += len(current)
                    self._anime_status["done"] = min(i + 16, total)
            return completed
        except Exception as exc:
            with self._anime_lock:
                if self._anime_analyzer is analyzer:
                    self._anime_status["error"] = str(exc)[:200]
            return completed
        finally:
            with self._anime_lock:
                self._anime_running = False
                if self._anime_analyzer is analyzer:
                    self._anime_status["running"] = False

    def _commit_ocr_batch(self, batch: list[tuple[int, int, str]]) -> None:
        if not batch:
            return
        with self._db_lock, self._connect() as conn:
            conn.executemany(
                """
                INSERT INTO photo_ocr (photo_id, mtime_ns, ocr_text) VALUES (?, ?, ?)
                ON CONFLICT(photo_id) DO UPDATE SET
                    mtime_ns = excluded.mtime_ns,
                    ocr_text = excluded.ocr_text
                """,
                batch,
            )
            conn.commit()

    def analyze_pending_ocr(
        self,
        progress_cb: Optional[Callable[[dict[str, Any]], None]] = None,
        max_items: Optional[int] = None,
    ) -> int:
        """Incrementally extract offline OCR text for photos missing current-mtime OCR."""
        if self.ocr_analyzer is None or not getattr(self.ocr_analyzer, "available", True):
            return 0

        with self._db_lock, self._connect() as conn:
            sql = """
                SELECT p.id, p.path, p.album_name, p.mtime_ns
                FROM photos p
                LEFT JOIN photo_ocr o ON o.photo_id = p.id
                WHERE o.photo_id IS NULL OR o.mtime_ns != p.mtime_ns
                ORDER BY p.taken_at DESC, p.id DESC
            """
            if max_items is not None and max_items > 0:
                pending_rows = conn.execute(f"{sql} LIMIT ?", (int(max_items),)).fetchall()
            else:
                pending_rows = conn.execute(sql).fetchall()

        total = len(pending_rows)
        if total == 0:
            return 0

        t_start = time.perf_counter()
        analyzed = 0
        pending_batch: list[tuple[int, int, str]] = []

        for step_idx, row in enumerate(pending_rows, start=1):
            pid = int(row["id"])
            mtime_ns = int(row["mtime_ns"])
            album = str(row["album_name"] or "相册")
            ocr_text = ""

            try:
                src = Path(row["path"])
                if src.exists():
                    loaded, _ = load_photo_and_meta(src, max_decode_edge=1280)
                    ocr_text = str(self.ocr_analyzer.extract_text(loaded) or "").strip()
            except Exception:
                ocr_text = ""

            pending_batch.append((pid, mtime_ns, ocr_text))
            analyzed += 1

            if len(pending_batch) >= 16 or step_idx == total:
                self._commit_ocr_batch(pending_batch)
                pending_batch.clear()

            if step_idx % 64 == 0 and step_idx < total:
                self.reload_memory_index()

            elapsed = max(0.05, time.perf_counter() - t_start)
            speed = step_idx / elapsed
            with self._progress_lock:
                self._progress.update(
                    {
                        "indexing": step_idx < total,
                        "current_album": f"识别文字「{album}」",
                        "processed": step_idx,
                        "total": total,
                        "speed_per_sec": round(speed, 1),
                        "eta_seconds": int((total - step_idx) / speed) if speed > 0 else 0,
                    }
                )
            if progress_cb is not None and (step_idx % 50 == 0 or step_idx == total):
                progress_cb(self.get_progress())

        self.reload_memory_index()
        return analyzed

    def recluster_faces(self) -> int:
        """Cluster all extracted face embeddings into people while preserving custom names."""
        with self._mem_lock:
            sig_by_pid = {p["id"]: self._dedup_sigs[i] for i, p in enumerate(self._photos)}

        with self._db_lock, self._connect() as conn:
            face_rows = conn.execute(
                """
                SELECT id, photo_id, det_score, bbox_json, face_size_px, sharpness, embedding
                FROM photo_faces
                ORDER BY id ASC
                """
            ).fetchall()
            name_rows = conn.execute(
                "SELECT name, rep_embedding FROM person_names ORDER BY updated_at DESC"
            ).fetchall()
            merge_rows = conn.execute(
                "SELECT rep_a, rep_b, target_name FROM person_merges ORDER BY created_at ASC"
            ).fetchall()

        faces_payload: list[dict[str, Any]] = []
        face_meta_by_id: dict[int, tuple[int, str, float]] = {}
        for r in face_rows:
            pid = int(r["photo_id"])
            fid = int(r["id"])
            sig = sig_by_pid.get(pid, (pid,))
            emb = np.frombuffer(r["embedding"], dtype=np.float32)
            norm = float(np.linalg.norm(emb))
            if norm > 0:
                emb = emb / norm
            faces_payload.append(
                {
                    "face_id": fid,
                    "photo_id": pid,
                    "dedup_sig": sig,
                    "det_score": float(r["det_score"]),
                    "face_size_px": float(r["face_size_px"]),
                    "sharpness": float(r["sharpness"]),
                    "embedding": emb,
                }
            )
            face_meta_by_id[fid] = (pid, str(r["bbox_json"]), float(r["face_size_px"]))

        saved_names = [
            {
                "name": r["name"],
                "rep_embedding": np.frombuffer(r["rep_embedding"], dtype=np.float32),
            }
            for r in name_rows
        ]

        clusters = cluster_face_embeddings(faces_payload, saved_names)

        # Replay persisted manual person merges so re-clustering never splits merged people again.
        if clusters and merge_rows:
            face_vec_by_id = {int(f["face_id"]): f["embedding"] for f in faces_payload}
            face_sig_by_id = {int(f["face_id"]): f["dedup_sig"] for f in faces_payload}
            for mr in merge_rows:
                ra = np.frombuffer(mr["rep_a"], dtype=np.float32)
                rb = np.frombuffer(mr["rep_b"], dtype=np.float32)
                t_name = str(mr["target_name"] or "").strip()
                best_a = max(
                    range(len(clusters)),
                    key=lambda idx: float(clusters[idx]["rep_embedding"] @ ra),
                )
                best_b = max(
                    range(len(clusters)),
                    key=lambda idx: float(clusters[idx]["rep_embedding"] @ rb),
                )
                if (
                    best_a != best_b
                    and float(clusters[best_a]["rep_embedding"] @ ra) >= 0.62
                    and float(clusters[best_b]["rep_embedding"] @ rb) >= 0.62
                ):
                    keep_idx, drop_idx = (
                        (best_a, best_b)
                        if clusters[best_a]["photo_count"] >= clusters[best_b]["photo_count"]
                        else (best_b, best_a)
                    )
                    keep = clusters[keep_idx]
                    drop = clusters.pop(drop_idx)
                    merged_fids = list(dict.fromkeys([*keep["face_ids"], *drop["face_ids"]]))
                    keep["face_ids"] = merged_fids
                    keep["photo_count"] = len(
                        {face_sig_by_id[fid] for fid in merged_fids if fid in face_sig_by_id}
                    )
                    vecs = [face_vec_by_id[fid] for fid in merged_fids if fid in face_vec_by_id]
                    if vecs:
                        rep = np.mean(vecs, axis=0).astype(np.float32)
                        rn = float(np.linalg.norm(rep))
                        keep["rep_embedding"] = (rep / rn) if rn > 0 else rep
                    if not keep["name"]:
                        keep["name"] = str(drop["name"] or "").strip() or t_name
            clusters.sort(key=lambda c: c["photo_count"], reverse=True)

        with self._db_lock, self._connect() as conn:
            conn.execute("UPDATE photo_faces SET person_id = NULL")
            conn.execute("DELETE FROM persons")
            for cl in clusters:
                cur = conn.execute(
                    """
                    INSERT INTO persons (name, cover_face_id, photo_count, rep_embedding)
                    VALUES (?, ?, ?, ?)
                    """,
                    (
                        cl["name"],
                        int(cl["cover_face_id"]),
                        int(cl["photo_count"]),
                        cl["rep_embedding"].astype(np.float32).tobytes(),
                    ),
                )
                person_id = int(cur.lastrowid)
                fids = cl["face_ids"]
                if fids:
                    for start in range(0, len(fids), 400):
                        part = fids[start : start + 400]
                        ph = ",".join("?" for _ in part)
                        conn.execute(
                            f"UPDATE photo_faces SET person_id = ? WHERE id IN ({ph})",
                            [person_id, *part],
                        )
            conn.commit()

        # Upgrade cover avatars from original full-res images when a cover face was small.
        for cl in clusters:
            cfid = int(cl["cover_face_id"])
            meta_entry = face_meta_by_id.get(cfid)
            avatar_path = self.faces_dir / f"{cfid}.webp"
            if meta_entry and (not avatar_path.exists() or meta_entry[2] < 85.0):
                photo_rec = self.get_photo(meta_entry[0])
                if photo_rec is not None:
                    src_path = Path(photo_rec["path"])
                    if src_path.exists():
                        try:
                            full_im, _ = load_photo_and_meta(src_path, max_decode_edge=1440)
                            save_face_avatar(full_im, json.loads(meta_entry[1]), avatar_path)
                        except Exception:
                            pass

        self.reload_memory_index()
        return len(clusters)

    def sync_videos(
        self,
        folders: Optional[Iterable[str | Path]] = None,
        progress_cb: Optional[Callable[[dict[str, Any]], None]] = None,
    ) -> dict[str, int]:
        """Incrementally index local video files and their representative scene keyframes."""
        if self.engine is None:
            raise RuntimeError("Inference engine is not attached to PhotoIndexer")

        if folders is None:
            target_folders = [f["folder"] for f in self.get_folders()]
        else:
            target_folders = [self.register_folder(f) for f in folders]

        with self._db_lock, self._connect() as conn:
            existing_rows = conn.execute(
                """
                SELECT v.id, v.path, v.folder, v.mtime_ns, v.size_bytes, v.cover_frame_id,
                       COUNT(f.id) AS frame_cnt
                FROM videos v
                LEFT JOIN video_frames f ON f.video_id = v.id
                GROUP BY v.id
                """
            ).fetchall()

        existing_map = {
            r["path"]: (
                int(r["id"]),
                int(r["mtime_ns"]),
                int(r["size_bytes"]),
                r["folder"],
                r["cover_frame_id"],
                int(r["frame_cnt"]),
            )
            for r in existing_rows
        }

        to_process: list[tuple[str, Path]] = []
        seen_paths: set[str] = set()
        for folder in target_folders:
            for vp in scan_folder_videos(folder):
                norm_vp = normalize_file_path(vp)
                seen_paths.add(norm_vp)
                try:
                    st = vp.stat()
                except OSError:
                    continue
                prev = existing_map.get(norm_vp)
                cov_ok = (
                    prev is not None
                    and prev[4] is not None
                    and prev[5] > 0
                    and (self.video_thumbs_dir / f"{prev[4]}.webp").exists()
                )
                if (
                    prev is not None
                    and prev[1] == st.st_mtime_ns
                    and prev[2] == st.st_size
                    and prev[3] == folder
                    and cov_ok
                ):
                    continue
                to_process.append((folder, vp))

        deleted_vids: list[int] = []
        target_set = set(target_folders)
        for p_str, (vid, _, _, f_str, _, _) in existing_map.items():
            if f_str in target_set and p_str not in seen_paths:
                deleted_vids.append(vid)

        deleted_vfids: list[int] = []
        if deleted_vids:
            with self._db_lock, self._connect() as conn:
                for start in range(0, len(deleted_vids), 400):
                    part = deleted_vids[start : start + 400]
                    vh = ",".join("?" for _ in part)
                    deleted_vfids.extend(
                        int(r["id"])
                        for r in conn.execute(
                            f"SELECT id FROM video_frames WHERE video_id IN ({vh})", part
                        ).fetchall()
                    )
                    conn.execute(f"DELETE FROM video_frames WHERE video_id IN ({vh})", part)
                    conn.execute(f"DELETE FROM videos WHERE id IN ({vh})", part)
                conn.commit()
            for vfid in deleted_vfids:
                (self.video_thumbs_dir / f"{vfid}.webp").unlink(missing_ok=True)

        total = len(to_process)
        indexed = 0
        t_start = time.perf_counter()

        def _decode_video(pair: tuple[str, Path]) -> Optional[tuple[dict[str, Any], list]]:
            try:
                return extract_video_keyframes(pair[1])
            except Exception as exc:
                with self._progress_lock:
                    self._progress["last_error"] = f"{pair[1].name}: {str(exc)[:120]}"
                return None

        if total > 0:
            with ThreadPoolExecutor(max_workers=3) as pool:
                decoded_iter = pool.map(_decode_video, to_process)
                for step_idx, ((folder, vp), decoded) in enumerate(
                    zip(to_process, decoded_iter), start=1
                ):
                    album = Path(folder).name or folder
                    if decoded is not None:
                        meta, frames = decoded
                        encoded_frames: list[tuple[int, float, Image.Image, bytes]] = []
                        if frames and hasattr(self.engine, "encode_tensors_batch"):
                            try:
                                vecs, _ = self.engine.encode_tensors_batch(
                                    [preprocess_image(img) for _, img in frames]
                                )
                                for (fidx, (ts_sec, img)), vec in zip(enumerate(frames), vecs):
                                    encoded_frames.append(
                                        (fidx, float(ts_sec), img, vec.astype(np.float32).tobytes())
                                    )
                            except Exception:
                                encoded_frames.clear()
                        if frames and not encoded_frames:
                            for fidx, (ts_sec, img) in enumerate(frames):
                                try:
                                    if hasattr(self.engine, "encode_tensor"):
                                        vec, _ = self.engine.encode_tensor(preprocess_image(img))
                                    else:
                                        vec, _ = self.engine.encode_image(img)
                                    encoded_frames.append(
                                        (fidx, float(ts_sec), img, vec.astype(np.float32).tobytes())
                                    )
                                except Exception:
                                    continue

                        if encoded_frames:
                            norm_vp = normalize_file_path(vp)
                            old_vfids: list[int] = []
                            saved_thumbs: list[tuple[int, Image.Image]] = []
                            with self._db_lock, self._connect() as conn:
                                conn.execute(
                                    """
                                    INSERT INTO videos (
                                        path, folder, album_name, filename, ext,
                                        mtime_ns, size_bytes, width, height, duration_sec, taken_at
                                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                    ON CONFLICT(path) DO UPDATE SET
                                        folder = excluded.folder,
                                        album_name = excluded.album_name,
                                        filename = excluded.filename,
                                        ext = excluded.ext,
                                        mtime_ns = excluded.mtime_ns,
                                        size_bytes = excluded.size_bytes,
                                        width = excluded.width,
                                        height = excluded.height,
                                        duration_sec = excluded.duration_sec,
                                        taken_at = excluded.taken_at
                                    """,
                                    (
                                        norm_vp,
                                        folder,
                                        album,
                                        vp.name,
                                        vp.suffix.lower(),
                                        meta["mtime_ns"],
                                        meta["size_bytes"],
                                        meta["width"],
                                        meta["height"],
                                        meta["duration_sec"],
                                        meta["taken_at"],
                                    ),
                                )
                                vrow = conn.execute(
                                    "SELECT id FROM videos WHERE path = ?", (norm_vp,)
                                ).fetchone()
                                vid = int(vrow["id"])
                                old_vfids = [
                                    int(r["id"])
                                    for r in conn.execute(
                                        "SELECT id FROM video_frames WHERE video_id = ?", (vid,)
                                    ).fetchall()
                                ]
                                conn.execute(
                                    "DELETE FROM video_frames WHERE video_id = ?", (vid,)
                                )
                                inserted_fids: list[int] = []
                                for fidx, ts_sec, img, emb_bytes in encoded_frames:
                                    cur = conn.execute(
                                        """
                                        INSERT INTO video_frames (
                                            video_id, frame_index, timestamp_sec, embedding
                                        ) VALUES (?, ?, ?, ?)
                                        """,
                                        (vid, fidx, ts_sec, emb_bytes),
                                    )
                                    fid = int(cur.lastrowid)
                                    inserted_fids.append(fid)
                                    saved_thumbs.append((fid, img))
                                cover_id = inserted_fids[
                                    min(len(inserted_fids) // 2, len(inserted_fids) - 1)
                                ]
                                conn.execute(
                                    "UPDATE videos SET cover_frame_id = ? WHERE id = ?",
                                    (cover_id, vid),
                                )
                                conn.commit()

                            for old_fid in old_vfids:
                                (self.video_thumbs_dir / f"{old_fid}.webp").unlink(missing_ok=True)
                            for fid, img in saved_thumbs:
                                _save_webp_thumb(self.video_thumbs_dir / f"{fid}.webp", img)
                            indexed += 1

                    elapsed = max(0.05, time.perf_counter() - t_start)
                    speed = step_idx / elapsed
                    with self._progress_lock:
                        self._progress.update(
                            {
                                "indexing": step_idx < total,
                                "current_album": f"视频「{album}」",
                                "processed": step_idx,
                                "total": total,
                                "speed_per_sec": round(speed, 1),
                                "eta_seconds": (
                                    int((total - step_idx) / speed) if speed > 0 else 0
                                ),
                            }
                        )
                    if progress_cb is not None:
                        progress_cb(self.get_progress())

        self.reload_memory_index()
        return {"indexed": indexed, "deleted": len(deleted_vids)}

    def _commit_batch(self, batch: list[tuple]) -> None:
        with self._db_lock, self._connect() as conn:
            for row in batch:
                if len(row) == 13:
                    (
                        path_str,
                        folder_str,
                        album_name,
                        filename,
                        ext,
                        mtime_ns,
                        size_bytes,
                        width,
                        height,
                        taken_at,
                        emb_bytes,
                        pil_img,
                        gps_pack,
                    ) = row
                else:
                    (
                        path_str,
                        folder_str,
                        album_name,
                        filename,
                        ext,
                        mtime_ns,
                        size_bytes,
                        width,
                        height,
                        taken_at,
                        emb_bytes,
                        pil_img,
                    ) = row
                    gps_pack = (None, None, "", "", "")
                conn.execute(
                    """
                    INSERT INTO photos (
                        path, folder, album_name, filename, ext,
                        mtime_ns, size_bytes, width, height, taken_at, embedding
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(path) DO UPDATE SET
                        folder = excluded.folder,
                        album_name = excluded.album_name,
                        filename = excluded.filename,
                        ext = excluded.ext,
                        mtime_ns = excluded.mtime_ns,
                        size_bytes = excluded.size_bytes,
                        width = excluded.width,
                        height = excluded.height,
                        taken_at = excluded.taken_at,
                        embedding = excluded.embedding
                    """,
                    (
                        path_str,
                        folder_str,
                        album_name,
                        filename,
                        ext,
                        mtime_ns,
                        size_bytes,
                        width,
                        height,
                        taken_at,
                        emb_bytes,
                    ),
                )
                pid_row = conn.execute(
                    "SELECT id FROM photos WHERE path = ?", (path_str,)
                ).fetchone()
                if pid_row is not None:
                    pid_val = int(pid_row["id"])
                    self._save_thumb(pid_val, pil_img)
                    try:
                        from app.raw_utils import extract_camera_exif

                        ex = extract_camera_exif(Path(path_str))
                        conn.execute(
                            "INSERT OR REPLACE INTO photo_exif "
                            "(photo_id, mtime_ns, camera, lens, exposure) VALUES (?, ?, ?, ?, ?)",
                            (pid_val, mtime_ns, ex["camera"], ex["lens"], ex["exposure"]),
                        )
                    except Exception:
                        pass
                    try:
                        pal = extract_palette(pil_img, k=5)
                        if pal:
                            conn.execute(
                                "INSERT OR REPLACE INTO photo_colors "
                                "(photo_id, mtime_ns, version, palette_json) VALUES (?, ?, ?, ?)",
                                (pid_val, mtime_ns, PALETTE_VERSION, serialize_palette(pal)),
                            )
                    except Exception:
                        pass
                    lat, lon, loc_zh, loc_en, loc_tokens = gps_pack
                    conn.execute(
                        "INSERT OR REPLACE INTO photo_locations "
                        "(photo_id, mtime_ns, lat, lon, location_zh, location_en, location_tokens) "
                        "VALUES (?, ?, ?, ?, ?, ?, ?)",
                        (pid_val, mtime_ns, lat, lon, loc_zh, loc_en, loc_tokens),
                    )
            conn.commit()

    def count_dedup_photos(
        self,
        folder: Optional[str] = None,
        fold_similar: bool = False,
        favorites_only: bool = False,
        tag: Optional[str] = None,
        location: Optional[str] = None,
        orientation: Optional[str] = None,
        file_kind: Optional[str] = None,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        ym: Optional[str] = None,
        cull: Optional[str] = None,
        color: Optional[str] = None,
        asset_kind: Optional[str] = None,
        collection_id: Optional[int] = None,
        person_id: Optional[int] = None,
    ) -> int:
        norm_folder = normalize_dir_path(folder) if folder else None
        clean_tag = tag.strip() if tag else ""
        clean_loc = location.strip().lower() if location else ""
        clean_color = normalize_hex(color or "")
        seen_sigs: set[tuple[int, int, int, bytes]] = set()
        seen_cids: set[int] = set()
        count = 0
        with self._mem_lock:
            if fold_similar:
                self._ensure_similar_clusters_locked()
            tag_ids = self._tag_to_photo_ids.get(clean_tag, set()) if clean_tag else None
            for i, p in enumerate(self._photos):
                if not self._matches_photo_filters_locked(
                    p,
                    norm_folder=norm_folder,
                    favorites_only=favorites_only,
                    tag_ids=tag_ids,
                    clean_loc=clean_loc,
                    orientation=orientation,
                    file_kind=file_kind,
                    date_from=date_from,
                    date_to=date_to,
                    ym=ym,
                    cull=cull,
                    color_hex=clean_color,
                    asset_kind=asset_kind,
                    collection_id=collection_id,
                    person_id=person_id,
                ):
                    continue
                sig = self._dedup_sigs[i]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                if fold_similar:
                    cid = self._similar_cluster_by_photo_id.get(p["id"])
                    if cid is not None:
                        if cid in seen_cids:
                            continue
                        seen_cids.add(cid)
                count += 1
        return count

    def browse(
        self,
        folder: Optional[str] = None,
        limit: int = 80,
        mode: str = "latest",
        offset: int = 0,
        fold_similar: bool = False,
        favorites_only: bool = False,
        tag: Optional[str] = None,
        location: Optional[str] = None,
        orientation: Optional[str] = None,
        file_kind: Optional[str] = None,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        ym: Optional[str] = None,
        cull: Optional[str] = None,
        color: Optional[str] = None,
        asset_kind: Optional[str] = None,
        collection_id: Optional[int] = None,
        person_id: Optional[int] = None,
    ) -> list[dict[str, Any]]:
        norm_folder = normalize_dir_path(folder) if folder else None
        clean_tag = tag.strip() if tag else ""
        clean_loc = location.strip().lower() if location else ""
        clean_color = normalize_hex(color or "")
        seen_sigs: set[tuple[int, int, int, bytes]] = set()
        items: list[dict[str, Any]] = []
        with self._mem_lock:
            tag_ids = self._tag_to_photo_ids.get(clean_tag, set()) if clean_tag else None
            for i, p in enumerate(self._photos):
                if not self._matches_photo_filters_locked(
                    p,
                    norm_folder=norm_folder,
                    favorites_only=favorites_only,
                    tag_ids=tag_ids,
                    clean_loc=clean_loc,
                    orientation=orientation,
                    file_kind=file_kind,
                    date_from=date_from,
                    date_to=date_to,
                    ym=ym,
                    cull=cull,
                    color_hex=clean_color,
                    asset_kind=asset_kind,
                    collection_id=collection_id,
                    person_id=person_id,
                ):
                    continue
                sig = self._dedup_sigs[i]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                items.append(p)
            if clean_color and mode != "random":
                items.sort(
                    key=lambda p: (
                        color_match_score(clean_color, self._photo_colors.get(p["id"], ())),
                        p.get("taken_at") or "",
                    ),
                    reverse=True,
                )
            if fold_similar:
                enriched = [{**self._enrich_photo(p), "score": None} for p in items]
                folded = self._fold_similar_items_locked(enriched, use_embedding_fallback=False)
                if mode == "random":
                    return random.sample(folded, min(limit, len(folded)))
                start = max(0, int(offset))
                return folded[start : start + limit]
            if mode == "random":
                items = random.sample(items, min(limit, len(items)))
            else:
                start = max(0, int(offset))
                items = items[start : start + limit]
            return [{**self._enrich_photo(p), "score": None} for p in items]

    def search_by_vector(
        self,
        query_vec: np.ndarray,
        folder: Optional[str] = None,
        limit: int = 60,
        exclude_id: Optional[int] = None,
        photo_id_whitelist: Optional[set[int]] = None,
    ) -> list[dict[str, Any]]:
        norm_folder = normalize_dir_path(folder) if folder else None
        q = query_vec.astype(np.float32).ravel()
        q_norm = float(np.linalg.norm(q))
        if q_norm > 0:
            q = q / q_norm

        with self._mem_lock:
            if len(self._photos) == 0 or self._emb_matrix.size == 0:
                return []
            scores = _matmul_embeddings_chunked(self._emb_matrix, q)
            indices = [
                i
                for i, p in enumerate(self._photos)
                if (not norm_folder or p["folder"] == norm_folder)
                and (exclude_id is None or p["id"] != exclude_id)
                and (photo_id_whitelist is None or p["id"] in photo_id_whitelist)
            ]
            if not indices:
                return []
            idx_arr = np.asarray(indices, dtype=np.int64)
            sub_scores = scores[idx_arr]
            exclude_sig: Optional[tuple[int, int, int, bytes]] = None
            if exclude_id is not None and exclude_id in self._id_to_idx:
                exclude_sig = self._dedup_sigs[self._id_to_idx[exclude_id]]

            order = np.argsort(-sub_scores, kind="stable")
            results: list[dict[str, Any]] = []
            seen_sigs: set[tuple[int, int, int, bytes]] = set()
            for pos in order:
                orig_idx = int(idx_arr[pos])
                sig = self._dedup_sigs[orig_idx]
                if sig == exclude_sig or sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                raw_sim = float(sub_scores[pos])
                match_pct = max(1, min(99, int(round(((raw_sim - 0.24) / 0.28) * 100))))
                results.append(
                    {
                        **self._enrich_photo(self._photos[orig_idx]),
                        "score": round(raw_sim, 4),
                        "match_pct": match_pct,
                    }
                )
                if len(results) >= limit:
                    break
            return results

    def search_photos(
        self,
        query_text: str,
        engine: Any,
        folder: Optional[str] = None,
        limit: int = 60,
        person_id_whitelist: Optional[set[int]] = None,
        offset: int = 0,
        fold_similar: bool = False,
        favorites_only: bool = False,
        tag: Optional[str] = None,
        location: Optional[str] = None,
        orientation: Optional[str] = None,
        file_kind: Optional[str] = None,
        date_from: Optional[str] = None,
        date_to: Optional[str] = None,
        ym: Optional[str] = None,
        cull: Optional[str] = None,
        color: Optional[str] = None,
        asset_kind: Optional[str] = None,
        collection_id: Optional[int] = None,
        person_id: Optional[int] = None,
        confidence: Optional[str] = None,
        with_tier_counts: bool = False,
    ) -> list[dict[str, Any]] | dict[str, Any]:
        """Hybrid search using time, person, GPS, lexical boosts, and semantic ranking."""
        norm_folder = normalize_dir_path(folder) if folder else None
        clean_tag = tag.strip() if tag else ""
        clean_loc = location.strip().lower() if location else ""
        clean_color = normalize_hex(color or "")
        parsed = parse_search_query(query_text, named_people=self.list_people())
        anime_query = AnimeQuery(parsed.semantic_text or parsed.raw)

        with self._mem_lock:
            if len(self._photos) == 0:
                return _paginate_search_results(
                    [],
                    offset=offset,
                    limit=limit,
                    confidence=confidence,
                    with_tier_counts=with_tier_counts,
                )

            tag_ids = self._tag_to_photo_ids.get(clean_tag, set()) if clean_tag else None
            allowed_ids: Optional[set[int]] = (
                set(person_id_whitelist) if person_id_whitelist is not None else None
            )
            if favorites_only:
                fav_set = set(self._favorite_photo_ids)
                allowed_ids = fav_set if allowed_ids is None else (allowed_ids & fav_set)
            if tag_ids is not None:
                allowed_ids = set(tag_ids) if allowed_ids is None else (allowed_ids & tag_ids)
            if parsed.person_ids:
                parsed_ids: Optional[set[int]] = None
                for pid_person in parsed.person_ids:
                    pid_set = set(self._person_to_photo_ids.get(pid_person, ()))
                    parsed_ids = pid_set if parsed_ids is None else (parsed_ids & pid_set)
                matched_person_ids = parsed_ids or set()
                allowed_ids = (
                    matched_person_ids
                    if allowed_ids is None
                    else (allowed_ids & matched_person_ids)
                )
            if allowed_ids is not None and not allowed_ids:
                return _paginate_search_results(
                    [],
                    offset=offset,
                    limit=limit,
                    confidence=confidence,
                    with_tier_counts=with_tier_counts,
                )

            base_indices = [
                i
                for i, p in enumerate(self._photos)
                if (allowed_ids is None or p["id"] in allowed_ids)
                and self._matches_photo_filters_locked(
                    p,
                    norm_folder=norm_folder,
                    clean_loc=clean_loc,
                    orientation=orientation,
                    file_kind=file_kind,
                    date_from=date_from,
                    date_to=date_to,
                    ym=ym,
                    cull=cull,
                    color_hex=clean_color,
                    asset_kind=asset_kind,
                    collection_id=collection_id,
                    person_id=person_id,
                )
                and _matches_time(p["taken_at"], parsed, use_season=False)
            ]
            if not base_indices:
                return _paginate_search_results(
                    [],
                    offset=offset,
                    limit=limit,
                    confidence=confidence,
                    with_tier_counts=with_tier_counts,
                )

            # Smart offline GPS location narrowing with graceful semantic fallback
            gps_residual_sem = parsed.semantic_text
            if not clean_loc and parsed.lexical_terms:
                matched_terms: list[str] = []
                gps_hit_indices: list[int] = []
                for term in parsed.lexical_terms:
                    low_t = term.lower()
                    hits_for_t = [
                        i
                        for i in base_indices
                        if low_t
                        in (
                            str(self._photos[i].get("location_zh") or "").lower(),
                            str(self._photos[i].get("location_en") or "").lower(),
                            *str(self._photos[i].get("location_tokens") or "").lower().split(),
                        )
                    ]
                    if hits_for_t:
                        matched_terms.append(term)
                        gps_hit_indices = (
                            hits_for_t
                            if not gps_hit_indices
                            else [i for i in gps_hit_indices if i in set(hits_for_t)]
                        )
                if gps_hit_indices and matched_terms:
                    base_indices = gps_hit_indices
                    rem = gps_residual_sem
                    for mt in matched_terms:
                        rem = rem.replace(mt, " ")
                    gps_residual_sem = " ".join(rem.split()).strip(" ,，、的在里拍")

            soft_season = False
            candidate_indices = base_indices
            if parsed.season_months:
                season_indices = [
                    i
                    for i in base_indices
                    if _matches_time(self._photos[i]["taken_at"], parsed, use_season=True)
                ]
                if season_indices:
                    candidate_indices = season_indices
                else:
                    soft_season = True

            has_lex = bool(parsed.lexical_terms or parsed.exact_code_terms)
            if not parsed.semantic_text and not has_lex:
                results: list[dict[str, Any]] = []
                seen_sigs: set[tuple[int, int, int, bytes]] = set()
                for orig_idx in candidate_indices:
                    sig = self._dedup_sigs[orig_idx]
                    if sig in seen_sigs:
                        continue
                    seen_sigs.add(sig)
                    results.append({**self._enrich_photo(self._photos[orig_idx]), "score": None})
                if fold_similar:
                    results = self._fold_similar_items_locked(
                        results, use_embedding_fallback=True
                    )
                return _paginate_search_results(
                    results,
                    offset=offset,
                    limit=limit,
                    confidence=confidence,
                    with_tier_counts=with_tier_counts,
                )

            if not gps_residual_sem and has_lex:
                lex_hits: list[tuple[bool, float, str, int]] = []
                for orig_idx in candidate_indices:
                    p = self._photos[orig_idx]
                    boost, exact_hit = _lexical_boost(p, parsed)
                    ocr_boost, ocr_exact = _ocr_boost(
                        self._photo_to_ocr.get(p["id"], ""), parsed
                    )
                    total_boost = boost + ocr_boost + anime_query.boost(
                        self._anime_tags_for(p)
                    )
                    is_exact = exact_hit or ocr_exact
                    if total_boost > 0.0:
                        lex_hits.append((is_exact, total_boost, p["taken_at"], orig_idx))
                if lex_hits:
                    lex_hits.sort(key=lambda item: (item[0], item[1], item[2]), reverse=True)
                    results = []
                    seen_sigs = set()
                    for is_exact, _boost, _taken, orig_idx in lex_hits:
                        sig = self._dedup_sigs[orig_idx]
                        if sig in seen_sigs:
                            continue
                        seen_sigs.add(sig)
                        results.append(
                            {
                                **self._enrich_photo(self._photos[orig_idx]),
                                "score": None,
                                "match_pct": 99 if is_exact else 90,
                            }
                        )
                    if fold_similar:
                        results = self._fold_similar_items_locked(
                            results, use_embedding_fallback=True
                        )
                    return _paginate_search_results(
                        results,
                        offset=offset,
                        limit=limit,
                        confidence=confidence,
                        with_tier_counts=with_tier_counts,
                    )

            sem_query = gps_residual_sem or parsed.semantic_text or parsed.raw
            if self._emb_matrix.size == 0:
                return _paginate_search_results(
                    [],
                    offset=offset,
                    limit=limit,
                    confidence=confidence,
                    with_tier_counts=with_tier_counts,
                )
            emb_dim = int(self._emb_matrix.shape[1]) if self._emb_matrix.ndim == 2 else 0
            idx_arr = np.asarray(candidate_indices, dtype=np.int64)
            cand_photo_ids = [self._photos[i]["id"] for i in candidate_indices]
            cand_matrix = self._emb_matrix[idx_arr]

        q_vec = _encode_query_vec(engine, sem_query)
        raw_scores = _matmul_embeddings_chunked(cand_matrix, q_vec)
        cutoff, median, std, no_visual_match = _compute_adaptive_cutoff(
            raw_scores, emb_dim, min_pool=20
        )
        adaptive = emb_dim >= 128 and len(raw_scores) >= 20
        high_cutoff = _compute_high_confidence_cutoff(
            raw_scores, emb_dim, median, std, min_pool=20
        )
        semantic_anime_weights: dict[str, float] = {}
        if self._anime_tags and not anime_query.concept_groups and not anime_query.english:
            semantic_anime_weights = self._match_anime_tags_semantically(q_vec, engine)

        with self._mem_lock:
            scored: list[tuple[float, float, float, bool, int]] = []
            for pos, pid in enumerate(cand_photo_ids):
                orig_idx = self._id_to_idx.get(pid)
                if orig_idx is None:
                    continue
                p = self._photos[orig_idx]
                raw_sim = float(raw_scores[pos])
                lex_boost, lex_exact = _lexical_boost(p, parsed)
                ocr_boost, ocr_exact = _ocr_boost(self._photo_to_ocr.get(p["id"], ""), parsed)
                total_lex = lex_boost + ocr_boost + anime_query.boost(
                    self._anime_tags_for(p),
                    semantic_tag_weights=semantic_anime_weights,
                )
                exact_hit = lex_exact or ocr_exact
                season_boost = 0.0
                if soft_season:
                    _, month = _extract_ym(p["taken_at"])
                    if month is not None and month in parsed.season_months:
                        season_boost = 0.025

                if total_lex <= 0.0:
                    if no_visual_match:
                        continue
                    if adaptive and raw_sim < cutoff:
                        continue

                fused = raw_sim + total_lex + season_boost
                scored.append((fused, raw_sim, total_lex, exact_hit, orig_idx))

            scored.sort(key=lambda item: (item[0], item[1]), reverse=True)
            results = []
            seen_sigs = set()
            for _fused, raw_sim, total_lex, exact_hit, orig_idx in scored:
                sig = self._dedup_sigs[orig_idx]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                pct = _calibrated_match_pct(
                    raw_sim,
                    median,
                    std,
                    adaptive,
                    exact_hit=exact_hit,
                    lex_boost=total_lex,
                )
                is_high = (
                    exact_hit
                    or total_lex >= 0.14
                    or not adaptive
                    or (raw_sim >= high_cutoff and pct >= 70)
                )
                results.append(
                    {
                        **self._enrich_photo(self._photos[orig_idx]),
                        "score": round(raw_sim, 4),
                        "match_pct": pct,
                        "confidence": "high" if is_high else "low",
                    }
                )
            if fold_similar:
                results = self._fold_similar_items_locked(results, use_embedding_fallback=True)
            return _paginate_search_results(
                results,
                offset=offset,
                limit=limit,
                confidence=confidence,
                with_tier_counts=with_tier_counts,
            )

    def similar_photos(
        self,
        photo_id: int,
        folder: Optional[str] = None,
        limit: int = 48,
    ) -> list[dict[str, Any]]:
        with self._mem_lock:
            idx = self._id_to_idx.get(photo_id)
            if idx is None:
                return []
            anchor_vec = self._emb_matrix[idx].copy()

        results = self.search_by_vector(
            anchor_vec, folder=folder, limit=limit, exclude_id=photo_id
        )
        for item in results:
            raw = float(item.get("score") or 0.0)
            item["match_pct"] = max(1, min(99, int(round(raw * 100))))
        return results

    def list_people(self) -> list[dict[str, Any]]:
        with self._mem_lock:
            out: list[dict[str, Any]] = []
            for p in self._persons:
                d = dict(p)
                is_high = bool(str(d.get("name") or "").strip()) or int(
                    d.get("photo_count") or 0
                ) >= 3
                d["confidence"] = "high" if is_high else "low"
                out.append(d)
            return out

    def get_person(self, person_id: int) -> Optional[dict[str, Any]]:
        with self._mem_lock:
            p = self._person_by_id.get(person_id)
            return dict(p) if p is not None else None

    def rename_person(self, person_id: int, name: str) -> Optional[dict[str, Any]]:
        clean = name.strip()[:40]
        with self._db_lock, self._connect() as conn:
            row = conn.execute(
                "SELECT id, rep_embedding FROM persons WHERE id = ?", (person_id,)
            ).fetchone()
            if row is None:
                return None
            conn.execute("UPDATE persons SET name = ? WHERE id = ?", (clean, person_id))
            if clean:
                conn.execute(
                    "INSERT INTO person_names (name, rep_embedding, updated_at) VALUES (?, ?, ?)",
                    (clean, row["rep_embedding"], int(time.time())),
                )
            conn.commit()
        self.reload_memory_index()
        return self.get_person(person_id)

    def count_person_photos(
        self, person_id: int, folder: Optional[str] = None, fold_similar: bool = False
    ) -> int:
        norm_folder = normalize_dir_path(folder) if folder else None
        seen_sigs: set[tuple[int, int, int, bytes]] = set()
        seen_cids: set[int] = set()
        count = 0
        with self._mem_lock:
            if fold_similar:
                self._ensure_similar_clusters_locked()
            target_ids = self._person_to_photo_ids.get(person_id, set())
            for i, p in enumerate(self._photos):
                if p["id"] not in target_ids:
                    continue
                if norm_folder and p["folder"] != norm_folder:
                    continue
                sig = self._dedup_sigs[i]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                if fold_similar:
                    cid = self._similar_cluster_by_photo_id.get(p["id"])
                    if cid is not None:
                        if cid in seen_cids:
                            continue
                        seen_cids.add(cid)
                count += 1
        return count

    def person_photos(
        self,
        person_id: int,
        query_vec: Optional[np.ndarray] = None,
        folder: Optional[str] = None,
        limit: int = 80,
        query_text: str = "",
        engine: Any = None,
        offset: int = 0,
        fold_similar: bool = False,
        confidence: Optional[str] = None,
        with_tier_counts: bool = False,
    ) -> list[dict[str, Any]] | dict[str, Any]:
        with self._mem_lock:
            if person_id not in self._person_by_id:
                return _paginate_search_results(
                    [],
                    offset=offset,
                    limit=limit,
                    confidence=confidence,
                    with_tier_counts=with_tier_counts,
                )
            target_ids = set(self._person_to_photo_ids.get(person_id, ()))

        if not target_ids:
            return _paginate_search_results(
                [],
                offset=offset,
                limit=limit,
                confidence=confidence,
                with_tier_counts=with_tier_counts,
            )

        if query_text.strip() and engine is not None:
            return self.search_photos(
                query_text=query_text,
                engine=engine,
                folder=folder,
                limit=limit,
                person_id_whitelist=target_ids,
                offset=offset,
                fold_similar=fold_similar,
                confidence=confidence,
                with_tier_counts=with_tier_counts,
            )

        if query_vec is not None:
            return self.search_by_vector(
                query_vec, folder=folder, limit=limit, photo_id_whitelist=target_ids
            )

        norm_folder = normalize_dir_path(folder) if folder else None
        seen_sigs: set[tuple[int, int, int, bytes]] = set()
        results: list[dict[str, Any]] = []
        with self._mem_lock:
            for i, p in enumerate(self._photos):
                if p["id"] not in target_ids:
                    continue
                if norm_folder and p["folder"] != norm_folder:
                    continue
                sig = self._dedup_sigs[i]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                results.append({**self._enrich_photo(p), "score": None})
            if fold_similar:
                results = self._fold_similar_items_locked(results, use_embedding_fallback=False)
        start = max(0, int(offset))
        return results[start : start + limit]

    def list_flaws(
        self,
        kind: str = "all",
        folder: Optional[str] = None,
        limit: int = 80,
        offset: int = 0,
    ) -> dict[str, Any]:
        norm_folder = normalize_dir_path(folder) if folder else None
        counts = {"all": 0, "blur": 0, "underexposed": 0, "overexposed": 0, "blink": 0}
        candidates: list[tuple[float, str, dict[str, Any]]] = []

        with self._mem_lock:
            seen_sigs: set[tuple[int, int, int, bytes]] = set()
            for i, p in enumerate(self._photos):
                if norm_folder and p["folder"] != norm_folder:
                    continue
                sig = self._dedup_sigs[i]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                flaw = self._photo_to_flaw.get(p["id"])
                if flaw is None:
                    continue
                tags = [t for t in str(flaw.get("flaw_tags", "")).split(",") if t]
                counts["all"] += 1
                for t in tags:
                    if t in counts:
                        counts[t] += 1
                if kind == "all" or kind in tags:
                    item = {**self._enrich_photo(p), "score": None}
                    candidates.append((float(flaw["flaw_score"]), p["taken_at"], item))

        candidates.sort(key=lambda x: (x[0], x[1]), reverse=True)
        start = max(0, int(offset))
        page = candidates[start : start + limit]
        return {
            "results": [c[2] for c in page],
            "counts": counts,
            "total_matching": len(candidates),
            "has_more": (start + limit) < len(candidates),
        }

    def dismiss_flaw(self, photo_id: int) -> int:
        with self._mem_lock:
            idx = self._id_to_idx.get(photo_id)
            if idx is None:
                return 0
            target_sig = self._dedup_sigs[idx]
            matching_ids = [
                p["id"] for i, p in enumerate(self._photos) if self._dedup_sigs[i] == target_sig
            ]
        if not matching_ids:
            matching_ids = [photo_id]

        with self._db_lock, self._connect() as conn:
            ph = ",".join("?" for _ in matching_ids)
            conn.execute(
                f"UPDATE photo_flaws SET dismissed = 1 WHERE photo_id IN ({ph})",
                matching_ids,
            )
            conn.commit()
        self.reload_memory_index()
        return len(matching_ids)

    def search_videos(
        self,
        query_vec: Optional[np.ndarray] = None,
        folder: Optional[str] = None,
        limit: int = 60,
        query_text: str = "",
        engine: Any = None,
        offset: int = 0,
        confidence: Optional[str] = None,
        with_tier_counts: bool = False,
    ) -> dict[str, Any]:
        norm_folder = normalize_dir_path(folder) if folder else None
        clean_text = query_text.strip()
        parsed = parse_search_query(clean_text) if clean_text else None
        q = None
        if clean_text and parsed is not None and engine is not None:
            if parsed.semantic_text:
                q = _encode_query_vec(engine, parsed.semantic_text)
        elif query_vec is not None:
            q_raw = query_vec.astype(np.float32).ravel()
            qn = float(np.linalg.norm(q_raw))
            q = q_raw / qn if qn > 0 else q_raw

        # Fall back to full text encoding if lexical-only video query has 0 filename/folder hits.
        lex_only_fallback = False
        if parsed is not None and not parsed.semantic_text and (
            parsed.lexical_terms or parsed.exact_code_terms
        ):
            with self._mem_lock:
                has_any_lex = any(
                    (not norm_folder or v["folder"] == norm_folder)
                    and _matches_time(v["taken_at"], parsed, use_season=False)
                    and _lexical_boost(v, parsed)[0] > 0.0
                    for v in self._videos
                )
            if not has_any_lex and engine is not None:
                q = _encode_query_vec(engine, parsed.raw)
                lex_only_fallback = True

        with self._mem_lock:
            if not self._videos:
                empty: dict[str, Any] = {
                    "results": [],
                    "total_in_scope": 0,
                    "has_more": False,
                }
                if with_tier_counts:
                    empty.update(
                        high_confidence_count=0,
                        low_confidence_count=0,
                    )
                return empty

            frame_scores = (
                _matmul_embeddings_chunked(self._video_emb_matrix, q)
                if q is not None and self._video_emb_matrix.size > 0
                else None
            )
            emb_dim = (
                int(self._video_emb_matrix.shape[1])
                if self._video_emb_matrix.ndim == 2 and self._video_emb_matrix.size > 0
                else 0
            )

            seen_sigs: set[tuple[int, int, int, float]] = set()
            scope_videos: list[dict[str, Any]] = []
            for vi, v in enumerate(self._videos):
                if norm_folder and v["folder"] != norm_folder:
                    continue
                sig = self._video_dedup_sigs[vi]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                if parsed is not None and not _matches_time(
                    v["taken_at"], parsed, use_season=False
                ):
                    continue
                scope_videos.append(v)

            soft_season = False
            if parsed is not None and parsed.season_months and scope_videos:
                season_vids = [
                    v
                    for v in scope_videos
                    if _matches_time(v["taken_at"], parsed, use_season=True)
                ]
                if season_vids:
                    scope_videos = season_vids
                else:
                    soft_season = True

            raw_best_list: list[float] = []
            prepared: list[
                tuple[dict[str, Any], float, int, list[dict[str, Any]], float, bool]
            ] = []
            scope_total = 0

            for v in scope_videos:
                scope_total += 1
                fidxs = self._video_id_to_frame_indices.get(v["id"], [])
                if not fidxs:
                    continue

                scene_frames: list[dict[str, Any]] = []
                best_fidx = fidxs[min(len(fidxs) // 2, len(fidxs) - 1)]
                best_sim = -1.0

                for fi in fidxs:
                    fobj = self._video_frames[fi]
                    sim_val = float(frame_scores[fi]) if frame_scores is not None else None
                    if sim_val is not None and sim_val > best_sim:
                        best_sim = sim_val
                        best_fidx = fi
                    scene_frames.append(
                        {
                            "frame_id": fobj["frame_id"],
                            "timestamp_sec": fobj["timestamp_sec"],
                            "_sim": sim_val,
                        }
                    )

                lex_boost, exact_hit = (
                    _lexical_boost(v, parsed) if parsed is not None else (0.0, False)
                )
                if parsed is not None and not parsed.semantic_text and not lex_only_fallback:
                    if (parsed.lexical_terms or parsed.exact_code_terms) and lex_boost <= 0.0:
                        continue

                if frame_scores is not None:
                    raw_best_list.append(best_sim)
                prepared.append((v, best_sim, best_fidx, scene_frames, lex_boost, exact_hit))

            if frame_scores is not None and raw_best_list:
                best_arr = np.asarray(raw_best_list, dtype=np.float32)
                cutoff, median, std, no_visual_match = _compute_adaptive_cutoff(
                    best_arr, emb_dim, min_pool=10
                )
                adaptive = emb_dim >= 128 and len(best_arr) >= 10
                high_cutoff = _compute_high_confidence_cutoff(
                    best_arr, emb_dim, median, std, min_pool=10
                )
            else:
                cutoff, median, std, no_visual_match, adaptive = -1.0, 0.0, 1.0, False, False
                high_cutoff = -1.0

            ranked: list[tuple[float, str, dict[str, Any]]] = []
            for v, best_sim, best_fidx, scene_frames, lex_boost, exact_hit in prepared:
                if frame_scores is not None and lex_boost <= 0.0:
                    if no_visual_match:
                        continue
                    if adaptive and best_sim < cutoff:
                        continue

                for sf in scene_frames:
                    sv = sf.pop("_sim")
                    sf["match_pct"] = (
                        _calibrated_match_pct(sv, median, std, adaptive)
                        if sv is not None
                        else None
                    )

                # Downsample timeline strip to at most 12 evenly spaced moments if long.
                if len(scene_frames) > 12:
                    step = len(scene_frames) / 12.0
                    sampled = [scene_frames[int(i * step)] for i in range(12)]
                    best_fid_val = self._video_frames[best_fidx]["frame_id"]
                    if all(sf["frame_id"] != best_fid_val for sf in sampled):
                        sampled[-1] = next(
                            sf for sf in scene_frames if sf["frame_id"] == best_fid_val
                        )
                        sampled.sort(key=lambda s: s["timestamp_sec"])
                    scene_frames = sampled

                best_frame = self._video_frames[best_fidx]
                best_match_pct = (
                    _calibrated_match_pct(
                        best_sim,
                        median,
                        std,
                        adaptive,
                        exact_hit=exact_hit,
                        lex_boost=lex_boost,
                    )
                    if frame_scores is not None
                    else (99 if exact_hit else (90 if lex_boost > 0.0 else None))
                )

                season_boost = 0.0
                if soft_season and parsed is not None:
                    _, month = _extract_ym(v["taken_at"])
                    if month is not None and month in parsed.season_months:
                        season_boost = 0.025

                is_high = (
                    exact_hit
                    or lex_boost >= 0.14
                    or not adaptive
                    or frame_scores is None
                    or (best_sim >= high_cutoff and int(best_match_pct or 0) >= 70)
                )
                payload = {
                    **v,
                    "best_frame_id": best_frame["frame_id"],
                    "best_timestamp_sec": (
                        best_frame["timestamp_sec"] if frame_scores is not None else 0.0
                    ),
                    "match_pct": best_match_pct,
                    "score": round(best_sim, 4) if frame_scores is not None else None,
                    "confidence": "high" if is_high else "low",
                    "scene_frames": scene_frames,
                }
                score_key = (
                    (best_sim if frame_scores is not None else 0.0)
                    + lex_boost
                    + season_boost
                )
                ranked.append((score_key, v["taken_at"], payload))

            if q is not None or (
                parsed is not None and (parsed.lexical_terms or parsed.exact_code_terms)
            ):
                ranked.sort(key=lambda x: (x[0], x[1]), reverse=True)
            else:
                ranked.sort(key=lambda x: x[1], reverse=True)

            high_count = sum(1 for item in ranked if item[2].get("confidence", "high") == "high")
            low_count = len(ranked) - high_count
            if confidence in ("high", "low"):
                ranked = [
                    item
                    for item in ranked
                    if item[2].get("confidence", "high") == confidence
                ]
            start = max(0, int(offset))
            page = {
                "results": [r[2] for r in ranked[start : start + limit]],
                "total_in_scope": len(ranked) if q is not None or clean_text else scope_total,
                "has_more": (start + limit) < len(ranked),
            }
            if with_tier_counts:
                page["high_confidence_count"] = high_count
                page["low_confidence_count"] = low_count
            return page

    @staticmethod
    def _parse_ts(taken_at: str) -> Optional[float]:
        try:
            return datetime.strptime(taken_at[:19], "%Y-%m-%d %H:%M:%S").timestamp()
        except Exception:
            return None

    @staticmethod
    def _compact_stack_entry(item: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": item["id"],
            "filename": item["filename"],
            "taken_at": item["taken_at"],
            "width": item.get("width", 0),
            "height": item.get("height", 0),
            "size_bytes": item.get("size_bytes", 0),
            "album_name": item.get("album_name", ""),
            "path": item.get("path", ""),
            "score": item.get("score"),
            "match_pct": item.get("match_pct"),
            "people": item.get("people", []),
            "flaw": item.get("flaw"),
            "is_favorite": bool(item.get("is_favorite", False)),
            "tags": list(item.get("tags", ())),
        }

    def _ensure_similar_clusters_locked(self) -> list[dict[str, Any]]:
        """Build raw near-duplicate/burst cluster map and filtered group cards (holds _mem_lock)."""
        if self._similar_clusters_built and self._similar_groups_cache is not None:
            return self._similar_groups_cache

        self._similar_cluster_by_photo_id = {}
        if len(self._photos) < 2 or self._emb_matrix.size == 0:
            self._similar_groups_cache = []
            self._similar_clusters_built = True
            return self._similar_groups_cache

        seen_sigs: set[tuple[int, int, int, bytes]] = set()
        dedup_indices: list[int] = []
        for i, _p in enumerate(self._photos):
            sig = self._dedup_sigs[i]
            if sig in seen_sigs:
                continue
            seen_sigs.add(sig)
            dedup_indices.append(i)

        n = len(dedup_indices)
        if n < 2:
            self._similar_groups_cache = []
            self._similar_clusters_built = True
            return self._similar_groups_cache

        mat = self._emb_matrix[np.asarray(dedup_indices, dtype=np.int64)]
        ts_arr = [self._parse_ts(self._photos[i]["taken_at"]) for i in dedup_indices]
        folders = [self._photos[i]["folder"] for i in dedup_indices]

        used = [False] * n
        groups: list[dict[str, Any]] = []
        chunk = 128
        cluster_seq = 0
        large_library = n > 12000

        for start in range(0, n, chunk):
            end = min(n, start + chunk)
            if large_library:
                # Sliding chronological window avoids O(n^2) stalls on 50k-100k photo libraries.
                w0 = max(0, start - 500)
                w1 = min(n, end + 500)
                sims_block = mat[start:end] @ mat[w0:w1].T
            else:
                w0 = 0
                sims_block = mat[start:end] @ mat.T
            for local_r in range(end - start):
                anchor = start + local_r
                if used[anchor]:
                    continue
                row_sims = sims_block[local_r]
                cand_idxs = np.where(row_sims >= 0.895)[0]
                if len(cand_idxs) < 2:
                    continue

                members: list[int] = [anchor]
                anchor_ts = ts_arr[anchor]
                anchor_folder = folders[anchor]
                max_sim = 0.0
                for c_local in cand_idxs:
                    c = w0 + int(c_local)
                    if c == anchor or used[c]:
                        continue
                    sim_val = float(row_sims[int(c_local)])
                    is_dup = sim_val >= 0.935
                    is_burst = (
                        not is_dup
                        and folders[c] == anchor_folder
                        and anchor_ts is not None
                        and ts_arr[c] is not None
                        and abs(ts_arr[c] - anchor_ts) <= 180.0
                    )
                    if is_dup or is_burst:
                        members.append(c)
                        if sim_val > max_sim:
                            max_sim = sim_val

                if len(members) < 2:
                    continue
                cid = cluster_seq
                cluster_seq += 1
                for m in members:
                    used[m] = True
                    self._similar_cluster_by_photo_id[self._photos[dedup_indices[m]]["id"]] = cid

                orig_ids = sorted(self._photos[dedup_indices[m]]["id"] for m in members)
                digest = hashlib.sha1(
                    ",".join(str(pid) for pid in orig_ids).encode("ascii")
                ).hexdigest()[:16]
                group_key = f"sg:{digest}"
                if group_key in self._dismissed_similar_groups:
                    continue

                enriched_members = []
                for m in members:
                    orig_i = dedup_indices[m]
                    ph = self._photos[orig_i]
                    has_flaw = ph["id"] in self._photo_to_flaw
                    px = int(ph.get("width", 0)) * int(ph.get("height", 0))
                    rank_key = (0 if has_flaw else 1, px, int(ph.get("size_bytes", 0)))
                    enriched_members.append((rank_key, {**self._enrich_photo(ph), "score": None}))
                enriched_members.sort(key=lambda x: x[0], reverse=True)
                photos_out: list[dict[str, Any]] = []
                for pos, (_rk, item) in enumerate(enriched_members):
                    item["recommended"] = pos == 0
                    photos_out.append(item)

                groups.append(
                    {
                        "group_key": group_key,
                        "count": len(photos_out),
                        "similarity_pct": max(85, min(99, int(round(max_sim * 100)))),
                        "taken_at": photos_out[0]["taken_at"],
                        "folders": sorted({ph["folder"] for ph in photos_out}),
                        "photos": photos_out,
                    }
                )

        groups.sort(key=lambda g: (g["similarity_pct"], g["taken_at"]), reverse=True)
        self._similar_groups_cache = groups
        self._similar_clusters_built = True
        return self._similar_groups_cache

    def _fold_similar_items_locked(
        self, items: list[dict[str, Any]], *, use_embedding_fallback: bool = False
    ) -> list[dict[str, Any]]:
        """Collapse near-duplicate / burst siblings while keeping top-ranked representatives."""
        if len(items) < 2:
            return items
        self._ensure_similar_clusters_locked()

        has_emb = self._emb_matrix.size > 0
        kept: list[dict[str, Any]] = []
        rep_by_cluster: dict[int, dict[str, Any]] = {}
        kept_vecs: list[np.ndarray] = []
        kept_meta: list[tuple[str, Optional[float]]] = []

        for item in items:
            pid = int(item["id"])
            cid = self._similar_cluster_by_photo_id.get(pid)
            target_rep: Optional[dict[str, Any]] = (
                rep_by_cluster.get(cid) if cid is not None else None
            )

            vec: Optional[np.ndarray] = None
            if target_rep is None and use_embedding_fallback and has_emb:
                idx = self._id_to_idx.get(pid)
                if idx is not None:
                    vec = self._emb_matrix[idx]
                    if kept_vecs and len(kept_vecs) <= 600:
                        mat = np.vstack(kept_vecs)
                        sims = mat @ vec
                        best_pos = int(np.argmax(sims))
                        best_sim = float(sims[best_pos])
                        item_ts = self._parse_ts(item.get("taken_at", ""))
                        item_folder = item.get("folder", "")
                        rep_folder, rep_ts = kept_meta[best_pos]
                        is_dup = best_sim >= 0.92
                        is_burst = (
                            not is_dup
                            and best_sim >= 0.895
                            and item_folder == rep_folder
                            and item_ts is not None
                            and rep_ts is not None
                            and abs(item_ts - rep_ts) <= 180.0
                        )
                        if is_dup or is_burst:
                            target_rep = kept[best_pos]

            if target_rep is not None:
                target_rep["similar_stack_count"] += 1
                if len(target_rep["similar_stack_items"]) < 24:
                    target_rep["similar_stack_items"].append(self._compact_stack_entry(item))
                continue

            rep = {
                **item,
                "similar_stack_count": 1,
                "similar_stack_items": [self._compact_stack_entry(item)],
            }
            kept.append(rep)
            if cid is not None and cid not in rep_by_cluster:
                rep_by_cluster[cid] = rep
            if use_embedding_fallback and has_emb:
                if vec is None:
                    idx = self._id_to_idx.get(pid)
                    vec = self._emb_matrix[idx] if idx is not None else None
                if vec is not None:
                    kept_vecs.append(vec)
                    kept_meta.append(
                        (item.get("folder", ""), self._parse_ts(item.get("taken_at", "")))
                    )

        for rep in kept:
            if rep["similar_stack_count"] <= 1:
                rep["similar_stack_items"] = []
        return kept

    def _get_similar_groups(self) -> list[dict[str, Any]]:
        """Lazily group visually near-identical and burst-sequence photos."""
        with self._mem_lock:
            return self._ensure_similar_clusters_locked()

    def list_similar_groups(
        self, folder: Optional[str] = None, limit: int = 20, offset: int = 0
    ) -> dict[str, Any]:
        norm_folder = normalize_dir_path(folder) if folder else None
        all_groups = self._get_similar_groups()
        filtered = (
            [g for g in all_groups if norm_folder in g["folders"]]
            if norm_folder
            else all_groups
        )
        start = max(0, int(offset))
        return {
            "groups": filtered[start : start + limit],
            "total_groups": len(filtered),
            "has_more": (start + limit) < len(filtered),
        }

    def dismiss_similar_group(self, group_key: str) -> bool:
        key = group_key.strip()
        if not key:
            return False
        with self._db_lock, self._connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO dismissed_similar_groups (group_key, dismissed_at) "
                "VALUES (?, ?)",
                (key, int(time.time())),
            )
            conn.commit()
        self.reload_memory_index()
        return True

    def get_people_graph(
        self, min_shared: int = 1, folder: Optional[str] = None
    ) -> dict[str, Any]:
        """Build co-occurrence people graph from deduplicated group photos."""
        norm_folder = normalize_dir_path(folder) if folder else None
        with self._mem_lock:
            seen_sigs: set[tuple[int, int, int, bytes]] = set()
            edge_counts: dict[tuple[int, int], int] = {}
            for i, p in enumerate(self._photos):
                if norm_folder and p["folder"] != norm_folder:
                    continue
                sig = self._dedup_sigs[i]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                plist = self._photo_to_people.get(p["id"], ())
                if len(plist) < 2:
                    continue
                pids = sorted({int(per["id"]) for per in plist})
                for idx_a in range(len(pids)):
                    for idx_b in range(idx_a + 1, len(pids)):
                        pair = (pids[idx_a], pids[idx_b])
                        edge_counts[pair] = edge_counts.get(pair, 0) + 1

            edges = [
                {"source": a, "target": b, "shared_photos": cnt}
                for (a, b), cnt in edge_counts.items()
                if cnt >= min_shared
            ]
            edges.sort(key=lambda e: e["shared_photos"], reverse=True)
            nodes = [
                {
                    "id": per["id"],
                    "display_name": per["display_name"],
                    "cover_face_id": per["cover_face_id"],
                    "photo_count": per["photo_count"],
                }
                for per in self._persons
            ]
            return {"nodes": nodes, "edges": edges}

    def co_occurrence_photos(
        self,
        person_a: int,
        person_b: int,
        folder: Optional[str] = None,
        limit: int = 80,
        offset: int = 0,
    ) -> dict[str, Any]:
        norm_folder = normalize_dir_path(folder) if folder else None
        with self._mem_lock:
            pa = self._person_by_id.get(person_a)
            pb = self._person_by_id.get(person_b)
            if pa is None or pb is None:
                return {
                    "person_a": None,
                    "person_b": None,
                    "results": [],
                    "total_in_scope": 0,
                    "has_more": False,
                }
            ids_a = self._person_to_photo_ids.get(person_a, set())
            ids_b = self._person_to_photo_ids.get(person_b, set())
            shared_ids = ids_a & ids_b
            seen_sigs: set[tuple[int, int, int, bytes]] = set()
            results: list[dict[str, Any]] = []
            for i, p in enumerate(self._photos):
                if p["id"] not in shared_ids:
                    continue
                if norm_folder and p["folder"] != norm_folder:
                    continue
                sig = self._dedup_sigs[i]
                if sig in seen_sigs:
                    continue
                seen_sigs.add(sig)
                results.append({**self._enrich_photo(p), "score": None})
            start = max(0, int(offset))
            return {
                "person_a": dict(pa),
                "person_b": dict(pb),
                "results": results[start : start + limit],
                "total_in_scope": len(results),
                "has_more": (start + limit) < len(results),
            }

    def suggest_similar_people(
        self, min_sim: float = 0.42, limit: int = 12, max_group_size: int = 10
    ) -> list[dict[str, Any]]:
        """Group separate person clusters with high centroid similarity for batch merging."""
        with self._db_lock, self._connect() as conn:
            p_rows = conn.execute(
                "SELECT id, rep_embedding FROM persons ORDER BY photo_count DESC, id ASC"
            ).fetchall()
            split_rows = conn.execute("SELECT rep_a, rep_b FROM person_splits").fetchall()

        if len(p_rows) < 2:
            return []

        reps: dict[int, np.ndarray] = {}
        ordered_ids: list[int] = []
        for r in p_rows:
            pid = int(r["id"])
            vec = np.frombuffer(r["rep_embedding"], dtype=np.float32)
            n = float(np.linalg.norm(vec))
            reps[pid] = (vec / n) if n > 0 else vec
            ordered_ids.append(pid)

        splits: list[tuple[np.ndarray, np.ndarray]] = [
            (
                np.frombuffer(sr["rep_a"], dtype=np.float32),
                np.frombuffer(sr["rep_b"], dtype=np.float32),
            )
            for sr in split_rows
        ]

        with self._mem_lock:
            p_map = {p["id"]: dict(p) for p in self._persons}
            # Precompute up to 9 deduplicated sample photo IDs per person for instant preview.
            sample_photos_by_person: dict[int, list[int]] = {}
            seen_sigs_by_person: dict[int, set[tuple[int, int, int, bytes]]] = {}
            for i, ph in enumerate(self._photos):
                plist = self._photo_to_people.get(ph["id"])
                if not plist:
                    continue
                sig = self._dedup_sigs[i]
                for per in plist:
                    per_id = int(per["id"])
                    bucket = sample_photos_by_person.setdefault(per_id, [])
                    if len(bucket) >= 9:
                        continue
                    sigs = seen_sigs_by_person.setdefault(per_id, set())
                    if sig in sigs:
                        continue
                    sigs.add(sig)
                    bucket.append(int(ph["id"]))

        sim_adj: dict[int, dict[int, float]] = {}
        for i in range(len(ordered_ids)):
            for j in range(i + 1, len(ordered_ids)):
                ida, idb = ordered_ids[i], ordered_ids[j]
                if ida not in p_map or idb not in p_map:
                    continue
                va, vb = reps[ida], reps[idb]
                sim = float(va @ vb)
                if sim < min_sim:
                    continue
                is_split = any(
                    (float(va @ ra) >= 0.65 and float(vb @ rb) >= 0.65)
                    or (float(va @ rb) >= 0.65 and float(vb @ ra) >= 0.65)
                    for ra, rb in splits
                )
                if is_split:
                    continue
                sim_adj.setdefault(ida, {})[idb] = sim
                sim_adj.setdefault(idb, {})[ida] = sim

        if not sim_adj:
            return []

        # Build anchor-centered multi-person groups (prevents chain drift across unrelated people).
        anchor_order = sorted(
            sim_adj.keys(),
            key=lambda pid: (
                len(sim_adj[pid]),
                max(sim_adj[pid].values()),
                int(p_map[pid].get("photo_count", 0)),
            ),
            reverse=True,
        )
        assigned: set[int] = set()
        groups: list[dict[str, Any]] = []
        cap = max(2, int(max_group_size))

        for anchor_id in anchor_order:
            if anchor_id in assigned:
                continue
            unassigned_nbs = [
                (sim_val, nb_id)
                for nb_id, sim_val in sim_adj[anchor_id].items()
                if nb_id not in assigned
            ]
            if not unassigned_nbs:
                continue
            unassigned_nbs.sort(
                key=lambda item: (item[0], int(p_map[item[1]].get("photo_count", 0))),
                reverse=True,
            )
            chosen_nbs = unassigned_nbs[: cap - 1]
            assigned.add(anchor_id)
            for _s, nb_id in chosen_nbs:
                assigned.add(nb_id)

            anchor_entry = {
                **p_map[anchor_id],
                "similarity_pct": 100,
                "is_anchor": True,
                "sample_photo_ids": sample_photos_by_person.get(anchor_id, []),
            }
            member_entries = [anchor_entry]
            pcts: list[int] = []
            for sim_val, nb_id in chosen_nbs:
                pct = max(50, min(99, int(round(sim_val * 100))))
                pcts.append(pct)
                member_entries.append(
                    {
                        **p_map[nb_id],
                        "similarity_pct": pct,
                        "is_anchor": False,
                        "sample_photo_ids": sample_photos_by_person.get(nb_id, []),
                    }
                )

            groups.append(
                {
                    "anchor": anchor_entry,
                    "members": member_entries,
                    "max_similarity_pct": max(pcts),
                    "min_similarity_pct": min(pcts),
                }
            )

        groups.sort(
            key=lambda g: (
                int(g["max_similarity_pct"]),
                len(g["members"]),
                int(g["anchor"].get("photo_count", 0)),
            ),
            reverse=True,
        )
        return groups[:limit]

    def merge_persons(
        self,
        source_ids: list[int],
        target_id: int,
        new_name: Optional[str] = None,
    ) -> Optional[dict[str, Any]]:
        """Merge source person clusters into target person and persist merge history."""
        clean_sources = sorted({int(sid) for sid in source_ids if int(sid) != int(target_id)})
        if not clean_sources:
            return self.get_person(target_id)

        with self._mem_lock:
            sig_by_pid = {p["id"]: self._dedup_sigs[i] for i, p in enumerate(self._photos)}

        with self._db_lock, self._connect() as conn:
            target_row = conn.execute(
                "SELECT id, name, cover_face_id, rep_embedding FROM persons WHERE id = ?",
                (target_id,),
            ).fetchone()
            if target_row is None:
                return None

            ph_src = ",".join("?" for _ in clean_sources)
            src_rows = conn.execute(
                f"SELECT id, name, rep_embedding FROM persons WHERE id IN ({ph_src})",
                clean_sources,
            ).fetchall()
            if not src_rows:
                return self.get_person(target_id)

            resolved_name = (new_name or "").strip()[:40]
            if not resolved_name:
                resolved_name = str(target_row["name"] or "").strip()
            if not resolved_name:
                for sr in src_rows:
                    nm = str(sr["name"] or "").strip()
                    if nm:
                        resolved_name = nm
                        break

            now_ts = int(time.time())
            target_rep_old = target_row["rep_embedding"]
            for sr in src_rows:
                conn.execute(
                    "INSERT INTO person_merges (rep_a, rep_b, target_name, created_at) "
                    "VALUES (?, ?, ?, ?)",
                    (sr["rep_embedding"], target_rep_old, resolved_name, now_ts),
                )

            conn.execute(
                f"UPDATE photo_faces SET person_id = ? WHERE person_id IN ({ph_src})",
                [target_id, *clean_sources],
            )

            face_rows = conn.execute(
                """
                SELECT id, photo_id, det_score, face_size_px, sharpness, embedding
                FROM photo_faces WHERE person_id = ?
                """,
                (target_id,),
            ).fetchall()

            if face_rows:
                vecs: list[np.ndarray] = []
                unique_sigs: set[Any] = set()
                best_face_id = int(target_row["cover_face_id"])
                best_score = -1.0
                for fr in face_rows:
                    fid = int(fr["id"])
                    pid = int(fr["photo_id"])
                    unique_sigs.add(sig_by_pid.get(pid, (pid,)))
                    vec = np.frombuffer(fr["embedding"], dtype=np.float32)
                    norm = float(np.linalg.norm(vec))
                    if norm > 0:
                        vec = vec / norm
                    vecs.append(vec)
                    q_score = (
                        float(fr["det_score"])
                        * (max(1.0, float(fr["face_size_px"])) ** 0.7)
                        * (min(120.0, max(1.0, float(fr["sharpness"]))) ** 0.3)
                    )
                    if q_score > best_score:
                        best_score = q_score
                        best_face_id = fid

                new_rep = np.mean(vecs, axis=0).astype(np.float32)
                rn = float(np.linalg.norm(new_rep))
                if rn > 0:
                    new_rep = new_rep / rn
                new_rep_bytes = new_rep.tobytes()

                conn.execute(
                    """
                    UPDATE persons
                    SET name = ?, cover_face_id = ?, photo_count = ?, rep_embedding = ?
                    WHERE id = ?
                    """,
                    (resolved_name, best_face_id, len(unique_sigs), new_rep_bytes, target_id),
                )
                if resolved_name:
                    conn.execute(
                        "INSERT INTO person_names (name, rep_embedding, updated_at) "
                        "VALUES (?, ?, ?)",
                        (resolved_name, new_rep_bytes, now_ts),
                    )

            conn.execute(f"DELETE FROM persons WHERE id IN ({ph_src})", clean_sources)
            conn.commit()

        self.reload_memory_index()
        return self.get_person(target_id)

    def reject_person_merge(self, person_a_id: int, person_b_id: int) -> bool:
        return self.reject_person_merge_group([person_a_id, person_b_id]) > 0

    def reject_person_merge_group(self, person_ids: list[int]) -> int:
        clean_ids = list(dict.fromkeys(int(pid) for pid in person_ids if int(pid) > 0))
        if len(clean_ids) < 2:
            return 0
        with self._db_lock, self._connect() as conn:
            ph = ",".join("?" for _ in clean_ids)
            rows = conn.execute(
                f"SELECT id, rep_embedding FROM persons WHERE id IN ({ph})",
                clean_ids,
            ).fetchall()
            rep_map = {int(r["id"]): r["rep_embedding"] for r in rows}
            present = [pid for pid in clean_ids if pid in rep_map]
            if len(present) < 2:
                return 0
            now_ts = int(time.time())
            pairs: list[tuple[bytes, bytes, int]] = []
            if len(present) <= 6:
                for i in range(len(present)):
                    for j in range(i + 1, len(present)):
                        pairs.append((rep_map[present[i]], rep_map[present[j]], now_ts))
            else:
                anchor = present[0]
                for other in present[1:]:
                    pairs.append((rep_map[anchor], rep_map[other], now_ts))
            conn.executemany(
                "INSERT INTO person_splits (rep_a, rep_b, created_at) VALUES (?, ?, ?)",
                pairs,
            )
            conn.commit()
        return len(pairs)
