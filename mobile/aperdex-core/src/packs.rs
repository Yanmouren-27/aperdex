use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::types::{MobilePackSpec, UpdateCheckInfo};

static DOWNLOAD_ATTEMPT_SEQ: AtomicU64 = AtomicU64::new(1);

fn cleanup_pack_part_files(models_dir: &Path, filename: &str) {
    let legacy_part = models_dir.join(format!("{filename}.part"));
    if legacy_part.exists() {
        let _ = fs::remove_file(&legacy_part);
    }
    let prefix = format!("{filename}.part.");
    if let Ok(entries) = fs::read_dir(models_dir) {
        for entry in entries.flatten() {
            if let Some(name) = entry.file_name().to_str() {
                if name.starts_with(&prefix) {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
    }
}

const SHA256_INIT: [u32; 8] = [
    0x6a09_e667,
    0xbb67_ae85,
    0x3c6e_f372,
    0xa54f_f53a,
    0x510e_527f,
    0x9b05_688c,
    0x1f83_d9ab,
    0x5be0_cd19,
];

const SHA256_K: [u32; 64] = [
    0x428a_2f98, 0x7137_4491, 0xb5c0_fbcf, 0xe9b5_dba5, 0x3956_c25b, 0x59f1_11f1, 0x923f_82a4, 0xab1c_5ed5,
    0xd807_aa98, 0x1283_5b01, 0x2431_85be, 0x550c_7dc3, 0x72be_5d74, 0x80de_b1fe, 0x9bdc_06a7, 0xc19b_f174,
    0xe49b_69c1, 0xefbe_4786, 0x0fc1_9dc6, 0x240c_a1cc, 0x2de9_2c6f, 0x4a74_84aa, 0x5cb0_a9dc, 0x76f9_88da,
    0x983e_5152, 0xa831_c66d, 0xb003_27c8, 0xbf59_7fc7, 0xc6e0_0bf3, 0xd5a7_9147, 0x06ca_6351, 0x1429_2967,
    0x27b7_0a85, 0x2e1b_2138, 0x4d2c_6dfc, 0x5338_0d13, 0x650a_7354, 0x766a_0abb, 0x81c2_c92e, 0x9272_2c85,
    0xa2bf_e8a1, 0xa81a_664b, 0xc24b_8b70, 0xc76c_51a3, 0xd192_e819, 0xd699_0624, 0xf40e_3585, 0x106a_a070,
    0x19a4_c116, 0x1e37_6c08, 0x2748_774c, 0x34b0_bcb5, 0x391c_0cb3, 0x4ed8_aa4a, 0x5b9c_ca4f, 0x682e_6ff3,
    0x748f_82ee, 0x78a5_636f, 0x84c8_7814, 0x8cc7_0208, 0x90be_fffa, 0xa450_6ceb, 0xbef9_a3f7, 0xc671_78f2,
];

/// Pure-Rust streaming FIPS 180-4 SHA-256 hasher (zero external crate dependencies).
#[derive(Clone)]
pub struct Sha256 {
    state: [u32; 8],
    buf: [u8; 64],
    buf_len: usize,
    total_len: u64,
}

impl Default for Sha256 {
    fn default() -> Self {
        Self::new()
    }
}

impl Sha256 {
    pub fn new() -> Self {
        Self {
            state: SHA256_INIT,
            buf: [0u8; 64],
            buf_len: 0,
            total_len: 0,
        }
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total_len = self.total_len.wrapping_add(data.len() as u64);
        if self.buf_len > 0 {
            let take = (64 - self.buf_len).min(data.len());
            self.buf[self.buf_len..self.buf_len + take].copy_from_slice(&data[..take]);
            self.buf_len += take;
            data = &data[take..];
            if self.buf_len == 64 {
                let block = self.buf;
                self.compress(&block);
                self.buf_len = 0;
            }
        }
        while data.len() >= 64 {
            let mut block = [0u8; 64];
            block.copy_from_slice(&data[..64]);
            self.compress(&block);
            data = &data[64..];
        }
        if !data.is_empty() {
            self.buf[..data.len()].copy_from_slice(data);
            self.buf_len = data.len();
        }
    }

    pub fn finalize(mut self) -> [u8; 32] {
        let bit_len = self.total_len.wrapping_mul(8);
        self.buf[self.buf_len] = 0x80;
        self.buf_len += 1;
        if self.buf_len > 56 {
            for b in &mut self.buf[self.buf_len..64] {
                *b = 0;
            }
            let block = self.buf;
            self.compress(&block);
            self.buf_len = 0;
        }
        for b in &mut self.buf[self.buf_len..56] {
            *b = 0;
        }
        self.buf[56..64].copy_from_slice(&bit_len.to_be_bytes());
        let block = self.buf;
        self.compress(&block);

        let mut out = [0u8; 32];
        for (i, &word) in self.state.iter().enumerate() {
            out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
        }
        out
    }

    pub fn finalize_hex(self) -> String {
        let digest = self.finalize();
        let mut s = String::with_capacity(64);
        for b in digest {
            use std::fmt::Write as _;
            let _ = write!(&mut s, "{b:02x}");
        }
        s
    }

    fn compress(&mut self, block: &[u8; 64]) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = self.state;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        self.state[0] = self.state[0].wrapping_add(a);
        self.state[1] = self.state[1].wrapping_add(b);
        self.state[2] = self.state[2].wrapping_add(c);
        self.state[3] = self.state[3].wrapping_add(d);
        self.state[4] = self.state[4].wrapping_add(e);
        self.state[5] = self.state[5].wrapping_add(f);
        self.state[6] = self.state[6].wrapping_add(g);
        self.state[7] = self.state[7].wrapping_add(h);
    }
}

pub fn sha256_bytes(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    h.finalize_hex()
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("read {}: {e}", path.display()))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize_hex())
}

pub(crate) fn verify_expected_sha256(expected: &str, actual: &str) -> bool {
    let exp = expected.trim();
    exp.len() == 64
        && exp.bytes().all(|b| b.is_ascii_hexdigit())
        && actual.eq_ignore_ascii_case(exp)
}

const GITHUB_RELEASES_API: &str =
    "https://api.github.com/repos/Yanmouren-27/aperdex/releases?per_page=12";
const GITHUB_RELEASES_PAGE: &str = "https://github.com/Yanmouren-27/aperdex/releases";

struct PackFileEntry {
    filename: &'static str,
    sha256: &'static str,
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
                sha256: "e6320e539a1a73561212af46ddcce2f9b86ccf39f110918228d27fe41800327a",
                mirrors: &[
                    "https://dl.yanmouren.cc/mobile-models/v1/vision_mobile_int8.onnx",
                    "https://github.com/Yanmouren-27/aperdex/releases/download/mobile-models-v1/vision_mobile_int8.onnx",
                ],
            },
            PackFileEntry {
                filename: "text_mobile_int8.onnx",
                sha256: "7b0c4e2db1c395f374f5f3e992eb873f8983fd519667e271e7e7d6fa870d4053",
                mirrors: &[
                    "https://dl.yanmouren.cc/mobile-models/v1/text_mobile_int8.onnx",
                    "https://github.com/Yanmouren-27/aperdex/releases/download/mobile-models-v1/text_mobile_int8.onnx",
                ],
            },
            PackFileEntry {
                filename: "tokenizer.json",
                sha256: "e3664152464ac6604e88e0b5348cb0819f5e2b75dc0a3f976dd4ab5058441b01",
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
                sha256: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4",
                mirrors: &[
                    "https://dl.yanmouren.cc/mobile-models/v1/face_det_mobile.onnx",
                    "https://hf-mirror.com/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
                    "https://github.com/Yanmouren-27/aperdex/releases/download/mobile-models-v1/face_det_mobile.onnx",
                    "https://huggingface.co/opencv/face_detection_yunet/resolve/main/face_detection_yunet_2023mar.onnx",
                ],
            },
            PackFileEntry {
                filename: "face_rec_mobile.onnx",
                sha256: "9cc6e4a75f0e2bf0b1aed94578f144d15175f357bdc05e815e5c4a02b319eb4f",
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
            sha256: "d39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402",
            mirrors: &[
                "https://hf-mirror.com/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model_fp16.onnx",
                "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model_fp16.onnx",
            ],
        }],
    },
];

enum DownloadOutcome {
    Done(f32),
    Cancelled,
    Failed(String),
}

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
    cancel_flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

impl PackManager {
    pub fn new(models_dir: PathBuf) -> Self {
        Self {
            models_dir,
            progress: Arc::new(Mutex::new(HashMap::new())),
            cancel_flags: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn pack_model_stems(pack_id: &str) -> Vec<&'static str> {
        let Some(entry) = PACK_CATALOG.iter().find(|p| p.id == pack_id) else {
            return Vec::new();
        };
        entry
            .files
            .iter()
            .filter_map(|f| f.filename.strip_suffix(".onnx"))
            .collect()
    }

    #[cfg(test)]
    pub(crate) fn catalog_file_digests() -> Vec<(&'static str, &'static str, &'static str)> {
        let mut out = Vec::new();
        for pack in PACK_CATALOG {
            for f in pack.files {
                out.push((pack.id, f.filename, f.sha256));
            }
        }
        out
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
                let primary_sha256 = entry
                    .files
                    .first()
                    .map(|f| f.sha256)
                    .unwrap_or("")
                    .to_string();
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
                    sha256: primary_sha256,
                }
            })
            .collect()
    }

    pub fn start_download(&self, pack_id: &str) -> Result<MobilePackSpec, String> {
        let Some(entry) = PACK_CATALOG.iter().find(|p| p.id == pack_id) else {
            return Err(format!("未知能力包：{pack_id}"));
        };

        let cancel_flag = Arc::new(AtomicBool::new(false));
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
            if let Ok(mut flags) = self.cancel_flags.lock() {
                flags.insert(pack_id.to_string(), Arc::clone(&cancel_flag));
            }
        }

        let models_dir = self.models_dir.clone();
        let progress = Arc::clone(&self.progress);
        let cancel_flags = Arc::clone(&self.cancel_flags);
        let pid = pack_id.to_string();

        thread::spawn(move || {
            let outcome =
                download_pack_files(entry, &models_dir, &progress, &pid, &cancel_flag);
            let is_current = cancel_flags
                .lock()
                .map(|mut flags| {
                    let same = flags
                        .get(&pid)
                        .map(|f| Arc::ptr_eq(f, &cancel_flag))
                        .unwrap_or(false);
                    if same {
                        flags.remove(&pid);
                    }
                    same
                })
                .unwrap_or(false);
            if !is_current {
                return;
            }
            if let Ok(mut guard) = progress.lock() {
                match outcome {
                    DownloadOutcome::Done(total_mb) => {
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
                    DownloadOutcome::Cancelled => {
                        guard.insert(
                            pid,
                            DownloadProgress {
                                downloading: false,
                                progress_pct: 0,
                                downloaded_mb: 0.0,
                                error: None,
                            },
                        );
                    }
                    DownloadOutcome::Failed(err) => {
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

    pub fn cancel_download(&self, pack_id: &str) -> Result<MobilePackSpec, String> {
        let Some(entry) = PACK_CATALOG.iter().find(|p| p.id == pack_id) else {
            return Err(format!("未知能力包：{pack_id}"));
        };
        if let Ok(mut flags) = self.cancel_flags.lock() {
            if let Some(flag) = flags.remove(pack_id) {
                flag.store(true, Ordering::SeqCst);
            }
            for f in entry.files {
                cleanup_pack_part_files(&self.models_dir, f.filename);
            }
        }
        if let Ok(mut guard) = self.progress.lock() {
            guard.insert(
                pack_id.to_string(),
                DownloadProgress {
                    downloading: false,
                    progress_pct: 0,
                    downloaded_mb: 0.0,
                    error: None,
                },
            );
        }
        self.list_packs()
            .into_iter()
            .find(|p| p.id == pack_id)
            .ok_or_else(|| "pack missing".to_string())
    }

    pub fn delete_pack(&self, pack_id: &str) -> Result<MobilePackSpec, String> {
        let Some(entry) = PACK_CATALOG.iter().find(|p| p.id == pack_id) else {
            return Err(format!("未知能力包：{pack_id}"));
        };
        if let Ok(mut flags) = self.cancel_flags.lock() {
            if let Some(flag) = flags.remove(pack_id) {
                flag.store(true, Ordering::SeqCst);
            }
            for f in entry.files {
                let path = self.models_dir.join(f.filename);
                if path.exists() {
                    let _ = fs::remove_file(&path);
                }
                cleanup_pack_part_files(&self.models_dir, f.filename);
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

fn cleanup_staged_files(staged: &[(PathBuf, PathBuf)]) {
    for (part, _) in staged {
        let _ = fs::remove_file(part);
    }
}

pub(crate) fn commit_staged_files(staged: &[(PathBuf, PathBuf)]) -> Result<(), String> {
    let mut committed: Vec<&PathBuf> = Vec::with_capacity(staged.len());
    for (part, dest) in staged {
        let moved = if fs::rename(part, dest).is_ok() {
            true
        } else if fs::copy(part, dest).is_ok() {
            let _ = fs::remove_file(part);
            true
        } else {
            false
        };
        if moved {
            committed.push(dest);
        } else {
            cleanup_staged_files(staged);
            for prev in committed {
                let _ = fs::remove_file(prev);
            }
            return Err("写入模型文件失败".to_string());
        }
    }
    Ok(())
}

fn download_pack_files(
    entry: &PackCatalogEntry,
    models_dir: &Path,
    progress: &Arc<Mutex<HashMap<String, DownloadProgress>>>,
    pack_id: &str,
    cancel_flag: &AtomicBool,
) -> DownloadOutcome {
    if cancel_flag.load(Ordering::SeqCst) {
        return DownloadOutcome::Cancelled;
    }
    if let Err(e) = fs::create_dir_all(models_dir) {
        return DownloadOutcome::Failed(format!("无法创建模型目录：{e}"));
    }
    let total_files = entry.files.len().max(1);
    let mut cumulative_bytes = 0u64;
    let mut staged: Vec<(PathBuf, PathBuf)> = Vec::new();

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(60))
        .user_agent("Aperdex-Mobile/1.6")
        .build();

    for (idx, file_spec) in entry.files.iter().enumerate() {
        if cancel_flag.load(Ordering::SeqCst) {
            cleanup_staged_files(&staged);
            return DownloadOutcome::Cancelled;
        }
        let dest = models_dir.join(file_spec.filename);
        if let Ok(meta) = fs::metadata(&dest) {
            if meta.len() > 1024 {
                let existing_ok = sha256_file(&dest)
                    .map(|h| verify_expected_sha256(file_spec.sha256, &h))
                    .unwrap_or(false);
                if existing_ok {
                    cumulative_bytes += meta.len();
                    continue;
                }
                let _ = fs::remove_file(&dest);
            }
        }
        let mut last_err = String::from("下载源连接失败");
        let mut downloaded_ok = false;

        for url in file_spec.mirrors {
            if cancel_flag.load(Ordering::SeqCst) {
                cleanup_staged_files(&staged);
                return DownloadOutcome::Cancelled;
            }
            // Unique per-attempt temp file prevents a cancelled thread still blocked
            // on I/O from ever truncating or removing a newer retry's temp file.
            let attempt_id = DOWNLOAD_ATTEMPT_SEQ.fetch_add(1, Ordering::Relaxed);
            let part = models_dir.join(format!("{}.part.{attempt_id}", file_spec.filename));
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
                    let mut cancelled = false;
                    let mut hasher = Sha256::new();

                    loop {
                        if cancel_flag.load(Ordering::SeqCst) {
                            cancelled = true;
                            break;
                        }
                        match reader.read(&mut buf) {
                            Ok(0) => break,
                            Ok(n) => {
                                if cancel_flag.load(Ordering::SeqCst) {
                                    cancelled = true;
                                    break;
                                }
                                if let Err(e) = out.write_all(&buf[..n]) {
                                    last_err = format!("写入中断：{e}");
                                    read_ok = false;
                                    break;
                                }
                                hasher.update(&buf[..n]);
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
                                if !cancel_flag.load(Ordering::SeqCst) {
                                    if let Ok(mut guard) = progress.lock() {
                                        if let Some(st) = guard.get_mut(pack_id) {
                                            if st.downloading {
                                                st.progress_pct = overall_pct;
                                                st.downloaded_mb =
                                                    ((total_now as f32 / (1024.0 * 1024.0)) * 10.0)
                                                        .round()
                                                        / 10.0;
                                            }
                                        }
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

                    if cancelled {
                        drop(out);
                        let _ = fs::remove_file(&part);
                        cleanup_staged_files(&staged);
                        return DownloadOutcome::Cancelled;
                    }

                    let size_ok = content_len == 0 || file_bytes == content_len;
                    let actual_sha = hasher.finalize_hex();
                    let hash_ok = verify_expected_sha256(file_spec.sha256, &actual_sha);

                    if read_ok && size_ok && file_bytes > 1024 && hash_ok {
                        if let Err(e) = out.flush() {
                            drop(out);
                            let _ = fs::remove_file(&part);
                            last_err = format!("写入缓存失败：{e}");
                            continue;
                        }
                        drop(out);
                        // Keep every file staged in its per-attempt `.part.<id>` path until
                        // ALL files in the pack finish & verify, then commit atomically.
                        staged.push((part, dest.clone()));
                        cumulative_bytes += file_bytes;
                        downloaded_ok = true;
                        break;
                    } else {
                        drop(out);
                        let _ = fs::remove_file(&part);
                        if read_ok && size_ok && file_bytes > 1024 && !hash_ok {
                            eprintln!(
                                "[aperdex-packs] sha256 mismatch for {}: expected {}, got {}",
                                file_spec.filename, file_spec.sha256, actual_sha
                            );
                            last_err = "文件校验失败，请重试".to_string();
                        }
                    }
                }
                Err(e) => {
                    last_err = format!("下载源不可达：{e}");
                }
            }
        }

        if !downloaded_ok {
            cleanup_staged_files(&staged);
            return DownloadOutcome::Failed(last_err);
        }
    }

    if cancel_flag.load(Ordering::SeqCst) {
        cleanup_staged_files(&staged);
        return DownloadOutcome::Cancelled;
    }

    if let Err(err) = commit_staged_files(&staged) {
        return DownloadOutcome::Failed(err);
    }

    DownloadOutcome::Done(((cumulative_bytes as f32 / (1024.0 * 1024.0)) * 10.0).round() / 10.0)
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
