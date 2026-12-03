"""Offline EXIF GPS coordinate extraction and zero-network reverse city lookup."""

from __future__ import annotations

import math
import struct
from typing import Any, Optional

import numpy as np

# Compact offline gazetteer: (lat, lon, zh_name, en_name, aliases_tuple)
# Covers major Chinese prefecture/travel cities + top international photo destinations.
OFFLINE_CITIES: tuple[tuple[float, float, str, str, tuple[str, ...]], ...] = (
    # Mainland China, HK, Macau, Taiwan
    (39.9042, 116.4074, "北京", "Beijing", ("帝都", "peking")),
    (31.2304, 121.4737, "上海", "Shanghai", ("魔都",)),
    (23.1291, 113.2644, "广州", "Guangzhou", ("羊城", "canton")),
    (22.5431, 114.0579, "深圳", "Shenzhen", ()),
    (30.2741, 120.1551, "杭州", "Hangzhou", ("西湖",)),
    (30.5728, 104.0668, "成都", "Chengdu", ()),
    (29.5630, 106.5516, "重庆", "Chongqing", ("山城",)),
    (32.0603, 118.7969, "南京", "Nanjing", ()),
    (30.5928, 114.3055, "武汉", "Wuhan", ()),
    (34.3416, 108.9398, "西安", "Xi'an", ("xian", "长安")),
    (31.2989, 120.5853, "苏州", "Suzhou", ()),
    (39.0842, 117.2010, "天津", "Tianjin", ()),
    (28.2282, 112.9388, "长沙", "Changsha", ()),
    (36.0671, 120.3826, "青岛", "Qingdao", ()),
    (24.4798, 118.0894, "厦门", "Xiamen", ("鼓浪屿",)),
    (25.0389, 102.7183, "昆明", "Kunming", ()),
    (25.6065, 100.2676, "大理", "Dali", ("洱海", "苍山")),
    (26.8721, 100.2299, "丽江", "Lijiang", ("玉龙雪山",)),
    (27.8252, 99.7064, "香格里拉", "Shangri-La", ("迪庆",)),
    (22.0088, 100.7972, "西双版纳", "Xishuangbanna", ("景洪",)),
    (18.2528, 109.5120, "三亚", "Sanya", ()),
    (20.0440, 110.1999, "海口", "Haikou", ()),
    (25.2736, 110.2900, "桂林", "Guilin", ("阳朔",)),
    (26.0745, 119.2965, "福州", "Fuzhou", ()),
    (24.8741, 118.6757, "泉州", "Quanzhou", ()),
    (29.8683, 121.5440, "宁波", "Ningbo", ()),
    (27.9943, 120.6994, "温州", "Wenzhou", ()),
    (31.4912, 120.3119, "无锡", "Wuxi", ()),
    (31.8112, 119.9741, "常州", "Changzhou", ()),
    (32.3942, 119.4129, "扬州", "Yangzhou", ()),
    (30.0000, 120.5853, "绍兴", "Shaoxing", ()),
    (30.7461, 120.7555, "嘉兴", "Jiaxing", ("乌镇", "西塘")),
    (30.8943, 120.0868, "湖州", "Huzhou", ("莫干山",)),
    (29.9955, 122.2072, "舟山", "Zhoushan", ("东极岛", "枸杞岛")),
    (30.1296, 118.1750, "黄山", "Huangshan", ("宏村",)),
    (31.8206, 117.2272, "合肥", "Hefei", ()),
    (28.6820, 115.8579, "南昌", "Nanchang", ()),
    (29.2688, 117.1784, "景德镇", "Jingdezhen", ()),
    (34.7466, 113.6253, "郑州", "Zhengzhou", ()),
    (34.6197, 112.4540, "洛阳", "Luoyang", ()),
    (36.6512, 117.1201, "济南", "Jinan", ()),
    (37.4638, 121.4479, "烟台", "Yantai", ()),
    (37.5131, 122.1204, "威海", "Weihai", ()),
    (38.9140, 121.6147, "大连", "Dalian", ()),
    (41.8057, 123.4315, "沈阳", "Shenyang", ()),
    (43.8171, 125.3235, "长春", "Changchun", ()),
    (42.9056, 129.5089, "延吉", "Yanji", ("长白山",)),
    (45.8038, 126.5350, "哈尔滨", "Harbin", ("冰城",)),
    (37.8706, 112.5489, "太原", "Taiyuan", ()),
    (40.0768, 113.3001, "大同", "Datong", ()),
    (38.0428, 114.5149, "石家庄", "Shijiazhuang", ()),
    (39.9354, 119.6005, "秦皇岛", "Qinhuangdao", ("阿那亚", "北戴河")),
    (40.8426, 111.7492, "呼和浩特", "Hohhot", ()),
    (49.2122, 119.7657, "呼伦贝尔", "Hulunbuir", ("海拉尔",)),
    (36.0611, 103.8343, "兰州", "Lanzhou", ()),
    (40.1421, 94.6620, "敦煌", "Dunhuang", ()),
    (36.6171, 101.7782, "西宁", "Xining", ("青海湖",)),
    (38.4872, 106.2309, "银川", "Yinchuan", ()),
    (43.8256, 87.6168, "乌鲁木齐", "Urumqi", ()),
    (47.8449, 88.1413, "阿勒泰", "Altay", ("喀纳斯", "禾木")),
    (43.9169, 81.3241, "伊犁", "Ili", ("伊宁", "赛里木湖", "那拉提")),
    (39.4704, 75.9898, "喀什", "Kashgar", ()),
    (29.6525, 91.1721, "拉萨", "Lhasa", ()),
    (29.6491, 94.3615, "林芝", "Nyingchi", ()),
    (26.6470, 106.6302, "贵阳", "Guiyang", ()),
    (22.8170, 108.3665, "南宁", "Nanning", ()),
    (21.4811, 109.1199, "北海", "Beihai", ("涠洲岛",)),
    (23.0219, 113.7518, "东莞", "Dongguan", ()),
    (23.0215, 113.1214, "佛山", "Foshan", ()),
    (22.2710, 113.5767, "珠海", "Zhuhai", ()),
    (33.2635, 103.9186, "九寨沟", "Jiuzhaigou", ()),
    (30.0505, 101.9625, "康定", "Kangding", ("川西", "稻城")),
    (22.3193, 114.1694, "香港", "Hong Kong", ("hongkong", "hk")),
    (22.1987, 113.5439, "澳门", "Macau", ("macao",)),
    (25.0330, 121.5654, "台北", "Taipei", ()),
    (22.6273, 120.3014, "高雄", "Kaohsiung", ()),
    # Japan, Korea & SE Asia
    (35.6762, 139.6503, "东京", "Tokyo", ("新宿", "涩谷")),
    (35.4437, 139.6380, "横滨", "Yokohama", ()),
    (35.3192, 139.5467, "镰仓", "Kamakura", ()),
    (35.4912, 138.7685, "富士河口湖", "Fujikawaguchiko", ("富士山", "fuji")),
    (35.0116, 135.7681, "京都", "Kyoto", ()),
    (34.6937, 135.5023, "大阪", "Osaka", ()),
    (34.6851, 135.8048, "奈良", "Nara", ()),
    (34.6901, 135.1956, "神户", "Kobe", ()),
    (35.1815, 136.9066, "名古屋", "Nagoya", ()),
    (43.0618, 141.3545, "札幌", "Sapporo", ("北海道", "hokkaido")),
    (33.5902, 130.4017, "福冈", "Fukuoka", ()),
    (26.2124, 127.6809, "冲绳", "Okinawa", ("那霸", "naha")),
    (37.5665, 126.9780, "首尔", "Seoul", ()),
    (35.1796, 129.0756, "釜山", "Busan", ()),
    (33.4996, 126.5312, "济州岛", "Jeju", ()),
    (13.7563, 100.5018, "曼谷", "Bangkok", ()),
    (18.7883, 98.9853, "清迈", "Chiang Mai", ()),
    (7.8804, 98.3923, "普吉岛", "Phuket", ()),
    (1.3521, 103.8198, "新加坡", "Singapore", ()),
    (3.1390, 101.6869, "吉隆坡", "Kuala Lumpur", ()),
    (5.9804, 116.0735, "亚庇", "Kota Kinabalu", ("沙巴", "sabah")),
    (-8.4095, 115.1889, "巴厘岛", "Bali", ()),
    (21.0278, 105.8342, "河内", "Hanoi", ()),
    (10.8231, 106.6297, "胡志明市", "Ho Chi Minh City", ()),
    # Europe, Americas, Oceania & Middle East
    (48.8566, 2.3522, "巴黎", "Paris", ()),
    (51.5072, -0.1276, "伦敦", "London", ()),
    (55.9533, -3.1883, "爱丁堡", "Edinburgh", ()),
    (41.9028, 12.4964, "罗马", "Rome", ()),
    (45.4642, 9.1900, "米兰", "Milan", ()),
    (45.4408, 12.3155, "威尼斯", "Venice", ()),
    (43.7696, 11.2558, "佛罗伦萨", "Florence", ()),
    (41.3874, 2.1686, "巴塞罗那", "Barcelona", ()),
    (40.4168, -3.7038, "马德里", "Madrid", ()),
    (52.3676, 4.9041, "阿姆斯特丹", "Amsterdam", ()),
    (52.5200, 13.4050, "柏林", "Berlin", ()),
    (48.1351, 11.5820, "慕尼黑", "Munich", ()),
    (47.3769, 8.5417, "苏黎世", "Zurich", ()),
    (46.6863, 7.8632, "因特拉肯", "Interlaken", ("少女峰",)),
    (48.2082, 16.3738, "维也纳", "Vienna", ()),
    (50.0755, 14.4378, "布拉格", "Prague", ()),
    (64.1466, -21.9426, "雷克雅未克", "Reykjavik", ("冰岛", "iceland")),
    (41.0082, 28.9784, "伊斯坦布尔", "Istanbul", ()),
    (25.2048, 55.2708, "迪拜", "Dubai", ()),
    (40.7128, -74.0060, "纽约", "New York", ("nyc", "manhattan")),
    (37.7749, -122.4194, "旧金山", "San Francisco", ("sf",)),
    (34.0522, -118.2437, "洛杉矶", "Los Angeles", ("la",)),
    (47.6062, -122.3321, "西雅图", "Seattle", ()),
    (42.3601, -71.0589, "波士顿", "Boston", ()),
    (43.6532, -79.3832, "多伦多", "Toronto", ()),
    (49.2827, -123.1207, "温哥华", "Vancouver", ()),
    (-33.8688, 151.2093, "悉尼", "Sydney", ()),
    (-37.8136, 144.9631, "墨尔本", "Melbourne", ()),
    (-36.8485, 174.7633, "奥克兰", "Auckland", ()),
    (-45.0312, 168.6626, "皇后镇", "Queenstown", ()),
)

_CITY_LATS = np.radians(np.array([c[0] for c in OFFLINE_CITIES], dtype=np.float64))
_CITY_LONS = np.radians(np.array([c[1] for c in OFFLINE_CITIES], dtype=np.float64))
_EARTH_RADIUS_KM = 6371.0
MAX_MATCH_RADIUS_KM = 85.0


def _to_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    if isinstance(val, (int, float)):
        f = float(val)
        return f if math.isfinite(f) else None
    if hasattr(val, "numerator") and hasattr(val, "denominator"):
        den = float(val.denominator)
        if den == 0.0:
            return None
        f = float(val.numerator) / den
        return f if math.isfinite(f) else None
    if isinstance(val, (tuple, list)) and len(val) == 2:
        num, den = val
        den_f = float(den)
        if den_f == 0.0:
            return None
        f = float(num) / den_f
        return f if math.isfinite(f) else None
    try:
        f = float(val)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def dms_to_decimal(dms: Any, ref: Any = None) -> Optional[float]:
    """Convert EXIF GPS DMS tuple ((deg), (min), (sec)) + hemisphere ref to signed decimal."""
    if not isinstance(dms, (tuple, list)) or len(dms) < 3:
        return None
    deg = _to_float(dms[0])
    minutes = _to_float(dms[1])
    seconds = _to_float(dms[2])
    if deg is None or minutes is None or seconds is None:
        return None
    dec = abs(deg) + (minutes / 60.0) + (seconds / 3600.0)
    ref_str = ""
    if isinstance(ref, bytes):
        ref_str = ref.decode("ascii", "ignore").strip().upper()
    elif ref is not None:
        ref_str = str(ref).strip().upper()
    if ref_str.startswith(("S", "W")) or deg < 0:
        dec = -dec
    return dec


def validate_gps_pair(lat: Optional[float], lon: Optional[float]) -> Optional[tuple[float, float]]:
    if lat is None or lon is None:
        return None
    if not (math.isfinite(lat) and math.isfinite(lon)):
        return None
    if abs(lat) > 90.0 or abs(lon) > 180.0:
        return None
    # Null Island (0, 0) from uninitialized camera GPS modules
    if abs(lat) < 1e-4 and abs(lon) < 1e-4:
        return None
    return (round(lat, 6), round(lon, 6))


def parse_pil_exif_gps(exif: Any) -> Optional[tuple[float, float]]:
    """Extract (lat, lon) from a Pillow Image.Exif object if GPS IFD (0x8825) is present."""
    if not exif:
        return None
    gps_ifd: Optional[dict[int, Any]] = None
    if hasattr(exif, "get_ifd"):
        try:
            sub = exif.get_ifd(0x8825)
            if isinstance(sub, dict) and sub:
                gps_ifd = sub
        except Exception:
            gps_ifd = None
    if not gps_ifd:
        raw_gps = exif.get(0x8825)
        if isinstance(raw_gps, dict):
            gps_ifd = raw_gps
    if not gps_ifd:
        return None

    lat = dms_to_decimal(gps_ifd.get(2), gps_ifd.get(1))
    lon = dms_to_decimal(gps_ifd.get(4), gps_ifd.get(3))
    return validate_gps_pair(lat, lon)


def parse_tiff_gps_ifd(
    data: bytes, endian: str, gps_ifd_offset: int, base: int = 0
) -> Optional[tuple[float, float]]:
    """Parse TIFF GPS IFD (tag 0x8825) directly from raw bytes starting at base + gps_ifd_offset."""
    pos = base + gps_ifd_offset
    if pos < 0 or pos + 2 > len(data):
        return None
    n_entries = struct.unpack_from(endian + "H", data, pos)[0]
    pos += 2
    tags: dict[int, Any] = {}
    for _ in range(min(n_entries, 64)):
        if pos + 12 > len(data):
            break
        tag, typ, cnt, val_or_off = struct.unpack_from(endian + "HHII", data, pos)
        pos += 12
        if tag in (1, 3) and typ == 2:  # ASCII hemisphere ref ('N'/'S'/'E'/'W')
            raw_b = struct.pack(endian + "I", val_or_off)[: max(1, min(cnt, 4))]
            tags[tag] = raw_b.rstrip(b"\x00").decode("ascii", "ignore")
        elif tag in (2, 4) and typ == 5 and cnt == 3:  # 3 unsigned RATIONALs (24 bytes)
            r_off = base + val_or_off
            if 0 <= r_off and r_off + 24 <= len(data):
                nums = struct.unpack_from(endian + "IIIIII", data, r_off)
                tags[tag] = (
                    (nums[0], nums[1]),
                    (nums[2], nums[3]),
                    (nums[4], nums[5]),
                )
    lat = dms_to_decimal(tags.get(2), tags.get(1))
    lon = dms_to_decimal(tags.get(4), tags.get(3))
    return validate_gps_pair(lat, lon)


def resolve_offline_location(
    lat: Optional[float],
    lon: Optional[float],
    max_radius_km: float = MAX_MATCH_RADIUS_KM,
) -> tuple[str, str, str]:
    """Return (location_zh, location_en, search_tokens_str) for (lat, lon) strictly offline."""
    valid = validate_gps_pair(lat, lon)
    if valid is None:
        return ("", "", "")
    lat_v, lon_v = valid
    lat_r = math.radians(lat_v)
    lon_r = math.radians(lon_v)

    dlat = _CITY_LATS - lat_r
    dlon = _CITY_LONS - lon_r
    a = np.sin(dlat * 0.5) ** 2 + math.cos(lat_r) * np.cos(_CITY_LATS) * (np.sin(dlon * 0.5) ** 2)
    c = 2.0 * np.arcsin(np.minimum(1.0, np.sqrt(a)))
    dists = _EARTH_RADIUS_KM * c
    best_idx = int(np.argmin(dists))
    best_km = float(dists[best_idx])

    if best_km <= max_radius_km:
        _, _, zh, en, aliases = OFFLINE_CITIES[best_idx]
        tokens = " ".join((zh, en.lower(), *[a.lower() for a in aliases if a]))
        return (zh, en, tokens)

    # Fallback coordinate label when shot in remote wilderness / ocean outside city radius
    ns = "N" if lat_v >= 0 else "S"
    ew = "E" if lon_v >= 0 else "W"
    coord_lbl = f"{abs(lat_v):.2f}°{ns}, {abs(lon_v):.2f}°{ew}"
    return (coord_lbl, coord_lbl, "")
