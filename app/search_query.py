"""Structured search query parser and prompt ensembling helpers (zero heavy deps)."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from typing import Any, Optional, Sequence

_CN_DIGITS: dict[str, int] = {
    "十二": 12,
    "十一": 11,
    "正": 1,
    "腊": 12,
    "十": 10,
    "九": 9,
    "八": 8,
    "七": 7,
    "六": 6,
    "五": 5,
    "四": 4,
    "三": 3,
    "二": 2,
    "一": 1,
}

_SEASON_TO_MONTHS: tuple[tuple[tuple[str, ...], frozenset[int]], ...] = (
    (("春天", "春季", "春日"), frozenset({3, 4, 5})),
    (("夏天", "夏季", "夏日"), frozenset({6, 7, 8})),
    (("秋天", "秋季", "秋日"), frozenset({9, 10, 11})),
    (("冬天", "冬季", "冬日"), frozenset({12, 1, 2})),
)

_RELATIVE_YEAR_OFFSETS: tuple[tuple[str, int], ...] = (
    ("大前年", -3),
    ("前年", -2),
    ("去年", -1),
    ("今年", 0),
)

_STOPWORDS = frozenset(
    {
        "的",
        "照片",
        "图片",
        "相片",
        "一张",
        "几张",
        "视频",
        "拍摄",
        "拍的",
        "在",
        "里",
        "中",
        "和",
        "与",
        "跟",
        "上",
        "下",
    }
)

_YEAR_MONTH_RE = re.compile(
    r"(?<![A-Za-z0-9])(199\d|20[0-3]\d)\s*(?:年|[-./])\s*(1[0-2]|0?[1-9])(?:\s*月)?(?![A-Za-z0-9])"
)
_YEAR_SUFFIX_RE = re.compile(r"(?<![A-Za-z0-9])(199\d|20[0-3]\d)\s*年")
_YEAR_BARE_RE = re.compile(r"(?<![A-Za-z0-9])(199\d|20[0-3]\d)(?![A-Za-z0-9])")
_NUM_MONTH_RE = re.compile(r"(?<![0-9])(1[0-2]|0?[1-9])\s*月(?:份)?(?![0-9])")
_CN_MONTH_RE = re.compile(
    r"(十二|十一|正|腊|十|九|八|七|六|五|四|三|二|一)月(?:份)?"
)
_EXACT_CODE_RE = re.compile(
    r"(?<![A-Za-z0-9_])([A-Za-z]{2,8}[_-]?\d{3,}[A-Za-z0-9_-]*)(?![A-Za-z0-9_])"
)
_EXT_RE = re.compile(
    r"(?<![A-Za-z0-9])(\.(?:jpe?g|png|webp|bmp|heic|heif|arw|cr2|cr3|nef|dng|orf|raf|rw2|pef|srw|mp4|mov|m4v|avi|mkv|mts))(?![A-Za-z0-9])",
    re.IGNORECASE,
)
_RAW_WORD_RE = re.compile(r"(?<![A-Za-z0-9])raw(?![A-Za-z0-9])", re.IGNORECASE)
_TOKEN_SPLIT_RE = re.compile(r"[\s,，、;；:：!！?？\"'“”‘’()（）\[\]【】+＋/]+")
_PHRASE_SPLIT_RE = re.compile(r"[\s,，、+＋]+")
_FILLER_RE = re.compile(r"(?:^|\s+)(?:的|在|里|中|拍的|拍摄|照片|图片|相片)(?=\s+|$)")
_EDGE_CLEAN_RE = re.compile(r"^[\s,，、;；:：+＋\-—~·.。]+|[\s,，、;；:：+＋\-—~·.。]+$")
_EDGE_CN_PARTICLES_RE = re.compile(r"^(?:的|在|里|中|拍的)+|(?:的|在|里|拍的)+$")
_CJK_RE = re.compile(r"[\u4e00-\u9fff]")


@dataclass(frozen=True)
class ParsedQuery:
    raw: str
    semantic_text: str
    years: frozenset[int]
    months: frozenset[int]
    season_months: frozenset[int]
    person_ids: tuple[int, ...]
    lexical_terms: tuple[str, ...]
    exact_code_terms: tuple[str, ...]


def parse_search_query(
    query: str,
    named_people: Sequence[dict[str, Any]] = (),
    today: Optional[date] = None,
) -> ParsedQuery:
    """Extract structured time/person/filename constraints and residual visual semantics."""
    raw = query.strip()
    if not raw:
        return ParsedQuery(
            raw="",
            semantic_text="",
            years=frozenset(),
            months=frozenset(),
            season_months=frozenset(),
            person_ids=(),
            lexical_terms=(),
            exact_code_terms=(),
        )

    cur_date = today or date.today()
    years: set[int] = set()
    months: set[int] = set()
    season_months: set[int] = set()
    text = raw

    def _collect_ym(match: re.Match[str]) -> str:
        years.add(int(match.group(1)))
        months.add(int(match.group(2)))
        return " "

    text = _YEAR_MONTH_RE.sub(_collect_ym, text)

    def _collect_y(match: re.Match[str]) -> str:
        years.add(int(match.group(1)))
        return " "

    text = _YEAR_SUFFIX_RE.sub(_collect_y, text)
    text = _YEAR_BARE_RE.sub(_collect_y, text)

    for label, offset in _RELATIVE_YEAR_OFFSETS:
        if label in text:
            years.add(cur_date.year + offset)
            text = text.replace(label, " ")

    def _collect_num_m(match: re.Match[str]) -> str:
        months.add(int(match.group(1)))
        return " "

    text = _NUM_MONTH_RE.sub(_collect_num_m, text)

    def _collect_cn_m(match: re.Match[str]) -> str:
        val = _CN_DIGITS.get(match.group(1))
        if val is not None:
            months.add(val)
        return " "

    text = _CN_MONTH_RE.sub(_collect_cn_m, text)

    for keywords, s_months in _SEASON_TO_MONTHS:
        if any(kw in text for kw in keywords):
            season_months.update(s_months)

    # Match named people longest-first to avoid partial substring shadowing.
    person_ids: list[int] = []
    candidates: list[tuple[int, str]] = []
    for p in named_people:
        name = str(p.get("name") or "").strip()
        pid = p.get("id")
        if name and pid is not None:
            candidates.append((int(pid), name))
    candidates.sort(key=lambda item: len(item[1]), reverse=True)

    for pid, name in candidates:
        if name.isascii():
            pat = re.compile(rf"(?<![A-Za-z0-9_]){re.escape(name)}(?![A-Za-z0-9_])", re.IGNORECASE)
        else:
            pat = re.compile(re.escape(name))
        if pat.search(text):
            if pid not in person_ids:
                person_ids.append(pid)
            text = pat.sub(" ", text)

    exact_codes: list[str] = []

    def _add_code(term: str) -> None:
        low = term.lower()
        if low and low not in exact_codes:
            exact_codes.append(low)

    for m in _EXACT_CODE_RE.finditer(text):
        _add_code(m.group(1))
    for m in _EXT_RE.finditer(text):
        _add_code(m.group(1))
    if _RAW_WORD_RE.search(text):
        _add_code("raw")

    text_no_codes = _EXT_RE.sub(" ", text)
    text_no_codes = _EXACT_CODE_RE.sub(" ", text_no_codes)
    text_no_codes = _RAW_WORD_RE.sub(" ", text_no_codes)

    lexical_terms: list[str] = []
    for tok in _TOKEN_SPLIT_RE.split(text_no_codes):
        tok_clean = tok.strip()
        if not tok_clean or tok_clean.lower() in _STOPWORDS:
            continue
        if len(tok_clean) < 2:
            continue
        if tok_clean not in lexical_terms:
            lexical_terms.append(tok_clean)

    # Clean residual text for visual embedding lookup.
    sem = text_no_codes
    sem = _FILLER_RE.sub(" ", sem)
    sem = " ".join(sem.split())
    sem = _EDGE_CLEAN_RE.sub("", sem)
    sem = _EDGE_CN_PARTICLES_RE.sub("", sem).strip()
    if sem in _STOPWORDS:
        sem = ""

    return ParsedQuery(
        raw=raw,
        semantic_text=sem,
        years=frozenset(years),
        months=frozenset(months),
        season_months=frozenset(season_months),
        person_ids=tuple(person_ids),
        lexical_terms=tuple(lexical_terms),
        exact_code_terms=tuple(exact_codes),
    )


def build_query_prompts(semantic_text: str) -> list[tuple[str, float]]:
    """Build weighted prompt templates to stabilize Chinese-CLIP text embeddings."""
    q = " ".join(semantic_text.strip().split())
    if not q:
        return []

    raw_prompts: list[tuple[str, float]] = [(q, 1.6)]
    if _CJK_RE.search(q):
        if any(w in q for w in ("照片", "图片", "画面", "截图")):
            raw_prompts.extend([(f"一张{q}", 0.9), (f"实拍{q}", 0.7)])
        else:
            raw_prompts.extend(
                [(f"一张{q}的照片", 1.0), (f"{q}的实拍画面", 0.8), (f"画面中有{q}", 0.7)]
            )
    elif q.isascii():
        raw_prompts.extend(
            [
                (f"a photo of {q}", 1.0),
                (f"a real photograph of {q}", 0.8),
                (f"an image showing {q}", 0.7),
            ]
        )

    parts = [p.strip() for p in _PHRASE_SPLIT_RE.split(q) if len(p.strip()) >= 2]
    if 2 <= len(parts) <= 4:
        joined = " ".join(parts)
        raw_prompts.append((joined, 0.9))
        for part in parts:
            raw_prompts.append((part, 0.45))

    merged: dict[str, float] = {}
    for prompt_text, weight in raw_prompts:
        merged[prompt_text] = merged.get(prompt_text, 0.0) + weight
    return list(merged.items())
