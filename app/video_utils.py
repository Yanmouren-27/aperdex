"""Video metadata, directory scanning, and fast keyframe sampling via PyAV."""

from __future__ import annotations

import math
import os
import struct
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

import av
import numpy as np
from PIL import Image

SUPPORTED_VIDEO_EXTS = frozenset({".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv"})
MIN_VIDEO_BYTES = 16 * 1024

SKIP_VIDEO_DIRS = frozenset(
    {
        "$recycle.bin",
        "system volume information",
        "appdata",
        "node_modules",
        "__pycache__",
        "__macosx",
        ".git",
        ".venv",
    }
)


def scan_folder_videos(folder: str | Path) -> list[Path]:
    """Collect valid video files under folder, skipping hidden/system directories and sidecars."""
    root_path = Path(folder)
    if not root_path.exists() or not root_path.is_dir():
        return []

    collected: list[Path] = []
    for cur_root, dirs, files in os.walk(root_path):
        dirs[:] = sorted(
            d
            for d in dirs
            if not d.startswith(".")
            and not d.startswith("$")
            and d.lower() not in SKIP_VIDEO_DIRS
            and not d.lower().endswith("_files")
        )
        for fn in sorted(files):
            if fn.startswith("._") or fn.startswith("."):
                continue
            ext = Path(fn).suffix.lower()
            if ext not in SUPPORTED_VIDEO_EXTS:
                continue
            p = Path(cur_root) / fn
            try:
                if p.stat().st_size < MIN_VIDEO_BYTES:
                    continue
            except OSError:
                continue
            collected.append(p)
    return collected


def _parse_video_datetime(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    raw_str = str(raw).strip()
    is_utc = raw_str.endswith("Z")
    text = raw_str.rstrip("Z")
    if "." in text:
        text = text.split(".", 1)[0]
    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S"):
        try:
            dt = datetime.strptime(text, fmt)
            if dt.year >= 1990:
                if is_utc:
                    dt = dt.replace(tzinfo=timezone.utc).astimezone()
                return dt.strftime("%Y-%m-%d %H:%M:%S")
        except ValueError:
            continue
    return None


def _luma_sig(img: Image.Image) -> np.ndarray:
    gray = img.resize((16, 16), Image.Resampling.BILINEAR).convert("L")
    return np.asarray(gray, dtype=np.float32)


def _extract_frame_ccw_rotation(frame: av.VideoFrame, fallback_rot: int = 0) -> int:
    """Return PIL CCW rotation (0, 90, 180, 270) needed to display frame upright."""
    try:
        dm_type = getattr(getattr(getattr(av, "sidedata", None), "sidedata", None), "Type", None)
        dm_key = getattr(dm_type, "DISPLAYMATRIX", None) if dm_type else None
        sd = frame.side_data.get(dm_key) if dm_key and hasattr(frame.side_data, "get") else None
        if sd is not None:
            raw = bytes(sd)
            if len(raw) >= 36:
                vals = struct.unpack("<9i", raw[:36])
                a = vals[0] / 65536.0
                c = vals[3] / 65536.0
                ang = int(round(math.degrees(math.atan2(c, a)))) % 360
                if ang in (90, 180, 270):
                    return ang
    except Exception:
        pass
    if fallback_rot in (90, 180, 270):
        return (360 - fallback_rot) % 360
    return 0


def _to_rgb_capped(frame: av.VideoFrame, ccw_deg: int = 0) -> Image.Image:
    im = frame.to_image()
    if im.mode != "RGB":
        im = im.convert("RGB")
    if ccw_deg in (90, 180, 270):
        im = im.rotate(ccw_deg, expand=True)
    if max(im.size) > 960:
        im.thumbnail((960, 960), Image.Resampling.BILINEAR)
    return im


def _extract_rotation(stream: Any) -> int:
    try:
        rot = int(stream.metadata.get("rotate", 0) or 0) % 360
        if rot in (90, 180, 270):
            return rot
    except Exception:
        pass
    return 0


def extract_video_keyframes(
    path: Path,
    interval_sec: float = 3.5,
    max_frames: int = 36,
) -> tuple[dict[str, Any], list[tuple[float, Image.Image]]]:
    """Decode representative scene keyframes across a local video using fast GOP seeks."""
    stat = path.stat()
    samples: list[tuple[float, Image.Image]] = []
    width = 0
    height = 0
    duration_sec = 0.0
    taken_at: Optional[str] = None

    with av.open(str(path)) as container:
        if not container.streams.video:
            raise ValueError(f"No video stream in {path}")
        stream = container.streams.video[0]
        stream.thread_type = "AUTO"
        rotate_deg = _extract_rotation(stream)

        width = int(stream.codec_context.width or 0)
        height = int(stream.codec_context.height or 0)
        if container.duration:
            duration_sec = float(container.duration) / float(av.time_base)
        elif stream.duration and stream.time_base:
            duration_sec = float(stream.duration * stream.time_base)
        elif stream.frames and stream.average_rate:
            duration_sec = float(stream.frames / float(stream.average_rate))

        taken_at = _parse_video_datetime(
            stream.metadata.get("creation_time") or container.metadata.get("creation_time")
        )

        # Build evenly spaced target timestamps covering short clips and multi-minute videos.
        if duration_sec <= 0.5:
            targets = [0.0]
        elif duration_sec <= 6.0:
            step = max(1.5, duration_sec / 4.0)
            targets = [round(t, 2) for t in np.arange(0.2, duration_sec, step)[:max_frames]]
        else:
            step = max(interval_sec, duration_sec / float(max_frames))
            targets = [
                round(min(duration_sec - 0.25, t), 2)
                for t in np.arange(0.3, duration_sec - 0.15, step)[:max_frames]
            ]
        if not targets:
            targets = [0.0]

        prev_sig: Optional[np.ndarray] = None
        last_ts = -999.0

        # Use NONKEY skipping during timestamp seeks so 2GB 4K Sony clips decode in milliseconds.
        stream.codec_context.skip_frame = "NONKEY"
        for t in targets:
            try:
                pts = int(t * float(av.time_base))
                container.seek(pts, any_frame=False, backward=True)
                decoded_one = False
                for frame in container.decode(video=0):
                    ccw_deg = _extract_frame_ccw_rotation(frame, fallback_rot=rotate_deg)
                    img = _to_rgb_capped(frame, ccw_deg=ccw_deg)
                    if width == 0 or height == 0:
                        width, height = img.size
                    ts = float(frame.pts * stream.time_base) if frame.pts is not None else float(t)
                    if ts - last_ts < 0.8 and samples:
                        decoded_one = True
                        break
                    sig = _luma_sig(img)
                    if prev_sig is not None and float(np.mean(np.abs(sig - prev_sig))) < 4.0:
                        decoded_one = True
                        break
                    samples.append((round(max(0.0, ts), 2), img))
                    prev_sig = sig
                    last_ts = ts
                    decoded_one = True
                    break
                if not decoded_one and not samples:
                    break
            except Exception:
                continue

        # Fallback to sequential decode from start if NONKEY seek yielded nothing.
        if not samples:
            stream.codec_context.skip_frame = "DEFAULT"
            container.seek(0)
            for idx, frame in enumerate(container.decode(video=0)):
                ccw_deg = _extract_frame_ccw_rotation(frame, fallback_rot=rotate_deg)
                img = _to_rgb_capped(frame, ccw_deg=ccw_deg)
                ts = float(frame.pts * stream.time_base) if frame.pts is not None else float(idx)
                samples.append((round(max(0.0, ts), 2), img))
                if width == 0 or height == 0:
                    width, height = img.size
                break

    if not samples:
        raise ValueError(f"Could not decode any frame from video: {path}")

    # Prefer natural display aspect ratio reported by decoded frame.
    disp_w, disp_h = samples[0][1].size
    if width <= 0 or height <= 0 or (disp_w > disp_h) != (width > height):
        width, height = disp_w, disp_h

    meta = {
        "width": int(width),
        "height": int(height),
        "duration_sec": round(max(0.0, duration_sec), 2),
        "size_bytes": int(stat.st_size),
        "mtime_ns": int(stat.st_mtime_ns),
        "taken_at": taken_at or datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S"),
    }
    return meta, samples
