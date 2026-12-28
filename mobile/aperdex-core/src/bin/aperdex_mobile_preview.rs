use std::collections::HashMap;
use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use aperdex_core::{CullUpdate, DeviceState, MobileLibrary, SearchParams};
use serde::Deserialize;
use tiny_http::{Header, Method, Response, Server, StatusCode};

#[derive(Deserialize)]
struct DeleteReq {
    ids: Vec<i64>,
    #[serde(default)]
    remove_files: bool,
}

#[derive(Deserialize)]
struct RenamePersonReq {
    name: String,
}

#[derive(Deserialize)]
struct IndexReq {
    dir: String,
}

#[derive(Deserialize)]
struct AccelPrefReq {
    mode: String,
}

fn main() {
    let args: Vec<String> = env::args().collect();
    let port = flag_value(&args, "--port")
        .and_then(|s| s.parse::<u16>().ok())
        .unwrap_or(8766);

    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let ui_dir = flag_value(&args, "--ui")
        .map(PathBuf::from)
        .unwrap_or_else(|| resolve_default_ui_dir(&cwd));
    let data_dir = flag_value(&args, "--data")
        .map(PathBuf::from)
        .unwrap_or_else(|| cwd.join("mobile").join(".preview-data"));
    let models_dir = flag_value(&args, "--models")
        .map(PathBuf::from)
        .or_else(|| {
            let candidate = cwd.join("models");
            candidate.is_dir().then_some(candidate)
        });
    let photos_dir = flag_value(&args, "--photos").map(PathBuf::from);
    let seed_people = args.iter().any(|a| a == "--seed-people");

    let lib = Arc::new(
        MobileLibrary::open(&data_dir, models_dir.as_deref())
            .expect("failed to initialize Aperdex mobile library"),
    );

    if let Some(ref pdir) = photos_dir {
        match lib.index_directory(pdir) {
            Ok(st) => {
                println!(
                    "[aperdex-mobile] indexed {} photos (skipped {}) from {} in {:.1}ms",
                    st.indexed,
                    st.skipped,
                    pdir.display(),
                    st.elapsed_ms
                );
            }
            Err(e) => eprintln!("[aperdex-mobile] index error: {e}"),
        }
    }

    if seed_people && lib.list_people().map(|v| v.is_empty()).unwrap_or(false) {
        if let Ok(sr) = lib.search(&SearchParams {
            limit: 24,
            ..Default::default()
        }) {
            let ids: Vec<i64> = sr.results.iter().map(|p| p.id).collect();
            if ids.len() >= 10 {
                // Seed overlapping co-occurrences so the orbital galaxy renders real satellites.
                let _ = lib.ensure_person_group("旅伴 A", &[ids[0], ids[1], ids[2], ids[3], ids[4]]);
                let _ = lib.ensure_person_group("旅伴 B", &[ids[1], ids[2], ids[5], ids[6]]);
                let _ = lib.ensure_person_group("林清", &[ids[2], ids[5], ids[7]]);
                let _ = lib.ensure_person_group("", &[ids[3], ids[8], ids[9]]);
                if let Some(first) = lib.list_people().ok().and_then(|v| v.first().map(|p| p.id)) {
                    let _ = lib.set_self_person(Some(first));
                }
            } else if ids.len() >= 6 {
                let _ = lib.ensure_person_group("旅伴 A", &[ids[0], ids[1], ids[2]]);
                let _ = lib.ensure_person_group("旅伴 B", &[ids[1], ids[3], ids[4]]);
                if ids.len() >= 9 {
                    let _ = lib.ensure_person_group("", &[ids[4], ids[6], ids[7], ids[8]]);
                }
            } else if !ids.is_empty() {
                let _ = lib.ensure_person_group("旅伴 A", &ids);
            }
        }
    }

    let addr = format!("127.0.0.1:{port}");
    let server = Server::http(&addr).expect("failed to bind HTTP server");
    println!(
        "[aperdex-mobile] preview server listening on http://{addr} (ui: {})",
        ui_dir.display()
    );

    for request in server.incoming_requests() {
        let method = request.method().clone();
        let raw_url = request.url().to_string();
        let (path, query_str) = raw_url.split_once('?').unwrap_or((&raw_url, ""));
        let query = parse_query(query_str);

        if path.starts_with("/api/") {
            handle_api(&lib, photos_dir.as_deref(), &method, path, &query, request);
        } else if let Some(id_str) = path.strip_prefix("/face/") {
            serve_face_avatar(&lib, id_str, request);
        } else if let Some(id_str) = path.strip_prefix("/thumb/") {
            serve_thumb(&lib, id_str, request);
        } else if let Some(id_str) = path.strip_prefix("/photo/") {
            serve_full_photo(&lib, id_str, request);
        } else {
            serve_static(&ui_dir, path, request);
        }
    }
}

fn handle_api(
    lib: &Arc<MobileLibrary>,
    default_photos_dir: Option<&Path>,
    method: &Method,
    path: &str,
    query: &HashMap<String, String>,
    mut request: tiny_http::Request,
) {
    match (method, path) {
        (Method::Get, "/api/status") => respond_json_result(request, lib.status()),
        (Method::Get, "/api/search") => {
            let person_ids = query
                .get("person_ids")
                .map(|raw| {
                    raw.split(',')
                        .filter_map(|s| s.trim().parse::<i64>().ok())
                        .collect::<Vec<_>>()
                })
                .unwrap_or_default();
            let params = SearchParams {
                q: query.get("q").cloned().unwrap_or_default(),
                album: query.get("album").cloned().filter(|s| !s.is_empty()),
                orientation: query.get("orientation").cloned().filter(|s| !s.is_empty()),
                color: query.get("color").cloned().filter(|s| !s.is_empty()),
                ym: query.get("ym").cloned().filter(|s| !s.is_empty()),
                cull: query.get("cull").cloned().filter(|s| !s.is_empty()),
                favorites_only: query
                    .get("favorites")
                    .map(|v| v == "1" || v == "true")
                    .unwrap_or(false),
                screenshots_only: query
                    .get("screenshots")
                    .map(|v| v == "1" || v == "true")
                    .unwrap_or(false),
                person_id: query.get("person_id").and_then(|v| v.parse::<i64>().ok()),
                person_ids,
                limit: query
                    .get("limit")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(60),
                offset: query
                    .get("offset")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(0),
            };
            respond_json_result(request, lib.search(&params));
        }
        (Method::Get, "/api/similar") => {
            let thr = query
                .get("threshold")
                .and_then(|v| v.parse::<f32>().ok())
                .unwrap_or(0.93);
            respond_json_result(request, lib.similar_groups(thr));
        }
        (Method::Get, "/api/people") => respond_json_result(request, lib.list_people()),
        (Method::Get, "/api/timeline") => respond_json_result(request, lib.timeline_months()),
        (Method::Get, "/api/scan/progress") => respond_json_result(request, Ok(lib.scan_progress())),
        (Method::Post, "/api/scan/stop") => {
            lib.request_scan_stop();
            respond_json_result(request, Ok(lib.scan_progress()));
        }
        (Method::Post, "/api/scan/start") => {
            if lib.try_begin_scan() {
                let lib_bg = Arc::clone(lib);
                let roots = default_photos_dir
                    .map(|p| vec![p.to_path_buf()])
                    .unwrap_or_default();
                let _ = std::thread::Builder::new()
                    .name("aperdex-preview-indexer".to_string())
                    .spawn(move || {
                        let _ = lib_bg.index_directories_with_callback(&roots, |_| {});
                    });
            }
            respond_json_result(request, Ok(lib.scan_progress()));
        }
        (Method::Get, "/api/update/check") => respond_json_result(request, lib.check_app_update()),
        (Method::Post, "/api/self-check") => respond_json_result(request, lib.run_self_check()),
        (Method::Post, "/api/models/reload") => respond_json_result(request, lib.reload_models()),
        (Method::Post, "/api/people/recluster") => {
            let res = lib
                .recluster_people()
                .map(|count| serde_json::json!({ "ok": true, "people": count }));
            respond_json_result(request, res);
        }
        (Method::Post, "/api/people/clear-faces") => {
            let res = lib
                .clear_face_data()
                .map(|deleted| serde_json::json!({ "ok": true, "deleted_faces": deleted }));
            respond_json_result(request, res);
        }
        (Method::Post, "/api/people/recognition") => {
            let body = read_body(&mut request);
            let res = serde_json::from_str::<serde_json::Value>(&body)
                .map_err(|e| format!("bad recognition json: {e}"))
                .and_then(|v| {
                    v.get("enabled")
                        .and_then(|b| b.as_bool())
                        .ok_or_else(|| "missing enabled".to_string())
                })
                .and_then(|enabled| lib.set_face_recognition_enabled(enabled));
            respond_json_result(request, res);
        }
        (Method::Post, "/api/photos/restore-deleted") => {
            respond_json_result(request, lib.restore_deleted_photos());
        }
        (Method::Post, "/api/photos/by-ids") => {
            let body = read_body(&mut request);
            let res = serde_json::from_str::<serde_json::Value>(&body)
                .map_err(|e| format!("bad ids json: {e}"))
                .map(|v| {
                    v.get("ids")
                        .and_then(|a| a.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_i64()).collect::<Vec<i64>>())
                        .unwrap_or_default()
                })
                .and_then(|ids| lib.photos_by_ids(&ids));
            respond_json_result(request, res);
        }
        (Method::Post, "/api/accel/preference") => {
            let body = read_body(&mut request);
            let res = serde_json::from_str::<AccelPrefReq>(&body)
                .map_err(|e| format!("bad accel pref json: {e}"))
                .and_then(|req| lib.set_accel_preference(&req.mode));
            respond_json_result(request, res);
        }
        (Method::Post, p) if p.starts_with("/api/packs/") && p.ends_with("/download") => {
            let pid = p
                .trim_start_matches("/api/packs/")
                .trim_end_matches("/download");
            respond_json_result(request, lib.start_pack_download(pid));
        }
        (Method::Post, p) if p.starts_with("/api/packs/") && p.ends_with("/cancel") => {
            let pid = p
                .trim_start_matches("/api/packs/")
                .trim_end_matches("/cancel");
            respond_json_result(request, lib.cancel_pack_download(pid));
        }
        (Method::Post, p) if p.starts_with("/api/packs/") && p.ends_with("/delete") => {
            let pid = p
                .trim_start_matches("/api/packs/")
                .trim_end_matches("/delete");
            respond_json_result(request, lib.delete_pack(pid));
        }
        (Method::Post, "/api/device") => {
            let body = read_body(&mut request);
            let res = serde_json::from_str::<DeviceState>(&body)
                .map_err(|e| format!("bad device json: {e}"))
                .and_then(|st| lib.set_device_state(st));
            respond_json_result(request, res);
        }
        (Method::Post, "/api/index") => {
            let body = read_body(&mut request);
            let res = serde_json::from_str::<IndexReq>(&body)
                .map_err(|e| format!("bad index json: {e}"))
                .and_then(|req| lib.index_directory(Path::new(&req.dir)));
            respond_json_result(request, res);
        }
        (Method::Post, "/api/photos/delete") => {
            let body = read_body(&mut request);
            let res = serde_json::from_str::<DeleteReq>(&body)
                .map_err(|e| format!("bad delete json: {e}"))
                .and_then(|req| lib.delete_photos(&req.ids, req.remove_files))
                .map(|deleted| serde_json::json!({ "ok": true, "deleted": deleted }));
            respond_json_result(request, res);
        }
        (Method::Post, p) if p.starts_with("/api/cull/") => {
            let id_str = p.trim_start_matches("/api/cull/");
            let body = read_body(&mut request);
            let res = id_str
                .parse::<i64>()
                .map_err(|_| "invalid photo id".to_string())
                .and_then(|id| {
                    let upd = serde_json::from_str::<CullUpdate>(&body)
                        .map_err(|e| format!("bad cull json: {e}"))?;
                    lib.update_cull(id, &upd)?;
                    Ok(serde_json::json!({ "ok": true, "photo_id": id }))
                });
            respond_json_result(request, res);
        }
        (Method::Post, p) if p.starts_with("/api/people/") && p.ends_with("/rename") => {
            let mid = p
                .trim_start_matches("/api/people/")
                .trim_end_matches("/rename");
            let body = read_body(&mut request);
            let res = mid
                .parse::<i64>()
                .map_err(|_| "invalid person id".to_string())
                .and_then(|pid| {
                    let req = serde_json::from_str::<RenamePersonReq>(&body)
                        .map_err(|e| format!("bad rename json: {e}"))?;
                    lib.rename_person(pid, &req.name)?;
                    Ok(serde_json::json!({ "ok": true, "person_id": pid, "name": req.name }))
                });
            respond_json_result(request, res);
        }
        (Method::Get, "/api/people/hidden") => {
            respond_json_result(request, lib.list_hidden_people());
        }
        (Method::Post, "/api/people/merge") => {
            let body = read_body(&mut request);
            let res = serde_json::from_str::<serde_json::Value>(&body)
                .map_err(|e| format!("bad merge json: {e}"))
                .and_then(|v| {
                    let src = v
                        .get("source_id")
                        .and_then(|x| x.as_i64())
                        .ok_or_else(|| "missing source_id".to_string())?;
                    let dst = v
                        .get("target_id")
                        .and_then(|x| x.as_i64())
                        .ok_or_else(|| "missing target_id".to_string())?;
                    lib.merge_people(src, dst)
                });
            respond_json_result(request, res);
        }
        (Method::Post, p) if p.starts_with("/api/people/") && p.ends_with("/remove-photos") => {
            let mid = p
                .trim_start_matches("/api/people/")
                .trim_end_matches("/remove-photos");
            let body = read_body(&mut request);
            let res = mid
                .parse::<i64>()
                .map_err(|_| "invalid person id".to_string())
                .and_then(|pid| {
                    let v = serde_json::from_str::<serde_json::Value>(&body)
                        .map_err(|e| format!("bad remove-photos json: {e}"))?;
                    let photo_ids: Vec<i64> = v
                        .get("photo_ids")
                        .and_then(|a| a.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_i64()).collect())
                        .unwrap_or_default();
                    let removed = lib.remove_photos_from_person(pid, &photo_ids)?;
                    Ok(serde_json::json!({ "ok": true, "removed": removed }))
                });
            respond_json_result(request, res);
        }
        (Method::Post, p) if p.starts_with("/api/people/") && p.ends_with("/hide") => {
            let mid = p
                .trim_start_matches("/api/people/")
                .trim_end_matches("/hide");
            let body = read_body(&mut request);
            let res = mid
                .parse::<i64>()
                .map_err(|_| "invalid person id".to_string())
                .and_then(|pid| {
                    let v = serde_json::from_str::<serde_json::Value>(&body)
                        .map_err(|e| format!("bad hide json: {e}"))?;
                    let hidden = v.get("hidden").and_then(|b| b.as_bool()).unwrap_or(true);
                    lib.set_person_hidden(pid, hidden)?;
                    Ok(serde_json::json!({ "ok": true, "person_id": pid, "hidden": hidden }))
                });
            respond_json_result(request, res);
        }
        (Method::Post, "/api/people/self") => {
            let body = read_body(&mut request);
            let res = serde_json::from_str::<serde_json::Value>(&body)
                .map_err(|e| format!("bad self person json: {e}"))
                .and_then(|v| {
                    let pid = v.get("person_id").and_then(|x| x.as_i64());
                    lib.set_self_person(pid)?;
                    Ok(serde_json::json!({ "ok": true, "self_person_id": pid }))
                });
            respond_json_result(request, res);
        }
        (Method::Get, "/api/collections") => {
            respond_json_result(request, lib.list_collections());
        }
        (Method::Post, "/api/collections") => {
            let body = read_body(&mut request);
            let res = serde_json::from_str::<serde_json::Value>(&body)
                .map_err(|e| format!("bad collection json: {e}"))
                .and_then(|v| {
                    let title = v
                        .get("title")
                        .and_then(|s| s.as_str())
                        .unwrap_or_default();
                    let photo_ids: Vec<i64> = v
                        .get("photo_ids")
                        .and_then(|a| a.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_i64()).collect())
                        .unwrap_or_default();
                    lib.create_collection(title, &photo_ids)
                });
            respond_json_result(request, res);
        }
        (Method::Get, p) if p.starts_with("/api/collections/") && p.ends_with("/photos") => {
            let mid = p
                .trim_start_matches("/api/collections/")
                .trim_end_matches("/photos");
            let res = mid
                .parse::<i64>()
                .map_err(|_| "invalid collection id".to_string())
                .and_then(|cid| {
                    let offset = query
                        .get("offset")
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(0);
                    let limit = query
                        .get("limit")
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(120);
                    let (total, results) = lib.collection_photos(cid, offset, limit)?;
                    let has_more = offset.saturating_add(results.len()) < total;
                    Ok(serde_json::json!({
                        "results": results,
                        "total_in_scope": total,
                        "has_more": has_more
                    }))
                });
            respond_json_result(request, res);
        }
        (Method::Post, p) if p.starts_with("/api/collections/") && p.ends_with("/rename") => {
            let mid = p
                .trim_start_matches("/api/collections/")
                .trim_end_matches("/rename");
            let body = read_body(&mut request);
            let res = mid
                .parse::<i64>()
                .map_err(|_| "invalid collection id".to_string())
                .and_then(|cid| {
                    let v = serde_json::from_str::<serde_json::Value>(&body)
                        .map_err(|e| format!("bad rename json: {e}"))?;
                    let title = v.get("title").and_then(|s| s.as_str()).unwrap_or_default();
                    lib.rename_collection(cid, title)?;
                    Ok(serde_json::json!({ "ok": true, "collection_id": cid, "title": title }))
                });
            respond_json_result(request, res);
        }
        (Method::Post, p) if p.starts_with("/api/collections/") && p.ends_with("/cover") => {
            let mid = p
                .trim_start_matches("/api/collections/")
                .trim_end_matches("/cover");
            let body = read_body(&mut request);
            let res = mid
                .parse::<i64>()
                .map_err(|_| "invalid collection id".to_string())
                .and_then(|cid| {
                    let v = serde_json::from_str::<serde_json::Value>(&body)
                        .map_err(|e| format!("bad cover json: {e}"))?;
                    let photo_id = v.get("photo_id").and_then(|x| x.as_i64());
                    lib.set_collection_cover(cid, photo_id)?;
                    Ok(serde_json::json!({ "ok": true, "collection_id": cid, "cover_photo_id": photo_id }))
                });
            respond_json_result(request, res);
        }
        (Method::Post, p) if p.starts_with("/api/collections/") && p.ends_with("/delete") => {
            let mid = p
                .trim_start_matches("/api/collections/")
                .trim_end_matches("/delete");
            let res = mid
                .parse::<i64>()
                .map_err(|_| "invalid collection id".to_string())
                .and_then(|cid| {
                    lib.delete_collection(cid)?;
                    Ok(serde_json::json!({ "ok": true, "collection_id": cid }))
                });
            respond_json_result(request, res);
        }
        (Method::Post, p) if p.starts_with("/api/collections/") && p.ends_with("/photos") => {
            let mid = p
                .trim_start_matches("/api/collections/")
                .trim_end_matches("/photos");
            let body = read_body(&mut request);
            let res = mid
                .parse::<i64>()
                .map_err(|_| "invalid collection id".to_string())
                .and_then(|cid| {
                    let v = serde_json::from_str::<serde_json::Value>(&body)
                        .map_err(|e| format!("bad collection photos json: {e}"))?;
                    let add_ids: Vec<i64> = v
                        .get("add_ids")
                        .and_then(|a| a.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_i64()).collect())
                        .unwrap_or_default();
                    let remove_ids: Vec<i64> = v
                        .get("remove_ids")
                        .and_then(|a| a.as_array())
                        .map(|a| a.iter().filter_map(|x| x.as_i64()).collect())
                        .unwrap_or_default();
                    lib.update_collection_photos(cid, &add_ids, &remove_ids)
                });
            respond_json_result(request, res);
        }
        _ => {
            let _ = request.respond(json_response(
                404,
                serde_json::json!({ "error": "not found" }).to_string(),
            ));
        }
    }
}

fn serve_face_avatar(lib: &MobileLibrary, id_str: &str, request: tiny_http::Request) {
    let Ok(face_id) = id_str.trim_end_matches(".jpg").parse::<i64>() else {
        let _ = request.respond(Response::from_string("bad id").with_status_code(StatusCode(400)));
        return;
    };
    let avatar = lib.face_avatar_path(face_id);
    if let Ok(bytes) = fs::read(&avatar) {
        let _ = request.respond(binary_response(bytes, "image/jpeg"));
    } else {
        let _ = request.respond(Response::from_string("not found").with_status_code(StatusCode(404)));
    }
}

fn serve_thumb(lib: &MobileLibrary, id_str: &str, request: tiny_http::Request) {
    let Ok(id) = id_str.trim_end_matches(".jpg").parse::<i64>() else {
        let _ = request.respond(Response::from_string("bad id").with_status_code(StatusCode(400)));
        return;
    };
    let thumb = lib.thumbnail_path(id);
    if let Ok(bytes) = fs::read(&thumb) {
        let _ = request.respond(binary_response(bytes, "image/jpeg"));
    } else if let Ok(Some(orig)) = lib.get_photo_path(id) {
        serve_file_bytes(Path::new(&orig), request);
    } else {
        let _ = request.respond(Response::from_string("not found").with_status_code(StatusCode(404)));
    }
}

fn serve_full_photo(lib: &MobileLibrary, id_str: &str, request: tiny_http::Request) {
    let Ok(id) = id_str.parse::<i64>() else {
        let _ = request.respond(Response::from_string("bad id").with_status_code(StatusCode(400)));
        return;
    };
    if let Ok(Some(orig)) = lib.get_photo_path(id) {
        serve_file_bytes(Path::new(&orig), request);
    } else {
        let _ = request.respond(Response::from_string("not found").with_status_code(StatusCode(404)));
    }
}

fn serve_static(ui_dir: &Path, path: &str, request: tiny_http::Request) {
    let rel = if path == "/" || path.is_empty() {
        "index.html"
    } else {
        path.trim_start_matches('/')
    };
    if rel.contains("..") || rel.contains('\\') {
        let _ = request.respond(Response::from_string("forbidden").with_status_code(StatusCode(403)));
        return;
    }
    let full = ui_dir.join(rel);
    if full.is_file() {
        serve_file_bytes(&full, request);
    } else {
        let _ = request.respond(Response::from_string("not found").with_status_code(StatusCode(404)));
    }
}

fn serve_file_bytes(path: &Path, request: tiny_http::Request) {
    match fs::read(path) {
        Ok(bytes) => {
            let ct = content_type_for(path);
            let _ = request.respond(binary_response(bytes, ct));
        }
        Err(_) => {
            let _ = request
                .respond(Response::from_string("not found").with_status_code(StatusCode(404)));
        }
    }
}

fn content_type_for(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" => "application/javascript; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/jpeg",
    }
}

fn binary_response(bytes: Vec<u8>, content_type: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    let mut resp = Response::from_data(bytes);
    if let Ok(h) = Header::from_bytes("Content-Type", content_type) {
        resp.add_header(h);
    }
    if let Ok(h) = Header::from_bytes("Cache-Control", "no-cache") {
        resp.add_header(h);
    }
    resp
}

fn json_response(status: u16, body: String) -> Response<std::io::Cursor<Vec<u8>>> {
    let mut resp = Response::from_string(body).with_status_code(StatusCode(status));
    if let Ok(h) = Header::from_bytes("Content-Type", "application/json; charset=utf-8") {
        resp.add_header(h);
    }
    resp
}

fn respond_json_result<T: serde::Serialize>(
    request: tiny_http::Request,
    res: Result<T, String>,
) {
    let resp = match res {
        Ok(val) => json_response(
            200,
            serde_json::to_string(&val).unwrap_or_else(|_| "{}".to_string()),
        ),
        Err(err) => json_response(400, serde_json::json!({ "error": err }).to_string()),
    };
    let _ = request.respond(resp);
}

fn read_body(request: &mut tiny_http::Request) -> String {
    let mut buf = String::new();
    let _ = request.as_reader().read_to_string(&mut buf);
    buf
}

fn parse_query(qs: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in qs.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        map.insert(percent_decode(k), percent_decode(v));
    }
    map
}

fn from_hex_digit(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b'%' if i + 2 < bytes.len() => {
                if let (Some(hi), Some(lo)) =
                    (from_hex_digit(bytes[i + 1]), from_hex_digit(bytes[i + 2]))
                {
                    out.push((hi << 4) | lo);
                    i += 3;
                } else {
                    out.push(bytes[i]);
                    i += 1;
                }
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn flag_value(args: &[String], flag: &str) -> Option<String> {
    args.windows(2)
        .find(|w| w[0] == flag)
        .map(|w| w[1].clone())
}

fn resolve_default_ui_dir(cwd: &Path) -> PathBuf {
    let candidates = [
        cwd.join("mobile").join("ui"),
        cwd.join("ui"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("ui"),
    ];
    for c in candidates {
        if c.join("index.html").is_file() {
            return c;
        }
    }
    cwd.join("mobile").join("ui")
}

#[cfg(test)]
mod tests {
    use super::percent_decode;

    #[test]
    fn percent_decode_handles_malformed_multibyte_utf8_without_panicking() {
        assert_eq!(percent_decode("%E5%B0%8F%E7%8B%97"), "小狗");
        assert_eq!(percent_decode("hello+world"), "hello world");
        // Previously panicked by slicing inside a 3-byte UTF-8 character after '%'.
        assert_eq!(percent_decode("%你好"), "%你好");
        assert_eq!(percent_decode("a%ZZb%2"), "a%ZZb%2");
        assert_eq!(percent_decode("%E4%"), "\u{fffd}%");
    }
}
