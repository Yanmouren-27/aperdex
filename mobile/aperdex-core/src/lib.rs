pub mod color;
pub mod db;
pub mod engine;
pub mod face;
pub mod ffi;
pub mod inference;
pub mod packs;
pub mod preprocess;
pub mod tokenizer;
pub mod types;

pub use engine::MobileLibrary;
pub use types::{
    AccelBackend, AssetIndexOutcome, BackendOption, CullUpdate, DeviceState, IndexStats,
    LibraryStatus, MobilePackSpec, PersonSummary, PhotoAsset, PhotoAssetPage,
    PhotoPermissionStatus, PhotoRecord, PhotoSource, ScanProgress, SearchParams, SearchResponse,
    SelfCheckReport, SimilarGroup, ThermalState, TimelineMonth, UpdateCheckInfo,
};

#[cfg(test)]
mod tests {
    use std::ffi::{CStr, CString};
    use std::path::Path;

    use image::{DynamicImage, Rgb, RgbImage};
    use tempfile::tempdir;

    use crate::color::{color_match_score, extract_palette};
    use crate::engine::MobileLibrary;
    use crate::ffi::{
        aperdex_close, aperdex_cull_json, aperdex_free_string, aperdex_index_dir, aperdex_open,
        aperdex_run_self_check_json, aperdex_search_json, aperdex_set_device_state_json,
        aperdex_similar_groups_json, aperdex_status_json,
    };
    use crate::inference::{evaluate_throttle, ThrottleDecision};
    use crate::preprocess::{compute_sharpness, preprocess_clip_tensor};
    use crate::tokenizer::WordPieceTokenizer;
    use crate::types::{
        AssetIndexOutcome, CullUpdate, DeviceState, ExifMeta, PhotoAsset, PhotoAssetPage,
        PhotoPermissionStatus, PhotoSource, SearchParams, ThermalState, MAX_TEXT_LEN, VISION_EDGE,
    };

    fn make_solid_photo(path: &Path, r: u8, g: u8, b: u8, w: u32, h: u32, striped: bool) {
        let mut img = RgbImage::new(w, h);
        for y in 0..h {
            for x in 0..w {
                let delta = if striped && (x + y) % 4 == 0 { 45 } else { 0 };
                img.put_pixel(
                    x,
                    y,
                    Rgb([
                        r.saturating_add(delta),
                        g.saturating_add(delta),
                        b.saturating_add(delta),
                    ]),
                );
            }
        }
        DynamicImage::ImageRgb8(img).save(path).unwrap();
    }

    struct MemoryPhotoSource {
        asset: PhotoAsset,
        bytes: Vec<u8>,
        visible: bool,
        reads: std::sync::atomic::AtomicUsize,
        permission: std::sync::Mutex<PhotoPermissionStatus>,
        enumeration_error: bool,
    }

    impl PhotoSource for MemoryPhotoSource {
        fn source_kind(&self) -> &'static str {
            "test_photos"
        }
        fn authorization_status(&self) -> Result<PhotoPermissionStatus, String> {
            Ok(*self.permission.lock().unwrap())
        }
        fn request_authorization(&self) -> Result<PhotoPermissionStatus, String> {
            Ok(PhotoPermissionStatus::Authorized)
        }
        fn list_assets(
            &self,
            cursor: Option<&str>,
            _limit: usize,
        ) -> Result<PhotoAssetPage, String> {
            if self.enumeration_error {
                return Err("MediaStore offline".into());
            }
            if cursor.is_some() {
                return Ok(PhotoAssetPage {
                    assets: vec![],
                    next_cursor: None,
                });
            }
            if !self.visible {
                return Ok(PhotoAssetPage {
                    assets: vec![],
                    next_cursor: None,
                });
            }
            Ok(PhotoAssetPage {
                assets: vec![self.asset.clone()],
                next_cursor: None,
            })
        }
        fn read_analysis_image(&self, asset_key: &str, _max_edge: u32) -> Result<Vec<u8>, String> {
            if asset_key != self.asset.asset_key {
                return Err("unknown test asset".into());
            }
            self.reads
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(self.bytes.clone())
        }
        fn read_thumbnail(&self, asset_key: &str, _max_edge: u32) -> Result<Vec<u8>, String> {
            self.read_analysis_image(asset_key, _max_edge)
        }
        fn read_full_image(&self, asset_key: &str) -> Result<Vec<u8>, String> {
            self.read_analysis_image(asset_key, 0)
        }
        fn delete_asset(&self, _asset_key: &str) -> Result<(), String> {
            Ok(())
        }
    }

    fn make_memory_photo_source(tmp: &Path) -> MemoryPhotoSource {
        let photo_path = tmp.join("provider-sunset.jpg");
        make_solid_photo(&photo_path, 225, 110, 45, 160, 100, false);
        MemoryPhotoSource {
            asset: PhotoAsset {
                asset_key: "library-id-42".into(),
                display_name: "provider-sunset.jpg".into(),
                album_name: "Camera".into(),
                ext: "jpg".into(),
                modified_at_ns: 1_780_000_000_000_000_000,
                content_revision: "rev-1".into(),
                size_bytes: std::fs::metadata(&photo_path).unwrap().len() as i64,
                width: 4032,
                height: 3024,
                orientation: 1,
                captured_at: Some("2026-06-20 12:30:00".into()),
                metadata: ExifMeta {
                    camera: "Phone Camera".into(),
                    lens: "Main lens".into(),
                    lat: Some(31.2),
                    lon: Some(121.5),
                    ..Default::default()
                },
            },
            bytes: std::fs::read(photo_path).unwrap(),
            visible: true,
            reads: std::sync::atomic::AtomicUsize::new(0),
            permission: std::sync::Mutex::new(PhotoPermissionStatus::Authorized),
            enumeration_error: false,
        }
    }

    #[test]
    fn native_rescan_skips_decoding_and_preserves_favorites_after_edit() {
        let dir = tempdir().unwrap();
        let mut source = make_memory_photo_source(dir.path());
        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        lib.index_source(&source, |_| {}).unwrap();
        let id = lib.search(&SearchParams::default()).unwrap().results[0].id;
        lib.update_cull(
            id,
            &CullUpdate {
                rating: None,
                rejected: None,
                favorite: Some(true),
            },
        )
        .unwrap();
        assert_eq!(lib.index_source(&source, |_| {}).unwrap().skipped, 1);
        assert_eq!(source.reads.load(std::sync::atomic::Ordering::Relaxed), 1);
        source.asset.content_revision = "edited".into();
        source.asset.display_name = "renamed.jpg".into();
        assert_eq!(lib.index_source(&source, |_| {}).unwrap().indexed, 1);
        assert_eq!(source.reads.load(std::sync::atomic::Ordering::Relaxed), 2);
        let result = lib
            .search(&SearchParams {
                q: "renamed".into(),
                favorites_only: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(result.results[0].id, id);
        assert_eq!(
            lib.get_asset_key(id).unwrap().unwrap().1,
            source.asset.asset_key
        );
    }

    #[test]
    fn interrupted_or_revoked_snapshot_never_prunes_the_previous_index() {
        let dir = tempdir().unwrap();
        let mut source = make_memory_photo_source(dir.path());
        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        lib.index_source(&source, |_| {}).unwrap();
        let id = lib.search(&SearchParams::default()).unwrap().results[0].id;
        source.visible = false;
        source.enumeration_error = true;
        assert!(lib.index_source(&source, |_| {}).is_err());
        assert_eq!(lib.scan_progress().phase, "failed");
        assert_eq!(
            lib.scan_progress().last_error.as_deref(),
            Some("MediaStore offline")
        );
        assert!(!lib.scan_progress().running);
        source.enumeration_error = false;
        assert!(lib
            .index_source(&source, |_| {
                *source.permission.lock().unwrap() = PhotoPermissionStatus::Denied;
            })
            .is_err());
        assert_eq!(lib.status().unwrap().total_photos, 1);
        assert!(lib.thumbnail_path(id).is_file());
        assert!(lib.index_source(&source, |_| {}).is_err());
        *source.permission.lock().unwrap() = PhotoPermissionStatus::Limited;
        lib.index_source(&source, |_| {}).unwrap();
        assert_eq!(lib.status().unwrap().total_photos, 0);
        assert!(!lib.thumbnail_path(id).exists());
    }

    #[test]
    fn gallery_pages_preserve_order_tags_and_totals_without_loading_features() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("aperdex_mobile.db");
        let lib = MobileLibrary::open(dir.path(), None).unwrap();
        let conn = rusqlite::Connection::open(&path).unwrap();
        conn.execute_batch(
            "WITH RECURSIVE photos_n(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM photos_n WHERE n<241)
             INSERT INTO photos (path, filename, mtime_ns, taken_at, embedding)
             SELECT 'album/' || n, n || '.jpg', n, '2026-01-01', zeroblob(2048) FROM photos_n;
             INSERT INTO photo_tags VALUES (121, 'tag, b'), (121, 'tag a');"
        ).unwrap();
        let page = |offset| {
            lib.search(&SearchParams {
                limit: 120,
                offset,
                ..Default::default()
            })
            .unwrap()
        };
        let first = page(0);
        let second = page(120);
        let last = page(240);
        assert_eq!(first.total_in_scope, 241);
        assert!(first.has_more && second.has_more && !last.has_more);
        assert_eq!(
            (
                first.results.len(),
                second.results.len(),
                last.results.len()
            ),
            (120, 120, 1)
        );
        assert_eq!(first.results.last().unwrap().id, 122);
        assert_eq!(second.results[0].id, 121);
        assert_eq!(second.results[0].tags, ["tag a", "tag, b"]);
        assert_eq!(last.results[0].id, 1);
        let beyond = page(usize::MAX);
        assert_eq!(beyond.total_in_scope, 241);
        assert!(beyond.results.is_empty() && !beyond.has_more);
        let db = crate::db::MobileDb::open(&path).unwrap();
        assert!(db
            .search_candidates(false)
            .unwrap()
            .iter()
            .all(|row| row.embedding.is_empty()));
        assert_eq!(db.load_all_photos().unwrap()[0].embedding.len(), 512);
    }

    #[test]
    fn status_without_access_exposes_settings_but_no_library_metadata() {
        let dir = tempdir().unwrap();
        let source = make_memory_photo_source(dir.path());
        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        lib.index_source(&source, |_| {}).unwrap();
        let id = lib.search(&SearchParams::default()).unwrap().results[0].id;
        lib.update_cull(
            id,
            &CullUpdate {
                rating: None,
                rejected: Some(true),
                favorite: Some(true),
            },
        )
        .unwrap();
        let before = lib.status().unwrap();
        assert_eq!(before.total_favorites, 1);
        assert_eq!(before.rejected_summary.photo_ids, vec![id]);
        assert!(!before.albums.is_empty());
        assert_eq!(before.scan_progress.current_file, source.asset.display_name);
        let hidden = lib.status_for_access(false).unwrap();
        assert_eq!(hidden.version, before.version);
        assert_eq!(hidden.packs.len(), before.packs.len());
        assert_eq!(
            (
                hidden.total_photos,
                hidden.total_favorites,
                hidden.total_people
            ),
            (0, 0, 0)
        );
        assert_eq!(
            (
                hidden.similar_groups_count,
                hidden.reclaimable_duplicate_bytes
            ),
            (0, 0)
        );
        assert_eq!(
            (
                hidden.rejected_summary.count,
                hidden.rejected_summary.total_bytes
            ),
            (0, 0)
        );
        assert!(hidden.rejected_summary.photo_ids.is_empty());
        assert!(hidden.albums.is_empty());
        assert_eq!(hidden.scan_progress.phase, "idle");
        assert!(hidden.scan_progress.current_file.is_empty());
        lib.reset_gallery_progress();
        let restored = lib.status_for_access(true).unwrap();
        assert_eq!(restored.total_favorites, 1);
        assert!(restored.scan_progress.current_file.is_empty());
    }

    #[test]
    fn provider_assets_index_by_stable_id_and_merge_library_metadata() {
        let dir = tempdir().unwrap();
        let mut source = make_memory_photo_source(dir.path());
        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        let stats = lib.index_source(&source, |_| {}).unwrap();
        assert_eq!(stats.indexed, 1);

        let photos = lib.search(&SearchParams::default()).unwrap();
        assert_eq!(photos.results.len(), 1);
        let photo = &photos.results[0];
        assert_eq!(photo.path, "asset://test_photos/library-id-42");
        assert_eq!(photo.filename, "provider-sunset.jpg");
        assert_eq!((photo.width, photo.height), (4032, 3024));
        assert_eq!(photo.taken_at, "2026-06-20 12:30:00");
        assert_eq!(photo.camera, "Phone Camera");
        assert_eq!(photo.lens, "Main lens");
        assert!(lib.delete_photos(&[photo.id], true).is_err());
        assert_eq!(lib.status().unwrap().total_photos, 1);

        let outcome = lib
            .index_asset("test_photos", &source.asset, &source.bytes)
            .unwrap();
        assert!(matches!(outcome, AssetIndexOutcome::Unchanged { .. }));
        drop(lib);

        // Reopening exercises the idempotent SQLite migration used on app upgrades.
        let reopened = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        assert_eq!(reopened.status().unwrap().total_photos, 1);
        source.visible = false;
        let stopped = reopened
            .index_source(&source, |_| reopened.request_scan_stop())
            .unwrap();
        assert_eq!(stopped.indexed, 0);
        assert_eq!(reopened.status().unwrap().total_photos, 1);

        let reconciled = reopened.index_source(&source, |_| {}).unwrap();
        assert_eq!(reconciled.indexed, 0);
        assert_eq!(reopened.status().unwrap().total_photos, 0);
    }

    #[test]
    fn color_palette_and_lab_matching_works() {
        let mut img = RgbImage::new(64, 64);
        for px in img.pixels_mut() {
            *px = Rgb([218, 92, 48]);
        }
        let dyn_img = DynamicImage::ImageRgb8(img);
        let swatches = extract_palette(&dyn_img, 5);
        assert!(!swatches.is_empty());
        let warm_score = color_match_score("#da5c30", &swatches);
        let blue_score = color_match_score("#1d4ed8", &swatches);
        assert!(
            warm_score > 0.75,
            "expected high warm score, got {warm_score}"
        );
        assert!(
            blue_score < 0.05,
            "expected near-zero blue score, got {blue_score}"
        );
    }

    #[test]
    fn wordpiece_tokenizer_matches_real_or_inline_vocab() {
        let repo_tok = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("models")
            .join("tokenizer.json");

        let tok = if repo_tok.is_file() {
            WordPieceTokenizer::from_file(&repo_tok).expect("load repo tokenizer.json")
        } else {
            let mini = r#"{"model":{"vocab":{"[PAD]":0,"[UNK]":100,"[CLS]":101,"[SEP]":102,"海":10,"边":11,"日":12,"落":13,"cat":20}}}"#;
            WordPieceTokenizer::from_json_str(mini).expect("load inline vocab")
        };

        let (ids, mask) = tok.encode("海边日落 cat");
        assert_eq!(ids.len(), MAX_TEXT_LEN);
        assert_eq!(mask.len(), MAX_TEXT_LEN);
        assert_eq!(ids[0], 101);
        assert_eq!(mask[0], 1);
        let active: usize = mask.iter().map(|&v| v as usize).sum();
        assert!((5..=MAX_TEXT_LEN).contains(&active));
        assert_eq!(ids[active - 1], 102);
    }

    #[test]
    fn clip_preprocess_and_sharpness_behaves_correctly() {
        let mut flat = RgbImage::new(120, 80);
        for px in flat.pixels_mut() {
            *px = Rgb([120, 120, 120]);
        }
        let mut sharp = RgbImage::new(120, 80);
        for y in 0..80 {
            for x in 0..120 {
                let v = if (x + y) % 2 == 0 { 240 } else { 20 };
                sharp.put_pixel(x, y, Rgb([v, v, v]));
            }
        }
        let s_flat = compute_sharpness(&DynamicImage::ImageRgb8(flat));
        let s_sharp = compute_sharpness(&DynamicImage::ImageRgb8(sharp.clone()));
        assert!(s_sharp > s_flat + 100.0);

        let tensor = preprocess_clip_tensor(&DynamicImage::ImageRgb8(sharp));
        assert_eq!(tensor.len(), (3 * VISION_EDGE * VISION_EDGE) as usize);
        assert!(tensor.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn throttle_policy_pauses_on_thermal_and_battery() {
        let hot = DeviceState {
            thermal: ThermalState::Serious,
            ..Default::default()
        };
        assert!(matches!(
            evaluate_throttle(&hot),
            ThrottleDecision::Pause { .. }
        ));

        let bg_unplugged = DeviceState {
            charging: false,
            battery_pct: 60,
            thermal: ThermalState::Nominal,
            in_foreground: false,
            charging_only_backfill: true,
        };
        assert!(matches!(
            evaluate_throttle(&bg_unplugged),
            ThrottleDecision::Pause { .. }
        ));

        let charging_fg = DeviceState::default();
        assert_eq!(evaluate_throttle(&charging_fg), ThrottleDecision::RunFast);
    }

    #[test]
    fn end_to_end_index_search_dedup_cull_and_people() {
        let dir = tempdir().unwrap();
        let photos_dir = dir.path().join("photos").join("KyotoTrip");
        std::fs::create_dir_all(&photos_dir).unwrap();

        make_solid_photo(
            &photos_dir.join("sunset_a.jpg"),
            225,
            110,
            45,
            160,
            100,
            false,
        );
        make_solid_photo(
            &photos_dir.join("sunset_b.jpg"),
            226,
            111,
            46,
            160,
            100,
            true,
        );
        make_solid_photo(
            &photos_dir.join("ocean_portrait.jpg"),
            30,
            110,
            210,
            100,
            160,
            true,
        );

        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        let stats = lib.index_directory(&dir.path().join("photos")).unwrap();
        assert_eq!(stats.indexed, 3);
        assert!(!stats.paused_for_thermal_or_battery);

        // Search by color (blue -> ocean portrait)
        let blue_res = lib
            .search(&SearchParams {
                color: Some("#1e6ed2".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(blue_res.results.len(), 1);
        assert_eq!(blue_res.results[0].filename, "ocean_portrait.jpg");

        // Orientation filter (portrait)
        let portrait_res = lib
            .search(&SearchParams {
                orientation: Some("portrait".to_string()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(portrait_res.results.len(), 1);
        assert_eq!(portrait_res.results[0].filename, "ocean_portrait.jpg");

        // Similar burst grouping should pair sunset_a & sunset_b and pick sharper sunset_b
        let groups = lib.similar_groups(0.92).unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].count, 2);
        let best = groups[0]
            .photos
            .iter()
            .find(|p| p.id == groups[0].best_photo_id)
            .unwrap();
        assert_eq!(best.filename, "sunset_b.jpg");
        assert!(groups[0].reclaimable_bytes > 0);

        // Star, favorite, and reject flow
        let first_id = blue_res.results[0].id;
        lib.update_cull(
            first_id,
            &CullUpdate {
                rating: Some(5),
                rejected: Some(true),
                favorite: Some(true),
            },
        )
        .unwrap();

        // People grouping + rename + filter
        let person_id = lib.ensure_person_group("小林", &[first_id]).unwrap();
        lib.rename_person(person_id, "林夕").unwrap();
        let people = lib.list_people().unwrap();
        assert_eq!(people.len(), 1);
        assert_eq!(people[0].display_name, "林夕");

        let person_photos = lib
            .search(&SearchParams {
                person_id: Some(person_id),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(person_photos.results.len(), 1);
        assert_eq!(person_photos.results[0].rating, 5);
        assert!(person_photos.results[0].is_favorite);

        let status = lib.status().unwrap();
        assert_eq!(status.total_photos, 3);
        assert_eq!(status.total_people, 1);
        assert_eq!(status.total_favorites, 1);
        assert_eq!(status.rejected_summary.count, 1);
        assert!(status.accel.passed);
    }

    #[test]
    fn version_compare_and_accel_preference_work() {
        use crate::packs::is_newer_version;

        assert!(is_newer_version("1.6.0-beta.2", "1.6.0-beta.1"));
        assert!(is_newer_version("1.6.0", "1.6.0-beta.2"));
        assert!(!is_newer_version("1.6.0-beta.2", "1.6.0-beta.2"));
        assert!(!is_newer_version("1.6.0-beta.1", "1.6.0-beta.2"));

        let dir = tempdir().unwrap();
        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        let rep = lib.set_accel_preference("xnnpack_cpu").unwrap();
        assert_eq!(rep.preferred_mode, "xnnpack_cpu");
        assert_eq!(rep.backend, crate::types::AccelBackend::XnnpackCpu);
        assert!(!rep.available_backends.is_empty());
        assert!(!rep.device_arch.is_empty());
    }

    #[test]
    fn corrupt_photo_is_skipped_and_unmatched_search_filters_properly() {
        let dir = tempdir().unwrap();
        let photos_dir = dir.path().join("gallery");
        std::fs::create_dir_all(&photos_dir).unwrap();

        // 1 valid blue photo + 1 corrupt truncated JPEG
        make_solid_photo(
            &photos_dir.join("ocean_trip.jpg"),
            32,
            110,
            214,
            160,
            120,
            true,
        );
        std::fs::write(
            photos_dir.join("corrupt_broken.jpg"),
            b"\xff\xd8\xff\xe0broken-data",
        )
        .unwrap();

        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        let first = lib.index_directory(&photos_dir).unwrap();
        assert_eq!(first.indexed, 1);
        assert_eq!(first.failed, 1);

        // Second scan must immediately skip BOTH the valid unchanged photo and the previously failed corrupt file!
        let second = lib.index_directory(&photos_dir).unwrap();
        assert_eq!(second.indexed, 0);
        assert_eq!(second.failed, 0);
        assert_eq!(second.skipped, 2);

        // Unmatched query must return 0 results (never dump all photos)
        let unmatched = lib
            .search(&SearchParams {
                q: "海豹".to_string(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(unmatched.results.len(), 0);
        assert_eq!(unmatched.total_in_scope, 0);

        // Color keyword query ("蓝色") & lexical query ("ocean") must both match
        let blue_kw = lib
            .search(&SearchParams {
                q: "蓝色".to_string(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(blue_kw.results.len(), 1);
        assert_eq!(blue_kw.results[0].filename, "ocean_trip.jpg");
    }

    #[test]
    fn c_abi_ffi_round_trip() {
        let dir = tempdir().unwrap();
        let photos_dir = dir.path().join("pics");
        std::fs::create_dir_all(&photos_dir).unwrap();
        make_solid_photo(&photos_dir.join("amber.jpg"), 226, 164, 59, 128, 96, true);

        let c_data = CString::new(dir.path().join("ffi_data").to_string_lossy().as_ref()).unwrap();
        let c_pics = CString::new(photos_dir.to_string_lossy().as_ref()).unwrap();
        let c_search = CString::new(r#"{"q":"amber","limit":10}"#).unwrap();
        let c_cull = CString::new(r#"{"rating":4,"favorite":true}"#).unwrap();
        let c_dev = CString::new(
            r#"{"charging":true,"battery_pct":90,"thermal":"nominal","in_foreground":true,"charging_only_backfill":true}"#,
        )
        .unwrap();

        unsafe {
            let handle = aperdex_open(c_data.as_ptr(), std::ptr::null());
            assert!(!handle.is_null());

            let idx_ptr = aperdex_index_dir(handle, c_pics.as_ptr());
            let idx_json = CStr::from_ptr(idx_ptr).to_str().unwrap().to_string();
            aperdex_free_string(idx_ptr);
            assert!(idx_json.contains("\"indexed\":1"));

            let st_ptr = aperdex_status_json(handle);
            let st_json = CStr::from_ptr(st_ptr).to_str().unwrap().to_string();
            aperdex_free_string(st_ptr);
            assert!(st_json.contains("\"total_photos\":1"));

            let sr_ptr = aperdex_search_json(handle, c_search.as_ptr());
            let sr_json = CStr::from_ptr(sr_ptr).to_str().unwrap().to_string();
            aperdex_free_string(sr_ptr);
            assert!(sr_json.contains("amber.jpg"));

            let sim_ptr = aperdex_similar_groups_json(handle, 0.93);
            let sim_json = CStr::from_ptr(sim_ptr).to_str().unwrap().to_string();
            aperdex_free_string(sim_ptr);
            assert_eq!(sim_json, "[]");

            let cull_ptr = aperdex_cull_json(handle, 1, c_cull.as_ptr());
            let cull_json = CStr::from_ptr(cull_ptr).to_str().unwrap().to_string();
            aperdex_free_string(cull_ptr);
            assert!(cull_json.contains("\"ok\":true"));

            let dev_ptr = aperdex_set_device_state_json(handle, c_dev.as_ptr());
            let dev_json = CStr::from_ptr(dev_ptr).to_str().unwrap().to_string();
            aperdex_free_string(dev_ptr);
            assert!(dev_json.contains("\"battery_pct\":90"));

            let chk_ptr = aperdex_run_self_check_json(handle);
            let chk_json = CStr::from_ptr(chk_ptr).to_str().unwrap().to_string();
            aperdex_free_string(chk_ptr);
            assert!(chk_json.contains("\"passed\":true"));

            aperdex_close(handle);
        }
    }

    #[test]
    fn face_similarity_alignment_and_clustering_preserve_names() {
        use crate::face::{
            cluster_face_embeddings, umeyama_2d_similarity, NamedPersonCentroid, StoredFace,
            ARCFACE_DST5,
        };
        use crate::inference::normalize_l2;
        use crate::types::EMBED_DIM;

        // 1) Umeyama must recover exact 2D scale + translation from shifted landmarks.
        let mut src = ARCFACE_DST5;
        for pt in &mut src {
            pt[0] = pt[0] * 2.0 + 15.0;
            pt[1] = pt[1] * 2.0 + 25.0;
        }
        let m = umeyama_2d_similarity(&src, &ARCFACE_DST5);
        for i in 0..5 {
            let rx = m[0] * src[i][0] + m[1] * src[i][1] + m[2];
            let ry = m[3] * src[i][0] + m[4] * src[i][1] + m[5];
            assert!((rx - ARCFACE_DST5[i][0]).abs() < 1e-3);
            assert!((ry - ARCFACE_DST5[i][1]).abs() < 1e-3);
        }

        // 2) Two recurring people (2 photos each) + one stray single-photo passerby.
        let make_vec = |seed: usize, jitter: f32| {
            let mut v = vec![0.0f32; EMBED_DIM];
            for (i, slot) in v.iter_mut().enumerate() {
                *slot = if i % 4 == seed { 1.0 } else { 0.0 }
                    + if i == seed * 7 + 3 { jitter } else { 0.0 };
            }
            normalize_l2(&mut v);
            v
        };
        let alice_a = make_vec(0, 0.02);
        let alice_b = make_vec(0, -0.02);
        let bob_a = make_vec(1, 0.01);
        let bob_b = make_vec(1, -0.01);
        let stranger = make_vec(2, 0.0);

        let faces = vec![
            StoredFace {
                face_id: 1,
                photo_id: 10,
                det_score: 0.93,
                face_size_px: 80.0,
                sharpness: 60.0,
                embedding: alice_a.clone(),
            },
            StoredFace {
                face_id: 2,
                photo_id: 11,
                det_score: 0.91,
                face_size_px: 72.0,
                sharpness: 55.0,
                embedding: alice_b,
            },
            StoredFace {
                face_id: 3,
                photo_id: 12,
                det_score: 0.90,
                face_size_px: 68.0,
                sharpness: 50.0,
                embedding: bob_a,
            },
            StoredFace {
                face_id: 4,
                photo_id: 13,
                det_score: 0.89,
                face_size_px: 75.0,
                sharpness: 65.0,
                embedding: bob_b,
            },
            StoredFace {
                face_id: 5,
                photo_id: 14,
                det_score: 0.95,
                face_size_px: 90.0,
                sharpness: 70.0,
                embedding: stranger,
            },
        ];

        let prev = vec![NamedPersonCentroid {
            name: "爱丽丝".to_string(),
            rep_embedding: alice_a,
        }];
        let clusters = cluster_face_embeddings(&faces, &prev);
        assert_eq!(clusters.len(), 2, "stranger in 1 photo must not form a group");
        assert!(clusters.iter().any(|c| c.name == "爱丽丝" && c.photo_ids == vec![10, 11]));
        assert!(clusters.iter().any(|c| c.name.is_empty() && c.photo_ids == vec![12, 13]));
    }

    #[cfg(feature = "ort-runtime")]
    #[test]
    fn ort_real_models_semantic_search_and_face_clustering() {
        let Ok(models_env) = std::env::var("APERDEX_TEST_MODELS_DIR") else {
            return;
        };
        let Ok(photos_env) = std::env::var("APERDEX_TEST_PHOTOS_DIR") else {
            return;
        };
        let dir = tempdir().unwrap();
        let lib = MobileLibrary::open(&dir.path().join("data"), Some(Path::new(&models_env)))
            .unwrap();
        let status_before = lib.status().unwrap();
        assert!(
            status_before.accel.runtime_mode_zh.contains("语义搜图与人物识别"),
            "expected semantic + face engines active, got: {}",
            status_before.accel.runtime_mode_zh
        );

        let stats = lib.index_directory(Path::new(&photos_env)).unwrap();
        assert!(stats.indexed >= 8, "expected indexed test photos, got {:?}", stats);

        // Verify real Chinese semantic search finds the puppy & snowy mountain without filename match
        let dog_res = lib
            .search(&SearchParams {
                q: "可爱的小狗".to_string(),
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert!(
            !dog_res.results.is_empty(),
            "expected semantic search results for 小狗"
        );
        assert!(
            dog_res.results[0].filename.contains("puppy")
                || dog_res.results[0].filename.contains("dog"),
            "top result for 可爱的小狗 should be dog photo, got {}",
            dog_res.results[0].filename
        );

        // Verify real YuNet + MobileFaceNet detected & clustered Einstein + Curie into 2 people!
        let people = lib.list_people().unwrap();
        assert_eq!(
            people.len(),
            2,
            "expected 2 distinct clustered people (Einstein & Curie), got {:?}",
            people
        );
        for p in &people {
            assert_eq!(p.photo_count, 2, "each person should have 2 photos: {:?}", p);
            let face_id = p.cover_face_id.expect("expected cover_face_id");
            assert!(
                lib.face_avatar_path(face_id).is_file(),
                "expected cropped face avatar JPEG for face {face_id}"
            );
        }
    }
}
