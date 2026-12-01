"""Render high-resolution Electron app icons (icon.png & icon.ico) without native SVG libs."""

from __future__ import annotations

from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

ASSETS_DIR = Path(__file__).resolve().parent.parent / "assets"


def render_aperture_icon(size: int = 1024) -> Image.Image:
    """Draw a crisp rounded dark-charcoal icon with a minimalist 6-blade aperture iris."""
    scale = 2
    hi = size * scale

    bg = np.zeros((hi, hi, 4), dtype=np.uint8)
    yy, xx = np.mgrid[0:hi, 0:hi]
    t = (xx + yy) / (2.0 * max(1, hi - 1))
    bg[..., 0] = np.clip(39 - 27 * t, 0, 255).astype(np.uint8)
    bg[..., 1] = np.clip(39 - 27 * t, 0, 255).astype(np.uint8)
    bg[..., 2] = np.clip(42 - 27 * t, 0, 255).astype(np.uint8)
    bg[..., 3] = 255

    pad = int(hi * 0.047)
    radius = int(hi * 0.215)
    mask = Image.new("L", (hi, hi), 0)
    mask_draw = ImageDraw.Draw(mask)
    mask_draw.rounded_rectangle([pad, pad, hi - pad - 1, hi - pad - 1], radius=radius, fill=255)

    img_rgba = Image.fromarray(bg, mode="RGBA")
    img_rgba.putalpha(mask)

    overlay = Image.new("RGBA", (hi, hi), (0, 0, 0, 0))
    ov_draw = ImageDraw.Draw(overlay)
    ov_draw.rounded_rectangle(
        [pad, pad, hi - pad - 1, hi - pad - 1],
        radius=radius,
        outline=(255, 255, 255, 38),
        width=max(2, hi // 170),
    )
    img_rgba = Image.alpha_composite(img_rgba, overlay)

    # Classic Lucide/Feather aperture geometry centered at (center, center)
    layer = np.zeros((hi, hi, 4), dtype=np.uint8)
    center = hi / 2.0
    outer_r = hi * 0.29
    inner_r = outer_r * 0.295
    stroke_outer = max(4, int(round(hi * 0.046)))
    stroke_blade = max(3, int(round(hi * 0.040)))

    cv2.circle(
        layer,
        (int(round(center)), int(round(center))),
        int(round(outer_r)),
        (255, 255, 255, 255),
        thickness=stroke_outer,
        lineType=cv2.LINE_AA,
    )

    for idx in range(6):
        theta = np.deg2rad(idx * 60.0 - 75.0)
        phi = theta - np.deg2rad(108.0)
        p1 = (
            center + outer_r * 0.96 * np.cos(theta),
            center + outer_r * 0.96 * np.sin(theta),
        )
        p2 = (
            center + inner_r * np.cos(phi),
            center + inner_r * np.sin(phi),
        )
        cv2.line(
            layer,
            (int(round(p1[0])), int(round(p1[1]))),
            (int(round(p2[0])), int(round(p2[1]))),
            (255, 255, 255, 255),
            thickness=stroke_blade,
            lineType=cv2.LINE_AA,
        )

    iris_pil = Image.fromarray(layer, mode="RGBA")
    composed = Image.alpha_composite(img_rgba, iris_pil)
    return composed.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    """Generate icon.png (1024x1024) and multi-resolution icon.ico in desktop/assets."""
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)
    png_path = ASSETS_DIR / "icon.png"
    ico_path = ASSETS_DIR / "icon.ico"

    icon = render_aperture_icon(1024)
    icon.save(png_path, format="PNG")
    icon.save(
        ico_path,
        format="ICO",
        sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (16, 16)],
    )
    print(f"Generated {png_path} and {ico_path}")


if __name__ == "__main__":
    main()
