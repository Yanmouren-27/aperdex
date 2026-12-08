use image::DynamicImage;

#[derive(Debug, Clone)]
pub struct ColorSwatch {
    pub hex: String,
    pub weight: f32,
}

pub fn normalize_hex(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_start_matches('#');
    if trimmed.len() != 6 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    Some(format!("#{}", trimmed.to_ascii_lowercase()))
}

pub fn rgb_to_lab(r: f32, g: f32, b: f32) -> [f32; 3] {
    let to_lin = |c: f32| {
        let v = (c / 255.0).clamp(0.0, 1.0);
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    };
    let rl = to_lin(r);
    let gl = to_lin(g);
    let bl = to_lin(b);

    let x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047;
    let y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750;
    let z = (rl * 0.0193339 + gl * 0.119_192 + bl * 0.9503041) / 1.08883;

    let f = |t: f32| {
        if t > 0.008856 {
            t.cbrt()
        } else {
            (903.3 * t + 16.0) / 116.0
        }
    };
    let fx = f(x);
    let fy = f(y);
    let fz = f(z);
    [116.0 * fy - 16.0, 500.0 * (fx - fy), 200.0 * (fy - fz)]
}

pub fn hex_to_lab(hex: &str) -> Option<[f32; 3]> {
    let norm = normalize_hex(hex)?;
    let r = u8::from_str_radix(&norm[1..3], 16).ok()? as f32;
    let g = u8::from_str_radix(&norm[3..5], 16).ok()? as f32;
    let b = u8::from_str_radix(&norm[5..7], 16).ok()? as f32;
    Some(rgb_to_lab(r, g, b))
}

fn sq_dist3(a: [f32; 3], b: [f32; 3]) -> f32 {
    let dr = a[0] - b[0];
    let dg = a[1] - b[1];
    let db = a[2] - b[2];
    dr * dr + dg * dg + db * db
}

/// Extract up to `k` dominant film-like swatches in ~1ms using deterministic k-means.
pub fn extract_palette(img: &DynamicImage, k: usize) -> Vec<ColorSwatch> {
    let small = img.thumbnail(40, 40).to_rgb8();
    let pixels: Vec<[f32; 3]> = small
        .pixels()
        .map(|p| [p[0] as f32, p[1] as f32, p[2] as f32])
        .collect();
    if pixels.is_empty() || k == 0 {
        return Vec::new();
    }

    let n = pixels.len();
    let k_eff = k.min(n);

    // Deterministic farthest-first seeding starting from pixel nearest the mean.
    let mut mean = [0.0f32; 3];
    for p in &pixels {
        mean[0] += p[0];
        mean[1] += p[1];
        mean[2] += p[2];
    }
    mean[0] /= n as f32;
    mean[1] /= n as f32;
    mean[2] /= n as f32;

    let mut best_i = 0usize;
    let mut best_d = f32::MAX;
    for (i, &p) in pixels.iter().enumerate() {
        let d = sq_dist3(p, mean);
        if d < best_d {
            best_d = d;
            best_i = i;
        }
    }

    let mut centroids = vec![pixels[best_i]];
    for _ in 1..k_eff {
        let mut far_i = 0usize;
        let mut far_d = -1.0f32;
        for (i, &p) in pixels.iter().enumerate() {
            let mut min_c = f32::MAX;
            for &c in &centroids {
                let d = sq_dist3(p, c);
                if d < min_c {
                    min_c = d;
                }
            }
            if min_c > far_d {
                far_d = min_c;
                far_i = i;
            }
        }
        if far_d <= 1.0 {
            break;
        }
        centroids.push(pixels[far_i]);
    }

    let c_len = centroids.len();
    let mut labels = vec![0usize; n];
    for _ in 0..6 {
        let mut sums = vec![[0.0f32; 3]; c_len];
        let mut counts = vec![0usize; c_len];
        for (pi, &p) in pixels.iter().enumerate() {
            let mut best_c = 0usize;
            let mut best_dist = f32::MAX;
            for (ci, &c) in centroids.iter().enumerate() {
                let d = sq_dist3(p, c);
                if d < best_dist {
                    best_dist = d;
                    best_c = ci;
                }
            }
            labels[pi] = best_c;
            sums[best_c][0] += p[0];
            sums[best_c][1] += p[1];
            sums[best_c][2] += p[2];
            counts[best_c] += 1;
        }
        for ci in 0..c_len {
            if counts[ci] > 0 {
                let cnt = counts[ci] as f32;
                centroids[ci] = [sums[ci][0] / cnt, sums[ci][1] / cnt, sums[ci][2] / cnt];
            }
        }
    }

    let mut final_counts = vec![0usize; c_len];
    for &l in &labels {
        final_counts[l] += 1;
    }

    let mut raw: Vec<([f32; 3], f32)> = centroids
        .into_iter()
        .zip(final_counts)
        .filter(|&(_, cnt)| cnt > 0)
        .map(|(c, cnt)| (c, cnt as f32 / n as f32))
        .collect();
    raw.sort_by(|a, b| b.1.total_cmp(&a.1));

    // Merge near-identical swatches in CIE Lab (ΔE < 10)
    let mut merged: Vec<([f32; 3], [f32; 3], f32)> = Vec::new();
    for (rgb_c, w) in raw {
        let lab_c = rgb_to_lab(rgb_c[0], rgb_c[1], rgb_c[2]);
        let mut combined = false;
        for entry in &mut merged {
            if sq_dist3(lab_c, entry.1).sqrt() < 10.0 {
                let tot = entry.2 + w;
                let nr = (entry.0[0] * entry.2 + rgb_c[0] * w) / tot.max(1e-6);
                let ng = (entry.0[1] * entry.2 + rgb_c[1] * w) / tot.max(1e-6);
                let nb = (entry.0[2] * entry.2 + rgb_c[2] * w) / tot.max(1e-6);
                entry.0 = [nr, ng, nb];
                entry.1 = rgb_to_lab(nr, ng, nb);
                entry.2 = tot;
                combined = true;
                break;
            }
        }
        if !combined {
            merged.push((rgb_c, lab_c, w));
        }
    }
    merged.sort_by(|a, b| b.2.total_cmp(&a.2));

    merged
        .into_iter()
        .take(k)
        .map(|(rgb_c, _, w)| {
            let r = rgb_c[0].round().clamp(0.0, 255.0) as u8;
            let g = rgb_c[1].round().clamp(0.0, 255.0) as u8;
            let b = rgb_c[2].round().clamp(0.0, 255.0) as u8;
            ColorSwatch {
                hex: format!("#{r:02x}{g:02x}{b:02x}"),
                weight: (w * 1000.0).round() / 1000.0,
            }
        })
        .collect()
}

pub fn serialize_palette(swatches: &[ColorSwatch]) -> String {
    let pairs: Vec<(&str, f32)> = swatches.iter().map(|s| (s.hex.as_str(), s.weight)).collect();
    serde_json::to_string(&pairs).unwrap_or_else(|_| "[]".to_string())
}

pub fn parse_palette(raw: &str) -> Vec<ColorSwatch> {
    let Ok(pairs) = serde_json::from_str::<Vec<(String, f32)>>(raw) else {
        return Vec::new();
    };
    pairs
        .into_iter()
        .filter_map(|(h, w)| {
            normalize_hex(&h).map(|hex| ColorSwatch { hex, weight: w })
        })
        .collect()
}

/// Perceptual CIE Lab closeness score in `[0.0, 1.0]` for a palette against a target hex.
pub fn color_match_score(target_hex: &str, palette: &[ColorSwatch]) -> f32 {
    if palette.is_empty() {
        return 0.0;
    }
    let Some(t_lab) = hex_to_lab(target_hex) else {
        return 0.0;
    };
    let t_chroma = t_lab[1].hypot(t_lab[2]);
    let max_de = if t_chroma < 12.0 { 24.0 } else { 34.0 };

    let mut best = 0.0f32;
    let mut weighted_sum = 0.0f32;
    for sw in palette {
        let Some(p_lab) = hex_to_lab(&sw.hex) else {
            continue;
        };
        if t_chroma < 12.0 && p_lab[1].hypot(p_lab[2]) > 18.0 {
            continue;
        }
        let de = sq_dist3(t_lab, p_lab).sqrt();
        if de > max_de {
            continue;
        }
        let closeness = (1.0 - de / max_de).max(0.0);
        let contrib = closeness.powf(1.35) * (0.35 + 0.65 * (sw.weight * 2.2).min(1.0));
        weighted_sum += contrib * sw.weight;
        if contrib > best {
            best = contrib;
        }
    }
    if best <= 0.0 {
        return 0.0;
    }
    (best * 0.78 + (weighted_sum * 0.6).min(0.22)).min(1.0)
}
