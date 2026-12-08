pub mod color;
pub mod db;
pub mod engine;
pub mod ffi;
pub mod inference;
pub mod packs;
pub mod preprocess;
pub mod tokenizer;
pub mod types;

pub use engine::MobileLibrary;
pub use types::{
    AccelBackend, BackendOption, CullUpdate, DeviceState, IndexStats, LibraryStatus,
    MobilePackSpec, PersonSummary, PhotoRecord, ScanProgress, SearchParams, SearchResponse,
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
    use crate::types::{CullUpdate, DeviceState, SearchParams, ThermalState, MAX_TEXT_LEN, VISION_EDGE};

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
        assert!(warm_score > 0.75, "expected high warm score, got {warm_score}");
        assert!(blue_score < 0.05, "expected near-zero blue score, got {blue_score}");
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
        assert!(matches!(evaluate_throttle(&hot), ThrottleDecision::Pause { .. }));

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

        make_solid_photo(&photos_dir.join("sunset_a.jpg"), 225, 110, 45, 160, 100, false);
        make_solid_photo(&photos_dir.join("sunset_b.jpg"), 226, 111, 46, 160, 100, true);
        make_solid_photo(&photos_dir.join("ocean_portrait.jpg"), 30, 110, 210, 100, 160, true);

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
        make_solid_photo(&photos_dir.join("ocean_trip.jpg"), 32, 110, 214, 160, 120, true);
        std::fs::write(photos_dir.join("corrupt_broken.jpg"), b"\xff\xd8\xff\xe0broken-data")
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
}
