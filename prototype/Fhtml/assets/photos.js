/**
 * Aperdex High-Fidelity Prototype — 100% Photo-Grounded Dataset
 *
 * Every single face avatar (`face_p0.jpg`..`face_p10.jpg`) is literally cropped via
 * macOS Apple Vision (`VNDetectFaceRectanglesRequest`) directly from the pixels of
 * `IMG_4081.jpg`..`IMG_4088.jpg`. Every file size, pixel dimension, and OCR text
 * string (`IMG_4089.jpg`, `IMG_4090.png`, `IMG_4091.png`) is extracted directly
 * from the staged files on disk (`VNRecognizeTextRequest`).
 */

const PHOTO_BASE = './assets/photos';
const AVATAR_BASE = './assets/avatars';

export const GALLERY_PHOTOS = [
  {
    index: 0,
    id: 'IMG_4081',
    filename: 'IMG_4081.JPG',
    src: `${PHOTO_BASE}/IMG_4081.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 235456,
    fileSizeLabel: '230 KB',
    objectPosition: '50% 34%',
    location: '中山北路咖啡',
    time: '2025-11-16 15:20',
    personIds: ['p0', 'p1', 'p2'],
    tags: ['咖啡', '拿铁', '下午茶', '朋友', '聚会', '室内', 'cafe', 'coffee'],
    ocrText: '',
    alt: '',
  },
  {
    index: 1,
    id: 'IMG_4082',
    filename: 'IMG_4082.JPG',
    src: `${PHOTO_BASE}/IMG_4082.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 235250,
    fileSizeLabel: '230 KB',
    objectPosition: '50% 35%',
    location: '鹅卵石海滩',
    time: '2025-11-12 16:05',
    personIds: ['p0', 'p1'],
    tags: ['海边', '海滩', '海岸', '旅行', '朋友', '合影', 'beach', 'sea'],
    ocrText: '',
    alt: '',
  },
  {
    index: 2,
    id: 'IMG_4083',
    filename: 'IMG_4083.JPG',
    src: `${PHOTO_BASE}/IMG_4083.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 271399,
    fileSizeLabel: '265 KB',
    objectPosition: '50% 38%',
    location: '威尼斯运河',
    time: '2025-10-28 17:12',
    personIds: ['p1', 'p3'],
    tags: ['运河', '欧洲', '旅行', '朋友', '水城', '桥', 'canal', 'travel'],
    ocrText: '',
    alt: '',
  },
  {
    index: 3,
    id: 'IMG_4084',
    filename: 'IMG_4084.JPG',
    src: `${PHOTO_BASE}/IMG_4084.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 208354,
    fileSizeLabel: '203 KB',
    objectPosition: '50% 36%',
    location: '家中茶桌',
    time: '2025-10-19 14:30',
    personIds: ['p6', 'p0', 'p5'],
    tags: ['家人', '家庭', '父母', '喝茶', '橘子', '团聚', 'family', 'tea'],
    ocrText: '',
    alt: '',
  },
  {
    index: 4,
    id: 'IMG_4085',
    filename: 'IMG_4085.JPG',
    src: `${PHOTO_BASE}/IMG_4085.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 235549,
    fileSizeLabel: '230 KB',
    objectPosition: '50% 38%',
    location: '阿尔卑斯雪山',
    time: '2025-10-12 11:40',
    personIds: ['p3', 'p4'],
    tags: ['雪山', '山脉', '徒步', '旅行', '风景', '合影', 'mountain', 'alpine'],
    ocrText: '',
    alt: '',
  },
  {
    index: 5,
    id: 'IMG_4086',
    filename: 'IMG_4086.JPG',
    src: `${PHOTO_BASE}/IMG_4086.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 220180,
    fileSizeLabel: '215 KB',
    objectPosition: '50% 34%',
    location: '夜色街区',
    time: '2025-10-08 21:15',
    personIds: ['p7', 'p8'],
    tags: ['夜景', '夜晚', '街头', '街道', '城市', '朋友', 'night', 'street'],
    ocrText: '',
    alt: '',
  },
  {
    index: 6,
    id: 'IMG_4087',
    filename: 'IMG_4087.JPG',
    src: `${PHOTO_BASE}/IMG_4087.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 341180,
    fileSizeLabel: '333 KB',
    objectPosition: '50% 38%',
    location: '公园草坪',
    time: '2025-10-06 16:42',
    personIds: ['p7', 'p9'],
    tags: ['小狗', '黑狗', '宠物', '公园', '草坪', '朋友', 'dog', 'puppy', 'park'],
    ocrText: '',
    alt: '',
  },
  {
    index: 7,
    id: 'IMG_4088',
    filename: 'IMG_4088.JPG',
    src: `${PHOTO_BASE}/IMG_4088.jpg`,
    width: 1024,
    height: 1024,
    dimensionsLabel: '1024×1024',
    fileBytes: 156342,
    fileSizeLabel: '153 KB',
    objectPosition: '50% 30%',
    location: '海滨公路',
    time: '2025-09-29 17:30',
    personIds: ['p10'],
    tags: ['海边', '海岸', '独照', '人像', 'coast', 'portrait'],
    ocrText: '',
    alt: '',
  },
  {
    index: 8,
    id: 'IMG_4089',
    filename: 'IMG_4089.JPG',
    src: `${PHOTO_BASE}/IMG_4089.jpg`,
    width: 1200,
    height: 800,
    dimensionsLabel: '1200×800',
    fileBytes: 121186,
    fileSizeLabel: '118 KB',
    objectPosition: '50% 50%',
    location: '书桌阅读',
    time: '2025-11-20 20:10',
    personIds: [],
    tags: ['阅读', '读书', '书桌', '电纸书', 'kindle', 'book', 'desk'],
    ocrText:
      'kindle in the way he moved. The courtesy he showed towards Miss Montag made a striking contrast with the way she had been treated by K. Nonetheless, Miss Montag did not seem to be cross with K.',
    alt: '',
  },
  {
    index: 9,
    id: 'IMG_4090',
    filename: 'IMG_4090.PNG',
    src: `${PHOTO_BASE}/IMG_4090.png`,
    width: 900,
    height: 1200,
    dimensionsLabel: '900×1200',
    fileBytes: 74467,
    fileSizeLabel: '73 KB',
    objectPosition: '50% 28%',
    location: '首都机场T2',
    time: '2025-11-18 14:25',
    personIds: [],
    tags: ['登机牌', '机票', '航班', '票据', '出行', '文档', 'MU5108'],
    ocrText:
      'BOARDING PASS 登机牌 航班号 Flight: MU 5108 MU5108 出发 PEK 北京首都T2 到达 SHA 上海虹桥T2 旅客 Passenger: LIN SHU 林舒 座位 Seat: 14A 登机口 Gate: B26 日期 Date: 2025-11-18 14:25 电子客票号 E-Ticket: 781-2394810294',
    alt: '',
  },
  {
    index: 10,
    id: 'IMG_4091',
    filename: 'IMG_4091.PNG',
    src: `${PHOTO_BASE}/IMG_4091.png`,
    width: 900,
    height: 1200,
    dimensionsLabel: '900×1200',
    fileBytes: 82533,
    fileSizeLabel: '81 KB',
    objectPosition: '50% 28%',
    location: '京都岚山旅馆',
    time: '2025-10-05 11:00',
    personIds: [],
    tags: ['发票', '住宿', '酒店', '报销', '票据', '文档', 'invoice'],
    ocrText:
      '增值税电子普通发票 住宿费 销售方：京都岚山温泉旅馆有限公司 项目名称：住宿服务 行政双床房2晚 入住日期：2025-10-03 退房：2025-10-05 金额：¥2,680.00 税率：6% 税额：¥160.80 价税合计：贰仟捌佰肆拾元捌角整 报销单号：EXP-2025-1008-8821',
    alt: '',
  },
  {
    index: 11,
    id: 'IMG_4092',
    filename: 'IMG_4092.JPG',
    src: `${PHOTO_BASE}/IMG_4092.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 286653,
    fileSizeLabel: '280 KB',
    objectPosition: '50% 42%',
    location: '安福路梧桐街',
    time: '2025-11-16 15:42',
    personIds: ['p0'],
    tags: ['阳光', '自拍', '单人', '暖阳', '日光', '光影', '太阳', '梧桐', '街拍', '秋日', '散步', 'sunlight', 'sun', 'selfie'],
    ocrText: '',
    alt: '',
  },
  {
    index: 12,
    id: 'IMG_4093',
    filename: 'IMG_4093.JPG',
    src: `${PHOTO_BASE}/IMG_4093.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 190124,
    fileSizeLabel: '186 KB',
    objectPosition: '50% 35%',
    location: '滨江大道日落',
    time: '2025-11-14 16:48',
    personIds: ['p0'],
    tags: ['阳光', '自拍', '单人', '日落', '夕阳', '黄昏', '暖阳', '江边', '光影', 'sunlight', 'sunset', 'golden hour', 'selfie'],
    ocrText: '',
    alt: '',
  },
  {
    index: 13,
    id: 'IMG_4094',
    filename: 'IMG_4094.JPG',
    src: `${PHOTO_BASE}/IMG_4094.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 220558,
    fileSizeLabel: '215 KB',
    objectPosition: '50% 28%',
    location: '窗边午后咖啡',
    time: '2025-11-11 14:15',
    personIds: ['p0'],
    tags: ['阳光', '自拍', '单人', '午后', '窗边', '百叶窗', '光影', '咖啡', '拿铁', '暖阳', 'sunlight', 'cafe', 'selfie'],
    ocrText: '',
    alt: '',
  },
  {
    index: 14,
    id: 'IMG_4095',
    filename: 'IMG_4095.JPG',
    src: `${PHOTO_BASE}/IMG_4095.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 290427,
    fileSizeLabel: '284 KB',
    objectPosition: '50% 38%',
    location: '复兴公园草坪',
    time: '2025-11-09 15:05',
    personIds: ['p0', 'p1'],
    tags: ['阳光', '暖阳', '公园', '草坪', '野餐', '朋友', '合影', '合照', '光影', 'sunlight', 'park'],
    ocrText: '',
    alt: '',
  },
  {
    index: 15,
    id: 'IMG_4096',
    filename: 'IMG_4096.JPG',
    src: `${PHOTO_BASE}/IMG_4096.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 302044,
    fileSizeLabel: '295 KB',
    objectPosition: '50% 42%',
    location: '植物园玻璃花房',
    time: '2025-11-06 11:25',
    personIds: ['p0'],
    tags: ['阳光', '自拍', '单人', '花房', '植物园', '绿植', '玻璃房', '光束', '暖阳', 'sunlight', 'greenhouse', 'selfie'],
    ocrText: '',
    alt: '',
  },
  {
    index: 16,
    id: 'IMG_4097',
    filename: 'IMG_4097.JPG',
    src: `${PHOTO_BASE}/IMG_4097.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 233162,
    fileSizeLabel: '228 KB',
    objectPosition: '50% 42%',
    location: '天台暖阳',
    time: '2025-11-03 16:30',
    personIds: ['p0'],
    tags: ['阳光', '自拍', '单人', '天台', '露台', '夕阳', '暖阳', '黄昏', '城市', 'sunlight', 'rooftop', 'selfie'],
    ocrText: '',
    alt: '',
  },
  {
    index: 17,
    id: 'IMG_4098',
    filename: 'IMG_4098.JPG',
    src: `${PHOTO_BASE}/IMG_4098.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 184798,
    fileSizeLabel: '180 KB',
    objectPosition: '50% 40%',
    location: '海滨木栈道',
    time: '2025-10-30 17:08',
    personIds: ['p0', 'p1', 'p2'],
    tags: ['阳光', '海边', '海岸', '木栈道', '日落', '夕阳', '朋友', '合影', '合照', 'sunlight', 'seaside'],
    ocrText: '',
    alt: '',
  },
  {
    index: 18,
    id: 'IMG_4099',
    filename: 'IMG_4099.JPG',
    src: `${PHOTO_BASE}/IMG_4099.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 200762,
    fileSizeLabel: '196 KB',
    objectPosition: '50% 38%',
    location: '老洋房窗台',
    time: '2025-10-26 10:18',
    personIds: ['p0'],
    tags: ['阳光', '自拍', '单人', '晨光', '早晨', '窗台', '窗户', '光影', '咖啡', '暖阳', 'sunlight', 'morning', 'selfie'],
    ocrText: '',
    alt: '',
  },
  {
    index: 19,
    id: 'IMG_4100',
    filename: 'IMG_4100.JPG',
    src: `${PHOTO_BASE}/IMG_4100.jpg`,
    width: 864,
    height: 1152,
    dimensionsLabel: '864×1152',
    fileBytes: 284347,
    fileSizeLabel: '278 KB',
    objectPosition: '50% 30%',
    location: '西岸滨水长椅',
    time: '2025-10-21 16:12',
    personIds: ['p0'],
    tags: ['阳光', '自拍', '单人', '暖阳', '长椅', '公园', '秋日', '读书', '光影', '湖畔', 'sunlight', 'autumn', 'selfie'],
    ocrText: '',
    alt: '',
  },
];

/**
 * 11 distinct real people cropped directly from `IMG_4081.jpg`..`IMG_4088.jpg`,
 * ordered in exact true co-occurrence orbital slot order (0..10) matching the
 * 11 Figma circles on `人物` (`30:1353`) & Welcome 7 (`186:1321`):
 *
 * - Slot 0 (center 71×71): p0 Woman A (3 photos: IMG_4081, IMG_4082, IMG_4084)
 * - Slot 1 (ring 1 main 48×48): p1 Man B (3 photos: IMG_4081, IMG_4082, IMG_4083)
 * - Slot 2 (ring 1 satellite 25×25, Welcome 7 "friend of friend" target): p2 Woman C (IMG_4081 w/ p0 & p1)
 * - Slot 3 (ring 2 main 52×52): p5 Mother F (IMG_4084 w/ p0 & p6)
 * - Slot 4 (ring 2 sat left 29×29): p6 Father G (IMG_4084 w/ p0 & p5)
 * - Slot 5 (ring 2 sat right 26×26): p3 Man D (IMG_4083 w/ p1, IMG_4085 w/ p4)
 * - Slot 6 (ring 3 top 67×67): p7 Woman H (IMG_4086 w/ p8, IMG_4087 w/ p9)
 * - Slot 7 (outer top-left 56×56, adjacent to p7): p8 Man I (IMG_4086 w/ p7)
 * - Slot 8 (outer top-right 50×50, adjacent to p7): p9 Man J (IMG_4087 w/ p7)
 * - Slot 9 (outer bottom-right 47×47, adjacent to p3): p4 Woman E (IMG_4085 w/ p3)
 * - Slot 10 (outer bottom-left 49×49, solo island): p10 Woman K (IMG_4088 solo)
 */
export const PEOPLE = [
  {
    id: 'p0',
    orbitalSlot: 0,
    mainNodeId: '96:215',
    welcomeNodeId: '186:1345',
    role: 'center',
    src: `${AVATAR_BASE}/face_p0.jpg`,
    sourcePhotoId: 'IMG_4082',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [0, 1, 3, 11, 12, 13, 14, 15, 16, 17, 18, 19],
    coOccursWith: ['p1', 'p2', 'p5', 'p6'],
    alt: '',
  },
  {
    id: 'p1',
    orbitalSlot: 1,
    mainNodeId: '96:217',
    welcomeNodeId: '186:1334',
    role: 'ring1-main',
    src: `${AVATAR_BASE}/face_p1.jpg`,
    sourcePhotoId: 'IMG_4082',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [0, 1, 2, 14, 17],
    coOccursWith: ['p0', 'p2', 'p3'],
    alt: '',
  },
  {
    id: 'p2',
    orbitalSlot: 2,
    mainNodeId: '96:220',
    welcomeNodeId: '186:1335',
    role: 'ring1-satellite',
    src: `${AVATAR_BASE}/face_p2.jpg`,
    sourcePhotoId: 'IMG_4081',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [0, 17],
    coOccursWith: ['p0', 'p1'],
    alt: '',
  },
  {
    id: 'p5',
    orbitalSlot: 3,
    mainNodeId: '96:219',
    welcomeNodeId: '186:1341',
    role: 'ring2-main',
    src: `${AVATAR_BASE}/face_p5.jpg`,
    sourcePhotoId: 'IMG_4084',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [3],
    coOccursWith: ['p0', 'p6'],
    alt: '',
  },
  {
    id: 'p6',
    orbitalSlot: 4,
    mainNodeId: '96:230',
    welcomeNodeId: '186:1342',
    role: 'ring2-satellite-left',
    src: `${AVATAR_BASE}/face_p6.jpg`,
    sourcePhotoId: 'IMG_4084',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [3],
    coOccursWith: ['p0', 'p5'],
    alt: '',
  },
  {
    id: 'p3',
    orbitalSlot: 5,
    mainNodeId: '96:231',
    welcomeNodeId: '186:1343',
    role: 'ring2-satellite-right',
    src: `${AVATAR_BASE}/face_p3.jpg`,
    sourcePhotoId: 'IMG_4083',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [2, 4],
    coOccursWith: ['p1', 'p4'],
    alt: '',
  },
  {
    id: 'p7',
    orbitalSlot: 6,
    mainNodeId: '96:222',
    welcomeNodeId: '186:1338',
    role: 'ring3-top',
    src: `${AVATAR_BASE}/face_p7.jpg`,
    sourcePhotoId: 'IMG_4087',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [5, 6],
    coOccursWith: ['p8', 'p9'],
    alt: '',
  },
  {
    id: 'p8',
    orbitalSlot: 7,
    mainNodeId: '96:229',
    welcomeNodeId: '186:1331',
    role: 'outer-top-left',
    src: `${AVATAR_BASE}/face_p8.jpg`,
    sourcePhotoId: 'IMG_4086',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [5],
    coOccursWith: ['p7'],
    alt: '',
  },
  {
    id: 'p9',
    orbitalSlot: 8,
    mainNodeId: '96:228',
    welcomeNodeId: '186:1330',
    role: 'outer-top-right',
    src: `${AVATAR_BASE}/face_p9.jpg`,
    sourcePhotoId: 'IMG_4087',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [6],
    coOccursWith: ['p7'],
    alt: '',
  },
  {
    id: 'p4',
    orbitalSlot: 9,
    mainNodeId: '96:227',
    welcomeNodeId: '186:1329',
    role: 'outer-bottom-right',
    src: `${AVATAR_BASE}/face_p4.jpg`,
    sourcePhotoId: 'IMG_4085',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [4],
    coOccursWith: ['p3'],
    alt: '',
  },
  {
    id: 'p10',
    orbitalSlot: 10,
    mainNodeId: '96:226',
    welcomeNodeId: '186:1328',
    role: 'outer-bottom-left',
    src: `${AVATAR_BASE}/face_p10.jpg`,
    sourcePhotoId: 'IMG_4088',
    width: 320,
    height: 320,
    objectPosition: 'center center',
    photoIndices: [7],
    coOccursWith: [],
    alt: '',
  },
];

const PEOPLE_BY_ID = Object.fromEntries(PEOPLE.map((p) => [p.id, p]));
const PEOPLE_BY_NODE_ID = Object.fromEntries([
  ...PEOPLE.map((p) => [p.mainNodeId, p]),
  ...PEOPLE.map((p) => [p.welcomeNodeId, p]),
]);

/* Top 6 most-frequent / featured real people for `搜索` (`29:751` & `186:966`) */
export const RECOMMENDED_PEOPLE = ['p0', 'p1', 'p3', 'p7', 'p2', 'p5'].map(
  (id) => PEOPLE_BY_ID[id]
);

/* Real photo subsets for `整理` (`30:1426` / `186:1235`) & `搜索` (`29:751` / `186:966`) cards */
export const ARCHIVE_COVERS = {
  organize: [
    {
      id: 'org-0',
      src: GALLERY_PHOTOS[0].src,
      width: GALLERY_PHOTOS[0].width,
      height: GALLERY_PHOTOS[0].height,
      objectPosition: '50% 36%',
      photoIndex: 0,
      photoIndices: [0, 1, 2],
      alt: '',
    },
    {
      id: 'org-1',
      src: GALLERY_PHOTOS[3].src,
      width: GALLERY_PHOTOS[3].width,
      height: GALLERY_PHOTOS[3].height,
      objectPosition: '50% 36%',
      photoIndex: 3,
      photoIndices: [3, 7],
      alt: '',
    },
    {
      id: 'org-2',
      src: GALLERY_PHOTOS[6].src,
      width: GALLERY_PHOTOS[6].width,
      height: GALLERY_PHOTOS[6].height,
      objectPosition: '50% 38%',
      photoIndex: 6,
      photoIndices: [4, 5, 6],
      alt: '',
    },
    {
      id: 'org-3',
      src: GALLERY_PHOTOS[9].src,
      width: GALLERY_PHOTOS[9].width,
      height: GALLERY_PHOTOS[9].height,
      objectPosition: '50% 25%',
      photoIndex: 9,
      photoIndices: [8, 9, 10],
      alt: '',
    },
  ],
  search: [
    {
      id: 'rec-0',
      src: GALLERY_PHOTOS[11].src,
      width: GALLERY_PHOTOS[11].width,
      height: GALLERY_PHOTOS[11].height,
      objectPosition: GALLERY_PHOTOS[11].objectPosition,
      photoIndex: 11,
      photoIndices: [11, 12, 13, 14, 15, 16, 17, 18, 19],
      alt: '',
    },
    {
      id: 'rec-1',
      src: GALLERY_PHOTOS[4].src,
      width: GALLERY_PHOTOS[4].width,
      height: GALLERY_PHOTOS[4].height,
      objectPosition: '50% 38%',
      photoIndex: 4,
      photoIndices: [4, 5, 6],
      alt: '',
    },
    {
      id: 'rec-2',
      src: GALLERY_PHOTOS[10].src,
      width: GALLERY_PHOTOS[10].width,
      height: GALLERY_PHOTOS[10].height,
      objectPosition: '50% 25%',
      photoIndex: 10,
      photoIndices: [8, 9, 10],
      alt: '',
    },
  ],
};

export const ALL_PHOTO_INDICES = GALLERY_PHOTOS.map((p) => p.index);

export function getPersonById(personId) {
  return PEOPLE_BY_ID[personId] || null;
}

export function getPersonByNodeId(nodeId) {
  return PEOPLE_BY_NODE_ID[nodeId] || null;
}

export function getPhotosForPerson(personId) {
  const pid = String(personId || '');
  return GALLERY_PHOTOS.filter((photo) => photo.personIds.includes(pid)).map(
    (photo) => photo.index
  );
}

export function getPeopleInPhoto(photoIndex) {
  const photo = getPhotoAt(photoIndex);
  if (!photo || !Array.isArray(photo.personIds)) return [];
  return photo.personIds.map((pid) => PEOPLE_BY_ID[pid]).filter(Boolean);
}

export function searchPhotos({ query = '', personIds = [] } = {}) {
  const pidList = Array.isArray(personIds)
    ? personIds
    : personIds instanceof Set
      ? Array.from(personIds)
      : [];
  const cleanQuery = String(query || '').trim().toLowerCase();
  const tokens = cleanQuery ? cleanQuery.split(/\s+/).filter(Boolean) : [];

  return GALLERY_PHOTOS.filter((photo) => {
    if (pidList.length > 0) {
      for (const pid of pidList) {
        if (!photo.personIds.includes(pid)) {
          return false;
        }
      }
    }
    if (tokens.length > 0) {
      const haystack = [
        photo.filename,
        photo.location,
        photo.time,
        ...(photo.tags || []),
        photo.ocrText || '',
      ]
        .join(' ')
        .toLowerCase();
      const compactHaystack = haystack.replace(/\s+/g, '');
      for (const tok of tokens) {
        const compactTok = tok.replace(/\s+/g, '');
        if (!haystack.includes(tok) && !compactHaystack.includes(compactTok)) {
          return false;
        }
      }
    }
    return true;
  }).map((photo) => photo.index);
}

export function getPhotoAt(index = 0) {
  const len = GALLERY_PHOTOS.length;
  const safeIdx = (((Number(index) || 0) % len) + len) % len;
  return GALLERY_PHOTOS[safeIdx];
}

export function getAvatarAt(index = 0) {
  const len = PEOPLE.length;
  const safeIdx = (((Number(index) || 0) % len) + len) % len;
  return PEOPLE[safeIdx];
}

/* Backwards-compatible aliases */
export const SAMPLE_PHOTOS = GALLERY_PHOTOS;
export const AVATAR_PHOTOS = PEOPLE;

/* ==========================================================================
   Real-Time Inline Keyword Extraction (`我在阳光下的自拍` -> [我]在[阳光]下的[自拍])
   ========================================================================== */

const SELF_TERMS = new Set(['我', '自己', '本人']);

const KEYWORD_LEXICON = [
  // Multi-char & compound photo terms (longest-match-first)
  { term: '玻璃花房', kind: 'keyword' },
  { term: '安福路', kind: 'keyword' },
  { term: '中山北路', kind: 'keyword' },
  { term: '滨江大道', kind: 'keyword' },
  { term: '复兴公园', kind: 'keyword' },
  { term: '老洋房', kind: 'keyword' },
  { term: '木栈道', kind: 'keyword' },
  { term: '下午茶', kind: 'keyword' },
  { term: '咖啡馆', kind: 'keyword' },
  { term: '植物园', kind: 'keyword' },
  { term: '百叶窗', kind: 'keyword' },
  { term: '登机牌', kind: 'keyword' },
  { term: '朋友们', kind: 'person' },
  { term: '自己', kind: 'self' },
  { term: '本人', kind: 'self' },
  { term: '阳光', kind: 'keyword' },
  { term: '自拍', kind: 'keyword' },
  { term: '暖阳', kind: 'keyword' },
  { term: '日光', kind: 'keyword' },
  { term: '日落', kind: 'keyword' },
  { term: '夕阳', kind: 'keyword' },
  { term: '黄昏', kind: 'keyword' },
  { term: '晨光', kind: 'keyword' },
  { term: '光影', kind: 'keyword' },
  { term: '太阳', kind: 'keyword' },
  { term: '午后', kind: 'keyword' },
  { term: '合影', kind: 'keyword' },
  { term: '合照', kind: 'keyword' },
  { term: '独照', kind: 'keyword' },
  { term: '单人', kind: 'keyword' },
  { term: '人像', kind: 'keyword' },
  { term: '街拍', kind: 'keyword' },
  { term: '咖啡', kind: 'keyword' },
  { term: '拿铁', kind: 'keyword' },
  { term: '海边', kind: 'keyword' },
  { term: '海滩', kind: 'keyword' },
  { term: '海岸', kind: 'keyword' },
  { term: '运河', kind: 'keyword' },
  { term: '雪山', kind: 'keyword' },
  { term: '公园', kind: 'keyword' },
  { term: '草坪', kind: 'keyword' },
  { term: '野餐', kind: 'keyword' },
  { term: '花房', kind: 'keyword' },
  { term: '绿植', kind: 'keyword' },
  { term: '天台', kind: 'keyword' },
  { term: '露台', kind: 'keyword' },
  { term: '窗台', kind: 'keyword' },
  { term: '窗边', kind: 'keyword' },
  { term: '梧桐', kind: 'keyword' },
  { term: '长椅', kind: 'keyword' },
  { term: '秋日', kind: 'keyword' },
  { term: '夜景', kind: 'keyword' },
  { term: '夜晚', kind: 'keyword' },
  { term: '街头', kind: 'keyword' },
  { term: '小狗', kind: 'keyword' },
  { term: '黑狗', kind: 'keyword' },
  { term: '宠物', kind: 'keyword' },
  { term: '旅行', kind: 'keyword' },
  { term: '徒步', kind: 'keyword' },
  { term: '散步', kind: 'keyword' },
  { term: '喝茶', kind: 'keyword' },
  { term: '读书', kind: 'keyword' },
  { term: '阅读', kind: 'keyword' },
  { term: '书桌', kind: 'keyword' },
  { term: '聚会', kind: 'keyword' },
  { term: '机票', kind: 'keyword' },
  { term: '航班', kind: 'keyword' },
  { term: '发票', kind: 'keyword' },
  { term: '酒店', kind: 'keyword' },
  { term: '住宿', kind: 'keyword' },
  { term: '朋友', kind: 'person' },
  { term: '好友', kind: 'person' },
  { term: '家人', kind: 'person' },
  { term: '父母', kind: 'person' },
  { term: '爸妈', kind: 'person' },
  { term: '我', kind: 'self' },
  { term: 'MU5108', kind: 'keyword' },
  { term: 'kindle', kind: 'keyword' },
  { term: 'sunlight', kind: 'keyword' },
  { term: 'selfie', kind: 'keyword' },
  { term: 'sunset', kind: 'keyword' },
  { term: 'beach', kind: 'keyword' },
  { term: 'cafe', kind: 'keyword' },
  { term: 'coffee', kind: 'keyword' },
  { term: 'park', kind: 'keyword' },
  { term: 'dog', kind: 'keyword' },
  { term: 'puppy', kind: 'keyword' },
  { term: 'invoice', kind: 'keyword' },
].sort((a, b) => b.term.length - a.term.length);

/**
 * Splits `rawText` into an exact lossless sequence of plain text spans and
 * extracted rectangular keyword pills (`isPill: true`) so an inline mirror layer
 * stays 0.00px aligned with a native `<input>`.
 */
export function tokenizeSearchQuery(rawText = '') {
  const src = String(rawText || '');
  if (!src) return [];
  const lower = src.toLowerCase();
  const segments = [];
  let i = 0;

  const pushPlain = (ch) => {
    const prev = segments[segments.length - 1];
    if (prev && !prev.isPill) {
      prev.text += ch;
    } else {
      segments.push({ text: ch, isPill: false, kind: 'plain', start: i });
    }
  };

  while (i < src.length) {
    let matched = null;
    for (const entry of KEYWORD_LEXICON) {
      const tLower = entry.term.toLowerCase();
      if (lower.startsWith(tLower, i)) {
        const isAscii = /^[a-z0-9]+$/i.test(entry.term);
        if (isAscii) {
          const prevCh = i > 0 ? src[i - 1] : '';
          const nextCh = i + entry.term.length < src.length ? src[i + entry.term.length] : '';
          if (/[a-z0-9]/i.test(prevCh) || /[a-z0-9]/i.test(nextCh)) {
            continue;
          }
        }
        matched = entry;
        break;
      }
    }

    if (matched) {
      const slice = src.slice(i, i + matched.term.length);
      segments.push({
        text: slice,
        isPill: true,
        kind: matched.kind,
        start: i,
      });
      i += matched.term.length;
    } else {
      pushPlain(src[i]);
      i += 1;
    }
  }

  return segments;
}

export function parseSearchIntent(rawText = '') {
  const segments = tokenizeSearchQuery(rawText);
  const pills = segments.filter((s) => s.isPill);
  const hasSelf = pills.some((s) => s.kind === 'self' || SELF_TERMS.has(s.text));
  const keywords = pills
    .filter((s) => s.kind !== 'self' && !SELF_TERMS.has(s.text))
    .map((s) => s.text);
  const inferredPersonIds = hasSelf ? ['p0'] : [];
  return {
    segments,
    pills,
    hasSelf,
    inferredPersonIds,
    keywords,
    pillSummary: keywords.join(' '),
  };
}

export const PHOTOS = {
  gallery: GALLERY_PHOTOS,
  sample: GALLERY_PHOTOS,
  people: PEOPLE,
  recommendedPeople: RECOMMENDED_PEOPLE,
  avatars: PEOPLE,
  archives: ARCHIVE_COVERS,
  allIndices: ALL_PHOTO_INDICES,
  GALLERY_PHOTOS,
  SAMPLE_PHOTOS,
  PEOPLE,
  RECOMMENDED_PEOPLE,
  AVATAR_PHOTOS,
  ARCHIVE_COVERS,
  ALL_PHOTO_INDICES,
  getPhotoAt,
  getAvatarAt,
  getPersonById,
  getPersonByNodeId,
  getPhotosForPerson,
  getPeopleInPhoto,
  searchPhotos,
  tokenizeSearchQuery,
  parseSearchIntent,
};

export default PHOTOS;
