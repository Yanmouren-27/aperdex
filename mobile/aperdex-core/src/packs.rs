use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::types::{MobilePackSpec, UpdateCheckInfo};

const GITHUB_RELEASES_API: &str =
    "https://api.github.com/repos/Yanmouren-27/aperdex/releases?per_page=12";
const GITHUB_RELEASES_PAGE: &str = "https://github.com/Yanmouren-27/aperdex/releases";

struct PackFileEntry {
    filename: &'static str,
    mirrors: &'static [&'static str],
}

struct PackCatalogEntry {
    id: &'static str,
    name_zh: &'static str,
    name_en: &'static str,
    desc_zh: &'static str,
    desc_en: &'static str,
    size_mb: u32,
    required: bool,
    quantization: &'static str,
    files: &'static [PackFileEntry],
}

const PACK_CATALOG: &[PackCatalogEntry] = &[
    PackCatalogEntry {
        id: "mobile_core",
        name_zh: "移动语义搜图引擎",
        name_en: "Mobile Semantic Search",
        desc_zh: "中英双语画面语义搜图与连拍去重，下载后纯离线运行",
        desc_en: "Bilingual visual semantic search and burst dedup, fully offline",
        size_mb: 201,
        required: true,
        quantization: "INT8 / FP16",
        files: &[
            PackFileEntry {
                filename: "vision_mobile_int8.onnx",
                mirrors: &[
                    "https://dl.yanmouren.cc/mobile-models/v1/vision_mobile_int8.onnx",
                    "https://github.com/Yanmouren-27/aperdex/releases/download/mobile-models-v1/vision_mobile_int8.onnx",
                ],
            },
            PackFileEntry {
                filename: "text_mobile_int8.onnx",
                mirrors: &[
                    "https://dl.yanmouren.cc/mobile-models/v1/text_mobile_int8.onnx",
                    "https://github.com/Yanmouren-27/aperdex/releases/download/mobile-models-v1/text_mobile_int8.onnx",
                ],
            },
            PackFileEntry {
                filename: "tokenizer.json",
                mirrors: &[
                    "https://dl.yanmouren.cc/mobile-models/v1/tokenizer.json",
                    "https://hf-mirror.com/google-bert/bert-base-chinese/resolve/main/tokenizer.json",
                    "https://github.com/Yanmouren-27/aperdex/releases/download/mobile-models-v1/tokenizer.json",
                    "https://huggingface.co/google-bert/bert-base-chinese/resolve/main/tokenizer.json",
                ],
            },
        ],
    },
    PackCatalogEntry {
        id: "mobile_face",
        name_zh: "轻量化人物相册",
        name_en: "Lightweight People",
        desc_zh: "在手机本地自动识别人脸并归类人物，不上传任何照片",
        desc_en: "Detects faces and groups people locally; photos never leave device",
        size_mb: 14,
        required: false,
        quantization: "FP32 / INT8",
        files: &[
            PackFileEntry {
                filename: "face_det_mobile.onnx",
                mirrors: &[
                    "https://dl.yanmouren.cc/mobile-models/v1/face_det_mobile.onnx",
                    "https://hf-mirror.com/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
                    "https://github.com/Yanmouren-27/aperdex/releases/download/mobile-models-v1/face_det_mobile.onnx",
                    "https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
                ],
            },
            PackFileEntry {
                filename: "face_rec_mobile.onnx",
                mirrors: &[
                    "https://dl.yanmouren.cc/mobile-models/v1/face_rec_mobile.onnx",
                    "https://hf-mirror.com/immich-app/buffalo_s/resolve/main/recognition/model.onnx",
                    "https://github.com/Yanmouren-27/aperdex/releases/download/mobile-models-v1/face_rec_mobile.onnx",
                    "https://huggingface.co/immich-app/buffalo_s/resolve/main/recognition/model.onnx",
                ],
            },
        ],
    },
    PackCatalogEntry {
        id: "mobile_cutout",
        name_zh: "移动离线一键抠图",
        name_en: "Offline Subject Cutout",
        desc_zh: "在手机本地快速提取主体生成透明背景图，按需下载随时可删",
        desc_en: "Extract transparent subject cutouts offline; delete anytime",
        size_mb: 109,
        required: false,
        quantization: "FP16",
        files: &[PackFileEntry {
            filename: "cutout_mobile_fp16.onnx",
            mirrors: &[
                "https://hf-mirror.com/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model_fp16.onnx",
                "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model_fp16.onnx",
            ],
        }],
    },
];

#[derive(Debug, Clone, Default)]
struct DownloadProgress {
    downloading: bool,
    progress_pct: u8,
    downloaded_mb: f32,
    error: Option<String>,
}

#[derive(Clone)]
pub struct PackManager {
    models_dir: PathBuf,
    progress: Arc<Mutex<HashMap<String, DownloadProgress>>>,
}

impl PackManager {
    pub fn new(models_dir: PathBuf) -> Self {
        Self {
            models_dir,
            progress: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn is_installed(&self, pack_id: &str) -> bool {
        let Some(entry) = PACK_CATALOG.iter().find(|p| p.id == pack_id) else {
            return false;
        };
        entry.files.iter().all(|f| {
            let p = self.models_dir.join(f.filename);
            fs::metadata(&p).map(|m| m.len() > 1024).unwrap_or(false)
        })
    }

    pub fn list_packs(&self) -> Vec<MobilePackSpec> {
        let map = self.progress.lock().map(|g| g.clone()).unwrap_or_default();
        PACK_CATALOG
            .iter()
            .map(|entry| {
                let installed = self.is_installed(entry.id);
                let prog = map.get(entry.id).cloned().unwrap_or_default();
                let downloaded_mb = if installed && !prog.downloading {
                    let bytes: u64 = entry
                        .files
                        .iter()
                        .filter_map(|f| fs::metadata(self.models_dir.join(f.filename)).ok())
                        .map(|m| m.len())
                        .sum();
                    ((bytes as f32 / (1024.0 * 1024.0)) * 10.0).round() / 10.0
                } else {
                    prog.downloaded_mb
                };
                MobilePackSpec {
                    id: entry.id.to_string(),
                    name_zh: entry.name_zh.to_string(),
                    name_en: entry.name_en.to_string(),
                    desc_zh: entry.desc_zh.to_string(),
                    desc_en: entry.desc_en.to_string(),
                    size_mb: entry.size_mb,
                    required: entry.required,
                    installed,
                    downloading: prog.downloading,
                    progress_pct: if installed && !prog.downloading {
                        100
                    } else {
                        prog.progress_pct
                    },
                    downloaded_mb,
                    error: prog.error,
                    quantization: entry.quantization.to_string(),
                    sha256: String::new(),
                }
            })
            .collect()
    }

    pub fn start_download(&self, pack_id: &str) -> Result<MobilePackSpec, String> {
        let Some(entry) = PACK_CATALOG.iter().find(|p| p.id == pack_id) else {
            return Err(format!("未知能力包：{pack_id}"));
        };

        {
            let mut guard = self
                .progress
                .lock()
                .map_err(|_| "progress mutex poisoned")?;
            if guard.get(pack_id).map(|p| p.downloading).unwrap_or(false) {
                drop(guard);
                return self
                    .list_packs()
                    .into_iter()
                    .find(|p| p.id == pack_id)
                    .ok_or_else(|| "pack missing".to_string());
            }
            guard.insert(
                pack_id.to_string(),
                DownloadProgress {
                    downloading: true,
                    progress_pct: 1,
                    downloaded_mb: 0.0,
                    error: None,
                },
            );
        }

        let models_dir = self.models_dir.clone();
        let progress = Arc::clone(&self.progress);
        let pid = pack_id.to_string();

        thread::spawn(move || {
            let res = download_pack_files(entry, &models_dir, &progress, &pid);
            if let Ok(mut guard) = progress.lock() {
                match res {
                    Ok(total_mb) => {
                        guard.insert(
                            pid,
                            DownloadProgress {
                                downloading: false,
                                progress_pct: 100,
                                downloaded_mb: total_mb,
                                error: None,
                            },
                        );
                    }
                    Err(err) => {
                        guard.insert(
                            pid,
                            DownloadProgress {
                                downloading: false,
                                progress_pct: 0,
                                downloaded_mb: 0.0,
                                error: Some(err),
                            },
                        );
                    }
                }
            }
        });

        self.list_packs()
            .into_iter()
            .find(|p| p.id == pack_id)
            .ok_or_else(|| "pack missing".to_string())
    }

    pub fn delete_pack(&self, pack_id: &str) -> Result<MobilePackSpec, String> {
        let Some(entry) = PACK_CATALOG.iter().find(|p| p.id == pack_id) else {
            return Err(format!("未知能力包：{pack_id}"));
        };
        for f in entry.files {
            let path = self.models_dir.join(f.filename);
            if path.exists() {
                let _ = fs::remove_file(&path);
            }
            let part = self.models_dir.join(format!("{}.part", f.filename));
            if part.exists() {
                let _ = fs::remove_file(&part);
            }
        }
        if let Ok(mut guard) = self.progress.lock() {
            guard.remove(pack_id);
        }
        self.list_packs()
            .into_iter()
            .find(|p| p.id == pack_id)
            .ok_or_else(|| "pack missing".to_string())
    }
}

fn download_pack_files(
    entry: &PackCatalogEntry,
    models_dir: &Path,
    progress: &Arc<Mutex<HashMap<String, DownloadProgress>>>,
    pack_id: &str,
) -> Result<f32, String> {
    fs::create_dir_all(models_dir).map_err(|e| format!("无法创建模型目录：{e}"))?;
    let total_files = entry.files.len().max(1);
    let mut cumulative_bytes = 0u64;

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(60))
        .user_agent("Aperdex-Mobile/1.6")
        .build();

    for (idx, file_spec) in entry.files.iter().enumerate() {
        let dest = models_dir.join(file_spec.filename);
        let part = models_dir.join(format!("{}.part", file_spec.filename));
        if let Ok(meta) = fs::metadata(&dest) {
            if meta.len() > 1024 {
                cumulative_bytes += meta.len();
                continue;
            }
        }
        let mut last_err = String::from("下载源连接失败");
        let mut downloaded_ok = false;

        for url in file_spec.mirrors {
            match agent.get(url).call() {
                Ok(resp) => {
                    let content_len = resp
                        .header("Content-Length")
                        .and_then(|v| v.parse::<u64>().ok())
                        .unwrap_or(0);
                    let mut out = match File::create(&part) {
                        Ok(f) => f,
                        Err(e) => {
                            last_err = format!("写入缓存失败：{e}");
                            continue;
                        }
                    };

                    let mut reader = resp.into_reader();
                    let mut buf = [0u8; 65536];
                    let mut file_bytes = 0u64;
                    let mut read_ok = true;

                    loop {
                        match reader.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => {
                                if let Err(e) = out.write_all(&buf[..n]) {
                                    last_err = format!("写入中断：{e}");
                                    read_ok = false;
                                    break;
                                }
                                file_bytes += n as u64;
                                let total_now = cumulative_bytes + file_bytes;
                                let expected_bytes =
                                    (entry.size_mb.max(1) as f64) * 1024.0 * 1024.0;
                                let by_bytes =
                                    ((total_now as f64 / expected_bytes) * 99.0).round();
                                let file_frac = if content_len > 0 {
                                    (file_bytes as f32 / content_len as f32).clamp(0.0, 1.0)
                                } else {
                                    0.5
                                };
                                let by_files =
                                    (((idx as f32 + file_frac) / total_files as f32) * 99.0)
                                        .round() as f64;
                                let overall_pct = if entry.size_mb >= 5 {
                                    by_bytes.clamp(1.0, 99.0) as u8
                                } else {
                                    by_files.clamp(1.0, 99.0) as u8
                                };
                                if let Ok(mut guard) = progress.lock() {
                                    if let Some(st) = guard.get_mut(pack_id) {
                                        st.progress_pct = overall_pct;
                                        st.downloaded_mb =
                                            ((total_now as f32 / (1024.0 * 1024.0)) * 10.0).round()
                                                / 10.0;
                                    }
                                }
                            }
                            Err(e) => {
                                last_err = format!("网络中断：{e}");
                                read_ok = false;
                                break;
                            }
                        }
                    }

                    let size_ok = content_len == 0 || file_bytes == content_len;
                    if read_ok && size_ok && file_bytes > 1024 {
                        let _ = out.flush();
                        drop(out);
                        if fs::rename(&part, &dest).is_ok() {
                            cumulative_bytes += file_bytes;
                            downloaded_ok = true;
                            break;
                        } else if fs::copy(&part, &dest).is_ok() {
                            let _ = fs::remove_file(&part);
                            cumulative_bytes += file_bytes;
                            downloaded_ok = true;
                            break;
                        }
                    } else {
                        let _ = fs::remove_file(&part);
                    }
                }
                Err(e) => {
                    last_err = format!("下载源不可达：{e}");
                }
            }
        }

        if !downloaded_ok {
            return Err(last_err);
        }
    }

    Ok(((cumulative_bytes as f32 / (1024.0 * 1024.0)) * 10.0).round() / 10.0)
}

/// Check GitHub Releases for the latest Android APK under `mobile-v*` tags.
pub fn check_mobile_update(current_version: &str) -> Result<UpdateCheckInfo, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout_read(Duration::from_secs(12))
        .user_agent("Aperdex-Mobile/1.6")
        .build();

    let resp = agent
        .get(GITHUB_RELEASES_API)
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("检查更新失败，请检查网络：{e}"))?;

    let releases: Vec<serde_json::Value> = resp
        .into_json()
        .map_err(|e| format!("解析版本信息失败：{e}"))?;

    let mut best: Option<UpdateCheckInfo> = None;
    let checked_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    for rel in releases {
        if rel.get("draft").and_then(|v| v.as_bool()).unwrap_or(false) {
            continue;
        }
        let tag = rel
            .get("tag_name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if !tag.starts_with("mobile-v") {
            continue;
        }
        let latest_ver = normalize_version(tag);
        let release_url = rel
            .get("html_url")
            .and_then(|v| v.as_str())
            .unwrap_or(GITHUB_RELEASES_PAGE)
            .to_string();
        let notes = rel
            .get("body")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .lines()
            .take(4)
            .collect::<Vec<_>>()
            .join("\n");

        let mut download_url = release_url.clone();
        let mut apk_size_mb = 0.0f32;
        if let Some(assets) = rel.get("assets").and_then(|v| v.as_array()) {
            for a in assets {
                let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
                if name.to_ascii_lowercase().ends_with(".apk") {
                    if let Some(u) = a.get("browser_download_url").and_then(|v| v.as_str()) {
                        download_url = u.to_string();
                    }
                    let sz = a.get("size").and_then(|v| v.as_u64()).unwrap_or(0);
                    apk_size_mb = ((sz as f32 / (1024.0 * 1024.0)) * 10.0).round() / 10.0;
                    break;
                }
            }
        }

        let cand = UpdateCheckInfo {
            current_version: normalize_version(current_version),
            latest_version: latest_ver.clone(),
            latest_tag: tag.to_string(),
            has_update: is_newer_version(&latest_ver, current_version),
            download_url,
            release_url,
            apk_size_mb,
            notes,
            checked_at,
        };

        let replace = match &best {
            None => true,
            Some(prev) => is_newer_version(&cand.latest_version, &prev.latest_version),
        };
        if replace {
            best = Some(cand);
        }
    }

    Ok(best.unwrap_or(UpdateCheckInfo {
        current_version: normalize_version(current_version),
        latest_version: normalize_version(current_version),
        latest_tag: format!("mobile-v{}", normalize_version(current_version)),
        has_update: false,
        download_url: GITHUB_RELEASES_PAGE.to_string(),
        release_url: GITHUB_RELEASES_PAGE.to_string(),
        apk_size_mb: 0.0,
        notes: String::new(),
        checked_at,
    }))
}

pub fn normalize_version(raw: &str) -> String {
    raw.trim()
        .trim_start_matches("mobile-")
        .trim_start_matches('v')
        .to_string()
}

/// Compare mobile versions like `1.6.0-beta.2` vs `1.6.0-beta.1` vs `1.6.0`.
pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    parse_version_key(candidate) > parse_version_key(current)
}

fn parse_version_key(raw: &str) -> (u32, u32, u32, u8, u32) {
    let norm = normalize_version(raw);
    let (main, pre) = norm.split_once('-').unwrap_or((&norm, ""));
    let mut nums = main.split('.').map(|s| s.parse::<u32>().unwrap_or(0));
    let major = nums.next().unwrap_or(0);
    let minor = nums.next().unwrap_or(0);
    let patch = nums.next().unwrap_or(0);
    if pre.is_empty() {
        (major, minor, patch, 2, 0)
    } else {
        let pre_num = pre
            .rsplit(|c: char| !c.is_ascii_digit())
            .find(|s| !s.is_empty())
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0);
        let stage = if pre.starts_with("rc") { 1 } else { 0 };
        (major, minor, patch, stage, pre_num)
    }
}
