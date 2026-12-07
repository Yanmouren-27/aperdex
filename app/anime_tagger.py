"""Optional, offline anime image tagging via the WD ViT Tagger v3 ONNX export."""

from __future__ import annotations

import csv
import os
import re
import sys
import threading
from functools import lru_cache
from pathlib import Path
from typing import Mapping, Optional, Sequence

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
# Bump whenever the model, thresholds, or stored tag format change.
ANIME_INDEX_VERSION = 2

# Style / medium markers used to separate illustrations from real-life photos.
_PHOTOREALISTIC_TAGS = frozenset({
    "photorealistic", "realistic", "photo_(medium)", "cosplay",
})
_ILLUSTRATION_STYLE_TAGS = frozenset({
    "anime_coloring", "cel_rendering", "comic", "manga", "monochrome",
    "pixel_art", "chibi", "lineart", "sketch", "watercolor_(medium)",
    "flat_color", "greyscale", "official_art", "game_cg",
})
_ILLUSTRATION_INTENT_PHRASES = (
    "二次元", "动漫", "插画", "立绘", "同人", "番剧", "动漫风", "日系插画",
    "anime", "illustration", "waifu", "2d",
)

# Chinese phrase -> tuple of equivalent Danbooru tag names (matching any tag in the tuple hits).
ALIASES: dict[str, tuple[str, ...]] = {
    # Hair color
    "蓝发": ("blue_hair", "aqua_hair", "light_blue_hair", "dark_blue_hair"),
    "蓝色头发": ("blue_hair", "aqua_hair", "light_blue_hair", "dark_blue_hair"),
    "粉发": ("pink_hair",), "粉色头发": ("pink_hair",),
    "银发": ("silver_hair", "grey_hair"), "灰发": ("grey_hair", "silver_hair"),
    "白发": ("white_hair", "silver_hair"), "白毛": ("white_hair", "silver_hair"),
    "金发": ("blonde_hair",), "黄发": ("blonde_hair", "yellow_hair"),
    "黑发": ("black_hair",), "红发": ("red_hair",), "紫发": ("purple_hair",),
    "绿发": ("green_hair",), "棕发": ("brown_hair", "light_brown_hair"),
    "褐发": ("brown_hair",), "橙发": ("orange_hair",),
    "渐变发": ("gradient_hair", "multicolored_hair"),
    "挑染": ("streaked_hair", "multicolored_hair"),
    "双色发": ("two-tone_hair", "multicolored_hair"),
    # Hair style
    "长发": ("long_hair", "very_long_hair"), "短发": ("short_hair",),
    "中长发": ("medium_hair",), "黑长直": ("black_hair", "long_hair", "straight_hair"),
    "直发": ("straight_hair",), "卷发": ("curly_hair", "wavy_hair"),
    "双马尾": ("twintails", "low_twintails", "short_twintails"),
    "单马尾": ("ponytail", "high_ponytail", "side_ponytail"),
    "马尾": ("ponytail", "high_ponytail", "side_ponytail", "twintails"),
    "丸子头": ("hair_bun", "double_bun"), "双丸子头": ("double_bun",),
    "麻花辫": ("braid", "twin_braids", "single_braid"),
    "编发": ("braid", "french_braid", "side_braid"),
    "姬发式": ("hime_cut",), "公主切": ("hime_cut",),
    "齐刘海": ("blunt_bangs",), "呆毛": ("ahoge",), "遮眼发": ("hair_over_one_eye",),
    # Eyes & expressions
    "红眼": ("red_eyes",), "红瞳": ("red_eyes",),
    "蓝眼": ("blue_eyes", "aqua_eyes"), "蓝瞳": ("blue_eyes", "aqua_eyes"),
    "绿眼": ("green_eyes",), "绿瞳": ("green_eyes",),
    "金眼": ("yellow_eyes", "amber_eyes"), "金瞳": ("yellow_eyes", "amber_eyes"),
    "紫眼": ("purple_eyes",), "紫瞳": ("purple_eyes",),
    "粉眼": ("pink_eyes",), "粉瞳": ("pink_eyes",),
    "黑眼": ("black_eyes",), "棕眼": ("brown_eyes",),
    "异色瞳": ("heterochromia",), "双色瞳": ("heterochromia",),
    "微笑": ("smile", "light_smile"), "笑": ("smile", "open_mouth", "grin"),
    "大笑": ("laughing", "grin"), "哭": ("crying", "tears"), "哭泣": ("crying", "tears"),
    "流泪": ("tears", "crying_with_eyes_open"), "脸红": ("blush",), "害羞": ("blush", "shy"),
    "生气": ("angry", "frown"), "惊讶": ("surprised",), "闭眼": ("closed_eyes",),
    "眨眼": ("one_eye_closed",), "wink": ("one_eye_closed",),
    "吐舌": ("tongue_out",), "无表情": ("expressionless",), "冷漠": ("expressionless",),
    # Outfits & legwear
    "校服": ("school_uniform", "serafuku", "blazer"),
    "水手服": ("serafuku", "sailor_collar"),
    "jk": ("school_uniform", "serafuku", "pleated_skirt"),
    "西装": ("suit", "blazer", "necktie"), "衬衫": ("shirt", "white_shirt", "collared_shirt"),
    "女仆": ("maid", "maid_headdress", "maid_apron"),
    "女仆装": ("maid", "maid_headdress", "maid_apron"),
    "和服": ("kimono", "japanese_clothes", "yukata"), "浴衣": ("yukata", "kimono"),
    "汉服": ("hanfu", "chinese_clothes"), "旗袍": ("china_dress", "chinese_clothes"),
    "洛丽塔": ("lolita_fashion", "gothic_lolita", "frills"),
    "萝莉塔": ("lolita_fashion", "gothic_lolita", "frills"),
    "哥特": ("gothic_lolita", "gothic"),
    "礼服": ("evening_gown", "dress", "formal"), "婚纱": ("wedding_dress", "bridal_veil"),
    "连衣裙": ("dress", "sundress"), "白裙": ("white_dress",), "黑裙": ("black_dress",),
    "短裙": ("miniskirt", "pleated_skirt", "skirt"), "百褶裙": ("pleated_skirt",),
    "泳装": ("swimsuit", "bikini", "one-piece_swimsuit", "school_swimsuit"),
    "比基尼": ("bikini", "swimsuit"), "死库水": ("school_swimsuit",),
    "运动服": ("track_suit", "gym_uniform", "sportswear"),
    "卫衣": ("hoodie",), "毛衣": ("sweater", "cardigan"), "外套": ("jacket", "coat"),
    "风衣": ("trench_coat", "coat"), "斗篷": ("cape", "cloak"), "披风": ("cape", "cloak"),
    "盔甲": ("armor", "armored_dress"), "机甲": ("mecha", "robot", "power_armor"),
    "修女": ("nun", "habit"), "魔女": ("witch", "witch_hat"), "巫女": ("miko",),
    "黑丝": ("black_pantyhose", "black_thighhighs", "black_legwear", "pantyhose"),
    "白丝": ("white_thighhighs", "white_pantyhose", "white_legwear"),
    "丝袜": ("pantyhose", "thighhighs", "stockings"),
    "过膝袜": ("thighhighs", "kneehighs"), "长袜": ("thighhighs", "stockings"),
    "赤脚": ("barefoot",), "裸足": ("barefoot",), "高跟鞋": ("high_heels",),
    # Accessories & fantasy traits
    "兽耳": ("animal_ears", "cat_ears", "fox_ears", "rabbit_ears", "wolf_ears", "dog_ears"),
    "猫耳": ("cat_ears", "cat_girl"), "狐耳": ("fox_ears", "fox_girl"),
    "兔耳": ("rabbit_ears", "bunny_girl"), "兔女郎": ("playboy_bunny", "rabbit_ears"),
    "狼耳": ("wolf_ears",), "狗耳": ("dog_ears",), "精灵耳": ("pointy_ears",),
    "尾巴": ("tail", "cat_tail", "fox_tail", "demon_tail"),
    "翅膀": ("wings", "angel_wings", "feathered_wings", "demon_wings"),
    "天使": ("angel_wings", "halo", "feathered_wings"),
    "恶魔": ("demon_wings", "demon_horns", "demon_tail"),
    "光环": ("halo",), "角": ("horns", "demon_horns"),
    "眼镜": ("glasses", "semi-rimless_eyewear", "round_eyewear"),
    "墨镜": ("sunglasses",), "耳机": ("headphones", "earphones"),
    "帽子": ("hat", "beret", "sun_hat", "baseball_cap"), "贝雷帽": ("beret",),
    "蝴蝶结": ("ribbon", "hair_bow", "bow"), "发带": ("hairband", "hair_ribbon"),
    "发卡": ("hair_ornament", "hairclip"), "项圈": ("choker", "collar"),
    "围巾": ("scarf",), "手套": ("gloves", "black_gloves", "white_gloves"),
    "口罩": ("mask", "surgical_mask"),
    # Props & scenes
    "剑": ("sword", "katana", "holding_sword"), "太刀": ("katana",), "武士刀": ("katana",),
    "枪": ("gun", "rifle", "handgun"), "法杖": ("staff", "wand", "holding_staff"),
    "魔法": ("magic", "magic_circle", "glowing"),
    "吉他": ("guitar", "electric_guitar"), "钢琴": ("piano",), "小提琴": ("violin",),
    "伞": ("umbrella", "parasol", "oil-paper_umbrella"), "雨伞": ("umbrella",),
    "和伞": ("oil-paper_umbrella", "wagasa"), "书": ("book", "holding_book", "reading"),
    "手机": ("phone", "smartphone", "holding_phone"), "相机": ("camera", "holding_camera"),
    "咖啡": ("coffee", "cup", "mug"), "茶": ("tea", "teacup"),
    "花": ("flower", "flowers", "flower_field"), "樱花": ("cherry_blossoms", "sakura"),
    "玫瑰": ("rose",), "向日葵": ("sunflower",), "蝴蝶": ("butterfly",),
    "猫": ("cat", "kitten"), "小猫": ("cat", "kitten"), "狗": ("dog", "puppy"),
    "海边": ("beach", "ocean", "sea", "shore"), "沙滩": ("beach", "sand"),
    "星空": ("starry_sky", "night_sky", "stars"), "夜空": ("night_sky", "night", "starry_sky"),
    "月亮": ("moon", "full_moon", "crescent_moon"),
    "日落": ("sunset", "dusk"), "夕阳": ("sunset", "dusk"), "黄昏": ("sunset", "dusk"),
    "雨": ("rain", "raining"), "雨天": ("rain", "wet", "umbrella"),
    "雪": ("snow", "snowing"), "下雪": ("snow", "snowing"), "雪景": ("snow", "winter"),
    "教室": ("classroom", "school_desk", "chalkboard"), "校园": ("school", "classroom"),
    "卧室": ("bedroom", "bed"), "森林": ("forest", "trees", "woods"),
    "城市": ("city", "cityscape", "building"), "夜景": ("night", "city_lights", "cityscape"),
    "神社": ("shrine", "torii"), "鸟居": ("torii",), "电车": ("train", "train_interior"),
    "烟花": ("fireworks",), "灯笼": ("lantern", "paper_lantern"),
    "赛博朋克": ("cyberpunk", "neon_lights", "sci-fi"),
    # Medium & composition
    "黑白": ("monochrome", "greyscale"), "漫画": ("comic", "manga", "4koma"),
    "漫画分镜": ("comic", "manga"), "像素画": ("pixel_art",), "像素风": ("pixel_art",),
    "厚涂": ("painterly", "oil_painting_(medium)"), "水彩": ("watercolor_(medium)",),
    "线稿": ("lineart", "sketch", "monochrome"), "手绘": ("traditional_media", "sketch"),
    "q版": ("chibi",), "头像": ("portrait", "upper_body", "close-up"),
    "壁纸": ("scenery", "wide_shot", "landscape"),
    "单人": ("solo",), "少女": ("1girl",), "女生": ("1girl",),
    "男生": ("1boy",), "少年": ("1boy",), "双人": ("2girls", "1boy", "couple"),
    "背影": ("from_behind", "back"), "侧脸": ("profile", "from_side"),
    "特写": ("close-up", "portrait"), "全身": ("full_body",), "半身": ("upper_body",),
    "回头": ("looking_back",), "坐着": ("sitting",), "躺着": ("lying",),
    "奔跑": ("running",), "抱抱": ("hug",), "牵手": ("holding_hands",),
    # Popular characters (verified Danbooru tag conventions)
    "初音未来": ("hatsune_miku",), "初音": ("hatsune_miku",),
    "镜音铃": ("kagamine_rin",), "镜音连": ("kagamine_len",), "巡音流歌": ("megurine_luka",),
    "博丽灵梦": ("hakurei_reimu",), "灵梦": ("hakurei_reimu",),
    "雾雨魔理沙": ("kirisame_marisa",), "魔理沙": ("kirisame_marisa",),
    "蕾米莉亚": ("remilia_scarlet",), "芙兰朵露": ("flandre_scarlet",),
    "十六夜咲夜": ("izayoi_sakuya",), "咲夜": ("izayoi_sakuya",),
    "魂魄妖梦": ("konpaku_youmu",), "妖梦": ("konpaku_youmu",),
    "西行寺幽幽子": ("saigyouji_yuyuko",), "幽幽子": ("saigyouji_yuyuko",),
    "古明地恋": ("komeiji_koishi",), "古明地觉": ("komeiji_satori",),
    "雷电将军": ("raiden_shogun",), "影": ("raiden_shogun",),
    "甘雨": ("ganyu_(genshin_impact)",), "胡桃": ("hu_tao_(genshin_impact)",),
    "刻晴": ("keqing_(genshin_impact)",), "神里绫华": ("kamisato_ayaka",),
    "纳西妲": ("nahida_(genshin_impact)",), "芙宁娜": ("furina_(genshin_impact)",),
    "钟离": ("zhongli_(genshin_impact)",), "温迪": ("venti_(genshin_impact)",),
    "八重神子": ("yae_miko",), "夜兰": ("yelan_(genshin_impact)",),
    "优菈": ("eula_(genshin_impact)",), "可莉": ("klee_(genshin_impact)",),
    "宵宫": ("yoimiya_(genshin_impact)",), "申鹤": ("shenhe_(genshin_impact)",),
    "莫娜": ("mona_(genshin_impact)",), "芭芭拉": ("barbara_(genshin_impact)",),
    "阿米娅": ("amiya_(arknights)",), "德克萨斯": ("texas_(arknights)",),
    "拉普兰德": ("lappland_(arknights)",), "能天使": ("exusiai_(arknights)",),
    "斯卡蒂": ("skadi_(arknights)",), "史尔特尔": ("surtr_(arknights)",),
    "流萤": ("firefly_(honkai:_star_rail)",), "卡芙卡": ("kafka_(honkai:_star_rail)",),
    "银狼": ("silver_wolf_(honkai:_star_rail)",), "三月七": ("march_7th_(honkai:_star_rail)",),
    "布洛妮娅": ("bronya_zaychik", "bronya_rand"), "希儿": ("seele_vollerei",),
    "符玄": ("fu_xuan_(honkai:_star_rail)",), "镜流": ("jingliu_(honkai:_star_rail)",),
    "黄泉": ("acheron_(honkai:_star_rail)",), "知更鸟": ("robin_(honkai:_star_rail)",),
    "花火": ("sparkle_(honkai:_star_rail)",), "爱莉希雅": ("elysia_(honkai_impact)",),
    "明日香": ("souryuu_asuka_langley", "shikinami_asuka_langley"),
    "绫波丽": ("ayanami_rei",), "真希波": ("makinami_mari_illustrious",),
    "蕾姆": ("rem_(re:zero)",), "拉姆": ("ram_(re:zero)",),
    "爱蜜莉雅": ("emilia_(re:zero)",), "惠惠": ("megumin",), "阿库娅": ("aqua_(konosuba)",),
    "御坂美琴": ("misaka_mikoto",), "炮姐": ("misaka_mikoto",),
    "亚丝娜": ("asuna_(sao)",), "桐人": ("kirito",), "时崎狂三": ("tokisaki_kurumi",),
    "阿尔托莉雅": ("artoria_pendragon_(fate)",), "远坂凛": ("tohsaka_rin",),
    "贞德": ("jeanne_d'arc_(fate)",), "玛修": ("mash_kyrielight",),
    "五条悟": ("gojo_satoru",), "玛奇玛": ("makima_(chainsaw_man)",),
    "帕瓦": ("power_(chainsaw_man)",), "蕾塞": ("reze_(chainsaw_man)",),
    "约尔": ("yor_forger",), "阿尼亚": ("anya_forger",),
    "千束": ("nishikigi_chisato",), "锦木千束": ("nishikigi_chisato",),
    "泷奈": ("inoue_takina",), "井之上泷奈": ("inoue_takina",),
    "波奇": ("gotoh_hitori",), "后藤一里": ("gotoh_hitori",),
    "芙莉莲": ("frieren",), "菲伦": ("fern_(sousou_no_frieren)",),
    "星野爱": ("hoshino_ai",), "樱岛麻衣": ("sakurajima_mai",),
    "雪之下雪乃": ("yukinoshita_yukino",), "加藤惠": ("katou_megumi",),
    "四宫辉夜": ("shinomiya_kaguya",), "藤原千花": ("fujiwara_chika",),
    "祢豆子": ("kamado_nezuko",), "蝴蝶忍": ("kochou_shinobu",),
    "皮卡丘": ("pikachu",), "蒂法": ("tifa_lockhart",), "2b": ("2b_(nier:automata)",),
    "鹿目圆": ("kaname_madoka",), "晓美焰": ("akemi_homura",),
    "凉宫春日": ("suzumiya_haruhi",), "长门有希": ("nagato_yuki",),
    "平泽唯": ("hirasawa_yui",), "秋山澪": ("akiyama_mio",),
    "立华奏": ("tachibana_kanade",), "伊蕾娜": ("elaina_(majo_no_tabitabi)",),
    "白上吹雪": ("shirakami_fubuki",), "宝钟玛琳": ("houshou_marine",),
    "兔田佩克拉": ("usada_pekora",), "星街彗星": ("hoshimachi_suisei",),
    "白子": ("shiroko_(blue_archive)",), "砂狼白子": ("shiroko_(blue_archive)",),
    "阿露": ("aru_(blue_archive)",), "日奈": ("hina_(blue_archive)",),
    "星野": ("hoshino_(blue_archive)",), "优香": ("yuuka_(blue_archive)",),
    "圣园未花": ("mika_(blue_archive)",),
}

_EN_WORD = re.compile(r"[a-z0-9]+", re.ASCII)


@lru_cache(maxsize=16384)
def _english_label(tag: str) -> str:
    return " ".join(_EN_WORD.findall(tag))


def format_scored_tags(scored: Sequence[tuple[str, float]]) -> str:
    """Serialize `(tag, confidence)` pairs into a compact newline-delimited string."""
    return "\n".join(f"{name}:{prob:.3f}" for name, prob in scored)


def parse_stored_tags(raw: str | Sequence[str] | Mapping[str, float]) -> dict[str, float]:
    """Parse stored scored tags (`tag:0.85`) or legacy plain tags (`tag`) into `{tag: score}`."""
    if isinstance(raw, Mapping):
        return {str(k): float(v) for k, v in raw.items() if k}
    if isinstance(raw, str):
        lines = raw.splitlines()
    else:
        lines = list(raw)
    out: dict[str, float] = {}
    for line in lines:
        item = str(line).strip()
        if not item:
            continue
        if ":" in item:
            name, maybe_score = item.rsplit(":", 1)
            try:
                score = float(maybe_score)
                if 0.0 <= score <= 1.0 and name:
                    out[name] = score
                    continue
            except ValueError:
                pass
        out[item] = 0.75
    return out


def _is_photorealistic_only(tag_scores: Mapping[str, float]) -> bool:
    photo_conf = max((tag_scores.get(t, 0.0) for t in _PHOTOREALISTIC_TAGS), default=0.0)
    if photo_conf < 0.45:
        return False
    style_conf = max((tag_scores.get(t, 0.0) for t in _ILLUSTRATION_STYLE_TAGS), default=0.0)
    return style_conf < 0.35


class AnimeQuery:
    def __init__(self, text: str) -> None:
        lowered = text.lower()
        # Match longer Chinese phrases first so e.g. "黑长直" isn't shadowed unnecessarily.
        matched_groups: list[tuple[str, ...]] = []
        seen_groups: set[tuple[str, ...]] = set()
        consumed_spans: list[tuple[int, int]] = []
        for phrase in sorted(ALIASES.keys(), key=len, reverse=True):
            idx = lowered.find(phrase)
            if idx < 0:
                continue
            end = idx + len(phrase)
            if any(s <= idx and end <= e for s, e in consumed_spans):
                continue
            consumed_spans.append((idx, end))
            group = ALIASES[phrase]
            if group not in seen_groups:
                seen_groups.add(group)
                matched_groups.append(group)

        self.concept_groups: tuple[tuple[str, ...], ...] = tuple(matched_groups)
        self.requested: frozenset[str] = frozenset(
            tag for grp in self.concept_groups for tag in grp
        )
        self.wants_illustration: bool = any(
            phrase in lowered for phrase in _ILLUSTRATION_INTENT_PHRASES
        )
        words = _EN_WORD.findall(lowered)
        self.english = frozenset(
            " ".join(words[i:i + n])
            for i in range(len(words)) for n in range(1, min(7, len(words) - i) + 1)
        )
        self.active = bool(self.concept_groups or self.english or self.wants_illustration)

    def boost(
        self,
        tags: Mapping[str, float] | Sequence[str],
        *,
        semantic_tag_weights: Optional[Mapping[str, float]] = None,
    ) -> float:
        if not tags:
            return 0.0
        tag_scores = tags if isinstance(tags, Mapping) else parse_stored_tags(tags)
        if not tag_scores:
            return 0.0

        is_real_photo = _is_photorealistic_only(tag_scores)
        if self.wants_illustration and is_real_photo:
            return 0.0

        score = 0.0
        matched_tags: set[str] = set()

        # 1. Explicit Chinese concept groups (graded partial + full match bonus)
        if self.concept_groups:
            total_groups = len(self.concept_groups)
            hit_groups = 0
            conf_sum = 0.0
            for group in self.concept_groups:
                best_conf = 0.0
                best_tag = ""
                for candidate in group:
                    c = float(tag_scores.get(candidate, 0.0))
                    if c > best_conf:
                        best_conf = c
                        best_tag = candidate
                if best_conf > 0.0:
                    hit_groups += 1
                    conf_sum += best_conf
                    matched_tags.add(best_tag)

            if hit_groups > 0:
                ratio = hit_groups / total_groups
                avg_conf = conf_sum / hit_groups
                if hit_groups == total_groups:
                    score += min(0.46, 0.22 + hit_groups * 0.075 + avg_conf * 0.08)
                else:
                    # Partial match gets a gentler boost so full matches always dominate.
                    score += min(0.18, 0.14 * (ratio ** 1.6) * (0.65 + 0.35 * avg_conf))

        # 2. Direct English / Danbooru tag matches
        if self.english:
            en_hits = 0
            en_conf = 0.0
            for tag, conf in tag_scores.items():
                if tag in matched_tags:
                    continue
                if _english_label(tag) in self.english:
                    en_hits += 1
                    en_conf += float(conf)
                    matched_tags.add(tag)
            if en_hits > 0:
                score += min(0.42, 0.20 + en_hits * 0.075 + (en_conf / en_hits) * 0.06)

        # 3. Semantic fallback against tags actually present in the user's library
        if semantic_tag_weights:
            sem_acc = 0.0
            for tag, weight in semantic_tag_weights.items():
                if tag in matched_tags:
                    continue
                conf = float(tag_scores.get(tag, 0.0))
                if conf > 0.0:
                    sem_acc += float(weight) * conf
            if sem_acc > 0.0:
                score += min(0.24, sem_acc * 0.22)

        # 4. Illustration style intent ("二次元" / "动漫" / "插画")
        if self.wants_illustration and not is_real_photo:
            style_conf = max(
                (float(tag_scores.get(t, 0.0)) for t in _ILLUSTRATION_STYLE_TAGS),
                default=0.0,
            )
            if style_conf >= 0.35:
                score += 0.16
            elif len(tag_scores) >= 4:
                score += 0.10

        if score <= 0.0:
            return 0.0
        if is_real_photo:
            score *= 0.35
        return min(0.48, score)


def _select_ort_providers() -> list[str]:
    try:
        import onnxruntime as ort

        avail = set(ort.get_available_providers())
    except Exception:
        return ["CPUExecutionProvider"]
    ordered: list[str] = []
    if sys.platform == "win32" and "DmlExecutionProvider" in avail:
        ordered.append("DmlExecutionProvider")
    elif sys.platform == "darwin" and "CoreMLExecutionProvider" in avail:
        ordered.append("CoreMLExecutionProvider")
    ordered.append("CPUExecutionProvider")
    return ordered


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
        providers = _select_ort_providers()
        try:
            session = ort.InferenceSession(
                str(self.model_path), sess_options=options, providers=providers
            )
        except Exception:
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
        """Return scored tag entries (`tag:0.876`) using WD14 v3 recommended thresholds."""
        with self._lock:
            if self._closed:
                return ()
            self._ensure_session()
            scores = self._session.run(None, {self._input: self.prepare_image(image, self._edge)})
            probs = np.asarray(scores[0]).reshape(-1)
            # General tags >= 0.35 (WD14 v3 recommended), character tags >= 0.65.
            keep = ((self._groups == 0) & (probs >= 0.35)) | (
                (self._groups == 4) & (probs >= 0.65)
            )
            indexes = np.flatnonzero(keep)
            ranked = sorted(indexes, key=lambda idx: float(probs[idx]), reverse=True)[:48]
            return tuple(f"{self._names[idx]}:{float(probs[idx]):.3f}" for idx in ranked)

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._session = None
