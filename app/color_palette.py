"""Fast perceptual color-palette extraction and CIE Lab visual color search."""

from __future__ import annotations

import json
import re
from functools import lru_cache
from typing import Sequence

import numpy as np
from PIL import Image

_HEX_RE = re.compile(r"^#?([0-9a-fA-F]{6})$")
PALETTE_VERSION = 1


def normalize_hex(value: str) -> str:
    m = _HEX_RE.match(str(value or "").strip())
    if not m:
        return ""
    return f"#{m.group(1).lower()}"


def rgb_to_lab(rgb: np.ndarray) -> np.ndarray:
    """Convert `(..., 3)` uint8/float RGB in `[0, 255]` to CIE Lab (D65)."""
    arr = np.asarray(rgb, dtype=np.float32) / 255.0
    arr = np.clip(arr, 0.0, 1.0)
    lin = np.where(arr <= 0.04045, arr / 12.92, ((arr + 0.055) / 1.055) ** 2.4)
    r, g, b = lin[..., 0], lin[..., 1], lin[..., 2]
    x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / 0.95047
    y = (r * 0.2126729 + g * 0.7151522 + b * 0.0721750) / 1.00000
    z = (r * 0.0193339 + g * 0.1191920 + b * 0.9503041) / 1.08883

    eps = 0.008856
    kappa = 903.3
    fx = np.where(x > eps, np.cbrt(x), (kappa * x + 16.0) / 116.0)
    fy = np.where(y > eps, np.cbrt(y), (kappa * y + 16.0) / 116.0)
    fz = np.where(z > eps, np.cbrt(z), (kappa * z + 16.0) / 116.0)

    L = 116.0 * fy - 16.0
    a = 500.0 * (fx - fy)
    b_ch = 200.0 * (fy - fz)
    return np.stack([L, a, b_ch], axis=-1).astype(np.float32)


@lru_cache(maxsize=4096)
def hex_to_lab(hex_color: str) -> tuple[float, float, float]:
    norm = normalize_hex(hex_color)
    if not norm:
        return (50.0, 0.0, 0.0)
    r = int(norm[1:3], 16)
    g = int(norm[3:5], 16)
    b = int(norm[5:7], 16)
    lab = rgb_to_lab(np.array([r, g, b], dtype=np.float32))
    return (float(lab[0]), float(lab[1]), float(lab[2]))


def extract_palette(image: Image.Image, k: int = 5) -> list[tuple[str, float]]:
    """Extract up to `k` dominant film-like swatches `(hex, weight)` in ~1.5 ms."""
    small = image.convert("RGB")
    small.thumbnail((40, 40), Image.Resampling.BILINEAR)
    pixels = np.asarray(small, dtype=np.float32).reshape(-1, 3)
    if pixels.shape[0] == 0:
        return []

    n = pixels.shape[0]
    k_eff = min(max(1, k), n)

    # Deterministic farthest-first seeding (no RNG jitter across runs).
    mean_px = pixels.mean(axis=0, keepdims=True)
    d0 = np.sum((pixels - mean_px) ** 2, axis=1)
    centers = [pixels[int(np.argmin(d0))]]
    for _ in range(1, k_eff):
        c_mat = np.stack(centers, axis=0)
        dists = np.min(np.sum((pixels[:, None, :] - c_mat[None, :, :]) ** 2, axis=2), axis=1)
        idx = int(np.argmax(dists))
        if float(dists[idx]) <= 1.0:
            break
        centers.append(pixels[idx])
    centroids = np.stack(centers, axis=0)

    # 6 vectorized k-means iterations
    for _ in range(6):
        dists = np.sum((pixels[:, None, :] - centroids[None, :, :]) ** 2, axis=2)
        labels = np.argmin(dists, axis=1)
        for ci in range(centroids.shape[0]):
            mask = labels == ci
            if np.any(mask):
                centroids[ci] = pixels[mask].mean(axis=0)

    dists = np.sum((pixels[:, None, :] - centroids[None, :, :]) ** 2, axis=2)
    labels = np.argmin(dists, axis=1)
    counts = np.bincount(labels, minlength=centroids.shape[0]).astype(np.float32)
    weights = counts / max(1.0, float(n))

    raw: list[tuple[np.ndarray, float]] = [
        (np.clip(centroids[i], 0, 255), float(weights[i]))
        for i in range(centroids.shape[0])
        if counts[i] > 0
    ]
    raw.sort(key=lambda item: item[1], reverse=True)

    # Merge near-identical swatches in Lab space so the 5 chips stay visually distinct.
    merged: list[tuple[np.ndarray, np.ndarray, float]] = []
    for rgb_c, w in raw:
        lab_c = rgb_to_lab(rgb_c)
        matched = False
        for idx, (m_rgb, m_lab, m_w) in enumerate(merged):
            if float(np.linalg.norm(lab_c - m_lab)) < 10.0:
                tot = m_w + w
                new_rgb = (m_rgb * m_w + rgb_c * w) / max(1e-6, tot)
                merged[idx] = (new_rgb, rgb_to_lab(new_rgb), tot)
                matched = True
                break
        if not matched:
            merged.append((rgb_c, lab_c, w))

    merged.sort(key=lambda item: item[2], reverse=True)
    out: list[tuple[str, float]] = []
    for rgb_c, _lab_c, w in merged[:k]:
        r, g, b = (int(round(float(v))) for v in np.clip(rgb_c, 0, 255))
        out.append((f"#{r:02x}{g:02x}{b:02x}", round(w, 3)))
    return out


def serialize_palette(palette: Sequence[tuple[str, float]]) -> str:
    return json.dumps([[h, round(float(w), 3)] for h, w in palette], separators=(",", ":"))


def parse_palette(raw: str) -> tuple[tuple[str, float], ...]:
    if not raw:
        return ()
    try:
        items = json.loads(raw)
    except ValueError:
        return ()
    out: list[tuple[str, float]] = []
    for entry in items:
        if isinstance(entry, (list, tuple)) and len(entry) >= 2:
            h = normalize_hex(str(entry[0]))
            if h:
                out.append((h, float(entry[1])))
    return tuple(out)


def color_match_score(
    target_hex: str,
    palette: Sequence[tuple[str, float]],
    *,
    max_delta_e: float = 34.0,
) -> float:
    """Return perceptual match score in `(0, 1]` for a photo palette vs target hex, or `0.0`."""
    if not palette:
        return 0.0
    t_lab = np.array(hex_to_lab(target_hex), dtype=np.float32)
    t_chroma = float(np.hypot(t_lab[1], t_lab[2]))
    # For neutral/monochrome targets, tighten chroma leakage so vivid photos don't match grey.
    effective_max = 24.0 if t_chroma < 12.0 else max_delta_e

    best = 0.0
    weighted_sum = 0.0
    for hex_c, weight in palette:
        p_lab = np.array(hex_to_lab(hex_c), dtype=np.float32)
        if t_chroma < 12.0 and float(np.hypot(p_lab[1], p_lab[2])) > 18.0:
            continue
        de = float(np.linalg.norm(t_lab - p_lab))
        if de > effective_max:
            continue
        closeness = max(0.0, 1.0 - (de / effective_max))
        contrib = (closeness ** 1.35) * (0.35 + 0.65 * min(1.0, float(weight) * 2.2))
        weighted_sum += contrib * float(weight)
        if contrib > best:
            best = contrib

    if best <= 0.0:
        return 0.0
    return min(1.0, best * 0.78 + min(0.22, weighted_sum * 0.6))
