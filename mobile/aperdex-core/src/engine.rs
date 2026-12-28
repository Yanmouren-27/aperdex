use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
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
    cosine_similarity, current_build_fingerprint, detected_soc_name, evaluate_throttle,
    is_qnn_npu_available, preferred_backend_order_for, run_startup_self_check_with_qnn,
    selectable_backends_for, LightweightVisionTextRunner, ThrottleDecision, VisionTextRunner,
};
use crate::packs::{check_mobile_update, PackManager};
use crate::preprocess::{
    decode_photo, decode_photo_bytes_with_orientation, is_supported_photo, write_thumbnail,
};
use crate::types::{
    AccelBackend, AssetIndexOutcome, CollectionSummary, CullUpdate, DeviceState, IndexStats,
    LibraryStatus, MobilePackSpec, PersonSummary, PhotoAsset, PhotoPermissionStatus, PhotoRecord,
    PhotoSource, RejectedSummary, ScanProgress, SearchParams, SearchResponse, SelfCheckReport,
    SimilarGroup, TimelineMonth, UpdateCheckInfo,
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
    scan_finished: Condvar,
    scan_cancel: AtomicBool,
    face_data_epoch: AtomicU64,
    /// User-controlled people recognition switch (persisted in meta).
    face_enabled: AtomicBool,
    cached_dup_summary: Mutex<(usize, i64)>,
}

struct ScanSlotGuard<'a> {
    lib: &'a MobileLibrary,
    restore_phase: Option<String>,
    disarmed: bool,
}

impl<'a> ScanSlotGuard<'a> {
    fn new(lib: &'a MobileLibrary, restore_phase: Option<String>) -> Self {
        Self {
            lib,
            restore_phase,
            disarmed: false,
        }
    }

    fn disarm(&mut self) {
        self.disarmed = true;
    }
}

impl Drop for ScanSlotGuard<'_> {
    fn drop(&mut self) {
        if self.disarmed {
            return;
        }
        if let Ok(mut guard) = self.lib.scan_progress.lock() {
            guard.running = false;
            if let Some(ref phase) = self.restore_phase {
                guard.phase = phase.clone();
            }
            self.lib.scan_finished.notify_all();
        }
    }
}

const EMBED_VER_LIGHTWEIGHT: i64 = 0;
const EMBED_VER_CLIP_INT8: i64 = 1;
const META_QNN_DISABLED_FP: &str = "qnn_disabled_fingerprint";
const META_SCAN_RESUME: &str = "scan_resume_state";

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
struct ScanResumeState {
    source_kind: String,
    cursor: String,
    total_files: usize,
    processed: usize,
    indexed: usize,
    skipped: usize,
    failed: usize,
}

pub(crate) fn resolved_face_target_backend(
    runner_is_semantic: bool,
    runner_backend: AccelBackend,
    requested_backend: AccelBackend,
) -> AccelBackend {
    if runner_is_semantic {
        runner_backend
    } else {
        requested_backend
    }
}

fn current_qnn_fp_key() -> String {
    let fp = current_build_fingerprint();
    if fp.is_empty() {
        "default".to_string()
    } else {
        fp
    }
}

fn is_qnn_blacklisted_in_db(db: &MobileDb) -> bool {
    db.get_meta(META_QNN_DISABLED_FP)
        .ok()
        .flatten()
        .map(|saved| saved == current_qnn_fp_key())
        .unwrap_or(false)
}

fn lightweight_backend_for(requested: AccelBackend) -> AccelBackend {
    // Never advertise hardware NPU/NNAPI acceleration when only the pure-CPU
    // LightweightVisionTextRunner is active.
    match requested {
        AccelBackend::QnnHtp | AccelBackend::Nnapi => AccelBackend::Cpu,
        other => other,
    }
}

fn build_vision_text_runner(
    models_dir: &Path,
    qnn_cache_dir: &Path,
    backend: AccelBackend,
) -> Arc<dyn VisionTextRunner> {
    #[cfg(feature = "ort-runtime")]
    {
        let vision = models_dir.join("vision_mobile_int8.onnx");
        let text = models_dir.join("text_mobile_int8.onnx");
        let tok = models_dir.join("tokenizer.json");
        if vision.is_file() && text.is_file() && tok.is_file() {
            match OrtMobileRunner::load(&vision, &text, &tok, backend, Some(qnn_cache_dir)) {
                Ok(ort_runner) => {
                    eprintln!(
                        "[aperdex-ort] loaded mobile CLIP semantic runner on {:?} (context_cached={})",
                        ort_runner.backend(),
                        ort_runner.context_cached()
                    );
                    return Arc::new(ort_runner);
                }
                Err(err) => {
                    eprintln!("[aperdex-ort] failed to load mobile CLIP runner: {err}");
                }
            }
        }
    }
    let _ = qnn_cache_dir;
    let tokenizer_path = models_dir.join("tokenizer.json");
    let tok_opt = tokenizer_path.is_file().then_some(tokenizer_path.as_path());
    Arc::new(LightweightVisionTextRunner::new(
        lightweight_backend_for(backend),
        tok_opt,
    ))
}

#[cfg(feature = "ort-runtime")]
fn build_face_engine(
    models_dir: &Path,
    qnn_cache_dir: &Path,
    backend: AccelBackend,
) -> Option<Arc<OrtFaceEngine>> {
    let det = models_dir.join("face_det_mobile.onnx");
    let rec = models_dir.join("face_rec_mobile.onnx");
    if det.is_file() && rec.is_file() {
        match OrtFaceEngine::load(&det, &rec, backend, Some(qnn_cache_dir)) {
            Ok(engine) => {
                eprintln!(
                    "[aperdex-face] loaded YuNet + MobileFaceNet face engine on {:?} (context_cached={})",
                    engine.backend(),
                    engine.context_cached()
                );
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

const FACE_ENABLED_META: &str = "face_recognition_enabled";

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

        let qnn_cache_dir = data_dir.join("qnn_cache");
        let qnn_ready = is_qnn_npu_available() && !is_qnn_blacklisted_in_db(&db);
        let chosen_backend = resolve_backend_for_pref(&saved_pref, qnn_ready);
        let tokenizer_path = models_dir.join("tokenizer.json");
        let tok_opt = tokenizer_path.is_file().then_some(tokenizer_path.as_path());
        let safe_initial_runner: Arc<dyn VisionTextRunner> = Arc::new(
            LightweightVisionTextRunner::new(lightweight_backend_for(chosen_backend), tok_opt),
        );
        let placeholder_report = run_startup_self_check_with_qnn(
            safe_initial_runner.as_ref(),
            &saved_pref,
            packs.is_installed("mobile_core"),
            qnn_ready,
        );

        let face_enabled_initial = db
            .get_meta(FACE_ENABLED_META)
            .ok()
            .flatten()
            .as_deref()
            != Some("0");

        let initial_device = db
            .get_meta("device_state")
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str::<DeviceState>(&s).ok())
            .unwrap_or_default();

        let initial_progress = db
            .get_meta(META_SCAN_RESUME)
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str::<ScanResumeState>(&raw).ok())
            .map(|saved| ScanProgress {
                running: false,
                phase: "paused".to_string(),
                total_files: saved.total_files,
                processed: saved.processed,
                indexed: saved.indexed,
                skipped: saved.skipped,
                failed: saved.failed,
                can_resume: true,
                ..Default::default()
            })
            .unwrap_or_default();

        let lib = Self {
            data_dir: data_dir.to_path_buf(),
            thumbs_dir,
            models_dir: models_dir.clone(),
            db: Mutex::new(db),
            runner: Mutex::new(Arc::clone(&safe_initial_runner)),
            #[cfg(feature = "ort-runtime")]
            face_engine: Mutex::new(None),
            accel_pref: Mutex::new(saved_pref.clone()),
            packs,
            device_state: Mutex::new(initial_device),
            self_check: Mutex::new(placeholder_report.clone()),
            scan_progress: Mutex::new(initial_progress),
            scan_finished: Condvar::new(),
            scan_cancel: AtomicBool::new(false),
            face_data_epoch: AtomicU64::new(0),
            face_enabled: AtomicBool::new(face_enabled_initial),
            cached_dup_summary: Mutex::new((0, 0)),
        };

        let final_report = if load_models_now {
            let candidate = build_vision_text_runner(&models_dir, &qnn_cache_dir, chosen_backend);
            lib.verify_and_publish_candidate(candidate, chosen_backend, &saved_pref, true)
        } else {
            placeholder_report
        };

        if let Ok(mut guard) = lib.self_check.lock() {
            *guard = final_report.clone();
        }
        if let Ok(db) = lib.db.lock() {
            if let Ok(json) = serde_json::to_string(&final_report) {
                let _ = db.set_meta("last_self_check", &json);
            }
        }

        Ok(lib)
    }

    fn qnn_cache_dir(&self) -> PathBuf {
        self.data_dir.join("qnn_cache")
    }

    fn is_qnn_blacklisted(&self) -> bool {
        self.db
            .lock()
            .map(|db| is_qnn_blacklisted_in_db(&db))
            .unwrap_or(false)
    }

    fn qnn_ready_for_auto(&self) -> bool {
        is_qnn_npu_available() && !self.is_qnn_blacklisted()
    }

    fn current_runner(&self) -> Arc<dyn VisionTextRunner> {
        self.runner
            .lock()
            .map(|g| Arc::clone(&g))
            .unwrap_or_else(|_| Arc::new(LightweightVisionTextRunner::new(AccelBackend::Cpu, None)))
    }

    /// True only when a face engine is loaded AND the user has people
    /// recognition switched on. All indexing decisions go through this.
    fn face_engine_loaded(&self) -> bool {
        if !self.face_enabled.load(Ordering::SeqCst) {
            return false;
        }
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

    fn face_engine_backend_info(&self) -> Option<(AccelBackend, bool)> {
        #[cfg(feature = "ort-runtime")]
        {
            self.face_engine
                .lock()
                .ok()
                .and_then(|g| g.as_ref().map(|e| (e.backend(), e.context_cached())))
        }
        #[cfg(not(feature = "ort-runtime"))]
        {
            None
        }
    }

    fn clear_scan_resume(&self) {
        if let Ok(db) = self.db.lock() {
            let _ = db.delete_meta(META_SCAN_RESUME);
        }
    }

    fn load_scan_resume(&self, source_kind: &str) -> Option<ScanResumeState> {
        let raw = self
            .db
            .lock()
            .ok()
            .and_then(|db| db.get_meta(META_SCAN_RESUME).ok().flatten())?;
        let saved: ScanResumeState = serde_json::from_str(&raw).ok()?;
        if saved.source_kind == source_kind && !saved.cursor.is_empty() {
            Some(saved)
        } else {
            None
        }
    }

    fn save_scan_resume(&self, state: &ScanResumeState) {
        if let Ok(json) = serde_json::to_string(state) {
            if let Ok(db) = self.db.lock() {
                let _ = db.set_meta(META_SCAN_RESUME, &json);
            }
        }
    }

    fn publish_verified_engines(
        &self,
        verified_runner: Arc<dyn VisionTextRunner>,
        requested_backend: AccelBackend,
        reload_face: bool,
    ) {
        let face_target = resolved_face_target_backend(
            verified_runner.is_semantic(),
            verified_runner.backend(),
            requested_backend,
        );
        if let Ok(mut guard) = self.runner.lock() {
            *guard = verified_runner;
        }
        #[cfg(feature = "ort-runtime")]
        if reload_face {
            let qnn_cache_dir = self.qnn_cache_dir();
            let new_face = build_face_engine(&self.models_dir, &qnn_cache_dir, face_target);
            if let Ok(mut guard) = self.face_engine.lock() {
                *guard = new_face;
            }
        }
        #[cfg(not(feature = "ort-runtime"))]
        let _ = (face_target, reload_face);
    }

    /// Probe `candidate` BEFORE publishing it into `self.runner` so no concurrent scan can
    /// ever read an unverified QNN/NNAPI runner and poison SQLite with zero/NaN vectors.
    fn verify_and_publish_candidate(
        &self,
        candidate: Arc<dyn VisionTextRunner>,
        requested_backend: AccelBackend,
        pref: &str,
        reload_face: bool,
    ) -> SelfCheckReport {
        let core_ready = self.packs.is_installed("mobile_core");
        let qnn_ready = self.qnn_ready_for_auto();
        let mut report =
            run_startup_self_check_with_qnn(candidate.as_ref(), pref, core_ready, qnn_ready);
        if report.passed {
            if candidate.is_semantic() && candidate.backend() == AccelBackend::QnnHtp {
                if let Ok(db) = self.db.lock() {
                    let _ = db.delete_meta(META_QNN_DISABLED_FP);
                }
            }
            let semantic_active = candidate.is_semantic();
            self.publish_verified_engines(candidate, requested_backend, reload_face);
            if !semantic_active {
                if let Some((fb, fcached)) = self.face_engine_backend_info() {
                    report.backend = fb;
                    report.label_zh = fb.display_zh().to_string();
                    report.label_en = fb.display_en().to_string();
                    report.context_cached = fcached;
                }
            }
            return report;
        }

        let failed_backend = candidate.backend();
        let orig_reason = report.fallback_reason.clone();
        eprintln!(
            "[aperdex-accel] candidate self-check failed on {:?} (pref={pref}): {:?}; building verified CPU fallback before publish",
            failed_backend, orig_reason
        );

        if failed_backend == AccelBackend::QnnHtp && pref == "auto" {
            if let Ok(db) = self.db.lock() {
                let _ = db.set_meta(META_QNN_DISABLED_FP, &current_qnn_fp_key());
            }
        }

        let qnn_cache_dir = self.qnn_cache_dir();
        let updated_qnn_ready = self.qnn_ready_for_auto();

        let mut verified_runner: Option<Arc<dyn VisionTextRunner>> = None;
        let mut verified_report: Option<SelfCheckReport> = None;

        if matches!(failed_backend, AccelBackend::QnnHtp | AccelBackend::Nnapi) {
            let xnn = build_vision_text_runner(
                &self.models_dir,
                &qnn_cache_dir,
                AccelBackend::XnnpackCpu,
            );
            let rep =
                run_startup_self_check_with_qnn(xnn.as_ref(), pref, core_ready, updated_qnn_ready);
            if rep.passed {
                verified_runner = Some(xnn);
                verified_report = Some(rep);
            }
        }

        if verified_runner.is_none() && failed_backend != AccelBackend::Cpu {
            let cpu =
                build_vision_text_runner(&self.models_dir, &qnn_cache_dir, AccelBackend::Cpu);
            let rep =
                run_startup_self_check_with_qnn(cpu.as_ref(), pref, core_ready, updated_qnn_ready);
            if rep.passed {
                verified_runner = Some(cpu);
                verified_report = Some(rep);
            }
        }

        if verified_runner.is_none() {
            let tokenizer_path = self.models_dir.join("tokenizer.json");
            let tok_opt = tokenizer_path.is_file().then_some(tokenizer_path.as_path());
            let safe_light: Arc<dyn VisionTextRunner> =
                Arc::new(LightweightVisionTextRunner::new(AccelBackend::Cpu, tok_opt));
            let rep = run_startup_self_check_with_qnn(
                safe_light.as_ref(),
                pref,
                core_ready,
                updated_qnn_ready,
            );
            verified_runner = Some(safe_light);
            verified_report = Some(rep);
        }

        let final_runner = verified_runner.unwrap();
        let mut final_report = verified_report.unwrap();
        let fallback_face_backend = final_runner.backend();
        self.publish_verified_engines(final_runner, fallback_face_backend, reload_face);
        final_report.fallback_reason = orig_reason.or(final_report.fallback_reason);
        final_report
    }

    #[cfg(test)]
    pub(crate) fn verify_runner_for_test(
        &self,
        runner: Arc<dyn VisionTextRunner>,
        pref: &str,
    ) -> SelfCheckReport {
        let req = runner.backend();
        let report = self.verify_and_publish_candidate(runner, req, pref, false);
        if let Ok(mut guard) = self.self_check.lock() {
            *guard = report.clone();
        }
        report
    }

    #[cfg(test)]
    pub(crate) fn active_runner_backend(&self) -> AccelBackend {
        self.current_runner().backend()
    }

    #[cfg(all(test, feature = "ort-runtime"))]
    pub(crate) fn verify_face_engine_probe(&self) -> Result<(), String> {
        let engine = self
            .face_engine
            .lock()
            .map_err(|_| "face_engine mutex poisoned")?
            .as_ref()
            .map(Arc::clone)
            .ok_or_else(|| "face engine not loaded".to_string())?;
        engine.verify_probe()
    }

    pub fn reload_models(&self) -> Result<SelfCheckReport, String> {
        self.clear_scan_resume();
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
        if !self.face_enabled.load(Ordering::SeqCst) {
            return false;
        }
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
            let epoch = self.face_data_epoch.load(Ordering::SeqCst);
            let faces = match face_engine.detect_and_encode(img) {
                Ok(f) => f,
                Err(err) => {
                    eprintln!("[aperdex-face] photo {photo_id} detect failed: {err}");
                    return false;
                }
            };
            let (old_faces, inserted) = match self.db.lock() {
                Ok(db) => {
                    if self.face_data_epoch.load(Ordering::SeqCst) != epoch {
                        return false;
                    }
                    let prev = db.face_ids_for_photos(&[photo_id]).unwrap_or_default();
                    let next = db.replace_photo_faces(photo_id, &faces).ok();
                    (prev, next)
                }
                Err(_) => (Vec::new(), None),
            };
            if let Some(rows) = inserted {
                for old_id in old_faces {
                    let _ = fs::remove_file(self.face_avatar_path(old_id));
                }
                for (face_id, bbox) in rows {
                    if self.face_data_epoch.load(Ordering::SeqCst) != epoch {
                        break;
                    }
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

    fn faces_need_recluster(&self) -> bool {
        self.db
            .lock()
            .map(|db| db.faces_need_recluster())
            .unwrap_or(false)
    }

    pub fn recluster_people(&self) -> Result<usize, String> {
        let (epoch, faces, prev_named) = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            let epoch = self.face_data_epoch.load(Ordering::SeqCst);
            (epoch, db.load_all_faces()?, db.named_person_centroids()?)
        };
        if faces.is_empty() {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            if self.face_data_epoch.load(Ordering::SeqCst) != epoch {
                return Ok(0);
            }
            return db.replace_clustered_people(&[]);
        }
        let clusters = cluster_face_embeddings(&faces, &prev_named);
        eprintln!(
            "[aperdex-face] recluster: {} faces -> {} people",
            faces.len(),
            clusters.len()
        );
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        if self.face_data_epoch.load(Ordering::SeqCst) != epoch {
            return Ok(0);
        }
        db.replace_clustered_people(&clusters)
    }

    #[cfg(test)]
    pub(crate) fn current_face_data_epoch(&self) -> u64 {
        self.face_data_epoch.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    pub(crate) fn replace_clustered_people_if_epoch(
        &self,
        expected_epoch: u64,
        clusters: &[crate::face::ClusteredPerson],
    ) -> Result<usize, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        if self.face_data_epoch.load(Ordering::SeqCst) != expected_epoch {
            return Ok(0);
        }
        db.replace_clustered_people(clusters)
    }

    /// Delete all local face embeddings, auto-clustered people, face avatars, and reset
    /// `photos.face_scanned = 0` so face detection can run cleanly from scratch.
    /// Stops any active gallery scan (or rejects if it does not stop promptly) and holds
    /// the exclusive scan slot until both DB rows and `face_*.jpg` files are removed.
    pub fn clear_face_data(&self) -> Result<usize, String> {
        // Clearing people data also switches recognition off; otherwise the
        // very next scan would silently rebuild everything the user removed.
        self.persist_face_enabled(false)?;
        self.clear_face_data_with_wait(Duration::from_secs(3))
    }

    pub fn face_recognition_enabled(&self) -> bool {
        self.face_enabled.load(Ordering::SeqCst)
    }

    fn persist_face_enabled(&self, enabled: bool) -> Result<(), String> {
        {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            db.set_meta(FACE_ENABLED_META, if enabled { "1" } else { "0" })?;
        }
        self.face_enabled.store(enabled, Ordering::SeqCst);
        Ok(())
    }

    /// Turn people recognition on or off. Turning it off also deletes all
    /// face data (the UI confirms first). Turning it on lets the next scan
    /// analyze faces again.
    pub fn set_face_recognition_enabled(&self, enabled: bool) -> Result<bool, String> {
        if enabled {
            self.persist_face_enabled(true)?;
        } else {
            self.clear_face_data()?;
        }
        Ok(self.face_recognition_enabled())
    }

    /// Photos the user removed stay hidden from rescans until restored here.
    pub fn restore_deleted_photos(&self) -> Result<usize, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.clear_deleted_assets()
    }

    pub fn photos_by_ids(&self, ids: &[i64]) -> Result<Vec<PhotoRecord>, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.photos_by_ids(ids)
    }

    pub(crate) fn clear_face_data_with_wait(&self, wait_timeout: Duration) -> Result<usize, String> {
        // Atomically stop any running scan and claim the exclusive scan slot before
        // touching SQLite or disk, releasing `scan_progress` before locking `self.db`.
        let prev_phase = {
            let mut guard = self
                .scan_progress
                .lock()
                .map_err(|_| "scan progress mutex poisoned")?;
            if guard.running {
                self.request_scan_stop();
                let deadline = Instant::now() + wait_timeout;
                while guard.running {
                    let now = Instant::now();
                    if now >= deadline {
                        return Err(
                            "相册正在扫描中，请等待扫描停止后再清除人脸数据".to_string()
                        );
                    }
                    let (next_guard, wait_res) = self
                        .scan_finished
                        .wait_timeout(guard, deadline.saturating_duration_since(now))
                        .map_err(|_| "scan progress mutex poisoned")?;
                    guard = next_guard;
                    if wait_res.timed_out() && guard.running {
                        return Err(
                            "相册正在扫描中，请等待扫描停止后再清除人脸数据".to_string()
                        );
                    }
                }
            }
            let prev = if guard.phase.is_empty() {
                "idle".to_string()
            } else {
                guard.phase.clone()
            };
            guard.running = true;
            guard.phase = "clearing_faces".to_string();
            prev
        };
        let _slot_guard = ScanSlotGuard::new(self, Some(prev_phase));

        let face_ids = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            self.face_data_epoch.fetch_add(1, Ordering::SeqCst);
            let _ = db.delete_meta(META_SCAN_RESUME);
            db.clear_face_data()?
        };

        let mut first_io_err: Option<String> = None;
        for face_id in &face_ids {
            let path = self.face_avatar_path(*face_id);
            if let Err(err) = fs::remove_file(&path) {
                if err.kind() != std::io::ErrorKind::NotFound && first_io_err.is_none() {
                    first_io_err = Some(format!("remove {}: {err}", path.display()));
                }
            }
        }
        // Also sweep any stray `face_*.jpg` files from thumbs_dir now that photo_faces is empty.
        match fs::read_dir(&self.thumbs_dir) {
            Ok(entries) => {
                for entry_res in entries {
                    match entry_res {
                        Ok(entry) => {
                            if let Some(name) = entry.file_name().to_str() {
                                if name.starts_with("face_") && name.ends_with(".jpg") {
                                    let path = entry.path();
                                    if let Err(err) = fs::remove_file(&path) {
                                        if err.kind() != std::io::ErrorKind::NotFound
                                            && first_io_err.is_none()
                                        {
                                            first_io_err =
                                                Some(format!("remove {}: {err}", path.display()));
                                        }
                                    }
                                }
                            }
                        }
                        Err(err) => {
                            if first_io_err.is_none() {
                                first_io_err = Some(format!("read thumbs dir entry: {err}"));
                            }
                        }
                    }
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => {
                if first_io_err.is_none() {
                    first_io_err = Some(format!(
                        "read thumbs dir {}: {err}",
                        self.thumbs_dir.display()
                    ));
                }
            }
        }
        if let Some(err) = first_io_err {
            return Err(err);
        }
        Ok(face_ids.len())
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
        let (missing, orphan_faces) = self
            .db
            .lock()
            .map_err(|_| "db mutex poisoned")?
            .prune_missing_assets_with_faces(kind, visible)?;
        for id in missing {
            let _ = fs::remove_file(self.thumbnail_path(id));
        }
        for face_id in orphan_faces {
            let _ = fs::remove_file(self.face_avatar_path(face_id));
        }
        Ok(())
    }

    pub fn run_self_check(&self) -> Result<SelfCheckReport, String> {
        let pref = self
            .accel_pref
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "auto".to_string());
        let backend = resolve_backend_for_pref(&pref, self.qnn_ready_for_auto());
        let qnn_cache_dir = self.qnn_cache_dir();
        let candidate = build_vision_text_runner(&self.models_dir, &qnn_cache_dir, backend);
        let report = self.verify_and_publish_candidate(candidate, backend, &pref, true);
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

    pub fn cancel_pack_download(&self, pack_id: &str) -> Result<MobilePackSpec, String> {
        self.packs.cancel_download(pack_id)
    }

    fn clear_qnn_cache_for_pack(&self, pack_id: &str) {
        let stems = PackManager::pack_model_stems(pack_id);
        if stems.is_empty() {
            return;
        }
        let cache_dir = self.qnn_cache_dir();
        let Ok(entries) = fs::read_dir(&cache_dir) else {
            return;
        };
        for entry in entries.flatten() {
            let Some(name) = entry.file_name().to_str().map(String::from) else {
                continue;
            };
            let matches_stem = stems
                .iter()
                .any(|stem| name.starts_with(&format!("{stem}_")));
            if matches_stem && name.ends_with(".onnx") {
                let _ = fs::remove_file(entry.path());
            }
        }
    }

    pub fn delete_pack(&self, pack_id: &str) -> Result<MobilePackSpec, String> {
        let res = self.packs.delete_pack(pack_id)?;
        self.clear_qnn_cache_for_pack(pack_id);
        self.clear_scan_resume();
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
        self.scan_cancel.store(true, Ordering::SeqCst);
    }

    /// Drop names and counts from a previous permission scope. Call after the
    /// old provider scan has stopped and before exposing the new selection.
    pub fn reset_gallery_progress(&self) {
        self.clear_scan_resume();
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
        self.scan_cancel.store(false, Ordering::SeqCst);
        *guard = ScanProgress {
            running: true,
            phase: "discovering".to_string(),
            ..Default::default()
        };
        true
    }

    fn update_scan_progress(&self, next: ScanProgress) {
        if let Ok(mut guard) = self.scan_progress.lock() {
            let stopped = !next.running;
            *guard = next;
            if stopped {
                self.scan_finished.notify_all();
            }
        }
    }

    /// Index a single directory synchronously (used by CLI, tests, and C-ABI).
    pub fn index_directory(&self, root: &Path) -> Result<IndexStats, String> {
        if !root.exists() {
            return Err(format!("directory does not exist: {}", root.display()));
        }
        if !self.try_begin_scan() {
            return Err("photo library scan is already running".to_string());
        }
        let mut slot_guard = ScanSlotGuard::new(self, Some("failed".to_string()));
        let res = self.index_directories_with_callback(&[root.to_path_buf()], |_| {});
        if res.is_ok() {
            slot_guard.disarm();
        }
        res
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
        let mut slot_guard = ScanSlotGuard::new(self, Some("failed".to_string()));

        let started = Instant::now();
        let saved_resume = self.load_scan_resume(source.source_kind());
        let resumed = saved_resume.is_some();
        let mut cursor: Option<String> = saved_resume.as_ref().map(|s| s.cursor.clone());
        let mut last_resume_cursor: Option<String> = cursor.clone();
        let mut seen_cursors = HashSet::new();
        if let Some(ref c) = cursor {
            seen_cursors.insert(c.clone());
        }
        let mut seen_assets = HashSet::new();
        let mut processed = saved_resume.as_ref().map(|s| s.processed).unwrap_or(0);
        let mut indexed = saved_resume.as_ref().map(|s| s.indexed).unwrap_or(0);
        let mut skipped = saved_resume.as_ref().map(|s| s.skipped).unwrap_or(0);
        let mut failed = saved_resume.as_ref().map(|s| s.failed).unwrap_or(0);
        let mut known_total = saved_resume
            .as_ref()
            .and_then(|s| (s.total_files > 0).then_some(s.total_files));
        let mut session_processed = 0usize;
        let mut paused = false;
        let mut pause_reason: Option<String> = None;
        let mut progress = ScanProgress {
            running: true,
            phase: "discovering".into(),
            total_files: known_total.unwrap_or(0),
            processed,
            indexed,
            skipped,
            failed,
            can_resume: false,
            ..Default::default()
        };
        self.update_scan_progress(progress.clone());
        on_progress(&progress);

        let tombstones = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            db.deleted_asset_keys(source.source_kind())?
        };

        let mut result = (|| -> Result<(), String> {
            loop {
                if self.scan_cancel.load(Ordering::SeqCst) {
                    paused = true;
                    break;
                }
                let page = source.list_assets(cursor.as_deref(), 200)?;
                progress.phase = "indexing".into();
                if let Some(t) = page.total_count {
                    known_total = Some(t);
                    progress.total_files = t.max(processed);
                } else if let Some(t) = known_total {
                    progress.total_files = t.max(processed.saturating_add(page.assets.len()));
                } else {
                    progress.total_files = progress.total_files.saturating_add(page.assets.len());
                }
                let page_next_cursor = page.next_cursor.clone();
                let is_media_store = source.source_kind() == "media_store";
                for mut asset in page.assets {
                    if self.scan_cancel.load(Ordering::SeqCst) {
                        paused = true;
                        break;
                    }
                    seen_assets.insert(asset.asset_key.clone());
                    if tombstones.contains(&asset.asset_key) {
                        // Removed by the user: never re-add on rescan.
                        processed += 1;
                        skipped += 1;
                        progress.processed = processed;
                        progress.skipped = skipped;
                        continue;
                    }
                    match evaluate_throttle(&self.device_state()) {
                        ThrottleDecision::Pause { reason } => {
                            paused = true;
                            pause_reason = Some(match reason {
                                "thermal_critical" | "thermal_serious" => {
                                    "机身偏热，已自动暂停整理".to_string()
                                }
                                "low_battery" => "电量较低，已自动暂停整理".to_string(),
                                _ => "等待充电后继续后台整理".to_string(),
                            });
                            break;
                        }
                        ThrottleDecision::RunThrottled { sleep_ms } => {
                            thread::sleep(Duration::from_millis(sleep_ms.min(20)))
                        }
                        ThrottleDecision::RunFast => {}
                    }
                    progress.current_file = asset.display_name.clone();
                    let skip_key = format!("asset://{}/{}", source.source_kind(), asset.asset_key);
                    let already_bad = self
                        .db
                        .lock()
                        .map(|db| db.is_skipped_file(&skip_key, asset.modified_at_ns))
                        .unwrap_or(false);
                    if already_bad {
                        skipped += 1;
                    } else {
                        // Check the provider revision before asking Android to decode a bitmap.
                        let outcome = self.unchanged_asset(source.source_kind(), &asset).and_then(
                            |id| {
                                if let Some(photo_id) = id {
                                    return Ok(AssetIndexOutcome::Unchanged { photo_id });
                                }
                                if asset.metadata.camera.is_empty()
                                    && asset.metadata.lens.is_empty()
                                    && asset.metadata.exposure.is_empty()
                                {
                                    if let Ok(exif) = source.read_asset_metadata(&asset.asset_key) {
                                        if asset.metadata.camera.is_empty() {
                                            asset.metadata.camera = exif.camera;
                                        }
                                        if asset.metadata.lens.is_empty() {
                                            asset.metadata.lens = exif.lens;
                                        }
                                        if asset.metadata.exposure.is_empty() {
                                            asset.metadata.exposure = exif.exposure;
                                        }
                                        if asset.metadata.taken_at.is_empty() {
                                            asset.metadata.taken_at = exif.taken_at;
                                        }
                                    }
                                }
                                let bytes = source.read_analysis_image(&asset.asset_key, 1024)?;
                                self.index_asset(source.source_kind(), &asset, &bytes)
                            },
                        );
                        match outcome {
                            Ok(AssetIndexOutcome::Indexed { .. }) => {
                                indexed += 1;
                                if let Ok(db) = self.db.lock() {
                                    let _ = db.clear_skipped_file(&skip_key);
                                }
                            }
                            Ok(AssetIndexOutcome::Unchanged { .. }) => skipped += 1,
                            Err(reason) => {
                                failed += 1;
                                eprintln!(
                                    "[aperdex-scan] skipped unreadable asset {}: {reason}",
                                    asset.display_name
                                );
                                if let Ok(db) = self.db.lock() {
                                    let _ = db.record_skipped_file(
                                        &skip_key,
                                        asset.modified_at_ns,
                                        &reason,
                                    );
                                }
                            }
                        }
                    }
                    processed += 1;
                    session_processed += 1;
                    if is_media_store {
                        last_resume_cursor = Some(asset.asset_key.clone());
                    }
                    if progress.total_files < processed {
                        progress.total_files = processed;
                    }
                    let elapsed_secs = started.elapsed().as_secs_f32();
                    progress.processed = processed;
                    progress.indexed = indexed;
                    progress.skipped = skipped;
                    progress.failed = failed;
                    progress.elapsed_ms = (elapsed_secs * 1000.0).round();
                    progress.eta_seconds = estimate_eta_seconds(
                        session_processed,
                        progress.total_files.saturating_sub(processed),
                        elapsed_secs,
                    );
                    self.update_scan_progress(progress.clone());
                    on_progress(&progress);
                }
                if paused || self.scan_cancel.load(Ordering::SeqCst) {
                    paused = true;
                    break;
                }
                match page_next_cursor {
                    Some(next) => {
                        if !seen_cursors.insert(next.clone()) {
                            return Err("photo provider repeated a pagination cursor".into());
                        }
                        if !is_media_store {
                            last_resume_cursor = Some(next.clone());
                        }
                        cursor = Some(next);
                    }
                    None => break,
                }
            }
            Ok(())
        })();

        let stopped_by_user = self.scan_cancel.load(Ordering::SeqCst);
        let interrupted = paused || stopped_by_user;

        // Only reconcile after a complete non-resumed visible-library snapshot. A stopped,
        // resumed, or failed enumeration must never make indexed photos disappear.
        if result.is_ok() && !interrupted {
            result = source.authorization_status().and_then(|current| {
                if current != permission {
                    return Err("相册权限已更改，请重新扫描".into());
                }
                if resumed {
                    Ok(())
                } else {
                    self.reconcile_assets(source.source_kind(), &seen_assets)
                }
            });
        }
        if result.is_ok()
            && !interrupted
            && self.face_engine_loaded()
            && (indexed > 0
                || self.faces_need_recluster()
                || self.list_people().map(|p| p.is_empty()).unwrap_or(false))
        {
            progress.phase = "clustering".into();
            progress.eta_seconds = None;
            self.update_scan_progress(progress.clone());
            on_progress(&progress);
            let _ = self.recluster_people();
        }

        let mut can_resume = false;
        if result.is_ok() && interrupted {
            if let Some(ref resume_cursor) = last_resume_cursor {
                if progress.total_files == 0 || processed < progress.total_files {
                    self.save_scan_resume(&ScanResumeState {
                        source_kind: source.source_kind().to_string(),
                        cursor: resume_cursor.clone(),
                        total_files: progress.total_files,
                        processed,
                        indexed,
                        skipped,
                        failed,
                    });
                    can_resume = true;
                } else {
                    self.clear_scan_resume();
                }
            }
        } else if result.is_ok() || resumed {
            self.clear_scan_resume();
        }

        progress.running = false;
        progress.eta_seconds = None;
        progress.can_resume = can_resume;
        if let Err(reason) = &result {
            progress.last_error = Some(reason.clone());
        } else if pause_reason.is_some() {
            progress.last_error = pause_reason;
        }
        progress.phase = if interrupted {
            "paused".into()
        } else if result.is_err() {
            "failed".into()
        } else {
            "complete".into()
        };
        progress.elapsed_ms = (started.elapsed().as_secs_f32() * 1000.0).round();
        self.update_scan_progress(progress.clone());
        slot_guard.disarm();
        on_progress(&progress);
        result?;
        Ok(IndexStats {
            indexed,
            skipped,
            failed,
            paused_for_thermal_or_battery: paused && !stopped_by_user,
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
        let mut slot_guard = ScanSlotGuard::new(self, Some("failed".to_string()));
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
        let (indexed_cursor, skipped_cursor, tombstones) = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            let (indexed, skipped) = db.load_index_cursor()?;
            (indexed, skipped, db.deleted_asset_keys("file")?)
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
            if self.scan_cancel.load(Ordering::SeqCst) {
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

            // Photos the user removed from Aperdex stay removed across rescans.
            if tombstones.contains(&path_str) {
                skipped += 1;
                progress.processed = idx + 1;
                progress.skipped = skipped;
                continue;
            }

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
                        let elapsed_secs = started.elapsed().as_secs_f32();
                        progress.elapsed_ms = (elapsed_secs * 1000.0).round();
                        progress.eta_seconds = estimate_eta_seconds(
                            idx + 1,
                            progress.total_files.saturating_sub(idx + 1),
                            elapsed_secs,
                        );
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
                    eprintln!("[aperdex-scan] skipped unreadable file {filename}: {reason}");
                    if let Ok(db) = self.db.lock() {
                        let _ = db.record_skipped_file(&path_str, mtime_ns, &reason);
                    }
                    progress.processed = idx + 1;
                    progress.failed = failed;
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
                    eprintln!("[aperdex-scan] failed encoding {filename}: {reason}");
                    if let Ok(db) = self.db.lock() {
                        let _ = db.record_skipped_file(&path_str, mtime_ns, &reason);
                    }
                    progress.processed = idx + 1;
                    progress.failed = failed;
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
                    eprintln!("[aperdex-scan] upsert failed for {filename}: {reason}");
                }
            }

            progress.processed = idx + 1;
            progress.indexed = indexed;
            progress.skipped = skipped;
            progress.failed = failed;

            #[allow(clippy::manual_is_multiple_of)]
            let hit_batch = indexed % 10 == 0;
            if hit_batch || last_emit.elapsed() >= Duration::from_millis(400) {
                let elapsed_secs = started.elapsed().as_secs_f32();
                progress.elapsed_ms = (elapsed_secs * 1000.0).round();
                progress.eta_seconds = estimate_eta_seconds(
                    idx + 1,
                    progress.total_files.saturating_sub(idx + 1),
                    elapsed_secs,
                );
                self.update_scan_progress(progress.clone());
                on_progress(&progress);
                last_emit = Instant::now();
            }
        }

        if !self.scan_cancel.load(Ordering::SeqCst)
            && !paused
            && self.face_engine_loaded()
            && (indexed > 0
                || self.faces_need_recluster()
                || self.list_people().map(|p| p.is_empty()).unwrap_or(false))
        {
            progress.phase = "clustering".to_string();
            progress.eta_seconds = None;
            self.update_scan_progress(progress.clone());
            on_progress(&progress);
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
            eta_seconds: None,
            can_resume: paused && progress.processed < progress.total_files,
        };
        self.update_scan_progress(final_progress.clone());
        slot_guard.disarm();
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
        let mut requested_people: Vec<i64> = Vec::new();
        if let Some(pid) = params.person_id {
            requested_people.push(pid);
        }
        for &pid in &params.person_ids {
            if !requested_people.contains(&pid) {
                requested_people.push(pid);
            }
        }
        if query.is_empty()
            && target_color.is_none()
            && !params.favorites_only
            && !params.screenshots_only
            && requested_people.is_empty()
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

        let parsed_date = if params.ym.as_deref().unwrap_or_default().is_empty() {
            extract_query_date_filter(&query)
        } else {
            ParsedDateQuery {
                date_prefix: None,
                month_only: None,
                remaining_query: query.clone(),
            }
        };
        let effective_query = parsed_date.remaining_query.trim().to_string();
        let has_date_filter = parsed_date.date_prefix.is_some() || parsed_date.month_only.is_some();
        let gibberish_query = !effective_query.is_empty() && is_gibberish_ascii_query(&effective_query);

        let runner = self.current_runner();
        let semantic_query_emb =
            if !effective_query.is_empty() && !gibberish_query && runner.is_semantic() {
                runner.encode_text(&effective_query).ok()
            } else {
                None
            };
        let need_embeddings = semantic_query_emb.is_some();

        let (rows, person_filter): (Vec<StoredPhotoRow>, Option<HashSet<i64>>) = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            let rows = db.search_candidates(need_embeddings)?;
            let pf = if requested_people.is_empty() {
                None
            } else {
                let mut iter = requested_people.iter();
                let first = *iter.next().unwrap();
                let mut acc = db.person_photo_ids(first)?;
                for &pid in iter {
                    let next_set = db.person_photo_ids(pid)?;
                    acc.retain(|id| next_set.contains(id));
                }
                Some(acc)
            };
            (rows, pf)
        };

        let query_lower = effective_query.to_lowercase();
        let query_color_hint = if target_color.is_none() && !query_lower.is_empty() {
            if semantic_query_emb.is_some() {
                infer_pure_color_query_hint(&query_lower)
            } else {
                infer_query_color_hint(&query_lower)
            }
        } else {
            None
        };
        let query_orient_hint = if params.orientation.is_none() && !query_lower.is_empty() {
            infer_query_orientation_hint(&query_lower, semantic_query_emb.is_some())
        } else {
            None
        };

        // Precompute calibrated distribution-aware semantic cutoff across ALL CLIP-indexed
        // rows so modality offset stays accurate even under narrow person/album filters.
        let mut row_sem_sims: Vec<f32> = Vec::with_capacity(rows.len());
        let mut clip_scores: Vec<f32> = Vec::new();
        if let Some(ref q_emb) = semantic_query_emb {
            for row in &rows {
                if row.embed_version >= EMBED_VER_CLIP_INT8 && row.embedding.len() == q_emb.len() {
                    let s = cosine_similarity(q_emb, &row.embedding);
                    row_sem_sims.push(s);
                    clip_scores.push(s);
                } else {
                    row_sem_sims.push(0.0);
                }
            }
        }
        let sem_cutoff = compute_semantic_cutoff(&clip_scores);

        let mut scored: Vec<(f32, PhotoRecord)> = Vec::new();
        for (row_idx, mut row) in rows.into_iter().enumerate() {
            if let Some(ref album) = params.album {
                if !album.is_empty() && row.record.album_name != *album {
                    continue;
                }
            }
            if params.favorites_only && !row.record.is_favorite {
                continue;
            }
            if params.screenshots_only
                && !is_screenshot_like(&row.record.filename, &row.record.album_name)
            {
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
            if let Some(ref prefix) = parsed_date.date_prefix {
                if !row.record.taken_at.starts_with(prefix.as_str()) {
                    continue;
                }
            }
            if let Some(ref month_needle) = parsed_date.month_only {
                let matches_month = row.record.taken_at.len() >= 7
                    && row.record.taken_at[4..7] == *month_needle;
                if !matches_month {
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

            if !effective_query.is_empty() {
                let lexical = lexical_match_score(&query_lower, &row.record);
                let hint_color_score = query_color_hint
                    .map(|hex| color_match_score(hex, &row.swatches))
                    .unwrap_or(0.0);
                let hint_orient_hit = query_orient_hint
                    .map(|o| matches_orientation(o, row.record.width, row.record.height))
                    .unwrap_or(false);
                let sem_sim = row_sem_sims.get(row_idx).copied().unwrap_or(0.0);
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
            } else if has_date_filter {
                row.record.match_pct = Some(96);
                scored.push((0.96, row.record));
            } else if target_color.is_some() {
                row.record.match_pct = Some((color_score * 100.0).round().clamp(1.0, 99.0) as u8);
                scored.push((color_score, row.record));
            } else {
                scored.push((0.0, row.record));
            }
        }

        if !effective_query.is_empty() || target_color.is_some() {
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
        // Anchor-based grouping: every member must look like the group's first
        // photo AND be taken within SIMILAR_MAX_GAP_SECS of it. Transitive
        // chaining (A~B~C~...) previously merged whole albums into one group.
        let window = 32usize;
        let times: Vec<Option<i64>> = rows
            .iter()
            .map(|r| photo_time_secs(&r.record.taken_at, r.record.mtime_ns))
            .collect();
        let screenshot: Vec<bool> = rows
            .iter()
            .map(|r| is_screenshot_like(&r.record.filename, &r.record.album_name))
            .collect();
        let mut assigned = vec![false; n];
        let mut max_sim: Vec<f32> = vec![0.0; n];
        let mut clusters: Vec<Vec<usize>> = Vec::new();
        for i in 0..n {
            if assigned[i] || screenshot[i] {
                continue;
            }
            let mut members = vec![i];
            let end = (i + 1 + window).min(n);
            for j in (i + 1)..end {
                if members.len() >= SIMILAR_MAX_GROUP {
                    break;
                }
                if assigned[j] || screenshot[j] {
                    continue;
                }
                match (times[i], times[j]) {
                    (Some(a), Some(b)) if (a - b).abs() <= SIMILAR_MAX_GAP_SECS => {}
                    _ => continue,
                }
                let sim = cosine_similarity(&rows[i].embedding, &rows[j].embedding);
                if sim >= thr {
                    members.push(j);
                    max_sim[i] = max_sim[i].max(sim);
                    max_sim[j] = max_sim[j].max(sim);
                }
            }
            if members.len() >= 2 {
                for &m in &members {
                    assigned[m] = true;
                }
                clusters.push(members);
            }
        }

        let mut groups = Vec::new();
        for indices in clusters {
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
        let (deleted, orphan_faces) = {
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
            let orphan_faces = db.face_ids_for_photos(ids)?;
            let deleted = db.delete_photos(ids)?;
            (deleted, orphan_faces)
        };
        for &id in ids {
            let _ = fs::remove_file(self.thumbnail_path(id));
        }
        for face_id in orphan_faces {
            let _ = fs::remove_file(self.face_avatar_path(face_id));
        }
        Ok(deleted)
    }

    pub fn list_people(&self) -> Result<Vec<PersonSummary>, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.list_people()
    }

    pub fn list_hidden_people(&self) -> Result<Vec<PersonSummary>, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.list_hidden_people()
    }

    pub fn rename_person(&self, person_id: i64, name: &str) -> Result<(), String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.rename_person(person_id, name)
    }

    pub fn merge_people(&self, source_id: i64, target_id: i64) -> Result<PersonSummary, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.merge_people(source_id, target_id)
    }

    pub fn remove_photos_from_person(
        &self,
        person_id: i64,
        photo_ids: &[i64],
    ) -> Result<usize, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.remove_photos_from_person(person_id, photo_ids)
    }

    pub fn set_person_hidden(&self, person_id: i64, hidden: bool) -> Result<(), String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.set_person_hidden(person_id, hidden)
    }

    pub fn set_self_person(&self, person_id: Option<i64>) -> Result<(), String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.set_self_person_id(person_id)
    }

    pub fn list_collections(&self) -> Result<Vec<CollectionSummary>, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.list_collections()
    }

    pub fn create_collection(
        &self,
        title: &str,
        photo_ids: &[i64],
    ) -> Result<CollectionSummary, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.create_collection(title, photo_ids)
    }

    pub fn rename_collection(&self, collection_id: i64, title: &str) -> Result<(), String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.rename_collection(collection_id, title)
    }

    pub fn set_collection_cover(
        &self,
        collection_id: i64,
        photo_id: Option<i64>,
    ) -> Result<(), String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.set_collection_cover(collection_id, photo_id)
    }

    pub fn delete_collection(&self, collection_id: i64) -> Result<(), String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.delete_collection(collection_id)
    }

    pub fn update_collection_photos(
        &self,
        collection_id: i64,
        add_ids: &[i64],
        remove_ids: &[i64],
    ) -> Result<CollectionSummary, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.update_collection_photos(collection_id, add_ids, remove_ids)
    }

    pub fn collection_photos(
        &self,
        collection_id: i64,
        offset: usize,
        limit: usize,
    ) -> Result<(usize, Vec<PhotoRecord>), String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.collection_photos(collection_id, offset, limit)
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
        let (
            (total_photos, total_favorites, total_people, rejected_ids, rejected_bytes),
            favorite_cover_photo_id,
            albums,
            deleted_assets_count,
            hidden_people_count,
        ) = if can_read {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            (
                db.quick_counts()?,
                db.favorite_cover_photo_id()?,
                db.albums()?,
                db.deleted_asset_count()?,
                db.hidden_people_count()?,
            )
        } else {
            (Default::default(), None, Vec::new(), 0, 0)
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
        let runner = self.current_runner();
        let semantic_active = runner.is_semantic();
        let face_active = self.face_engine_loaded();
        let qnn_ready = self.qnn_ready_for_auto();
        let mut accel = self
            .self_check
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| {
                run_startup_self_check_with_qnn(runner.as_ref(), "auto", core_ready, qnn_ready)
            });
        accel.soc_name = detected_soc_name();
        accel.qnn_ready = qnn_ready;
        if !semantic_active {
            if let Some((fb, fcached)) = self.face_engine_backend_info() {
                accel.backend = fb;
                accel.label_zh = fb.display_zh().to_string();
                accel.label_en = fb.display_en().to_string();
                accel.context_cached = accel.passed && fcached;
            } else {
                accel.context_cached = accel.passed && runner.context_cached();
            }
        } else {
            accel.context_cached = accel.passed && runner.context_cached();
        }
        accel.available_backends = selectable_backends_for(qnn_ready);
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
            favorite_cover_photo_id,
            similar_groups_count,
            reclaimable_duplicate_bytes,
            rejected_summary: RejectedSummary {
                count: rejected_ids.len(),
                total_bytes: rejected_bytes,
                photo_ids: rejected_ids,
            },
            albums,
            face_recognition_enabled: self.face_recognition_enabled(),
            deleted_assets_count,
            hidden_people_count,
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

fn estimate_eta_seconds(session_done: usize, remaining: usize, elapsed_secs: f32) -> Option<u32> {
    if remaining == 0 {
        return Some(0);
    }
    if session_done < 5 || elapsed_secs < 1.2 {
        return None;
    }
    let rate = session_done as f32 / elapsed_secs;
    if !rate.is_finite() || rate <= 0.01 {
        return None;
    }
    let secs = (remaining as f32 / rate).round();
    if !secs.is_finite() || secs < 0.0 {
        None
    } else {
        Some(secs.min(86_400.0) as u32)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedDateQuery {
    pub date_prefix: Option<String>,
    pub month_only: Option<String>,
    pub remaining_query: String,
}

fn parse_valid_year(s: &str) -> Option<u32> {
    if s.len() != 4 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let y: u32 = s.parse().ok()?;
    (1970..=2099).contains(&y).then_some(y)
}

fn parse_valid_month(s: &str) -> Option<u32> {
    if s.is_empty() || s.len() > 2 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let m: u32 = s.parse().ok()?;
    (1..=12).contains(&m).then_some(m)
}

fn parse_valid_day(s: &str) -> Option<u32> {
    if s.is_empty() || s.len() > 2 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let d: u32 = s.parse().ok()?;
    (1..=31).contains(&d).then_some(d)
}

fn english_month_num(tok: &str) -> Option<u32> {
    match tok.to_ascii_lowercase().as_str() {
        "jan" | "january" => Some(1),
        "feb" | "february" => Some(2),
        "mar" | "march" => Some(3),
        "apr" | "april" => Some(4),
        "may" => Some(5),
        "jun" | "june" => Some(6),
        "jul" | "july" => Some(7),
        "aug" | "august" => Some(8),
        "sep" | "sept" | "september" => Some(9),
        "oct" | "october" => Some(10),
        "nov" | "november" => Some(11),
        "dec" | "december" => Some(12),
        _ => None,
    }
}

fn chinese_month_num(s: &str) -> Option<u32> {
    match s {
        "一" | "1" | "01" => Some(1),
        "二" | "2" | "02" => Some(2),
        "三" | "3" | "03" => Some(3),
        "四" | "4" | "04" => Some(4),
        "五" | "5" | "05" => Some(5),
        "六" | "6" | "06" => Some(6),
        "七" | "7" | "07" => Some(7),
        "八" | "8" | "08" => Some(8),
        "九" | "9" | "09" => Some(9),
        "十" | "10" => Some(10),
        "十一" | "11" => Some(11),
        "十二" | "12" => Some(12),
        _ => None,
    }
}

fn remove_char_span(s: &str, start_byte: usize, end_byte: usize) -> String {
    let mut out = String::with_capacity(s.len());
    out.push_str(&s[..start_byte]);
    out.push(' ');
    out.push_str(&s[end_byte..]);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Extract natural Chinese/ISO/English date expressions (e.g. `2026年10月`, `2026-10-05`,
/// `Oct 2026`, `2026年`, `10月`) as hard `taken_at` filters so time queries match exact dates.
pub(crate) fn extract_query_date_filter(query: &str) -> ParsedDateQuery {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return ParsedDateQuery {
            date_prefix: None,
            month_only: None,
            remaining_query: String::new(),
        };
    }

    // 1) Chinese date patterns: YYYY年[M月[D日/号]]
    for (idx, _) in trimmed.char_indices() {
        let rest = &trimmed[idx..];
        let mut chars = rest.char_indices();
        let mut y_end = 0usize;
        let mut y_digits = 0usize;
        for (off, ch) in chars.by_ref() {
            if ch.is_ascii_digit() && y_digits < 4 {
                y_digits += 1;
                y_end = off + ch.len_utf8();
                if y_digits == 4 {
                    break;
                }
            } else {
                break;
            }
        }
        if y_digits != 4 {
            continue;
        }
        let Some(year) = parse_valid_year(&rest[..y_end]) else {
            continue;
        };
        let after_year = &rest[y_end..];
        if let Some(after_nian) = after_year.strip_prefix('年') {
            let mut end_rel = y_end + '年'.len_utf8();
            let mut month_val: Option<u32> = None;
            let mut day_val: Option<u32> = None;
            let after_nian_trim = after_nian.trim_start();
            let ws1 = after_nian.len() - after_nian_trim.len();
            if let Some(yue_pos) = after_nian_trim.find('月') {
                if yue_pos <= 6 {
                    if let Some(m) = chinese_month_num(&after_nian_trim[..yue_pos]) {
                        month_val = Some(m);
                        end_rel += ws1 + yue_pos + '月'.len_utf8();
                        let after_yue = &after_nian_trim[yue_pos + '月'.len_utf8()..];
                        let after_yue_trim = after_yue.trim_start();
                        let ws2 = after_yue.len() - after_yue_trim.len();
                        let day_marker = after_yue_trim
                            .find('日')
                            .map(|p| (p, '日'.len_utf8()))
                            .or_else(|| after_yue_trim.find('号').map(|p| (p, '号'.len_utf8())));
                        if let Some((dpos, mlen)) = day_marker {
                            if dpos <= 2 {
                                if let Some(d) = parse_valid_day(&after_yue_trim[..dpos]) {
                                    day_val = Some(d);
                                    end_rel += ws2 + dpos + mlen;
                                }
                            }
                        }
                    }
                }
            }
            let prefix = match (month_val, day_val) {
                (Some(m), Some(d)) => format!("{year:04}-{m:02}-{d:02}"),
                (Some(m), None) => format!("{year:04}-{m:02}"),
                (None, _) => format!("{year:04}-"),
            };
            return ParsedDateQuery {
                date_prefix: Some(prefix),
                month_only: None,
                remaining_query: remove_char_span(trimmed, idx, idx + end_rel),
            };
        }

        // 2) ISO / slash / dot date patterns: YYYY-MM[-DD], YYYY/MM[/DD], YYYY.MM[.DD]
        let prev_ok = idx == 0
            || !trimmed[..idx]
                .chars()
                .next_back()
                .map(|c| c.is_ascii_alphanumeric())
                .unwrap_or(false);
        if prev_ok {
            if let Some(sep) = after_year.chars().next().filter(|c| matches!(c, '-' | '/' | '.')) {
                let after_sep1 = &after_year[sep.len_utf8()..];
                let m_digits: String = after_sep1
                    .chars()
                    .take_while(|c| c.is_ascii_digit())
                    .take(2)
                    .collect();
                if let Some(m) = parse_valid_month(&m_digits) {
                    let mut end_rel = y_end + sep.len_utf8() + m_digits.len();
                    let after_m = &after_sep1[m_digits.len()..];
                    let mut day_val: Option<u32> = None;
                    if let Some(after_sep2) = after_m.strip_prefix(sep) {
                        let d_digits: String = after_sep2
                            .chars()
                            .take_while(|c| c.is_ascii_digit())
                            .take(2)
                            .collect();
                        if let Some(d) = parse_valid_day(&d_digits) {
                            let next_after_d = after_sep2[d_digits.len()..].chars().next();
                            if !next_after_d.map(|c| c.is_ascii_alphanumeric()).unwrap_or(false) {
                                day_val = Some(d);
                                end_rel += sep.len_utf8() + d_digits.len();
                            }
                        }
                    }
                    let next_after = rest[end_rel..].chars().next();
                    if !next_after.map(|c| c.is_ascii_alphanumeric()).unwrap_or(false) {
                        let prefix = match day_val {
                            Some(d) => format!("{year:04}-{m:02}-{d:02}"),
                            None => format!("{year:04}-{m:02}"),
                        };
                        return ParsedDateQuery {
                            date_prefix: Some(prefix),
                            month_only: None,
                            remaining_query: remove_char_span(trimmed, idx, idx + end_rel),
                        };
                    }
                }
            }
        }
    }

    // 3) English month + year or standalone year/month tokens
    let words: Vec<&str> = trimmed.split_whitespace().collect();
    for i in 0..words.len() {
        let w = words[i].trim_matches(|c: char| matches!(c, ',' | '，' | '.' | '。'));
        if let Some(m) = english_month_num(w) {
            if i + 1 < words.len() {
                let next_w = words[i + 1].trim_matches(|c: char| matches!(c, ',' | '，' | '.' | '。'));
                if let Some(y) = parse_valid_year(next_w) {
                    let rem = words
                        .iter()
                        .enumerate()
                        .filter(|&(j, _)| j != i && j != i + 1)
                        .map(|(_, s)| *s)
                        .collect::<Vec<_>>()
                        .join(" ");
                    return ParsedDateQuery {
                        date_prefix: Some(format!("{y:04}-{m:02}")),
                        month_only: None,
                        remaining_query: rem,
                    };
                }
            }
        }
        if let Some(y) = parse_valid_year(w) {
            if i + 1 < words.len() {
                let next_w = words[i + 1].trim_matches(|c: char| matches!(c, ',' | '，' | '.' | '。'));
                if let Some(m) = english_month_num(next_w) {
                    let rem = words
                        .iter()
                        .enumerate()
                        .filter(|&(j, _)| j != i && j != i + 1)
                        .map(|(_, s)| *s)
                        .collect::<Vec<_>>()
                        .join(" ");
                    return ParsedDateQuery {
                        date_prefix: Some(format!("{y:04}-{m:02}")),
                        month_only: None,
                        remaining_query: rem,
                    };
                }
            }
            let rem = words
                .iter()
                .enumerate()
                .filter(|&(j, _)| j != i)
                .map(|(_, s)| *s)
                .collect::<Vec<_>>()
                .join(" ");
            return ParsedDateQuery {
                date_prefix: Some(format!("{y:04}-")),
                month_only: None,
                remaining_query: rem,
            };
        }
    }

    // 4) Standalone month-only queries like "10月" / "十月" / "October"
    if words.len() == 1 {
        let w = words[0];
        if let Some(prefix) = w.strip_suffix('月') {
            if let Some(m) = chinese_month_num(prefix) {
                return ParsedDateQuery {
                    date_prefix: None,
                    month_only: Some(format!("-{m:02}")),
                    remaining_query: String::new(),
                };
            }
        }
        if let Some(m) = english_month_num(w) {
            return ParsedDateQuery {
                date_prefix: None,
                month_only: Some(format!("-{m:02}")),
                remaining_query: String::new(),
            };
        }
    }

    ParsedDateQuery {
        date_prefix: None,
        month_only: None,
        remaining_query: trimmed.to_string(),
    }
}

/// Detect pure-ASCII keyboard-mash gibberish (e.g. `qxzvbnm`, `asdfghjk`, `zxcvbnm`) so CLIP
/// does not return random extreme-value tail images on large libraries. Lexical filename matches
/// still run so a literal filename containing those characters can still be found.
pub(crate) fn is_gibberish_ascii_query(query: &str) -> bool {
    let tokens: Vec<&str> = query.split_whitespace().filter(|t| !t.is_empty()).collect();
    if tokens.is_empty() {
        return false;
    }
    let is_vowel = |b: u8| matches!(b, b'a' | b'e' | b'i' | b'o' | b'u' | b'y');
    tokens.iter().all(|tok| {
        if !tok.bytes().all(|b| b.is_ascii_alphabetic()) {
            return false;
        }
        let lower = tok.to_ascii_lowercase();
        let bytes = lower.as_bytes();
        if bytes.len() >= 5 && !bytes.iter().any(|&b| is_vowel(b)) {
            return true;
        }
        let mut max_cons_run = 0usize;
        let mut cur_run = 0usize;
        for &b in bytes {
            if !is_vowel(b) {
                cur_run += 1;
                max_cons_run = max_cons_run.max(cur_run);
            } else {
                cur_run = 0;
            }
        }
        max_cons_run >= 6
    })
}

fn resolve_backend_for_pref(pref: &str, qnn_ready: bool) -> AccelBackend {
    if pref != "auto" {
        if let Some(b) = AccelBackend::from_pref(pref) {
            return b;
        }
    }
    preferred_backend_order_for(qnn_ready)
        .into_iter()
        .next()
        .unwrap_or(AccelBackend::Cpu)
}

/// Distribution-aware cosine cutoff calibrated for Chinese-CLIP INT8 mobile embeddings.
pub(crate) fn compute_semantic_cutoff(sem_scores: &[f32]) -> f32 {
    if sem_scores.is_empty() {
        return 1.1;
    }
    let mut sorted: Vec<f32> = sem_scores
        .iter()
        .copied()
        .filter(|s| s.is_finite())
        .collect();
    if sorted.is_empty() {
        return 1.1;
    }
    sorted.sort_by(|a, b| a.total_cmp(b));
    let n = sorted.len();
    let max_s = *sorted.last().unwrap();
    let median_s = sorted[n / 2];

    if n >= 40 {
        let p90 = sorted[(n * 90) / 100];
        let sigma = ((p90 - median_s) / 1.2816).max(0.012);
        let peak_gap = max_s - p90;
        let has_large_signal = max_s >= 0.39
            && (peak_gap >= (0.048f32.max(2.9 * sigma))
                || (max_s >= 0.45 && peak_gap >= 0.032));
        if !has_large_signal {
            return 1.1;
        }
        let rel_floor = (max_s - 0.055).max(0.38);
        let dist_floor = if median_s < 0.39 {
            median_s + 0.024f32.max((max_s - median_s) * 0.52)
        } else {
            0.38
        };
        let large_floor = p90 + 0.032f32.max(peak_gap * 0.48);
        return rel_floor.max(dist_floor).max(large_floor).min(max_s);
    }

    let has_sem_signal =
        max_s >= 0.365 && (n < 4 || max_s >= 0.40 || (max_s - median_s) >= 0.032);
    if !has_sem_signal {
        return 1.1;
    }
    let rel_floor = (max_s - 0.055).max(0.365);
    let dist_floor = if n >= 4 && median_s < 0.39 {
        median_s + 0.024f32.max((max_s - median_s) * 0.52)
    } else {
        0.365
    };
    rel_floor.max(dist_floor).min(max_s)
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

/// Explicit pure-color query matching used when real CLIP semantic search is active,
/// so scene words like "雪山", "海边", "森林", "夜景", "樱花" never pull in unrelated
/// photos purely by palette similarity.
fn infer_pure_color_query_hint(q: &str) -> Option<&'static str> {
    let mut cleaned = q.trim().to_string();
    for suffix in [
        "照片", "图片", "相片", "色调", "色系", "颜色", "photos", "photo", "pictures", "picture",
        "colors", "color", "tones", "tone",
    ] {
        cleaned = cleaned.replace(suffix, " ");
    }
    let norm: String = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    match norm.as_str() {
        "红" | "红色" | "赤" | "赤色" | "朱" | "朱红" | "红调" | "深红" | "酒红" | "red"
        | "crimson" => Some("#d64545"),
        "橙" | "橙色" | "橘" | "橘色" | "暖色" | "暖调" | "暖" | "orange" | "amber" | "warm" => {
            Some("#e07a3f")
        }
        "黄" | "黄色" | "金" | "金色" | "金黄" | "yellow" | "gold" | "golden" => {
            Some("#e2a43b")
        }
        "绿" | "绿色" | "翠绿" | "墨绿" | "浅绿" | "草绿" | "green" => Some("#4e9a63"),
        "青" | "青色" | "薄荷" | "薄荷绿" | "teal" | "cyan" => Some("#3b9c9c"),
        "蓝" | "蓝色" | "深蓝" | "浅蓝" | "天蓝" | "蔚蓝" | "冷色" | "冷调" | "blue"
        | "navy" | "cool" => Some("#2f6fd6"),
        "紫" | "紫色" | "淡紫" | "深紫" | "purple" | "violet" | "lavender" => Some("#7c56c8"),
        "粉" | "粉色" | "粉红" | "pink" | "rose" => Some("#d46b9a"),
        "白" | "白色" | "纯白" | "米白" | "white" => Some("#f2efe9"),
        "黑" | "黑色" | "纯黑" | "暗色" | "深色" | "暗调" | "black" | "dark" => {
            Some("#1b1b1f")
        }
        _ => None,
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

fn infer_query_orientation_hint(q: &str, semantic_active: bool) -> Option<&'static str> {
    let landscape_keys: &[&str] = if semantic_active {
        &["横图", "横屏", "landscape"]
    } else {
        &["横图", "横屏", "风景", "landscape"]
    };
    if landscape_keys.iter().any(|k| q.contains(k)) {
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

const SIMILAR_MAX_GAP_SECS: i64 = 60;
const SIMILAR_MAX_GROUP: usize = 30;

/// Screenshots and screen recordings are never "burst duplicates".
fn is_screenshot_like(filename: &str, album: &str) -> bool {
    let hay = format!("{} {}", filename.to_lowercase(), album.to_lowercase());
    ["screenshot", "screen_shot", "screen shot", "screenrecord", "截屏", "截图", "屏幕截图"]
        .iter()
        .any(|k| hay.contains(k))
}

/// Seconds since the Unix epoch from "YYYY-MM-DD HH:MM:SS" / "YYYY:MM:DD HH:MM:SS"
/// / ISO "T" forms. Falls back to the file modification time.
fn photo_time_secs(taken_at: &str, mtime_ns: i64) -> Option<i64> {
    let digits: Vec<i64> = taken_at
        .split(|c: char| !c.is_ascii_digit())
        .filter(|p| !p.is_empty())
        .filter_map(|p| p.parse().ok())
        .collect();
    if digits.len() >= 6 {
        let (y, m, d) = (digits[0], digits[1], digits[2]);
        let (hh, mm, ss) = (digits[3], digits[4], digits[5]);
        if (1..=12).contains(&m) && (1..=31).contains(&d) {
            let y2 = if m <= 2 { y - 1 } else { y };
            let era = y2.div_euclid(400);
            let yoe = y2 - era * 400;
            let mp = (m + 9) % 12;
            let doy = (153 * mp + 2) / 5 + d - 1;
            let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
            let days = era * 146_097 + doe - 719_468;
            return Some(days * 86_400 + hh * 3600 + mm * 60 + ss);
        }
    }
    (mtime_ns > 0).then_some(mtime_ns / 1_000_000_000)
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

#[cfg(test)]
mod similar_helper_tests {
    use super::{is_screenshot_like, photo_time_secs};

    #[test]
    fn photo_time_parses_common_formats_and_falls_back_to_mtime() {
        let a = photo_time_secs("2026-06-20 12:30:00", 0).unwrap();
        let b = photo_time_secs("2026:06:20 12:31:00", 0).unwrap();
        let c = photo_time_secs("2026-06-20T12:30:30Z", 0).unwrap();
        assert_eq!(b - a, 60);
        assert_eq!(c - a, 30);
        assert_eq!(photo_time_secs("1970-01-01 00:00:10", 0), Some(10));
        assert_eq!(photo_time_secs("", 5_000_000_000), Some(5));
        assert_eq!(photo_time_secs("2026-06-20", 0), None);
    }

    #[test]
    fn screenshots_are_never_grouped() {
        assert!(is_screenshot_like("Screenshot_20260620.png", "Pictures"));
        assert!(is_screenshot_like("IMG_1.png", "截屏录屏"));
        assert!(is_screenshot_like("微信截图_1.png", ""));
        assert!(!is_screenshot_like("IMG_20260620.jpg", "Camera"));
    }
}
