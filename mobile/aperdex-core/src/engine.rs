use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, UNIX_EPOCH};

use crate::color::{color_match_score, extract_palette, normalize_hex, serialize_palette};
use crate::db::{MobileDb, StoredPhotoRow};
use crate::inference::{
    cosine_similarity, evaluate_throttle, preferred_backend_order, run_startup_self_check,
    LightweightVisionTextRunner, ThrottleDecision, VisionTextRunner,
};
use crate::packs::{check_mobile_update, PackManager};
use crate::preprocess::{decode_photo, is_supported_photo, write_thumbnail};
use crate::types::{
    AccelBackend, CullUpdate, DeviceState, IndexStats, LibraryStatus, MobilePackSpec,
    PersonSummary, PhotoRecord, RejectedSummary, SearchParams, SearchResponse, SelfCheckReport,
    SimilarGroup, TimelineMonth, UpdateCheckInfo,
};

pub const MOBILE_CORE_VERSION: &str = env!("CARGO_PKG_VERSION");

pub struct MobileLibrary {
    data_dir: PathBuf,
    thumbs_dir: PathBuf,
    models_dir: PathBuf,
    db: Mutex<MobileDb>,
    runner: Mutex<Arc<dyn VisionTextRunner>>,
    accel_pref: Mutex<String>,
    packs: PackManager,
    device_state: Mutex<DeviceState>,
    self_check: Mutex<SelfCheckReport>,
}

impl MobileLibrary {
    pub fn open(data_dir: &Path, models_dir: Option<&Path>) -> Result<Self, String> {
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
        let tokenizer_path = models_dir.join("tokenizer.json");
        let tokenizer_opt = tokenizer_path.is_file().then_some(tokenizer_path.as_path());
        let runner: Arc<dyn VisionTextRunner> =
            Arc::new(LightweightVisionTextRunner::new(chosen_backend, tokenizer_opt));
        let report =
            run_startup_self_check(runner.as_ref(), &saved_pref, packs.is_installed("mobile_core"));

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
            accel_pref: Mutex::new(saved_pref),
            packs,
            device_state: Mutex::new(initial_device),
            self_check: Mutex::new(report),
        })
    }

    fn current_runner(&self) -> Arc<dyn VisionTextRunner> {
        self.runner
            .lock()
            .map(|g| Arc::clone(&g))
            .unwrap_or_else(|_| Arc::new(LightweightVisionTextRunner::new(AccelBackend::Cpu, None)))
    }

    fn rebuild_runner(&self, pref: &str) -> Arc<dyn VisionTextRunner> {
        let backend = resolve_backend_for_pref(pref);
        let tokenizer_path = self.models_dir.join("tokenizer.json");
        let tok_opt = tokenizer_path.is_file().then_some(tokenizer_path.as_path());
        let new_runner: Arc<dyn VisionTextRunner> =
            Arc::new(LightweightVisionTextRunner::new(backend, tok_opt));
        if let Ok(mut guard) = self.runner.lock() {
            *guard = Arc::clone(&new_runner);
        }
        new_runner
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn thumbnail_path(&self, photo_id: i64) -> PathBuf {
        self.thumbs_dir.join(format!("{photo_id}.jpg"))
    }

    pub fn get_photo_path(&self, photo_id: i64) -> Result<Option<String>, String> {
        let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
        db.get_photo_path(photo_id)
    }

    pub fn run_self_check(&self) -> Result<SelfCheckReport, String> {
        let pref = self
            .accel_pref
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "auto".to_string());
        let runner = self.rebuild_runner(&pref);
        let report =
            run_startup_self_check(runner.as_ref(), &pref, self.packs.is_installed("mobile_core"));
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

    /// Recursively index photos under `root`, honoring thermal & battery throttle rules.
    pub fn index_directory(&self, root: &Path) -> Result<IndexStats, String> {
        let started = Instant::now();
        if !root.exists() {
            return Err(format!("directory does not exist: {}", root.display()));
        }

        let mut files = Vec::new();
        collect_photo_files(root, &mut files);
        files.sort();

        let mut indexed = 0usize;
        let mut skipped = 0usize;
        let mut paused = false;

        for path in files {
            let state = self.device_state();
            match evaluate_throttle(&state) {
                ThrottleDecision::Pause { .. } => {
                    paused = true;
                    break;
                }
                ThrottleDecision::RunThrottled { sleep_ms } => {
                    thread::sleep(Duration::from_millis(sleep_ms.min(20)));
                }
                ThrottleDecision::RunFast => {}
            }

            let Ok(meta) = fs::metadata(&path) else {
                skipped += 1;
                continue;
            };
            let size_bytes = meta.len() as i64;
            let mtime_ns = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos() as i64)
                .unwrap_or(0);
            let path_str = path.to_string_lossy().to_string();

            {
                let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
                if let Ok(Some((existing_id, prev_mtime))) = db.existing_photo_mtime(&path_str) {
                    if prev_mtime == mtime_ns && self.thumbnail_path(existing_id).is_file() {
                        skipped += 1;
                        continue;
                    }
                }
            }

            let Ok(decoded) = decode_photo(&path) else {
                skipped += 1;
                continue;
            };

            let runner = self.current_runner();
            let Ok(embedding) = runner.encode_image(&decoded.image) else {
                skipped += 1;
                continue;
            };

            let swatches = extract_palette(&decoded.image, 5);
            let palette_json = serialize_palette(&swatches);

            let filename = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("photo")
                .to_string();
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

            let photo_id = {
                let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
                db.upsert_photo(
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
                    &palette_json,
                    &decoded.exif,
                )?
            };

            let _ = write_thumbnail(&decoded.image, &self.thumbnail_path(photo_id));
            indexed += 1;
        }

        Ok(IndexStats {
            indexed,
            skipped,
            paused_for_thermal_or_battery: paused,
            elapsed_ms: (started.elapsed().as_secs_f32() * 1000.0 * 10.0).round() / 10.0,
        })
    }

    pub fn search(&self, params: &SearchParams) -> Result<SearchResponse, String> {
        let started = Instant::now();
        let (rows, person_filter): (Vec<StoredPhotoRow>, Option<HashSet<i64>>) = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            let rows = db.load_all_photos()?;
            let pf = match params.person_id {
                Some(pid) => Some(db.person_photo_ids(pid)?),
                None => None,
            };
            (rows, pf)
        };

        let query = params.q.trim().to_string();
        let query_lower = query.to_lowercase();
        let runner = self.current_runner();
        let query_vec = if !query.is_empty() {
            runner.encode_text(&query).ok()
        } else {
            None
        };
        let target_color = params.color.as_deref().and_then(normalize_hex);
        let limit = if params.limit == 0 {
            60
        } else {
            params.limit.min(300)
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
                let w = row.record.width;
                let h = row.record.height;
                match orient.as_str() {
                    "landscape" if w <= h => continue,
                    "portrait" if h <= w => continue,
                    "square" if w == 0 || (w as f32 - h as f32).abs() / (w.max(h) as f32) > 0.12 => {
                        continue;
                    }
                    _ => {}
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
                if color_score <= 0.05 {
                    continue;
                }
            }

            if !query.is_empty() {
                let lexical = lexical_match_score(&query_lower, &row.record);
                let semantic = query_vec
                    .as_ref()
                    .map(|qv| ((cosine_similarity(qv, &row.embedding) + 1.0) * 0.5).clamp(0.0, 1.0))
                    .unwrap_or(0.0);
                let combined = if lexical > 0.0 {
                    (0.58 + lexical * 0.34 + semantic * 0.08 + color_score * 0.12).min(0.99)
                } else {
                    (semantic * 0.85 + color_score * 0.15).min(0.96)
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
        let has_more = params.offset + limit < total_in_scope;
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

    /// Cluster near-duplicate & burst photos by visual embedding cosine similarity,
    /// picking the sharpest frame as `best_photo_id` and calculating exact reclaimable bytes.
    pub fn similar_groups(&self, threshold: f32) -> Result<Vec<SimilarGroup>, String> {
        let rows = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            db.load_all_photos()?
        };
        let n = rows.len();
        if n < 2 {
            return Ok(Vec::new());
        }

        let thr = threshold.clamp(0.75, 0.995);
        let mut parent: Vec<usize> = (0..n).collect();
        let mut max_sim: Vec<f32> = vec![0.0; n];

        for i in 0..n {
            for j in (i + 1)..n {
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
            let mut photos: Vec<PhotoRecord> =
                indices.iter().map(|&idx| rows[idx].record.clone()).collect();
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
                if let Ok(Some(path)) = db.get_photo_path(id) {
                    let _ = fs::remove_file(path);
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

    pub fn status(&self) -> Result<LibraryStatus, String> {
        let (rows, people, albums) = {
            let db = self.db.lock().map_err(|_| "db mutex poisoned")?;
            (db.load_all_photos()?, db.list_people()?, db.albums()?)
        };
        let total_photos = rows.len();
        let total_favorites = rows.iter().filter(|r| r.record.is_favorite).count();
        let rejected_ids: Vec<i64> = rows
            .iter()
            .filter(|r| r.record.rejected)
            .map(|r| r.record.id)
            .collect();
        let rejected_bytes: i64 = rows
            .iter()
            .filter(|r| r.record.rejected)
            .map(|r| r.record.size_bytes)
            .sum();

        let groups = self.similar_groups(0.93).unwrap_or_default();
        let reclaimable_duplicate_bytes: i64 = groups.iter().map(|g| g.reclaimable_bytes).sum();

        let core_ready = self.packs.is_installed("mobile_core");
        let mut accel = self
            .self_check
            .lock()
            .map(|g| g.clone())
            .unwrap_or_else(|_| {
                let runner = self.current_runner();
                run_startup_self_check(runner.as_ref(), "auto", core_ready)
            });
        accel.runtime_mode_zh = if core_ready {
            "完整双语词库已就绪 · 离线运行中".to_string()
        } else {
            "轻量离线引擎运行中（可下载核心词库增强搜图）".to_string()
        };
        accel.runtime_mode_en = if core_ready {
            "Full bilingual search ready · Offline".to_string()
        } else {
            "Lightweight offline engine active".to_string()
        };

        Ok(LibraryStatus {
            version: MOBILE_CORE_VERSION.to_string(),
            total_photos,
            total_people: people.len(),
            total_favorites,
            similar_groups_count: groups.len(),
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

fn collect_photo_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if !name.starts_with('.') {
                collect_photo_files(&path, out);
            }
        } else if is_supported_photo(&path) {
            out.push(path);
        }
    }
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
    // Civil date conversion from Unix timestamp (Howard Hinnant's algorithm)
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
