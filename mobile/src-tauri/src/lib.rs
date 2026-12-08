use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use aperdex_core::{
    CullUpdate, DeviceState, IndexStats, LibraryStatus, MobileLibrary, MobilePackSpec,
    PersonSummary, ScanProgress, SearchParams, SearchResponse, SelfCheckReport, SimilarGroup,
    ThermalState, TimelineMonth, UpdateCheckInfo,
};
use base64::Engine as _;
use tauri::{http, AppHandle, Emitter, Manager, State};

struct AppState {
    lib: Arc<MobileLibrary>,
}

#[tauri::command(rename_all = "snake_case")]
fn get_status(state: State<'_, AppState>) -> Result<LibraryStatus, String> {
    state.lib.status()
}

#[tauri::command(rename_all = "snake_case")]
fn search_photos(
    state: State<'_, AppState>,
    params: SearchParams,
) -> Result<SearchResponse, String> {
    state.lib.search(&params)
}

#[tauri::command(rename_all = "snake_case")]
fn get_similar_groups(
    state: State<'_, AppState>,
    threshold: Option<f32>,
) -> Result<Vec<SimilarGroup>, String> {
    state.lib.similar_groups(threshold.unwrap_or(0.93))
}

#[tauri::command(rename_all = "snake_case")]
fn list_people(state: State<'_, AppState>) -> Result<Vec<PersonSummary>, String> {
    state.lib.list_people()
}

#[tauri::command(rename_all = "snake_case")]
fn get_timeline(state: State<'_, AppState>) -> Result<Vec<TimelineMonth>, String> {
    state.lib.timeline_months()
}

#[tauri::command(rename_all = "snake_case")]
fn update_cull(
    state: State<'_, AppState>,
    photo_id: i64,
    rating: Option<u8>,
    rejected: Option<bool>,
    favorite: Option<bool>,
) -> Result<serde_json::Value, String> {
    let upd = CullUpdate {
        rating,
        rejected,
        favorite,
    };
    state.lib.update_cull(photo_id, &upd)?;
    Ok(serde_json::json!({ "ok": true, "photo_id": photo_id }))
}

#[tauri::command(rename_all = "snake_case")]
fn delete_photos(
    state: State<'_, AppState>,
    ids: Vec<i64>,
    remove_files: Option<bool>,
) -> Result<serde_json::Value, String> {
    let deleted = state
        .lib
        .delete_photos(&ids, remove_files.unwrap_or(false))?;
    Ok(serde_json::json!({ "ok": true, "deleted": deleted }))
}

#[tauri::command(rename_all = "snake_case")]
fn rename_person(
    state: State<'_, AppState>,
    person_id: i64,
    name: String,
) -> Result<serde_json::Value, String> {
    state.lib.rename_person(person_id, &name)?;
    Ok(serde_json::json!({ "ok": true, "person_id": person_id, "name": name }))
}

#[tauri::command(rename_all = "snake_case")]
fn set_device_state(
    state: State<'_, AppState>,
    charging: Option<bool>,
    battery_pct: Option<u8>,
    thermal: Option<ThermalState>,
    in_foreground: Option<bool>,
    charging_only_backfill: Option<bool>,
) -> Result<DeviceState, String> {
    let mut cur = state.lib.device_state();
    if let Some(v) = charging {
        cur.charging = v;
    }
    if let Some(v) = battery_pct {
        cur.battery_pct = v;
    }
    if let Some(v) = thermal {
        cur.thermal = v;
    }
    if let Some(v) = in_foreground {
        cur.in_foreground = v;
    }
    if let Some(v) = charging_only_backfill {
        cur.charging_only_backfill = v;
    }
    state.lib.set_device_state(cur)
}

#[tauri::command(rename_all = "snake_case")]
fn run_self_check(state: State<'_, AppState>) -> Result<SelfCheckReport, String> {
    state.lib.run_self_check()
}

#[tauri::command(rename_all = "snake_case")]
fn set_accel_preference(
    state: State<'_, AppState>,
    mode: String,
) -> Result<SelfCheckReport, String> {
    state.lib.set_accel_preference(&mode)
}

#[tauri::command(rename_all = "snake_case")]
fn start_pack_download(
    state: State<'_, AppState>,
    pack_id: String,
) -> Result<MobilePackSpec, String> {
    state.lib.start_pack_download(&pack_id)
}

#[tauri::command(rename_all = "snake_case")]
fn delete_pack(state: State<'_, AppState>, pack_id: String) -> Result<MobilePackSpec, String> {
    state.lib.delete_pack(&pack_id)
}

#[tauri::command(rename_all = "snake_case")]
fn check_app_update(state: State<'_, AppState>) -> Result<UpdateCheckInfo, String> {
    state.lib.check_app_update()
}

#[tauri::command(rename_all = "snake_case")]
fn index_directory(state: State<'_, AppState>, dir: String) -> Result<IndexStats, String> {
    state.lib.index_directory(PathBuf::from(dir).as_path())
}

#[tauri::command(rename_all = "snake_case")]
fn scan_device_gallery(app: AppHandle, state: State<'_, AppState>) -> Result<ScanProgress, String> {
    if !state.lib.try_begin_scan() {
        return Ok(state.lib.scan_progress());
    }

    let lib = Arc::clone(&state.lib);
    let dirs = default_gallery_dirs();
    let app_handle = app.clone();

    std::thread::Builder::new()
        .name("aperdex-indexer".to_string())
        .spawn(move || {
            let _ = lib.index_directories_with_callback(&dirs, |prog| {
                let _ = app_handle.emit("aperdex://scan-progress", prog);
            });
            let final_prog = lib.scan_progress();
            let _ = app_handle.emit("aperdex://scan-complete", &final_prog);
        })
        .map_err(|e| format!("spawn indexer thread: {e}"))?;

    Ok(state.lib.scan_progress())
}

#[tauri::command(rename_all = "snake_case")]
fn get_scan_progress(state: State<'_, AppState>) -> Result<ScanProgress, String> {
    Ok(state.lib.scan_progress())
}

#[tauri::command(rename_all = "snake_case")]
fn stop_scan(state: State<'_, AppState>) -> Result<ScanProgress, String> {
    state.lib.request_scan_stop();
    Ok(state.lib.scan_progress())
}

#[tauri::command(rename_all = "snake_case")]
fn read_image_data_url(
    state: State<'_, AppState>,
    photo_id: i64,
    full: Option<bool>,
) -> Result<String, String> {
    let (bytes, mime) = load_media_bytes(&state.lib, photo_id, full.unwrap_or(false))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

fn default_gallery_dirs() -> Vec<PathBuf> {
    #[cfg(target_os = "android")]
    {
        // Deduplicated top-level media roots (DCIM already covers DCIM/Camera).
        vec![
            PathBuf::from("/storage/emulated/0/DCIM"),
            PathBuf::from("/storage/emulated/0/Pictures"),
            PathBuf::from("/storage/emulated/0/Download"),
        ]
    }
    #[cfg(not(target_os = "android"))]
    {
        let mut out = Vec::new();
        if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
            out.push(PathBuf::from(home).join("Pictures"));
        }
        out
    }
}

fn load_media_bytes(
    lib: &MobileLibrary,
    photo_id: i64,
    full: bool,
) -> Result<(Vec<u8>, &'static str), String> {
    if !full {
        let thumb = lib.thumbnail_path(photo_id);
        if let Ok(bytes) = fs::read(&thumb) {
            return Ok((bytes, "image/jpeg"));
        }
    }
    let Some(orig_path) = lib.get_photo_path(photo_id)? else {
        return Err("photo not found".to_string());
    };
    let p = Path::new(&orig_path);
    let bytes = fs::read(p).map_err(|e| format!("read photo: {e}"))?;
    let mime = match p
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        _ => "image/jpeg",
    };
    Ok((bytes, mime))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .register_uri_scheme_protocol("aperdex", |ctx, request| {
            let app = ctx.app_handle();
            let path = request.uri().path();
            let (full, id_str) = if let Some(rest) = path.strip_prefix("/thumb/") {
                (false, rest.trim_end_matches(".jpg"))
            } else if let Some(rest) = path.strip_prefix("/photo/") {
                (true, rest)
            } else {
                return http::Response::builder()
                    .status(404)
                    .body(Vec::new())
                    .unwrap();
            };

            let Ok(photo_id) = id_str.parse::<i64>() else {
                return http::Response::builder()
                    .status(400)
                    .body(Vec::new())
                    .unwrap();
            };

            let state = app.state::<AppState>();
            match load_media_bytes(&state.lib, photo_id, full) {
                Ok((bytes, mime)) => http::Response::builder()
                    .status(200)
                    .header("Content-Type", mime)
                    .header("Access-Control-Allow-Origin", "*")
                    .body(bytes)
                    .unwrap(),
                Err(_) => http::Response::builder()
                    .status(404)
                    .body(Vec::new())
                    .unwrap(),
            }
        })
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("./aperdex_mobile_data"));
            let models_dir = data_dir.join("models");
            let lib = MobileLibrary::open(&data_dir, Some(&models_dir))
                .expect("failed to initialize Aperdex mobile core");
            app.manage(AppState { lib: Arc::new(lib) });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_status,
            search_photos,
            get_similar_groups,
            list_people,
            get_timeline,
            update_cull,
            delete_photos,
            rename_person,
            set_device_state,
            run_self_check,
            set_accel_preference,
            start_pack_download,
            delete_pack,
            check_app_update,
            index_directory,
            scan_device_gallery,
            get_scan_progress,
            stop_scan,
            read_image_data_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running Aperdex Mobile");
}
