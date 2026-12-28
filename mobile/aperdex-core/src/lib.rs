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
    AccelBackend, AlbumCount, AssetIndexOutcome, BackendOption, CollectionSummary, CullUpdate,
    DeviceState, ExifMeta, IndexStats, LibraryStatus, MobilePackSpec, PersonSummary, PhotoAsset,
    PhotoAssetPage, PhotoPermissionStatus, PhotoRecord, PhotoSource, ScanProgress, SearchParams,
    SearchResponse, SelfCheckReport, SimilarGroup, ThermalState, TimelineMonth, UpdateCheckInfo,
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
                    total_count: None,
                });
            }
            if !self.visible {
                return Ok(PhotoAssetPage {
                    assets: vec![],
                    next_cursor: None,
                    total_count: Some(0),
                });
            }
            Ok(PhotoAssetPage {
                assets: vec![self.asset.clone()],
                next_cursor: None,
                total_count: Some(1),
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
    fn removed_photos_stay_removed_across_rescans_until_restored() {
        let dir = tempdir().unwrap();
        let source = make_memory_photo_source(dir.path());
        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        lib.index_source(&source, |_| {}).unwrap();
        let id = lib.search(&SearchParams::default()).unwrap().results[0].id;
        assert_eq!(lib.photos_by_ids(&[id, 9999]).unwrap().len(), 1);
        assert_eq!(lib.delete_photos(&[id], false).unwrap(), 1);
        assert!(lib.photos_by_ids(&[id]).unwrap().is_empty());
        // A rescan must not resurrect the removed photo.
        let stats = lib.index_source(&source, |_| {}).unwrap();
        assert_eq!(stats.indexed, 0);
        assert_eq!(lib.status().unwrap().total_photos, 0);
        // Explicit restore lets the next scan add it back.
        assert_eq!(lib.restore_deleted_photos().unwrap(), 1);
        assert_eq!(lib.index_source(&source, |_| {}).unwrap().indexed, 1);
        assert_eq!(lib.status().unwrap().total_photos, 1);
    }

    #[test]
    fn removed_files_stay_removed_in_directory_rescans() {
        let dir = tempdir().unwrap();
        let photos = dir.path().join("photos");
        std::fs::create_dir_all(&photos).unwrap();
        make_solid_photo(&photos.join("keep.jpg"), 20, 120, 220, 120, 80, false);
        make_solid_photo(&photos.join("drop.jpg"), 220, 40, 40, 120, 80, true);
        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        assert_eq!(lib.index_directory(&photos).unwrap().indexed, 2);
        let drop_id = lib
            .search(&SearchParams::default())
            .unwrap()
            .results
            .iter()
            .find(|p| p.filename == "drop.jpg")
            .unwrap()
            .id;
        lib.delete_photos(&[drop_id], false).unwrap();
        assert_eq!(lib.index_directory(&photos).unwrap().indexed, 0);
        let names: Vec<String> = lib
            .search(&SearchParams::default())
            .unwrap()
            .results
            .into_iter()
            .map(|p| p.filename)
            .collect();
        assert_eq!(names, vec!["keep.jpg".to_string()]);
    }

    #[test]
    fn face_recognition_switch_persists_and_clear_turns_it_off() {
        let dir = tempdir().unwrap();
        let data = dir.path().join("data");
        {
            let lib = MobileLibrary::open(&data, None).unwrap();
            assert!(lib.face_recognition_enabled());
            assert!(lib.status().unwrap().face_recognition_enabled);
            lib.clear_face_data().unwrap();
            assert!(!lib.face_recognition_enabled());
        }
        let lib = MobileLibrary::open(&data, None).unwrap();
        assert!(!lib.status().unwrap().face_recognition_enabled);
        assert!(lib.set_face_recognition_enabled(true).unwrap());
        assert!(lib.status().unwrap().face_recognition_enabled);
        assert!(!lib.set_face_recognition_enabled(false).unwrap());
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
            hidden: false,
        }];
        let clusters = cluster_face_embeddings(&faces, &prev);
        assert_eq!(clusters.len(), 2, "stranger in 1 photo must not form a group");
        assert!(clusters.iter().any(|c| c.name == "爱丽丝" && c.photo_ids == vec![10, 11]));
        assert!(clusters.iter().any(|c| c.name.is_empty() && c.photo_ids == vec![12, 13]));
    }

    #[test]
    fn sha256_matches_nist_vectors_and_streaming() {
        use crate::packs::{sha256_bytes, sha256_file, Sha256};

        assert_eq!(
            sha256_bytes(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_bytes(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        let vec448 = b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq";
        assert_eq!(
            sha256_bytes(vec448),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );

        // Streaming byte-by-byte and chunked across 64-byte block boundaries must match one-shot.
        let payload = vec![b'a'; 1000];
        let one_shot = sha256_bytes(&payload);
        let mut streamed = Sha256::new();
        for chunk in payload.chunks(17) {
            streamed.update(chunk);
        }
        assert_eq!(streamed.finalize_hex(), one_shot);

        let dir = tempdir().unwrap();
        let file_path = dir.path().join("sample.bin");
        std::fs::write(&file_path, vec448).unwrap();
        assert_eq!(
            sha256_file(&file_path).unwrap(),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );

        // Empty or malformed expected digests must NEVER pass verification.
        use crate::packs::{commit_staged_files, verify_expected_sha256, PackManager};
        assert!(!verify_expected_sha256("", &one_shot));
        assert!(!verify_expected_sha256("   ", &one_shot));
        assert!(!verify_expected_sha256("short", &one_shot));
        assert!(verify_expected_sha256(&one_shot, &one_shot));

        // Every catalog pack file (including mobile_cutout) must have a pinned 64-hex SHA-256.
        let digests = PackManager::catalog_file_digests();
        assert!(digests.len() >= 6);
        for (pack_id, fname, sha) in &digests {
            assert_eq!(
                sha.len(),
                64,
                "pack {pack_id} file {fname} must pin a 64-char SHA-256"
            );
            assert!(
                sha.bytes().all(|b| b.is_ascii_hexdigit()),
                "pack {pack_id} file {fname} sha256 must be hex"
            );
        }
        assert!(digests.iter().any(|(pid, fname, sha)| {
            *pid == "mobile_cutout"
                && *fname == "cutout_mobile_fp16.onnx"
                && *sha == "d39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402"
        }));

        // Atomic multi-file staging commits all files together and rolls back on failure.
        let p1 = dir.path().join("a.onnx.part.1");
        let p2 = dir.path().join("b.onnx.part.2");
        let d1 = dir.path().join("a.onnx");
        let d2 = dir.path().join("b.onnx");
        std::fs::write(&p1, b"file-1").unwrap();
        std::fs::write(&p2, b"file-2").unwrap();
        commit_staged_files(&[(p1.clone(), d1.clone()), (p2.clone(), d2.clone())]).unwrap();
        assert!(d1.is_file() && d2.is_file() && !p1.exists() && !p2.exists());

        // Rollback check: second file missing -> first committed file is removed and error returned.
        let r1 = dir.path().join("c.onnx.part.3");
        let r2 = dir.path().join("missing.onnx.part.4");
        let c1 = dir.path().join("c.onnx");
        let c2 = dir.path().join("missing.onnx");
        std::fs::write(&r1, b"file-3").unwrap();
        assert!(commit_staged_files(&[(r1.clone(), c1.clone()), (r2, c2.clone())]).is_err());
        assert!(!r1.exists() && !c1.exists() && !c2.exists());
    }

    #[test]
    fn qnn_cache_key_options_backend_order_and_auto_fallback_work() {
        use std::sync::Arc;

        use crate::inference::{
            build_qnn_device_options, preferred_backend_order_for_platform, qnn_context_cache_path,
            VisionTextRunner,
        };
        use crate::types::{AccelBackend, EMBED_DIM};

        // 1) AccelBackend::QnnHtp contract
        assert_eq!(AccelBackend::QnnHtp.as_str(), "qnn_htp");
        assert_eq!(AccelBackend::from_pref("qnn_htp"), Some(AccelBackend::QnnHtp));
        assert_eq!(AccelBackend::QnnHtp.display_zh(), "高通 NPU 加速");
        assert_eq!(AccelBackend::QnnHtp.display_en(), "Qualcomm QNN NPU");

        // 2) Deterministic QNN cache path
        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("qnn_cache");
        let p1 = qnn_context_cache_path(
            &cache_dir,
            Path::new("vision_mobile_int8.onnx"),
            89_468_507,
            "qti/pineapple/15/abc",
        );
        let p2 = qnn_context_cache_path(
            &cache_dir,
            Path::new("vision_mobile_int8.onnx"),
            89_468_507,
            "qti/pineapple/15/abc",
        );
        let p3 = qnn_context_cache_path(
            &cache_dir,
            Path::new("vision_mobile_int8.onnx"),
            89_468_507,
            "qti/pineapple/16/def",
        );
        assert_eq!(p1, p2);
        assert_ne!(p1, p3);
        let fname = p1.file_name().unwrap().to_str().unwrap();
        assert!(fname.starts_with("vision_mobile_int8_89468507_"));
        assert!(fname.ends_with("_qnn290_q253.ctx.onnx"));

        // 3) QNN options MUST carry the "QNNExecutionProvider." prefix for ort::SessionBuilder::with_devices
        // and MUST NOT set both `backend_path` and `backend_type` simultaneously.
        let compile_opts = build_qnn_device_options("burst", Some("/vendor/libQnnHtp.so"), false);
        assert!(compile_opts
            .iter()
            .all(|(k, _)| k.starts_with("QNNExecutionProvider.")));
        assert!(compile_opts
            .iter()
            .any(|(k, v)| k == "QNNExecutionProvider.backend_path" && v == "/vendor/libQnnHtp.so"));
        assert!(compile_opts
            .iter()
            .all(|(k, _)| k != "QNNExecutionProvider.backend_type"));
        assert!(compile_opts
            .iter()
            .any(|(k, v)| k == "QNNExecutionProvider.htp_performance_mode" && v == "burst"));
        assert!(compile_opts
            .iter()
            .all(|(k, _)| k != "QNNExecutionProvider.htp_context_init_acceleration"));

        let cached_opts = build_qnn_device_options("balanced", None, true);
        assert!(cached_opts
            .iter()
            .any(|(k, v)| k == "QNNExecutionProvider.backend_type" && v == "htp"));
        assert!(cached_opts
            .iter()
            .all(|(k, _)| k != "QNNExecutionProvider.backend_path"));
        assert!(cached_opts.iter().any(|(k, v)| {
            k == "QNNExecutionProvider.htp_context_init_acceleration" && v == "1"
        }));

        // 4) Platform backend order: Android QNN ready vs fallback (no NNAPI in auto default!)
        assert_eq!(
            preferred_backend_order_for_platform(true, false, false, true),
            vec![
                AccelBackend::QnnHtp,
                AccelBackend::XnnpackCpu,
                AccelBackend::Cpu
            ]
        );
        assert_eq!(
            preferred_backend_order_for_platform(true, false, false, false),
            vec![AccelBackend::XnnpackCpu, AccelBackend::Cpu]
        );

        // 5) Automatic fallback probes candidate QnnHtp runner BEFORE publishing it into `self.runner`,
        // then publishes verified fallback and blacklists fingerprint in SQLite meta.
        let data_dir = dir.path().join("lib_data");
        let lib = Arc::new(MobileLibrary::open(&data_dir, None).unwrap());
        let observed_during_probe = Arc::new(std::sync::Mutex::new(None));

        struct BrokenQnnRunner {
            lib: Arc<MobileLibrary>,
            observed: Arc<std::sync::Mutex<Option<AccelBackend>>>,
        }
        impl VisionTextRunner for BrokenQnnRunner {
            fn backend(&self) -> AccelBackend {
                AccelBackend::QnnHtp
            }
            fn encode_image(&self, _img: &DynamicImage) -> Result<[f32; EMBED_DIM], String> {
                *self.observed.lock().unwrap() = Some(self.lib.active_runner_backend());
                Ok([f32::NAN; EMBED_DIM])
            }
            fn encode_text(&self, _text: &str) -> Result<[f32; EMBED_DIM], String> {
                Ok([0.0; EMBED_DIM])
            }
        }

        let report = lib.verify_runner_for_test(
            Arc::new(BrokenQnnRunner {
                lib: Arc::clone(&lib),
                observed: Arc::clone(&observed_during_probe),
            }),
            "auto",
        );
        assert_ne!(
            *observed_during_probe.lock().unwrap(),
            Some(AccelBackend::QnnHtp),
            "unverified QNN candidate must NEVER be published into self.runner before probe passes"
        );
        assert_ne!(report.backend, AccelBackend::QnnHtp);
        assert_ne!(lib.active_runner_backend(), AccelBackend::QnnHtp);
        assert!(report.passed);
        assert!(report.fallback_reason.is_some());

        let db = crate::db::MobileDb::open(&data_dir.join("aperdex_mobile.db")).unwrap();
        assert!(
            db.get_meta("qnn_disabled_fingerprint").unwrap().is_some(),
            "broken QNN in auto mode must record qnn_disabled_fingerprint"
        );

        // LightweightVisionTextRunner (without real ORT QNN session) must NOT report QnnHtp
        // and must NOT clear `qnn_disabled_fingerprint`!
        let light_qnn_rep = lib.set_accel_preference("qnn_htp").unwrap();
        assert_eq!(light_qnn_rep.backend, AccelBackend::Cpu);
        assert!(
            db.get_meta("qnn_disabled_fingerprint").unwrap().is_some(),
            "lightweight fallback must not clear qnn_disabled_fingerprint"
        );

        // 6) delete_pack clears matching qnn_cache .ctx.onnx files; cancel_pack_download removes .part & .part.<id>
        let qnn_dir = data_dir.join("qnn_cache");
        std::fs::create_dir_all(&qnn_dir).unwrap();
        let vis_ctx = qnn_dir.join("vision_mobile_int8_1234_abcdef012345_qnn290_q253.ctx.onnx");
        let face_ctx = qnn_dir.join("face_det_mobile_1234_abcdef012345_qnn290_q253.ctx.onnx");
        std::fs::write(&vis_ctx, vec![1u8; 2048]).unwrap();
        std::fs::write(&face_ctx, vec![1u8; 2048]).unwrap();

        let part_file = data_dir.join("models").join("face_det_mobile.onnx.part");
        let attempt_part_file = data_dir.join("models").join("face_det_mobile.onnx.part.42");
        std::fs::write(&part_file, b"partial").unwrap();
        std::fs::write(&attempt_part_file, b"partial-attempt").unwrap();
        let canceled = lib.cancel_pack_download("mobile_face").unwrap();
        assert!(!canceled.downloading);
        assert!(canceled.error.is_none());
        assert!(!part_file.exists());
        assert!(!attempt_part_file.exists());

        lib.delete_pack("mobile_core").unwrap();
        assert!(!vis_ctx.exists(), "mobile_core delete should clear vision ctx");
        assert!(face_ctx.exists(), "mobile_core delete must not clear face ctx");
        lib.delete_pack("mobile_face").unwrap();
        assert!(!face_ctx.exists(), "mobile_face delete should clear face ctx");
    }

    #[test]
    fn prune_stale_qnn_context_caches_removes_only_older_same_stem_ctx_files() {
        use crate::inference::{
            prune_orphaned_qnn_temp_files, prune_stale_qnn_context_caches, qnn_context_cache_path,
        };

        let dir = tempdir().unwrap();
        let cache_dir = dir.path().join("qnn_cache");
        let model_path = Path::new("vision_mobile_int8.onnx");

        // Missing cache dir is handled cleanly.
        let fresh = qnn_context_cache_path(&cache_dir, model_path, 89_468_507, "qti/sun/15/new");
        assert_eq!(prune_stale_qnn_context_caches(&cache_dir, model_path, &fresh), 0);

        std::fs::create_dir_all(&cache_dir).unwrap();
        let stale_ota = qnn_context_cache_path(&cache_dir, model_path, 89_468_507, "qti/sun/15/old");
        let stale_sdk = cache_dir.join("vision_mobile_int8_89468507_001122334455_qnn280_q245.ctx.onnx");
        let same_stem_tmp = cache_dir.join("vision_mobile_int8_89468507_tmp_qnn290_q253.ctx.tmp.onnx");
        let other_stem_ctx = cache_dir.join("text_mobile_int8_120571696_oldfp0000000_qnn290_q253.ctx.onnx");
        let extended_stem_ctx =
            cache_dir.join("vision_mobile_int8_v2_89468507_oldfp0000000_qnn290_q253.ctx.onnx");
        let numeric_suffix_stem_ctx =
            cache_dir.join("vision_mobile_int8_2_89468507_001122334455_qnn290_q253.ctx.onnx");
        let other_tmp = cache_dir.join("text_mobile_int8_120571696_inprogress.tmp.onnx");

        for f in [
            &fresh,
            &stale_ota,
            &stale_sdk,
            &same_stem_tmp,
            &other_stem_ctx,
            &extended_stem_ctx,
            &numeric_suffix_stem_ctx,
            &other_tmp,
        ] {
            std::fs::write(f, b"dummy").unwrap();
        }

        let removed = prune_stale_qnn_context_caches(&cache_dir, model_path, &fresh);
        assert_eq!(removed, 2, "must remove exactly the 2 stale same-stem .ctx.onnx files");
        assert!(fresh.exists(), "fresh .ctx.onnx must be retained");
        assert!(!stale_ota.exists(), "stale OTA fingerprint .ctx.onnx must be pruned");
        assert!(!stale_sdk.exists(), "stale QNN SDK tag .ctx.onnx must be pruned");
        assert!(same_stem_tmp.exists(), "in-flight .tmp.onnx must never be touched");
        assert!(other_stem_ctx.exists(), "unrelated model stem .ctx.onnx must never be touched");
        assert!(
            extended_stem_ctx.exists(),
            "prefix-extended model stem .ctx.onnx must never be touched"
        );
        assert!(
            numeric_suffix_stem_ctx.exists(),
            "numeric-suffixed model stem .ctx.onnx must never be touched"
        );
        assert!(other_tmp.exists(), "unrelated in-flight .tmp.onnx must never be touched");

        // Orphaned crashed-compile `.ctx.tmp.onnx` for the same stem is pruned only when
        // explicitly sweeping under QNN_CACHE_LOCK, never touching valid `.ctx.onnx` or other stems.
        let orphan_same_stem_tmp =
            cache_dir.join("vision_mobile_int8_89468507_001122334455_qnn290_q253.ctx.tmp.onnx");
        let orphan_numeric_stem_tmp =
            cache_dir.join("vision_mobile_int8_2_89468507_001122334455_qnn290_q253.ctx.tmp.onnx");
        std::fs::write(&orphan_same_stem_tmp, b"partial").unwrap();
        std::fs::write(&orphan_numeric_stem_tmp, b"partial").unwrap();

        let pruned_tmp = prune_orphaned_qnn_temp_files(&cache_dir, model_path);
        assert_eq!(pruned_tmp, 1, "must remove only the canonical same-stem orphaned .ctx.tmp.onnx");
        assert!(!orphan_same_stem_tmp.exists());
        assert!(orphan_numeric_stem_tmp.exists());
        assert!(fresh.exists());
        assert!(other_tmp.exists());
    }

    #[test]
    fn sequential_unnamed_people_multi_person_search_and_clear_face_data() {
        use crate::face::{ClusteredPerson, DetectedFace};
        use crate::types::EMBED_DIM;

        let dir = tempdir().unwrap();
        let photos_dir = dir.path().join("pics");
        std::fs::create_dir_all(&photos_dir).unwrap();
        make_solid_photo(&photos_dir.join("p1.jpg"), 200, 100, 80, 120, 90, true);
        make_solid_photo(&photos_dir.join("p2.jpg"), 100, 200, 80, 120, 90, true);
        make_solid_photo(&photos_dir.join("p3.jpg"), 80, 100, 200, 120, 90, true);

        let data_dir = dir.path().join("data");
        let lib = MobileLibrary::open(&data_dir, None).unwrap();
        lib.index_directory(&photos_dir).unwrap();
        let all = lib.search(&SearchParams::default()).unwrap().results;
        assert_eq!(all.len(), 3);
        let (p1, p2, p3) = (all[0].id, all[1].id, all[2].id);

        // Seed faces and recluster twice so AUTOINCREMENT person IDs advance past 1 & 2.
        let db = crate::db::MobileDb::open(&data_dir.join("aperdex_mobile.db")).unwrap();
        let fake_face = DetectedFace {
            det_score: 0.95,
            bbox_norm: [0.2, 0.2, 0.5, 0.5],
            face_size_px: 64.0,
            sharpness: 50.0,
            embedding: [0.1; EMBED_DIM],
        };
        let f1 = db
            .replace_photo_faces(p1, std::slice::from_ref(&fake_face))
            .unwrap()[0]
            .0;
        let f2 = db
            .replace_photo_faces(p2, std::slice::from_ref(&fake_face))
            .unwrap()[0]
            .0;
        let f3 = db
            .replace_photo_faces(p3, std::slice::from_ref(&fake_face))
            .unwrap()[0]
            .0;
        for fid in [f1, f2, f3] {
            std::fs::write(lib.face_avatar_path(fid), b"fake-jpeg").unwrap();
        }

        let clusters = vec![
            ClusteredPerson {
                name: String::new(),
                cover_photo_id: p1,
                cover_face_id: f1,
                photo_ids: vec![p1, p2],
                rep_embedding: vec![0.1; EMBED_DIM],
                hidden: false,
            },
            ClusteredPerson {
                name: String::new(),
                cover_photo_id: p3,
                cover_face_id: f3,
                photo_ids: vec![p2, p3],
                rep_embedding: vec![0.2; EMBED_DIM],
                hidden: false,
            },
        ];
        db.replace_clustered_people(&clusters).unwrap();
        db.replace_clustered_people(&clusters).unwrap();
        drop(db);

        // Unnamed people must be sequentially labeled "人物 1", "人物 2" even though SQLite IDs are 3 & 4!
        let people = lib.list_people().unwrap();
        assert_eq!(people.len(), 2);
        assert!(people[0].id >= 3);
        assert_eq!(people[0].display_name, "人物 1");
        assert_eq!(people[1].display_name, "人物 2");

        // Multi-person search (intersection): only p2 contains BOTH people!
        let both = lib
            .search(&SearchParams {
                person_ids: vec![people[0].id, people[1].id],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(both.results.len(), 1);
        assert_eq!(both.results[0].id, p2);

        // Union of person_id + person_ids must also intersect both people!
        let both_union = lib
            .search(&SearchParams {
                person_id: Some(people[0].id),
                person_ids: vec![people[1].id],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(both_union.results.len(), 1);
        assert_eq!(both_union.results[0].id, p2);

        // Manual person group (rep_embedding IS NULL) survives clear_face_data.
        let manual_id = lib.ensure_person_group("手动分组", &[p1]).unwrap();

        // clear_face_data wipes all photo_faces, auto-clustered people, face_*.jpg, and resets face_scanned = 0.
        let deleted_faces = lib.clear_face_data().unwrap();
        assert_eq!(deleted_faces, 3);
        assert!(!lib.face_avatar_path(f1).exists());
        assert!(!lib.face_avatar_path(f2).exists());
        assert!(!lib.face_avatar_path(f3).exists());

        let remaining_people = lib.list_people().unwrap();
        assert_eq!(remaining_people.len(), 1);
        assert_eq!(remaining_people[0].id, manual_id);
        assert_eq!(remaining_people[0].display_name, "手动分组");

        let db2 = crate::db::MobileDb::open(&data_dir.join("aperdex_mobile.db")).unwrap();
        let (cursor, _) = db2.load_index_cursor().unwrap();
        assert!(
            cursor.values().all(|(_, _, _, face_scanned)| *face_scanned == 0),
            "clear_face_data must reset photos.face_scanned to 0"
        );

        // Verify delete_photos cleans up orphaned face_<id>.jpg files too.
        let orphan_fid = db2
            .replace_photo_faces(p3, std::slice::from_ref(&fake_face))
            .unwrap()[0]
            .0;
        drop(db2);
        std::fs::write(lib.face_avatar_path(orphan_fid), b"orphan-jpeg").unwrap();
        assert!(lib.face_avatar_path(orphan_fid).is_file());
        lib.delete_photos(&[p3], false).unwrap();
        assert!(
            !lib.face_avatar_path(orphan_fid).exists(),
            "delete_photos must remove orphaned face avatar file"
        );
    }

    #[test]
    fn clear_face_data_stops_active_scan_or_rejects_unreleased_scan_slot() {
        use std::sync::{Arc, Condvar, Mutex};
        use std::time::Duration;

        use crate::face::DetectedFace;
        use crate::types::EMBED_DIM;

        let dir = tempdir().unwrap();
        let data_dir = dir.path().join("data");
        let lib = Arc::new(MobileLibrary::open(&data_dir, None).unwrap());

        // Seed 1 indexed photo + 1 stored face + avatar file.
        let mut source = make_memory_photo_source(dir.path());
        lib.index_source(&source, |_| {}).unwrap();
        let pid = lib.search(&SearchParams::default()).unwrap().results[0].id;
        let db = crate::db::MobileDb::open(&data_dir.join("aperdex_mobile.db")).unwrap();
        let face = DetectedFace {
            det_score: 0.95,
            bbox_norm: [0.1, 0.1, 0.5, 0.5],
            face_size_px: 64.0,
            sharpness: 40.0,
            embedding: [0.1; EMBED_DIM],
        };
        let fid = db
            .replace_photo_faces(pid, std::slice::from_ref(&face))
            .unwrap()[0]
            .0;
        drop(db);
        std::fs::write(lib.face_avatar_path(fid), b"fake-face").unwrap();

        // 1) If an active scan slot does not finish within the wait window, clear_face_data rejects cleanly.
        assert!(lib.try_begin_scan());
        assert!(lib.scan_progress().running);
        let rejected = lib.clear_face_data_with_wait(Duration::from_millis(40));
        assert!(rejected.is_err(), "expected error when scan slot stays held");
        assert!(lib.face_avatar_path(fid).is_file(), "avatar must remain untouched on rejection");
        // Release the synthetic slot via an empty directory scan so we can test a real concurrent scan.
        lib.index_directories_with_callback(&[], |_| {}).unwrap();
        assert!(!lib.scan_progress().running);

        // 2) While a real background scan is active, clear_face_data stops it, waits for exit,
        // clears DB & face_*.jpg, and leaves scan_progress.running == false!
        struct BlockingPhotoSource {
            inner: MemoryPhotoSource,
            entered: Arc<(Mutex<bool>, Condvar)>,
            release: Arc<(Mutex<bool>, Condvar)>,
        }
        impl PhotoSource for BlockingPhotoSource {
            fn source_kind(&self) -> &'static str {
                self.inner.source_kind()
            }
            fn authorization_status(&self) -> Result<PhotoPermissionStatus, String> {
                self.inner.authorization_status()
            }
            fn request_authorization(&self) -> Result<PhotoPermissionStatus, String> {
                self.inner.request_authorization()
            }
            fn list_assets(
                &self,
                cursor: Option<&str>,
                limit: usize,
            ) -> Result<PhotoAssetPage, String> {
                if cursor.is_none() {
                    let (lock, cvar) = &*self.entered;
                    *lock.lock().unwrap() = true;
                    cvar.notify_all();
                    let (rlock, rcvar) = &*self.release;
                    let guard = rlock.lock().unwrap();
                    let _ = rcvar.wait_timeout_while(guard, Duration::from_millis(80), |ok| !*ok);
                    let mut page = self.inner.list_assets(None, limit)?;
                    page.next_cursor = Some("page-2".to_string());
                    Ok(page)
                } else {
                    Ok(PhotoAssetPage {
                        assets: vec![],
                        next_cursor: None,
                        total_count: None,
                    })
                }
            }
            fn read_analysis_image(&self, key: &str, edge: u32) -> Result<Vec<u8>, String> {
                self.inner.read_analysis_image(key, edge)
            }
            fn read_thumbnail(&self, key: &str, edge: u32) -> Result<Vec<u8>, String> {
                self.inner.read_thumbnail(key, edge)
            }
            fn read_full_image(&self, key: &str) -> Result<Vec<u8>, String> {
                self.inner.read_full_image(key)
            }
            fn delete_asset(&self, key: &str) -> Result<(), String> {
                self.inner.delete_asset(key)
            }
        }

        source.asset.content_revision = "rev-2".into();
        let entered = Arc::new((Mutex::new(false), Condvar::new()));
        let release = Arc::new((Mutex::new(false), Condvar::new()));
        let blocking_source = BlockingPhotoSource {
            inner: source,
            entered: Arc::clone(&entered),
            release: Arc::clone(&release),
        };

        let lib_bg = Arc::clone(&lib);
        let handle = std::thread::spawn(move || lib_bg.index_source(&blocking_source, |_| {}));

        // Wait until the scan thread is inside `list_assets` (with `scan_progress.running == true`).
        {
            let (lock, cvar) = &*entered;
            let guard = lock.lock().unwrap();
            let _ = cvar
                .wait_timeout_while(guard, Duration::from_secs(2), |started| !*started)
                .unwrap();
        }
        assert!(lib.scan_progress().running);

        // Call clear_face_data while scan is running: it must signal stop, wait for exit, clear faces,
        // and leave `scan_progress.running == false`.
        let cleared = lib.clear_face_data().unwrap();
        assert_eq!(cleared, 1);
        assert!(!lib.scan_progress().running);
        assert!(!lib.face_avatar_path(fid).exists());

        // Ensure background scan exited cleanly and did not repopulate faces.
        let scan_res = handle.join().unwrap();
        assert!(scan_res.is_ok());
        assert!(!lib.scan_progress().running);
        let db2 = crate::db::MobileDb::open(&data_dir.join("aperdex_mobile.db")).unwrap();
        assert!(db2.load_all_faces().unwrap().is_empty());
    }

    #[test]
    fn faces_need_recluster_persists_and_epoch_prevents_stale_recluster() {
        use crate::face::{ClusteredPerson, DetectedFace};
        use crate::types::EMBED_DIM;

        let dir = tempdir().unwrap();
        let photos_dir = dir.path().join("pics");
        std::fs::create_dir_all(&photos_dir).unwrap();
        make_solid_photo(&photos_dir.join("a.jpg"), 200, 120, 80, 100, 100, true);
        make_solid_photo(&photos_dir.join("b.jpg"), 180, 110, 90, 100, 100, true);

        let data_dir = dir.path().join("data");
        let lib = MobileLibrary::open(&data_dir, None).unwrap();
        lib.index_directory(&photos_dir).unwrap();
        let all = lib.search(&SearchParams::default()).unwrap().results;
        let (p1, p2) = (all[0].id, all[1].id);

        let db = crate::db::MobileDb::open(&data_dir.join("aperdex_mobile.db")).unwrap();
        assert!(!db.faces_need_recluster());

        let face = DetectedFace {
            det_score: 0.95,
            bbox_norm: [0.2, 0.2, 0.6, 0.6],
            face_size_px: 64.0,
            sharpness: 50.0,
            embedding: [0.1; EMBED_DIM],
        };
        let f1 = db
            .replace_photo_faces(p1, std::slice::from_ref(&face))
            .unwrap()[0]
            .0;
        let _f2 = db
            .replace_photo_faces(p2, std::slice::from_ref(&face))
            .unwrap()[0]
            .0;
        // Persists across cancelled scans until recluster_people() or clear_face_data() succeeds.
        assert!(db.faces_need_recluster());

        // Capture epoch before clear_face_data simulates an in-flight recluster computing clusters.
        let stale_epoch = lib.current_face_data_epoch();
        let stale_clusters = vec![ClusteredPerson {
            name: String::new(),
            cover_photo_id: p1,
            cover_face_id: f1,
            photo_ids: vec![p1, p2],
            rep_embedding: vec![0.1; EMBED_DIM],
            hidden: false,
        }];

        // clear_face_data clears faces_need_recluster and bumps face_data_epoch.
        assert_eq!(lib.clear_face_data().unwrap(), 2);
        assert!(!db.faces_need_recluster());
        assert_ne!(lib.current_face_data_epoch(), stale_epoch);

        // Stale recluster commit must be skipped without re-inserting cleared people!
        let written = lib
            .replace_clustered_people_if_epoch(stale_epoch, &stale_clusters)
            .unwrap();
        assert_eq!(written, 0);
        assert!(lib.list_people().unwrap().is_empty());

        // Non-NotFound filesystem errors during face_*.jpg sweep must be reported, not swallowed.
        let unremovable_dir = data_dir.join("thumbs").join("face_999.jpg");
        std::fs::create_dir_all(&unremovable_dir).unwrap();
        let err = lib.clear_face_data();
        assert!(
            err.is_err(),
            "clear_face_data must surface non-NotFound removal error"
        );
        std::fs::remove_dir(&unremovable_dir).unwrap();
        assert!(!lib.scan_progress().running);
    }

    #[test]
    fn calibrated_semantic_cutoff_separates_hits_from_noise() {
        use crate::engine::compute_semantic_cutoff;

        // Unrelated queries ("火箭宇宙飞船" max ~0.318, "spaceship" max 0.343) -> no semantic hits (1.1).
        #[allow(clippy::approx_constant)]
        let rocket_scores = [0.318, 0.305, 0.299, 0.287, 0.275, 0.270];
        assert!(compute_semantic_cutoff(&rocket_scores) > 1.0);
        assert!(compute_semantic_cutoff(&[0.343, 0.331, 0.320, 0.315, 0.302, 0.295]) > 1.0);

        // "pet": dogs at 0.414 & 0.395, median ~0.370 -> cutoff ~0.394 keeps both dogs and drops noise.
        let pet_scores = [0.414, 0.395, 0.378, 0.372, 0.370, 0.362, 0.351, 0.340, 0.328, 0.315];
        let pet_cut = compute_semantic_cutoff(&pet_scores);
        assert!(0.395 >= pet_cut, "pet cutoff {pet_cut} should keep both dogs");
        assert!(0.378 < pet_cut, "pet cutoff {pet_cut} should reject non-dogs");

        // "可爱的小狗": dogs at 0.437 & 0.417 -> keeps both dogs and rejects <= 0.37.
        let dog_scores = [0.437, 0.417, 0.360, 0.352, 0.341, 0.335, 0.320, 0.312, 0.304, 0.298];
        let dog_cut = compute_semantic_cutoff(&dog_scores);
        assert!(0.417 >= dog_cut, "dog cutoff {dog_cut} should keep both dogs");
        assert!(0.360 < dog_cut, "dog cutoff {dog_cut} should reject non-dogs");

        // Tightly clustered high scores: dist_floor (0.389 + 0.024 = 0.413) must clamp to max_s (0.400)
        // so valid top hits are never filtered out!
        let tight_scores = [0.380, 0.385, 0.389, 0.400];
        let tight_cut = compute_semantic_cutoff(&tight_scores);
        assert!(
            0.400 >= tight_cut,
            "tight cluster cutoff {tight_cut} must not exceed max_s 0.400"
        );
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
        lib.verify_face_engine_probe()
            .expect("synthetic YuNet + MobileFaceNet probe must pass");

        let stats = lib.index_directory(Path::new(&photos_env)).unwrap();
        assert!(stats.indexed >= 8, "expected indexed test photos, got {:?}", stats);

        // 1) Calibrated Chinese & English dog queries must match dog photos (NOT dump unrelated photos!)
        let dog_res = lib
            .search(&SearchParams {
                q: "可爱的小狗".to_string(),
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert!(
            !dog_res.results.is_empty() && dog_res.results.len() <= 2,
            "expected 1-2 dog photos for 可爱的小狗, got {:?}",
            dog_res
                .results
                .iter()
                .map(|r| &r.filename)
                .collect::<Vec<_>>()
        );
        assert!(
            dog_res.results.iter().all(|r| r.filename.contains("puppy") || r.filename.contains("dog")),
            "all results for 可爱的小狗 should be dog photos, got {:?}",
            dog_res
                .results
                .iter()
                .map(|r| &r.filename)
                .collect::<Vec<_>>()
        );

        let pet_res = lib
            .search(&SearchParams {
                q: "pet".to_string(),
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert!(
            !pet_res.results.is_empty() && pet_res.results.len() <= 2,
            "expected 1-2 dog photos for 'pet', got {:?}",
            pet_res
                .results
                .iter()
                .map(|r| &r.filename)
                .collect::<Vec<_>>()
        );
        assert!(
            pet_res.results.iter().all(|r| r.filename.contains("puppy") || r.filename.contains("dog")),
            "all results for 'pet' should be dog photos, got {:?}",
            pet_res
                .results
                .iter()
                .map(|r| &r.filename)
                .collect::<Vec<_>>()
        );

        // 2) Unrelated queries must return 0 results!
        let rocket_res = lib
            .search(&SearchParams {
                q: "火箭宇宙飞船".to_string(),
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            rocket_res.results.len(),
            0,
            "expected 0 results for 火箭宇宙飞船, got {:?}",
            rocket_res
                .results
                .iter()
                .map(|r| &r.filename)
                .collect::<Vec<_>>()
        );

        let spaceship_res = lib
            .search(&SearchParams {
                q: "spaceship".to_string(),
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(
            spaceship_res.results.len(),
            0,
            "expected 0 results for spaceship, got {:?}",
            spaceship_res
                .results
                .iter()
                .map(|r| &r.filename)
                .collect::<Vec<_>>()
        );

        // 3) Scene queries ("雪山", "荷花", "ocean") must hit the right photo without color-hint false positives
        let snow_res = lib
            .search(&SearchParams {
                q: "雪山".to_string(),
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        assert!(
            !snow_res.results.is_empty() && snow_res.results[0].filename.contains("snowy_mountain"),
            "expected snowy_mountain top result for 雪山, got {:?}",
            snow_res
                .results
                .iter()
                .map(|r| &r.filename)
                .collect::<Vec<_>>()
        );
        assert!(
            snow_res.results.len() <= 2,
            "雪山 must not pull in unrelated white-palette photos, got {:?}",
            snow_res
                .results
                .iter()
                .map(|r| &r.filename)
                .collect::<Vec<_>>()
        );

        // 4) Real YuNet + MobileFaceNet (with static batch override "None"=1) clusters Einstein & Curie!
        let people = lib.list_people().unwrap();
        assert_eq!(
            people.len(),
            2,
            "expected 2 distinct clustered people (Einstein & Curie), got {:?}",
            people
        );
        assert_eq!(people[0].display_name, "人物 1");
        assert_eq!(people[1].display_name, "人物 2");
        for p in &people {
            assert_eq!(p.photo_count, 2, "each person should have 2 photos: {:?}", p);
            let face_id = p.cover_face_id.expect("expected cover_face_id");
            assert!(
                lib.face_avatar_path(face_id).is_file(),
                "expected cropped face avatar JPEG for face {face_id}"
            );
        }

        // 5) clear_face_data wipes all face data cleanly, and re-scanning restores 2 sequential people!
        let cleared = lib.clear_face_data().unwrap();
        assert!(cleared >= 4, "expected at least 4 cleared faces, got {cleared}");
        assert!(lib.list_people().unwrap().is_empty());

        let rescan = lib.index_directory(Path::new(&photos_env)).unwrap();
        assert!(rescan.indexed >= 8);
        let people_after = lib.list_people().unwrap();
        assert_eq!(people_after.len(), 2);
        assert_eq!(people_after[0].display_name, "人物 1");
        assert_eq!(people_after[1].display_name, "人物 2");
    }

    #[test]
    fn face_only_npu_target_uses_requested_backend_not_lightweight_cpu() {
        use crate::engine::resolved_face_target_backend;
        use crate::types::AccelBackend;

        // When mobile_core is absent, LightweightVisionTextRunner reports Cpu even if user requested QnnHtp.
        // Face engine MUST receive requested QnnHtp so face-only installs still accelerate on NPU!
        assert_eq!(
            resolved_face_target_backend(false, AccelBackend::Cpu, AccelBackend::QnnHtp),
            AccelBackend::QnnHtp
        );
        // When mobile_core IS active and verified on XnnpackCpu (e.g. after QNN fallback), face follows verified backend.
        assert_eq!(
            resolved_face_target_backend(true, AccelBackend::XnnpackCpu, AccelBackend::QnnHtp),
            AccelBackend::XnnpackCpu
        );
    }

    #[test]
    fn date_queries_and_gibberish_guard_prevent_false_search_hits() {
        use crate::engine::{
            compute_semantic_cutoff, extract_query_date_filter, is_gibberish_ascii_query,
        };

        let p1 = extract_query_date_filter("2026年10月");
        assert_eq!(p1.date_prefix.as_deref(), Some("2026-10"));
        assert!(p1.remaining_query.is_empty());

        let p2 = extract_query_date_filter("2026年10月5日 海边");
        assert_eq!(p2.date_prefix.as_deref(), Some("2026-10-05"));
        assert_eq!(p2.remaining_query, "海边");

        let p3 = extract_query_date_filter("Oct 2026 sunset");
        assert_eq!(p3.date_prefix.as_deref(), Some("2026-10"));
        assert_eq!(p3.remaining_query, "sunset");

        let p4 = extract_query_date_filter("10月");
        assert_eq!(p4.date_prefix, None);
        assert_eq!(p4.month_only.as_deref(), Some("-10"));

        // Gibberish keyboard-mash detection
        assert!(is_gibberish_ascii_query("qxzvbnm"));
        assert!(is_gibberish_ascii_query("asdfghjk"));
        assert!(is_gibberish_ascii_query("zxcvbnm"));
        assert!(!is_gibberish_ascii_query("cat"));
        assert!(!is_gibberish_ascii_query("pet"));
        assert!(!is_gibberish_ascii_query("rhythm"));
        assert!(!is_gibberish_ascii_query("strengths"));
        assert!(!is_gibberish_ascii_query("spaceship"));
        assert!(!is_gibberish_ascii_query("可爱的小狗"));

        // Large-library Gaussian tail noise (200 photos centered ~0.30, tail max ~0.395) -> rejected!
        let mut noise: Vec<f32> = (0..199)
            .map(|i| 0.25 + (i as f32 / 199.0) * 0.105)
            .collect();
        noise.push(0.395);
        assert!(
            compute_semantic_cutoff(&noise) > 1.0,
            "large-library noise tail must return > 1.0 cutoff"
        );

        // Large library with true semantic hits (0.45..0.48 above p90=0.345) -> keeps true hits only!
        let mut signal: Vec<f32> = (0..195)
            .map(|i| 0.25 + (i as f32 / 195.0) * 0.10)
            .collect();
        signal.extend([0.445, 0.458, 0.471, 0.482, 0.491]);
        let cut = compute_semantic_cutoff(&signal);
        assert!(cut <= 0.445 && cut > 0.36, "expected cutoff keeping 0.445..0.491, got {cut}");

        // End-to-end date query: "2026年10月" must only match Oct 2026 photos, never Aug 2026!
        let dir = tempdir().unwrap();
        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();
        let p_aug = dir.path().join("aug.jpg");
        let p_oct = dir.path().join("oct.jpg");
        make_solid_photo(&p_aug, 180, 120, 80, 120, 90, true);
        make_solid_photo(&p_oct, 90, 150, 210, 120, 90, true);
        let aug_bytes = std::fs::read(&p_aug).unwrap();
        let oct_bytes = std::fs::read(&p_oct).unwrap();

        let make_asset = |key: &str, name: &str, taken: &str| PhotoAsset {
            asset_key: key.into(),
            display_name: name.into(),
            album_name: "Camera".into(),
            ext: "jpg".into(),
            modified_at_ns: 1_780_000_000_000_000_000,
            content_revision: "r1".into(),
            size_bytes: 1024,
            width: 120,
            height: 90,
            orientation: 1,
            captured_at: Some(taken.into()),
            metadata: ExifMeta::default(),
        };
        lib.index_asset("media_store", &make_asset("v:1", "aug.jpg", "2026-08-08 10:00:00"), &aug_bytes)
            .unwrap();
        lib.index_asset("media_store", &make_asset("v:2", "oct.jpg", "2026-10-12 18:30:00"), &oct_bytes)
            .unwrap();

        let oct_res = lib
            .search(&SearchParams {
                q: "2026年10月".into(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(oct_res.results.len(), 1);
        assert_eq!(oct_res.results[0].filename, "oct.jpg");

        let nov_res = lib
            .search(&SearchParams {
                q: "2026年11月".into(),
                ..Default::default()
            })
            .unwrap();
        assert!(nov_res.results.is_empty(), "non-existent month must return 0 photos");
    }

    #[test]
    fn media_store_scan_uses_upfront_total_resumes_from_cursor_merges_exif_and_skips_bad_files() {
        use std::sync::atomic::{AtomicUsize, Ordering};

        struct MultiPageMediaStore {
            assets: Vec<(PhotoAsset, Result<Vec<u8>, String>, ExifMeta)>,
            reads: AtomicUsize,
            exif_reads: AtomicUsize,
        }

        impl PhotoSource for MultiPageMediaStore {
            fn source_kind(&self) -> &'static str {
                "media_store"
            }
            fn authorization_status(&self) -> Result<PhotoPermissionStatus, String> {
                Ok(PhotoPermissionStatus::Authorized)
            }
            fn request_authorization(&self) -> Result<PhotoPermissionStatus, String> {
                Ok(PhotoPermissionStatus::Authorized)
            }
            fn list_assets(
                &self,
                cursor: Option<&str>,
                _limit: usize,
            ) -> Result<PhotoAssetPage, String> {
                let start = match cursor {
                    None => 0,
                    Some(c) => self
                        .assets
                        .iter()
                        .position(|(a, _, _)| a.asset_key == c)
                        .map(|i| i + 1)
                        .unwrap_or(self.assets.len()),
                };
                let slice: Vec<PhotoAsset> = self.assets[start..]
                    .iter()
                    .take(2)
                    .map(|(a, _, _)| a.clone())
                    .collect();
                let next_cursor = if start + slice.len() < self.assets.len() {
                    slice.last().map(|a| a.asset_key.clone())
                } else {
                    None
                };
                Ok(PhotoAssetPage {
                    assets: slice,
                    next_cursor,
                    total_count: cursor.is_none().then_some(self.assets.len()),
                })
            }
            fn read_asset_metadata(&self, asset_key: &str) -> Result<ExifMeta, String> {
                self.exif_reads.fetch_add(1, Ordering::Relaxed);
                self.assets
                    .iter()
                    .find(|(a, _, _)| a.asset_key == asset_key)
                    .map(|(_, _, m)| m.clone())
                    .ok_or_else(|| "missing".into())
            }
            fn read_analysis_image(&self, asset_key: &str, _max_edge: u32) -> Result<Vec<u8>, String> {
                self.reads.fetch_add(1, Ordering::Relaxed);
                self.assets
                    .iter()
                    .find(|(a, _, _)| a.asset_key == asset_key)
                    .map(|(_, b, _)| b.clone())
                    .unwrap_or_else(|| Err("missing".into()))
            }
            fn read_thumbnail(&self, asset_key: &str, max_edge: u32) -> Result<Vec<u8>, String> {
                self.read_analysis_image(asset_key, max_edge)
            }
            fn read_full_image(&self, asset_key: &str) -> Result<Vec<u8>, String> {
                self.read_analysis_image(asset_key, 0)
            }
            fn delete_asset(&self, _asset_key: &str) -> Result<(), String> {
                Ok(())
            }
        }

        let dir = tempdir().unwrap();
        let img_path = dir.path().join("sample.jpg");
        make_solid_photo(&img_path, 200, 130, 70, 160, 120, true);
        let good_bytes = std::fs::read(&img_path).unwrap();

        let mk = |id: u32, name: &str| PhotoAsset {
            asset_key: format!("external_primary:{id}"),
            display_name: name.into(),
            album_name: "Camera".into(),
            ext: "jpg".into(),
            modified_at_ns: 1_780_000_000_000_000_000 + id as i64,
            content_revision: format!("rev-{id}"),
            size_bytes: 2048,
            width: 160,
            height: 120,
            orientation: 1,
            captured_at: Some("2026-10-15 12:00:00".into()),
            metadata: ExifMeta::default(),
        };
        let exif = ExifMeta {
            camera: "HONOR PPG-AN00".into(),
            lens: "24mm Main".into(),
            exposure: "24mm · f/1.6 · 1/120s · ISO 100".into(),
            ..Default::default()
        };

        let source = MultiPageMediaStore {
            assets: vec![
                (mk(4, "p4.jpg"), Ok(good_bytes.clone()), exif.clone()),
                (mk(3, "broken.svg"), Err("Failed to create image decoder".into()), ExifMeta::default()),
                (mk(2, "p2.jpg"), Ok(good_bytes.clone()), exif.clone()),
                (mk(1, "p1.jpg"), Ok(good_bytes.clone()), exif.clone()),
            ],
            reads: AtomicUsize::new(0),
            exif_reads: AtomicUsize::new(0),
        };

        let lib = MobileLibrary::open(&dir.path().join("data"), None).unwrap();

        // 1) Pause right after item 2 -> total_files must already be 4 (upfront), last_error must NOT leak raw SVG decoder error, and can_resume must be true.
        let mut observed_totals = Vec::new();
        let _ = lib
            .index_source(&source, |p| {
                if p.processed > 0 {
                    observed_totals.push(p.total_files);
                }
                if p.processed == 2 {
                    lib.request_scan_stop();
                }
            })
            .unwrap();
        assert!(observed_totals.iter().all(|&t| t == 4), "upfront total must stay 4: {observed_totals:?}");
        let paused = lib.scan_progress();
        assert_eq!(paused.phase, "paused");
        assert!(paused.can_resume);
        assert_eq!(paused.processed, 2);
        assert_eq!(paused.failed, 1);
        assert_eq!(paused.last_error, None, "per-file decode errors must not pollute last_error");

        // 2) Resume scan -> must pick up at item 3 & 4 without re-reading items 1 & 2!
        let reads_before_resume = source.reads.load(Ordering::Relaxed);
        let stats = lib.index_source(&source, |_| {}).unwrap();
        let done_prog = lib.scan_progress();
        assert_eq!((done_prog.processed, done_prog.indexed, done_prog.failed), (4, 3, 1));
        assert_eq!((stats.indexed, stats.failed), (3, 1));
        assert_eq!(
            source.reads.load(Ordering::Relaxed) - reads_before_resume,
            2,
            "resume must only read remaining 2 items"
        );
        assert!(!done_prog.can_resume);
        assert_eq!(done_prog.phase, "complete");

        // 3) Verify EXIF metadata from read_asset_metadata was persisted!
        let photos = lib.search(&SearchParams::default()).unwrap().results;
        assert_eq!(photos.len(), 3);
        assert!(photos.iter().all(|p| p.camera == "HONOR PPG-AN00" && p.exposure.contains("ISO 100")));

        // 4) Subsequent full rescan must skip broken.svg without calling read_analysis_image again!
        let reads_before_full = source.reads.load(Ordering::Relaxed);
        let rescan = lib.index_source(&source, |_| {}).unwrap();
        assert_eq!(rescan.skipped, 4);
        assert_eq!(rescan.failed, 0);
        assert_eq!(source.reads.load(Ordering::Relaxed), reads_before_full);
    }

    #[test]
    fn phase3_collections_people_management_and_filters() {
        use crate::face::DetectedFace;
        use crate::types::EMBED_DIM;

        let tmp = tempdir().unwrap();
        let data_dir = tmp.path().join("data");
        let photos_dir = tmp.path().join("photos");
        std::fs::create_dir_all(&photos_dir).unwrap();
        make_solid_photo(&photos_dir.join("Screenshot_20260101.png"), 20, 40, 200, 120, 200, false);
        make_solid_photo(&photos_dir.join("IMG_001.jpg"), 200, 80, 40, 160, 120, false);
        make_solid_photo(&photos_dir.join("IMG_002.jpg"), 40, 180, 80, 160, 120, false);

        let lib = MobileLibrary::open(&data_dir, None).unwrap();
        lib.index_directory(&photos_dir).unwrap();

        let all = lib.search(&SearchParams::default()).unwrap().results;
        assert_eq!(all.len(), 3);
        let p_shot = all.iter().find(|p| p.filename.starts_with("Screenshot")).unwrap().id;
        let p1 = all.iter().find(|p| p.filename == "IMG_001.jpg").unwrap().id;
        let p2 = all.iter().find(|p| p.filename == "IMG_002.jpg").unwrap().id;

        // Screenshots filter & covers
        let shots = lib
            .search(&SearchParams {
                screenshots_only: true,
                ..Default::default()
            })
            .unwrap();
        assert_eq!(shots.total_in_scope, 1);
        assert_eq!(shots.results[0].id, p_shot);

        lib.update_cull(
            p1,
            &CullUpdate {
                rating: None,
                rejected: None,
                favorite: Some(true),
            },
        )
        .unwrap();
        let st = lib.status().unwrap();
        assert_eq!(st.favorite_cover_photo_id, Some(p1));
        assert_eq!(st.albums.len(), 1);
        assert!(st.albums[0].cover_photo_id.is_some());

        // Collections CRUD + delete cascade
        let created = lib.create_collection("  旅行  ", &[p1, p2, 99999]).unwrap();
        assert_eq!(created.title, "旅行");
        assert_eq!(created.photo_count, 2);
        assert_eq!(created.cover_photo_id, Some(p1));
        lib.rename_collection(created.id, "海边").unwrap();
        lib.set_collection_cover(created.id, Some(p2)).unwrap();
        let updated = lib.update_collection_photos(created.id, &[p_shot], &[p1]).unwrap();
        assert_eq!(updated.photo_count, 2);
        assert_eq!(updated.cover_photo_id, Some(p2));
        let (total_in_coll, coll_rows) = lib.collection_photos(created.id, 0, 10).unwrap();
        assert_eq!(total_in_coll, 2);
        assert_eq!(coll_rows.len(), 2);

        // Deleting a photo cascades out of collection_photos
        lib.delete_photos(&[p_shot], false).unwrap();
        let listed = lib.list_collections().unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].title, "海边");
        assert_eq!(listed[0].photo_count, 1);
        lib.delete_collection(created.id).unwrap();
        assert!(lib.list_collections().unwrap().is_empty());

        // People merge, hide survival across recluster, and remove-photos
        let mut emb_a = vec![0.0f32; EMBED_DIM];
        emb_a[0] = 1.0;
        let mut emb_b = vec![0.0f32; EMBED_DIM];
        emb_b[1] = 1.0;
        let db = crate::db::MobileDb::open(&data_dir.join("aperdex_mobile.db")).unwrap();
        let mk_face = |e: &[f32]| {
            let mut arr = [0.0f32; EMBED_DIM];
            arr.copy_from_slice(e);
            DetectedFace {
                det_score: 0.95,
                bbox_norm: [0.1, 0.1, 0.5, 0.5],
                face_size_px: 80.0,
                sharpness: 50.0,
                embedding: arr,
            }
        };
        db.replace_photo_faces(p1, &[mk_face(&emb_a)]).unwrap();
        db.replace_photo_faces(p2, &[mk_face(&emb_a)]).unwrap();
        drop(db);
        assert_eq!(lib.recluster_people().unwrap(), 1);
        let person_a = lib.list_people().unwrap()[0].clone();

        // Hide person & verify it stays hidden after recluster
        lib.set_person_hidden(person_a.id, true).unwrap();
        assert!(lib.list_people().unwrap().is_empty());
        assert_eq!(lib.list_hidden_people().unwrap().len(), 1);
        assert_eq!(lib.status().unwrap().hidden_people_count, 1);
        assert_eq!(lib.recluster_people().unwrap(), 1);
        assert!(lib.list_people().unwrap().is_empty());
        let hidden_id = lib.list_hidden_people().unwrap()[0].id;
        lib.set_person_hidden(hidden_id, false).unwrap();
        assert_eq!(lib.list_people().unwrap().len(), 1);

        // Remove p2 from person & verify recluster doesn't re-add it
        assert_eq!(lib.remove_photos_from_person(hidden_id, &[p2]).unwrap(), 1);
        lib.recluster_people().unwrap();
        assert!(lib.list_people().unwrap().is_empty(), "single remaining face should not re-form a 2-photo group");

        // Manual group merge + self_person_id preservation + photo.person_ids + co_occurring_ids
        let g1 = lib.ensure_person_group("张三", &[p1, p2]).unwrap();
        let g2 = lib.ensure_person_group("", &[p2]).unwrap();
        lib.set_self_person(Some(g1)).unwrap();
        let people_before = lib.list_people().unwrap();
        let p_g1 = people_before.iter().find(|p| p.id == g1).unwrap();
        assert!(p_g1.is_self);
        assert!(p_g1.co_occurring_ids.contains(&g2));
        let sr = lib
            .search(&SearchParams {
                limit: 10,
                ..Default::default()
            })
            .unwrap();
        let p2_rec = sr.results.iter().find(|r| r.id == p2).unwrap();
        assert!(p2_rec.person_ids.contains(&g1) && p2_rec.person_ids.contains(&g2));

        let merged = lib.merge_people(g1, g2).unwrap();
        assert_eq!(merged.id, g2);
        assert_eq!(merged.name, "张三");
        assert_eq!(merged.photo_count, 2);
        assert!(merged.is_self, "self_person_id should transfer to target on merge");
    }
}
