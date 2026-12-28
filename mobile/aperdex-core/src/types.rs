use serde::{Deserialize, Serialize};

pub const EMBED_DIM: usize = 512;
pub const MAX_TEXT_LEN: usize = 52;
pub const VISION_EDGE: u32 = 224;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccelBackend {
    CoreMl,
    QnnHtp,
    Nnapi,
    VulkanGpu,
    DirectMl,
    XnnpackCpu,
    Cpu,
}

impl AccelBackend {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::CoreMl => "core_ml",
            Self::QnnHtp => "qnn_htp",
            Self::Nnapi => "nnapi",
            Self::VulkanGpu => "vulkan_gpu",
            Self::DirectMl => "direct_ml",
            Self::XnnpackCpu => "xnnpack_cpu",
            Self::Cpu => "cpu",
        }
    }

    pub fn from_pref(pref: &str) -> Option<Self> {
        match pref.trim().to_ascii_lowercase().as_str() {
            "core_ml" => Some(Self::CoreMl),
            "qnn_htp" => Some(Self::QnnHtp),
            "nnapi" => Some(Self::Nnapi),
            "vulkan_gpu" => Some(Self::VulkanGpu),
            "direct_ml" => Some(Self::DirectMl),
            "xnnpack_cpu" => Some(Self::XnnpackCpu),
            "cpu" => Some(Self::Cpu),
            _ => None,
        }
    }

    pub fn display_zh(self) -> &'static str {
        match self {
            Self::CoreMl => "Apple 神经网络引擎",
            Self::QnnHtp => "高通 NPU 加速",
            Self::Nnapi => "Android 端侧加速",
            Self::VulkanGpu => "移动图形加速",
            Self::DirectMl => "硬件图形加速",
            Self::XnnpackCpu => "多核低功耗加速",
            Self::Cpu => "处理器兼容模式",
        }
    }

    pub fn display_en(self) -> &'static str {
        match self {
            Self::CoreMl => "Apple Neural Engine",
            Self::QnnHtp => "Qualcomm QNN NPU",
            Self::Nnapi => "Android On-Device Accelerator",
            Self::VulkanGpu => "Mobile GPU",
            Self::DirectMl => "DirectML GPU",
            Self::XnnpackCpu => "Multi-Core SIMD",
            Self::Cpu => "CPU Compatibility",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackendOption {
    pub id: String,
    pub label_zh: String,
    pub label_en: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ThermalState {
    #[default]
    Nominal,
    Fair,
    Serious,
    Critical,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceState {
    pub charging: bool,
    pub battery_pct: u8,
    pub thermal: ThermalState,
    pub in_foreground: bool,
    pub charging_only_backfill: bool,
}

impl Default for DeviceState {
    fn default() -> Self {
        Self {
            charging: true,
            battery_pct: 85,
            thermal: ThermalState::Nominal,
            in_foreground: true,
            charging_only_backfill: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SelfCheckReport {
    pub backend: AccelBackend,
    pub preferred_mode: String,
    pub label_zh: String,
    pub label_en: String,
    pub runtime_mode_zh: String,
    pub runtime_mode_en: String,
    pub device_arch: String,
    #[serde(default)]
    pub soc_name: String,
    #[serde(default)]
    pub qnn_ready: bool,
    #[serde(default)]
    pub context_cached: bool,
    pub available_backends: Vec<BackendOption>,
    pub passed: bool,
    pub latency_ms: f32,
    pub fallback_reason: Option<String>,
    pub checked_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ExifMeta {
    pub camera: String,
    pub lens: String,
    pub exposure: String,
    pub taken_at: String,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
}

/// A photo-library item described without assuming that it has a filesystem path.
/// `asset_key` must be stable within the local library and include its provider namespace.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotoAsset {
    pub asset_key: String,
    pub display_name: String,
    pub album_name: String,
    pub ext: String,
    pub modified_at_ns: i64,
    /// Provider revision token, such as a media generation or asset edit version.
    #[serde(default)]
    pub content_revision: String,
    pub size_bytes: i64,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    /// Orientation of the bytes returned by the provider, expressed as EXIF 1..=8.
    #[serde(default = "default_orientation")]
    pub orientation: u32,
    #[serde(default)]
    pub captured_at: Option<String>,
    /// Metadata supplied by the photo library, used when the returned bytes omit EXIF.
    #[serde(default)]
    pub metadata: ExifMeta,
}

fn default_orientation() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotoAssetPage {
    pub assets: Vec<PhotoAsset>,
    pub next_cursor: Option<String>,
    /// Optional total visible asset count returned on the first page so progress bars stay stable.
    #[serde(default)]
    pub total_count: Option<usize>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PhotoPermissionStatus {
    NotDetermined,
    Limited,
    Authorized,
    Denied,
    Restricted,
}

/// Platform adapter for Android MediaStore and iOS Photos. Implementations own
/// runtime authorization, stable asset IDs, snapshot pagination, native decoding,
/// and access to native thumbnails. Each scan starts with `cursor=None` and must
/// enumerate the complete set of assets visible under the current permission.
pub trait PhotoSource: Send + Sync {
    fn source_kind(&self) -> &'static str;
    fn authorization_status(&self) -> Result<PhotoPermissionStatus, String>;
    fn request_authorization(&self) -> Result<PhotoPermissionStatus, String>;
    fn list_assets(&self, cursor: Option<&str>, limit: usize) -> Result<PhotoAssetPage, String>;
    /// Optional native EXIF lookup called only for assets about to be indexed (when resized bytes strip EXIF).
    fn read_asset_metadata(&self, _asset_key: &str) -> Result<ExifMeta, String> {
        Ok(ExifMeta::default())
    }
    /// Return a local analysis-resolution image without fetching an unneeded original.
    fn read_analysis_image(&self, asset_key: &str, max_edge: u32) -> Result<Vec<u8>, String>;
    fn read_thumbnail(&self, asset_key: &str, max_edge: u32) -> Result<Vec<u8>, String>;
    /// Fetch the full-resolution image only when the user opens it in the viewer.
    fn read_full_image(&self, asset_key: &str) -> Result<Vec<u8>, String>;
    fn delete_asset(&self, asset_key: &str) -> Result<(), String>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AssetIndexOutcome {
    Indexed { photo_id: i64 },
    Unchanged { photo_id: i64 },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotoRecord {
    pub id: i64,
    pub path: String,
    pub album_name: String,
    pub filename: String,
    pub ext: String,
    pub mtime_ns: i64,
    pub size_bytes: i64,
    pub width: u32,
    pub height: u32,
    pub taken_at: String,
    pub sharpness: f32,
    pub is_favorite: bool,
    pub rating: u8,
    pub rejected: bool,
    pub camera: String,
    pub lens: String,
    pub exposure: String,
    pub palette: Vec<String>,
    pub tags: Vec<String>,
    pub match_pct: Option<u8>,
    #[serde(default)]
    pub person_ids: Vec<i64>,
    #[serde(default)]
    pub lat: Option<f64>,
    #[serde(default)]
    pub lon: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SearchParams {
    #[serde(default)]
    pub q: String,
    #[serde(default)]
    pub album: Option<String>,
    #[serde(default)]
    pub orientation: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub ym: Option<String>,
    #[serde(default)]
    pub cull: Option<String>,
    #[serde(default)]
    pub favorites_only: bool,
    #[serde(default)]
    pub screenshots_only: bool,
    #[serde(default)]
    pub person_id: Option<i64>,
    #[serde(default)]
    pub person_ids: Vec<i64>,
    #[serde(default = "default_limit")]
    pub limit: usize,
    #[serde(default)]
    pub offset: usize,
}

fn default_limit() -> usize {
    60
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchResponse {
    pub query: String,
    pub results: Vec<PhotoRecord>,
    pub total_in_scope: usize,
    pub has_more: bool,
    pub elapsed_ms: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimilarGroup {
    pub group_key: String,
    pub similarity_pct: u8,
    pub count: usize,
    pub best_photo_id: i64,
    pub reclaimable_bytes: i64,
    pub taken_at: String,
    pub photos: Vec<PhotoRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersonSummary {
    pub id: i64,
    pub name: String,
    pub display_name: String,
    pub cover_photo_id: i64,
    #[serde(default)]
    pub cover_face_id: Option<i64>,
    pub photo_count: usize,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default)]
    pub is_self: bool,
    #[serde(default)]
    pub co_occurring_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollectionSummary {
    pub id: i64,
    pub title: String,
    pub cover_photo_id: Option<i64>,
    pub photo_count: usize,
    pub photo_ids: Vec<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelineMonth {
    pub ym: String,
    pub year: String,
    pub month: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RejectedSummary {
    pub count: usize,
    pub total_bytes: i64,
    pub photo_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MobilePackSpec {
    pub id: String,
    pub name_zh: String,
    pub name_en: String,
    pub desc_zh: String,
    pub desc_en: String,
    pub size_mb: u32,
    pub required: bool,
    pub installed: bool,
    pub downloading: bool,
    pub progress_pct: u8,
    pub downloaded_mb: f32,
    pub error: Option<String>,
    pub quantization: String,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateCheckInfo {
    pub current_version: String,
    pub latest_version: String,
    pub latest_tag: String,
    pub has_update: bool,
    pub download_url: String,
    pub release_url: String,
    pub apk_size_mb: f32,
    pub notes: String,
    pub checked_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexStats {
    pub indexed: usize,
    pub skipped: usize,
    pub failed: usize,
    pub paused_for_thermal_or_battery: bool,
    pub elapsed_ms: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScanProgress {
    pub running: bool,
    pub phase: String,
    pub total_files: usize,
    pub processed: usize,
    pub indexed: usize,
    pub skipped: usize,
    pub failed: usize,
    pub current_file: String,
    pub last_error: Option<String>,
    pub elapsed_ms: f32,
    #[serde(default)]
    pub eta_seconds: Option<u32>,
    #[serde(default)]
    pub can_resume: bool,
}

impl Default for ScanProgress {
    fn default() -> Self {
        Self {
            running: false,
            phase: "idle".to_string(),
            total_files: 0,
            processed: 0,
            indexed: 0,
            skipped: 0,
            failed: 0,
            current_file: String::new(),
            last_error: None,
            elapsed_ms: 0.0,
            eta_seconds: None,
            can_resume: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LibraryStatus {
    pub version: String,
    pub total_photos: usize,
    pub total_people: usize,
    pub total_favorites: usize,
    #[serde(default)]
    pub favorite_cover_photo_id: Option<i64>,
    pub similar_groups_count: usize,
    pub reclaimable_duplicate_bytes: i64,
    pub rejected_summary: RejectedSummary,
    pub albums: Vec<AlbumCount>,
    #[serde(default = "default_true")]
    pub face_recognition_enabled: bool,
    #[serde(default)]
    pub deleted_assets_count: usize,
    #[serde(default)]
    pub hidden_people_count: usize,
    pub accel: SelfCheckReport,
    pub device: DeviceState,
    pub packs: Vec<MobilePackSpec>,
    pub scan_progress: ScanProgress,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlbumCount {
    pub name: String,
    pub count: usize,
    #[serde(default)]
    pub cover_photo_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CullUpdate {
    pub rating: Option<u8>,
    pub rejected: Option<bool>,
    pub favorite: Option<bool>,
}

fn default_true() -> bool {
    true
}
