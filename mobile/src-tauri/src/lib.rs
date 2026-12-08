use std::path::PathBuf;
use std::sync::Arc;

use aperdex_core::{
    CullUpdate, DeviceState, IndexStats, LibraryStatus, MobileLibrary, PersonSummary,
    SearchParams, SearchResponse, SelfCheckReport, SimilarGroup, TimelineMonth,
};
use tauri::{Manager, State};

struct AppState {
    lib: Arc<MobileLibrary>,
}

#[tauri::command]
fn get_status(state: State<'_, AppState>) -> Result<LibraryStatus, String> {
    state.lib.status()
}

#[tauri::command]
fn search_photos(
    state: State<'_, AppState>,
    params: SearchParams,
) -> Result<SearchResponse, String> {
    state.lib.search(&params)
}

#[tauri::command]
fn get_similar_groups(
    state: State<'_, AppState>,
    threshold: Option<f32>,
) -> Result<Vec<SimilarGroup>, String> {
    state.lib.similar_groups(threshold.unwrap_or(0.93))
}

#[tauri::command]
fn list_people(state: State<'_, AppState>) -> Result<Vec<PersonSummary>, String> {
    state.lib.list_people()
}

#[tauri::command]
fn get_timeline(state: State<'_, AppState>) -> Result<Vec<TimelineMonth>, String> {
    state.lib.timeline_months()
}

#[tauri::command]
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

#[tauri::command]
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

#[tauri::command]
fn rename_person(
    state: State<'_, AppState>,
    person_id: i64,
    name: String,
) -> Result<serde_json::Value, String> {
    state.lib.rename_person(person_id, &name)?;
    Ok(serde_json::json!({ "ok": true, "person_id": person_id, "name": name }))
}

#[tauri::command]
fn set_device_state(
    state: State<'_, AppState>,
    device: DeviceState,
) -> Result<DeviceState, String> {
    state.lib.set_device_state(device)
}

#[tauri::command]
fn run_self_check(state: State<'_, AppState>) -> Result<SelfCheckReport, String> {
    state.lib.run_self_check()
}

#[tauri::command]
fn index_directory(state: State<'_, AppState>, dir: String) -> Result<IndexStats, String> {
    state.lib.index_directory(PathBuf::from(dir).as_path())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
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
            index_directory
        ])
        .run(tauri::generate_context!())
        .expect("error while running Aperdex Mobile");
}
