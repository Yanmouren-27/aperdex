"""Optional, offline anime image tagging via the WD ViT Tagger v3 ONNX export."""

from __future__ import annotations

import csv
import os
import re
import threading
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image

from app.npu_engine import _setup_runtime_dlls

# Revision and digests taken from the upstream Hugging Face repository.
ANIME_REPO = "SmilingWolf/wd-vit-tagger-v3"
ANIME_REVISION = "7f6b584d0bd3f55c4531f14ba3d4761b2bccdc0f"
ANIME_FILES = (
    ("anime_wd14_vit_v3.onnx", "model.onnx", 378536310,
     "35f23693620b668f4d53fd3c62bf65e40af739bc52c7eb0fbc49258b58d065b6"),
    ("anime_wd14_tags.csv", "selected_tags.csv", 308468,
     "298633d94d0031d2081c0893f29c82eab7f0df00b08483ba8f29d1e979441217"),
)
# Bump whenever the model or stored predictions change; older rows are ignored/rebuilt.
ANIME_INDEX_VERSION = 1

ALIASES = {
    "蓝发": "blue_hair", "蓝色头发": "blue_hair", "粉发": "pink_hair", "粉色头发": "pink_hair",
    "银发": "silver_hair", "白发": "white_hair", "金发": "blonde_hair", "黑发": "black_hair",
    "红发": "red_hair", "紫发": "purple_hair", "绿发": "green_hair", "棕发": "brown_hair",
    "长发": "long_hair", "短发": "short_hair", "双马尾": "twintails", "单马尾": "ponytail",
    "红眼": "red_eyes", "蓝眼": "blue_eyes", "绿眼": "green_eyes", "异色瞳": "heterochromia",
    "校服": "school_uniform", "水手服": "serafuku", "女仆装": "maid", "和服": "kimono",
    "兽耳": "animal_ears", "猫耳": "cat_ears", "狐耳": "fox_ears", "兔耳": "rabbit_ears",
    "翅膀": "wings", "眼镜": "glasses", "剑": "sword", "樱花": "cherry_blossoms",
    "黑白": "monochrome", "漫画": "comic", "漫画分镜": "comic", "像素画": "pixel_art",
    "初音未来": "hatsune_miku", "博丽灵梦": "hakurei_reimu", "雾雨魔理沙": "kirisame_marisa",
    "蕾米莉亚": "remilia_scarlet", "芙兰朵露": "flandre_scarlet",
}
_EN_WORD = re.compile(r"[a-z0-9]+", re.ASCII)


@lru_cache(maxsize=16384)
def _english_label(tag: str) -> str:
    return " ".join(_EN_WORD.findall(tag))


class AnimeQuery:
    def __init__(self, text: str) -> None:
        lowered = text.lower()
        self.requested = frozenset(tag for phrase, tag in ALIASES.items() if phrase in lowered)
        words = _EN_WORD.findall(lowered)
        self.english = frozenset(
            " ".join(words[i:i + n])
            for i in range(len(words)) for n in range(1, min(7, len(words) - i) + 1)
        )
        self.active = bool(self.requested or self.english)

    def boost(self, tags: tuple[str, ...]) -> float:
        if not tags or not self.active:
            return 0.0
        hits = 0
        if self.requested:
            # For composed Chinese attributes, avoid boosting a partial match.
            if not self.requested.issubset(tags):
                return 0.0
            hits = len(self.requested)
        if self.english:
            hits += sum(
                tag not in self.requested and _english_label(tag) in self.english
                for tag in tags
            )
        if not hits:
            return 0.0
        return min(0.42, 0.20 + hits * 0.075)


class AnimeTagger:
    def __init__(self, model_path: Path, tags_path: Path) -> None:
        self.model_path = model_path
        self.tags_path = tags_path
        self._lock = threading.Lock()
        self._closed = False
        self._session = None

    @staticmethod
    def prepare_image(image: Image.Image, edge: int) -> np.ndarray:
        rgba = image.convert("RGBA")
        rgba.thumbnail((edge, edge), Image.Resampling.BICUBIC)
        padded = Image.new("RGB", (edge, edge), "white")
        offset = ((edge - rgba.width) // 2, (edge - rgba.height) // 2)
        padded.paste(rgba, offset, rgba.getchannel("A"))
        return np.ascontiguousarray(np.asarray(padded, dtype=np.float32)[None, :, :, ::-1])

    def _ensure_session(self) -> None:
        if self._session is not None:
            return
        _setup_runtime_dlls()
        import onnxruntime as ort

        with self.tags_path.open(encoding="utf-8", newline="") as f:
            rows = list(csv.DictReader(f))
        self._names = [row["name"] for row in rows]
        self._groups = np.asarray([int(row["category"]) for row in rows])
        options = ort.SessionOptions()
        options.log_severity_level = 3
        options.intra_op_num_threads = min(4, max(1, (os.cpu_count() or 4) // 2))
        session = ort.InferenceSession(
            str(self.model_path), sess_options=options, providers=["CPUExecutionProvider"]
        )
        input_node = session.get_inputs()[0]
        _, height, width, channels = input_node.shape
        if height != 448 or width != height or channels != 3:
            raise ValueError("Unexpected anime tagger input shape")
        if session.get_outputs()[0].shape[-1] != len(self._names):
            raise ValueError("Anime tag list does not match the model")
        self._input = input_node.name
        self._edge = height
        self._session = session

    def predict(self, image: Image.Image) -> tuple[str, ...]:
        with self._lock:
            if self._closed:
                return ()
            self._ensure_session()
            scores = self._session.run(None, {self._input: self.prepare_image(image, self._edge)})
            probs = np.asarray(scores[0]).reshape(-1)
            # Discard ratings; use a higher threshold for specific character names.
            keep = ((self._groups == 0) & (probs >= 0.50)) | (
                (self._groups == 4) & (probs >= 0.85)
            )
            indexes = np.flatnonzero(keep)
            ranked = sorted(indexes, key=lambda idx: float(probs[idx]), reverse=True)[:32]
            return tuple(self._names[idx] for idx in ranked)

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._session = None
