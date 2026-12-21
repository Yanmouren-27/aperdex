use std::collections::HashSet;
use std::fs;
use std::path::Path;

use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, RgbImage};

use crate::inference::{cosine_similarity, normalize_l2};
use crate::types::EMBED_DIM;

pub const FACE_AVATAR_SIZE: u32 = 160;
#[cfg(feature = "ort-runtime")]
const YUNET_INPUT_EDGE: u32 = 640;
const REC_INPUT_EDGE: usize = 112;

/// Canonical 5-point InsightFace / ArcFace destination landmarks on 112x112 aligned crop.
pub const ARCFACE_DST5: [[f32; 2]; 5] = [
    [38.2946, 51.6963],
    [73.5318, 51.5014],
    [56.0252, 71.7366],
    [41.5493, 92.3655],
    [70.7299, 92.2041],
];

#[derive(Debug, Clone)]
pub struct DetectedFace {
    pub det_score: f32,
    pub bbox_norm: [f32; 4],
    pub face_size_px: f32,
    pub sharpness: f32,
    pub embedding: [f32; EMBED_DIM],
}

#[derive(Debug, Clone)]
pub struct StoredFace {
    pub face_id: i64,
    pub photo_id: i64,
    pub det_score: f32,
    pub face_size_px: f32,
    pub sharpness: f32,
    pub embedding: Vec<f32>,
}

#[derive(Debug, Clone)]
pub struct NamedPersonCentroid {
    pub name: String,
    pub rep_embedding: Vec<f32>,
    pub hidden: bool,
}

#[derive(Debug, Clone)]
pub struct ClusteredPerson {
    pub name: String,
    pub cover_photo_id: i64,
    pub cover_face_id: i64,
    pub photo_ids: Vec<i64>,
    pub rep_embedding: Vec<f32>,
    pub hidden: bool,
}

/// Closed-form 2D Umeyama similarity transform `[a, -b, tx; b, a, ty]` mapping `src5` -> `dst5`.
pub fn umeyama_2d_similarity(src5: &[[f32; 2]; 5], dst5: &[[f32; 2]; 5]) -> [f32; 6] {
    let mut sm = [0.0f64; 2];
    let mut dm = [0.0f64; 2];
    for i in 0..5 {
        sm[0] += src5[i][0] as f64;
        sm[1] += src5[i][1] as f64;
        dm[0] += dst5[i][0] as f64;
        dm[1] += dst5[i][1] as f64;
    }
    sm[0] /= 5.0;
    sm[1] /= 5.0;
    dm[0] /= 5.0;
    dm[1] /= 5.0;

    let mut var_s = 0.0f64;
    let mut num_a = 0.0f64;
    let mut num_b = 0.0f64;
    for i in 0..5 {
        let sx = src5[i][0] as f64 - sm[0];
        let sy = src5[i][1] as f64 - sm[1];
        let dx = dst5[i][0] as f64 - dm[0];
        let dy = dst5[i][1] as f64 - dm[1];
        var_s += sx * sx + sy * sy;
        num_a += sx * dx + sy * dy;
        num_b += sx * dy - sy * dx;
    }

    if var_s < 1e-8 {
        return [1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    }

    let a = num_a / var_s;
    let b = num_b / var_s;
    let tx = dm[0] - (a * sm[0] - b * sm[1]);
    let ty = dm[1] - (b * sm[0] + a * sm[1]);
    [a as f32, (-b) as f32, tx as f32, b as f32, a as f32, ty as f32]
}

/// Inverse-mapped bilinear warp of an RGB image into `[1, 3, 112, 112]` normalized `(x - 127.5) / 127.5`.
pub fn align_face_112_nchw(rgb: &RgbImage, kps5: &[[f32; 2]; 5]) -> Vec<f32> {
    let m = umeyama_2d_similarity(kps5, &ARCFACE_DST5);
    let (a, b, tx, c, d, ty) = (m[0], m[1], m[2], m[3], m[4], m[5]);
    let det = a * d - b * c;
    let plane = REC_INPUT_EDGE * REC_INPUT_EDGE;
    let mut tensor = vec![-1.0f32; 3 * plane];
    if det.abs() < 1e-8 {
        return tensor;
    }
    let (ia, ib, ic, id) = (d / det, -b / det, -c / det, a / det);
    let (w, h) = (rgb.width() as i32, rgb.height() as i32);
    let raw = rgb.as_raw();

    for y in 0..REC_INPUT_EDGE {
        let dy = y as f32 - ty;
        for x in 0..REC_INPUT_EDGE {
            let dx = x as f32 - tx;
            let sx = ia * dx + ib * dy;
            let sy = ic * dx + id * dy;
            let x0 = sx.floor() as i32;
            let y0 = sy.floor() as i32;
            if x0 < 0 || y0 < 0 || x0 + 1 >= w || y0 + 1 >= h {
                continue;
            }
            let fx = sx - x0 as f32;
            let fy = sy - y0 as f32;
            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;

            let i00 = ((y0 * w + x0) * 3) as usize;
            let i10 = i00 + 3;
            let i01 = (((y0 + 1) * w + x0) * 3) as usize;
            let i11 = i01 + 3;

            let out_idx = y * REC_INPUT_EDGE + x;
            for ch in 0..3 {
                let val = raw[i00 + ch] as f32 * w00
                    + raw[i10 + ch] as f32 * w10
                    + raw[i01 + ch] as f32 * w01
                    + raw[i11 + ch] as f32 * w11;
                tensor[ch * plane + out_idx] = (val - 127.5) / 127.5;
            }
        }
    }
    tensor
}

/// Compute Laplacian variance sharpness inside a face crop on a working RGB image.
#[cfg(feature = "ort-runtime")]
fn face_crop_sharpness(rgb: &RgbImage, x0: u32, y0: u32, x1: u32, y1: u32) -> f32 {
    let w = x1.saturating_sub(x0);
    let h = y1.saturating_sub(y0);
    if w < 5 || h < 5 {
        return 0.0;
    }
    let step_x = (w / 48).max(1);
    let step_y = (h / 48).max(1);
    let luma = |px: u32, py: u32| -> f64 {
        let p = rgb.get_pixel(px, py).0;
        0.299 * p[0] as f64 + 0.587 * p[1] as f64 + 0.114 * p[2] as f64
    };
    let mut sum = 0.0f64;
    let mut sum_sq = 0.0f64;
    let mut count = 0u64;
    let mut y = y0 + step_y;
    while y + step_y < y1 {
        let mut x = x0 + step_x;
        while x + step_x < x1 {
            let lap = luma(x - step_x, y)
                + luma(x + step_x, y)
                + luma(x, y - step_y)
                + luma(x, y + step_y)
                - 4.0 * luma(x, y);
            sum += lap;
            sum_sq += lap * lap;
            count += 1;
            x += step_x;
        }
        y += step_y;
    }
    if count == 0 {
        return 0.0;
    }
    let mean = sum / count as f64;
    ((sum_sq / count as f64) - mean * mean).max(0.0) as f32
}

/// Save a crisp 160x160 head-and-shoulders JPEG avatar from a normalized face bounding box.
pub fn save_face_avatar(
    img: &DynamicImage,
    bbox_norm: [f32; 4],
    dest_path: &Path,
) -> Result<(), String> {
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("create avatar dir: {e}"))?;
    }
    let (w, h) = img.dimensions();
    if w < 8 || h < 8 {
        return Err("image too small for face avatar".to_string());
    }
    let (wf, hf) = (w as f32, h as f32);
    let fx = bbox_norm[0].clamp(0.0, 1.0) * wf;
    let fy = bbox_norm[1].clamp(0.0, 1.0) * hf;
    let fw = ((bbox_norm[2] - bbox_norm[0]).max(0.02) * wf).max(8.0);
    let fh = ((bbox_norm[3] - bbox_norm[1]).max(0.02) * hf).max(8.0);

    let cx = fx + fw * 0.5;
    let cy = fy + fh * 0.46;
    let side = fw.max(fh) * 1.85;
    let target = side.round().clamp(16.0, wf.min(hf)) as u32;
    let x0 = (cx - target as f32 * 0.5)
        .round()
        .clamp(0.0, (w - target) as f32) as u32;
    let y0 = (cy - target as f32 * 0.5)
        .round()
        .clamp(0.0, (h - target) as f32) as u32;

    let cropped = img
        .crop_imm(x0, y0, target, target)
        .resize_exact(FACE_AVATAR_SIZE, FACE_AVATAR_SIZE, FilterType::Triangle)
        .to_rgb8();
    cropped
        .save_with_format(dest_path, image::ImageFormat::Jpeg)
        .map_err(|e| format!("save face avatar {}: {e}", dest_path.display()))
}

pub(crate) fn mean_l2_vec(vecs: &[&[f32]]) -> Vec<f32> {
    if vecs.is_empty() {
        return vec![0.0; EMBED_DIM];
    }
    let dim = vecs[0].len();
    let mut out = vec![0.0f32; dim];
    for v in vecs {
        for (o, &x) in out.iter_mut().zip(v.iter()) {
            *o += x;
        }
    }
    let inv = 1.0 / vecs.len() as f32;
    for o in &mut out {
        *o *= inv;
    }
    normalize_l2(&mut out);
    out
}

/// Crowd-safe density-ordered face clustering ported from desktop Aperdex, calibrated for
/// MobileFaceNet (`buffalo_s` w600k_mbf) 512-d L2-normalized embeddings.
pub fn cluster_face_embeddings(
    faces: &[StoredFace],
    prev_named: &[NamedPersonCentroid],
) -> Vec<ClusteredPerson> {
    // Core high-confidence faces prevent low-quality background crowd chaining.
    let core_indices: Vec<usize> = faces
        .iter()
        .enumerate()
        .filter(|(_, f)| {
            f.embedding.len() == EMBED_DIM
                && f.det_score >= 0.78
                && f.face_size_px >= 24.0
                && f.sharpness >= 8.0
        })
        .map(|(i, _)| i)
        .collect();
    if core_indices.is_empty() {
        return Vec::new();
    }

    let n = core_indices.len();
    let mut sim = vec![vec![0.0f32; n]; n];
    for i in 0..n {
        sim[i][i] = 1.0;
        for j in (i + 1)..n {
            let s = cosine_similarity(
                &faces[core_indices[i]].embedding,
                &faces[core_indices[j]].embedding,
            );
            sim[i][j] = s;
            sim[j][i] = s;
        }
    }

    let mut degrees = vec![0usize; n];
    for i in 0..n {
        let mut adj_photos = HashSet::new();
        for j in 0..n {
            if i != j && sim[i][j] >= 0.44 {
                adj_photos.insert(faces[core_indices[j]].photo_id);
            }
        }
        degrees[i] = adj_photos.len();
    }

    let mut seed_order: Vec<usize> = (0..n).collect();
    seed_order.sort_by(|&a, &b| {
        let fa = &faces[core_indices[a]];
        let fb = &faces[core_indices[b]];
        let qa = fa.det_score * fa.face_size_px.min(120.0);
        let qb = fb.det_score * fb.face_size_px.min(120.0);
        degrees[b].cmp(&degrees[a]).then_with(|| qb.total_cmp(&qa))
    });

    let mut assigned = vec![-1isize; n];
    let mut raw_clusters: Vec<Vec<usize>> = Vec::new();
    for seed in seed_order {
        if assigned[seed] != -1 {
            continue;
        }
        let mut members: Vec<usize> = (0..n)
            .filter(|&r| assigned[r] == -1 && sim[seed][r] >= 0.40)
            .collect();
        if members.is_empty() {
            members.push(seed);
        }
        let member_vecs: Vec<&[f32]> = members
            .iter()
            .map(|&r| faces[core_indices[r]].embedding.as_slice())
            .collect();
        let centroid = mean_l2_vec(&member_vecs);
        let mut refined: Vec<usize> = members
            .into_iter()
            .filter(|&r| cosine_similarity(&faces[core_indices[r]].embedding, &centroid) >= 0.42)
            .collect();
        if !refined.contains(&seed) {
            refined.push(seed);
        }
        let cid = raw_clusters.len() as isize;
        for &r in &refined {
            assigned[r] = cid;
        }
        raw_clusters.push(refined);
    }

    // Merge tight split components while preventing transitive crowd chaining.
    let mut merged = vec![false; raw_clusters.len()];
    let mut final_core_groups: Vec<Vec<usize>> = Vec::new();
    for i in 0..raw_clusters.len() {
        if merged[i] {
            continue;
        }
        let mut cur = raw_clusters[i].clone();
        merged[i] = true;
        let mut changed = true;
        while changed {
            changed = false;
            let cur_vecs: Vec<&[f32]> = cur
                .iter()
                .map(|&r| faces[core_indices[r]].embedding.as_slice())
                .collect();
            let c_cur = mean_l2_vec(&cur_vecs);
            for j in (i + 1)..raw_clusters.len() {
                if merged[j] {
                    continue;
                }
                let other = &raw_clusters[j];
                let other_vecs: Vec<&[f32]> = other
                    .iter()
                    .map(|&r| faces[core_indices[r]].embedding.as_slice())
                    .collect();
                let c_other = mean_l2_vec(&other_vecs);
                if cosine_similarity(&c_cur, &c_other) < 0.46 {
                    continue;
                }
                let mut pair_sum = 0.0f32;
                let mut pair_cnt = 0usize;
                for &a in &cur {
                    for &b in other {
                        pair_sum += sim[a][b];
                        pair_cnt += 1;
                    }
                }
                if pair_cnt > 0 && pair_sum / pair_cnt as f32 >= 0.40 {
                    cur.extend_from_slice(other);
                    merged[j] = true;
                    changed = true;
                }
            }
        }
        final_core_groups.push(cur);
    }

    let mut groups_global: Vec<Vec<usize>> = final_core_groups
        .into_iter()
        .map(|g| g.into_iter().map(|r| core_indices[r]).collect())
        .collect();
    let mut used_global: HashSet<usize> = groups_global.iter().flatten().copied().collect();

    let centroids: Vec<Vec<f32>> = groups_global
        .iter()
        .map(|g| {
            let vecs: Vec<&[f32]> = g.iter().map(|&gi| faces[gi].embedding.as_slice()).collect();
            mean_l2_vec(&vecs)
        })
        .collect();

    // Attach qualified secondary faces to existing person centroids.
    if !centroids.is_empty() {
        for (gi, f) in faces.iter().enumerate() {
            if used_global.contains(&gi)
                || f.embedding.len() != EMBED_DIM
                || f.det_score < 0.74
                || f.face_size_px < 20.0
            {
                continue;
            }
            let mut best_cid = 0usize;
            let mut best_sim = -1.0f32;
            for (cid, c) in centroids.iter().enumerate() {
                let s = cosine_similarity(c, &f.embedding);
                if s > best_sim {
                    best_sim = s;
                    best_cid = cid;
                }
            }
            if best_sim >= 0.42 {
                groups_global[best_cid].push(gi);
                used_global.insert(gi);
            }
        }
    }

    let mut valid: Vec<ClusteredPerson> = Vec::new();
    for grp in groups_global {
        let mut photo_ids: Vec<i64> = grp.iter().map(|&gi| faces[gi].photo_id).collect();
        photo_ids.sort_unstable();
        photo_ids.dedup();
        // Require at least 2 distinct photos so incidental crowd passersby don't clutter People.
        if photo_ids.len() < 2 {
            continue;
        }
        let vecs: Vec<&[f32]> = grp.iter().map(|&gi| faces[gi].embedding.as_slice()).collect();
        let rep = mean_l2_vec(&vecs);
        let best_gi = *grp
            .iter()
            .max_by(|&&a, &&b| {
                let fa = &faces[a];
                let fb = &faces[b];
                let sa = fa.det_score
                    * fa.face_size_px.max(1.0).powf(0.7)
                    * fa.sharpness.clamp(1.0, 120.0).powf(0.3);
                let sb = fb.det_score
                    * fb.face_size_px.max(1.0).powf(0.7)
                    * fb.sharpness.clamp(1.0, 120.0).powf(0.3);
                sa.total_cmp(&sb)
            })
            .unwrap();
        valid.push(ClusteredPerson {
            name: String::new(),
            cover_photo_id: faces[best_gi].photo_id,
            cover_face_id: faces[best_gi].face_id,
            photo_ids,
            rep_embedding: rep,
            hidden: false,
        });
    }

    valid.sort_by(|a, b| {
        b.photo_ids
            .len()
            .cmp(&a.photo_ids.len())
            .then_with(|| a.cover_face_id.cmp(&b.cover_face_id))
    });

    // Preserve user-assigned names and hidden status across re-clustering via greedy centroid matching.
    if !prev_named.is_empty() && !valid.is_empty() {
        let mut pairs: Vec<(f32, usize, usize)> = Vec::new();
        for (ci, cl) in valid.iter().enumerate() {
            for (ni, pn) in prev_named.iter().enumerate() {
                if (pn.name.trim().is_empty() && !pn.hidden) || pn.rep_embedding.len() != EMBED_DIM {
                    continue;
                }
                let s = cosine_similarity(&cl.rep_embedding, &pn.rep_embedding);
                let threshold = if pn.hidden && pn.name.trim().is_empty() {
                    0.50
                } else {
                    0.52
                };
                if s >= threshold {
                    pairs.push((s, ci, ni));
                }
            }
        }
        pairs.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut used_c = HashSet::new();
        let mut used_n = HashSet::new();
        for (_, ci, ni) in pairs {
            if used_c.contains(&ci) || used_n.contains(&ni) {
                continue;
            }
            if !prev_named[ni].name.trim().is_empty() {
                valid[ci].name = prev_named[ni].name.trim().to_string();
            }
            if prev_named[ni].hidden {
                valid[ci].hidden = true;
            }
            used_c.insert(ci);
            used_n.insert(ni);
        }
    }

    valid
}

#[cfg(feature = "ort-runtime")]
pub mod ort_face {
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;

    use image::imageops::FilterType;
    use image::DynamicImage;
    use ort::session::Session;
    use ort::value::Tensor;

    use super::{align_face_112_nchw, face_crop_sharpness, DetectedFace, REC_INPUT_EDGE, YUNET_INPUT_EDGE};
    use crate::inference::normalize_l2;
    use crate::inference::ort_backend::build_mobile_session_with_options;
    use crate::types::{AccelBackend, EMBED_DIM};

    struct RawCandidate {
        score: f32,
        x0: f32,
        y0: f32,
        w: f32,
        h: f32,
        kps5: [[f32; 2]; 5],
    }

    fn probe_det_session(sess: &mut Session, input_name: &str) -> Result<(), String> {
        let edge = YUNET_INPUT_EDGE as usize;
        let plane = edge * edge;
        let mut input_data = vec![0.0f32; 3 * plane];
        // Non-trivial 64x64 BGR gradient patch in top-left of 640x640 letterbox canvas.
        for y in 0..64usize {
            for x in 0..64usize {
                let idx = y * edge + x;
                input_data[idx] = ((x + y) * 2).min(255) as f32;
                input_data[plane + idx] = (y * 4).min(255) as f32;
                input_data[2 * plane + idx] = (x * 4).min(255) as f32;
            }
        }
        let shape = [1usize, 3, edge, edge];
        let tensor =
            Tensor::from_array((shape, input_data)).map_err(|e| format!("det probe tensor: {e}"))?;
        let outputs = sess
            .run(ort::inputs![input_name => tensor])
            .map_err(|e| format!("det probe run: {e}"))?;
        let mut checked_any = false;
        for key in ["cls_8", "obj_8", "bbox_8", "cls_16", "cls_32"] {
            if let Some(val) = outputs.get(key) {
                let (_, slice) = val
                    .try_extract_tensor::<f32>()
                    .map_err(|e| format!("det probe extract {key}: {e}"))?;
                if !slice.iter().all(|v| v.is_finite()) {
                    return Err(format!("det probe output {key} contains non-finite values"));
                }
                checked_any = true;
            }
        }
        if !checked_any {
            return Err("det probe produced no expected output tensors".to_string());
        }
        Ok(())
    }

    fn probe_rec_session(sess: &mut Session, input_name: &str) -> Result<(), String> {
        let plane = REC_INPUT_EDGE * REC_INPUT_EDGE;
        let mut input_data = vec![0.0f32; 3 * plane];
        // Non-trivial 112x112 RGB gradient patch normalized to [-1, 1].
        for y in 0..REC_INPUT_EDGE {
            for x in 0..REC_INPUT_EDGE {
                let idx = y * REC_INPUT_EDGE + x;
                let r = ((x * 2).min(255) as f32 - 127.5) / 127.5;
                let g = ((y * 2).min(255) as f32 - 127.5) / 127.5;
                let b = (((x + y) % 256) as f32 - 127.5) / 127.5;
                input_data[idx] = r;
                input_data[plane + idx] = g;
                input_data[2 * plane + idx] = b;
            }
        }
        let shape = [1usize, 3, REC_INPUT_EDGE, REC_INPUT_EDGE];
        let tensor =
            Tensor::from_array((shape, input_data)).map_err(|e| format!("rec probe tensor: {e}"))?;
        let outputs = sess
            .run(ort::inputs![input_name => tensor])
            .map_err(|e| format!("rec probe run: {e}"))?;
        let (_, slice) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("rec probe extract: {e}"))?;
        if slice.len() < EMBED_DIM || !slice[..EMBED_DIM].iter().all(|v| v.is_finite()) {
            return Err("rec probe output invalid or non-finite".to_string());
        }
        let norm = slice[..EMBED_DIM].iter().map(|v| v * v).sum::<f32>().sqrt();
        if !norm.is_finite() || norm <= 0.5 {
            return Err(format!("rec probe L2 norm too small: {norm}"));
        }
        Ok(())
    }

    /// Pure-Rust ONNX Runtime mobile face detector (YuNet) + 512-d identity embedder (MobileFaceNet).
    pub struct OrtFaceEngine {
        det_path: PathBuf,
        rec_path: PathBuf,
        det: Mutex<(Session, AccelBackend)>,
        rec: Mutex<(Session, AccelBackend)>,
        det_input_name: String,
        rec_input_name: String,
        context_cached: bool,
    }

    impl OrtFaceEngine {
        pub fn load(
            det_path: &Path,
            rec_path: &Path,
            preferred_backend: AccelBackend,
            cache_dir: Option<&Path>,
        ) -> Result<Self, String> {
            // Attempt Qualcomm QNN HTP when requested (with static batch override for
            // face_rec_mobile.onnx), probe any QNN session with synthetic inputs, and
            // fall back cleanly to XNNPACK -> CPU if build or probe fails.
            // Never route YuNet to deprecated NNAPI drivers.
            let face_backend = match preferred_backend {
                AccelBackend::QnnHtp => AccelBackend::QnnHtp,
                AccelBackend::Cpu => AccelBackend::Cpu,
                _ => AccelBackend::XnnpackCpu,
            };
            let (mut det, mut det_actual, mut det_cached) = build_mobile_session_with_options(
                det_path,
                face_backend,
                cache_dir,
                "balanced",
                &[],
            )?;
            let det_input_name = det
                .inputs()
                .first()
                .map(|i| i.name().to_string())
                .unwrap_or_else(|| "input".to_string());
            if det_actual == AccelBackend::QnnHtp {
                if let Err(err) = probe_det_session(&mut det, &det_input_name) {
                    eprintln!(
                        "[aperdex-face] QNN detector probe failed ({err}); falling back to XNNPACK/CPU"
                    );
                    let (fb_det, fb_backend, fb_cached) = build_mobile_session_with_options(
                        det_path,
                        AccelBackend::XnnpackCpu,
                        None,
                        "balanced",
                        &[],
                    )?;
                    det = fb_det;
                    det_actual = fb_backend;
                    det_cached = fb_cached;
                }
            }

            let (mut rec, mut rec_actual, mut rec_cached) = build_mobile_session_with_options(
                rec_path,
                face_backend,
                cache_dir,
                "balanced",
                &[("None", 1i64)],
            )?;
            let rec_input_name = rec
                .inputs()
                .first()
                .map(|i| i.name().to_string())
                .unwrap_or_else(|| "input.1".to_string());
            if rec_actual == AccelBackend::QnnHtp {
                if let Err(err) = probe_rec_session(&mut rec, &rec_input_name) {
                    eprintln!(
                        "[aperdex-face] QNN recognizer probe failed ({err}); falling back to XNNPACK/CPU"
                    );
                    let (fb_rec, fb_backend, fb_cached) = build_mobile_session_with_options(
                        rec_path,
                        AccelBackend::XnnpackCpu,
                        None,
                        "balanced",
                        &[("None", 1i64)],
                    )?;
                    rec = fb_rec;
                    rec_actual = fb_backend;
                    rec_cached = fb_cached;
                }
            }

            Ok(Self {
                det_path: det_path.to_path_buf(),
                rec_path: rec_path.to_path_buf(),
                det: Mutex::new((det, det_actual)),
                rec: Mutex::new((rec, rec_actual)),
                det_input_name,
                rec_input_name,
                context_cached: det_cached && rec_cached,
            })
        }

        pub fn backend(&self) -> AccelBackend {
            let det_b = self
                .det
                .lock()
                .map(|g| g.1)
                .unwrap_or(AccelBackend::Cpu);
            let rec_b = self
                .rec
                .lock()
                .map(|g| g.1)
                .unwrap_or(AccelBackend::Cpu);
            if det_b == AccelBackend::QnnHtp || rec_b == AccelBackend::QnnHtp {
                AccelBackend::QnnHtp
            } else if det_b == AccelBackend::XnnpackCpu || rec_b == AccelBackend::XnnpackCpu {
                AccelBackend::XnnpackCpu
            } else {
                AccelBackend::Cpu
            }
        }

        pub fn context_cached(&self) -> bool {
            self.context_cached
        }

        pub fn verify_probe(&self) -> Result<(), String> {
            {
                let mut det_guard = self.det.lock().map_err(|_| "det mutex poisoned")?;
                probe_det_session(&mut det_guard.0, &self.det_input_name)?;
            }
            {
                let mut rec_guard = self.rec.lock().map_err(|_| "rec mutex poisoned")?;
                probe_rec_session(&mut rec_guard.0, &self.rec_input_name)?;
            }
            Ok(())
        }

        pub fn detect_and_encode(&self, img: &DynamicImage) -> Result<Vec<DetectedFace>, String> {
            let rgb = img.to_rgb8();
            let (orig_w, orig_h) = (rgb.width(), rgb.height());
            if orig_w < 40 || orig_h < 40 {
                return Ok(Vec::new());
            }

            let scale = YUNET_INPUT_EDGE as f32 / orig_w.max(orig_h) as f32;
            let nw = ((orig_w as f32 * scale).round() as u32).clamp(1, YUNET_INPUT_EDGE);
            let nh = ((orig_h as f32 * scale).round() as u32).clamp(1, YUNET_INPUT_EDGE);
            let resized = DynamicImage::ImageRgb8(rgb.clone())
                .resize_exact(nw, nh, FilterType::Triangle)
                .to_rgb8();

            // YuNet expects BGR float32 [0..255] in static [1, 3, 640, 640] letterbox canvas.
            let edge = YUNET_INPUT_EDGE as usize;
            let plane = edge * edge;
            let mut input_data = vec![0.0f32; 3 * plane];
            for y in 0..nh as usize {
                for x in 0..nw as usize {
                    let px = resized.get_pixel(x as u32, y as u32).0;
                    let idx = y * edge + x;
                    input_data[idx] = px[2] as f32; // B
                    input_data[plane + idx] = px[1] as f32; // G
                    input_data[2 * plane + idx] = px[0] as f32; // R
                }
            }

            let shape = [1usize, 3, edge, edge];
            let run_det = |sess: &mut Session, data: Vec<f32>| -> Result<Vec<RawCandidate>, String> {
                let det_tensor = Tensor::from_array((shape, data))
                    .map_err(|e| format!("yunet tensor: {e}"))?;
                let outputs = sess
                    .run(ort::inputs![self.det_input_name.as_str() => det_tensor])
                    .map_err(|e| format!("yunet run: {e}"))?;
                let mut found: Vec<RawCandidate> = Vec::new();
                for stride in [8usize, 16, 32] {
                    let cls_key = format!("cls_{stride}");
                    let obj_key = format!("obj_{stride}");
                    let box_key = format!("bbox_{stride}");
                    let kps_key = format!("kps_{stride}");

                    let (Some(cls_v), Some(obj_v), Some(box_v), Some(kps_v)) = (
                        outputs.get(cls_key.as_str()),
                        outputs.get(obj_key.as_str()),
                        outputs.get(box_key.as_str()),
                        outputs.get(kps_key.as_str()),
                    ) else {
                        continue;
                    };
                    let (_, cls) = cls_v
                        .try_extract_tensor::<f32>()
                        .map_err(|e| format!("yunet {cls_key}: {e}"))?;
                    let (_, obj) = obj_v
                        .try_extract_tensor::<f32>()
                        .map_err(|e| format!("yunet {obj_key}: {e}"))?;
                    let (_, bbox) = box_v
                        .try_extract_tensor::<f32>()
                        .map_err(|e| format!("yunet {box_key}: {e}"))?;
                    let (_, kps) = kps_v
                        .try_extract_tensor::<f32>()
                        .map_err(|e| format!("yunet {kps_key}: {e}"))?;

                    let cols = edge / stride;
                    let total = cols * cols;
                    let stride_f = stride as f32;
                    for idx in 0..total.min(cls.len()).min(obj.len()) {
                        let score = (cls[idx].clamp(0.0, 1.0) * obj[idx].clamp(0.0, 1.0)).sqrt();
                        if score < 0.72 {
                            continue;
                        }
                        let r = (idx / cols) as f32;
                        let c = (idx % cols) as f32;
                        let b_off = idx * 4;
                        let k_off = idx * 10;
                        if b_off + 3 >= bbox.len() || k_off + 9 >= kps.len() {
                            continue;
                        }
                        let cx = (c + bbox[b_off]) * stride_f;
                        let cy = (r + bbox[b_off + 1]) * stride_f;
                        let bw = bbox[b_off + 2].clamp(-6.0, 6.0).exp() * stride_f;
                        let bh = bbox[b_off + 3].clamp(-6.0, 6.0).exp() * stride_f;
                        let x0 = (cx - bw * 0.5) / scale;
                        let y0 = (cy - bh * 0.5) / scale;
                        let fw = bw / scale;
                        let fh = bh / scale;
                        if fw.min(fh) < 18.0 {
                            continue;
                        }
                        let mut pts = [[0.0f32; 2]; 5];
                        for (k, pt) in pts.iter_mut().enumerate() {
                            pt[0] = (c + kps[k_off + k * 2]) * stride_f / scale;
                            pt[1] = (r + kps[k_off + k * 2 + 1]) * stride_f / scale;
                        }
                        found.push(RawCandidate {
                            score,
                            x0,
                            y0,
                            w: fw,
                            h: fh,
                            kps5: pts,
                        });
                    }
                }
                Ok(found)
            };

            let mut candidates = {
                let mut det_guard = self.det.lock().map_err(|_| "det mutex poisoned")?;
                let retry_buf = (det_guard.1 == AccelBackend::QnnHtp).then(|| input_data.clone());
                match run_det(&mut det_guard.0, input_data) {
                    Ok(found) => found,
                    Err(err) if det_guard.1 == AccelBackend::QnnHtp => {
                        eprintln!(
                            "[aperdex-face] QNN yunet run failed ({err}); falling back to XNNPACK/CPU and retrying once"
                        );
                        let (fb_sess, fb_backend, _) = build_mobile_session_with_options(
                            &self.det_path,
                            AccelBackend::XnnpackCpu,
                            None,
                            "balanced",
                            &[],
                        )?;
                        det_guard.0 = fb_sess;
                        det_guard.1 = fb_backend;
                        run_det(
                            &mut det_guard.0,
                            retry_buf.unwrap_or_else(|| vec![0.0f32; 3 * plane]),
                        )?
                    }
                    Err(err) => return Err(err),
                }
            };

            if candidates.is_empty() {
                return Ok(Vec::new());
            }

            candidates.sort_by(|a, b| b.score.total_cmp(&a.score));
            let mut kept: Vec<RawCandidate> = Vec::new();
            for cand in candidates {
                let overlapped = kept.iter().any(|k| box_iou(&cand, k) >= 0.30);
                if !overlapped {
                    kept.push(cand);
                    if kept.len() >= 12 {
                        break;
                    }
                }
            }

            let (wf, hf) = (orig_w as f32, orig_h as f32);
            let mut results = Vec::with_capacity(kept.len());
            for face in kept {
                let x0 = face.x0.round().clamp(0.0, wf - 1.0) as u32;
                let y0 = face.y0.round().clamp(0.0, hf - 1.0) as u32;
                let x1 = (face.x0 + face.w).round().clamp(0.0, wf) as u32;
                let y1 = (face.y0 + face.h).round().clamp(0.0, hf) as u32;
                if x1.saturating_sub(x0) < 12 || y1.saturating_sub(y0) < 12 {
                    continue;
                }

                let aligned = align_face_112_nchw(&rgb, &face.kps5);
                let rec_shape = [1usize, 3, REC_INPUT_EDGE, REC_INPUT_EDGE];
                let mut rec_guard = self.rec.lock().map_err(|_| "rec mutex poisoned")?;
                let retry_aligned = (rec_guard.1 == AccelBackend::QnnHtp).then(|| aligned.clone());
                let rec_tensor = Tensor::from_array((rec_shape, aligned))
                    .map_err(|e| format!("face rec tensor: {e}"))?;

                let run_rec = |sess: &mut Session, tensor: Tensor<f32>| -> Result<[f32; EMBED_DIM], String> {
                    let rec_outs = sess
                        .run(ort::inputs![self.rec_input_name.as_str() => tensor])
                        .map_err(|e| format!("face rec run: {e}"))?;
                    let (_shape, slice) = rec_outs[0]
                        .try_extract_tensor::<f32>()
                        .map_err(|e| format!("face rec extract: {e}"))?;
                    if slice.len() < EMBED_DIM || !slice[..EMBED_DIM].iter().all(|v| v.is_finite()) {
                        return Err("face rec output non-finite".to_string());
                    }
                    let raw_norm = slice[..EMBED_DIM].iter().map(|v| v * v).sum::<f32>().sqrt();
                    if !raw_norm.is_finite() || raw_norm <= 1e-4 {
                        return Err(format!("face rec zero norm ({raw_norm})"));
                    }
                    let mut emb = [0.0f32; EMBED_DIM];
                    emb.copy_from_slice(&slice[..EMBED_DIM]);
                    normalize_l2(&mut emb);
                    Ok(emb)
                };

                let emb = match run_rec(&mut rec_guard.0, rec_tensor) {
                    Ok(emb) => emb,
                    Err(err) if rec_guard.1 == AccelBackend::QnnHtp => {
                        eprintln!(
                            "[aperdex-face] QNN face rec failed ({err}); falling back to XNNPACK/CPU and retrying once"
                        );
                        let (fb_sess, fb_backend, _) = build_mobile_session_with_options(
                            &self.rec_path,
                            AccelBackend::XnnpackCpu,
                            None,
                            "balanced",
                            &[("None", 1i64)],
                        )?;
                        rec_guard.0 = fb_sess;
                        rec_guard.1 = fb_backend;
                        let retry_tensor = Tensor::from_array((
                            rec_shape,
                            retry_aligned.unwrap_or_else(|| {
                                vec![-1.0f32; 3 * REC_INPUT_EDGE * REC_INPUT_EDGE]
                            }),
                        ))
                        .map_err(|e| format!("face rec retry tensor: {e}"))?;
                        run_rec(&mut rec_guard.0, retry_tensor)?
                    }
                    Err(err) => return Err(err),
                };

                let sharpness = face_crop_sharpness(&rgb, x0, y0, x1, y1);
                results.push(DetectedFace {
                    det_score: face.score,
                    bbox_norm: [
                        x0 as f32 / wf,
                        y0 as f32 / hf,
                        x1 as f32 / wf,
                        y1 as f32 / hf,
                    ],
                    face_size_px: face.w.min(face.h),
                    sharpness,
                    embedding: emb,
                });
            }

            Ok(results)
        }
    }

    fn box_iou(a: &RawCandidate, b: &RawCandidate) -> f32 {
        let ix0 = a.x0.max(b.x0);
        let iy0 = a.y0.max(b.y0);
        let ix1 = (a.x0 + a.w).min(b.x0 + b.w);
        let iy1 = (a.y0 + a.h).min(b.y0 + b.h);
        let inter = (ix1 - ix0).max(0.0) * (iy1 - iy0).max(0.0);
        let union = (a.w * a.h + b.w * b.h - inter).max(1e-6);
        inter / union
    }
}
