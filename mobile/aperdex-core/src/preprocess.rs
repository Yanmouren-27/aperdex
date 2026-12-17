use std::fs;
use std::io::Cursor;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;

use exif::{In, Reader, Tag, Value};
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageReader, Limits};

use crate::types::{ExifMeta, VISION_EDGE};

pub const CLIP_MEAN: [f32; 3] = [0.48145466, 0.4578275, 0.40821073];
#[allow(clippy::excessive_precision)]
pub const CLIP_STD: [f32; 3] = [0.26862954, 0.26130258, 0.27577711];

#[derive(Debug)]
pub struct DecodedImage {
    pub image: DynamicImage,
    pub width: u32,
    pub height: u32,
    pub exif: ExifMeta,
    pub sharpness: f32,
}

/// Extract camera, lens, exposure, timestamp, GPS, and EXIF orientation tag (`1..=8`).
pub fn read_exif_and_orientation(path: &Path) -> (ExifMeta, u32) {
    let Ok(bytes) = fs::read(path) else {
        return (ExifMeta::default(), 1);
    };
    let (meta, orientation) = read_exif_and_orientation_from_bytes(&bytes);
    (meta, orientation.unwrap_or(1))
}

pub fn read_exif_and_orientation_from_bytes(bytes: &[u8]) -> (ExifMeta, Option<u32>) {
    let mut meta = ExifMeta::default();
    let mut orientation = None;
    let mut cursor = Cursor::new(bytes);
    let Ok(exif_data) = Reader::new().read_from_container(&mut cursor) else {
        return (meta, orientation);
    };

    if let Some(f) = exif_data.get_field(Tag::Orientation, In::PRIMARY) {
        if let Some(v) = f.value.get_uint(0) {
            orientation = Some(v);
        }
    }

    let make = field_text(&exif_data, Tag::Make);
    let model = field_text(&exif_data, Tag::Model);
    meta.camera = combine_make_model(&make, &model);

    let lens_make = field_text(&exif_data, Tag::LensMake);
    let lens_model = field_text(&exif_data, Tag::LensModel);
    meta.lens = combine_make_model(&lens_make, &lens_model);

    meta.taken_at = field_text(&exif_data, Tag::DateTimeOriginal)
        .or_else(|| field_text(&exif_data, Tag::DateTime))
        .map(|s| normalize_exif_datetime(&s))
        .unwrap_or_default();

    let mut exp_parts = Vec::new();
    if let Some(fl) = field_rational(&exif_data, Tag::FocalLengthIn35mmFilm)
        .or_else(|| field_rational(&exif_data, Tag::FocalLength))
    {
        if fl > 0.0 {
            exp_parts.push(format!("{}mm", fl.round() as u32));
        }
    }
    if let Some(fnum) = field_rational(&exif_data, Tag::FNumber) {
        if fnum > 0.0 {
            let s = format!("{fnum:.1}");
            exp_parts.push(format!("f/{}", s.trim_end_matches(".0")));
        }
    }
    if let Some(exp) = field_rational(&exif_data, Tag::ExposureTime) {
        if exp > 0.0 {
            if exp < 1.0 {
                let denom = (1.0 / exp).round().max(1.0) as u32;
                exp_parts.push(format!("1/{denom}s"));
            } else {
                let s = format!("{exp:.1}");
                exp_parts.push(format!("{}s", s.trim_end_matches(".0")));
            }
        }
    }
    if let Some(iso) = exif_data
        .get_field(Tag::PhotographicSensitivity, In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
    {
        if iso > 0 {
            exp_parts.push(format!("ISO {iso}"));
        }
    }
    meta.exposure = exp_parts.join(" · ");

    meta.lat = parse_gps(&exif_data, Tag::GPSLatitude, Tag::GPSLatitudeRef);
    meta.lon = parse_gps(&exif_data, Tag::GPSLongitude, Tag::GPSLongitudeRef);

    (meta, orientation)
}

fn field_text(exif: &exif::Exif, tag: Tag) -> Option<String> {
    let field = exif.get_field(tag, In::PRIMARY)?;
    let raw = field.display_value().to_string();
    let cleaned = raw.trim().trim_matches('"').trim().to_string();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn field_rational(exif: &exif::Exif, tag: Tag) -> Option<f64> {
    let field = exif.get_field(tag, In::PRIMARY)?;
    match &field.value {
        Value::Rational(v) if !v.is_empty() && v[0].denom != 0 => {
            Some(v[0].num as f64 / v[0].denom as f64)
        }
        Value::Short(v) if !v.is_empty() => Some(v[0] as f64),
        Value::Long(v) if !v.is_empty() => Some(v[0] as f64),
        _ => None,
    }
}

fn parse_gps(exif: &exif::Exif, coord_tag: Tag, ref_tag: Tag) -> Option<f64> {
    let field = exif.get_field(coord_tag, In::PRIMARY)?;
    let Value::Rational(rats) = &field.value else {
        return None;
    };
    if rats.len() < 3 || rats[0].denom == 0 || rats[1].denom == 0 || rats[2].denom == 0 {
        return None;
    }
    let deg = rats[0].num as f64 / rats[0].denom as f64;
    let min = rats[1].num as f64 / rats[1].denom as f64;
    let sec = rats[2].num as f64 / rats[2].denom as f64;
    let mut val = deg + min / 60.0 + sec / 3600.0;
    if let Some(r) = field_text(exif, ref_tag) {
        if r.eq_ignore_ascii_case("S") || r.eq_ignore_ascii_case("W") {
            val = -val;
        }
    }
    if val.is_finite() {
        Some(val)
    } else {
        None
    }
}

fn combine_make_model(make: &Option<String>, model: &Option<String>) -> String {
    match (make, model) {
        (Some(mk), Some(md)) => {
            if md.to_lowercase().starts_with(&mk.to_lowercase()) {
                md.clone()
            } else {
                format!("{mk} {md}")
            }
        }
        (None, Some(md)) => md.clone(),
        (Some(mk), None) => mk.clone(),
        (None, None) => String::new(),
    }
}

fn normalize_exif_datetime(raw: &str) -> String {
    // Convert "YYYY:MM:DD HH:MM:SS" -> "YYYY-MM-DD HH:MM:SS"
    let trimmed = raw.trim();
    if trimmed.len() >= 10 {
        let mut chars: Vec<char> = trimmed.chars().collect();
        if chars.get(4) == Some(&':') {
            chars[4] = '-';
        }
        if chars.get(7) == Some(&':') {
            chars[7] = '-';
        }
        return chars.into_iter().collect();
    }
    trimmed.to_string()
}

pub fn apply_exif_orientation(img: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

const MAX_IMAGE_FILE_BYTES: u64 = 45 * 1024 * 1024;
const WORK_IMAGE_EDGE: u32 = 480;

/// Decode an image safely with memory limits and panic isolation, shrink once to a
/// mobile working frame (`<= 480px`), apply EXIF orientation, and compute focus sharpness.
pub fn decode_photo(path: &Path) -> Result<DecodedImage, String> {
    let file_len = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if file_len == 0 {
        return Err("empty file".to_string());
    }
    if file_len > MAX_IMAGE_FILE_BYTES {
        return Err(format!("file too large ({} MB)", file_len / (1024 * 1024)));
    }

    let bytes = fs::read(path).map_err(|e| format!("read image: {e}"))?;
    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("photo");
    decode_photo_bytes(name, &bytes)
}

/// Decode a photo-library asset already read by its platform provider.
/// This keeps the indexing pipeline independent from filesystem paths and content URIs.
pub fn decode_photo_bytes(name: &str, bytes: &[u8]) -> Result<DecodedImage, String> {
    decode_photo_bytes_with_orientation(name, bytes, 1)
}

pub fn decode_photo_bytes_with_orientation(
    name: &str,
    bytes: &[u8],
    fallback_orientation: u32,
) -> Result<DecodedImage, String> {
    if bytes.is_empty() {
        return Err("empty file".to_string());
    }
    if bytes.len() as u64 > MAX_IMAGE_FILE_BYTES {
        return Err(format!(
            "file too large ({} MB)",
            bytes.len() / (1024 * 1024)
        ));
    }

    let (exif, embedded_orientation) = catch_unwind(AssertUnwindSafe(|| {
        read_exif_and_orientation_from_bytes(bytes)
    }))
    .unwrap_or_default();
    let orientation = embedded_orientation
        .or_else(|| {
            (2..=8)
                .contains(&fallback_orientation)
                .then_some(fallback_orientation)
        })
        .unwrap_or(1);

    let decoded = catch_unwind(AssertUnwindSafe(|| -> Result<DynamicImage, String> {
        let mut reader = ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .map_err(|e| format!("guess format for {name}: {e}"))?;
        let mut limits = Limits::default();
        limits.max_image_width = Some(16384);
        limits.max_image_height = Some(16384);
        limits.max_alloc = Some(256 * 1024 * 1024);
        reader.limits(limits);
        reader.decode().map_err(|e| format!("decode image: {e}"))
    }))
    .map_err(|_| "image decoder panicked".to_string())??;

    let (raw_w, raw_h) = decoded.dimensions();
    let (width, height) = if matches!(orientation, 5..=8) {
        (raw_h, raw_w)
    } else {
        (raw_w, raw_h)
    };

    // Shrink ONCE before EXIF rotation & downstream feature extraction (8x-15x faster on 12MP-50MP phone photos).
    let working = if raw_w.max(raw_h) > WORK_IMAGE_EDGE {
        decoded.thumbnail(WORK_IMAGE_EDGE, WORK_IMAGE_EDGE)
    } else {
        decoded
    };
    let oriented = apply_exif_orientation(working, orientation);
    let sharpness = compute_sharpness(&oriented);
    Ok(DecodedImage {
        image: oriented,
        width,
        height,
        exif,
        sharpness,
    })
}

/// Variance of the 3×3 discrete Laplacian on a downscaled grayscale frame (higher = crisper).
pub fn compute_sharpness(img: &DynamicImage) -> f32 {
    let gray = img.thumbnail(160, 160).to_luma8();
    let (w, h) = gray.dimensions();
    if w < 3 || h < 3 {
        return 0.0;
    }
    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut count = 0u64;
    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let c = gray.get_pixel(x, y)[0] as f64;
            let l = gray.get_pixel(x - 1, y)[0] as f64;
            let r = gray.get_pixel(x + 1, y)[0] as f64;
            let u = gray.get_pixel(x, y - 1)[0] as f64;
            let d = gray.get_pixel(x, y + 1)[0] as f64;
            let lap = l + r + u + d - 4.0 * c;
            sum += lap;
            sum_sq += lap * lap;
            count += 1;
        }
    }
    if count == 0 {
        return 0.0;
    }
    let mean = sum / count as f64;
    let var = (sum_sq / count as f64) - mean * mean;
    var.max(0.0) as f32
}

/// Convert image into a static `[1, 3, 224, 224]` NCHW float32 tensor normalized with CLIP stats.
pub fn preprocess_clip_tensor(img: &DynamicImage) -> Vec<f32> {
    let resized = img
        .resize_exact(VISION_EDGE, VISION_EDGE, FilterType::CatmullRom)
        .to_rgb8();
    let plane = (VISION_EDGE * VISION_EDGE) as usize;
    let mut tensor = vec![0.0f32; 3 * plane];
    for (idx, px) in resized.pixels().enumerate() {
        let r = (px[0] as f32 / 255.0 - CLIP_MEAN[0]) / CLIP_STD[0];
        let g = (px[1] as f32 / 255.0 - CLIP_MEAN[1]) / CLIP_STD[1];
        let b = (px[2] as f32 / 255.0 - CLIP_MEAN[2]) / CLIP_STD[2];
        tensor[idx] = r;
        tensor[plane + idx] = g;
        tensor[2 * plane + idx] = b;
    }
    tensor
}

/// Write a crisp 360px JPEG thumbnail for instant mobile grid scrolling.
pub fn write_thumbnail(img: &DynamicImage, dest: &Path) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create thumb dir: {e}"))?;
    }
    let thumb = img.thumbnail(360, 360).to_rgb8();
    thumb
        .save_with_format(dest, image::ImageFormat::Jpeg)
        .map_err(|e| format!("save thumb {}: {e}", dest.display()))
}

pub fn is_supported_photo(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "jpg" | "jpeg" | "png" | "webp" | "bmp"
    )
}
