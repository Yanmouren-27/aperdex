use std::fs;
#[cfg(not(target_os = "android"))]
use std::path::Path;
use std::path::PathBuf;
use std::sync::Arc;

#[cfg(target_os = "android")]
mod android_gallery;
#[cfg(target_os = "android")]
use android_gallery::AndroidGallery;
use aperdex_core::PhotoPermissionStatus;
#[cfg(target_os = "android")]
use aperdex_core::PhotoSource;
use aperdex_core::{
    CullUpdate, DeviceState, IndexStats, LibraryStatus, MobileLibrary, MobilePackSpec,
    PersonSummary, ScanProgress, SearchParams, SearchResponse, SelfCheckReport, SimilarGroup,
    ThermalState, TimelineMonth, UpdateCheckInfo,
};
use base64::Engine as _;
use tauri::{http, AppHandle, Emitter, Manager, State};

#[derive(Clone)]
struct AppState {
    lib: Arc<MobileLibrary>,
    #[cfg(target_os = "android")]
    gallery: AndroidGallery,
}

impl AppState {
    fn require_access(&self) -> Result<(), String> {
        #[cfg(target_os = "android")]
        self.gallery.require_access()?;
        Ok(())
    }
}

#[tauri::command(rename_all = "snake_case")]
async fn gallery_access(
    state: State<'_, AppState>,
    ask: bool,
) -> Result<PhotoPermissionStatus, String> {
    #[cfg(target_os = "android")]
    {
        let state = state.inner().clone();
        return tauri::async_runtime::spawn_blocking(move || {
            state.gallery.refresh_access(&state.lib, ask)
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (state, ask);
        Ok(PhotoPermissionStatus::Authorized)
    }
}

#[tauri::command]
async fn open_gallery_settings(state: State<'_, AppState>) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        let gallery = state.gallery.clone();
        return tauri::async_runtime::spawn_blocking(move || gallery.open_settings())
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = state;
        Err("仅适用于 Android".into())
    }
}

#[tauri::command(rename_all = "snake_case")]
fn get_status(state: State<'_, AppState>) -> Result<LibraryStatus, String> {
    state.lib.status_for_access(state.require_access().is_ok())
}

#[tauri::command(rename_all = "snake_case")]
async fn search_photos(
    state: State<'_, AppState>,
    params: SearchParams,
) -> Result<SearchResponse, String> {
    state.require_access()?;
    let lib = Arc::clone(&state.lib);
    tauri::async_runtime::spawn_blocking(move || lib.search(&params))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
async fn get_similar_groups(
    state: State<'_, AppState>,
    threshold: Option<f32>,
) -> Result<Vec<SimilarGroup>, String> {
    state.require_access()?;
    let lib = Arc::clone(&state.lib);
    tauri::async_runtime::spawn_blocking(move || lib.similar_groups(threshold.unwrap_or(0.93)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
fn list_people(state: State<'_, AppState>) -> Result<Vec<PersonSummary>, String> {
    state.require_access()?;
    state.lib.list_people()
}

#[tauri::command(rename_all = "snake_case")]
fn get_timeline(state: State<'_, AppState>) -> Result<Vec<TimelineMonth>, String> {
    state.require_access()?;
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
    state.require_access()?;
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
    state.require_access()?;
    #[cfg(target_os = "android")]
    if remove_files == Some(true) {
        return Err("仅支持从 Aperdex 索引移除，系统相册原片会保留".into());
    }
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
    state.require_access()?;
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
async fn run_self_check(state: State<'_, AppState>) -> Result<SelfCheckReport, String> {
    let lib = Arc::clone(&state.lib);
    tauri::async_runtime::spawn_blocking(move || lib.run_self_check())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
async fn set_accel_preference(
    state: State<'_, AppState>,
    mode: String,
) -> Result<SelfCheckReport, String> {
    let lib = Arc::clone(&state.lib);
    tauri::async_runtime::spawn_blocking(move || lib.set_accel_preference(&mode))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
async fn reload_models(state: State<'_, AppState>) -> Result<SelfCheckReport, String> {
    let lib = Arc::clone(&state.lib);
    tauri::async_runtime::spawn_blocking(move || lib.reload_models())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
async fn recluster_people(state: State<'_, AppState>) -> Result<usize, String> {
    state.require_access()?;
    let lib = Arc::clone(&state.lib);
    tauri::async_runtime::spawn_blocking(move || lib.recluster_people())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
fn start_pack_download(
    state: State<'_, AppState>,
    pack_id: String,
) -> Result<MobilePackSpec, String> {
    state.lib.start_pack_download(&pack_id)
}

#[tauri::command(rename_all = "snake_case")]
async fn delete_pack(state: State<'_, AppState>, pack_id: String) -> Result<MobilePackSpec, String> {
    let lib = Arc::clone(&state.lib);
    tauri::async_runtime::spawn_blocking(move || lib.delete_pack(&pack_id))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
async fn check_app_update(state: State<'_, AppState>) -> Result<UpdateCheckInfo, String> {
    let lib = Arc::clone(&state.lib);
    tauri::async_runtime::spawn_blocking(move || lib.check_app_update())
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command(rename_all = "snake_case")]
fn index_directory(state: State<'_, AppState>, dir: String) -> Result<IndexStats, String> {
    #[cfg(target_os = "android")]
    {
        let _ = (state, dir);
        Err("请通过系统相册选择照片".into())
    }
    #[cfg(not(target_os = "android"))]
    state.lib.index_directory(PathBuf::from(dir).as_path())
}

#[cfg(target_os = "android")]
#[tauri::command(rename_all = "snake_case")]
async fn scan_device_gallery(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ScanProgress, String> {
    state.require_access()?;
    let lib = Arc::clone(&state.lib);
    let gallery = state.gallery.clone();
    if lib.scan_progress().running {
        return Ok(lib.scan_progress());
    }
    // index_source owns the scan slot. Wait only for its first progress or a startup error.
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("aperdex-media-store".into())
        .spawn(move || {
            let _scan = match gallery.begin_scan() {
                Ok(guard) => guard,
                Err(reason) => {
                    let _ = tx.send(Err(reason));
                    return;
                }
            };
            let mut started = false;
            let mut last_emit = std::time::Instant::now();
            let result = lib.index_source(&gallery, |p| {
                if !started {
                    started = true;
                    let _ = tx.send(Ok(p.clone()));
                }
                if p.running
                    && (p.processed <= 1 || last_emit.elapsed().as_millis() >= 200)
                    && gallery.require_access().is_ok()
                {
                    let _ = app.emit("aperdex://scan-progress", p);
                    last_emit = std::time::Instant::now();
                }
            });
            if started && gallery.require_access().is_ok() {
                let _ = app.emit("aperdex://scan-complete", lib.scan_progress());
            } else if let Err(reason) = result {
                let _ = tx.send(Err(reason));
            }
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || rx.recv().map_err(|e| e.to_string())?)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(target_os = "android"))]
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
    state.require_access()?;
    Ok(state.lib.scan_progress())
}

#[tauri::command(rename_all = "snake_case")]
fn stop_scan(state: State<'_, AppState>) -> Result<ScanProgress, String> {
    state.require_access()?;
    state.lib.request_scan_stop();
    Ok(state.lib.scan_progress())
}

#[tauri::command(rename_all = "snake_case")]
async fn read_face_avatar_data_url(
    state: State<'_, AppState>,
    face_id: i64,
) -> Result<String, String> {
    state.require_access()?;
    let path = state.lib.face_avatar_path(face_id);
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        fs::read(&path).map_err(|e| format!("read face avatar: {e}"))
    })
    .await
    .map_err(|e| e.to_string())??;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:image/jpeg;base64,{b64}"))
}

#[tauri::command(rename_all = "snake_case")]
async fn read_image_data_url(
    state: State<'_, AppState>,
    photo_id: i64,
    full: Option<bool>,
) -> Result<String, String> {
    let state = state.inner().clone();
    let (bytes, mime) = tauri::async_runtime::spawn_blocking(move || {
        load_media_bytes(&state, photo_id, full.unwrap_or(false))
    })
    .await
    .map_err(|e| e.to_string())??;
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

#[cfg(not(target_os = "android"))]
fn default_gallery_dirs() -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
        out.push(PathBuf::from(home).join("Pictures"));
    }
    out
}

fn load_media_bytes(
    state: &AppState,
    photo_id: i64,
    full: bool,
) -> Result<(Vec<u8>, &'static str), String> {
    state.require_access()?;
    let lib = &state.lib;
    #[cfg(target_os = "android")]
    let key = match lib.get_asset_key(photo_id)? {
        Some((kind, key)) if kind == state.gallery.source_kind() => key,
        _ => return Err("找不到这张照片".into()),
    };
    if !full {
        let thumb = lib.thumbnail_path(photo_id);
        if let Ok(bytes) = fs::read(&thumb) {
            return Ok((bytes, "image/jpeg"));
        }
    }
    #[cfg(target_os = "android")]
    {
        if full {
            return state.gallery.image(&key, 0);
        }
        Ok((state.gallery.read_thumbnail(&key, 320)?, "image/jpeg"))
    }
    #[cfg(not(target_os = "android"))]
    {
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
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "android")]
    let builder = builder.plugin(android_gallery::init());
    builder
        .register_asynchronous_uri_scheme_protocol("aperdex", |ctx, request, responder| {
            let state = ctx.app_handle().state::<AppState>().inner().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let path = request.uri().path();
                if let Some(rest) = path.strip_prefix("/face/") {
                    let id_str = rest.trim_end_matches(".jpg");
                    if let Ok(face_id) = id_str.parse::<i64>() {
                        if state.require_access().is_ok() {
                            if let Ok(bytes) = fs::read(state.lib.face_avatar_path(face_id)) {
                                return responder.respond(
                                    http::Response::builder()
                                        .status(200)
                                        .header("Content-Type", "image/jpeg")
                                        .header("Cache-Control", "no-store")
                                        .body(bytes)
                                        .unwrap(),
                                );
                            }
                        }
                    }
                    return responder.respond(
                        http::Response::builder()
                            .status(404)
                            .body(Vec::<u8>::new())
                            .unwrap(),
                    );
                }
                let (full, id_str) = if let Some(rest) = path.strip_prefix("/thumb/") {
                    (false, rest.trim_end_matches(".jpg"))
                } else if let Some(rest) = path.strip_prefix("/photo/") {
                    (true, rest)
                } else {
                    return responder.respond(
                        http::Response::builder()
                            .status(404)
                            .body(Vec::<u8>::new())
                            .unwrap(),
                    );
                };

                let Ok(photo_id) = id_str.parse::<i64>() else {
                    return responder.respond(
                        http::Response::builder()
                            .status(400)
                            .body(Vec::<u8>::new())
                            .unwrap(),
                    );
                };

                responder.respond(match load_media_bytes(&state, photo_id, full) {
                    Ok((bytes, mime)) => http::Response::builder()
                        .status(200)
                        .header("Content-Type", mime)
                        .header("Cache-Control", "no-store")
                        .body(bytes)
                        .unwrap(),
                    Err(_) => http::Response::builder()
                        .status(404)
                        .body(Vec::new())
                        .unwrap(),
                });
            });
        })
        .setup(|app| {
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| PathBuf::from("./aperdex_mobile_data"));
            let models_dir = data_dir.join("models");
            let lib = Arc::new(
                MobileLibrary::open_deferred(&data_dir, Some(&models_dir))
                    .expect("failed to initialize Aperdex mobile core"),
            );
            let lib_warmup = Arc::clone(&lib);
            let app_warmup = app.handle().clone();
            let _ = std::thread::Builder::new()
                .name("aperdex-model-warmup".to_string())
                .spawn(move || {
                    if let Ok(report) = lib_warmup.reload_models() {
                        let _ = app_warmup.emit("aperdex://models-ready", &report);
                    }
                });
            app.manage(AppState {
                lib,
                #[cfg(target_os = "android")]
                gallery: app.state::<AndroidGallery>().inner().clone(),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            gallery_access,
            open_gallery_settings,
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
            reload_models,
            recluster_people,
            set_accel_preference,
            start_pack_download,
            delete_pack,
            check_app_update,
            index_directory,
            scan_device_gallery,
            get_scan_progress,
            stop_scan,
            read_image_data_url,
            read_face_avatar_data_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running Aperdex Mobile");
}
