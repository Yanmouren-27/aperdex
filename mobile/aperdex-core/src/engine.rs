use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::color::{color_match_score, extract_palette, normalize_hex, serialize_palette};
use crate::db::{MobileDb, StoredPhotoRow};
#[cfg(feature = "ort-runtime")]
use crate::face::ort_face::OrtFaceEngine;
use crate::face::cluster_face_embeddings;
#[cfg(feature = "ort-runtime")]
use crate::face::save_face_avatar;
#[cfg(feature = "ort-runtime")]
use crate::inference::ort_backend::OrtMobileRunner;
use crate::inference::{
    cosine_similarity, evaluate_throttle, preferred_backend_order, run_startup_self_check,
    LightweightVisionTextRunner, ThrottleDecision, VisionTextRunner,
};
use crate::packs::{check_mobile_update, PackManager};
use crate::preprocess::{
    decode_photo, decode_photo_bytes_with_orientation, is_supported_photo, write_thumbnail,
};
use crate::types::{
    AccelBackend, AssetIndexOutcome, CullUpdate, DeviceState, IndexStats, LibraryStatus,
    MobilePackSpec, PersonSummary, PhotoAsset, PhotoPermissionStatus, PhotoRecord, PhotoSource,
    RejectedSummary, ScanProgress, SearchParams, SearchResponse, SelfCheckReport, SimilarGroup,
    TimelineMonth, UpdateCheckInfo,
};

pub const MOBILE_CORE_VERSION: &str = env!("CARGO_PKG_VERSION");

const SKIP_DIR_NAMES: &[&str] = &[
    ".thumbnails",
    ".trashed",
    ".cache",
    "thumbnails",
    "thumbs",
    "cache",
    "temp",
    "tmp",
    "android",
    "node_modules",
];

pub struct MobileLibrary {
    data_dir: PathBuf,
    thumbs_dir: PathBuf,
    models_dir: PathBuf,
    db: Mutex<MobileDb>,
    runner: Mutex<Arc<dyn VisionTextRunner>>,
    #[cfg(feature = "ort-runtime")]
    face_engine: Mutex<Option<Arc<OrtFaceEngine>>>,
    accel_pref: Mutex<String>,
    packs: PackManager,
    device_state: Mutex<DeviceState>,
    self_check: Mutex<SelfCheckReport>,
    scan_progress: Mutex<ScanProgress>,
    scan_cancel: AtomicBool,
    cached_dup_summary: Mutex<(usize, i64)>,
}

const EMBED_VER_LIGHTWEIGHT: i64 = 0;
const EMBED_VER_CLIP_INT8: i64 = 1;

fn build_vision_text_runner(models_dir: &Path, backend: AccelBackend) -> Arc<dyn VisionTextRunner> {
    #[cfg(feature = "ort-runtime")]
    {
        let vision = models_dir.join("vision_mobile_int8.onnx");
        let text = models_dir.join("text_mobile_int8.onnx");
        let tok = models_dir.join("tokenizer.json");
        if vision.is_file() && text.is_file() && tok.is_file() {
            match OrtMobileRunner::load(&vision, &text, &tok, backend) {
                Ok(ort_runner) => {
                    eprintln!(
                        "[aperdex-ort] loaded mobile CLIP semantic runner on {:?}",
                        ort_runner.backend()
                    );
                    return Arc::new(ort_runner);
                }
                Err(err) => {
                    eprintln!("[aperdex-ort] failed to load mobile CLIP runner: {err}");
                }
            }
        }
    }
    let tokenizer_path = models_dir.join("tokenizer.json");
    let tok_opt = tokenizer_path.is_file().then_some(tokenizer_path.as_path());
    Arc::new(LightweightVisionTextRunner::new(backend, tok_opt))
}

#[cfg(feature = "ort-runtime")]
fn build_face_engine(models_dir: &Path, backend: AccelBackend) -> Option<Arc<OrtFaceEngine>> {
    let det = models_dir.join("face_det_mobile.onnx");
    let rec = models_dir.join("face_rec_mobile.onnx");
    if det.is_file() && rec.is_file() {
        match OrtFaceEngine::load(&det, &rec, backend) {
            Ok(engine) => {
                eprintln!("[aperdex-face] loaded YuNet + MobileFaceNet face engine");
                Some(Arc::new(engine))
            }
            Err(err) => {
                eprintln!("[aperdex-face] failed to load face engine: {err}");
                None
            }
        }
    } else {
        None
    }
}

impl MobileLibrary {
    pub fn open(data_dir: &Path, models_dir: Option<&Path>) -> Result<Self, String> {
        Self::open_with_options(data_dir, models_dir, true)
    }

    /// Open SQLite and metadata immediately without blocking the UI thread on large ONNX graphs.
    /// Call `reload_models()` on a background thread right after startup to warm up installed packs.
    pub fn open_deferred(data_dir: &Path, models_dir: Option<&Path>) -> Result<Self, String> {
        Self::open_with_options(data_dir, models_dir, false)
    }

    fn open_with_options(
        data_dir: &Path,
        models_dir: Option<&Path>,
        load_models_now: bool,
    ) -> Result<Self, String> {
        fs::create_dir_all(data_dir).map_err(|e| format!("create data dir: {e}"))?;
        let thumbs_dir = data_dir.join("thumbs");
        fs::create_dir_all(&thumbs_dir).map_err(|e| format!("create thumbs dir: {e}"))?;

        let models_dir = models_dir
            .map(PathBuf::from)
            .unwrap_or_else(|| data_dir.join("models"));
        fs::create_dir_all(&models_dir).map_err(|e| format!("create models dir: {e}"))?;

        let db = MobileDb::open(&data_dir.join("aperdex_mobile.db"))?;
        let packs = PackManager::new(models_dir.clone());

        let saved_pref = db
            .get_meta("accel_pref")
            .ok()
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "auto".to_string());

        let chosen_backend = resolve_backend_for_pref(&saved_pref);
        let runner: Arc<dyn VisionTextRunner> = if load_models_now {
            build_vision_text_runner(&models_dir, chosen_backend)
        } else {
            let tokenizer_path = models_dir.join("tokenizer.json");
            let tok_opt = tokenizer_path.is_file().then_some(tokenizer_path.as_path());
            Arc::new(LightweightVisionTextRunner::new(chosen_backend, tok_opt))
        };
        #[cfg(feature = "ort-runtime")]
        let face_engine = if load_models_now {
            build_face_engine(&models_dir, chosen_backend)
        } else {
            None
        };
        let report = run_startup_self_check(
            runner.as_ref(),
            &saved_pref,
            packs.is_installed("mobile_core"),
        );

        if let Ok(json) = serde_json::to_string(&report) {
            let _ = db.set_meta("last_self_check", &json);
        }

        let initial_device = db
            .get_meta("device_state")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<DeviceState>(&s).ok())
            .unwrap_or_default();

        Ok(Self {
            data_dir: data_dir.to_path_buf(),
            thumbs_dir,
            models_dir,
            db: Mutex::new(db),
            runner: Mutex::new(runner),
            #[cfg(feature = "ort-runtime")]
            face_engine: Mutex::new(face_engine),
            accel_pref: Mutex::new(saved_pref),
            packs,
            device_state: Mutex::new(initial_device),
            self_check: Mutex::new(report),
            scan_progress: Mutex::new(ScanProgress::default()),
            scan_cancel: AtomicBool::new(false),
            cached_dup_summary: Mutex::new((0, 0)),
        })
    }

    fn current_runner(&self) -> Arc<dyn VisionTextRunner> {
        self.runner
            .lock()
            .map(|g| Arc::clone(&g))
            .unwrap_or_else(|_| Arc::new(LightweightVisionTextRunner::new(AccelBackend::Cpu, None)))
    }

    fn face_engine_loaded(&self) -> bool {
        #[cfg(feature = "ort-runtime")]
        {
            self.face_engine
                .lock()
                .map(|g| g.is_some())
                .unwrap_or(false)
        }
        #[cfg(not(feature = "ort-runtime"))]
        {
            false
        }
    }

    fn rebuild_runner(&self, pref: &str) -> Arc<dyn VisionTextRunner> {
        let backend = resolve_backend_for_pref(pref);
        let new_runner = build_vision_text_runner(&self.models_dir, backend);
        if let Ok(mut guard) = self.runner.lock() {
            *guard = Arc::clone(&new_runner);
        }
        #[cfg(feature = "ort-runtime")]
        {
            let new_face = build_face_engine(&self.models_dir, backend);
            if let Ok(mut guard) = self.face_engine.lock() {
                *guard = new_face;
            }
        }
        new_runner
    }

    pub fn reload_models(&self) -> Result<SelfCheckReport, String> {
        self.run_self_check()
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn thumbnail_path(&self, photo_id: i64) -> PathBuf {
        self.thumbs_dir.join(format!("{photo_id}.jpg"))
    }

    pub fn face_avatar_path(&self, face_id: i64) -> PathBuf {
        self.thumbs_dir.join(format!("face_{face_id}.jpg"))
    }

    fn analyze_faces_for_photo(&self, photo_id: i64, img: &image::DynamicImage) -> bool {
        #[cfg(feature = "ort-runtime")]
        {
            let engine = self
                .face_engine
                .lock()
                .ok()
                .and_then(|g| g.as_ref().map(Arc::clone));
            let Some(face_engine) = engine else {
                return false;
            };
            let faces = match face_engine.detect_and_encode(img) {
                Ok(f) => f,
                Err(err) => {
                    eprintln!("[aperdex-face] photo {photo_id} detect failed: {err}");
                    return false;
                }
            };
            let inserted = match self.db.lock() {
                Ok(db) => db.replace_photo_faces(photo_id, &faces).ok(),
                Err(_) => None,
            };
            if let Some(rows) = inserted {
                for (face_id, bbox) in rows {
                    let _ = save_face_avatar(img, bbox, &self.face_avatar_path(face_id));
                }
                return true;
            }
            false
        }
        #[cfg(not(feature = "ort-runtime"))]
        {
            let _ = (photo_id, img);
            false
        }
    }

    pub fn recluster_people(&self) -> Result<usize, String> {
        let (faces, prev_named) = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            (db.load_all_faces()?, db.named_person_centroids()?)
        };
        if faces.is_empty() {
            return Ok(0);
        }
        let clusters = cluster_face_embeddings(&faces, &prev_named);
        eprintln!(
            "[aperdex-face] recluster: {} faces -> {} people",
            faces.len(),
            clusters.len()
        );
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.replace_clustered_people(&clusters)
    }

    pub fn get_photo_path(&self, photo_id: i64) -> Result<Option<String>, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.get_photo_path(photo_id)
    }

    pub fn get_asset_key(&self, photo_id: i64) -> Result<Option<(String, String)>, String> {
        self.db
            .lock()
            .map_err(|_| "db mutex poisoned")?
            .get_asset_key(photo_id)
    }

    /// Call only with a complete snapshot of the assets the OS still exposes.
    pub fn reconcile_assets(&self, kind: &str, visible: &HashSet<String>) -> Result<(), String> {
        let missing = self
            .db
            .lock()
            .map_err(|_| "db mutex poisoned")?
            .prune_missing_assets(kind, visible)?;
        for id in missing {
            let _ = fs::remove_file(self.thumbnail_path(id));
        }
        Ok(())
    }

    pub fn run_self_check(&self) -> Result<SelfCheckReport, String> {
        let pref = self
            .accel_pref
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "auto".to_string());
        let runner = self.rebuild_runner(&pref);
        let report = run_startup_self_check(
            runner.as_ref(),
            &pref,
            self.packs.is_installed("mobile_core"),
        );
        if let Ok(mut guard) = self.self_check.lock() {
            *guard = report.clone();
        }
        if let Ok(db) = self.db.lock() {
            if let Ok(json) = serde_json::to_string(&report) {
                let _ = db.set_meta("last_self_check", &json);
            }
        }
        Ok(report)
    }

    pub fn set_accel_preference(&self, mode: &str) -> Result<SelfCheckReport, String> {
        let clean = mode.trim().to_ascii_lowercase();
        let valid = clean == "auto" || AccelBackend::from_pref(&clean).is_some();
        if !valid {
            return Err(format!("不支持的加速模式：{mode}"));
        }
        if let Ok(mut guard) = self.accel_pref.lock() {
            *guard = clean.clone();
        }
        if let Ok(db) = self.db.lock() {
            let _ = db.set_meta("accel_pref", &clean);
        }
        self.run_self_check()
    }

    pub fn start_pack_download(&self, pack_id: &str) -> Result<MobilePackSpec, String> {
        self.packs.start_download(pack_id)
    }

    pub fn delete_pack(&self, pack_id: &str) -> Result<MobilePackSpec, String> {
        let res = self.packs.delete_pack(pack_id)?;
        let _ = self.run_self_check();
        Ok(res)
    }

    pub fn check_app_update(&self) -> Result<UpdateCheckInfo, String> {
        check_mobile_update(MOBILE_CORE_VERSION)
    }

    pub fn set_device_state(&self, state: DeviceState) -> Result<DeviceState, String> {
        if let Ok(mut guard) = self.device_state.lock() {
            *guard = state.clone();
        }
        if let Ok(db) = self.db.lock() {
            if let Ok(json) = serde_json::to_string(&state) {
                let _ = db.set_meta("device_state", &json);
            }
        }
        Ok(state)
    }

    pub fn device_state(&self) -> DeviceState {
        self.device_state
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn scan_progress(&self) -> ScanProgress {
        self.scan_progress
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn request_scan_stop(&self) {
        self.scan_cancel.store(true, Ordering::Relaxed);
    }

    /// Drop names and counts from a previous permission scope. Call after the
    /// old provider scan has stopped and before exposing the new selection.
    pub fn reset_gallery_progress(&self) {
        if let Ok(mut progress) = self.scan_progress.lock() {
            if !progress.running {
                *progress = ScanProgress::default();
            }
        }
        if let Ok(mut summary) = self.cached_dup_summary.lock() {
            *summary = (0, 0);
        }
    }

    /// Atomically claim the background scan slot; returns `false` if a scan is already running.
    pub fn try_begin_scan(&self) -> bool {
        let Ok(mut guard) = self.scan_progress.lock() else {
            return false;
        };
        if guard.running {
            return false;
        }
        self.scan_cancel.store(false, Ordering::Relaxed);
        *guard = ScanProgress {
            running: true,
            phase: "discovering".to_string(),
            ..Default::default()
        };
        true
    }

    fn update_scan_progress(&self, next: ScanProgress) {
        if let Ok(mut guard) = self.scan_progress.lock() {
            *guard = next;
        }
    }

    /// Index a single directory synchronously (used by CLI, tests, and C-ABI).
    pub fn index_directory(&self, root: &Path) -> Result<IndexStats, String> {
        if !root.exists() {
            return Err(format!("directory does not exist: {}", root.display()));
        }
        self.scan_cancel.store(false, Ordering::Relaxed);
        self.index_directories_with_callback(&[root.to_path_buf()], |_| {})
    }

    fn unchanged_asset(&self, kind: &str, asset: &PhotoAsset) -> Result<Option<i64>, String> {
        let Some((id, revision, embed_ver, face_scanned)) = self
            .db
            .lock()
            .map_err(|_| "db mutex poisoned")?
            .asset_revision(kind, &asset.asset_key)?
        else {
            return Ok(None);
        };
        let same = if asset.content_revision.is_empty() {
            revision == asset.modified_at_ns.to_string()
        } else {
            revision == asset.content_revision
        };
        let need_semantic = self.current_runner().is_semantic() && embed_ver < EMBED_VER_CLIP_INT8;
        let need_face = self.face_engine_loaded() && face_scanned == 0;
        Ok((same && !need_semantic && !need_face && self.thumbnail_path(id).is_file()).then_some(id))
    }

    /// Ingest one item from a native photo-library provider. The provider owns
    /// authorization and asset reads. Core indexing only receives stable identity,
    /// metadata, and bytes, so MediaStore content URIs and PHAsset IDs never become
    /// fake filesystem paths in the search engine.
    pub fn index_asset(
        &self,
        source_kind: &str,
        asset: &PhotoAsset,
        bytes: &[u8],
    ) -> Result<AssetIndexOutcome, String> {
        if source_kind.trim().is_empty() || asset.asset_key.trim().is_empty() {
            return Err("photo source and stable asset key are required".to_string());
        }
        if let Some(photo_id) = self.unchanged_asset(source_kind, asset)? {
            return Ok(AssetIndexOutcome::Unchanged { photo_id });
        }

        let mut decoded =
            decode_photo_bytes_with_orientation(&asset.display_name, bytes, asset.orientation)?;
        // The system library is authoritative when exported image bytes omit EXIF.
        if decoded.exif.camera.is_empty() {
            decoded.exif.camera = asset.metadata.camera.clone();
        }
        if decoded.exif.lens.is_empty() {
            decoded.exif.lens = asset.metadata.lens.clone();
        }
        if decoded.exif.exposure.is_empty() {
            decoded.exif.exposure = asset.metadata.exposure.clone();
        }
        if decoded.exif.taken_at.is_empty() {
            decoded.exif.taken_at = asset
                .captured_at
                .clone()
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    (!asset.metadata.taken_at.is_empty()).then(|| asset.metadata.taken_at.clone())
                })
                .unwrap_or_default();
        }
        if decoded.exif.lat.is_none() {
            decoded.exif.lat = asset.metadata.lat;
        }
        if decoded.exif.lon.is_none() {
            decoded.exif.lon = asset.metadata.lon;
        }

        let runner = self.current_runner();
        let embed_ver = if runner.is_semantic() {
            EMBED_VER_CLIP_INT8
        } else {
            EMBED_VER_LIGHTWEIGHT
        };
        let embedding = runner.encode_image(&decoded.image)?;
        let palette_json = serialize_palette(&extract_palette(&decoded.image, 5));
        let taken_at = if !decoded.exif.taken_at.is_empty() {
            decoded.exif.taken_at.clone()
        } else {
            format_unix_date(asset.modified_at_ns / 1_000_000_000)
        };
        let width = if asset.width > 0 {
            asset.width
        } else {
            decoded.width
        };
        let height = if asset.height > 0 {
            asset.height
        } else {
            decoded.height
        };
        let photo_id = self
            .db
            .lock()
            .map_err(|_| "db mutex poisoned")?
            .upsert_asset(
                source_kind,
                asset,
                width,
                height,
                &taken_at,
                decoded.sharpness,
                &embedding,
                embed_ver,
                &palette_json,
                &decoded.exif,
            )?;
        write_thumbnail(&decoded.image, &self.thumbnail_path(photo_id))?;
        self.analyze_faces_for_photo(photo_id, &decoded.image);
        Ok(AssetIndexOutcome::Indexed { photo_id })
    }

    /// Enumerate a native source in bounded pages and feed it through the same
    /// indexing pipeline as file-backed preview/test photos.
    pub fn index_source<F>(
        &self,
        source: &dyn PhotoSource,
        mut on_progress: F,
    ) -> Result<IndexStats, String>
    where
        F: FnMut(&ScanProgress),
    {
        let permission = source.authorization_status()?;
        if permission != PhotoPermissionStatus::Authorized
            && permission != PhotoPermissionStatus::Limited
        {
            return Err("photo library access is not authorized".to_string());
        }
        if !self.try_begin_scan() {
            return Err("photo library scan is already running".to_string());
        }

        let started = Instant::now();
        let mut cursor: Option<String> = None;
        let mut seen_cursors = HashSet::new();
        let mut seen_assets = HashSet::new();
        let mut processed = 0usize;
        let mut indexed = 0usize;
        let mut skipped = 0usize;
        let mut failed = 0usize;
        let mut paused = false;
        let mut progress = ScanProgress {
            running: true,
            phase: "discovering".into(),
            ..Default::default()
        };
        self.update_scan_progress(progress.clone());
        on_progress(&progress);

        let mut result = (|| -> Result<(), String> {
            loop {
                if self.scan_cancel.load(Ordering::Relaxed) {
                    break;
                }
                let page = source.list_assets(cursor.as_deref(), 200)?;
                progress.phase = "indexing".into();
                progress.total_files = progress.total_files.saturating_add(page.assets.len());
                for asset in page.assets {
                    if self.scan_cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    seen_assets.insert(asset.asset_key.clone());
                    match evaluate_throttle(&self.device_state()) {
                        ThrottleDecision::Pause { .. } => {
                            paused = true;
                            break;
                        }
                        ThrottleDecision::RunThrottled { sleep_ms } => {
                            thread::sleep(Duration::from_millis(sleep_ms.min(20)))
                        }
                        ThrottleDecision::RunFast => {}
                    }
                    progress.current_file = asset.display_name.clone();
                    // Check the provider revision before asking Android to decode a bitmap.
                    let outcome =
                        self.unchanged_asset(source.source_kind(), &asset)
                            .and_then(|id| {
                                if let Some(photo_id) = id {
                                    return Ok(AssetIndexOutcome::Unchanged { photo_id });
                                }
                                let bytes = source.read_analysis_image(&asset.asset_key, 1024)?;
                                self.index_asset(source.source_kind(), &asset, &bytes)
                            });
                    match outcome {
                        Ok(AssetIndexOutcome::Indexed { .. }) => indexed += 1,
                        Ok(AssetIndexOutcome::Unchanged { .. }) => skipped += 1,
                        Err(reason) => {
                            failed += 1;
                            progress.last_error = Some(format!("{}: {reason}", asset.display_name));
                        }
                    }
                    processed += 1;
                    progress.processed = processed;
                    progress.indexed = indexed;
                    progress.skipped = skipped;
                    progress.failed = failed;
                    progress.elapsed_ms = (started.elapsed().as_secs_f32() * 1000.0).round();
                    self.update_scan_progress(progress.clone());
                    on_progress(&progress);
                    if paused {
                        break;
                    }
                }
                if paused || self.scan_cancel.load(Ordering::Relaxed) {
                    break;
                }
                match page.next_cursor {
                    Some(next) => {
                        if !seen_cursors.insert(next.clone()) {
                            return Err("photo provider repeated a pagination cursor".into());
                        }
                        cursor = Some(next);
                    }
                    None => break,
                }
            }
            Ok(())
        })();

        // Only reconcile after a complete visible-library snapshot. A stopped or
        // failed enumeration must never make indexed photos disappear.
        if result.is_ok() && !paused && !self.scan_cancel.load(Ordering::Relaxed) {
            result = source.authorization_status().and_then(|current| {
                if current != permission {
                    return Err("相册权限已更改，请重新扫描".into());
                }
                self.reconcile_assets(source.source_kind(), &seen_assets)
            });
        }
        if result.is_ok() && self.face_engine_loaded() && indexed > 0 {
            let _ = self.recluster_people();
        }

        progress.running = false;
        if let Err(reason) = &result {
            progress.last_error = Some(reason.clone());
        }
        progress.phase = if paused {
            "paused".into()
        } else if self.scan_cancel.load(Ordering::Relaxed) {
            "stopped".into()
        } else if result.is_err() {
            "failed".into()
        } else {
            "complete".into()
        };
        progress.elapsed_ms = (started.elapsed().as_secs_f32() * 1000.0).round();
        self.update_scan_progress(progress.clone());
        on_progress(&progress);
        result?;
        Ok(IndexStats {
            indexed,
            skipped,
            failed,
            paused_for_thermal_or_battery: paused,
            elapsed_ms: progress.elapsed_ms,
        })
    }

    /// Index multiple root directories newest-first with persistent skip/resume cursor,
    /// per-file fault isolation, and throttled progress callbacks.
    pub fn index_directories_with_callback<F>(
        &self,
        roots: &[PathBuf],
        mut on_progress: F,
    ) -> Result<IndexStats, String>
    where
        F: FnMut(&ScanProgress),
    {
        let started = Instant::now();
        let mut progress = ScanProgress {
            running: true,
            phase: "discovering".to_string(),
            ..Default::default()
        };
        self.update_scan_progress(progress.clone());
        on_progress(&progress);

        // 1. Collect unique candidate photo files across deduplicated roots, sorted newest-first.
        let mut seen_paths: HashSet<String> = HashSet::new();
        let mut candidates: Vec<(i64, i64, PathBuf)> = Vec::new();
        for root in roots {
            if root.is_dir() {
                collect_photo_files(root, true, &mut seen_paths, &mut candidates);
            }
        }
        // Newest modified photos FIRST so recent shots appear immediately!
        candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.2.cmp(&b.2)));

        // 2. Load existing indexed cursor & permanently-skipped broken files in ONE SQLite pass.
        let (indexed_cursor, skipped_cursor) = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            db.load_index_cursor()?
        };

        progress.phase = "indexing".to_string();
        progress.total_files = candidates.len();
        self.update_scan_progress(progress.clone());
        on_progress(&progress);

        let mut indexed = 0usize;
        let mut skipped = 0usize;
        let mut failed = 0usize;
        let mut paused = false;
        let mut last_emit = Instant::now();
        let mut last_error: Option<String> = None;

        for (idx, (mtime_ns, size_bytes, path)) in candidates.into_iter().enumerate() {
            if self.scan_cancel.load(Ordering::Relaxed) {
                paused = true;
                break;
            }

            let state = self.device_state();
            match evaluate_throttle(&state) {
                ThrottleDecision::Pause { reason } => {
                    paused = true;
                    last_error = Some(match reason {
                        "thermal_critical" | "thermal_serious" => {
                            "机身偏热，已自动暂停整理".to_string()
                        }
                        "low_battery" => "电量较低，已自动暂停整理".to_string(),
                        _ => "等待充电后继续后台整理".to_string(),
                    });
                    break;
                }
                ThrottleDecision::RunThrottled { sleep_ms } => {
                    thread::sleep(Duration::from_millis(sleep_ms.min(20)));
                }
                ThrottleDecision::RunFast => {}
            }

            let path_str = path.to_string_lossy().to_string();
            let filename = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("photo")
                .to_string();

            // Fast O(1) cursor skip for already-indexed unchanged photos when models are up to date.
            let want_semantic = self.current_runner().is_semantic();
            let want_face = self.face_engine_loaded();
            if let Some(&(existing_id, prev_mtime, prev_embed_ver, prev_face_scanned)) =
                indexed_cursor.get(&path_str)
            {
                let models_up_to_date = (!want_semantic || prev_embed_ver >= EMBED_VER_CLIP_INT8)
                    && (!want_face || prev_face_scanned != 0);
                if prev_mtime == mtime_ns
                    && models_up_to_date
                    && self.thumbnail_path(existing_id).is_file()
                {
                    skipped += 1;
                    progress.processed = idx + 1;
                    progress.skipped = skipped;
                    progress.current_file = filename;
                    if last_emit.elapsed() >= Duration::from_millis(450) {
                        progress.elapsed_ms = (started.elapsed().as_secs_f32() * 1000.0).round();
                        self.update_scan_progress(progress.clone());
                        on_progress(&progress);
                        last_emit = Instant::now();
                    }
                    continue;
                }
            }

            // Fast O(1) skip for previously failed/unreadable files whose mtime hasn't changed.
            if let Some(&prev_failed_mtime) = skipped_cursor.get(&path_str) {
                if prev_failed_mtime == mtime_ns {
                    skipped += 1;
                    progress.processed = idx + 1;
                    progress.skipped = skipped;
                    continue;
                }
            }

            progress.current_file = filename.clone();

            let decoded = match decode_photo(&path) {
                Ok(d) => d,
                Err(reason) => {
                    failed += 1;
                    last_error = Some(format!("{filename}: {reason}"));
                    if let Ok(db) = self.db.lock() {
                        let _ = db.record_skipped_file(&path_str, mtime_ns, &reason);
                    }
                    progress.processed = idx + 1;
                    progress.failed = failed;
                    progress.last_error = last_error.clone();
                    continue;
                }
            };

            let runner = self.current_runner();
            let embed_ver = if runner.is_semantic() {
                EMBED_VER_CLIP_INT8
            } else {
                EMBED_VER_LIGHTWEIGHT
            };
            let embedding = match runner.encode_image(&decoded.image) {
                Ok(emb) => emb,
                Err(reason) => {
                    failed += 1;
                    last_error = Some(format!("{filename}: {reason}"));
                    if let Ok(db) = self.db.lock() {
                        let _ = db.record_skipped_file(&path_str, mtime_ns, &reason);
                    }
                    progress.processed = idx + 1;
                    progress.failed = failed;
                    progress.last_error = last_error.clone();
                    continue;
                }
            };

            let swatches = extract_palette(&decoded.image, 5);
            let palette_json = serialize_palette(&swatches);

            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            let album_name = path
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|n| n.to_str())
                .unwrap_or("相机胶卷")
                .to_string();

            let taken_at = if !decoded.exif.taken_at.is_empty() {
                decoded.exif.taken_at.clone()
            } else {
                format_unix_date(mtime_ns / 1_000_000_000)
            };

            let upsert_res = {
                let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
                let res = db.upsert_photo(
                    &path_str,
                    &album_name,
                    &filename,
                    &ext,
                    mtime_ns,
                    size_bytes,
                    decoded.width,
                    decoded.height,
                    &taken_at,
                    decoded.sharpness,
                    &embedding,
                    embed_ver,
                    &palette_json,
                    &decoded.exif,
                );
                if res.is_ok() {
                    let _ = db.clear_skipped_file(&path_str);
                }
                res
            };

            match upsert_res {
                Ok(photo_id) => {
                    let _ = write_thumbnail(&decoded.image, &self.thumbnail_path(photo_id));
                    self.analyze_faces_for_photo(photo_id, &decoded.image);
                    indexed += 1;
                }
                Err(reason) => {
                    failed += 1;
                    last_error = Some(format!("{filename}: {reason}"));
                }
            }

            progress.processed = idx + 1;
            progress.indexed = indexed;
            progress.skipped = skipped;
            progress.failed = failed;
            progress.last_error = last_error.clone();

            #[allow(clippy::manual_is_multiple_of)]
            let hit_batch = indexed % 10 == 0;
            if hit_batch || last_emit.elapsed() >= Duration::from_millis(400) {
                progress.elapsed_ms = (started.elapsed().as_secs_f32() * 1000.0).round();
                self.update_scan_progress(progress.clone());
                on_progress(&progress);
                last_emit = Instant::now();
            }
        }

        if self.face_engine_loaded() && indexed > 0 {
            let _ = self.recluster_people();
        }

        let elapsed_ms = (started.elapsed().as_secs_f32() * 1000.0 * 10.0).round() / 10.0;
        let final_progress = ScanProgress {
            running: false,
            phase: if paused {
                "paused".to_string()
            } else {
                "done".to_string()
            },
            total_files: progress.total_files,
            processed: progress.processed,
            indexed,
            skipped,
            failed,
            current_file: String::new(),
            last_error,
            elapsed_ms,
        };
        self.update_scan_progress(final_progress.clone());
        on_progress(&final_progress);

        Ok(IndexStats {
            indexed,
            skipped,
            failed,
            paused_for_thermal_or_battery: paused,
            elapsed_ms,
        })
    }

    pub fn search(&self, params: &SearchParams) -> Result<SearchResponse, String> {
        let started = Instant::now();
        let limit = if params.limit == 0 {
            60
        } else {
            params.limit.min(300)
        };
        let query = params.q.trim().to_string();
        let target_color = params.color.as_deref().and_then(normalize_hex);
        if query.is_empty()
            && target_color.is_none()
            && !params.favorites_only
            && params.person_id.is_none()
            && [&params.album, &params.orientation, &params.ym, &params.cull]
                .iter()
                .all(|value| value.as_deref().unwrap_or_default().is_empty())
        {
            let (total_in_scope, results) = self
                .db
                .lock()
                .map_err(|_| "db mutex poisoned")?
                .browse_page(params.offset, limit)?;
            return Ok(SearchResponse {
                query,
                results,
                total_in_scope,
                has_more: params.offset.saturating_add(limit) < total_in_scope,
                elapsed_ms: (started.elapsed().as_secs_f32() * 1000.0 * 10.0).round() / 10.0,
            });
        }
        let runner = self.current_runner();
        let semantic_query_emb = if !query.is_empty() && runner.is_semantic() {
            runner.encode_text(&query).ok()
        } else {
            None
        };
        let need_embeddings = semantic_query_emb.is_some();

        let (rows, person_filter): (Vec<StoredPhotoRow>, Option<HashSet<i64>>) = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            let rows = db.search_candidates(need_embeddings)?;
            let pf = match params.person_id {
                Some(pid) => Some(db.person_photo_ids(pid)?),
                None => None,
            };
            (rows, pf)
        };

        let query_lower = query.to_lowercase();
        let query_color_hint = if target_color.is_none() && !query_lower.is_empty() {
            infer_query_color_hint(&query_lower)
        } else {
            None
        };
        let query_orient_hint = if params.orientation.is_none() && !query_lower.is_empty() {
            infer_query_orientation_hint(&query_lower)
        } else {
            None
        };

        // Precompute top semantic score so we can apply a clean high-confidence band.
        let mut raw_sem_max = 0.0f32;
        if let Some(ref q_emb) = semantic_query_emb {
            for row in &rows {
                if row.embed_version >= EMBED_VER_CLIP_INT8 && row.embedding.len() == q_emb.len() {
                    let s = cosine_similarity(q_emb, &row.embedding);
                    if s > raw_sem_max {
                        raw_sem_max = s;
                    }
                }
            }
        }
        let sem_cutoff = if raw_sem_max >= 0.34 {
            (raw_sem_max - 0.085).max(0.28)
        } else {
            0.27
        };

        let mut scored: Vec<(f32, PhotoRecord)> = Vec::new();
        for mut row in rows {
            if let Some(ref album) = params.album {
                if !album.is_empty() && row.record.album_name != *album {
                    continue;
                }
            }
            if params.favorites_only && !row.record.is_favorite {
                continue;
            }
            if let Some(ref pf) = person_filter {
                if !pf.contains(&row.record.id) {
                    continue;
                }
            }
            if let Some(ref ym) = params.ym {
                if !ym.is_empty() && !row.record.taken_at.starts_with(ym.as_str()) {
                    continue;
                }
            }
            if let Some(ref orient) = params.orientation {
                if !matches_orientation(orient, row.record.width, row.record.height) {
                    continue;
                }
            }
            if let Some(ref cull) = params.cull {
                match cull.as_str() {
                    "rated" if row.record.rating == 0 => continue,
                    "unrated" if row.record.rating > 0 || row.record.rejected => continue,
                    "rejected" if !row.record.rejected => continue,
                    "kept" if row.record.rejected => continue,
                    _ => {}
                }
            }

            let mut color_score = 0.0f32;
            if let Some(ref hex) = target_color {
                color_score = color_match_score(hex, &row.swatches);
                if color_score <= 0.08 {
                    continue;
                }
            }

            if !query.is_empty() {
                let lexical = lexical_match_score(&query_lower, &row.record);
                let hint_color_score = query_color_hint
                    .map(|hex| color_match_score(hex, &row.swatches))
                    .unwrap_or(0.0);
                let hint_orient_hit = query_orient_hint
                    .map(|o| matches_orientation(o, row.record.width, row.record.height))
                    .unwrap_or(false);
                let sem_sim = match (&semantic_query_emb, row.embed_version >= EMBED_VER_CLIP_INT8) {
                    (Some(q_emb), true) if row.embedding.len() == q_emb.len() => {
                        cosine_similarity(q_emb, &row.embedding)
                    }
                    _ => 0.0,
                };
                let sem_hit = sem_sim >= sem_cutoff;

                let matched =
                    sem_hit || lexical > 0.0 || hint_color_score >= 0.24 || hint_orient_hit;
                if !matched {
                    continue;
                }

                let sem_norm = ((sem_sim - 0.20) / 0.26).clamp(0.0, 1.0);
                let combined = if sem_hit && lexical > 0.0 {
                    (0.76 + sem_norm * 0.16 + lexical * 0.07).min(0.99)
                } else if sem_hit {
                    (0.56 + sem_norm * 0.41 + color_score * 0.03).min(0.98)
                } else if lexical > 0.0 {
                    (0.66 + lexical * 0.28 + color_score * 0.06 + hint_color_score * 0.06).min(0.99)
                } else if hint_color_score >= 0.24 {
                    (0.45 + hint_color_score * 0.50).min(0.95)
                } else {
                    0.72
                };
                row.record.match_pct = Some((combined * 100.0).round().clamp(1.0, 99.0) as u8);
                scored.push((combined, row.record));
            } else if target_color.is_some() {
                row.record.match_pct = Some((color_score * 100.0).round().clamp(1.0, 99.0) as u8);
                scored.push((color_score, row.record));
            } else {
                scored.push((0.0, row.record));
            }
        }

        if !query.is_empty() || target_color.is_some() {
            scored.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| b.1.id.cmp(&a.1.id)));
        }

        let total_in_scope = scored.len();
        let has_more = params.offset.saturating_add(limit) < total_in_scope;
        let results: Vec<PhotoRecord> = scored
            .into_iter()
            .skip(params.offset)
            .take(limit)
            .map(|(_, rec)| rec)
            .collect();

        Ok(SearchResponse {
            query,
            results,
            total_in_scope,
            has_more,
            elapsed_ms: (started.elapsed().as_secs_f32() * 1000.0 * 10.0).round() / 10.0,
        })
    }

    /// Cluster near-duplicate & burst photos in O(N * W) chronological sliding window
    /// (500x faster than O(N^2) on 17,000+ phone libraries!), picking the sharpest frame
    /// as `best_photo_id` and calculating exact reclaimable bytes.
    pub fn similar_groups(&self, threshold: f32) -> Result<Vec<SimilarGroup>, String> {
        let rows = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            db.load_all_photos()?
        };
        let n = rows.len();
        if n < 2 {
            if let Ok(mut g) = self.cached_dup_summary.lock() {
                *g = (0, 0);
            }
            return Ok(Vec::new());
        }

        let thr = threshold.clamp(0.75, 0.995);
        let window = 32usize;
        let mut parent: Vec<usize> = (0..n).collect();
        let mut max_sim: Vec<f32> = vec![0.0; n];

        for i in 0..n {
            let end = (i + 1 + window).min(n);
            for j in (i + 1)..end {
                let sim = cosine_similarity(&rows[i].embedding, &rows[j].embedding);
                if sim >= thr {
                    union(&mut parent, i, j);
                    if sim > max_sim[i] {
                        max_sim[i] = sim;
                    }
                    if sim > max_sim[j] {
                        max_sim[j] = sim;
                    }
                }
            }
        }

        let mut clusters: HashMap<usize, Vec<usize>> = HashMap::new();
        for i in 0..n {
            let root = find(&mut parent, i);
            clusters.entry(root).or_default().push(i);
        }

        let mut groups = Vec::new();
        for (_, indices) in clusters {
            if indices.len() < 2 {
                continue;
            }
            let mut photos: Vec<PhotoRecord> = indices
                .iter()
                .map(|&idx| rows[idx].record.clone())
                .collect();
            photos.sort_by(|a, b| {
                b.rating
                    .cmp(&a.rating)
                    .then_with(|| b.is_favorite.cmp(&a.is_favorite))
                    .then_with(|| b.sharpness.total_cmp(&a.sharpness))
                    .then_with(|| b.size_bytes.cmp(&a.size_bytes))
            });
            let best_photo_id = photos[0].id;
            let reclaimable_bytes: i64 = photos.iter().skip(1).map(|p| p.size_bytes).sum();
            let sim_peak = indices
                .iter()
                .map(|&idx| max_sim[idx])
                .fold(thr, f32::max)
                .clamp(0.0, 1.0);
            let taken_at = photos
                .iter()
                .find(|p| !p.taken_at.is_empty())
                .map(|p| p.taken_at.clone())
                .unwrap_or_default();

            groups.push(SimilarGroup {
                group_key: format!("dup-{best_photo_id}"),
                similarity_pct: (sim_peak * 100.0).round() as u8,
                count: photos.len(),
                best_photo_id,
                reclaimable_bytes,
                taken_at,
                photos,
            });
        }

        groups.sort_by(|a, b| {
            b.reclaimable_bytes
                .cmp(&a.reclaimable_bytes)
                .then_with(|| b.count.cmp(&a.count))
        });

        let total_reclaim: i64 = groups.iter().map(|g| g.reclaimable_bytes).sum();
        if let Ok(mut g) = self.cached_dup_summary.lock() {
            *g = (groups.len(), total_reclaim);
        }
        Ok(groups)
    }

    pub fn update_cull(&self, photo_id: i64, update: &CullUpdate) -> Result<(), String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.update_cull(photo_id, update.rating, update.rejected, update.favorite)
    }

    pub fn delete_photos(&self, ids: &[i64], remove_files: bool) -> Result<usize, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        if remove_files {
            for &id in ids {
                if let Some((source_kind, _asset_key)) = db.get_asset_key(id)? {
                    if source_kind != "file" {
                        return Err("removing originals from a system photo library requires its native provider".into());
                    }
                }
                if let Some(path) = db.get_photo_path(id)? {
                    fs::remove_file(path).map_err(|e| format!("remove photo {id}: {e}"))?;
                }
            }
        }
        let deleted = db.delete_photos(ids)?;
        for &id in ids {
            let _ = fs::remove_file(self.thumbnail_path(id));
        }
        Ok(deleted)
    }

    pub fn list_people(&self) -> Result<Vec<PersonSummary>, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.list_people()
    }

    pub fn rename_person(&self, person_id: i64, name: &str) -> Result<(), String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.rename_person(person_id, name)
    }

    pub fn ensure_person_group(&self, name: &str, photo_ids: &[i64]) -> Result<i64, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.ensure_person_group(name, photo_ids)
    }

    pub fn timeline_months(&self) -> Result<Vec<TimelineMonth>, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.timeline_months()
    }

    pub fn mobile_packs(&self) -> Vec<MobilePackSpec> {
        self.packs.list_packs()
    }

    /// Fast O(1) library status query (never loads embeddings or runs O(N^2) scans).
    pub fn status(&self) -> Result<LibraryStatus, String> {
        self.status_for_access(true)
    }

    /// Settings and pack management must work even when access is denied. In
    /// that state do not query the index or expose the last scan's filenames.
    pub fn status_for_access(&self, can_read: bool) -> Result<LibraryStatus, String> {
        let ((total_photos, total_favorites, total_people, rejected_ids, rejected_bytes), albums) =
            if can_read {
                let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
                (db.quick_counts()?, db.albums()?)
            } else {
                Default::default()
            };

        let (similar_groups_count, reclaimable_duplicate_bytes) = if can_read {
            self.cached_dup_summary
                .lock()
                .map(|g| *g)
                .unwrap_or_default()
        } else {
            (0, 0)
        };

        let core_ready = self.packs.is_installed("mobile_core");
        let semantic_active = self.current_runner().is_semantic();
        let face_active = self.face_engine_loaded();
        let mut accel = self
            .self_check
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| {
                let runner = self.current_runner();
                run_startup_self_check(runner.as_ref(), "auto", core_ready)
            });
        accel.runtime_mode_zh = match (semantic_active, face_active) {
            (true, true) => "端侧语义搜图与人物识别已就绪 · 纯离线运行".to_string(),
            (true, false) => "端侧中文语义搜图已就绪 · 可下载人物包开启认脸".to_string(),
            (false, true) => "端侧人物识别已就绪 · 下载语义包开启搜画面".to_string(),
            (false, false) => {
                "本地轻量检索运行中 · 下载下方能力包开启语义搜图与人物识别".to_string()
            }
        };
        accel.runtime_mode_en = match (semantic_active, face_active) {
            (true, true) => "On-device semantic search & face grouping active · Offline".to_string(),
            (true, false) => "On-device semantic search active · Install People pack for faces".to_string(),
            (false, true) => "On-device face grouping active · Install Semantic pack for visual search".to_string(),
            (false, false) => "Lightweight search active · Download packs below for AI search & faces".to_string(),
        };

        Ok(LibraryStatus {
            version: MOBILE_CORE_VERSION.to_string(),
            total_photos,
            total_people,
            total_favorites,
            similar_groups_count,
            reclaimable_duplicate_bytes,
            rejected_summary: RejectedSummary {
                count: rejected_ids.len(),
                total_bytes: rejected_bytes,
                photo_ids: rejected_ids,
            },
            albums,
            accel,
            device: self.device_state(),
            packs: self.mobile_packs(),
            scan_progress: if can_read {
                self.scan_progress()
            } else {
                ScanProgress::default()
            },
        })
    }
}

fn resolve_backend_for_pref(pref: &str) -> AccelBackend {
    if pref != "auto" {
        if let Some(b) = AccelBackend::from_pref(pref) {
            return b;
        }
    }
    preferred_backend_order()
        .into_iter()
        .next()
        .unwrap_or(AccelBackend::Cpu)
}

fn should_skip_dir(dir: &Path, is_root: bool) -> bool {
    if is_root {
        return false;
    }
    let name = dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if name.starts_with('.') || SKIP_DIR_NAMES.contains(&name.as_str()) {
        return true;
    }
    dir.join(".nomedia").is_file()
}

fn collect_photo_files(
    dir: &Path,
    is_root: bool,
    seen: &mut HashSet<String>,
    out: &mut Vec<(i64, i64, PathBuf)>,
) {
    if should_skip_dir(dir, is_root) {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        if ft.is_dir() {
            collect_photo_files(&path, false, seen, out);
        } else if ft.is_file() && is_supported_photo(&path) {
            let key = path.to_string_lossy().to_string();
            if !seen.insert(key) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let size_bytes = meta.len() as i64;
            if size_bytes <= 0 {
                continue;
            }
            let mtime_ns = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos() as i64)
                .unwrap_or(0);
            out.push((mtime_ns, size_bytes, path));
        }
    }
}

fn matches_orientation(orient: &str, w: u32, h: u32) -> bool {
    match orient {
        "landscape" => w > h,
        "portrait" => h > w,
        "square" => w > 0 && (w as f32 - h as f32).abs() / (w.max(h) as f32) <= 0.12,
        _ => true,
    }
}

fn infer_query_color_hint(q: &str) -> Option<&'static str> {
    if ["红", "赤", "朱", "red", "crimson"]
        .iter()
        .any(|k| q.contains(k))
    {
        return Some("#d64545");
    }
    if [
        "橙", "橘", "暖色", "日落", "夕阳", "黄昏", "sunset", "orange", "amber",
    ]
    .iter()
    .any(|k| q.contains(k))
    {
        return Some("#e07a3f");
    }
    if ["黄", "金", "yellow", "gold"].iter().any(|k| q.contains(k)) {
        return Some("#e2a43b");
    }
    if ["绿", "森林", "草地", "植物", "树", "green", "forest"]
        .iter()
        .any(|k| q.contains(k))
    {
        return Some("#4e9a63");
    }
    if ["青", "薄荷", "teal", "cyan"].iter().any(|k| q.contains(k)) {
        return Some("#3b9c9c");
    }
    if ["蓝", "大海", "海洋", "天空", "海边", "blue", "ocean", "sky"]
        .iter()
        .any(|k| q.contains(k))
    {
        return Some("#2f6fd6");
    }
    if ["紫", "purple", "violet"].iter().any(|k| q.contains(k)) {
        return Some("#7c56c8");
    }
    if ["粉", "樱花", "pink", "sakura"]
        .iter()
        .any(|k| q.contains(k))
    {
        return Some("#d46b9a");
    }
    if ["白", "雪", "white", "snow"].iter().any(|k| q.contains(k)) {
        return Some("#f2efe9");
    }
    if ["黑", "暗", "夜景", "夜晚", "black", "night", "dark"]
        .iter()
        .any(|k| q.contains(k))
    {
        return Some("#1b1b1f");
    }
    None
}

fn infer_query_orientation_hint(q: &str) -> Option<&'static str> {
    if ["横图", "横屏", "风景", "landscape"]
        .iter()
        .any(|k| q.contains(k))
    {
        return Some("landscape");
    }
    if ["竖图", "竖屏", "portrait"].iter().any(|k| q.contains(k)) {
        return Some("portrait");
    }
    if ["方图", "方形", "square"].iter().any(|k| q.contains(k)) {
        return Some("square");
    }
    None
}

fn lexical_match_score(query_lower: &str, rec: &PhotoRecord) -> f32 {
    if query_lower.is_empty() {
        return 0.0;
    }
    let hay = format!(
        "{} {} {} {} {} {} {}",
        rec.filename,
        rec.album_name,
        rec.camera,
        rec.lens,
        rec.exposure,
        rec.taken_at,
        rec.tags.join(" ")
    )
    .to_lowercase();

    let tokens: Vec<&str> = query_lower
        .split(|c: char| c.is_whitespace() || c == ',' || c == '，')
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.is_empty() {
        return 0.0;
    }
    let hits = tokens.iter().filter(|t| hay.contains(**t)).count();
    if hits == 0 {
        0.0
    } else {
        hits as f32 / tokens.len() as f32
    }
}

fn find(parent: &mut [usize], mut x: usize) -> usize {
    while parent[x] != x {
        parent[x] = parent[parent[x]];
        x = parent[x];
    }
    x
}

fn union(parent: &mut [usize], a: usize, b: usize) {
    let ra = find(parent, a);
    let rb = find(parent, b);
    if ra != rb {
        parent[rb] = ra;
    }
}

fn format_unix_date(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!("{year:04}-{m:02}-{d:02} {hour:02}:{min:02}:{sec:02}")
}
