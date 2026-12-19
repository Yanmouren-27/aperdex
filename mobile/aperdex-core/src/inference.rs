use std::path::{Path, PathBuf};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use image::{DynamicImage, Rgb, RgbImage};

use crate::packs::sha256_bytes;
use crate::preprocess::preprocess_clip_tensor;
use crate::tokenizer::WordPieceTokenizer;
use crate::types::{
    AccelBackend, BackendOption, DeviceState, SelfCheckReport, ThermalState, EMBED_DIM, VISION_EDGE,
};

/// Battery & thermal-aware scheduling policy for mobile background indexing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThrottleDecision {
    RunFast,
    RunThrottled { sleep_ms: u64 },
    Pause { reason: &'static str },
}

pub fn evaluate_throttle(device: &DeviceState) -> ThrottleDecision {
    match device.thermal {
        ThermalState::Critical => {
            return ThrottleDecision::Pause {
                reason: "thermal_critical",
            };
        }
        ThermalState::Serious => {
            return ThrottleDecision::Pause {
                reason: "thermal_serious",
            };
        }
        ThermalState::Fair => {
            return ThrottleDecision::RunThrottled { sleep_ms: 85 };
        }
        ThermalState::Nominal => {}
    }

    if !device.charging {
        if device.charging_only_backfill && !device.in_foreground {
            return ThrottleDecision::Pause {
                reason: "waiting_for_charger",
            };
        }
        if device.battery_pct < 20 {
            return ThrottleDecision::Pause {
                reason: "low_battery",
            };
        }
        if device.battery_pct < 40 {
            return ThrottleDecision::RunThrottled { sleep_ms: 60 };
        }
    }

    if !device.in_foreground {
        ThrottleDecision::RunThrottled { sleep_ms: 25 }
    } else {
        ThrottleDecision::RunFast
    }
}

pub trait VisionTextRunner: Send + Sync {
    fn backend(&self) -> AccelBackend;
    fn is_semantic(&self) -> bool {
        false
    }
    fn context_cached(&self) -> bool {
        false
    }
    fn encode_image(&self, img: &DynamicImage) -> Result<[f32; EMBED_DIM], String>;
    fn encode_text(&self, text: &str) -> Result<[f32; EMBED_DIM], String>;
}

/// Read SoC vendor/model exported by Android native bridge (`APERDEX_SOC_VENDOR`, `APERDEX_SOC_MODEL`).
pub fn detected_soc_name() -> String {
    let vendor = std::env::var("APERDEX_SOC_VENDOR")
        .ok()
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    let model = std::env::var("APERDEX_SOC_MODEL")
        .ok()
        .map(|s| s.trim().to_string())
        .unwrap_or_default();
    match (vendor.is_empty(), model.is_empty()) {
        (true, true) => String::new(),
        (false, true) => vendor,
        (true, false) => model,
        (false, false) => {
            if model
                .to_ascii_lowercase()
                .starts_with(&vendor.to_ascii_lowercase())
            {
                model
            } else {
                format!("{vendor} {model}")
            }
        }
    }
}

/// Read OS build fingerprint exported by Android native bridge (`APERDEX_BUILD_FINGERPRINT`).
pub fn current_build_fingerprint() -> String {
    std::env::var("APERDEX_BUILD_FINGERPRINT")
        .ok()
        .map(|s| s.trim().to_string())
        .unwrap_or_default()
}

/// Check whether Qualcomm QNN HTP NPU is advertised by the bridge AND discovered by ONNX Runtime.
pub fn is_qnn_npu_available() -> bool {
    let env_ready = std::env::var("APERDEX_QNN_AVAILABLE")
        .map(|v| v.trim() == "1")
        .unwrap_or(false);
    if !env_ready {
        return false;
    }
    #[cfg(feature = "ort-runtime")]
    {
        ort_backend::has_qnn_npu_device()
    }
    #[cfg(not(feature = "ort-runtime"))]
    {
        false
    }
}

/// Deterministic QNN HTP context binary cache path:
/// `<stem>_<file_len>_<fingerprint_hash12>_qnn290_q253.ctx.onnx`.
pub fn qnn_context_cache_path(
    cache_dir: &Path,
    model_path: &Path,
    file_len: u64,
    fingerprint: &str,
) -> PathBuf {
    let stem = model_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("model");
    let fp_norm = if fingerprint.trim().is_empty() {
        "default"
    } else {
        fingerprint.trim()
    };
    let fp_hash = sha256_bytes(fp_norm.as_bytes());
    let fp_hash12 = &fp_hash[..12];
    cache_dir.join(format!("{stem}_{file_len}_{fp_hash12}_qnn290_q253.ctx.onnx"))
}

/// Extract the model stem from a canonical QNN context cache filename
/// `<stem>_<file_len>_<fp_hash12>_qnn<ver>_q<ver>.ctx.onnx` by parsing from the right,
/// so numeric-suffixed stems (e.g. `vision_mobile_int8_2`) never collide with `vision_mobile_int8`.
fn parse_qnn_context_cache_stem(file_name: &str) -> Option<&str> {
    let body = file_name.strip_suffix(".ctx.onnx")?;
    let (rest, q_tag) = body.rsplit_once('_')?;
    let q_digits = q_tag.strip_prefix('q')?;
    if q_digits.is_empty() || !q_digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let (rest, qnn_tag) = rest.rsplit_once('_')?;
    let qnn_digits = qnn_tag.strip_prefix("qnn")?;
    if qnn_digits.is_empty() || !qnn_digits.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let (rest, fp_hash12) = rest.rsplit_once('_')?;
    if fp_hash12.len() != 12 || !fp_hash12.chars().all(|c| c.is_ascii_hexdigit()) {
        return None;
    }
    let (stem, file_len) = rest.rsplit_once('_')?;
    if stem.is_empty() || file_len.is_empty() || !file_len.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    Some(stem)
}

/// Remove orphaned QNN temp cache files (`<canonical>.ctx.tmp.onnx`) for the exact same
/// model `stem` left behind by a previously crashed/killed compile. Must only be called
/// while holding `QNN_CACHE_LOCK` so no in-flight compile for this process is active.
pub fn prune_orphaned_qnn_temp_files(cache_dir: &Path, model_path: &Path) -> usize {
    let stem = model_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("model");
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let Some(name_str) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let Some(base) = name_str.strip_suffix(".tmp.onnx") else {
            continue;
        };
        let candidate_ctx = format!("{base}.onnx");
        if parse_qnn_context_cache_stem(&candidate_ctx) == Some(stem) {
            match std::fs::remove_file(entry.path()) {
                Ok(()) => removed += 1,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => {}
            }
        }
    }
    removed
}

/// Remove stale QNN HTP context cache files in `cache_dir` belonging to the exact same
/// model `stem` while keeping `keep_path` intact and never touching unrelated stems
/// (including numeric- or version-suffixed stems) or `.tmp.onnx` files.
pub fn prune_stale_qnn_context_caches(
    cache_dir: &Path,
    model_path: &Path,
    keep_path: &Path,
) -> usize {
    let stem = model_path
        .file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("model");
    let keep_name = keep_path.file_name().and_then(|s| s.to_str());
    let Ok(entries) = std::fs::read_dir(cache_dir) else {
        return 0;
    };
    let mut removed = 0usize;
    for entry in entries.flatten() {
        if !entry.file_type().map(|t| t.is_file()).unwrap_or(false) {
            continue;
        }
        let Some(name_str) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if keep_name == Some(name_str.as_str()) {
            continue;
        }
        if parse_qnn_context_cache_stem(&name_str) == Some(stem) {
            match std::fs::remove_file(entry.path()) {
                Ok(()) => removed += 1,
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => {}
            }
        }
    }
    removed
}

/// Build `QNNExecutionProvider.*`-prefixed options for `SessionBuilder::with_devices`.
/// (`ort 2.0.0-rc.15` strips the `"QNNExecutionProvider."` prefix before passing to ORT.)
/// Note: `libonnxruntime_providers_qnn.so` rejects setting BOTH `backend_path` and
/// `backend_type`, so we emit `backend_path` exclusively when provided and fall back
/// to `backend_type = "htp"` otherwise.
pub fn build_qnn_device_options(
    perf_mode: &str,
    backend_path: Option<&str>,
    is_cached_ctx: bool,
) -> Vec<(String, String)> {
    let mut opts = Vec::with_capacity(7);
    if let Some(trimmed) = backend_path.map(str::trim).filter(|s| !s.is_empty()) {
        opts.push((
            "QNNExecutionProvider.backend_path".to_string(),
            trimmed.to_string(),
        ));
    } else {
        opts.push((
            "QNNExecutionProvider.backend_type".to_string(),
            "htp".to_string(),
        ));
    }
    opts.push((
        "QNNExecutionProvider.htp_performance_mode".to_string(),
        perf_mode.to_string(),
    ));
    opts.push((
        "QNNExecutionProvider.htp_graph_finalization_optimization_mode".to_string(),
        "2".to_string(),
    ));
    opts.push((
        "QNNExecutionProvider.profiling_level".to_string(),
        "off".to_string(),
    ));
    opts.push((
        "QNNExecutionProvider.offload_graph_io_quantization".to_string(),
        "1".to_string(),
    ));
    if is_cached_ctx {
        opts.push((
            "QNNExecutionProvider.htp_context_init_acceleration".to_string(),
            "1".to_string(),
        ));
    }
    opts
}

pub fn preferred_backend_order_for_platform(
    is_android: bool,
    is_apple: bool,
    is_windows: bool,
    qnn_ready: bool,
) -> Vec<AccelBackend> {
    if is_apple {
        vec![AccelBackend::CoreMl, AccelBackend::XnnpackCpu, AccelBackend::Cpu]
    } else if is_android {
        // Android 15 deprecated NNAPI; default to Qualcomm QNN HTP NPU when ready,
        // otherwise XNNPACK NEON/SIMD -> CPU (explicit `nnapi` pref remains supported).
        if qnn_ready {
            vec![
                AccelBackend::QnnHtp,
                AccelBackend::XnnpackCpu,
                AccelBackend::Cpu,
            ]
        } else {
            vec![AccelBackend::XnnpackCpu, AccelBackend::Cpu]
        }
    } else if is_windows {
        vec![
            AccelBackend::DirectMl,
            AccelBackend::XnnpackCpu,
            AccelBackend::Cpu,
        ]
    } else {
        vec![AccelBackend::XnnpackCpu, AccelBackend::Cpu]
    }
}

pub fn preferred_backend_order_for(qnn_ready: bool) -> Vec<AccelBackend> {
    preferred_backend_order_for_platform(
        cfg!(target_os = "android"),
        cfg!(target_os = "ios") || cfg!(target_os = "macos"),
        cfg!(target_os = "windows"),
        qnn_ready,
    )
}

/// Detect the preferred accelerator order for the current OS / mobile architecture.
pub fn preferred_backend_order() -> Vec<AccelBackend> {
    preferred_backend_order_for(is_qnn_npu_available())
}

/// Zero-dependency deterministic fallback & fast local runner:
/// builds L2-normalized 512-d spatial+color+gradient embeddings for images and
/// character/word n-gram + color-concept embeddings for text so indexing,
/// near-duplicate detection, and search work offline even before model weights are downloaded.
pub struct LightweightVisionTextRunner {
    backend: AccelBackend,
    tokenizer: Option<WordPieceTokenizer>,
}

impl LightweightVisionTextRunner {
    pub fn new(backend: AccelBackend, tokenizer_path: Option<&Path>) -> Self {
        let tokenizer = tokenizer_path.and_then(|p| WordPieceTokenizer::from_file(p).ok());
        Self { backend, tokenizer }
    }
}

impl VisionTextRunner for LightweightVisionTextRunner {
    fn backend(&self) -> AccelBackend {
        self.backend
    }

    fn encode_image(&self, img: &DynamicImage) -> Result<[f32; EMBED_DIM], String> {
        // Run the exact CLIP 224x224 NCHW preprocessing so latency & memory paths match real models.
        let tensor = preprocess_clip_tensor(img);
        let side = VISION_EDGE as usize;
        let plane = side * side;
        let mut out = [0.0f32; EMBED_DIM];

        // 1) 8x8 spatial grid × 3 channels × (mean, variance) = 384 dims
        let cell = side / 8;
        let mut idx = 0usize;
        for ch in 0..3 {
            let base = ch * plane;
            for gy in 0..8 {
                for gx in 0..8 {
                    let mut sum = 0.0f32;
                    let mut sum_sq = 0.0f32;
                    let mut cnt = 0.0f32;
                    for dy in 0..cell {
                        let row = (gy * cell + dy) * side + gx * cell;
                        for dx in 0..cell {
                            let v = tensor[base + row + dx];
                            sum += v;
                            sum_sq += v * v;
                            cnt += 1.0;
                        }
                    }
                    let mean = sum / cnt.max(1.0);
                    let var = ((sum_sq / cnt.max(1.0)) - mean * mean).max(0.0).sqrt();
                    out[idx] = mean;
                    out[idx + 1] = var;
                    idx += 2;
                }
            }
        }

        // 2) Global color & luminance histogram features in remaining 128 dims (384..512)
        let small = img.thumbnail(32, 32).to_rgb8();
        for px in small.pixels() {
            let r_bin = (px[0] as usize) >> 5; // 0..8
            let g_bin = (px[1] as usize) >> 5;
            let b_bin = (px[2] as usize) >> 5;
            let bucket = (r_bin * 16 + g_bin * 2 + (b_bin >> 2)) % 128;
            out[384 + bucket] += 1.0;
        }

        normalize_l2(&mut out);
        Ok(out)
    }

    fn encode_text(&self, text: &str) -> Result<[f32; EMBED_DIM], String> {
        let mut out = [0.0f32; EMBED_DIM];
        if let Some(tok) = &self.tokenizer {
            let (ids, mask) = tok.encode(text);
            for (i, (&id, &m)) in ids.iter().zip(mask.iter()).enumerate() {
                if m == 0 {
                    break;
                }
                let h = mix_hash((id as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) ^ (i as u64));
                let slot = (h as usize) % EMBED_DIM;
                let sign = if (h >> 63) == 0 { 1.0 } else { -1.0 };
                out[slot] += sign;
            }
        } else {
            for (i, ch) in text.to_lowercase().chars().enumerate() {
                let h = mix_hash((ch as u64).wrapping_mul(0x517C_C1B7_2722_0A95) ^ (i as u64));
                let slot = (h as usize) % EMBED_DIM;
                let sign = if (h >> 63) == 0 { 1.0 } else { -1.0 };
                out[slot] += sign;
            }
        }
        normalize_l2(&mut out);
        Ok(out)
    }
}

/// Return selectable accelerator options for the given QNN readiness state.
pub fn selectable_backends_for(qnn_ready: bool) -> Vec<BackendOption> {
    let mut opts = vec![BackendOption {
        id: "auto".to_string(),
        label_zh: "自动".to_string(),
        label_en: "Auto".to_string(),
    }];
    for b in preferred_backend_order_for(qnn_ready) {
        opts.push(BackendOption {
            id: b.as_str().to_string(),
            label_zh: match b {
                AccelBackend::CoreMl => "神经网络引擎".to_string(),
                AccelBackend::QnnHtp => "高通 NPU".to_string(),
                AccelBackend::Nnapi => "端侧加速".to_string(),
                AccelBackend::VulkanGpu => "图形加速".to_string(),
                AccelBackend::DirectMl => "图形加速".to_string(),
                AccelBackend::XnnpackCpu => "省电多核".to_string(),
                AccelBackend::Cpu => "兼容模式".to_string(),
            },
            label_en: match b {
                AccelBackend::QnnHtp => "Qualcomm NPU".to_string(),
                other => other.display_en().to_string(),
            },
        });
    }
    opts
}

/// Return selectable accelerator options for the current OS / platform.
pub fn selectable_backends() -> Vec<BackendOption> {
    selectable_backends_for(is_qnn_npu_available())
}

pub fn device_arch_summary() -> String {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    format!("{} · {} 核", std::env::consts::ARCH, cores)
}

/// Non-trivial 64x64 color gradient probe image for startup hardware self-check.
pub fn build_self_check_probe_image() -> DynamicImage {
    let mut img = RgbImage::new(64, 64);
    for y in 0..64u32 {
        for x in 0..64u32 {
            let r = (x * 4).min(255) as u8;
            let g = (y * 4).min(255) as u8;
            let b = ((x + y) * 2).min(255) as u8;
            img.put_pixel(x, y, Rgb([r, g, b]));
        }
    }
    DynamicImage::ImageRgb8(img)
}

/// Perform a startup hardware self-check using a non-trivial gradient probe image.
pub fn run_startup_self_check(
    runner: &dyn VisionTextRunner,
    preferred_mode: &str,
    core_pack_ready: bool,
) -> SelfCheckReport {
    run_startup_self_check_with_qnn(
        runner,
        preferred_mode,
        core_pack_ready,
        is_qnn_npu_available(),
    )
}

pub fn run_startup_self_check_with_qnn(
    runner: &dyn VisionTextRunner,
    preferred_mode: &str,
    core_pack_ready: bool,
    qnn_ready: bool,
) -> SelfCheckReport {
    let probe = build_self_check_probe_image();
    let started = Instant::now();
    let probe_res = runner.encode_image(&probe);
    let elapsed_ms = started.elapsed().as_secs_f32() * 1000.0;

    let timeout_ms = if runner.is_semantic() { 6000.0 } else { 1000.0 };
    let (backend, passed, fallback_reason) = match probe_res {
        Ok(vec) => {
            let finite = vec.iter().all(|v| v.is_finite());
            let norm = vec.iter().map(|v| v * v).sum::<f32>().sqrt();
            if finite && norm.is_finite() && norm > 0.5 && elapsed_ms < timeout_ms {
                (runner.backend(), true, None)
            } else if !finite || !norm.is_finite() || norm <= 0.5 {
                (
                    AccelBackend::Cpu,
                    false,
                    Some("加速通道输出异常，已自动回退到兼容模式".to_string()),
                )
            } else {
                (
                    AccelBackend::Cpu,
                    false,
                    Some("加速通道响应超时，已自动回退到兼容模式".to_string()),
                )
            }
        }
        Err(err) => (
            AccelBackend::Cpu,
            false,
            Some(format!("加速通道不可用，已自动回退：{err}")),
        ),
    };

    let checked_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);

    let (runtime_mode_zh, runtime_mode_en) = if runner.is_semantic() {
        (
            "端侧中英语义搜图已就绪 · 纯离线运行".to_string(),
            "On-device bilingual semantic search ready · Offline".to_string(),
        )
    } else if core_pack_ready {
        (
            "语义模型已下载 · 正在使用兼容模式".to_string(),
            "Semantic pack installed · Fallback mode active".to_string(),
        )
    } else {
        (
            "轻量离线引擎运行中（可下载语义模型开启搜画面）".to_string(),
            "Lightweight offline engine active".to_string(),
        )
    };

    SelfCheckReport {
        backend,
        preferred_mode: preferred_mode.to_string(),
        label_zh: backend.display_zh().to_string(),
        label_en: backend.display_en().to_string(),
        runtime_mode_zh,
        runtime_mode_en,
        device_arch: device_arch_summary(),
        soc_name: detected_soc_name(),
        qnn_ready,
        context_cached: passed && runner.context_cached(),
        available_backends: selectable_backends_for(qnn_ready),
        passed,
        latency_ms: (elapsed_ms * 10.0).round() / 10.0,
        fallback_reason,
        checked_at,
    }
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0f32;
    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
    }
    dot.clamp(-1.0, 1.0)
}

pub fn normalize_l2(vec: &mut [f32]) {
    let norm = vec.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 1e-8 {
        for v in vec.iter_mut() {
            *v /= norm;
        }
    }
}

fn mix_hash(mut x: u64) -> u64 {
    x ^= x >> 30;
    x = x.wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x ^= x >> 27;
    x = x.wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^= x >> 31;
    x
}

#[cfg(feature = "ort-runtime")]
pub mod ort_backend {
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::Duration;

    use image::DynamicImage;
    use ort::environment::Environment;
    use ort::ep;
    use ort::memory::DeviceType;
    use ort::session::builder::{AutoDevicePolicy, GraphOptimizationLevel, SessionBuilder};
    use ort::session::Session;
    use ort::value::Tensor;

    use super::{
        build_qnn_device_options, current_build_fingerprint, normalize_l2,
        prune_orphaned_qnn_temp_files, prune_stale_qnn_context_caches, qnn_context_cache_path,
        VisionTextRunner,
    };
    use crate::preprocess::preprocess_clip_tensor;
    use crate::tokenizer::WordPieceTokenizer;
    use crate::types::{AccelBackend, EMBED_DIM, MAX_TEXT_LEN, VISION_EDGE};

    const QNN_EP_NAME: &str = "QNNExecutionProvider";
    const QNN_COMPILE_TIMEOUT: Duration = Duration::from_secs(45);

    // Use Mutex<Option<...>> instead of OnceLock<Result<...>> so transient init failure
    // is never cached permanently for the rest of the process lifetime.
    static SHARED_ORT_ENV: Mutex<Option<Arc<Environment>>> = Mutex::new(None);
    static QNN_EP_REGISTERED_PATH: Mutex<Option<PathBuf>> = Mutex::new(None);
    // Serialize QNN cache reads, compiles, atomic publishes, reloads, and failure cleanups
    // so concurrent startup warmup and Settings self-checks never race on cache files or
    // double-compile large models in RAM simultaneously.
    static QNN_CACHE_LOCK: Mutex<()> = Mutex::new(());

    fn candidate_ort_dylibs() -> Vec<PathBuf> {
        let mut out = Vec::new();
        if let Ok(env_path) = std::env::var("ORT_DYLIB_PATH") {
            let trimmed = env_path.trim();
            if !trimmed.is_empty() {
                out.push(PathBuf::from(trimmed));
            }
        }
        #[cfg(target_os = "android")]
        {
            out.push(PathBuf::from("libonnxruntime.so"));
        }
        #[cfg(target_os = "windows")]
        {
            out.push(PathBuf::from("onnxruntime.dll"));
        }
        #[cfg(target_os = "macos")]
        {
            out.push(PathBuf::from("libonnxruntime.dylib"));
        }
        #[cfg(all(unix, not(target_os = "android"), not(target_os = "macos")))]
        {
            out.push(PathBuf::from("libonnxruntime.so"));
        }
        out
    }

    fn candidate_qnn_ep_path() -> Option<PathBuf> {
        if let Ok(env_path) = std::env::var("ORT_QNN_EP_PATH") {
            let trimmed = env_path.trim();
            if !trimmed.is_empty() {
                let path = PathBuf::from(trimmed);
                if path.is_file() {
                    return Some(path);
                }
            }
        }
        #[cfg(target_os = "android")]
        {
            Some(PathBuf::from("libonnxruntime_providers_qnn.so"))
        }
        #[cfg(not(target_os = "android"))]
        {
            None
        }
    }

    fn qnn_backend_lib_path() -> Option<String> {
        let raw = std::env::var("ORT_QNN_BACKEND_PATH").ok()?;
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        let path = Path::new(trimmed);
        if path.is_file() {
            Some(trimmed.to_string())
        } else {
            None
        }
    }

    fn ensure_qnn_ep_registered(env: &Environment) {
        let Some(ep_path) = candidate_qnn_ep_path() else {
            return;
        };
        let mut guard = QNN_EP_REGISTERED_PATH
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if guard.as_ref() == Some(&ep_path) {
            return;
        }
        match env.register_ep_library(QNN_EP_NAME, &ep_path) {
            Ok(()) => {
                *guard = Some(ep_path.clone());
                eprintln!(
                    "[aperdex-qnn] registered QNN plugin EP library: {}",
                    ep_path.display()
                );
            }
            Err(err) => {
                eprintln!(
                    "[aperdex-qnn] register_ep_library({}) skipped/failed: {err}",
                    ep_path.display()
                );
            }
        }
    }

    pub fn shared_ort_env() -> Result<Arc<Environment>, String> {
        let mut guard = SHARED_ORT_ENV.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(env) = guard.as_ref() {
            ensure_qnn_ep_registered(env);
            return Ok(Arc::clone(env));
        }

        let mut last_err = String::from("no ONNX Runtime library path configured");
        for cand in candidate_ort_dylibs() {
            match ort::init_from(&cand) {
                Ok(builder) => match builder.with_name("aperdex-mobile").build() {
                    Ok(env) => {
                        let env = Arc::new(env);
                        ensure_qnn_ep_registered(&env);
                        *guard = Some(Arc::clone(&env));
                        return Ok(env);
                    }
                    Err(e) => last_err = format!("ort env build ({}): {e}", cand.display()),
                },
                Err(e) => last_err = format!("ort init_from ({}): {e}", cand.display()),
            }
        }
        Err(last_err)
    }

    pub fn has_qnn_npu_device() -> bool {
        let Ok(env) = shared_ort_env() else {
            return false;
        };
        let found = env.devices().any(|d| {
            d.ep().ok() == Some(QNN_EP_NAME) && d.hardware_device().ty() == DeviceType::NPU
        });
        found
    }

    fn commit_with_timeout(
        mut builder: SessionBuilder,
        model_path: &Path,
        timeout: Duration,
    ) -> Result<Session, String> {
        let canceler = builder.canceler();
        let done_signal = Arc::new((Mutex::new(false), Condvar::new()));
        let signal_bg = Arc::clone(&done_signal);
        let watchdog = std::thread::spawn(move || {
            let (lock, cvar) = &*signal_bg;
            let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            let (completed, _) = cvar
                .wait_timeout_while(guard, timeout, |done| !*done)
                .unwrap_or_else(|e| e.into_inner());
            if !*completed {
                eprintln!(
                    "[aperdex-qnn] session build exceeded {:?}, requesting cancellation",
                    timeout
                );
                let _ = canceler.cancel();
            }
        });

        let res = builder
            .commit_from_file(model_path)
            .map_err(|e| format!("ort load {}: {e}", model_path.display()));

        {
            let (lock, cvar) = &*done_signal;
            let mut completed = lock.lock().unwrap_or_else(|e| e.into_inner());
            *completed = true;
            cvar.notify_all();
        }
        let _ = watchdog.join();
        res
    }

    fn apply_dim_overrides(
        mut builder: SessionBuilder,
        dim_overrides: &[(&str, i64)],
    ) -> Result<SessionBuilder, String> {
        for &(name, size) in dim_overrides {
            builder = builder
                .with_dimension_override(name, size)
                .map_err(|e| format!("ort dim override {name}={size}: {e}"))?;
        }
        Ok(builder)
    }

    fn build_cached_qnn_session(
        env: &Environment,
        ctx_path: &Path,
        threads: usize,
        perf_mode: &str,
        backend_path: Option<&str>,
        dim_overrides: &[(&str, i64)],
    ) -> Result<Session, String> {
        let opts = build_qnn_device_options(perf_mode, backend_path, true);
        let builder = Session::builder(env)
            .map_err(|e| format!("ort qnn ctx builder: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("ort opt level: {e}"))?
            .with_intra_threads(threads)
            .map_err(|e| format!("ort threads: {e}"))?
            .with_memory_pattern(false)
            .map_err(|e| format!("ort mem pattern: {e}"))?;
        let builder = apply_dim_overrides(builder, dim_overrides)?;
        let npu_devices = env
            .devices()
            .filter(|d| {
                d.ep().ok() == Some(QNN_EP_NAME) && d.hardware_device().ty() == DeviceType::NPU
            })
            .take(1);
        let builder = builder
            .with_devices(npu_devices, Some(&opts))
            .map_err(|e| format!("ort qnn ctx with_devices: {e}"))?;
        commit_with_timeout(builder, ctx_path, QNN_COMPILE_TIMEOUT)
    }

    fn build_uncached_qnn_session(
        env: &Environment,
        model_path: &Path,
        threads: usize,
        perf_mode: &str,
        backend_path: Option<&str>,
        dim_overrides: &[(&str, i64)],
    ) -> Result<Session, String> {
        let opts = build_qnn_device_options(perf_mode, backend_path, false);
        let builder = Session::builder(env)
            .map_err(|e| format!("ort qnn builder: {e}"))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| format!("ort opt level: {e}"))?
            .with_intra_threads(threads)
            .map_err(|e| format!("ort threads: {e}"))?
            .with_memory_pattern(false)
            .map_err(|e| format!("ort mem pattern: {e}"))?;
        let builder = apply_dim_overrides(builder, dim_overrides)?;
        let npu_devices = env
            .devices()
            .filter(|d| {
                d.ep().ok() == Some(QNN_EP_NAME) && d.hardware_device().ty() == DeviceType::NPU
            })
            .take(1);
        let builder = builder
            .with_devices(npu_devices, Some(&opts))
            .map_err(|e| format!("ort qnn with_devices: {e}"))?;
        commit_with_timeout(builder, model_path, QNN_COMPILE_TIMEOUT)
    }

    fn try_build_qnn_session(
        env: &Environment,
        model_path: &Path,
        threads: usize,
        cache_dir: Option<&Path>,
        perf_mode: &str,
        dim_overrides: &[(&str, i64)],
    ) -> Result<(Session, bool), String> {
        let has_npu = env.devices().any(|d| {
            d.ep().ok() == Some(QNN_EP_NAME) && d.hardware_device().ty() == DeviceType::NPU
        });
        if !has_npu {
            return Err("no QNNExecutionProvider NPU device registered".to_string());
        }

        let backend_path = qnn_backend_lib_path();

        if let Some(dir) = cache_dir {
            let _cache_guard = QNN_CACHE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            let _ = fs::create_dir_all(dir);
            let _ = prune_orphaned_qnn_temp_files(dir, model_path);
            let file_len = fs::metadata(model_path).map(|m| m.len()).unwrap_or(0);
            let fp = current_build_fingerprint();
            let final_ctx = qnn_context_cache_path(dir, model_path, file_len, &fp);

            // 1) Fast path: load precompiled context binary if valid (> 1024 bytes).
            if fs::metadata(&final_ctx)
                .map(|m| m.len() > 1024)
                .unwrap_or(false)
            {
                match build_cached_qnn_session(
                    env,
                    &final_ctx,
                    threads,
                    perf_mode,
                    backend_path.as_deref(),
                    dim_overrides,
                ) {
                    Ok(sess) => {
                        let pruned = prune_stale_qnn_context_caches(dir, model_path, &final_ctx);
                        eprintln!(
                            "[aperdex-qnn] loaded cached HTP context: {} (pruned {pruned} stale)",
                            final_ctx.display()
                        );
                        return Ok((sess, true));
                    }
                    Err(err) => {
                        eprintln!(
                            "[aperdex-qnn] cached context {} invalid ({err}), removing & recompiling",
                            final_ctx.display()
                        );
                        let _ = fs::remove_file(&final_ctx);
                    }
                }
            }

            // 2) Compile path: compile source .onnx on QNN HTP into a deterministic temp file
            //    under `QNN_CACHE_LOCK` and atomically publish to `final_ctx`.
            let tmp_name = format!(
                "{}.tmp.onnx",
                final_ctx
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("qnn_ctx")
            );
            let tmp_ctx = dir.join(tmp_name);
            let _ = fs::remove_file(&tmp_ctx);
            let tmp_ctx_str = tmp_ctx.to_string_lossy().to_string();
            let opts = build_qnn_device_options(perf_mode, backend_path.as_deref(), false);

            let mut builder = Session::builder(env)
                .map_err(|e| format!("ort qnn builder: {e}"))?
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .map_err(|e| format!("ort opt level: {e}"))?
                .with_intra_threads(threads)
                .map_err(|e| format!("ort threads: {e}"))?
                .with_memory_pattern(false)
                .map_err(|e| format!("ort mem pattern: {e}"))?;
            builder = apply_dim_overrides(builder, dim_overrides)?;
            builder = builder
                .with_config_entry("ep.context_enable", "1")
                .map_err(|e| format!("ort ep.context_enable: {e}"))?
                .with_config_entry("ep.context_embed_mode", "1")
                .map_err(|e| format!("ort ep.context_embed_mode: {e}"))?
                .with_config_entry("ep.context_file_path", &tmp_ctx_str)
                .map_err(|e| format!("ort ep.context_file_path: {e}"))?;
            let npu_devices = env
                .devices()
                .filter(|d| {
                    d.ep().ok() == Some(QNN_EP_NAME) && d.hardware_device().ty() == DeviceType::NPU
                })
                .take(1);
            builder = builder
                .with_devices(npu_devices, Some(&opts))
                .map_err(|e| format!("ort qnn with_devices: {e}"))?;

            match commit_with_timeout(builder, model_path, QNN_COMPILE_TIMEOUT) {
                Ok(compiled_sess) => {
                    let cached = if fs::metadata(&tmp_ctx)
                        .map(|m| m.len() > 1024)
                        .unwrap_or(false)
                    {
                        if fs::rename(&tmp_ctx, &final_ctx).is_ok() {
                            true
                        } else if fs::copy(&tmp_ctx, &final_ctx).is_ok() {
                            let _ = fs::remove_file(&tmp_ctx);
                            true
                        } else {
                            let _ = fs::remove_file(&tmp_ctx);
                            let _ = fs::remove_file(&final_ctx);
                            false
                        }
                    } else {
                        let _ = fs::remove_file(&tmp_ctx);
                        false
                    };
                    if cached {
                        let pruned = prune_stale_qnn_context_caches(dir, model_path, &final_ctx);
                        eprintln!(
                            "[aperdex-qnn] compiled & cached HTP context: {} (pruned {pruned} stale)",
                            final_ctx.display()
                        );
                        // Drop the compile-time session before loading `final_ctx` so QNN's
                        // `libQnnHtpPrepare.so` compiler IR (~600-740 MB per large model) is
                        // released immediately instead of staying pinned in RAM until app kill.
                        drop(compiled_sess);
                        match build_cached_qnn_session(
                            env,
                            &final_ctx,
                            threads,
                            perf_mode,
                            backend_path.as_deref(),
                            dim_overrides,
                        ) {
                            Ok(warm_sess) => {
                                eprintln!(
                                    "[aperdex-qnn] reloaded freshly cached HTP context: {}",
                                    final_ctx.display()
                                );
                                return Ok((warm_sess, true));
                            }
                            Err(err) => {
                                eprintln!(
                                    "[aperdex-qnn] reload of freshly cached context {} failed ({err}); removing cache and retrying uncached QNN",
                                    final_ctx.display()
                                );
                                let _ = fs::remove_file(&final_ctx);
                                let uncached_sess = build_uncached_qnn_session(
                                    env,
                                    model_path,
                                    threads,
                                    perf_mode,
                                    backend_path.as_deref(),
                                    dim_overrides,
                                )?;
                                return Ok((uncached_sess, false));
                            }
                        }
                    }
                    return Ok((compiled_sess, false));
                }
                Err(err) => {
                    let _ = fs::remove_file(&tmp_ctx);
                    return Err(err);
                }
            }
        }

        // Uncached QNN session fallback when no cache_dir is provided.
        let sess = build_uncached_qnn_session(
            env,
            model_path,
            threads,
            perf_mode,
            backend_path.as_deref(),
            dim_overrides,
        )?;
        Ok((sess, false))
    }

    /// Build an ONNX Runtime session tuned for mobile RAM & thermals with optional
    /// QNN HTP NPU context binary caching, static shape overrides, and guaranteed CPU fallback.
    pub fn build_mobile_session_with_options(
        model_path: &Path,
        backend: AccelBackend,
        cache_dir: Option<&Path>,
        perf_mode: &str,
        dim_overrides: &[(&str, i64)],
    ) -> Result<(Session, AccelBackend, bool), String> {
        let env = shared_ort_env()?;
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 4))
            .unwrap_or(2);

        let try_build_non_qnn = |use_nnapi: bool, use_xnnpack: bool| -> Result<Session, String> {
            // CRITICAL (`ort 2.0.0-rc.15`): `Session::builder` sets `AutoDevicePolicy::MaxEfficiency`
            // by default. Force `PreferCPU` on every non-QNN session so ORT never silently routes
            // CPU/XNNPACK/NNAPI fallback sessions back onto the QNN plugin EP!
            let mut builder = Session::builder(&env)
                .map_err(|e| format!("ort session builder: {e}"))?
                .with_auto_device(AutoDevicePolicy::PreferCPU)
                .unwrap_or_else(|e| {
                    eprintln!("[aperdex-ort] with_auto_device(PreferCPU) warning: {e}");
                    e.recover()
                })
                .with_optimization_level(GraphOptimizationLevel::Level3)
                .map_err(|e| format!("ort opt level: {e}"))?
                .with_intra_threads(threads)
                .map_err(|e| format!("ort threads: {e}"))?
                .with_memory_pattern(false)
                .map_err(|e| format!("ort mem pattern: {e}"))?;
            builder = apply_dim_overrides(builder, dim_overrides)?;

            let mut eps = Vec::new();
            if use_nnapi {
                eps.push(ep::NNAPI::default().build());
            }
            if use_xnnpack {
                eps.push(ep::XNNPACK::default().build());
            }
            if !eps.is_empty() {
                builder = builder
                    .with_execution_providers(eps)
                    .map_err(|e| format!("ort execution providers: {e}"))?;
            }
            builder
                .commit_from_file(model_path)
                .map_err(|e| format!("ort load {}: {e}", model_path.display()))
        };

        // Fallback chain per model: QnnHtp -> XnnpackCpu -> Cpu. Never crash!
        match backend {
            AccelBackend::QnnHtp => {
                match try_build_qnn_session(
                    &env,
                    model_path,
                    threads,
                    cache_dir,
                    perf_mode,
                    dim_overrides,
                ) {
                    Ok((sess, cached)) => return Ok((sess, AccelBackend::QnnHtp, cached)),
                    Err(err) => {
                        eprintln!(
                            "[aperdex-qnn] {} failed on QNN HTP ({err}), falling back to XNNPACK/CPU",
                            model_path.display()
                        );
                    }
                }
                if let Ok(sess) = try_build_non_qnn(false, true) {
                    return Ok((sess, AccelBackend::XnnpackCpu, false));
                }
            }
            AccelBackend::Nnapi => {
                if let Ok(sess) = try_build_non_qnn(true, true) {
                    return Ok((sess, AccelBackend::Nnapi, false));
                }
                if let Ok(sess) = try_build_non_qnn(false, true) {
                    return Ok((sess, AccelBackend::XnnpackCpu, false));
                }
            }
            AccelBackend::XnnpackCpu | AccelBackend::VulkanGpu | AccelBackend::DirectMl => {
                if let Ok(sess) = try_build_non_qnn(false, true) {
                    return Ok((sess, AccelBackend::XnnpackCpu, false));
                }
            }
            AccelBackend::CoreMl | AccelBackend::Cpu => {}
        }

        let sess = try_build_non_qnn(false, false)?;
        Ok((sess, AccelBackend::Cpu, false))
    }

    /// Build an ONNX Runtime session tuned for mobile RAM & thermals, with safe CPU fallback.
    pub fn build_mobile_session(
        model_path: &Path,
        backend: AccelBackend,
    ) -> Result<(Session, AccelBackend), String> {
        let (sess, actual, _) =
            build_mobile_session_with_options(model_path, backend, None, "balanced", &[])?;
        Ok((sess, actual))
    }

    /// Real ONNX Runtime mobile runner executing static-shape `[1, 3, 224, 224]` Chinese-CLIP
    /// vision and `[1, 52]` text INT8 models completely offline on device.
    pub struct OrtMobileRunner {
        backend: AccelBackend,
        context_cached: bool,
        vision: Mutex<Session>,
        text: Mutex<Session>,
        tokenizer: WordPieceTokenizer,
    }

    impl OrtMobileRunner {
        pub fn load(
            vision_path: &Path,
            text_path: &Path,
            tokenizer_path: &Path,
            preferred_backend: AccelBackend,
            cache_dir: Option<&Path>,
        ) -> Result<Self, String> {
            let tokenizer = WordPieceTokenizer::from_file(tokenizer_path)?;
            let (vision, actual_backend, vision_cached) = build_mobile_session_with_options(
                vision_path,
                preferred_backend,
                cache_dir,
                "balanced",
                &[],
            )?;
            let (text, text_backend, text_cached) = build_mobile_session_with_options(
                text_path,
                actual_backend,
                cache_dir,
                "burst",
                &[],
            )?;
            let context_cached = (actual_backend == AccelBackend::QnnHtp && vision_cached)
                || (text_backend == AccelBackend::QnnHtp && text_cached);
            Ok(Self {
                backend: actual_backend,
                context_cached,
                vision: Mutex::new(vision),
                text: Mutex::new(text),
                tokenizer,
            })
        }
    }

    impl VisionTextRunner for OrtMobileRunner {
        fn backend(&self) -> AccelBackend {
            self.backend
        }

        fn is_semantic(&self) -> bool {
            true
        }

        fn context_cached(&self) -> bool {
            self.context_cached
        }

        fn encode_image(&self, img: &DynamicImage) -> Result<[f32; EMBED_DIM], String> {
            let data = preprocess_clip_tensor(img);
            let shape = [1usize, 3, VISION_EDGE as usize, VISION_EDGE as usize];
            let input = Tensor::from_array((shape, data))
                .map_err(|e| format!("vision tensor: {e}"))?;
            let mut guard = self.vision.lock().map_err(|_| "vision mutex poisoned")?;
            let outputs = guard
                .run(ort::inputs!["pixel_values" => input])
                .map_err(|e| format!("vision run: {e}"))?;
            let (_shape, slice) = outputs[0]
                .try_extract_tensor::<f32>()
                .map_err(|e| format!("vision extract: {e}"))?;
            let mut emb = [0.0f32; EMBED_DIM];
            let copy_len = slice.len().min(EMBED_DIM);
            emb[..copy_len].copy_from_slice(&slice[..copy_len]);
            normalize_l2(&mut emb);
            Ok(emb)
        }

        fn encode_text(&self, text: &str) -> Result<[f32; EMBED_DIM], String> {
            let (ids, mask) = self.tokenizer.encode(text);
            let shape = [1usize, MAX_TEXT_LEN];
            let ids_t = Tensor::from_array((shape, ids.to_vec()))
                .map_err(|e| format!("text ids tensor: {e}"))?;
            let mask_t = Tensor::from_array((shape, mask.to_vec()))
                .map_err(|e| format!("text mask tensor: {e}"))?;
            let mut guard = self.text.lock().map_err(|_| "text mutex poisoned")?;
            let outputs = guard
                .run(ort::inputs!["input_ids" => ids_t, "attention_mask" => mask_t])
                .map_err(|e| format!("text run: {e}"))?;
            let (_shape, slice) = outputs[0]
                .try_extract_tensor::<f32>()
                .map_err(|e| format!("text extract: {e}"))?;
            let mut emb = [0.0f32; EMBED_DIM];
            let copy_len = slice.len().min(EMBED_DIM);
            emb[..copy_len].copy_from_slice(&slice[..copy_len]);
            normalize_l2(&mut emb);
            Ok(emb)
        }
    }
}
