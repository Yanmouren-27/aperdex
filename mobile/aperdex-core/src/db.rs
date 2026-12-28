use std::collections::{HashMap, HashSet};
use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use crate::color::{parse_palette, ColorSwatch};
use crate::face::{mean_l2_vec, ClusteredPerson, DetectedFace, NamedPersonCentroid, StoredFace};
use crate::inference::cosine_similarity;
use crate::types::{
    AlbumCount, CollectionSummary, ExifMeta, PersonSummary, PhotoAsset, PhotoRecord, TimelineMonth,
    EMBED_DIM,
};

pub struct StoredPhotoRow {
    pub record: PhotoRecord,
    pub swatches: Vec<ColorSwatch>,
    pub embedding: Vec<f32>,
    pub embed_version: i64,
}

pub struct MobileDb {
    conn: Connection,
}

impl MobileDb {
    pub fn open(db_path: &Path) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("create db dir: {e}"))?;
        }
        let conn = Connection::open(db_path).map_err(|e| format!("open sqlite: {e}"))?;
        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;",
        )
        .map_err(|e| format!("pragma sqlite: {e}"))?;
        let db = Self { conn };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> Result<(), String> {
        self.conn
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS photos (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    path TEXT NOT NULL UNIQUE,
                    album_name TEXT NOT NULL DEFAULT '',
                    filename TEXT NOT NULL,
                    ext TEXT NOT NULL DEFAULT '',
                    mtime_ns INTEGER NOT NULL DEFAULT 0,
                    size_bytes INTEGER NOT NULL DEFAULT 0,
                    width INTEGER NOT NULL DEFAULT 0,
                    height INTEGER NOT NULL DEFAULT 0,
                    taken_at TEXT NOT NULL DEFAULT '',
                    sharpness REAL NOT NULL DEFAULT 0,
                    embedding BLOB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_photos_taken ON photos(taken_at DESC);
                CREATE INDEX IF NOT EXISTS idx_photos_browse ON photos(
                    CASE WHEN taken_at <> '' THEN taken_at ELSE '0000' END DESC,
                    mtime_ns DESC, id DESC
                );
                CREATE INDEX IF NOT EXISTS idx_photos_album ON photos(album_name);

                CREATE TABLE IF NOT EXISTS photo_colors (
                    photo_id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
                    palette_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS photo_exif (
                    photo_id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
                    camera TEXT NOT NULL DEFAULT '',
                    lens TEXT NOT NULL DEFAULT '',
                    exposure TEXT NOT NULL DEFAULT '',
                    lat REAL,
                    lon REAL
                );

                CREATE TABLE IF NOT EXISTS photo_cull (
                    photo_id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
                    rating INTEGER NOT NULL DEFAULT 0,
                    rejected INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS photo_favorites (
                    photo_id INTEGER PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS photo_tags (
                    photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
                    tag TEXT NOT NULL,
                    PRIMARY KEY (photo_id, tag)
                );

                CREATE TABLE IF NOT EXISTS persons (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL DEFAULT '',
                    cover_photo_id INTEGER NOT NULL DEFAULT 0,
                    cover_face_id INTEGER NOT NULL DEFAULT 0,
                    rep_embedding BLOB
                );

                CREATE TABLE IF NOT EXISTS photo_persons (
                    photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
                    person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
                    PRIMARY KEY (photo_id, person_id)
                );

                CREATE TABLE IF NOT EXISTS photo_faces (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
                    det_score REAL NOT NULL DEFAULT 0,
                    bbox_json TEXT NOT NULL DEFAULT '[]',
                    face_size_px REAL NOT NULL DEFAULT 0,
                    sharpness REAL NOT NULL DEFAULT 0,
                    embedding BLOB NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_photo_faces_photo ON photo_faces(photo_id);

                CREATE TABLE IF NOT EXISTS meta (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS skipped_files (
                    path TEXT PRIMARY KEY,
                    mtime_ns INTEGER NOT NULL,
                    reason TEXT NOT NULL DEFAULT ''
                );

                -- Tombstones: photos the user removed from Aperdex. Rescans skip
                -- these so a removed photo never silently comes back.
                CREATE TABLE IF NOT EXISTS deleted_assets (
                    source_kind TEXT NOT NULL,
                    asset_key TEXT NOT NULL,
                    deleted_at INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (source_kind, asset_key)
                );

                CREATE TABLE IF NOT EXISTS collections (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    title TEXT NOT NULL,
                    cover_photo_id INTEGER,
                    created_at INTEGER NOT NULL DEFAULT 0,
                    updated_at INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS collection_photos (
                    collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
                    photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
                    added_at INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (collection_id, photo_id)
                );
                CREATE INDEX IF NOT EXISTS idx_collection_photos_coll ON collection_photos(collection_id, added_at DESC);
                CREATE TABLE IF NOT EXISTS person_excluded_photos (
                    person_id INTEGER NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
                    photo_id INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
                    PRIMARY KEY (person_id, photo_id)
                );",
            )
            .map_err(|e| format!("init schema: {e}"))?;

        // A legacy path is retained for desktop/test photos. New platform-library
        // assets are identified by a stable provider key, never by an OS path.
        for (column, declaration) in [
            ("source_kind", "TEXT NOT NULL DEFAULT 'file'"),
            ("asset_key", "TEXT NOT NULL DEFAULT ''"),
            ("content_revision", "TEXT NOT NULL DEFAULT ''"),
            ("embed_version", "INTEGER NOT NULL DEFAULT 0"),
            ("face_scanned", "INTEGER NOT NULL DEFAULT 0"),
        ] {
            let present: bool = self
                .conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM pragma_table_info('photos') WHERE name=?1",
                    params![column],
                    |r| r.get(0),
                )
                .map_err(|e| format!("inspect {column} migration: {e}"))?;
            if !present {
                self.conn
                    .execute_batch(&format!(
                        "ALTER TABLE photos ADD COLUMN {column} {declaration}"
                    ))
                    .map_err(|e| format!("add {column} migration: {e}"))?;
            }
        }
        for (column, declaration) in [
            ("cover_face_id", "INTEGER NOT NULL DEFAULT 0"),
            ("rep_embedding", "BLOB"),
            ("hidden", "INTEGER NOT NULL DEFAULT 0"),
        ] {
            let present: bool = self
                .conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM pragma_table_info('persons') WHERE name=?1",
                    params![column],
                    |r| r.get(0),
                )
                .map_err(|e| format!("inspect persons.{column} migration: {e}"))?;
            if !present {
                self.conn
                    .execute_batch(&format!(
                        "ALTER TABLE persons ADD COLUMN {column} {declaration}"
                    ))
                    .map_err(|e| format!("add persons.{column} migration: {e}"))?;
            }
        }
        {
            let present: bool = self
                .conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM pragma_table_info('photo_faces') WHERE name='ignored'",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| format!("inspect photo_faces.ignored migration: {e}"))?;
            if !present {
                self.conn
                    .execute_batch(
                        "ALTER TABLE photo_faces ADD COLUMN ignored INTEGER NOT NULL DEFAULT 0",
                    )
                    .map_err(|e| format!("add photo_faces.ignored migration: {e}"))?;
            }
        }
        self.conn
            .execute_batch(
                "UPDATE photos SET asset_key=path WHERE asset_key='';
             UPDATE photos SET content_revision=CAST(mtime_ns AS TEXT) WHERE content_revision='';
             CREATE UNIQUE INDEX IF NOT EXISTS idx_photos_source_asset
                ON photos(source_kind, asset_key)
                WHERE asset_key <> '';",
            )
            .map_err(|e| format!("migrate asset identity: {e}"))
    }

    fn with_savepoint<T, F>(&self, name: &str, f: F) -> Result<T, String>
    where
        F: FnOnce(&Connection) -> Result<T, String>,
    {
        self.conn
            .execute_batch(&format!("SAVEPOINT {name};"))
            .map_err(|e| format!("begin savepoint {name}: {e}"))?;
        match f(&self.conn) {
            Ok(val) => {
                self.conn
                    .execute_batch(&format!("RELEASE SAVEPOINT {name};"))
                    .map_err(|e| format!("release savepoint {name}: {e}"))?;
                Ok(val)
            }
            Err(err) => {
                let _ = self.conn.execute_batch(&format!(
                    "ROLLBACK TO SAVEPOINT {name}; RELEASE SAVEPOINT {name};"
                ));
                Err(err)
            }
        }
    }

    pub fn existing_photo_mtime(&self, path: &str) -> Result<Option<(i64, i64)>, String> {
        self.conn
            .query_row(
                "SELECT id, mtime_ns FROM photos WHERE path = ?1",
                params![path],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
            )
            .optional()
            .map_err(|e| format!("query mtime: {e}"))
    }

    /// Bulk-load indexed photo mtimes and previously failed/skipped files in one shot
    /// so rescanning 17,000+ photos skips unchanged & unreadable files in milliseconds.
    #[allow(clippy::type_complexity)]
    pub fn load_index_cursor(
        &self,
    ) -> Result<(HashMap<String, (i64, i64, i64, i64)>, HashMap<String, i64>), String> {
        let mut indexed = HashMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT path, id, mtime_ns, embed_version, face_scanned FROM photos")
                .map_err(|e| format!("prepare cursor photos: {e}"))?;
            let rows = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                })
                .map_err(|e| format!("query cursor photos: {e}"))?;
            for row in rows.flatten() {
                indexed.insert(row.0, (row.1, row.2, row.3, row.4));
            }
        }

        let mut skipped = HashMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT path, mtime_ns FROM skipped_files")
                .map_err(|e| format!("prepare cursor skipped: {e}"))?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
                .map_err(|e| format!("query cursor skipped: {e}"))?;
            for row in rows.flatten() {
                skipped.insert(row.0, row.1);
            }
        }
        Ok((indexed, skipped))
    }

    pub fn record_skipped_file(
        &self,
        path: &str,
        mtime_ns: i64,
        reason: &str,
    ) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO skipped_files (path, mtime_ns, reason) VALUES (?1, ?2, ?3)
                 ON CONFLICT(path) DO UPDATE SET
                   mtime_ns = excluded.mtime_ns,
                   reason = excluded.reason",
                params![path, mtime_ns, reason],
            )
            .map_err(|e| format!("record skipped file: {e}"))?;
        Ok(())
    }

    pub fn clear_skipped_file(&self, path: &str) -> Result<(), String> {
        let _ = self
            .conn
            .execute("DELETE FROM skipped_files WHERE path = ?1", params![path]);
        Ok(())
    }

    pub fn is_skipped_file(&self, path: &str, mtime_ns: i64) -> bool {
        self.conn
            .query_row(
                "SELECT mtime_ns FROM skipped_files WHERE path = ?1",
                params![path],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .ok()
            .flatten()
            .map(|saved| saved == mtime_ns)
            .unwrap_or(false)
    }

    /// Fast O(1)/indexed counts for status polling (never loads embeddings into RAM).
    pub fn quick_counts(&self) -> Result<(usize, usize, usize, Vec<i64>, i64), String> {
        let total_photos: usize = self
            .conn
            .query_row("SELECT COUNT(*) FROM photos", [], |r| r.get::<_, i64>(0))
            .map_err(|e| format!("count photos: {e}"))?
            .max(0) as usize;
        let total_favorites: usize = self
            .conn
            .query_row("SELECT COUNT(*) FROM photo_favorites", [], |r| {
                r.get::<_, i64>(0)
            })
            .map_err(|e| format!("count favs: {e}"))?
            .max(0) as usize;
        let total_people: usize = self
            .conn
            .query_row(
                "SELECT COUNT(DISTINCT pp.person_id)
                 FROM photo_persons pp
                 JOIN persons p ON p.id = pp.person_id
                 WHERE p.hidden = 0",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map_err(|e| format!("count people: {e}"))?
            .max(0) as usize;

        let mut rej_ids = Vec::new();
        let mut rej_bytes = 0i64;
        {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT p.id, p.size_bytes
                     FROM photo_cull c
                     JOIN photos p ON p.id = c.photo_id
                     WHERE c.rejected = 1",
                )
                .map_err(|e| format!("prepare rejected: {e}"))?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))
                .map_err(|e| format!("query rejected: {e}"))?;
            for row in rows.flatten() {
                rej_ids.push(row.0);
                rej_bytes += row.1;
            }
        }
        Ok((
            total_photos,
            total_favorites,
            total_people,
            rej_ids,
            rej_bytes,
        ))
    }

    pub fn favorite_cover_photo_id(&self) -> Result<Option<i64>, String> {
        self.conn
            .query_row(
                "SELECT p.id
                 FROM photo_favorites f
                 JOIN photos p ON p.id = f.photo_id
                 ORDER BY CASE WHEN p.taken_at <> '' THEN p.taken_at ELSE '0000' END DESC, p.mtime_ns DESC, p.id DESC
                 LIMIT 1",
                [],
                |r| r.get::<_, i64>(0),
            )
            .optional()
            .map_err(|e| format!("favorite cover: {e}"))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_photo(
        &self,
        path: &str,
        album_name: &str,
        filename: &str,
        ext: &str,
        mtime_ns: i64,
        size_bytes: i64,
        width: u32,
        height: u32,
        taken_at: &str,
        sharpness: f32,
        embedding: &[f32; EMBED_DIM],
        embed_version: i64,
        palette_json: &str,
        exif: &ExifMeta,
    ) -> Result<i64, String> {
        let blob = encode_f32_blob(embedding);
        self.with_savepoint("sp_upsert_photo", |conn| {
            conn.execute(
                "INSERT INTO photos (path, album_name, filename, ext, mtime_ns, size_bytes, width, height, taken_at, sharpness, embedding, embed_version, source_kind, asset_key, content_revision)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, 'file', ?13, ?14)
                 ON CONFLICT(path) DO UPDATE SET
                   album_name = excluded.album_name,
                   filename = excluded.filename,
                   ext = excluded.ext,
                   mtime_ns = excluded.mtime_ns,
                   size_bytes = excluded.size_bytes,
                   width = excluded.width,
                   height = excluded.height,
                   taken_at = excluded.taken_at,
                   sharpness = excluded.sharpness,
                   embedding = excluded.embedding,
                   embed_version = excluded.embed_version,
                   source_kind = excluded.source_kind,
                   asset_key = excluded.asset_key,
                   content_revision = excluded.content_revision",
                params![
                    path,
                    album_name,
                    filename,
                    ext,
                    mtime_ns,
                    size_bytes,
                    width as i64,
                    height as i64,
                    taken_at,
                    sharpness as f64,
                    blob,
                    embed_version,
                    path,
                    mtime_ns.to_string()
                ],
            )
            .map_err(|e| format!("upsert photo: {e}"))?;

            let photo_id: i64 = conn
                .query_row(
                    "SELECT id FROM photos WHERE path = ?1",
                    params![path],
                    |r| r.get(0),
                )
                .map_err(|e| format!("fetch photo id: {e}"))?;

            conn.execute(
                "INSERT INTO photo_colors (photo_id, palette_json) VALUES (?1, ?2)
                 ON CONFLICT(photo_id) DO UPDATE SET palette_json = excluded.palette_json",
                params![photo_id, palette_json],
            )
            .map_err(|e| format!("upsert color: {e}"))?;

            conn.execute(
                "INSERT INTO photo_exif (photo_id, camera, lens, exposure, lat, lon)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(photo_id) DO UPDATE SET
                   camera = excluded.camera,
                   lens = excluded.lens,
                   exposure = excluded.exposure,
                   lat = excluded.lat,
                   lon = excluded.lon",
                params![
                    photo_id,
                    &exif.camera,
                    &exif.lens,
                    &exif.exposure,
                    exif.lat,
                    exif.lon
                ],
            )
            .map_err(|e| format!("upsert exif: {e}"))?;

            Ok(photo_id)
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_asset(
        &self,
        source_kind: &str,
        asset: &PhotoAsset,
        width: u32,
        height: u32,
        taken_at: &str,
        sharpness: f32,
        embedding: &[f32; EMBED_DIM],
        embed_version: i64,
        palette_json: &str,
        exif: &ExifMeta,
    ) -> Result<i64, String> {
        let blob = encode_f32_blob(embedding);
        let content_revision = if asset.content_revision.is_empty() {
            asset.modified_at_ns.to_string()
        } else {
            asset.content_revision.clone()
        };
        self.with_savepoint("sp_upsert_asset", |conn| {
            conn.execute(
                "INSERT INTO photos (path, album_name, filename, ext, mtime_ns, size_bytes, width, height, taken_at, sharpness, embedding, embed_version, source_kind, asset_key, content_revision)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
                 ON CONFLICT(source_kind, asset_key) WHERE asset_key <> '' DO UPDATE SET
                   path=excluded.path, album_name=excluded.album_name, filename=excluded.filename,
                   ext=excluded.ext, mtime_ns=excluded.mtime_ns, size_bytes=excluded.size_bytes,
                   width=excluded.width, height=excluded.height, taken_at=excluded.taken_at,
                   sharpness=excluded.sharpness, embedding=excluded.embedding,
                   embed_version=excluded.embed_version,
                   content_revision=excluded.content_revision",
                params![
                    format!("asset://{source_kind}/{}", asset.asset_key), asset.album_name, asset.display_name,
                    asset.ext, asset.modified_at_ns, asset.size_bytes, width as i64, height as i64,
                    taken_at, sharpness as f64, blob, embed_version, source_kind, asset.asset_key, content_revision
                ],
            )
            .map_err(|e| format!("upsert library asset: {e}"))?;

            let photo_id: i64 = conn
                .query_row(
                    "SELECT id FROM photos WHERE source_kind=?1 AND asset_key=?2",
                    params![source_kind, asset.asset_key],
                    |r| r.get(0),
                )
                .map_err(|e| format!("fetch asset id: {e}"))?;
            conn.execute(
                "INSERT INTO photo_colors (photo_id, palette_json) VALUES (?1, ?2)
                 ON CONFLICT(photo_id) DO UPDATE SET palette_json=excluded.palette_json",
                params![photo_id, palette_json],
            )
            .map_err(|e| format!("upsert asset color: {e}"))?;
            conn.execute(
                "INSERT INTO photo_exif (photo_id, camera, lens, exposure, lat, lon)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(photo_id) DO UPDATE SET camera=excluded.camera, lens=excluded.lens,
                   exposure=excluded.exposure, lat=excluded.lat, lon=excluded.lon",
                params![
                    photo_id,
                    exif.camera,
                    exif.lens,
                    exif.exposure,
                    exif.lat,
                    exif.lon
                ],
            )
            .map_err(|e| format!("upsert asset exif: {e}"))?;
            Ok(photo_id)
        })
    }

    pub fn asset_revision(
        &self,
        source_kind: &str,
        asset_key: &str,
    ) -> Result<Option<(i64, String, i64, i64)>, String> {
        self.conn
            .query_row(
                "SELECT id, content_revision, embed_version, face_scanned FROM photos WHERE source_kind=?1 AND asset_key=?2",
                params![source_kind, asset_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(|e| format!("read asset revision: {e}"))
    }

    pub fn get_asset_key(&self, photo_id: i64) -> Result<Option<(String, String)>, String> {
        self.conn
            .query_row(
                "SELECT source_kind, asset_key FROM photos WHERE id=?1",
                params![photo_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| format!("get photo asset identity: {e}"))
    }

    pub fn face_ids_for_photos(&self, photo_ids: &[i64]) -> Result<Vec<i64>, String> {
        if photo_ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self
            .conn
            .prepare("SELECT id FROM photo_faces WHERE photo_id = ?1")
            .map_err(|e| format!("prepare face_ids_for_photos: {e}"))?;
        let mut out = Vec::new();
        for &pid in photo_ids {
            let rows = stmt
                .query_map(params![pid], |r| r.get::<_, i64>(0))
                .map_err(|e| format!("query face_ids_for_photos: {e}"))?;
            for item in rows {
                out.push(item.map_err(|e| format!("read face id: {e}"))?);
            }
        }
        Ok(out)
    }

    /// Remove indexed assets absent from a completed provider snapshot and return
    /// both removed photo IDs and orphaned face IDs so the caller can remove cached files.
    pub fn prune_missing_assets_with_faces(
        &self,
        source_kind: &str,
        seen_asset_keys: &HashSet<String>,
    ) -> Result<(Vec<i64>, Vec<i64>), String> {
        self.with_savepoint("sp_prune_missing_assets", |conn| {
            let mut stmt = conn
                .prepare("SELECT id, asset_key FROM photos WHERE source_kind=?1 AND asset_key<>''")
                .map_err(|e| format!("prepare source reconciliation: {e}"))?;
            let rows = stmt
                .query_map(params![source_kind], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(|e| format!("query source reconciliation: {e}"))?;
            let mut missing = Vec::new();
            for row in rows {
                let (id, key) = row.map_err(|e| format!("read source reconciliation row: {e}"))?;
                if !seen_asset_keys.contains(&key) {
                    missing.push(id);
                }
            }
            drop(stmt);

            let mut orphan_faces = Vec::new();
            if !missing.is_empty() {
                let mut fstmt = conn
                    .prepare("SELECT id FROM photo_faces WHERE photo_id = ?1")
                    .map_err(|e| format!("prepare orphan faces: {e}"))?;
                for &id in &missing {
                    let frows = fstmt
                        .query_map(params![id], |r| r.get::<_, i64>(0))
                        .map_err(|e| format!("query orphan faces: {e}"))?;
                    for fid in frows.flatten() {
                        orphan_faces.push(fid);
                    }
                }
            }

            for id in &missing {
                conn.execute("DELETE FROM photos WHERE id=?1", params![id])
                    .map_err(|e| format!("prune missing asset {id}: {e}"))?;
            }
            Ok((missing, orphan_faces))
        })
    }

    /// Remove indexed assets absent from a completed provider snapshot and return
    /// their IDs so the caller can remove cached thumbnails too.
    pub fn prune_missing_assets(
        &self,
        source_kind: &str,
        seen_asset_keys: &HashSet<String>,
    ) -> Result<Vec<i64>, String> {
        Ok(self
            .prune_missing_assets_with_faces(source_kind, seen_asset_keys)?
            .0)
    }

    pub fn load_all_photos(&self) -> Result<Vec<StoredPhotoRow>, String> {
        self.load_rows(true, -1, 0)
    }

    pub fn search_candidates(&self, with_embeddings: bool) -> Result<Vec<StoredPhotoRow>, String> {
        self.load_rows(with_embeddings, -1, 0)
    }

    /// Fetch only the visible page for the unfiltered gallery. The database
    /// mutex held by the caller keeps the count and page in the same scan state.
    pub fn browse_page(
        &self,
        offset: usize,
        limit: usize,
    ) -> Result<(usize, Vec<PhotoRecord>), String> {
        let total = self
            .conn
            .query_row("SELECT COUNT(*) FROM photos", [], |r| r.get::<_, usize>(0))
            .map_err(|e| format!("count gallery: {e}"))?;
        if offset >= total {
            return Ok((total, Vec::new()));
        }
        let rows = self.load_rows(false, limit.min(total) as i64, offset as i64)?;
        Ok((total, rows.into_iter().map(|row| row.record).collect()))
    }

    fn load_rows(
        &self,
        with_features: bool,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<StoredPhotoRow>, String> {
        self.load_rows_filtered(with_features, "", limit, offset)
    }

    /// `filter` is an internal, integer-only SQL predicate (never user text).
    fn load_rows_filtered(
        &self,
        with_features: bool,
        filter: &str,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<StoredPhotoRow>, String> {
        let where_clause = if filter.is_empty() {
            String::new()
        } else {
            format!("WHERE {filter}")
        };
        // Only similarity grouping needs the image feature vectors. Resolve tags
        // by photo ID so a page of 120 never loads tags for the entire library.
        let features = if with_features { "p.embedding" } else { "X''" };
        let sql = format!(
                "SELECT p.id, p.path, p.album_name, p.filename, p.ext, p.mtime_ns, p.size_bytes,
                        p.width, p.height, p.taken_at, p.sharpness, {features},
                        COALESCE(pc.palette_json, '[]'),
                        COALESCE(pe.camera, ''), COALESCE(pe.lens, ''), COALESCE(pe.exposure, ''),
                        COALESCE(cu.rating, 0), COALESCE(cu.rejected, 0),
                        CASE WHEN fav.photo_id IS NOT NULL THEN 1 ELSE 0 END,
                        (SELECT json_group_array(tag) FROM
                         (SELECT tag FROM photo_tags WHERE photo_id=p.id ORDER BY tag)),
                        p.embed_version,
                        pe.lat, pe.lon,
                        (SELECT json_group_array(person_id) FROM
                         (SELECT pp.person_id FROM photo_persons pp
                          JOIN persons per ON per.id = pp.person_id
                          WHERE pp.photo_id = p.id AND per.hidden = 0
                          ORDER BY pp.person_id))
                 FROM photos p
                 LEFT JOIN photo_colors pc ON pc.photo_id = p.id
                 LEFT JOIN photo_exif pe ON pe.photo_id = p.id
                 LEFT JOIN photo_cull cu ON cu.photo_id = p.id
                 LEFT JOIN photo_favorites fav ON fav.photo_id = p.id
                 {where_clause}
                 ORDER BY CASE WHEN p.taken_at <> '' THEN p.taken_at ELSE '0000' END DESC, p.mtime_ns DESC, p.id DESC
                 LIMIT ?1 OFFSET ?2");
        let mut stmt = self
            .conn
            .prepare(&sql)
            .map_err(|e| format!("prepare photo rows: {e}"))?;

        let rows = stmt
            .query_map(params![limit, offset], |r| {
                let id: i64 = r.get(0)?;
                let blob: Vec<u8> = r.get(11)?;
                let palette_raw: String = r.get(12)?;
                let swatches = parse_palette(&palette_raw);
                let palette = swatches.iter().map(|s| s.hex.clone()).collect();
                let lat: Option<f64> = r.get(21)?;
                let lon: Option<f64> = r.get(22)?;
                let person_ids_raw: String = r.get(23)?;
                let person_ids: Vec<i64> =
                    serde_json::from_str(&person_ids_raw).unwrap_or_default();
                let record = PhotoRecord {
                    id,
                    path: r.get(1)?,
                    album_name: r.get(2)?,
                    filename: r.get(3)?,
                    ext: r.get(4)?,
                    mtime_ns: r.get(5)?,
                    size_bytes: r.get(6)?,
                    width: r.get::<_, i64>(7)?.max(0) as u32,
                    height: r.get::<_, i64>(8)?.max(0) as u32,
                    taken_at: r.get(9)?,
                    sharpness: r.get::<_, f64>(10)? as f32,
                    camera: r.get(13)?,
                    lens: r.get(14)?,
                    exposure: r.get(15)?,
                    rating: r.get::<_, i64>(16)?.clamp(0, 5) as u8,
                    rejected: r.get::<_, i64>(17)? != 0,
                    is_favorite: r.get::<_, i64>(18)? != 0,
                    palette,
                    tags: serde_json::from_str(&r.get::<_, String>(19)?).unwrap_or_default(),
                    match_pct: None,
                    person_ids,
                    lat,
                    lon,
                };
                let embed_version: i64 = r.get(20)?;
                Ok(StoredPhotoRow {
                    record,
                    swatches,
                    embedding: decode_f32_blob(&blob),
                    embed_version,
                })
            })
            .map_err(|e| format!("map photos: {e}"))?;

        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| format!("read photo row: {e}"))?);
        }
        Ok(out)
    }

    pub fn get_photo_path(&self, photo_id: i64) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT path FROM photos WHERE id = ?1",
                params![photo_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| format!("get photo path: {e}"))
    }

    pub fn update_cull(
        &self,
        photo_id: i64,
        rating: Option<u8>,
        rejected: Option<bool>,
        favorite: Option<bool>,
    ) -> Result<(), String> {
        self.with_savepoint("sp_update_cull", |conn| {
            if rating.is_some() || rejected.is_some() {
                let (cur_rating, cur_rej): (i64, i64) = conn
                    .query_row(
                        "SELECT rating, rejected FROM photo_cull WHERE photo_id = ?1",
                        params![photo_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| format!("read cull: {e}"))?
                    .unwrap_or((0, 0));

                let new_rating = rating.map(|v| v.min(5) as i64).unwrap_or(cur_rating);
                let new_rej = rejected.map(|v| if v { 1 } else { 0 }).unwrap_or(cur_rej);
                conn.execute(
                    "INSERT INTO photo_cull (photo_id, rating, rejected) VALUES (?1, ?2, ?3)
                     ON CONFLICT(photo_id) DO UPDATE SET rating = excluded.rating, rejected = excluded.rejected",
                    params![photo_id, new_rating, new_rej],
                )
                .map_err(|e| format!("write cull: {e}"))?;
            }
            if let Some(fav) = favorite {
                if fav {
                    conn.execute(
                        "INSERT OR IGNORE INTO photo_favorites (photo_id) VALUES (?1)",
                        params![photo_id],
                    )
                    .map_err(|e| format!("add favorite: {e}"))?;
                } else {
                    conn.execute(
                        "DELETE FROM photo_favorites WHERE photo_id = ?1",
                        params![photo_id],
                    )
                    .map_err(|e| format!("remove favorite: {e}"))?;
                }
            }
            Ok(())
        })
    }

    pub fn delete_photos(&self, ids: &[i64]) -> Result<usize, String> {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        self.with_savepoint("sp_delete_photos", |conn| {
            let mut deleted = 0usize;
            for &id in ids {
                conn.execute(
                    "INSERT OR REPLACE INTO deleted_assets (source_kind, asset_key, deleted_at)
                     SELECT source_kind, CASE WHEN asset_key <> '' THEN asset_key ELSE path END, ?2
                     FROM photos WHERE id = ?1",
                    params![id, now],
                )
                .map_err(|e| format!("tombstone photo {id}: {e}"))?;
                let n = conn
                    .execute("DELETE FROM photos WHERE id = ?1", params![id])
                    .map_err(|e| format!("delete photo {id}: {e}"))?;
                deleted += n;
            }
            Ok(deleted)
        })
    }

    /// Asset keys (or legacy paths) the user removed for one source kind.
    pub fn deleted_asset_keys(&self, source_kind: &str) -> Result<HashSet<String>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT asset_key FROM deleted_assets WHERE source_kind = ?1")
            .map_err(|e| format!("prepare deleted_assets: {e}"))?;
        let rows = stmt
            .query_map(params![source_kind], |r| r.get::<_, String>(0))
            .map_err(|e| format!("query deleted_assets: {e}"))?;
        Ok(rows.flatten().collect())
    }

    pub fn is_asset_deleted(&self, source_kind: &str, asset_key: &str) -> Result<bool, String> {
        self.conn
            .query_row(
                "SELECT COUNT(*) > 0 FROM deleted_assets WHERE source_kind = ?1 AND asset_key = ?2",
                params![source_kind, asset_key],
                |r| r.get(0),
            )
            .map_err(|e| format!("query tombstone: {e}"))
    }

    pub fn deleted_asset_count(&self) -> Result<usize, String> {
        self.conn
            .query_row("SELECT COUNT(*) FROM deleted_assets", [], |r| r.get::<_, i64>(0))
            .map(|n| n.max(0) as usize)
            .map_err(|e| format!("count tombstones: {e}"))
    }

    /// Forget all removal tombstones so the next scan re-adds those photos.
    pub fn clear_deleted_assets(&self) -> Result<usize, String> {
        self.conn
            .execute("DELETE FROM deleted_assets", [])
            .map_err(|e| format!("clear tombstones: {e}"))
    }

    /// Fetch specific photos by id, preserving the caller's order. Missing ids
    /// are silently omitted so callers can show them as "removed".
    pub fn photos_by_ids(&self, ids: &[i64]) -> Result<Vec<PhotoRecord>, String> {
        let mut out = Vec::with_capacity(ids.len());
        for chunk in ids.chunks(400) {
            let list = chunk
                .iter()
                .map(|id| id.to_string())
                .collect::<Vec<_>>()
                .join(",");
            let rows = self.load_rows_filtered(
                false,
                &format!("p.id IN ({list})"),
                chunk.len() as i64,
                0,
            )?;
            let mut by_id: HashMap<i64, PhotoRecord> =
                rows.into_iter().map(|r| (r.record.id, r.record)).collect();
            for id in chunk {
                if let Some(rec) = by_id.remove(id) {
                    out.push(rec);
                }
            }
        }
        Ok(out)
    }

    pub fn person_photo_ids(&self, person_id: i64) -> Result<HashSet<i64>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT photo_id FROM photo_persons WHERE person_id = ?1")
            .map_err(|e| format!("prepare person photos: {e}"))?;
        let rows = stmt
            .query_map(params![person_id], |r| r.get::<_, i64>(0))
            .map_err(|e| format!("query person photos: {e}"))?;
        let mut set = HashSet::new();
        for id in rows.flatten() {
            set.insert(id);
        }
        Ok(set)
    }

    pub fn get_self_person_id(&self) -> Result<Option<i64>, String> {
        Ok(self
            .get_meta("self_person_id")?
            .and_then(|s| s.trim().parse::<i64>().ok())
            .filter(|&id| id > 0))
    }

    pub fn set_self_person_id(&self, person_id: Option<i64>) -> Result<(), String> {
        match person_id {
            Some(pid) => {
                let exists: i64 = self
                    .conn
                    .query_row(
                        "SELECT COUNT(*) FROM persons WHERE id = ?1",
                        params![pid],
                        |r| r.get(0),
                    )
                    .map_err(|e| format!("check self person: {e}"))?;
                if exists == 0 {
                    return Err("找不到要设为「我」的人物".to_string());
                }
                self.set_meta("self_person_id", &pid.to_string())
            }
            None => self.delete_meta("self_person_id"),
        }
    }

    fn query_people(&self, hidden: bool) -> Result<Vec<PersonSummary>, String> {
        let hidden_flag: i64 = if hidden { 1 } else { 0 };
        let self_id = self.get_self_person_id()?;

        let mut co_map: HashMap<i64, Vec<i64>> = HashMap::new();
        if !hidden {
            let mut co_stmt = self
                .conn
                .prepare(
                    "SELECT a.person_id, b.person_id, COUNT(*) AS shared
                     FROM photo_persons a
                     JOIN photo_persons b ON a.photo_id = b.photo_id AND a.person_id <> b.person_id
                     JOIN persons pa ON pa.id = a.person_id AND pa.hidden = 0
                     JOIN persons pb ON pb.id = b.person_id AND pb.hidden = 0
                     GROUP BY a.person_id, b.person_id
                     ORDER BY a.person_id ASC, shared DESC, b.person_id ASC",
                )
                .map_err(|e| format!("prepare co_occurrences: {e}"))?;
            let co_rows = co_stmt
                .query_map([], |r| {
                    Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|e| format!("query co_occurrences: {e}"))?;
            for pair in co_rows.flatten() {
                let entry = co_map.entry(pair.0).or_default();
                if entry.len() < 4 {
                    entry.push(pair.1);
                }
            }
        }

        let mut stmt = self
            .conn
            .prepare(
                "SELECT p.id, p.name, p.cover_photo_id, p.cover_face_id, COUNT(pp.photo_id) AS cnt, p.hidden
                 FROM persons p
                 JOIN photo_persons pp ON pp.person_id = p.id
                 WHERE p.hidden = ?1
                 GROUP BY p.id
                 ORDER BY cnt DESC, p.id ASC",
            )
            .map_err(|e| format!("prepare list_people: {e}"))?;
        let rows = stmt
            .query_map(params![hidden_flag], |r| {
                let id: i64 = r.get(0)?;
                let name: String = r.get(1)?;
                let cover_photo_id: i64 = r.get(2)?;
                let cover_face_raw: i64 = r.get(3)?;
                let photo_count: usize = r.get::<_, i64>(4)?.max(0) as usize;
                let is_hidden: bool = r.get::<_, i64>(5)? != 0;
                Ok((id, name, cover_photo_id, cover_face_raw, photo_count, is_hidden))
            })
            .map_err(|e| format!("query list_people: {e}"))?;
        let mut out = Vec::new();
        let mut unnamed_seq = 0usize;
        for item in rows {
            let (id, name, cover_photo_id, cover_face_raw, photo_count, is_hidden) =
                item.map_err(|e| format!("read person: {e}"))?;
            let display_name = if name.trim().is_empty() {
                unnamed_seq += 1;
                if is_hidden {
                    format!("已隐藏人物 {unnamed_seq}")
                } else {
                    format!("人物 {unnamed_seq}")
                }
            } else {
                name.clone()
            };
            let is_self = !is_hidden && self_id == Some(id);
            let co_occurring_ids = co_map.remove(&id).unwrap_or_default();
            out.push(PersonSummary {
                id,
                name,
                display_name,
                cover_photo_id,
                cover_face_id: (cover_face_raw > 0).then_some(cover_face_raw),
                photo_count,
                hidden: is_hidden,
                is_self,
                co_occurring_ids,
            });
        }
        Ok(out)
    }

    pub fn list_people(&self) -> Result<Vec<PersonSummary>, String> {
        self.query_people(false)
    }

    pub fn list_hidden_people(&self) -> Result<Vec<PersonSummary>, String> {
        self.query_people(true)
    }

    pub fn hidden_people_count(&self) -> Result<usize, String> {
        self.conn
            .query_row(
                "SELECT COUNT(DISTINCT pp.person_id)
                 FROM photo_persons pp
                 JOIN persons p ON p.id = pp.person_id
                 WHERE p.hidden = 1",
                [],
                |r| r.get::<_, i64>(0),
            )
            .map(|n| n.max(0) as usize)
            .map_err(|e| format!("count hidden people: {e}"))
    }

    pub fn replace_photo_faces(
        &self,
        photo_id: i64,
        faces: &[DetectedFace],
    ) -> Result<Vec<(i64, [f32; 4])>, String> {
        self.with_savepoint("sp_replace_photo_faces", |conn| {
            let deleted = conn
                .execute(
                    "DELETE FROM photo_faces WHERE photo_id = ?1",
                    params![photo_id],
                )
                .map_err(|e| format!("clear photo faces: {e}"))?;

            let mut inserted = Vec::with_capacity(faces.len());
            for f in faces {
                let bbox_json =
                    serde_json::to_string(&f.bbox_norm).unwrap_or_else(|_| "[]".into());
                let blob = encode_f32_blob(&f.embedding);
                conn.execute(
                    "INSERT INTO photo_faces (photo_id, det_score, bbox_json, face_size_px, sharpness, embedding)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        photo_id,
                        f.det_score as f64,
                        bbox_json,
                        f.face_size_px as f64,
                        f.sharpness as f64,
                        blob
                    ],
                )
                .map_err(|e| format!("insert photo face: {e}"))?;
                inserted.push((conn.last_insert_rowid(), f.bbox_norm));
            }

            conn.execute(
                "UPDATE photos SET face_scanned = 1 WHERE id = ?1",
                params![photo_id],
            )
            .map_err(|e| format!("mark face_scanned: {e}"))?;
            if !faces.is_empty() || deleted > 0 {
                conn.execute(
                    "INSERT INTO meta (key, value) VALUES ('faces_need_recluster', '1')
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    [],
                )
                .map_err(|e| format!("mark faces_need_recluster: {e}"))?;
            }
            Ok(inserted)
        })
    }

    pub fn load_all_faces(&self) -> Result<Vec<StoredFace>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT id, photo_id, det_score, face_size_px, sharpness, embedding
                 FROM photo_faces
                 WHERE ignored = 0
                 ORDER BY id ASC",
            )
            .map_err(|e| format!("prepare load_all_faces: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                let blob: Vec<u8> = r.get(5)?;
                Ok(StoredFace {
                    face_id: r.get(0)?,
                    photo_id: r.get(1)?,
                    det_score: r.get::<_, f64>(2)? as f32,
                    face_size_px: r.get::<_, f64>(3)? as f32,
                    sharpness: r.get::<_, f64>(4)? as f32,
                    embedding: decode_f32_blob(&blob),
                })
            })
            .map_err(|e| format!("query load_all_faces: {e}"))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| format!("read stored face: {e}"))?);
        }
        Ok(out)
    }

    pub fn named_person_centroids(&self) -> Result<Vec<NamedPersonCentroid>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT name, rep_embedding, hidden
                 FROM persons
                 WHERE (TRIM(name) <> '' OR hidden = 1) AND rep_embedding IS NOT NULL",
            )
            .map_err(|e| format!("prepare named_person_centroids: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                let blob: Vec<u8> = r.get(1)?;
                let hidden: bool = r.get::<_, i64>(2)? != 0;
                Ok(NamedPersonCentroid {
                    name: r.get(0)?,
                    rep_embedding: decode_f32_blob(&blob),
                    hidden,
                })
            })
            .map_err(|e| format!("query named_person_centroids: {e}"))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| format!("read named centroid: {e}"))?);
        }
        Ok(out)
    }

    pub fn replace_clustered_people(&self, clusters: &[ClusteredPerson]) -> Result<usize, String> {
        // Keep manually created groups (those with no rep_embedding) intact; replace auto-clustered rows.
        self.with_savepoint("sp_replace_clustered_people", |conn| {
            conn.execute("DELETE FROM persons WHERE rep_embedding IS NOT NULL", [])
                .map_err(|e| format!("clear clustered persons: {e}"))?;

            for cl in clusters {
                let blob = encode_f32_blob(&cl.rep_embedding);
                let hidden_flag: i64 = if cl.hidden { 1 } else { 0 };
                conn.execute(
                    "INSERT INTO persons (name, cover_photo_id, cover_face_id, rep_embedding, hidden)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![cl.name.trim(), cl.cover_photo_id, cl.cover_face_id, blob, hidden_flag],
                )
                .map_err(|e| format!("insert clustered person: {e}"))?;
                let person_id = conn.last_insert_rowid();
                for &pid in &cl.photo_ids {
                    conn.execute(
                        "INSERT OR IGNORE INTO photo_persons (photo_id, person_id) VALUES (?1, ?2)",
                        params![pid, person_id],
                    )
                    .map_err(|e| format!("link clustered photo_person: {e}"))?;
                }
            }
            conn.execute(
                "INSERT INTO meta (key, value) VALUES ('faces_need_recluster', '0')
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [],
            )
            .map_err(|e| format!("clear faces_need_recluster: {e}"))?;
            Ok(clusters.len())
        })
    }

    pub fn faces_need_recluster(&self) -> bool {
        self.get_meta("faces_need_recluster")
            .ok()
            .flatten()
            .as_deref()
            == Some("1")
    }

    pub fn clear_face_data(&self) -> Result<Vec<i64>, String> {
        self.with_savepoint("sp_clear_face_data", |conn| {
            let mut stmt = conn
                .prepare("SELECT id FROM photo_faces ORDER BY id ASC")
                .map_err(|e| format!("prepare clear_face_data: {e}"))?;
            let rows = stmt
                .query_map([], |r| r.get::<_, i64>(0))
                .map_err(|e| format!("query clear_face_data: {e}"))?;
            let mut face_ids = Vec::new();
            for item in rows {
                face_ids.push(item.map_err(|e| format!("read face id: {e}"))?);
            }
            drop(stmt);

            conn.execute("DELETE FROM photo_faces", [])
                .map_err(|e| format!("delete photo_faces: {e}"))?;
            conn.execute("DELETE FROM persons WHERE rep_embedding IS NOT NULL", [])
                .map_err(|e| format!("delete auto-clustered persons: {e}"))?;
            conn.execute("UPDATE photos SET face_scanned = 0", [])
                .map_err(|e| format!("reset face_scanned: {e}"))?;
            conn.execute(
                "INSERT INTO meta (key, value) VALUES ('faces_need_recluster', '0')
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [],
            )
            .map_err(|e| format!("clear faces_need_recluster: {e}"))?;

            Ok(face_ids)
        })
    }

    pub fn rename_person(&self, person_id: i64, name: &str) -> Result<(), String> {
        self.conn
            .execute(
                "UPDATE persons SET name = ?1 WHERE id = ?2",
                params![name.trim(), person_id],
            )
            .map_err(|e| format!("rename person: {e}"))?;
        Ok(())
    }

    pub fn ensure_person_group(&self, name: &str, photo_ids: &[i64]) -> Result<i64, String> {
        if photo_ids.is_empty() {
            return Err("empty photo list for person group".to_string());
        }
        self.with_savepoint("sp_ensure_person_group", |conn| {
            let cover = photo_ids[0];
            let existing: Option<i64> = conn
                .query_row(
                    "SELECT id FROM persons WHERE name = ?1",
                    params![name.trim()],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("check person: {e}"))?;

            let person_id = match existing {
                Some(id) => id,
                None => {
                    conn.execute(
                        "INSERT INTO persons (name, cover_photo_id) VALUES (?1, ?2)",
                        params![name.trim(), cover],
                    )
                    .map_err(|e| format!("insert person: {e}"))?;
                    conn.last_insert_rowid()
                }
            };

            for &pid in photo_ids {
                conn.execute(
                    "INSERT OR IGNORE INTO photo_persons (photo_id, person_id) VALUES (?1, ?2)",
                    params![pid, person_id],
                )
                .map_err(|e| format!("link photo_person: {e}"))?;
            }
            Ok(person_id)
        })
    }

    pub fn set_person_hidden(&self, person_id: i64, hidden: bool) -> Result<(), String> {
        let updated = self
            .conn
            .execute(
                "UPDATE persons SET hidden = ?1 WHERE id = ?2",
                params![if hidden { 1i64 } else { 0i64 }, person_id],
            )
            .map_err(|e| format!("set person hidden: {e}"))?;
        if updated == 0 {
            return Err("找不到该人物".to_string());
        }
        Ok(())
    }

    pub fn merge_people(&self, source_id: i64, target_id: i64) -> Result<PersonSummary, String> {
        if source_id == target_id {
            return Err("不能合并同一人物".to_string());
        }
        self.with_savepoint("sp_merge_people", |conn| {
            struct PersonMergeRow {
                name: String,
                cover_photo_id: i64,
                cover_face_id: i64,
                rep_embedding: Option<Vec<u8>>,
                hidden: i64,
            }
            let load = |id: i64| -> Result<PersonMergeRow, String> {
                conn.query_row(
                    "SELECT name, cover_photo_id, cover_face_id, rep_embedding, hidden
                     FROM persons WHERE id = ?1",
                    params![id],
                    |r| {
                        Ok(PersonMergeRow {
                            name: r.get(0)?,
                            cover_photo_id: r.get(1)?,
                            cover_face_id: r.get(2)?,
                            rep_embedding: r.get(3)?,
                            hidden: r.get(4)?,
                        })
                    },
                )
                .optional()
                .map_err(|e| format!("load person {id}: {e}"))?
                .ok_or_else(|| "找不到要合并的人物".to_string())
            };
            let src = load(source_id)?;
            let tgt = load(target_id)?;
            let (s_name, s_cover_p, s_cover_f, s_emb) =
                (src.name, src.cover_photo_id, src.cover_face_id, src.rep_embedding);
            let (t_name, t_cover_p, t_cover_f, t_emb, t_hidden) = (
                tgt.name,
                tgt.cover_photo_id,
                tgt.cover_face_id,
                tgt.rep_embedding,
                tgt.hidden,
            );

            // Move links BEFORE deleting source_id (ON DELETE CASCADE removes source links).
            conn.execute(
                "INSERT OR IGNORE INTO photo_persons (photo_id, person_id)
                 SELECT photo_id, ?2 FROM photo_persons WHERE person_id = ?1",
                params![source_id, target_id],
            )
            .map_err(|e| format!("move photo_persons: {e}"))?;

            let new_name = if t_name.trim().is_empty() && !s_name.trim().is_empty() {
                s_name.trim().to_string()
            } else {
                t_name
            };
            let new_cover_p = if t_cover_p > 0 { t_cover_p } else { s_cover_p };
            let new_cover_f = if t_cover_p > 0 && t_cover_f > 0 {
                t_cover_f
            } else if t_cover_p <= 0 && s_cover_f > 0 {
                s_cover_f
            } else {
                t_cover_f
            };
            let new_emb_blob: Option<Vec<u8>> = match (t_emb, s_emb) {
                (Some(tb), Some(sb)) => {
                    let tv = decode_f32_blob(&tb);
                    let sv = decode_f32_blob(&sb);
                    if tv.len() == EMBED_DIM && sv.len() == EMBED_DIM {
                        Some(encode_f32_blob(&mean_l2_vec(&[&tv, &sv])))
                    } else if tv.len() == EMBED_DIM {
                        Some(tb)
                    } else if sv.len() == EMBED_DIM {
                        Some(sb)
                    } else {
                        None
                    }
                }
                (Some(tb), None) => Some(tb),
                (None, Some(sb)) => Some(sb),
                (None, None) => None,
            };

            conn.execute(
                "UPDATE persons
                 SET name = ?1, cover_photo_id = ?2, cover_face_id = ?3, rep_embedding = ?4
                 WHERE id = ?5",
                params![new_name, new_cover_p, new_cover_f, new_emb_blob, target_id],
            )
            .map_err(|e| format!("update merged person: {e}"))?;

            conn.execute("DELETE FROM persons WHERE id = ?1", params![source_id])
                .map_err(|e| format!("delete source person: {e}"))?;

            let cur_self: Option<String> = conn
                .query_row(
                    "SELECT value FROM meta WHERE key = 'self_person_id'",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| format!("read self_person_id: {e}"))?;
            let self_id = cur_self
                .and_then(|s| s.trim().parse::<i64>().ok())
                .filter(|&id| id > 0);
            let final_self_id = if self_id == Some(source_id) {
                conn.execute(
                    "INSERT INTO meta (key, value) VALUES ('self_person_id', ?1)
                     ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    params![target_id.to_string()],
                )
                .map_err(|e| format!("transfer self_person_id: {e}"))?;
                Some(target_id)
            } else {
                self_id
            };

            let photo_count: usize = conn
                .query_row(
                    "SELECT COUNT(*) FROM photo_persons WHERE person_id = ?1",
                    params![target_id],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(|e| format!("count merged photos: {e}"))?
                .max(0) as usize;

            let display_name = if new_name.trim().is_empty() {
                format!("人物 {target_id}")
            } else {
                new_name.clone()
            };
            let is_hidden = t_hidden != 0;
            let mut co_occurring_ids = Vec::new();
            if !is_hidden {
                let mut co_stmt = conn
                    .prepare(
                        "SELECT b.person_id, COUNT(*) AS shared
                         FROM photo_persons a
                         JOIN photo_persons b ON a.photo_id = b.photo_id AND b.person_id <> a.person_id
                         JOIN persons pb ON pb.id = b.person_id AND pb.hidden = 0
                         WHERE a.person_id = ?1
                         GROUP BY b.person_id
                         ORDER BY shared DESC, b.person_id ASC
                         LIMIT 4",
                    )
                    .map_err(|e| format!("prepare merged co_occurrences: {e}"))?;
                let co_rows = co_stmt
                    .query_map(params![target_id], |r| r.get::<_, i64>(0))
                    .map_err(|e| format!("query merged co_occurrences: {e}"))?;
                for cid in co_rows.flatten() {
                    co_occurring_ids.push(cid);
                }
            }
            Ok(PersonSummary {
                id: target_id,
                name: new_name,
                display_name,
                cover_photo_id: new_cover_p,
                cover_face_id: (new_cover_f > 0).then_some(new_cover_f),
                photo_count,
                hidden: is_hidden,
                is_self: !is_hidden && final_self_id == Some(target_id),
                co_occurring_ids,
            })
        })
    }

    pub fn remove_photos_from_person(
        &self,
        person_id: i64,
        photo_ids: &[i64],
    ) -> Result<usize, String> {
        if photo_ids.is_empty() {
            return Ok(0);
        }
        self.with_savepoint("sp_remove_photos_from_person", |conn| {
            let (cur_cover, rep_blob): (i64, Option<Vec<u8>>) = conn
                .query_row(
                    "SELECT cover_photo_id, rep_embedding FROM persons WHERE id = ?1",
                    params![person_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| format!("load person for removal: {e}"))?
                .ok_or_else(|| "找不到该人物".to_string())?;
            let rep_vec = rep_blob
                .as_deref()
                .map(decode_f32_blob)
                .filter(|v| v.len() == EMBED_DIM);

            let mut removed = 0usize;
            for &photo_id in photo_ids {
                let n = conn
                    .execute(
                        "DELETE FROM photo_persons WHERE person_id = ?1 AND photo_id = ?2",
                        params![person_id, photo_id],
                    )
                    .map_err(|e| format!("unlink photo_person: {e}"))?;
                if n > 0 {
                    removed += n;
                    conn.execute(
                        "INSERT OR IGNORE INTO person_excluded_photos (person_id, photo_id)
                         VALUES (?1, ?2)",
                        params![person_id, photo_id],
                    )
                    .map_err(|e| format!("exclude person photo: {e}"))?;
                }
                // Mark the matching face on this photo ignored so recluster won't pull it back.
                let mut fstmt = conn
                    .prepare("SELECT id, embedding FROM photo_faces WHERE photo_id = ?1 AND ignored = 0")
                    .map_err(|e| format!("prepare faces for removal: {e}"))?;
                let faces: Vec<(i64, Vec<f32>)> = fstmt
                    .query_map(params![photo_id], |r| {
                        let blob: Vec<u8> = r.get(1)?;
                        Ok((r.get::<_, i64>(0)?, decode_f32_blob(&blob)))
                    })
                    .map_err(|e| format!("query faces for removal: {e}"))?
                    .flatten()
                    .collect();
                drop(fstmt);

                if faces.len() == 1 {
                    conn.execute(
                        "UPDATE photo_faces SET ignored = 1 WHERE id = ?1",
                        params![faces[0].0],
                    )
                    .map_err(|e| format!("ignore face: {e}"))?;
                } else if faces.len() > 1 {
                    if let Some(ref rep) = rep_vec {
                        if let Some((best_id, _)) = faces
                            .iter()
                            .filter(|(_, emb)| emb.len() == EMBED_DIM)
                            .map(|(fid, emb)| (*fid, cosine_similarity(rep, emb)))
                            .max_by(|a, b| a.1.total_cmp(&b.1))
                        {
                            conn.execute(
                                "UPDATE photo_faces SET ignored = 1 WHERE id = ?1",
                                params![best_id],
                            )
                            .map_err(|e| format!("ignore matched face: {e}"))?;
                        }
                    }
                }
            }

            // Pick a fresh cover if the old cover was removed.
            if photo_ids.contains(&cur_cover) {
                let next_cover: Option<i64> = conn
                    .query_row(
                        "SELECT photo_id FROM photo_persons WHERE person_id = ?1 LIMIT 1",
                        params![person_id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| format!("next cover photo: {e}"))?;
                if let Some(new_pid) = next_cover {
                    let next_face: i64 = conn
                        .query_row(
                            "SELECT id FROM photo_faces WHERE photo_id = ?1 AND ignored = 0 ORDER BY det_score DESC LIMIT 1",
                            params![new_pid],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(|e| format!("next cover face: {e}"))?
                        .unwrap_or(0);
                    conn.execute(
                        "UPDATE persons SET cover_photo_id = ?1, cover_face_id = ?2 WHERE id = ?3",
                        params![new_pid, next_face, person_id],
                    )
                    .map_err(|e| format!("update cover: {e}"))?;
                } else {
                    conn.execute(
                        "UPDATE persons SET cover_photo_id = 0, cover_face_id = 0 WHERE id = ?1",
                        params![person_id],
                    )
                    .map_err(|e| format!("clear cover: {e}"))?;
                }
            }
            Ok(removed)
        })
    }

    // ==================== SQLITE COLLECTIONS (A-07) ====================
    fn now_unix_secs() -> i64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0)
    }

    fn fetch_collection_summary(
        conn: &Connection,
        collection_id: i64,
    ) -> Result<CollectionSummary, String> {
        let (id, title, raw_cover, created_at, updated_at): (i64, String, Option<i64>, i64, i64) =
            conn.query_row(
                "SELECT id, title, cover_photo_id, created_at, updated_at
                 FROM collections WHERE id = ?1",
                params![collection_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()
            .map_err(|e| format!("load collection {collection_id}: {e}"))?
            .ok_or_else(|| "找不到该合集".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT cp.photo_id
                 FROM collection_photos cp
                 JOIN photos p ON p.id = cp.photo_id
                 WHERE cp.collection_id = ?1
                 ORDER BY cp.added_at DESC, cp.photo_id DESC",
            )
            .map_err(|e| format!("prepare collection photos: {e}"))?;
        let photo_ids: Vec<i64> = stmt
            .query_map(params![collection_id], |r| r.get::<_, i64>(0))
            .map_err(|e| format!("query collection photo ids: {e}"))?
            .flatten()
            .collect();
        let cover_photo_id = raw_cover
            .filter(|cid| photo_ids.contains(cid))
            .or_else(|| photo_ids.first().copied());
        Ok(CollectionSummary {
            id,
            title,
            cover_photo_id,
            photo_count: photo_ids.len(),
            photo_ids,
            created_at,
            updated_at,
        })
    }

    pub fn list_collections(&self) -> Result<Vec<CollectionSummary>, String> {
        let mut stmt = self
            .conn
            .prepare("SELECT id FROM collections ORDER BY updated_at DESC, id DESC")
            .map_err(|e| format!("prepare list_collections: {e}"))?;
        let ids: Vec<i64> = stmt
            .query_map([], |r| r.get::<_, i64>(0))
            .map_err(|e| format!("query list_collections: {e}"))?
            .flatten()
            .collect();
        drop(stmt);
        let mut out = Vec::with_capacity(ids.len());
        for id in ids {
            out.push(Self::fetch_collection_summary(&self.conn, id)?);
        }
        Ok(out)
    }

    pub fn create_collection(
        &self,
        title: &str,
        photo_ids: &[i64],
    ) -> Result<CollectionSummary, String> {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err("合集名称不能为空".to_string());
        }
        let now = Self::now_unix_secs();
        self.with_savepoint("sp_create_collection", |conn| {
            let mut valid_ids = Vec::new();
            for &pid in photo_ids {
                let exists: bool = conn
                    .query_row(
                        "SELECT COUNT(*) > 0 FROM photos WHERE id = ?1",
                        params![pid],
                        |r| r.get(0),
                    )
                    .unwrap_or(false);
                if exists && !valid_ids.contains(&pid) {
                    valid_ids.push(pid);
                }
            }
            let cover = valid_ids.first().copied();
            conn.execute(
                "INSERT INTO collections (title, cover_photo_id, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4)",
                params![trimmed, cover, now, now],
            )
            .map_err(|e| format!("insert collection: {e}"))?;
            let cid = conn.last_insert_rowid();
            for &pid in &valid_ids {
                conn.execute(
                    "INSERT OR IGNORE INTO collection_photos (collection_id, photo_id, added_at)
                     VALUES (?1, ?2, ?3)",
                    params![cid, pid, now],
                )
                .map_err(|e| format!("add photo to collection: {e}"))?;
            }
            Self::fetch_collection_summary(conn, cid)
        })
    }

    pub fn rename_collection(&self, collection_id: i64, title: &str) -> Result<(), String> {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err("合集名称不能为空".to_string());
        }
        let now = Self::now_unix_secs();
        let updated = self
            .conn
            .execute(
                "UPDATE collections SET title = ?1, updated_at = ?2 WHERE id = ?3",
                params![trimmed, now, collection_id],
            )
            .map_err(|e| format!("rename collection: {e}"))?;
        if updated == 0 {
            return Err("找不到该合集".to_string());
        }
        Ok(())
    }

    pub fn set_collection_cover(
        &self,
        collection_id: i64,
        photo_id: Option<i64>,
    ) -> Result<(), String> {
        let now = Self::now_unix_secs();
        let updated = self
            .conn
            .execute(
                "UPDATE collections SET cover_photo_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![photo_id, now, collection_id],
            )
            .map_err(|e| format!("set collection cover: {e}"))?;
        if updated == 0 {
            return Err("找不到该合集".to_string());
        }
        Ok(())
    }

    pub fn delete_collection(&self, collection_id: i64) -> Result<(), String> {
        self.conn
            .execute(
                "DELETE FROM collections WHERE id = ?1",
                params![collection_id],
            )
            .map_err(|e| format!("delete collection: {e}"))?;
        Ok(())
    }

    pub fn update_collection_photos(
        &self,
        collection_id: i64,
        add_ids: &[i64],
        remove_ids: &[i64],
    ) -> Result<CollectionSummary, String> {
        let now = Self::now_unix_secs();
        self.with_savepoint("sp_update_collection_photos", |conn| {
            let exists: bool = conn
                .query_row(
                    "SELECT COUNT(*) > 0 FROM collections WHERE id = ?1",
                    params![collection_id],
                    |r| r.get(0),
                )
                .map_err(|e| format!("check collection: {e}"))?;
            if !exists {
                return Err("找不到该合集".to_string());
            }
            for &pid in add_ids {
                let photo_ok: bool = conn
                    .query_row(
                        "SELECT COUNT(*) > 0 FROM photos WHERE id = ?1",
                        params![pid],
                        |r| r.get(0),
                    )
                    .unwrap_or(false);
                if photo_ok {
                    conn.execute(
                        "INSERT OR IGNORE INTO collection_photos (collection_id, photo_id, added_at)
                         VALUES (?1, ?2, ?3)",
                        params![collection_id, pid, now],
                    )
                    .map_err(|e| format!("add collection photo: {e}"))?;
                }
            }
            for &pid in remove_ids {
                conn.execute(
                    "DELETE FROM collection_photos WHERE collection_id = ?1 AND photo_id = ?2",
                    params![collection_id, pid],
                )
                .map_err(|e| format!("remove collection photo: {e}"))?;
            }
            let summary = Self::fetch_collection_summary(conn, collection_id)?;
            conn.execute(
                "UPDATE collections SET cover_photo_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![summary.cover_photo_id, now, collection_id],
            )
            .map_err(|e| format!("touch collection: {e}"))?;
            Ok(summary)
        })
    }

    pub fn collection_photos(
        &self,
        collection_id: i64,
        offset: usize,
        limit: usize,
    ) -> Result<(usize, Vec<PhotoRecord>), String> {
        let total: usize = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM collection_photos cp
                 JOIN photos p ON p.id = cp.photo_id
                 WHERE cp.collection_id = ?1",
                params![collection_id],
                |r| r.get::<_, i64>(0),
            )
            .map_err(|e| format!("count collection photos: {e}"))?
            .max(0) as usize;
        if offset >= total || limit == 0 {
            return Ok((total, Vec::new()));
        }
        let rows = self.load_rows_filtered(
            false,
            &format!(
                "p.id IN (SELECT photo_id FROM collection_photos WHERE collection_id = {collection_id})"
            ),
            limit.min(300) as i64,
            offset as i64,
        )?;
        Ok((total, rows.into_iter().map(|r| r.record).collect()))
    }

    pub fn albums(&self) -> Result<Vec<AlbumCount>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT p.album_name, COUNT(*) AS cnt,
                        (SELECT p2.id FROM photos p2
                         WHERE p2.album_name = p.album_name
                         ORDER BY CASE WHEN p2.taken_at <> '' THEN p2.taken_at ELSE '0000' END DESC,
                                  p2.mtime_ns DESC, p2.id DESC
                         LIMIT 1) AS cover_id
                 FROM photos p
                 GROUP BY p.album_name
                 ORDER BY cnt DESC, p.album_name ASC",
            )
            .map_err(|e| format!("prepare albums: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                Ok(AlbumCount {
                    name: r.get(0)?,
                    count: r.get::<_, i64>(1)?.max(0) as usize,
                    cover_photo_id: r.get::<_, Option<i64>>(2)?,
                })
            })
            .map_err(|e| format!("query albums: {e}"))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| format!("read album: {e}"))?);
        }
        Ok(out)
    }

    pub fn timeline_months(&self) -> Result<Vec<TimelineMonth>, String> {
        let mut stmt = self
            .conn
            .prepare(
                "SELECT substr(taken_at, 1, 7) AS ym, COUNT(*) AS cnt
                 FROM photos
                 WHERE length(taken_at) >= 7
                 GROUP BY ym
                 ORDER BY ym DESC",
            )
            .map_err(|e| format!("prepare timeline: {e}"))?;
        let rows = stmt
            .query_map([], |r| {
                let ym: String = r.get(0)?;
                let count = r.get::<_, i64>(1)?.max(0) as usize;
                let (year, month) = ym
                    .split_once('-')
                    .map(|(y, m)| (y.to_string(), m.to_string()))
                    .unwrap_or_else(|| (ym.clone(), String::new()));
                Ok(TimelineMonth {
                    ym,
                    year,
                    month,
                    count,
                })
            })
            .map_err(|e| format!("query timeline: {e}"))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| format!("read timeline: {e}"))?);
        }
        Ok(out)
    }

    pub fn set_meta(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT INTO meta (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(|e| format!("set meta: {e}"))?;
        Ok(())
    }

    pub fn get_meta(&self, key: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row("SELECT value FROM meta WHERE key = ?1", params![key], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|e| format!("get meta: {e}"))
    }

    pub fn delete_meta(&self, key: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM meta WHERE key = ?1", params![key])
            .map_err(|e| format!("delete meta: {e}"))?;
        Ok(())
    }
}

pub fn encode_f32_blob(vec: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(vec.len() * 4);
    for &v in vec {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

pub fn decode_f32_blob(blob: &[u8]) -> Vec<f32> {
    #[allow(clippy::chunks_exact_to_as_chunks)]
    blob.chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}
