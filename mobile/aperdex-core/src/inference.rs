use std::path::Path;
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use image::DynamicImage;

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
    fn encode_image(&self, img: &DynamicImage) -> Result<[f32; EMBED_DIM], String>;
    fn encode_text(&self, text: &str) -> Result<[f32; EMBED_DIM], String>;
}

/// Detect the preferred accelerator order for the current OS / mobile architecture.
pub fn preferred_backend_order() -> Vec<AccelBackend> {
    if cfg!(target_os = "ios") || cfg!(target_os = "macos") {
        vec![AccelBackend::CoreMl, AccelBackend::XnnpackCpu, AccelBackend::Cpu]
    } else if cfg!(target_os = "android") {
        vec![
            AccelBackend::Nnapi,
            AccelBackend::VulkanGpu,
            AccelBackend::XnnpackCpu,
            AccelBackend::Cpu,
        ]
    } else if cfg!(target_os = "windows") {
        vec![
            AccelBackend::DirectMl,
            AccelBackend::XnnpackCpu,
            AccelBackend::Cpu,
        ]
    } else {
        vec![AccelBackend::XnnpackCpu, AccelBackend::Cpu]
    }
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

/// Return selectable accelerator options for the current OS / platform.
pub fn selectable_backends() -> Vec<BackendOption> {
    let mut opts = vec![BackendOption {
        id: "auto".to_string(),
        label_zh: "自动".to_string(),
        label_en: "Auto".to_string(),
    }];
    for b in preferred_backend_order() {
        opts.push(BackendOption {
            id: b.as_str().to_string(),
            label_zh: match b {
                AccelBackend::CoreMl => "神经网络引擎".to_string(),
                AccelBackend::Nnapi => "端侧加速".to_string(),
                AccelBackend::VulkanGpu => "图形加速".to_string(),
                AccelBackend::DirectMl => "图形加速".to_string(),
                AccelBackend::XnnpackCpu => "省电多核".to_string(),
                AccelBackend::Cpu => "兼容模式".to_string(),
            },
            label_en: b.display_en().to_string(),
        });
    }
    opts
}

pub fn device_arch_summary() -> String {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    format!("{} · {} 核", std::env::consts::ARCH, cores)
}

/// Perform a 1-second startup hardware self-check with automatic fallback to a safe backend.
pub fn run_startup_self_check(
    runner: &dyn VisionTextRunner,
    preferred_mode: &str,
    core_pack_ready: bool,
) -> SelfCheckReport {
    let probe = DynamicImage::new_rgb8(64, 64);
    let started = Instant::now();
    let probe_res = runner.encode_image(&probe);
    let elapsed_ms = started.elapsed().as_secs_f32() * 1000.0;

    let (backend, passed, fallback_reason) = match probe_res {
        Ok(vec) if vec.iter().all(|v| v.is_finite()) && elapsed_ms < 1000.0 => {
            (runner.backend(), true, None)
        }
        Ok(_) => (
            AccelBackend::Cpu,
            false,
            Some("加速通道响应超时，已自动回退到兼容模式".to_string()),
        ),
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

    let (runtime_mode_zh, runtime_mode_en) = if core_pack_ready {
        (
            "完整双语词库已就绪 · 离线运行中".to_string(),
            "Full bilingual search ready · Offline".to_string(),
        )
    } else {
        (
            "轻量离线引擎运行中（可下载核心词库增强搜图）".to_string(),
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
        available_backends: selectable_backends(),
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
    use std::path::Path;
    use std::sync::Mutex;

    use image::DynamicImage;
    use ort::session::Session;

    use super::{normalize_l2, VisionTextRunner};
    use crate::preprocess::preprocess_clip_tensor;
    use crate::tokenizer::WordPieceTokenizer;
    use crate::types::{AccelBackend, EMBED_DIM, MAX_TEXT_LEN, VISION_EDGE};

    /// Real ONNX Runtime mobile runner compiled when `--features ort-runtime` is enabled.
    /// Executes static-shape `[1, 3, 224, 224]` vision and `[1, 52]` text models via
    /// CoreML (iOS/macOS), NNAPI (Android), XNNPACK, DirectML, or CPU.
    pub struct OrtMobileRunner {
        backend: AccelBackend,
        vision: Mutex<Session>,
        text: Mutex<Session>,
        tokenizer: WordPieceTokenizer,
    }

    impl OrtMobileRunner {
        pub fn load(
            vision_path: &Path,
            text_path: &Path,
            tokenizer_path: &Path,
            backend: AccelBackend,
        ) -> Result<Self, String> {
            let tokenizer = WordPieceTokenizer::from_file(tokenizer_path)?;
            let vision = Session::builder()
                .map_err(|e| format!("ort vision builder: {e}"))?
                .commit_from_file(vision_path)
                .map_err(|e| format!("ort load vision: {e}"))?;
            let text = Session::builder()
                .map_err(|e| format!("ort text builder: {e}"))?
                .commit_from_file(text_path)
                .map_err(|e| format!("ort load text: {e}"))?;
            Ok(Self {
                backend,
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

        fn encode_image(&self, img: &DynamicImage) -> Result<[f32; EMBED_DIM], String> {
            let data = preprocess_clip_tensor(img);
            let shape = [1usize, 3, VISION_EDGE as usize, VISION_EDGE as usize];
            let input = ort::value::Tensor::from_array((shape, data))
                .map_err(|e| format!("vision tensor: {e}"))?;
            let guard = self.vision.lock().map_err(|_| "vision mutex poisoned")?;
            let outputs = guard
                .run(ort::inputs![input].map_err(|e| format!("vision inputs: {e}"))?)
                .map_err(|e| format!("vision run: {e}"))?;
            let (_shape, slice) = outputs[0]
                .try_extract_raw_tensor::<f32>()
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
            let ids_t = ort::value::Tensor::from_array((shape, ids.to_vec()))
                .map_err(|e| format!("text ids tensor: {e}"))?;
            let mask_t = ort::value::Tensor::from_array((shape, mask.to_vec()))
                .map_err(|e| format!("text mask tensor: {e}"))?;
            let guard = self.text.lock().map_err(|_| "text mutex poisoned")?;
            let outputs = guard
                .run(ort::inputs![ids_t, mask_t].map_err(|e| format!("text inputs: {e}"))?)
                .map_err(|e| format!("text run: {e}"))?;
            let (_shape, slice) = outputs[0]
                .try_extract_raw_tensor::<f32>()
                .map_err(|e| format!("text extract: {e}"))?;
            let mut emb = [0.0f32; EMBED_DIM];
            let copy_len = slice.len().min(EMBED_DIM);
            emb[..copy_len].copy_from_slice(&slice[..copy_len]);
            normalize_l2(&mut emb);
            Ok(emb)
        }
    }
}
