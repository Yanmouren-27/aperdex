"""Local image flaw inference: motion/focus blur, underexposure, blown highlights, and blinks."""

from __future__ import annotations

from typing import Any, Optional

import cv2
import numpy as np
from PIL import Image

ANALYSIS_MAX_EDGE = 480
BLINK_EAR_THRESHOLD = 0.185
QUALITY_RULES_VERSION = "2"

# Tuned against real E: Sony photos with shallow-DOF bokeh and sky-dominant compositions.
BLUR_TOP3_LAP_THRESH = 500.0
BLUR_ACUTANCE_THRESH = 0.55
FACE_SHARP_OK = 160.0

UNDEREXPOSED_MEAN_Y = 26.0
UNDEREXPOSED_P95_Y = 75.0
UNDEREXPOSED_P99_Y = 130.0

OVEREXPOSED_CLIP_RATIO = 0.38
OVEREXPOSED_MEAN_Y = 208.0
OVEREXPOSED_P10_Y = 115.0

FLAW_LABELS = {
    "blur": "疑似模糊虚焦",
    "underexposed": "画面过暗",
    "overexposed": "高光过曝",
    "blink": "疑似闭眼",
}


def compute_quality_metrics(pil_rgb: Image.Image) -> dict[str, float]:
    """Compute sharpness, edge acutance, exposure percentiles, and white-bg signals."""
    img = pil_rgb if pil_rgb.mode == "RGB" else pil_rgb.convert("RGB")
    if max(img.size) > ANALYSIS_MAX_EDGE:
        img = img.copy()
        img.thumbnail((ANALYSIS_MAX_EDGE, ANALYSIS_MAX_EDGE), Image.Resampling.BILINEAR)

    rgb = np.asarray(img, dtype=np.uint8)
    gray_u8 = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    gray = gray_u8.astype(np.float32)
    h, w = gray.shape

    p5, p10, p50, p95, p99 = [
        float(v) for v in np.percentile(gray, [5, 10, 50, 95, 99])
    ]
    mean_y = float(np.mean(gray))
    clipped_white_ratio = float(np.mean(gray >= 250.0))

    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    sobel_mag = cv2.magnitude(gx, gy)
    lap = cv2.Laplacian(gray, cv2.CV_32F, ksize=3)

    sobel_p99 = float(np.percentile(sobel_mag, 99))
    lap_p99 = float(np.percentile(np.abs(lap), 99))
    acutance = lap_p99 / (sobel_p99 + 1.0)

    # Outer 6% border frame whiteness & flat uniform canvas vs smooth highlight roll-off.
    bh = max(1, int(round(h * 0.06)))
    bw = max(1, int(round(w * 0.06)))
    border_pixels = np.concatenate(
        [
            gray[:bh, :].ravel(),
            gray[max(0, h - bh) :, :].ravel(),
            gray[:, :bw].ravel(),
            gray[:, max(0, w - bw) :].ravel(),
        ]
    )
    border_white_ratio = float(np.mean(border_pixels >= 245.0)) if border_pixels.size else 0.0
    flat_white_ratio = float(np.mean((gray >= 252.0) & (sobel_mag < 3.0)))
    highlight_ramp_ratio = float(np.mean((gray >= 215.0) & (gray < 250.0)))

    # 8x8 grid top-decile sharpness protects shallow-DOF portraits with blurred bokeh backgrounds.
    gh, gw = max(1, h // 8), max(1, w // 8)
    patch_vars: list[float] = []
    for r in range(8):
        y0 = r * gh
        y1 = h if r == 7 else (r + 1) * gh
        for c in range(8):
            x0 = c * gw
            x1 = w if c == 7 else (c + 1) * gw
            patch = lap[y0:y1, x0:x1]
            if patch.size > 0:
                patch_vars.append(float(np.var(patch)))

    patch_vars.sort(reverse=True)
    top3_lap = float(np.mean(patch_vars[:3])) if patch_vars else 0.0
    median_lap = float(np.median(patch_vars)) if patch_vars else 0.0

    return {
        "mean_y": mean_y,
        "p5": p5,
        "p10": p10,
        "p50": p50,
        "p95": p95,
        "p99": p99,
        "clipped_white_ratio": clipped_white_ratio,
        "border_white_ratio": border_white_ratio,
        "flat_white_ratio": flat_white_ratio,
        "highlight_ramp_ratio": highlight_ramp_ratio,
        "top3_lap": top3_lap,
        "median_lap": median_lap,
        "acutance": acutance,
    }


def analyze_photo_quality(
    pil_rgb: Image.Image,
    faces_info: Optional[list[dict[str, Any]]] = None,
    *,
    has_ocr_text: bool = False,
) -> Optional[dict[str, Any]]:
    """Infer whether a photo is blurry, underexposed, overexposed, or shows closed eyes."""
    m = compute_quality_metrics(pil_rgb)
    faces = faces_info or []

    findings: list[tuple[str, float, str]] = []

    if (
        m["mean_y"] < UNDEREXPOSED_MEAN_Y
        and m["p95"] < UNDEREXPOSED_P95_Y
        and m["p99"] < UNDEREXPOSED_P99_Y
    ):
        sev = float(np.clip((30.0 - m["mean_y"]) / 26.0, 0.45, 0.99))
        findings.append(("underexposed", sev, FLAW_LABELS["underexposed"]))

    healthy_face = any(
        75.0 <= float(f.get("face_luma", 0.0)) <= 215.0
        and float(f.get("det_score", 0.0)) >= 0.82
        for f in faces
    )
    # Guard against white-background screenshots, receipts, PPT slides, and studio product shots:
    # they pair bright margins or flat white canvas with crisp high-contrast edges/text (whereas
    # genuinely blown-out photos are washed out with low Laplacian edge energy).
    has_crisp_content = m["top3_lap"] >= 800.0 or (m["acutance"] >= 0.85 and m["p10"] < 140.0)
    is_white_bg_graphic = (
        (m["border_white_ratio"] >= 0.45 and has_crisp_content)
        or (m["flat_white_ratio"] >= 0.30 and m["p10"] < 135.0 and m["highlight_ramp_ratio"] < 0.14)
        or (has_ocr_text and m["border_white_ratio"] >= 0.30)
    )
    if (
        not healthy_face
        and not is_white_bg_graphic
        and m["clipped_white_ratio"] >= OVEREXPOSED_CLIP_RATIO
        and m["mean_y"] >= OVEREXPOSED_MEAN_Y
        and m["p10"] >= OVEREXPOSED_P10_Y
    ):
        sev = float(np.clip(m["clipped_white_ratio"], 0.45, 0.99))
        findings.append(("overexposed", sev, FLAW_LABELS["overexposed"]))

    blink_faces = [f for f in faces if f.get("is_blink")]
    if blink_faces:
        min_ear = min(float(f.get("blink_ear", BLINK_EAR_THRESHOLD)) for f in blink_faces)
        sev = float(np.clip(0.66 + (BLINK_EAR_THRESHOLD - min_ear) * 4.0, 0.55, 0.98))
        findings.append(("blink", sev, FLAW_LABELS["blink"]))

    max_face_sharp = max(
        (
            float(f.get("sharpness", 0.0))
            for f in faces
            if float(f.get("face_size_px", 0.0)) >= 32.0
        ),
        default=0.0,
    )
    dynamic_range = m["p95"] - m["p5"]
    if (
        dynamic_range >= 35.0
        and max_face_sharp < FACE_SHARP_OK
        and m["top3_lap"] < BLUR_TOP3_LAP_THRESH
        and m["acutance"] < BLUR_ACUTANCE_THRESH
    ):
        sev = float(np.clip(1.0 - (m["top3_lap"] / BLUR_TOP3_LAP_THRESH) * 0.5, 0.50, 0.98))
        findings.append(("blur", sev, FLAW_LABELS["blur"]))

    if not findings:
        return None

    findings.sort(key=lambda x: x[1], reverse=True)
    primary_type, primary_score, _ = findings[0]
    tags = [f[0] for f in findings]
    detail_label = " · ".join(f[2] for f in findings)
    return {
        "flaw_type": primary_type,
        "flaw_tags": ",".join(tags),
        "flaw_score": round(primary_score, 3),
        "detail_label": detail_label,
    }
