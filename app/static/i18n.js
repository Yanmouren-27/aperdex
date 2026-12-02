(() => {
  const PHOTO_CHIPS = {
    zh: ["城市街景", "夜晚灯光", "海边日落", "舞台演出", "人物合影", "建筑天空", "美食餐饮", "自然风光"],
    en: ["city street", "night lights", "beach sunset", "stage show", "group photo", "architecture sky", "food dining", "nature landscape"],
  };
  const VIDEO_CHIPS = {
    zh: ["城市街景", "夜晚灯光", "海边日落", "高空航拍", "舞台演出", "建筑街道", "人物合影", "自然风光"],
    en: ["city street", "night lights", "beach sunset", "aerial view", "stage show", "street scene", "group photo", "nature landscape"],
  };

  const DICT = {
    zh: {
      pageTitle: "Aperdex · 本地照片检索",
      btnAddFolder: "添加文件夹",
      btnReindex: "更新索引",
      btnPacks: "能力包",
      btnLangLabel: "EN",
      tabPhotos: "照片",
      tabPeople: "人物面孔",
      tabVideos: "视频画面",
      tabSimilar: "相似分组",
      tabFlaws: "瑕疵筛查",
      searchBtn: "搜索",
      searchPlaceholderPhoto: "输入你想找的画面内容，例如：城市街景、夜晚灯光、海边日落、人物合影…",
      searchPlaceholderVideo: "输入你想找的视频片段画面，例如：城市街景、夜晚灯光、海边日落…",
      searchPlaceholderPerson: "在这个人物的照片里搜画面，例如：舞台、海边、合照…",
      btnFoldSimilar: "折叠相似",
      btnFilterFavs: "收藏",
      btnSelectMode: "多选",
      btnSelectModeExit: "完成多选",
      btnShuffle: "随机逛逛",
      btnAspectNatural: "原图比例",
      btnAspectSquare: "方格",
      btnDensityComfortable: "大图",
      btnDensityCompact: "紧凑",
      btnSelectAll: "全选当前",
      btnClearSelection: "取消选择",
      btnBatchFav: "收藏",
      btnBatchUnfav: "取消收藏",
      btnBatchTag: "打标签",
      btnBatchExport: "批量导出",
      btnBatchTrash: "移入回收站",
      batchTagPlaceholder: "输入标签，回车或点右侧…",
      btnLbFavoriteOff: "☆ 收藏照片",
      btnLbFavoriteOn: "★ 已收藏",
      lbTagsLabel: "自定义标签",
      lbTagPlaceholder: "输入标签按回车添加…",
      btnLbSimilar: "查找相似画面",
      btnLbDismissFlaw: "忽略此提醒",
      btnLbReveal: "打开所在文件夹",
      btnLbCopyPath: "复制文件路径",
      btnLbTrash: "移入系统回收站",
      packsTitle: "本地能力包与自动监听",
      packsDesc: "核心模型首次安装后即可完全离线运行；可选能力包随时按需下载或卸载。",
      autoWatchTitle: "后台自动监听文件夹变化",
      autoWatchDesc: "新增或改动照片后自动在后台增量整理，无需每次手动点更新索引。",
      btnClose: "关闭",
      packRequired: "必需",
      packOptional: "可选",
      packInstalled: "已就绪",
      packInstall: "下载安装",
      packDownloading: "下载中",
      packRemove: "卸载省空间",
      graphBtnAll: "全部",
      graphFit: "适应画布",
      flawHint: "仅作画质参考，点击“忽略”即可不再提示，绝不会删除本地原片。",
      trashConfirmTitle: "确认将 {n} 个原文件移入系统回收站？",
      trashConfirmDesc: "文件会进入系统回收站（可在回收站恢复），并同步从本地检索库移除。",
      trashConfirmOk: "移入回收站",
      cancel: "取消",
    },
    en: {
      pageTitle: "Aperdex · Offline Photo Search",
      btnAddFolder: "Add Folder",
      btnReindex: "Sync Index",
      btnPacks: "Packs",
      btnLangLabel: "中文",
      tabPhotos: "Photos",
      tabPeople: "People",
      tabVideos: "Videos",
      tabSimilar: "Similar Groups",
      tabFlaws: "Quality Check",
      searchBtn: "Search",
      searchPlaceholderPhoto: "Describe any photo or text inside images, e.g. beach sunset, night lights, receipt…",
      searchPlaceholderVideo: "Describe a video moment, e.g. city street, stage show, sunset…",
      searchPlaceholderPerson: "Search within this person's photos…",
      btnFoldSimilar: "Fold Similar",
      btnFilterFavs: "Favorites",
      btnSelectMode: "Select",
      btnSelectModeExit: "Done",
      btnShuffle: "Shuffle",
      btnAspectNatural: "Original",
      btnAspectSquare: "Square",
      btnDensityComfortable: "Large",
      btnDensityCompact: "Compact",
      btnSelectAll: "Select All",
      btnClearSelection: "Clear",
      btnBatchFav: "Favorite",
      btnBatchUnfav: "Unfavorite",
      btnBatchTag: "Add Tag",
      btnBatchExport: "Export",
      btnBatchTrash: "Move to Trash",
      batchTagPlaceholder: "Tag name…",
      btnLbFavoriteOff: "☆ Favorite",
      btnLbFavoriteOn: "★ Favorited",
      lbTagsLabel: "Custom Tags",
      lbTagPlaceholder: "Add tag and press Enter…",
      btnLbSimilar: "Find Similar",
      btnLbDismissFlaw: "Ignore Warning",
      btnLbReveal: "Show in Folder",
      btnLbCopyPath: "Copy Path",
      btnLbTrash: "Move to Trash",
      packsTitle: "Capability Packs & Auto-Sync",
      packsDesc: "Everything runs locally after download. Optional packs can be added or removed anytime.",
      autoWatchTitle: "Watch Folders Automatically",
      autoWatchDesc: "Silently sync new or changed photos in the background without clicking Sync.",
      btnClose: "Close",
      packRequired: "Required",
      packOptional: "Optional",
      packInstalled: "Ready",
      packInstall: "Download",
      packDownloading: "Downloading",
      packRemove: "Uninstall",
      graphBtnAll: "All",
      graphFit: "Fit Canvas",
      flawHint: "Reference only. Clicking Ignore hides the notice and never touches originals.",
      trashConfirmTitle: "Move {n} file(s) to OS Trash / Recycle Bin?",
      trashConfirmDesc: "Files go to your system Trash so they stay recoverable, and are pruned from the index.",
      trashConfirmOk: "Move to Trash",
      cancel: "Cancel",
    },
  };

  let curLang = localStorage.getItem("aperdex.lang") === "en" ? "en" : "zh";

  function t(key, vars = {}) {
    const pack = DICT[curLang] || DICT.zh;
    let str = pack[key] || DICT.zh[key] || key;
    for (const [k, v] of Object.entries(vars)) {
      str = str.replaceAll(`{${k}}`, String(v));
    }
    return str;
  }

  function applyDom() {
    document.documentElement.lang = curLang === "en" ? "en" : "zh-CN";
    document.title = t("pageTitle");
    document.querySelectorAll("[data-i18n]").forEach((node) => {
      const k = node.getAttribute("data-i18n");
      if (k) node.textContent = t(k);
    });
    document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => {
      const k = node.getAttribute("data-i18n-placeholder");
      if (k) node.setAttribute("placeholder", t(k));
    });
  }

  window.AperdexI18n = {
    PHOTO_CHIPS,
    VIDEO_CHIPS,
    getLang: () => curLang,
    setLang: (next) => {
      curLang = next === "en" ? "en" : "zh";
      localStorage.setItem("aperdex.lang", curLang);
      applyDom();
      return curLang;
    },
    toggleLang: () => {
      return window.AperdexI18n.setLang(curLang === "zh" ? "en" : "zh");
    },
    t,
    applyDom,
  };
})();
