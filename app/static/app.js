(() => {
  const PHOTO_CHIPS = [
    "城市街景",
    "夜晚灯光",
    "海边日落",
    "舞台演出",
    "人物合影",
    "建筑天空",
    "美食餐饮",
    "自然风光",
  ];
  const VIDEO_CHIPS = [
    "城市街景",
    "夜晚灯光",
    "海边日落",
    "高空航拍",
    "舞台演出",
    "建筑街道",
    "人物合影",
    "自然风光",
  ];

  const desktopBridge = window.aperdexDesktop || null;
  const i18n = window.AperdexI18n || {
    PHOTO_CHIPS: { zh: PHOTO_CHIPS, en: PHOTO_CHIPS },
    VIDEO_CHIPS: { zh: VIDEO_CHIPS, en: VIDEO_CHIPS },
    getLang: () => "zh",
    toggleLang: () => "zh",
    t: (k) => k,
    applyDom: () => {},
  };

  const state = {
    tab: "photos",
    visibleNavTabs: ["photos", "people", "screenshots", "collections", "cleanup"],
    mediaScope: "all",
    cleanupSubView: "similar",
    activeCollectionId: null,
    collectionsCache: [],
    searchPerson: null,
    videoMatchesCount: 0,
    query: "",
    folder: "",
    mode: "latest",
    similarId: null,
    personId: null,
    personInfo: null,
    peopleSubView: "list",
    similarPeopleOpen: false,
    similarPeopleTotal: 0,
    peopleCache: [],
    showLowConfidencePeople: false,
    showLowConfidenceSearch: false,
    lowConfidenceSearchCount: 0,
    lowConfidenceItems: [],
    lowConfidenceOffset: 0,
    lowConfidenceHasMore: false,
    lowConfidenceError: false,
    highConfidenceCount: 0,
    lowConfidenceVideoMode: false,
    lowConfidenceEndpoint: "",
    lowConfidenceLoading: false,
    coPair: null,
    flawKind: "all",
    aspect: localStorage.getItem("photoAspect") || "natural",
    density: localStorage.getItem("photoDensity") || "comfortable",
    foldSimilar: localStorage.getItem("aperdex.foldSimilar") === "1",
    favoritesOnly: false,
    activeTag: "",
    tagsCache: [],
    activeLocation: "",
    locationsCache: [],
    orientation: "",
    fileKind: "",
    timeRange: "",
    activeYm: "",
    cullFilter: "",
    activeColor: "",
    filtersOpen: false,
    timelineMonths: [],
    rejectedSummary: { count: 0, total_bytes: 0 },
    indexPaused: false,
    indexLowPower: false,
    totalFavorites: 0,
    selectMode: false,
    selectedPhotoIds: [],
    packsCache: [],
    autoWatchEnabled: true,
    onboardingPrompted: false,
    items: [],
    similarGroups: [],
    lightboxIndex: -1,
    lightboxActivePhoto: null,
    graphRawData: null,
    graphMinShared: null,
    graphFolder: "",
    graphFocusPersonId: 0,
    graphMaxNodes: 20,
    graphView: { tx: 0, ty: 0, scale: 1 },
    graphController: null,
    foldersCache: [],
    totals: {
      photos: 0,
      people: 0,
      videos: 0,
      screenshots: 0,
      collections: 0,
      similarGroups: 0,
      flaws: 0,
    },
    devices: [],
    devicePref: "auto",
    switchingDevice: false,
    pagination: {
      offset: 0,
      limit: 60,
      hasMore: false,
      loading: false,
      totalInScope: 0,
    },
  };

  const DEFAULT_NAV_TABS = ["photos", "people", "screenshots", "collections", "cleanup"];
  const NAV_TAB_CATALOG = [
    { id: "photos", i18nKey: "tabPhotos", countKey: "photos", locked: true },
    { id: "people", i18nKey: "tabPeople", countKey: "people" },
    { id: "screenshots", i18nKey: "tabScreenshots", countKey: "screenshots" },
    { id: "collections", i18nKey: "tabCollections", countKey: "collections" },
    { id: "cleanup", i18nKey: "tabCleanup", countKey: "cleanup" },
    { divider: true },
    { id: "videos", i18nKey: "tabVideosShort", countKey: "videos" },
    { id: "similar", i18nKey: "tabSimilar", countKey: "similarGroups" },
    { id: "flaws", i18nKey: "tabFlaws", countKey: "flaws" },
  ];
  const VALID_NAV_TAB_IDS = new Set(NAV_TAB_CATALOG.filter((x) => x.id).map((x) => x.id));

  function loadSavedNavTabs() {
    try {
      const raw = JSON.parse(localStorage.getItem("aperdex.navTabs") || "null");
      if (Array.isArray(raw)) {
        const cleaned = raw.filter((id) => VALID_NAV_TAB_IDS.has(id));
        if (!cleaned.includes("photos")) cleaned.unshift("photos");
        return Array.from(new Set(cleaned));
      }
    } catch {
      // Fall back to default tabs.
    }
    return [...DEFAULT_NAV_TABS];
  }

  function isVideoMode() {
    return state.tab === "videos" || (state.tab === "photos" && state.mediaScope === "videos");
  }

  function isSimilarGroupsMode() {
    return (
      state.tab === "similar" || (state.tab === "cleanup" && state.cleanupSubView === "similar")
    );
  }

  function isFlawsMode() {
    return state.tab === "flaws" || (state.tab === "cleanup" && state.cleanupSubView === "flaws");
  }

  function isCollectionsOverview() {
    return state.tab === "collections" && !state.activeCollectionId;
  }

  function isPhotoSearchableView() {
    return (
      (state.tab === "photos" && state.mediaScope !== "videos") ||
      state.tab === "screenshots" ||
      (state.tab === "collections" && Boolean(state.activeCollectionId))
    );
  }

  function getActiveCollection() {
    if (!state.activeCollectionId) return null;
    return (state.collectionsCache || []).find((c) => c.id === state.activeCollectionId) || null;
  }

  let activeLoadToken = 0;
  let confirmCallback = null;
  let viewFailure = null;
  let indexRevision = null;
  let indexBusy = false;
  let indexRequestPending = false;
  let indexRequestVersion = 0;
  let indexRefreshPending = false;
  let statusPollPending = false;
  let packsReturnFocus = null;

  const el = {
    deviceMenuWrap: document.getElementById("deviceMenuWrap"),
    npuPill: document.getElementById("npuPill"),
    npuDot: document.getElementById("npuDot"),
    npuSummary: document.getElementById("npuSummary"),
    deviceDropdown: document.getElementById("deviceDropdown"),
    btnBenchmark: document.getElementById("btnBenchmark"),
    benchmarkBar: document.getElementById("benchmarkBar"),
    benchmarkLabel: document.getElementById("benchmarkLabel"),
    btnAddFolder: document.getElementById("btnAddFolder"),
    btnReindex: document.getElementById("btnReindex"),
    btnPacks: document.getElementById("btnPacks"),
    btnLang: document.getElementById("btnLang"),
    btnTheme: document.getElementById("btnTheme"),
    themeIconSun: document.getElementById("themeIconSun"),
    themeIconMoon: document.getElementById("themeIconMoon"),
    indexBanner: document.getElementById("indexBanner"),
    indexText: document.getElementById("indexText"),
    indexFill: document.getElementById("indexFill"),
    modeNav: document.getElementById("modeNav"),
    btnPrivacy: document.getElementById("btnPrivacy"),
    privacyModal: document.getElementById("privacyModal"),
    btnClosePrivacy: document.getElementById("btnClosePrivacy"),
    privacyModeVal: document.getElementById("privacyModeVal"),
    privacyDataDirVal: document.getElementById("privacyDataDirVal"),
    privacyDbSizeVal: document.getElementById("privacyDbSizeVal"),
    privacyFacesVal: document.getElementById("privacyFacesVal"),
    btnClearFaces: document.getElementById("btnClearFaces"),
    tabCountPhotos: document.getElementById("tabCountPhotos"),
    tabCountPeople: document.getElementById("tabCountPeople"),
    tabCountScreenshots: document.getElementById("tabCountScreenshots"),
    tabCountCollections: document.getElementById("tabCountCollections"),
    tabCountCleanup: document.getElementById("tabCountCleanup"),
    tabCountVideosNav: document.getElementById("tabCountVideosNav"),
    tabCountSimilarNav: document.getElementById("tabCountSimilarNav"),
    tabCountFlawsNav: document.getElementById("tabCountFlawsNav"),
    navCustomizeWrap: document.getElementById("navCustomizeWrap"),
    btnCustomizeNav: document.getElementById("btnCustomizeNav"),
    navCustomizeMenu: document.getElementById("navCustomizeMenu"),
    navCustomizeList: document.getElementById("navCustomizeList"),
    btnResetNavTabs: document.getElementById("btnResetNavTabs"),
    tabCountVideos: document.getElementById("tabCountVideos"),
    tabCountSimilar: document.getElementById("tabCountSimilar"),
    tabCountFlaws: document.getElementById("tabCountFlaws"),
    searchHero: document.getElementById("searchHero"),
    searchForm: document.getElementById("searchForm"),
    searchInput: document.getElementById("searchInput"),
    searchPersonChip: document.getElementById("searchPersonChip"),
    searchPersonAvatar: document.getElementById("searchPersonAvatar"),
    searchPersonName: document.getElementById("searchPersonName"),
    btnClearSearchPerson: document.getElementById("btnClearSearchPerson"),
    searchPopover: document.getElementById("searchPopover"),
    searchPeopleRow: document.getElementById("searchPeopleRow"),
    searchVideoHint: document.getElementById("searchVideoHint"),
    searchVideoHintText: document.getElementById("searchVideoHintText"),
    btnViewVideoMatches: document.getElementById("btnViewVideoMatches"),
    shortcutHint: document.getElementById("shortcutHint"),
    btnClearSearch: document.getElementById("btnClearSearch"),
    quickChips: document.getElementById("quickChips"),
    collectionBar: document.getElementById("collectionBar"),
    collectionRenameInput: document.getElementById("collectionRenameInput"),
    btnSaveCollectionName: document.getElementById("btnSaveCollectionName"),
    collectionBarSub: document.getElementById("collectionBarSub"),
    btnDeleteCollection: document.getElementById("btnDeleteCollection"),
    btnExitCollection: document.getElementById("btnExitCollection"),
    cleanupToolbar: document.getElementById("cleanupToolbar"),
    btnCleanupSimilar: document.getElementById("btnCleanupSimilar"),
    btnCleanupFlaws: document.getElementById("btnCleanupFlaws"),
    collectionsToolbar: document.getElementById("collectionsToolbar"),
    btnNewCollection: document.getElementById("btnNewCollection"),
    collectionsGrid: document.getElementById("collectionsGrid"),
    ocrPackBanner: document.getElementById("ocrPackBanner"),
    btnOpenOcrPack: document.getElementById("btnOpenOcrPack"),
    mediaScopeGroup: document.getElementById("mediaScopeGroup"),
    btnScopeAll: document.getElementById("btnScopeAll"),
    btnScopePhotos: document.getElementById("btnScopePhotos"),
    btnScopeVideos: document.getElementById("btnScopeVideos"),
    btnSaveAsCollection: document.getElementById("btnSaveAsCollection"),
    btnBatchCollection: document.getElementById("btnBatchCollection"),
    btnBatchRemoveFromCollection: document.getElementById("btnBatchRemoveFromCollection"),
    lbOcrBlock: document.getElementById("lbOcrBlock"),
    lbOcrText: document.getElementById("lbOcrText"),
    btnLbCopyOcr: document.getElementById("btnLbCopyOcr"),
    btnLbCollection: document.getElementById("btnLbCollection"),
    collectionPickerModal: document.getElementById("collectionPickerModal"),
    collectionPickerTitle: document.getElementById("collectionPickerTitle"),
    collectionPickerSub: document.getElementById("collectionPickerSub"),
    btnCloseCollectionPicker: document.getElementById("btnCloseCollectionPicker"),
    newCollectionNameInput: document.getElementById("newCollectionNameInput"),
    btnCreateCollectionConfirm: document.getElementById("btnCreateCollectionConfirm"),
    collectionPickerList: document.getElementById("collectionPickerList"),
    similarBar: document.getElementById("similarBar"),
    similarAnchorThumb: document.getElementById("similarAnchorThumb"),
    similarTitle: document.getElementById("similarTitle"),
    btnExitSimilar: document.getElementById("btnExitSimilar"),
    personBar: document.getElementById("personBar"),
    personBarAvatar: document.getElementById("personBarAvatar"),
    personRenameInput: document.getElementById("personRenameInput"),
    btnSavePersonName: document.getElementById("btnSavePersonName"),
    personBarSub: document.getElementById("personBarSub"),
    btnExitPerson: document.getElementById("btnExitPerson"),
    coPhotoBar: document.getElementById("coPhotoBar"),
    coAvatarA: document.getElementById("coAvatarA"),
    coAvatarB: document.getElementById("coAvatarB"),
    coPhotoTitle: document.getElementById("coPhotoTitle"),
    coPhotoSub: document.getElementById("coPhotoSub"),
    btnExitCoPhotos: document.getElementById("btnExitCoPhotos"),
    peopleToolbar: document.getElementById("peopleToolbar"),
    btnPeopleListView: document.getElementById("btnPeopleListView"),
    btnPeopleGraphView: document.getElementById("btnPeopleGraphView"),
    btnToggleSimilarPeople: document.getElementById("btnToggleSimilarPeople"),
    similarPeopleCount: document.getElementById("similarPeopleCount"),
    similarPeopleWrap: document.getElementById("similarPeopleWrap"),
    similarPeopleList: document.getElementById("similarPeopleList"),
    peopleGraphWrap: document.getElementById("peopleGraphWrap"),
    graphMinSharedGroup: document.getElementById("graphMinSharedGroup"),
    graphFolderSelect: document.getElementById("graphFolderSelect"),
    graphFocusSelect: document.getElementById("graphFocusSelect"),
    graphLimitSelect: document.getElementById("graphLimitSelect"),
    graphStats: document.getElementById("graphStats"),
    btnGraphZoomOut: document.getElementById("btnGraphZoomOut"),
    btnGraphZoomReset: document.getElementById("btnGraphZoomReset"),
    btnGraphZoomIn: document.getElementById("btnGraphZoomIn"),
    btnGraphFit: document.getElementById("btnGraphFit"),
    graphCanvasBox: document.getElementById("graphCanvasBox"),
    peopleGraphSvg: document.getElementById("peopleGraphSvg"),
    peopleShowMoreWrap: document.getElementById("peopleShowMoreWrap"),
    btnPeopleShowMore: document.getElementById("btnPeopleShowMore"),
    peopleShowMoreLabel: document.getElementById("peopleShowMoreLabel"),
    searchShowMoreWrap: document.getElementById("searchShowMoreWrap"),
    btnSearchShowMore: document.getElementById("btnSearchShowMore"),
    searchShowMoreLabel: document.getElementById("searchShowMoreLabel"),
    galleryLowConfidence: document.getElementById("galleryLowConfidence"),
    flawBar: document.getElementById("flawBar"),
    flawPills: document.getElementById("flawPills"),
    flawCntAll: document.getElementById("flawCntAll"),
    flawCntBlur: document.getElementById("flawCntBlur"),
    flawCntUnder: document.getElementById("flawCntUnder"),
    flawCntOver: document.getElementById("flawCntOver"),
    flawCntBlink: document.getElementById("flawCntBlink"),
    controlsBar: document.getElementById("controlsBar"),
    albumPills: document.getElementById("albumPills"),
    resultStats: document.getElementById("resultStats"),
    btnFilterFavs: document.getElementById("btnFilterFavs"),
    favFilterCount: document.getElementById("favFilterCount"),
    locationPills: document.getElementById("locationPills"),
    tagPills: document.getElementById("tagPills"),
    btnSelectMode: document.getElementById("btnSelectMode"),
    batchActionBar: document.getElementById("batchActionBar"),
    batchCountLabel: document.getElementById("batchCountLabel"),
    btnBatchSelectAll: document.getElementById("btnBatchSelectAll"),
    btnBatchClear: document.getElementById("btnBatchClear"),
    btnBatchFav: document.getElementById("btnBatchFav"),
    batchTagInput: document.getElementById("batchTagInput"),
    btnBatchTag: document.getElementById("btnBatchTag"),
    btnBatchExport: document.getElementById("btnBatchExport"),
    btnBatchTrash: document.getElementById("btnBatchTrash"),
    btnFoldSimilar: document.getElementById("btnFoldSimilar"),
    btnShuffle: document.getElementById("btnShuffle"),
    aspectGroup: document.getElementById("aspectGroup"),
    densityGroup: document.getElementById("densityGroup"),
    btnAspectNatural: document.getElementById("btnAspectNatural"),
    btnAspectSquare: document.getElementById("btnAspectSquare"),
    btnDensityComfortable: document.getElementById("btnDensityComfortable"),
    btnDensityCompact: document.getElementById("btnDensityCompact"),
    peopleGrid: document.getElementById("peopleGrid"),
    similarGroupsList: document.getElementById("similarGroupsList"),
    gallery: document.getElementById("gallery"),
    loadMoreSentinel: document.getElementById("loadMoreSentinel"),
    loadMoreText: document.getElementById("loadMoreText"),
    emptyState: document.getElementById("emptyState"),
    emptyTitle: document.getElementById("emptyTitle"),
    emptyDesc: document.getElementById("emptyDesc"),
    btnEmptyReset: document.getElementById("btnEmptyReset"),
    confirmModal: document.getElementById("confirmModal"),
    confirmTitle: document.getElementById("confirmTitle"),
    confirmDesc: document.getElementById("confirmDesc"),
    btnConfirmCancel: document.getElementById("btnConfirmCancel"),
    btnConfirmOk: document.getElementById("btnConfirmOk"),
    lightbox: document.getElementById("lightbox"),
    lightboxImg: document.getElementById("lightboxImg"),
    lbStackStrip: document.getElementById("lbStackStrip"),
    lightboxVideoWrap: document.getElementById("lightboxVideoWrap"),
    lightboxVideo: document.getElementById("lightboxVideo"),
    sceneStrip: document.getElementById("sceneStrip"),
    btnLightboxClose: document.getElementById("btnLightboxClose"),
    btnLightboxPrev: document.getElementById("btnLightboxPrev"),
    btnLightboxNext: document.getElementById("btnLightboxNext"),
    lbAlbum: document.getElementById("lbAlbum"),
    lbFilename: document.getElementById("lbFilename"),
    lbDateLabel: document.getElementById("lbDateLabel"),
    lbDate: document.getElementById("lbDate"),
    lbLocationRow: document.getElementById("lbLocationRow"),
    lbLocation: document.getElementById("lbLocation"),
    lbCameraRow: document.getElementById("lbCameraRow"),
    lbCamera: document.getElementById("lbCamera"),
    lbLensRow: document.getElementById("lbLensRow"),
    lbLens: document.getElementById("lbLens"),
    lbExposureRow: document.getElementById("lbExposureRow"),
    lbExposure: document.getElementById("lbExposure"),
    manualFolderModal: document.getElementById("manualFolderModal"),
    manualFolderInput: document.getElementById("manualFolderInput"),
    btnManualFolderCancel: document.getElementById("btnManualFolderCancel"),
    btnFindSampleImage: document.getElementById("btnFindSampleImage"),
    btnBrowseFolder: document.getElementById("btnBrowseFolder"),
    btnManualFolderSubmit: document.getElementById("btnManualFolderSubmit"),
    folderRecsSource: document.getElementById("folderRecsSource"),
    folderRecsList: document.getElementById("folderRecsList"),
    folderRecsFooter: document.getElementById("folderRecsFooter"),
    btnRefreshFolderRecs: document.getElementById("btnRefreshFolderRecs"),
    btnAddRecommendedFolders: document.getElementById("btnAddRecommendedFolders"),
    btnIndexPause: document.getElementById("btnIndexPause"),
    btnIndexLowPower: document.getElementById("btnIndexLowPower"),
    toggleLowPower: document.getElementById("toggleLowPower"),
    btnToggleFilters: document.getElementById("btnToggleFilters"),
    filterActiveCount: document.getElementById("filterActiveCount"),
    filterBar: document.getElementById("filterBar"),
    filterTimeRange: document.getElementById("filterTimeRange"),
    filterOrientation: document.getElementById("filterOrientation"),
    filterFileKind: document.getElementById("filterFileKind"),
    filterCull: document.getElementById("filterCull"),
    btnClearFilters: document.getElementById("btnClearFilters"),
    btnCleanRejected: document.getElementById("btnCleanRejected"),
    timelineRail: document.getElementById("timelineRail"),
    btnBatchCompare: document.getElementById("btnBatchCompare"),
    lbCullBlock: document.getElementById("lbCullBlock"),
    lbCullStars: document.getElementById("lbCullStars"),
    btnLbReject: document.getElementById("btnLbReject"),
    colorSwatchBar: document.getElementById("colorSwatchBar"),
    colorCustomWrap: document.getElementById("colorCustomWrap"),
    filterColorPicker: document.getElementById("filterColorPicker"),
    lbPaletteStrip: document.getElementById("lbPaletteStrip"),
    lightboxStage: document.querySelector(".lightbox-stage"),
    btnLbCutout: document.getElementById("btnLbCutout"),
    btnLbCutoutSave: document.getElementById("btnLbCutoutSave"),
    compareModal: document.getElementById("compareModal"),
    compareGrid: document.getElementById("compareGrid"),
    btnCompareZoom: document.getElementById("btnCompareZoom"),
    btnCloseCompare: document.getElementById("btnCloseCompare"),
    settingsPacksCount: document.getElementById("settingsPacksCount"),
    settingsStorageVal: document.getElementById("settingsStorageVal"),
    settingsPaneHeading: document.getElementById("settingsPaneHeading"),
    settingsPaneDesc: document.getElementById("settingsPaneDesc"),
    settingsTabs: Array.from(document.querySelectorAll(".settings-tab")),
    settingsPanes: Array.from(document.querySelectorAll(".settings-pane")),
    updateDetails: document.getElementById("updateDetails"),
    lbDimLabel: document.getElementById("lbDimLabel"),
    lbDim: document.getElementById("lbDim"),
    lbDurationRow: document.getElementById("lbDurationRow"),
    lbDuration: document.getElementById("lbDuration"),
    lbSize: document.getElementById("lbSize"),
    lbPath: document.getElementById("lbPath"),
    lbPeopleBlock: document.getElementById("lbPeopleBlock"),
    lbPeopleChips: document.getElementById("lbPeopleChips"),
    lbTagsBlock: document.getElementById("lbTagsBlock"),
    lbTagsChips: document.getElementById("lbTagsChips"),
    lbTagInput: document.getElementById("lbTagInput"),
    lbFlawBox: document.getElementById("lbFlawBox"),
    lbFlawText: document.getElementById("lbFlawText"),
    btnLbFavorite: document.getElementById("btnLbFavorite"),
    btnLbSimilar: document.getElementById("btnLbSimilar"),
    btnLbDismissFlaw: document.getElementById("btnLbDismissFlaw"),
    btnLbReveal: document.getElementById("btnLbReveal"),
    btnLbCopyPath: document.getElementById("btnLbCopyPath"),
    btnLbTrash: document.getElementById("btnLbTrash"),
    personPreviewModal: document.getElementById("personPreviewModal"),
    personPreviewAvatar: document.getElementById("personPreviewAvatar"),
    personPreviewName: document.getElementById("personPreviewName"),
    personPreviewSub: document.getElementById("personPreviewSub"),
    personPreviewGrid: document.getElementById("personPreviewGrid"),
    btnPersonPreviewOpenAll: document.getElementById("btnPersonPreviewOpenAll"),
    btnClosePersonPreview: document.getElementById("btnClosePersonPreview"),
    packsModal: document.getElementById("packsModal"),
    btnClosePacks: document.getElementById("btnClosePacks"),
    toggleAutoWatch: document.getElementById("toggleAutoWatch"),
    packsList: document.getElementById("packsList"),
    toast: document.getElementById("toast"),
    viewError: document.getElementById("viewError"),
    viewErrorText: document.getElementById("viewErrorText"),
    btnRetryView: document.getElementById("btnRetryView"),
  };

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add("hidden"), 3200);
  }

  function openConfirmDialog(title, desc, okLabel, onConfirm) {
    el.confirmTitle.textContent = title;
    el.confirmDesc.textContent = desc;
    el.btnConfirmOk.textContent = okLabel || "确定";
    confirmCallback = onConfirm;
    el.confirmModal.classList.remove("hidden");
  }

  function closeConfirmDialog() {
    el.confirmModal.classList.add("hidden");
    confirmCallback = null;
  }

  function applyTheme(theme) {
    const resolved =
      theme ||
      localStorage.getItem("photoTheme") ||
      (window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    document.documentElement.setAttribute("data-theme", resolved);
    localStorage.setItem("photoTheme", resolved);
    el.themeIconSun.classList.toggle("hidden", resolved === "dark");
    el.themeIconMoon.classList.toggle("hidden", resolved !== "dark");
  }

  function applyViewPreferences() {
    const mainHidden = el.gallery.classList.contains("hidden");
    el.gallery.className = `gallery aspect-${state.aspect} density-${state.density}${mainHidden ? " hidden" : ""}`;
    if (el.galleryLowConfidence) {
      const lowHidden = el.galleryLowConfidence.classList.contains("hidden");
      el.galleryLowConfidence.className = `gallery gallery-low-confidence aspect-${state.aspect} density-${state.density}${lowHidden ? " hidden" : ""}`;
    }
    el.btnAspectNatural.classList.toggle("active", state.aspect === "natural");
    el.btnAspectSquare.classList.toggle("active", state.aspect === "square");
    el.btnDensityComfortable.classList.toggle("active", state.density === "comfortable");
    el.btnDensityCompact.classList.toggle("active", state.density === "compact");
  }

  function formatNumber(n) {
    return Number(n || 0).toLocaleString(i18n.getLang() === "en" ? "en-US" : "zh-CN");
  }

  function formatSize(bytes) {
    const num = Number(bytes || 0);
    if (num >= 1024 * 1024 * 1024) return `${(num / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (num >= 1024 * 1024) return `${(num / (1024 * 1024)).toFixed(1)} MB`;
    if (num >= 1024) return `${Math.round(num / 1024)} KB`;
    return `${num} B`;
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.round(Number(sec || 0)));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const rem = s % 60;
    const pad = (x) => String(x).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(rem)}` : `${pad(m)}:${pad(rem)}`;
  }

  async function apiJson(url, options) {
    const resp = await fetch(url, options);
    if (!resp.ok) {
      const text = await resp.text();
      let msg = text || `请求失败 (${resp.status})`;
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed.detail === "string" && parsed.detail) {
          msg = parsed.detail;
        }
      } catch (_err) {
        // Keep fallback message.
      }
      throw new Error(msg);
    }
    return resp.json();
  }

  function renderQuickChips() {
    const lang = i18n.getLang();
    let map = i18n.PHOTO_CHIPS;
    if (isVideoMode()) {
      map = i18n.VIDEO_CHIPS;
    } else if (state.tab === "screenshots" && i18n.SCREENSHOT_CHIPS) {
      map = i18n.SCREENSHOT_CHIPS;
    }
    const list = map[lang] || (isVideoMode() ? VIDEO_CHIPS : PHOTO_CHIPS);
    const frag = document.createDocumentFragment();
    for (const label of list) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `chip ${!state.similarId && state.query === label ? "active" : ""}`;
      btn.dataset.q = label;
      btn.textContent = label;
      frag.appendChild(btn);
    }
    el.quickChips.replaceChildren(frag);
  }

  function extractQueryTokens(queryStr) {
    const raw = String(queryStr || "").trim();
    if (!raw) return [];
    const parts = raw
      .split(/[\s,，。；;、|/]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 2 || /[\u4e00-\u9fff]/.test(s));
    return Array.from(new Set(parts)).slice(0, 6);
  }

  function appendHighlightedText(container, text, tokens) {
    container.replaceChildren();
    if (!text) return;
    if (!tokens || tokens.length === 0) {
      container.textContent = text;
      return;
    }
    const escaped = tokens
      .map((tk) => tk.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .filter(Boolean);
    if (!escaped.length) {
      container.textContent = text;
      return;
    }
    const re = new RegExp(`(${escaped.join("|")})`, "gi");
    const chunks = text.split(re);
    const frag = document.createDocumentFragment();
    for (let i = 0; i < chunks.length; i += 1) {
      const chunk = chunks[i];
      if (!chunk) continue;
      if (i % 2 === 1) {
        const mk = document.createElement("mark");
        mk.textContent = chunk;
        frag.appendChild(mk);
      } else {
        frag.appendChild(document.createTextNode(chunk));
      }
    }
    container.appendChild(frag);
  }

  function buildOcrCardSnippet(ocrText, queryStr) {
    const text = String(ocrText || "").replace(/\s+/g, " ").trim();
    if (!text || !queryStr) return null;
    const tokens = extractQueryTokens(queryStr);
    if (!tokens.length) return null;
    const low = text.toLowerCase();
    let bestIdx = -1;
    for (const tk of tokens) {
      const pos = low.indexOf(tk.toLowerCase());
      if (pos !== -1 && (bestIdx === -1 || pos < bestIdx)) {
        bestIdx = pos;
      }
    }
    if (bestIdx === -1) return null;
    const start = Math.max(0, bestIdx - 14);
    const end = Math.min(text.length, bestIdx + 54);
    const snippet = `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
    const pill = document.createElement("div");
    pill.className = "card-ocr-snippet";
    appendHighlightedText(pill, snippet, tokens);
    return pill;
  }

  function renderLightboxOcrText(ocrText, queryStr = "") {
    if (!el.lbOcrBlock || !el.lbOcrText) return;
    const clean = String(ocrText || "").trim();
    if (!clean) {
      el.lbOcrBlock.classList.add("hidden");
      el.lbOcrBlock.dataset.rawText = "";
      el.lbOcrText.replaceChildren();
      return;
    }
    el.lbOcrBlock.dataset.rawText = clean;
    appendHighlightedText(el.lbOcrText, clean, extractQueryTokens(queryStr));
    el.lbOcrBlock.classList.remove("hidden");
  }

  function updateSearchPersonChipUI() {
    if (!el.searchPersonChip) return;
    const sp = state.searchPerson;
    const canUse = Boolean(sp) && isPhotoSearchableView();
    el.searchPersonChip.classList.toggle("hidden", !canUse);
    if (canUse) {
      el.searchPersonAvatar.src = `/api/face/${sp.cover_face_id}`;
      el.searchPersonAvatar.alt = sp.display_name;
      el.searchPersonName.textContent = sp.display_name;
    }
  }

  function renderSearchPeopleRow() {
    if (!el.searchPeopleRow) return;
    const people = state.peopleCache || [];
    if (!isPhotoSearchableView() || people.length === 0) {
      el.searchPeopleRow.classList.add("hidden");
      el.searchPeopleRow.replaceChildren();
      return;
    }
    const frag = document.createDocumentFragment();
    for (const per of people.slice(0, 8)) {
      const btn = document.createElement("button");
      btn.type = "button";
      const isAct = Boolean(state.searchPerson && state.searchPerson.id === per.id);
      btn.className = `search-person-opt ${isAct ? "active" : ""}`;
      const av = document.createElement("img");
      av.src = `/api/face/${per.cover_face_id}`;
      av.alt = per.display_name;
      const nm = document.createElement("span");
      nm.textContent = per.display_name;
      btn.append(av, nm);
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        state.searchPerson = isAct ? null : per;
        state.similarId = null;
        updateSearchPersonChipUI();
        renderSearchPeopleRow();
        el.searchInput.blur();
        refreshView();
      });
      frag.appendChild(btn);
    }
    el.searchPeopleRow.replaceChildren(frag);
    el.searchPeopleRow.classList.remove("hidden");
  }

  let peopleFetchInFlight = false;
  async function ensurePeopleForSearch() {
    if (state.peopleCache.length > 0 || peopleFetchInFlight || state.totals.people === 0) {
      renderSearchPeopleRow();
      return;
    }
    peopleFetchInFlight = true;
    try {
      const data = await apiJson("/api/people");
      state.peopleCache = data.people || [];
      renderSearchPeopleRow();
    } catch {
      // Ignore silent preload failure.
    } finally {
      peopleFetchInFlight = false;
    }
  }

  function updateSaveAsCollectionBtn() {
    if (!el.btnSaveAsCollection) return;
    const hasCriteria = Boolean(
      state.query ||
      state.searchPerson ||
      state.activeColor ||
      state.activeTag ||
      state.activeLocation ||
      state.favoritesOnly ||
      state.orientation ||
      state.fileKind ||
      state.timeRange ||
      state.activeYm ||
      state.cullFilter
    );
    const show =
      (state.tab === "photos" && state.mediaScope !== "videos" || state.tab === "screenshots") &&
      !state.similarId &&
      hasCriteria &&
      state.items.length > 0;
    el.btnSaveAsCollection.classList.toggle("hidden", !show);
  }

  function captureImgThumbDataUrl(imgEl) {
    if (!imgEl || !imgEl.complete || !imgEl.naturalWidth) return "";
    try {
      const c = document.createElement("canvas");
      const ratio = imgEl.naturalHeight / imgEl.naturalWidth;
      c.width = 96;
      c.height = Math.max(54, Math.min(128, Math.round(96 * ratio)));
      const ctx = c.getContext("2d");
      if (!ctx) return "";
      ctx.drawImage(imgEl, 0, 0, c.width, c.height);
      return c.toDataURL("image/png");
    } catch {
      return "";
    }
  }

  function attachMediaDragOut(elNode, mediaItem, imgEl, { isVideo = false } = {}) {
    if (!elNode || !mediaItem || !mediaItem.path) return;
    elNode.setAttribute("draggable", "true");
    elNode.addEventListener("dragstart", (ev) => {
      let targetPaths = [mediaItem.path];
      if (
        !isVideo &&
        state.selectMode &&
        state.selectedPhotoIds.length > 1 &&
        state.selectedPhotoIds.includes(mediaItem.id)
      ) {
        const allItems = getAllVisibleSelectablePhotos();
        const byId = new Map(allItems.map((it) => [it.id, it.path]));
        const batchPaths = state.selectedPhotoIds
          .map((id) => byId.get(id))
          .filter((p) => typeof p === "string" && p.length > 0);
        if (batchPaths.length > 1) {
          targetPaths = batchPaths;
        }
      }

      elNode.classList.add("is-dragging");
      if (desktopBridge && typeof desktopBridge.startFileDrag === "function") {
        ev.preventDefault();
        const thumbDataUrl = captureImgThumbDataUrl(imgEl);
        desktopBridge.startFileDrag({ paths: targetPaths, thumbDataUrl });
        if (targetPaths.length > 1) {
          showToast(i18n.t("toastBatchDrag", { n: targetPaths.length }));
        }
        setTimeout(() => elNode.classList.remove("is-dragging"), 350);
        return;
      }

      if (ev.dataTransfer) {
        const dlUrl = isVideo
          ? `${window.location.origin}/api/video/stream/${mediaItem.id}`
          : `${window.location.origin}/api/photo/${mediaItem.id}?thumb=0`;
        const safeName = (mediaItem.filename || "media").replace(/:/g, "_");
        ev.dataTransfer.effectAllowed = "copy";
        ev.dataTransfer.setData("DownloadURL", `application/octet-stream:${safeName}:${dlUrl}`);
        ev.dataTransfer.setData("text/uri-list", dlUrl);
        ev.dataTransfer.setData("text/plain", mediaItem.path);
      }
    });
    elNode.addEventListener("dragend", () => {
      elNode.classList.remove("is-dragging");
    });
  }

  function renderLocationPills() {
    if (!el.locationPills) return;
    const locs = state.locationsCache || [];
    if (locs.length === 0 || !isPhotoSearchableView()) {
      el.locationPills.classList.add("hidden");
      el.locationPills.replaceChildren();
      return;
    }
    el.locationPills.classList.remove("hidden");
    const frag = document.createDocumentFragment();
    const isEn = i18n.getLang() === "en";
    for (const item of locs.slice(0, 8)) {
      const key = item.location_zh || item.location;
      const label = isEn ? item.location_en || key : key;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `tag-filter-pill loc-filter-pill ${state.activeLocation === key ? "active" : ""}`;
      const nm = document.createElement("span");
      nm.textContent = `⌖ ${label}`;
      const cnt = document.createElement("span");
      cnt.className = "album-count";
      cnt.textContent = formatNumber(item.count);
      btn.append(nm, cnt);
      btn.addEventListener("click", () => {
        state.activeLocation = state.activeLocation === key ? "" : key;
        clearSelectedPhotos();
        updateFilterBarUI();
        refreshView();
      });
      frag.appendChild(btn);
    }
    el.locationPills.replaceChildren(frag);
  }

  function renderTagPills() {
    if (!el.tagPills) return;
    const tags = state.tagsCache || [];
    if (tags.length === 0 || !isPhotoSearchableView()) {
      el.tagPills.classList.add("hidden");
      el.tagPills.replaceChildren();
      return;
    }
    el.tagPills.classList.remove("hidden");
    const frag = document.createDocumentFragment();
    for (const item of tags.slice(0, 8)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `tag-filter-pill ${state.activeTag === item.tag ? "active" : ""}`;
      const nm = document.createElement("span");
      nm.textContent = `#${item.tag}`;
      const cnt = document.createElement("span");
      cnt.className = "album-count";
      cnt.textContent = formatNumber(item.count);
      btn.append(nm, cnt);
      btn.addEventListener("click", () => {
        state.activeTag = state.activeTag === item.tag ? "" : item.tag;
        clearSelectedPhotos();
        updateFilterBarUI();
        refreshView();
      });
      frag.appendChild(btn);
    }
    el.tagPills.replaceChildren(frag);
  }

  function getAllVisibleSelectablePhotos() {
    if (isSimilarGroupsMode()) {
      const flat = [];
      for (const grp of state.similarGroups || []) {
        for (const ph of grp.photos || []) flat.push(ph);
      }
      return flat;
    }
    return (state.items || []).filter((it) => it._kind !== "video");
  }

  function areAllSelectedFavorited() {
    if (!state.selectedPhotoIds.length) return false;
    const byId = new Map();
    for (const ph of getAllVisibleSelectablePhotos()) byId.set(ph.id, ph);
    let found = 0;
    for (const pid of state.selectedPhotoIds) {
      const ph = byId.get(pid);
      if (ph) {
        found += 1;
        if (!ph.is_favorite) return false;
      }
    }
    return found > 0;
  }

  function togglePhotoSelection(pid) {
    const exists = state.selectedPhotoIds.includes(pid);
    state.selectedPhotoIds = exists
      ? state.selectedPhotoIds.filter((id) => id !== pid)
      : [...state.selectedPhotoIds, pid];
    updateBatchBarUI();
  }

  function clearSelectedPhotos() {
    if (state.selectedPhotoIds.length > 0) {
      state.selectedPhotoIds = [];
      updateBatchBarUI();
    }
  }

  function updateBatchBarUI() {
    if (!el.batchActionBar) return;
    const showBatch =
      state.selectMode &&
      !isVideoMode() &&
      !isCollectionsOverview() &&
      !(state.tab === "people" && !state.personId && !state.coPair);
    el.batchActionBar.classList.toggle("hidden", !showBatch);
    const cnt = state.selectedPhotoIds.length;
    el.batchCountLabel.textContent = i18n.t("batchSelectedCount", { n: cnt });
    el.btnBatchFav.disabled = cnt === 0;
    el.btnBatchFav.textContent = i18n.t(
      areAllSelectedFavorited() ? "btnBatchUnfav" : "btnBatchFav"
    );
    if (el.btnBatchCollection) el.btnBatchCollection.disabled = cnt === 0;
    if (el.btnBatchRemoveFromCollection) {
      const inCol = state.tab === "collections" && Boolean(state.activeCollectionId);
      el.btnBatchRemoveFromCollection.classList.toggle("hidden", !inCol);
      el.btnBatchRemoveFromCollection.disabled = cnt === 0;
    }
    el.btnBatchTag.disabled = cnt === 0;
    el.btnBatchExport.disabled = cnt === 0;
    el.btnBatchTrash.disabled = cnt === 0;
    if (el.btnBatchCompare) {
      const canCompare = cnt >= 2 && cnt <= 4;
      el.btnBatchCompare.classList.toggle("hidden", !canCompare);
      el.btnBatchCompare.disabled = !canCompare;
    }

    const selSet = new Set(state.selectedPhotoIds);
    const containers = [el.gallery, el.galleryLowConfidence, el.similarGroupsList].filter(Boolean);
    for (const root of containers) {
      root.querySelectorAll(".photo-card[data-pid]").forEach((card) => {
        const pid = Number(card.dataset.pid || 0);
        const isSel = state.selectMode && selSet.has(pid);
        card.classList.toggle("in-select-mode", state.selectMode);
        card.classList.toggle("is-selected", isSel);
        const chk = card.querySelector(".card-select-check");
        if (chk) {
          chk.classList.toggle("hidden", !state.selectMode);
          chk.textContent = isSel ? "✓" : "";
        }
      });
    }
  }

  function confirmRemoveFolder(folderObj) {
    openConfirmDialog(
      i18n.t("removeFolderTitle", { name: folderObj.name }),
      i18n.t("removeFolderDesc"),
      i18n.t("removeFolderOk"),
      async () => {
        try {
          await apiJson("/api/folders/remove", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ folder: folderObj.folder }),
          });
          if (state.folder === folderObj.folder) {
            state.folder = "";
          }
          clearSelectedPhotos();
          showToast(
            i18n.getLang() === "en"
              ? `Removed "${folderObj.name}" from index (original files untouched)`
              : `已从索引移除「${folderObj.name}」，本地原文件保留未动`
          );
          await Promise.all([pollStatus(), refreshView()]);
        } catch (err) {
          showToast(err.message || (i18n.getLang() === "en" ? "Failed to remove folder" : "移除文件夹失败"));
        }
      }
    );
  }

  function renderAlbums() {
    const isVideoTab = isVideoMode();
    const totalScope = isVideoTab
      ? state.totals.videos
      : state.tab === "screenshots"
        ? state.totals.screenshots
        : state.totals.photos;
    const allLabel = i18n.t(isVideoTab ? "allVideos" : "allPhotos");

    const fragment = document.createDocumentFragment();
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = `album-pill ${state.folder === "" ? "active" : ""}`;
    allBtn.innerHTML = `<span>${allLabel}</span><span class="album-count">${formatNumber(totalScope)}</span>`;
    allBtn.addEventListener("click", () => {
      state.folder = "";
      clearSelectedPhotos();
      refreshView();
    });
    fragment.appendChild(allBtn);

    for (const item of state.foldersCache || []) {
      const cnt = isVideoTab ? Number(item.video_count || 0) : Number(item.count || 0);
      if (isVideoTab && cnt === 0) continue;

      const isActive = state.folder === item.folder;
      const wrap = document.createElement("div");
      wrap.className = `album-pill-wrap ${isActive ? "active" : ""}`;
      wrap.title = item.folder;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `album-pill ${isActive ? "active" : ""}`;
      const nameSpan = document.createElement("span");
      nameSpan.textContent = item.name;
      const countSpan = document.createElement("span");
      countSpan.className = "album-count";
      countSpan.textContent = formatNumber(cnt);
      btn.append(nameSpan, countSpan);
      btn.addEventListener("click", () => {
        // Click active folder pill again to toggle back to All.
        state.folder = state.folder === item.folder ? "" : item.folder;
        clearSelectedPhotos();
        refreshView();
      });

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "album-remove-btn";
      rmBtn.setAttribute("aria-label", `Remove ${item.name}`);
      rmBtn.title = i18n.t("removeFolderTitle", { name: item.name });
      rmBtn.textContent = "×";
      rmBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        confirmRemoveFolder(item);
      });

      wrap.append(btn, rmBtn);
      fragment.appendChild(wrap);
    }

    el.albumPills.replaceChildren(fragment);
  }

  function updateTabChrome() {
    el.modeNav.querySelectorAll(".mode-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === state.tab);
    });

    const isPeopleOverview = state.tab === "people" && !state.personId && !state.coPair;
    const isPeopleGraph = isPeopleOverview && state.peopleSubView === "graph";
    const isCleanup = state.tab === "cleanup";
    const isSimilarGroups = isSimilarGroupsMode();
    const isFlaws = isFlawsMode();
    const isColOverview = isCollectionsOverview();
    const isColDetail = state.tab === "collections" && Boolean(state.activeCollectionId);
    const isVideo = isVideoMode();
    const isScreenshots = state.tab === "screenshots";
    const isPhotoSearch = isPhotoSearchableView();

    const showSearch =
      state.tab === "photos" ||
      state.tab === "videos" ||
      isScreenshots ||
      isColDetail ||
      (state.tab === "people" && (Boolean(state.personId) || Boolean(state.coPair)));
    const showPhotoFilters = isPhotoSearch && !state.similarId;

    el.btnToggleFilters?.classList.toggle("hidden", !showPhotoFilters);
    el.filterBar?.classList.toggle("hidden", !(showPhotoFilters && state.filtersOpen));
    if (el.btnToggleFilters) {
      el.btnToggleFilters.setAttribute(
        "aria-expanded",
        showPhotoFilters && state.filtersOpen ? "true" : "false"
      );
    }
    if (!showPhotoFilters) {
      el.timelineRail?.classList.add("hidden");
    }

    el.searchHero.classList.toggle("hidden", !showSearch);
    el.searchPopover?.classList.toggle(
      "hidden",
      state.tab === "people" && (Boolean(state.personId) || Boolean(state.coPair))
    );
    el.searchForm.classList.toggle("hidden", Boolean(state.coPair));
    if (!isPhotoSearch || !state.query) {
      el.searchVideoHint?.classList.add("hidden");
    }

    el.cleanupToolbar?.classList.toggle("hidden", !isCleanup);
    if (isCleanup) {
      el.btnCleanupSimilar?.classList.toggle("active", isSimilarGroups);
      el.btnCleanupFlaws?.classList.toggle("active", isFlaws);
    }

    el.collectionsToolbar?.classList.toggle("hidden", !isColOverview);
    el.collectionsGrid?.classList.toggle("hidden", !isColOverview);
    el.collectionBar?.classList.toggle("hidden", !isColDetail);

    const ocrPack = (state.packsCache || []).find((pk) => pk.id === "ocr");
    const showOcrBanner = isScreenshots && ocrPack && !ocrPack.installed;
    el.ocrPackBanner?.classList.toggle("hidden", !showOcrBanner);

    el.flawBar.classList.toggle("hidden", !isFlaws);
    el.peopleToolbar.classList.toggle("hidden", !isPeopleOverview);
    el.controlsBar.classList.toggle("hidden", isPeopleOverview || isColOverview);

    el.mediaScopeGroup?.classList.toggle("hidden", state.tab !== "photos" || Boolean(state.similarId));
    if (el.mediaScopeGroup) {
      el.btnScopeAll?.classList.toggle("active", state.mediaScope === "all");
      el.btnScopePhotos?.classList.toggle("active", state.mediaScope === "photos");
      el.btnScopeVideos?.classList.toggle("active", state.mediaScope === "videos");
    }

    el.albumPills?.classList.toggle("hidden", isColDetail);
    el.aspectGroup.classList.toggle("hidden", isSimilarGroups);
    el.densityGroup.classList.toggle("hidden", isSimilarGroups);
    const showFoldToggle =
      isPhotoSearch || (state.tab === "people" && Boolean(state.personId));
    el.btnFoldSimilar.classList.toggle("hidden", !showFoldToggle || Boolean(state.similarId));
    el.btnFoldSimilar.classList.toggle("active", state.foldSimilar);
    el.btnFoldSimilar.setAttribute("aria-pressed", state.foldSimilar ? "true" : "false");

    const showCurationTools = isPhotoSearch && !state.similarId;
    if (el.btnFilterFavs) {
      el.btnFilterFavs.classList.toggle("hidden", !showCurationTools);
      el.btnFilterFavs.classList.toggle("active", state.favoritesOnly);
      el.btnFilterFavs.setAttribute("aria-pressed", state.favoritesOnly ? "true" : "false");
    }
    const canMultiSelect = !isVideo && !isPeopleOverview && !isColOverview;
    if (el.btnSelectMode) {
      el.btnSelectMode.classList.toggle("hidden", !canMultiSelect);
      el.btnSelectMode.classList.toggle("active", state.selectMode);
      el.btnSelectMode.setAttribute("aria-pressed", state.selectMode ? "true" : "false");
      const selTitle = i18n.t(state.selectMode ? "btnSelectModeExit" : "btnSelectMode");
      el.btnSelectMode.setAttribute("title", selTitle);
      el.btnSelectMode.setAttribute("aria-label", selTitle);
    }

    el.btnShuffle.classList.toggle(
      "hidden",
      state.tab !== "photos" || isVideo || Boolean(state.query) || Boolean(state.similarId)
    );

    if (!isPeopleOverview) {
      el.similarPeopleWrap.classList.add("hidden");
      el.peopleGraphWrap.classList.add("hidden");
      el.peopleGrid.classList.add("hidden");
      el.peopleShowMoreWrap?.classList.add("hidden");
    } else {
      if (isPeopleGraph) {
        el.peopleShowMoreWrap?.classList.add("hidden");
      }
      el.btnPeopleListView.classList.toggle("active", !isPeopleGraph);
      el.btnPeopleGraphView.classList.toggle("active", isPeopleGraph);
      const hasSug = state.similarPeopleTotal > 0;
      if (el.btnToggleSimilarPeople) {
        el.btnToggleSimilarPeople.classList.toggle("hidden", isPeopleGraph || !hasSug);
        el.btnToggleSimilarPeople.setAttribute(
          "aria-pressed",
          !isPeopleGraph && state.similarPeopleOpen && hasSug ? "true" : "false"
        );
      }
      if (el.similarPeopleCount) {
        el.similarPeopleCount.textContent = formatNumber(state.similarPeopleTotal);
      }
      el.similarPeopleWrap.classList.toggle(
        "hidden",
        isPeopleGraph || !hasSug || !state.similarPeopleOpen
      );
      el.peopleGraphWrap.classList.toggle("hidden", !isPeopleGraph);
      el.peopleGrid.classList.toggle("hidden", isPeopleGraph);
    }

    if (!isSimilarGroups) {
      el.similarGroupsList.classList.add("hidden");
    }
    if (isColOverview) {
      el.gallery.classList.add("hidden");
      el.galleryLowConfidence?.classList.add("hidden");
      el.searchShowMoreWrap?.classList.add("hidden");
    }

    if (isVideo) {
      el.searchInput.placeholder = i18n.t("searchPlaceholderVideo");
    } else if (isScreenshots) {
      el.searchInput.placeholder = i18n.t("searchPlaceholderScreenshot");
    } else if (isColDetail) {
      el.searchInput.placeholder = i18n.t("searchPlaceholderCollection");
    } else if (state.tab === "people" && state.personId) {
      el.searchInput.placeholder = i18n.t("searchPlaceholderPerson");
    } else {
      el.searchInput.placeholder = i18n.t("searchPlaceholderPhoto");
    }

    updateSearchPersonChipUI();
    renderSearchPeopleRow();
    renderQuickChips();
    renderAlbums();
    renderLocationPills();
    renderTagPills();
    updateBatchBarUI();
    updateSaveAsCollectionBtn();
  }

  function syncSimilarPeopleVisibility() {
    const count = el.similarPeopleList ? el.similarPeopleList.children.length : 0;
    state.similarPeopleTotal = count;
    if (count === 0) state.similarPeopleOpen = false;
    const isPeopleList = state.tab === "people" && !state.personId && !state.coPair && state.peopleSubView !== "graph";
    if (el.btnToggleSimilarPeople) {
      el.btnToggleSimilarPeople.classList.toggle("hidden", !isPeopleList || count === 0);
      el.btnToggleSimilarPeople.setAttribute(
        "aria-pressed",
        isPeopleList && count > 0 && state.similarPeopleOpen ? "true" : "false"
      );
    }
    if (el.similarPeopleCount) {
      el.similarPeopleCount.textContent = formatNumber(count);
    }
    el.similarPeopleWrap?.classList.toggle(
      "hidden",
      !isPeopleList || count === 0 || !state.similarPeopleOpen
    );
  }

  let personPreviewToken = 0;
  let personPreviewActiveId = null;

  function closePersonPreviewModal() {
    personPreviewToken += 1;
    personPreviewActiveId = null;
    if (el.personPreviewModal) {
      el.personPreviewModal.classList.add("hidden");
    }
    if (el.personPreviewGrid) {
      el.personPreviewGrid.replaceChildren();
    }
  }

  async function openPersonPreviewModal(person) {
    if (!el.personPreviewModal || !person) return;
    const token = ++personPreviewToken;
    personPreviewActiveId = person.id;
    el.personPreviewAvatar.src = `/api/face/${person.cover_face_id}`;
    el.personPreviewAvatar.alt = person.display_name;
    el.personPreviewName.textContent = person.display_name;
    el.personPreviewSub.textContent = i18n.t("personPhotoCount", {
      n: formatNumber(person.photo_count),
    });

    const renderThumbs = (photos) => {
      const frag = document.createDocumentFragment();
      if (!photos || photos.length === 0) {
        const empty = document.createElement("p");
        empty.className = "person-preview-hint";
        empty.textContent = i18n.t("personPreviewEmpty");
        el.personPreviewGrid.replaceChildren(empty);
        return;
      }
      const tagged = photos.map((ph) => ({ ...ph, _kind: "photo" }));
      tagged.forEach((ph, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "person-preview-thumb";
        btn.title = ph.filename || "";
        const im = document.createElement("img");
        im.loading = "eager";
        im.src = `/api/photo/${ph.id}?thumb=1`;
        im.alt = ph.filename || person.display_name;
        btn.appendChild(im);
        btn.addEventListener("click", () => {
          state.items = tagged;
          openLightbox(idx);
        });
        frag.appendChild(btn);
      });
      el.personPreviewGrid.replaceChildren(frag);
    };

    const sampleIds = Array.isArray(person.sample_photo_ids) ? person.sample_photo_ids : [];
    if (sampleIds.length > 0) {
      renderThumbs(sampleIds.slice(0, 9).map((pid) => ({ id: pid, filename: "" })));
    } else {
      const loading = document.createElement("p");
      loading.className = "person-preview-hint";
      loading.textContent = i18n.t("personPreviewLoading");
      el.personPreviewGrid.replaceChildren(loading);
    }

    el.personPreviewModal.classList.remove("hidden");

    try {
      const data = await apiJson(`/api/people/${person.id}/photos?limit=9`);
      if (token !== personPreviewToken) return;
      renderThumbs(data.results || []);
    } catch {
      if (token !== personPreviewToken) return;
      if (sampleIds.length === 0) {
        renderThumbs([]);
      }
    }
  }

  function renderSimilarPeopleSuggestions(suggestions) {
    if (!suggestions || suggestions.length === 0 || state.peopleSubView === "graph") {
      el.similarPeopleList.replaceChildren();
      syncSimilarPeopleVisibility();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const grp of suggestions) {
      const members = Array.isArray(grp.members) ? grp.members : [];
      if (members.length < 2) continue;

      const checkedIds = new Set(members.map((m) => m.id));
      const box = document.createElement("div");
      box.className = "sim-group-suggestion";

      const head = document.createElement("div");
      head.className = "sim-sug-head";

      const titleWrap = document.createElement("div");
      titleWrap.className = "sim-sug-title-wrap";
      const title = document.createElement("span");
      title.className = "sim-sug-title";
      title.textContent = i18n.t("simGroupSummary", {
        n: members.length,
        pct: grp.max_similarity_pct || 0,
      });
      const hintText = i18n.t("simGroupHint");
      if (hintText) {
        const sub = document.createElement("span");
        sub.className = "sim-sug-sub";
        sub.textContent = hintText;
        titleWrap.append(title, sub);
      } else {
        titleWrap.append(title);
      }

      const actions = document.createElement("div");
      actions.className = "sim-sug-actions";

      const btnToggleAll = document.createElement("button");
      btnToggleAll.type = "button";
      btnToggleAll.className = "btn btn-secondary btn-sm";
      if (members.length < 3) {
        btnToggleAll.classList.add("hidden");
      }

      const btnMerge = document.createElement("button");
      btnMerge.type = "button";
      btnMerge.className = "btn btn-primary btn-sm";

      const btnReject = document.createElement("button");
      btnReject.type = "button";
      btnReject.className = "btn btn-secondary btn-sm";
      btnReject.textContent = i18n.t("simGroupNotSame");

      const grid = document.createElement("div");
      grid.className = "sim-candidates-grid";

      const syncGroupControls = () => {
        const selCount = checkedIds.size;
        btnMerge.disabled = selCount < 2;
        btnMerge.textContent = i18n.t("simGroupMergeSelected", { n: selCount });
        btnToggleAll.textContent = i18n.t(
          selCount === members.length ? "simGroupUnselectAll" : "simGroupSelectAll"
        );
        grid.querySelectorAll(".sim-cand-item").forEach((itemEl) => {
          const mid = Number(itemEl.dataset.pid || 0);
          const isChecked = checkedIds.has(mid);
          itemEl.classList.toggle("is-checked", isChecked);
          const chk = itemEl.querySelector(".sim-cand-check");
          if (chk) chk.textContent = isChecked ? "✓" : "";
        });
      };

      btnToggleAll.addEventListener("click", () => {
        if (checkedIds.size === members.length) {
          checkedIds.clear();
        } else {
          for (const m of members) checkedIds.add(m.id);
        }
        syncGroupControls();
      });

      btnMerge.addEventListener("click", async () => {
        const chosen = members.filter((m) => checkedIds.has(m.id));
        if (chosen.length < 2) return;
        // Prefer named person or highest photo count as merge target.
        const sorted = [...chosen].sort(
          (a, b) =>
            (b.name ? 1 : 0) - (a.name ? 1 : 0) ||
            (b.photo_count || 0) - (a.photo_count || 0)
        );
        const target = sorted[0];
        const sourceIds = sorted.slice(1).map((m) => m.id);
        const resolvedName = sorted.find((m) => m.name)?.name || "";
        try {
          const res = await apiJson("/api/people/merge", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              source_ids: sourceIds,
              target_id: target.id,
              name: resolvedName,
            }),
          });
          const mergedName = res.person?.display_name || target.display_name;
          showToast(
            i18n.getLang() === "en"
              ? `Merged ${chosen.length} groups into "${mergedName}"`
              : `已将 ${chosen.length} 个相似分组合并为「${mergedName}」`
          );
          await Promise.all([pollStatus(), refreshView()]);
        } catch (err) {
          showToast(err.message || (i18n.getLang() === "en" ? "Merge failed" : "合并失败"));
        }
      });

      btnReject.addEventListener("click", async () => {
        const targetIds = checkedIds.size >= 2 ? [...checkedIds] : members.map((m) => m.id);
        try {
          await apiJson("/api/people/reject-merge", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ person_ids: targetIds }),
          });
          box.remove();
          syncSimilarPeopleVisibility();
        } catch (err) {
          showToast(err.message || (i18n.getLang() === "en" ? "Action failed" : "操作失败"));
        }
      });

      for (const m of members) {
        const item = document.createElement("div");
        item.className = "sim-cand-item is-checked";
        item.dataset.pid = String(m.id);

        const chk = document.createElement("span");
        chk.className = "sim-cand-check";
        chk.textContent = "✓";

        const avBtn = document.createElement("button");
        avBtn.type = "button";
        avBtn.className = "sim-cand-avatar-btn";
        avBtn.title = i18n.t("simAvatarTip");
        const im = document.createElement("img");
        im.src = `/api/face/${m.cover_face_id}`;
        im.alt = m.display_name;
        const tip = document.createElement("span");
        tip.className = "sim-cand-avatar-tip";
        tip.textContent = i18n.t("simAvatarTip");
        avBtn.append(im, tip);
        avBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openPersonPreviewModal(m);
        });

        const nm = document.createElement("span");
        nm.className = "sim-cand-name";
        nm.textContent = m.display_name;
        nm.title = m.display_name;

        const meta = document.createElement("div");
        meta.className = "sim-cand-meta";
        const cntSpan = document.createElement("span");
        cntSpan.textContent =
          i18n.getLang() === "en" ? `${m.photo_count}` : `${m.photo_count} 张`;
        const badge = document.createElement("span");
        badge.className = `sim-cand-badge ${m.is_anchor ? "is-anchor" : ""}`;
        badge.textContent = m.is_anchor
          ? i18n.t("simGroupAnchorBadge")
          : `${m.similarity_pct}%`;
        meta.append(cntSpan, badge);

        item.append(chk, avBtn, nm, meta);
        item.addEventListener("click", () => {
          if (checkedIds.has(m.id)) checkedIds.delete(m.id);
          else checkedIds.add(m.id);
          syncGroupControls();
        });
        grid.appendChild(item);
      }

      syncGroupControls();
      actions.append(btnToggleAll, btnMerge, btnReject);
      head.append(titleWrap, actions);
      box.append(head, grid);
      frag.appendChild(box);
    }

    el.similarPeopleList.replaceChildren(frag);
    syncSimilarPeopleVisibility();
  }

  function setEmptyAction(action, label) {
    el.btnEmptyReset.dataset.action = action || "";
    el.btnEmptyReset.classList.toggle("hidden", !action);
    if (label) el.btnEmptyReset.textContent = i18n.t(label);
  }

  function updatePeopleEmptyAction(graph) {
    const facesPack = state.packsCache.find((pack) => pack.id === "faces");
    if (facesPack?.downloading || indexBusy) {
      el.emptyDesc.textContent = i18n.t(
        facesPack?.downloading ? "emptyFacesDownloading" : "emptyPeopleIndexing"
      );
      setEmptyAction(null);
    } else {
      el.emptyDesc.textContent = i18n.t(graph ? "emptyNoGraphDesc" : "emptyNoPeopleDesc");
      if (facesPack && !facesPack.installed) {
        setEmptyAction("packs", "btnEmptyFacePack");
      } else if (graph) {
        setEmptyAction("peopleList", "btnPeopleListView");
      } else {
        setEmptyAction(null);
      }
    }
  }

  function renderPeopleGrid(people) {
    state.items = [];
    state.peopleCache = people || [];
    el.emptyState.classList.toggle("hidden", people.length > 0);
    el.peopleGrid.classList.toggle("hidden", people.length === 0);
    el.gallery.classList.add("hidden");
    el.galleryLowConfidence?.classList.add("hidden");
    el.searchShowMoreWrap?.classList.add("hidden");
    el.similarGroupsList.classList.add("hidden");
    el.loadMoreSentinel.classList.add("hidden");

    if (people.length === 0) {
      el.emptyState.dataset.view = "people-list";
      el.emptyTitle.textContent = i18n.t("emptyNoPeopleTitle");
      updatePeopleEmptyAction(false);
      el.peopleGrid.replaceChildren();
      el.peopleShowMoreWrap?.classList.add("hidden");
      return;
    }

    const highPeople = people.filter((p) => p.confidence !== "low");
    const lowPeople = people.filter((p) => p.confidence === "low");
    const hasTierSplit = highPeople.length > 0 && lowPeople.length > 0;
    const visiblePeople =
      hasTierSplit && !state.showLowConfidencePeople ? highPeople : people;

    const frag = document.createDocumentFragment();
    for (const p of visiblePeople) {
      const card = document.createElement("article");
      card.className = "person-card";
      if (p.confidence === "low") {
        card.classList.add("is-low-confidence");
      }
      card.setAttribute("role", "button");
      card.tabIndex = 0;
      card.dataset.pid = String(p.id);

      const img = document.createElement("img");
      img.className = "person-avatar";
      img.loading = "lazy";
      img.src = `/api/face/${p.cover_face_id}`;
      img.alt = p.display_name;

      const nm = document.createElement("span");
      nm.className = "person-name";
      nm.textContent = p.display_name;

      const cnt = document.createElement("span");
      cnt.className = "person-count";
      cnt.textContent = i18n.t("personPhotoCount", { n: formatNumber(p.photo_count) });

      card.append(img, nm, cnt);
      const activateCard = () => selectPerson(p.id);
      card.addEventListener("click", activateCard);
      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          activateCard();
        }
      });
      frag.appendChild(card);
    }
    el.peopleGrid.replaceChildren(frag);

    if (el.peopleShowMoreWrap && el.btnPeopleShowMore && el.peopleShowMoreLabel) {
      el.peopleShowMoreWrap.classList.toggle("hidden", !hasTierSplit);
      if (hasTierSplit) {
        const expanded = Boolean(state.showLowConfidencePeople);
        el.btnPeopleShowMore.classList.toggle("is-expanded", expanded);
        el.peopleShowMoreLabel.textContent = expanded
          ? i18n.t("showLessLabel")
          : i18n.t("showMoreFmt", { n: formatNumber(lowPeople.length) });
      }
    }
  }

  function pickAutoGraphMinShared(allEdges) {
    if (!allEdges || allEdges.length <= 14) return 1;
    const e2 = allEdges.filter((e) => e.shared_photos >= 2);
    const e3 = allEdges.filter((e) => e.shared_photos >= 3);
    if (e3.length >= 6 && e2.length > 32) return 3;
    if (e2.length >= 4) return 2;
    return 1;
  }

  function syncGraphFilterControls(allNodes, allEdges) {
    if (el.graphFolderSelect) {
      const folderFrag = document.createDocumentFragment();
      const optAll = document.createElement("option");
      optAll.value = "";
      optAll.textContent = i18n.t("graphAllAlbums");
      folderFrag.appendChild(optAll);
      for (const f of state.foldersCache || []) {
        const opt = document.createElement("option");
        opt.value = f.folder;
        opt.textContent = f.name;
        folderFrag.appendChild(opt);
      }
      el.graphFolderSelect.replaceChildren(folderFrag);
      el.graphFolderSelect.value = state.graphFolder || "";
    }

    if (el.graphFocusSelect) {
      const connCounts = new Map();
      for (const e of allEdges || []) {
        connCounts.set(e.source, (connCounts.get(e.source) || 0) + e.shared_photos);
        connCounts.set(e.target, (connCounts.get(e.target) || 0) + e.shared_photos);
      }
      const focusable = (allNodes || [])
        .filter((n) => connCounts.has(n.id))
        .sort(
          (a, b) =>
            (connCounts.get(b.id) || 0) - (connCounts.get(a.id) || 0) ||
            (b.photo_count || 0) - (a.photo_count || 0)
        );
      if (state.graphFocusPersonId && !connCounts.has(state.graphFocusPersonId)) {
        state.graphFocusPersonId = 0;
      }
      const pFrag = document.createDocumentFragment();
      const optAllP = document.createElement("option");
      optAllP.value = "";
      optAllP.textContent = i18n.t("graphAllPeople");
      pFrag.appendChild(optAllP);
      for (const n of focusable) {
        const opt = document.createElement("option");
        opt.value = String(n.id);
        opt.textContent = `${n.display_name} (${formatNumber(n.photo_count)})`;
        pFrag.appendChild(opt);
      }
      el.graphFocusSelect.replaceChildren(pFrag);
      el.graphFocusSelect.value = state.graphFocusPersonId ? String(state.graphFocusPersonId) : "";
    }

    if (el.graphLimitSelect) {
      el.graphLimitSelect.value = String(state.graphMaxNodes || 20);
      el.graphLimitSelect.disabled = Boolean(state.graphFocusPersonId);
    }
  }

  function renderPeopleGraph(graphData) {
    const svg = el.peopleGraphSvg;
    svg.replaceChildren();
    svg.classList.remove("has-focus", "is-panning");
    state.graphController = null;
    el.emptyState.classList.add("hidden");
    el.gallery.classList.add("hidden");
    el.galleryLowConfidence?.classList.add("hidden");
    el.peopleShowMoreWrap?.classList.add("hidden");
    el.searchShowMoreWrap?.classList.add("hidden");
    el.similarGroupsList.classList.add("hidden");
    el.loadMoreSentinel.classList.add("hidden");

    const allNodes = graphData?.nodes || [];
    const allEdges = graphData?.edges || [];
    syncGraphFilterControls(allNodes, allEdges);

    if ((allNodes.length === 0 || allEdges.length === 0) && !state.graphFolder) {
      el.peopleGraphWrap.classList.add("hidden");
      el.emptyState.classList.remove("hidden");
      el.emptyState.dataset.view = "people-graph";
      el.emptyTitle.textContent = i18n.t("emptyNoGraphTitle");
      updatePeopleEmptyAction(true);
      return;
    }

    el.peopleGraphWrap.classList.remove("hidden");

    if (state.graphMinShared === null) {
      state.graphMinShared = pickAutoGraphMinShared(allEdges);
    }
    const minShared = state.graphMinShared;
    el.graphMinSharedGroup.querySelectorAll(".seg-btn").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.min || 1) === minShared);
    });

    const filteredEdges = allEdges.filter((e) => e.shared_photos >= minShared);
    const focusId = Number(state.graphFocusPersonId || 0);
    let visEdges = [];
    let visNodesRaw = [];

    if (focusId > 0) {
      const egoEdges = filteredEdges.filter((e) => e.source === focusId || e.target === focusId);
      const neighborWeight = new Map();
      for (const e of egoEdges) {
        const other = e.source === focusId ? e.target : e.source;
        neighborWeight.set(other, e.shared_photos);
      }
      const topNeighbors = allNodes
        .filter((n) => neighborWeight.has(n.id))
        .sort((a, b) => (neighborWeight.get(b.id) || 0) - (neighborWeight.get(a.id) || 0))
        .slice(0, 24);
      const keepSet = new Set([focusId, ...topNeighbors.map((n) => n.id)]);
      visNodesRaw = allNodes.filter((n) => keepSet.has(n.id));
      visEdges =
        topNeighbors.length <= 16
          ? filteredEdges.filter((e) => keepSet.has(e.source) && keepSet.has(e.target))
          : egoEdges.filter((e) => keepSet.has(e.source) && keepSet.has(e.target));
    } else {
      const connectedIds = new Set();
      const degreeScore = new Map();
      for (const e of filteredEdges) {
        connectedIds.add(e.source);
        connectedIds.add(e.target);
        degreeScore.set(e.source, (degreeScore.get(e.source) || 0) + e.shared_photos);
        degreeScore.set(e.target, (degreeScore.get(e.target) || 0) + e.shared_photos);
      }

      const topNodesRaw = allNodes
        .filter((n) => connectedIds.has(n.id))
        .sort(
          (a, b) =>
            (degreeScore.get(b.id) || 0) - (degreeScore.get(a.id) || 0) ||
            (b.photo_count || 0) - (a.photo_count || 0)
        )
        .slice(0, Math.max(8, Number(state.graphMaxNodes || 20)));
      const topIdSet = new Set(topNodesRaw.map((n) => n.id));
      visEdges = filteredEdges.filter((e) => topIdSet.has(e.source) && topIdSet.has(e.target));
      const activeEdgeIds = new Set();
      for (const e of visEdges) {
        activeEdgeIds.add(e.source);
        activeEdgeIds.add(e.target);
      }
      visNodesRaw = topNodesRaw.filter((n) => activeEdgeIds.has(n.id));
    }

    if (el.graphStats) {
      el.graphStats.textContent = i18n.t("graphStats", {
        nodes: visNodesRaw.length,
        edges: visEdges.length,
      });
    }

    const rect = el.graphCanvasBox.getBoundingClientRect();
    const W = Math.max(760, Math.round(rect.width || 1100));
    const H = Math.max(500, Math.round(rect.height || 580));
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

    const ns = "http://www.w3.org/2000/svg";
    if (visNodesRaw.length === 0 || visEdges.length === 0) {
      const msg = document.createElementNS(ns, "text");
      msg.setAttribute("x", String(W / 2));
      msg.setAttribute("y", String(H / 2));
      msg.setAttribute("text-anchor", "middle");
      msg.setAttribute("fill", "var(--text-sub)");
      msg.setAttribute("font-size", "14");
      msg.textContent = focusId
        ? "当前门槛下该人物暂无符合条件的合照连线，请调低门槛或选回“全部人物”。"
        : state.graphFolder
          ? "该相册当前门槛下暂无多人合照连线，请切回“全部相册”或选“全部”门槛。"
          : `当前「≥${minShared} 合照」下暂无连线，可以点左上角“全部”或调低门槛。`;
      svg.appendChild(msg);
      if (el.btnGraphZoomReset) el.btnGraphZoomReset.textContent = "100%";
      return;
    }

    const logCounts = visNodesRaw.map((n) => Math.log1p(Math.max(1, Number(n.photo_count || 1))));
    const minLog = Math.min(...logCounts);
    const maxLog = Math.max(...logCounts);
    const spanLog = Math.max(0.45, maxLog - minLog);
    const maxPhotos = Math.max(1, ...visNodesRaw.map((n) => Number(n.photo_count || 1)));
    const nodes = visNodesRaw.map((n, idx) => {
      const cnt = Math.max(1, Number(n.photo_count || 1));
      const rel = (logCounts[idx] - minLog) / spanLog;
      const absBoost = Math.min(1, Math.log1p(cnt) / Math.log1p(Math.max(25, maxPhotos)));
      const weight = rel * 0.72 + absBoost * 0.28;
      const baseR = Math.round(18 + weight * 36); // 18px .. 54px clear visual hierarchy
      return {
        ...n,
        x: 0,
        y: 0,
        r: focusId > 0 && n.id === focusId ? Math.max(baseR, 42) : baseR,
      };
    });
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Build adjacency list & connected components so separate social circles pack cleanly
    const adj = new Map(nodes.map((n) => [n.id, []]));
    for (const e of visEdges) {
      adj.get(e.source)?.push(e.target);
      adj.get(e.target)?.push(e.source);
    }

    const visited = new Set();
    const components = [];
    for (const n of nodes) {
      if (visited.has(n.id)) continue;
      const queue = [n.id];
      visited.add(n.id);
      const compNodes = [];
      while (queue.length > 0) {
        const cur = queue.shift();
        const curNode = nodeById.get(cur);
        if (curNode) compNodes.push(curNode);
        for (const nxt of adj.get(cur) || []) {
          if (!visited.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
      }
      components.push(compNodes);
    }
    components.sort((a, b) => b.length - a.length);

    if (focusId > 0 && nodeById.has(focusId)) {
      const centerNode = nodeById.get(focusId);
      centerNode.x = 0;
      centerNode.y = 0;
      const others = nodes.filter((n) => n.id !== focusId);
      const innerCount = Math.min(others.length, 10);
      const rInner = Math.max(200, innerCount * 42);
      const rOuter = rInner + 150;
      others.forEach((n, idx) => {
        if (idx < innerCount) {
          const ang = (2 * Math.PI * idx) / Math.max(1, innerCount) - Math.PI / 2;
          n.x = Math.cos(ang) * rInner;
          n.y = Math.sin(ang) * rInner;
        } else {
          const outerCount = others.length - innerCount;
          const ang = (2 * Math.PI * (idx - innerCount)) / Math.max(1, outerCount) - Math.PI / 3;
          n.x = Math.cos(ang) * rOuter;
          n.y = Math.sin(ang) * rOuter;
        }
      });
    } else {
      // Deterministic force layout per component (unclamped local space + collision guard)
      const compBoxes = [];
      for (const comp of components) {
        const compIds = new Set(comp.map((n) => n.id));
        const compEdges = visEdges.filter((e) => compIds.has(e.source) && compIds.has(e.target));
        const radius0 = comp.length <= 2 ? 105 : Math.max(155, comp.length * 46);
        comp.forEach((n, idx) => {
          const ang = (2 * Math.PI * idx) / Math.max(1, comp.length);
          n.x = Math.cos(ang) * radius0;
          n.y = Math.sin(ang) * radius0;
        });

        const iters = comp.length > 2 ? 220 : 60;
        for (let iter = 0; iter < iters; iter++) {
          for (let i = 0; i < comp.length; i++) {
            for (let j = i + 1; j < comp.length; j++) {
              const a = comp[i];
              const b = comp[j];
              let dx = b.x - a.x;
              let dy = b.y - a.y;
              if (Math.abs(dx) < 0.01 && Math.abs(dy) < 0.01) {
                dx = 0.7;
                dy = 0.5;
              }
              const d2 = Math.max(400, dx * dx + dy * dy);
              const dist = Math.sqrt(d2);
              const push = 36000 / d2;
              const fx = (dx / dist) * push;
              const fy = (dy / dist) * push;
              a.x -= fx;
              a.y -= fy;
              b.x += fx;
              b.y += fy;
            }
          }
          for (const e of compEdges) {
            const a = nodeById.get(e.source);
            const b = nodeById.get(e.target);
            if (!a || !b) continue;
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
            const desired = Math.max(165, 250 - Math.min(72, Math.log2(e.shared_photos + 1) * 28));
            const pull = (dist - desired) * 0.042;
            a.x += (dx / dist) * pull;
            a.y += (dy / dist) * pull;
            b.x -= (dx / dist) * pull;
            b.y -= (dy / dist) * pull;
          }
          for (const n of comp) {
            n.x *= 0.992;
            n.y *= 0.992;
          }
          // Strict minimum distance every tick to prevent clumping & label collisions
          for (let i = 0; i < comp.length; i++) {
            for (let j = i + 1; j < comp.length; j++) {
              const a = comp[i];
              const b = comp[j];
              const dx = b.x - a.x || 0.6;
              const dy = b.y - a.y || 0.4;
              const dist = Math.max(0.1, Math.sqrt(dx * dx + dy * dy));
              const minDist = a.r + b.r + 78;
              if (dist < minDist) {
                const sep = (minDist - dist) * 0.52;
                a.x -= (dx / dist) * sep;
                a.y -= (dy / dist) * sep;
                b.x += (dx / dist) * sep;
                b.y += (dy / dist) * sep;
              }
            }
          }
        }

        // Final pure collision relaxation pass
        for (let pass = 0; pass < 14; pass++) {
          for (let i = 0; i < comp.length; i++) {
            for (let j = i + 1; j < comp.length; j++) {
              const a = comp[i];
              const b = comp[j];
              const dx = b.x - a.x || 0.6;
              const dy = b.y - a.y || 0.4;
              const dist = Math.max(0.1, Math.sqrt(dx * dx + dy * dy));
              const minDist = a.r + b.r + 78;
              if (dist < minDist) {
                const sep = (minDist - dist) * 0.56;
                a.x -= (dx / dist) * sep;
                a.y -= (dy / dist) * sep;
                b.x += (dx / dist) * sep;
                b.y += (dy / dist) * sep;
              }
            }
          }
        }

        let minX = Infinity;
        let maxX = -Infinity;
        let minY = Infinity;
        let maxY = -Infinity;
        for (const n of comp) {
          minX = Math.min(minX, n.x - n.r - 44);
          maxX = Math.max(maxX, n.x + n.r + 44);
          minY = Math.min(minY, n.y - n.r - 24);
          maxY = Math.max(maxY, n.y + n.r + 50);
        }
        compBoxes.push({ comp, minX, minY, w: maxX - minX, h: maxY - minY });
      }

      // Shelf-pack multiple connected components cleanly into a widescreen aspect ratio
      const totalArea = compBoxes.reduce((acc, b) => acc + b.w * b.h, 0);
      const maxRowW = Math.max(1080, Math.sqrt(totalArea) * 1.85);
      const gap = 82;
      let curX = 0;
      let curY = 0;
      let rowH = 0;
      for (const box of compBoxes) {
        if (curX > 0 && curX + box.w > maxRowW) {
          curX = 0;
          curY += rowH + gap;
          rowH = 0;
        }
        const offX = curX - box.minX;
        const offY = curY - box.minY;
        for (const n of box.comp) {
          n.x += offX;
          n.y += offY;
        }
        curX += box.w + gap;
        rowH = Math.max(rowH, box.h);
      }
    }

    const defs = document.createElementNS(ns, "defs");
    for (const n of nodes) {
      const cp = document.createElementNS(ns, "clipPath");
      cp.id = `gclip-${n.id}`;
      const c = document.createElementNS(ns, "circle");
      c.setAttribute("cx", "0");
      c.setAttribute("cy", "0");
      c.setAttribute("r", String(n.r - 2));
      cp.appendChild(c);
      defs.appendChild(cp);
    }
    svg.appendChild(defs);

    const world = document.createElementNS(ns, "g");
    world.id = "graphWorld";
    const edgesLayer = document.createElementNS(ns, "g");
    const nodesLayer = document.createElementNS(ns, "g");
    world.append(edgesLayer, nodesLayer);
    svg.appendChild(world);

    const view = state.graphView;
    const applyWorldTransform = () => {
      world.setAttribute("transform", `translate(${view.tx},${view.ty}) scale(${view.scale})`);
      if (el.btnGraphZoomReset) {
        el.btnGraphZoomReset.textContent = `${Math.round(view.scale * 100)}%`;
      }
    };

    const fitGraphToView = () => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const n of nodes) {
        minX = Math.min(minX, n.x - n.r - 44);
        maxX = Math.max(maxX, n.x + n.r + 44);
        minY = Math.min(minY, n.y - n.r - 24);
        maxY = Math.max(maxY, n.y + n.r + 48);
      }
      const bw = Math.max(120, maxX - minX);
      const bh = Math.max(120, maxY - minY);
      const padX = 56;
      const padTop = 36;
      const padBottom = 64;
      const availH = Math.max(160, H - padTop - padBottom);
      const s = Math.max(0.28, Math.min(1.15, Math.min((W - padX) / bw, availH / bh)));
      view.scale = s;
      view.tx = (W - bw * s) / 2 - minX * s;
      view.ty = padTop + (availH - bh * s) / 2 - minY * s;
      applyWorldTransform();
    };

    const edgeEls = [];
    const nodeEdgeMap = new Map(nodes.map((n) => [n.id, []]));
    const showDefaultPills = (focusId > 0 && visEdges.length <= 24) || visEdges.length <= 12;

    for (let eIdx = 0; eIdx < visEdges.length; eIdx++) {
      const e = visEdges[eIdx];
      const a = nodeById.get(e.source);
      const b = nodeById.get(e.target);
      if (!a || !b) continue;

      const g = document.createElementNS(ns, "g");
      g.classList.add("graph-edge-group");
      if (showDefaultPills || (focusId > 0 && (e.source === focusId || e.target === focusId))) {
        g.classList.add("show-pill");
      }

      const hitPath = document.createElementNS(ns, "path");
      hitPath.classList.add("graph-edge-hit");

      const linePath = document.createElementNS(ns, "path");
      linePath.classList.add("graph-edge-line");
      linePath.setAttribute(
        "stroke-width",
        String(Math.min(5.5, 1.4 + Math.sqrt(e.shared_photos) * 0.72))
      );
      linePath.setAttribute("stroke-opacity", showDefaultPills ? "0.62" : "0.42");

      const pill = document.createElementNS(ns, "g");
      pill.classList.add("graph-edge-pill");
      const labelTxt = i18n.t("graphEdgePill", { n: e.shared_photos });
      const pillW = Math.max(52, labelTxt.length * 8 + 16);
      const rectBg = document.createElementNS(ns, "rect");
      rectBg.setAttribute("width", String(pillW));
      rectBg.setAttribute("height", "20");
      rectBg.setAttribute("x", String(-pillW / 2));
      rectBg.setAttribute("y", "-10");
      rectBg.setAttribute("rx", "10");
      const txt = document.createElementNS(ns, "text");
      txt.textContent = labelTxt;
      pill.append(rectBg, txt);

      g.append(hitPath, linePath, pill);
      const curveSign = eIdx % 2 === 0 ? 1 : -1;
      const item = { e, a, b, g, hitPath, linePath, pill, curveSign };
      g.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openCoPhotos(a, b);
      });
      edgesLayer.appendChild(g);
      edgeEls.push(item);
      nodeEdgeMap.get(a.id)?.push(item);
      nodeEdgeMap.get(b.id)?.push(item);
    }

    const updateEdgeGeometry = (item) => {
      const ax = item.a.x;
      const ay = item.a.y;
      const bx = item.b.x;
      const by = item.b.y;
      const dx = bx - ax;
      const dy = by - ay;
      const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
      const curve = Math.min(28, dist * 0.11) * item.curveSign;
      const nx = -dy / dist;
      const ny = dx / dist;
      const qx = (ax + bx) / 2 + nx * curve;
      const qy = (ay + by) / 2 + ny * curve;
      const dStr = `M ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${qx.toFixed(1)} ${qy.toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`;
      item.hitPath.setAttribute("d", dStr);
      item.linePath.setAttribute("d", dStr);
      const mx = 0.25 * ax + 0.5 * qx + 0.25 * bx;
      const my = 0.25 * ay + 0.5 * qy + 0.25 * by;
      item.pill.setAttribute("transform", `translate(${mx.toFixed(1)},${my.toFixed(1)})`);
    };

    const syncAllEdges = () => {
      for (const item of edgeEls) updateEdgeGeometry(item);
    };
    const syncIncidentEdges = (nodeId) => {
      for (const item of nodeEdgeMap.get(nodeId) || []) {
        updateEdgeGeometry(item);
      }
    };
    syncAllEdges();

    const nodeGroupMap = new Map();
    const clearFocus = () => {
      svg.classList.remove("has-focus");
      for (const ng of nodeGroupMap.values()) {
        ng.classList.remove("is-focused", "is-neighbor");
      }
      for (const item of edgeEls) {
        item.g.classList.remove("is-active");
      }
    };

    const focusNode = (focusId) => {
      svg.classList.add("has-focus");
      nodeGroupMap.get(focusId)?.classList.add("is-focused");
      for (const item of nodeEdgeMap.get(focusId) || []) {
        item.g.classList.add("is-active");
        const otherId = item.a.id === focusId ? item.b.id : item.a.id;
        nodeGroupMap.get(otherId)?.classList.add("is-neighbor");
      }
    };

    const focusEdge = (item) => {
      svg.classList.add("has-focus");
      item.g.classList.add("is-active");
      nodeGroupMap.get(item.a.id)?.classList.add("is-neighbor");
      nodeGroupMap.get(item.b.id)?.classList.add("is-neighbor");
    };

    for (const item of edgeEls) {
      item.g.addEventListener("pointerenter", () => {
        if (!dragState.mode) focusEdge(item);
      });
      item.g.addEventListener("pointerleave", () => {
        if (!dragState.mode) clearFocus();
      });
    }

    for (const n of nodes) {
      const g = document.createElementNS(ns, "g");
      g.classList.add("graph-node");
      g.dataset.nid = String(n.id);
      g.setAttribute("transform", `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`);

      const ring = document.createElementNS(ns, "circle");
      ring.classList.add("graph-node-ring");
      ring.setAttribute("r", String(n.r));

      const img = document.createElementNS(ns, "image");
      img.classList.add("graph-node-avatar");
      img.setAttribute("href", `/api/face/${n.cover_face_id}`);
      img.setAttribute("x", String(-(n.r - 2)));
      img.setAttribute("y", String(-(n.r - 2)));
      img.setAttribute("width", String((n.r - 2) * 2));
      img.setAttribute("height", String((n.r - 2) * 2));
      img.setAttribute("preserveAspectRatio", "xMidYMid slice");
      img.setAttribute("clip-path", `url(#gclip-${n.id})`);

      const hit = document.createElementNS(ns, "circle");
      hit.classList.add("graph-node-hit");
      hit.setAttribute("r", String(n.r + 5));

      const dispName = String(n.display_name || "人物");
      const pillW = Math.max(48, dispName.length * 10.5 + 16);
      const labelBg = document.createElementNS(ns, "rect");
      labelBg.classList.add("graph-node-label-bg");
      labelBg.setAttribute("x", String(-pillW / 2));
      labelBg.setAttribute("y", String(n.r + 6));
      labelBg.setAttribute("width", String(pillW));
      labelBg.setAttribute("height", "20");
      labelBg.setAttribute("rx", "10");

      const label = document.createElementNS(ns, "text");
      label.classList.add("graph-node-label");
      label.setAttribute("y", String(n.r + 16));
      label.textContent = dispName;

      g.append(ring, img, hit, labelBg, label);
      nodesLayer.appendChild(g);
      nodeGroupMap.set(n.id, g);

      g.addEventListener("pointerenter", () => {
        if (!dragState.mode) focusNode(n.id);
      });
      g.addEventListener("pointerleave", () => {
        if (!dragState.mode) clearFocus();
      });
    }

    // Unified SVG pointer drag (moves nodes seamlessly without native image-drag interception) + pan + wheel zoom
    const dragState = {
      mode: null, // "node" | "pan" | null
      pointerId: null,
      node: null,
      nodeEl: null,
      lastX: 0,
      lastY: 0,
      totalDist: 0,
    };

    svg.ondragstart = (ev) => {
      ev.preventDefault();
      return false;
    };

    svg.onpointerdown = (ev) => {
      if (ev.button !== 0) return;
      const nodeEl = ev.target.closest(".graph-node");
      if (nodeEl) {
        const nid = Number(nodeEl.dataset.nid || 0);
        const nodeObj = nodeById.get(nid);
        if (!nodeObj) return;
        ev.preventDefault();
        clearFocus();
        focusNode(nid);
        nodeEl.classList.add("is-dragging");
        dragState.mode = "node";
        dragState.pointerId = ev.pointerId;
        dragState.node = nodeObj;
        dragState.nodeEl = nodeEl;
        dragState.lastX = ev.clientX;
        dragState.lastY = ev.clientY;
        dragState.totalDist = 0;
        svg.setPointerCapture(ev.pointerId);
        return;
      }
      if (ev.target.closest(".graph-edge-group")) {
        return;
      }
      ev.preventDefault();
      dragState.mode = "pan";
      dragState.pointerId = ev.pointerId;
      dragState.lastX = ev.clientX;
      dragState.lastY = ev.clientY;
      dragState.totalDist = 0;
      svg.classList.add("is-panning");
      svg.setPointerCapture(ev.pointerId);
    };

    svg.onpointermove = (ev) => {
      if (!dragState.mode || ev.pointerId !== dragState.pointerId) return;
      const dx = ev.clientX - dragState.lastX;
      const dy = ev.clientY - dragState.lastY;
      dragState.lastX = ev.clientX;
      dragState.lastY = ev.clientY;
      dragState.totalDist += Math.hypot(dx, dy);

      const box = svg.getBoundingClientRect();
      const vbScaleX = W / Math.max(1, box.width);
      const vbScaleY = H / Math.max(1, box.height);
      const vdx = dx * vbScaleX;
      const vdy = dy * vbScaleY;

      if (dragState.mode === "node" && dragState.node && dragState.nodeEl) {
        dragState.node.x += vdx / Math.max(0.1, view.scale);
        dragState.node.y += vdy / Math.max(0.1, view.scale);
        dragState.nodeEl.setAttribute(
          "transform",
          `translate(${dragState.node.x.toFixed(1)},${dragState.node.y.toFixed(1)})`
        );
        syncIncidentEdges(dragState.node.id);
      } else if (dragState.mode === "pan") {
        view.tx += vdx;
        view.ty += vdy;
        applyWorldTransform();
      }
    };

    const endDrag = (ev) => {
      if (!dragState.mode || ev.pointerId !== dragState.pointerId) return;
      const wasMode = dragState.mode;
      const movedDist = dragState.totalDist;
      const targetNode = dragState.node;
      if (dragState.nodeEl) dragState.nodeEl.classList.remove("is-dragging");
      svg.classList.remove("is-panning");
      try {
        if (svg.hasPointerCapture(ev.pointerId)) {
          svg.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // Ignore release errors when pointer already detached.
      }
      dragState.mode = null;
      dragState.pointerId = null;
      dragState.node = null;
      dragState.nodeEl = null;

      if (wasMode === "node" && targetNode && movedDist <= 5) {
        selectPerson(targetNode.id);
      }
    };

    svg.onpointerup = endDrag;
    svg.onpointercancel = endDrag;

    const zoomAtPoint = (factor, clientX, clientY) => {
      const box = svg.getBoundingClientRect();
      const vx = ((clientX - box.left) / Math.max(1, box.width)) * W;
      const vy = ((clientY - box.top) / Math.max(1, box.height)) * H;
      const nextScale = Math.max(0.25, Math.min(2.8, view.scale * factor));
      const ratio = nextScale / view.scale;
      view.tx = vx - (vx - view.tx) * ratio;
      view.ty = vy - (vy - view.ty) * ratio;
      view.scale = nextScale;
      applyWorldTransform();
    };

    svg.onwheel = (ev) => {
      ev.preventDefault();
      const factor = ev.deltaY < 0 ? 1.12 : 1 / 1.12;
      zoomAtPoint(factor, ev.clientX, ev.clientY);
    };

    state.graphController = {
      zoomBy: (factor) => {
        const box = svg.getBoundingClientRect();
        zoomAtPoint(factor, box.left + box.width / 2, box.top + box.height / 2);
      },
      resetZoom: () => {
        const box = svg.getBoundingClientRect();
        const factor = 1 / Math.max(0.1, view.scale);
        zoomAtPoint(factor, box.left + box.width / 2, box.top + box.height / 2);
      },
      fitToView: fitGraphToView,
    };

    fitGraphToView();
  }

  function buildPhotoCard(p, idx, { isVideos = false, isGroupCard = false } = {}) {
    const card = document.createElement("article");
    const isSel = !isVideos && state.selectMode && state.selectedPhotoIds.includes(p.id);
    card.className = `photo-card ${!isVideos && state.selectMode ? "in-select-mode " : ""}${isSel ? "is-selected" : ""}`;
    card.tabIndex = 0;
    if (!isVideos) {
      card.dataset.pid = String(p.id);
    }

    const img = document.createElement("img");
    img.loading = idx < 12 ? "eager" : "lazy";
    img.decoding = "async";
    img.src = isVideos
      ? `/api/video/frame/${p.best_frame_id}`
      : `/api/photo/${p.id}?thumb=1`;
    img.alt = p.filename;
    if (!isGroupCard && state.aspect === "natural" && p.width && p.height) {
      img.width = p.width;
      img.height = p.height;
    }
    img.draggable = false;
    card.appendChild(img);
    attachMediaDragOut(card, p, img, { isVideo: isVideos });

    const stackCount = Number(p.similar_stack_count || 1);
    if (isGroupCard && p.recommended) {
      const rec = document.createElement("span");
      rec.className = "rec-badge";
      rec.textContent = i18n.t("cardRecommended");
      card.appendChild(rec);
    } else if (!isVideos && !isGroupCard && stackCount > 1) {
      card.classList.add("is-folded-stack");
      const sbadge = document.createElement("button");
      sbadge.type = "button";
      sbadge.className = "stack-badge";
      sbadge.textContent = i18n.t("cardStackBadge", { n: stackCount });
      sbadge.title = i18n.t("cardStackBadge", { n: stackCount });
      sbadge.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openLightbox(idx);
      });
      card.appendChild(sbadge);
    } else if (isVideos) {
      const vbadge = document.createElement("span");
      vbadge.className = "video-badge";
      vbadge.textContent =
        typeof p.match_pct === "number"
          ? `▶ ${formatDuration(p.best_timestamp_sec)} / ${formatDuration(p.duration_sec)}`
          : `▶ ${formatDuration(p.duration_sec)}`;
      card.appendChild(vbadge);
    } else if (p.flaw && isFlawsMode()) {
      const fbadge = document.createElement("span");
      fbadge.className = "flaw-badge";
      fbadge.textContent = p.flaw.detail_label;
      card.appendChild(fbadge);
    }

    if (typeof p.match_pct === "number") {
      if (p.confidence === "low") {
        card.classList.add("is-low-confidence");
      }
      const badge = document.createElement("span");
      badge.className = "match-badge";
      badge.textContent = i18n.t("cardMatchBadge", { pct: p.match_pct });
      card.appendChild(badge);
    }

    if (!isVideos && !isGroupCard && state.query && p.ocr_text) {
      const ocrSnippet = buildOcrCardSnippet(p.ocr_text, state.query);
      if (ocrSnippet) {
        card.appendChild(ocrSnippet);
      }
    }

    if (!isVideos) {
      if (p.rejected) {
        card.classList.add("is-rejected");
        const rbadge = document.createElement("span");
        rbadge.className = "card-cull-badge is-rejected";
        rbadge.textContent = i18n.t("cardRejectedBadge");
        card.appendChild(rbadge);
      } else if (Number(p.rating || 0) > 0) {
        const sbadge = document.createElement("span");
        sbadge.className = "card-cull-badge";
        sbadge.textContent = "★".repeat(Math.min(5, Number(p.rating)));
        card.appendChild(sbadge);
      }
    }

    const overlay = document.createElement("div");
    overlay.className = "card-overlay";

    const info = document.createElement("div");
    info.className = "card-info";
    const albumEl = document.createElement("span");
    albumEl.className = "card-album";
    albumEl.textContent = isGroupCard ? p.filename : p.album_name || (i18n.getLang() === "en" ? "Album" : "相册");
    const dateEl = document.createElement("span");
    dateEl.className = "card-date";
    dateEl.textContent = isGroupCard
      ? `${p.width || "-"}×${p.height || "-"} · ${formatSize(p.size_bytes)}`
      : (p.taken_at || "").slice(0, 10);
    info.append(albumEl, dateEl);

    const btns = document.createElement("div");
    btns.className = "card-btns";

    if (isFlawsMode() && !isVideos) {
      const keepBtn = document.createElement("button");
      keepBtn.type = "button";
      keepBtn.className = "card-action";
      keepBtn.textContent = i18n.t("cardActionIgnore");
      keepBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        dismissFlaw(p.id);
      });
      btns.appendChild(keepBtn);
    }

    if (!isVideos && !isGroupCard) {
      const simBtn = document.createElement("button");
      simBtn.type = "button";
      simBtn.className = "card-action";
      simBtn.textContent = i18n.t("cardActionSimilar");
      simBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        startSimilarSearch(p);
      });
      btns.appendChild(simBtn);
    } else if (isVideos) {
      const playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "card-action";
      playBtn.textContent = i18n.t("cardActionPlay");
      playBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        openLightbox(idx);
      });
      btns.appendChild(playBtn);
    }

    const revBtn = document.createElement("button");
    revBtn.type = "button";
    revBtn.className = "card-action";
    revBtn.textContent = i18n.t("cardActionReveal");
    revBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      revealItem(p.id, isVideos, p.path || "");
    });
    btns.appendChild(revBtn);

    if (!isVideos) {
      const selChk = document.createElement("span");
      selChk.className = `card-select-check ${state.selectMode ? "" : "hidden"}`;
      selChk.textContent = state.selectedPhotoIds.includes(p.id) ? "✓" : "";
      card.appendChild(selChk);

      if (!isGroupCard) {
        const starBtn = document.createElement("button");
        starBtn.type = "button";
        starBtn.className = `card-star-btn ${p.is_favorite ? "active" : ""}`;
        starBtn.title = i18n.t(p.is_favorite ? "btnLbFavoriteOn" : "btnLbFavoriteOff");
        starBtn.textContent = p.is_favorite ? "★" : "☆";
        starBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          toggleFavoritePhoto(p, !Boolean(p.is_favorite), starBtn);
        });
        card.appendChild(starBtn);
      }
    }

    overlay.append(info, btns);
    card.appendChild(overlay);

    if (!isGroupCard) {
      card.addEventListener("click", () => {
        if (!isVideos && state.selectMode) {
          togglePhotoSelection(p.id);
          return;
        }
        openLightbox(idx);
      });
      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          if (!isVideos && state.selectMode) {
            togglePhotoSelection(p.id);
            return;
          }
          openLightbox(idx);
        }
      });
    }
    return card;
  }

  function renderGallery(items, isVideos = false, append = false) {
    const tagged = items.map((item) => ({ ...item, _kind: isVideos ? "video" : "photo" }));
    const baseIdx = append ? state.items.length : 0;
    if (append) {
      state.items.push(...tagged);
    } else {
      state.items = tagged;
    }

    el.peopleGrid.classList.add("hidden");
    el.peopleShowMoreWrap?.classList.add("hidden");
    el.peopleGraphWrap.classList.add("hidden");
    el.similarGroupsList.classList.add("hidden");
    el.collectionsGrid?.classList.add("hidden");
    const hasFoldedLow = Boolean(state.query) && state.lowConfidenceSearchCount > 0;
    el.emptyState.classList.toggle("hidden", state.items.length > 0 || hasFoldedLow);
    el.gallery.classList.toggle("hidden", state.items.length === 0);

    if (state.items.length === 0) {
      if (hasFoldedLow) {
        el.gallery.replaceChildren();
        updateSaveAsCollectionBtn();
        return;
      }
      el.emptyState.dataset.view = "gallery";
      setEmptyAction("reset", "btnEmptyReset");
      if (isFlawsMode()) {
        el.emptyTitle.textContent = i18n.t("emptyNoFlawsTitle");
        el.emptyDesc.textContent = i18n.t("emptyNoFlawsDesc");
      } else if (isVideos) {
        el.emptyTitle.textContent = i18n.t(
          state.query ? "emptyNoVideosQueryTitle" : "emptyNoVideosTitle"
        );
        el.emptyDesc.textContent = i18n.t("emptyNoVideosDesc");
      } else if (state.tab === "screenshots" && !state.query) {
        el.emptyTitle.textContent = i18n.t("emptyScreenshotsTitle");
        el.emptyDesc.textContent = i18n.t("emptyScreenshotsDesc");
      } else if (
        state.totals.photos === 0 &&
        !state.query &&
        !state.folder &&
        !state.favoritesOnly &&
        !state.activeTag &&
        !state.activeLocation &&
        state.tab === "photos"
      ) {
        el.emptyTitle.textContent = i18n.t("emptyNoFolderTitle");
        el.emptyDesc.textContent = i18n.t("emptyNoFolderDesc");
        setEmptyAction("folder", "btnEmptyPickFolder");
      } else {
        el.emptyTitle.textContent = i18n.t(
          state.query ? "emptyNoPhotosQueryTitle" : "emptyNoPhotosTitle"
        );
        el.emptyDesc.textContent = i18n.t("emptyNoPhotosDesc");
      }
      el.gallery.replaceChildren();
      updateSaveAsCollectionBtn();
      return;
    }

    const fragment = document.createDocumentFragment();
    tagged.forEach((p, localIdx) => {
      fragment.appendChild(buildPhotoCard(p, baseIdx + localIdx, { isVideos }));
    });
    if (append) {
      el.gallery.appendChild(fragment);
    } else {
      el.gallery.replaceChildren(fragment);
    }
    updateSaveAsCollectionBtn();
  }

  function renderCollectionsGrid(collections) {
    if (!el.collectionsGrid) return;
    el.gallery.classList.add("hidden");
    el.galleryLowConfidence?.classList.add("hidden");
    el.peopleGrid.classList.add("hidden");
    el.peopleShowMoreWrap?.classList.add("hidden");
    el.searchShowMoreWrap?.classList.add("hidden");
    el.peopleGraphWrap.classList.add("hidden");
    el.similarGroupsList.classList.add("hidden");

    const list = Array.isArray(collections) ? collections : [];
    el.emptyState.classList.toggle("hidden", list.length > 0);
    el.collectionsGrid.classList.toggle("hidden", list.length === 0);

    if (list.length === 0) {
      el.emptyState.dataset.view = "collections";
      setEmptyAction("newCollection", "btnNewCollection");
      el.emptyTitle.textContent = i18n.t("emptyCollectionsTitle");
      el.emptyDesc.textContent = i18n.t("emptyCollectionsDesc");
      el.collectionsGrid.replaceChildren();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const col of list) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "collection-card";
      card.dataset.collectionId = String(col.id);

      const covers = Array.isArray(col.cover_photo_ids) ? col.cover_photo_ids : [];
      const mosaic = document.createElement("div");
      mosaic.className = `collection-mosaic ${covers.length === 1 ? "is-single" : ""}`;
      if (covers.length === 0) {
        const emp = document.createElement("div");
        emp.className = "collection-mosaic-empty";
        emp.textContent = i18n.t("collectionPhotoCount", { n: 0 });
        mosaic.appendChild(emp);
      } else {
        const slots = covers.length === 1 ? 1 : 4;
        for (let i = 0; i < slots; i += 1) {
          const cell = document.createElement("div");
          cell.className = "collection-mosaic-cell";
          const pid = covers[i];
          if (pid) {
            const im = document.createElement("img");
            im.loading = "lazy";
            im.decoding = "async";
            im.src = `/api/photo/${pid}?thumb=1`;
            im.alt = col.name;
            cell.appendChild(im);
          }
          mosaic.appendChild(cell);
        }
      }

      const body = document.createElement("div");
      body.className = "collection-card-body";
      const title = document.createElement("span");
      title.className = "collection-card-title";
      title.textContent = col.name;
      const cnt = document.createElement("span");
      cnt.className = "collection-card-count";
      cnt.textContent = i18n.t("collectionPhotoCount", { n: formatNumber(col.photo_count || 0) });
      body.append(title, cnt);

      card.append(mosaic, body);
      card.addEventListener("click", () => openCollection(col.id));
      frag.appendChild(card);
    }
    el.collectionsGrid.replaceChildren(frag);
  }

  function renderSimilarGroups(groups, append = false) {
    if (append) {
      state.similarGroups.push(...groups);
    } else {
      state.similarGroups = [...groups];
    }
    el.gallery.classList.add("hidden");
    el.galleryLowConfidence?.classList.add("hidden");
    el.peopleGrid.classList.add("hidden");
    el.peopleShowMoreWrap?.classList.add("hidden");
    el.searchShowMoreWrap?.classList.add("hidden");
    el.peopleGraphWrap.classList.add("hidden");
    el.emptyState.classList.toggle("hidden", state.similarGroups.length > 0);
    el.similarGroupsList.classList.toggle("hidden", state.similarGroups.length === 0);

    if (state.similarGroups.length === 0) {
      el.emptyState.dataset.view = "similar";
      setEmptyAction("reset", "btnEmptyBackPhotos");
      el.emptyTitle.textContent = i18n.t("emptyNoSimilarTitle");
      el.emptyDesc.textContent = i18n.t("emptyNoSimilarDesc");
      el.similarGroupsList.replaceChildren();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const grp of groups) {
      const box = document.createElement("article");
      box.className = "sim-group-card";
      box.dataset.groupKey = grp.group_key;

      const head = document.createElement("div");
      head.className = "sim-group-head";

      const titleWrap = document.createElement("div");
      const title = document.createElement("span");
      title.className = "sim-group-title";
      title.textContent = i18n.t("groupTitle", { n: grp.count, pct: grp.similarity_pct });
      const meta = document.createElement("span");
      meta.className = "sim-group-meta";
      meta.textContent = ` · ${(grp.taken_at || "").slice(0, 10)}`;
      titleWrap.append(title, meta);

      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "btn btn-secondary btn-sm";
      dismissBtn.textContent = i18n.t("btnDismissGroup");
      dismissBtn.addEventListener("click", async () => {
        try {
          await apiJson("/api/similar-groups/dismiss", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ group_key: grp.group_key }),
          });
          box.remove();
          state.similarGroups = state.similarGroups.filter((g) => g.group_key !== grp.group_key);
          showToast(i18n.getLang() === "en" ? "Ignored similar group" : "已忽略该相似照片组");
          await pollStatus();
          if (state.similarGroups.length === 0) refreshView();
        } catch (err) {
          showToast(err.message || (i18n.getLang() === "en" ? "Failed to ignore group" : "忽略分组失败"));
        }
      });

      const headBtns = document.createElement("div");
      headBtns.style.display = "flex";
      headBtns.style.gap = "8px";
      if (Array.isArray(grp.photos) && grp.photos.length >= 2) {
        const cmpBtn = document.createElement("button");
        cmpBtn.type = "button";
        cmpBtn.className = "btn btn-primary btn-sm";
        cmpBtn.textContent = i18n.t("btnCompareGroup");
        cmpBtn.addEventListener("click", () => openCompareModal(grp.photos.slice(0, 4)));
        headBtns.appendChild(cmpBtn);
      }
      headBtns.appendChild(dismissBtn);
      head.append(titleWrap, headBtns);

      const grid = document.createElement("div");
      grid.className = "sim-group-grid";
      const taggedPhotos = (grp.photos || []).map((ph) => ({ ...ph, _kind: "photo" }));
      taggedPhotos.forEach((ph, idx) => {
        const card = buildPhotoCard(ph, idx, { isGroupCard: true });
        card.addEventListener("click", () => {
          if (state.selectMode) {
            togglePhotoSelection(ph.id);
            return;
          }
          state.items = taggedPhotos;
          openLightbox(idx);
        });
        card.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            if (state.selectMode) {
              togglePhotoSelection(ph.id);
              return;
            }
            state.items = taggedPhotos;
            openLightbox(idx);
          }
        });
        grid.appendChild(card);
      });

      box.append(head, grid);
      frag.appendChild(box);
    }

    if (append) {
      el.similarGroupsList.appendChild(frag);
    } else {
      el.similarGroupsList.replaceChildren(frag);
    }
  }

  function resetLowConfidenceGallery() {
    state.showLowConfidenceSearch = false;
    state.lowConfidenceSearchCount = 0;
    state.lowConfidenceItems = [];
    state.lowConfidenceOffset = 0;
    state.lowConfidenceHasMore = false;
    state.lowConfidenceError = false;
    state.highConfidenceCount = 0;
    state.lowConfidenceVideoMode = false;
    state.lowConfidenceEndpoint = "";
    state.lowConfidenceLoading = false;
    el.searchShowMoreWrap?.classList.add("hidden");
    el.btnSearchShowMore?.classList.remove("is-expanded");
    if (el.galleryLowConfidence) {
      el.galleryLowConfidence.classList.add("hidden");
      el.galleryLowConfidence.replaceChildren();
    }
  }

  function updateSearchShowMoreUI() {
    if (!el.searchShowMoreWrap || !el.searchShowMoreLabel) return;
    const isGallerySearchTab =
      isPhotoSearchableView() ||
      isVideoMode() ||
      (state.tab === "people" && Boolean(state.personId));
    const show =
      isGallerySearchTab &&
      Boolean(state.query) &&
      !state.similarId &&
      !viewFailure &&
      state.lowConfidenceSearchCount > 0 &&
      !state.pagination.hasMore &&
      !state.pagination.loading;
    el.searchShowMoreWrap.classList.toggle("hidden", !show);
    if (el.btnSearchShowMore) {
      el.btnSearchShowMore.classList.toggle("is-expanded", Boolean(state.showLowConfidenceSearch));
      el.btnSearchShowMore.disabled = Boolean(state.lowConfidenceLoading);
    }
    if (show) {
      if (state.lowConfidenceLoading) {
        el.searchShowMoreLabel.textContent = i18n.t("loadMoreLoading");
      } else if (state.lowConfidenceError) {
        el.searchShowMoreLabel.textContent = i18n.t("btnRetryView");
      } else if (state.showLowConfidenceSearch) {
        el.searchShowMoreLabel.textContent = i18n.t("showLessLabel");
      } else {
        el.searchShowMoreLabel.textContent = i18n.t("showMoreFmt", {
          n: formatNumber(state.lowConfidenceSearchCount),
        });
      }
    }
  }

  function renderLowConfidenceGallery(append = false, newItems = []) {
    if (!el.galleryLowConfidence) return;
    const isVideos = Boolean(state.lowConfidenceVideoMode);
    const baseIdx =
      state.highConfidenceCount +
      (append ? state.lowConfidenceItems.length - newItems.length : 0);
    const items = append ? newItems : state.lowConfidenceItems;
    const frag = document.createDocumentFragment();
    items.forEach((p, i) => {
      frag.appendChild(buildPhotoCard(p, baseIdx + i, { isVideos }));
    });
    if (append) {
      el.galleryLowConfidence.appendChild(frag);
    } else {
      el.galleryLowConfidence.replaceChildren(frag);
    }
    el.galleryLowConfidence.classList.remove("hidden");
  }

  async function loadLowConfidencePage() {
    if (
      state.lowConfidenceLoading ||
      !state.lowConfidenceEndpoint ||
      (state.lowConfidenceOffset > 0 && !state.lowConfidenceHasMore)
    ) {
      return;
    }

    const reqToken = activeLoadToken;
    state.lowConfidenceLoading = true;
    state.lowConfidenceError = false;
    updateSearchShowMoreUI();
    updateSentinelUI();

    const url = new URL(state.lowConfidenceEndpoint, window.location.href);
    url.searchParams.set("offset", String(state.lowConfidenceOffset));
    url.searchParams.set("limit", "120");
    try {
      const data = await apiJson(`${url.pathname}${url.search}`);
      if (reqToken !== activeLoadToken) return;
      const isVideos = Boolean(state.lowConfidenceVideoMode);
      const newItems = (data.results || []).map((item) => ({
        ...item,
        confidence: "low",
        _kind: isVideos ? "video" : "photo",
      }));
      state.lowConfidenceItems.push(...newItems);
      state.lowConfidenceOffset += newItems.length;
      state.lowConfidenceHasMore = Boolean(data.has_more);
      state.lowConfidenceSearchCount = Number(
        data.total_in_scope ?? state.lowConfidenceSearchCount,
      );
      state.items = [...state.items, ...newItems];
      renderLowConfidenceGallery(true, newItems);
      updateResultStatsText();
      updateSearchShowMoreUI();
      updateBatchBarUI();
    } catch (err) {
      if (reqToken === activeLoadToken) {
        state.lowConfidenceError = true;
        showToast(err?.message || i18n.t("viewLoadMoreFailed"));
      }
    } finally {
      if (reqToken === activeLoadToken) {
        state.lowConfidenceLoading = false;
        updateSearchShowMoreUI();
        updateSentinelUI();
      }
    }
  }

  async function toggleSearchLowConfidence() {
    if (state.lowConfidenceLoading) return;
    if (state.showLowConfidenceSearch) {
      if (state.lowConfidenceError) {
        await loadLowConfidencePage();
        return;
      }
      state.showLowConfidenceSearch = false;
      state.items = state.items.slice(0, state.highConfidenceCount);
      el.galleryLowConfidence?.classList.add("hidden");
      updateResultStatsText();
      updateSearchShowMoreUI();
      updateSentinelUI();
      updateBatchBarUI();
      return;
    }

    if (!state.lowConfidenceEndpoint) return;
    state.highConfidenceCount = state.items.length;
    state.showLowConfidenceSearch = true;
    if (state.lowConfidenceItems.length > 0) {
      state.items = [
        ...state.items.slice(0, state.highConfidenceCount),
        ...state.lowConfidenceItems,
      ];
      renderLowConfidenceGallery();
      updateResultStatsText();
      updateSearchShowMoreUI();
      updateSentinelUI();
      updateBatchBarUI();
      return;
    }

    state.lowConfidenceOffset = 0;
    state.lowConfidenceHasMore = true;
    el.galleryLowConfidence?.replaceChildren();
    el.galleryLowConfidence?.classList.remove("hidden");
    updateSearchShowMoreUI();
    await loadLowConfidencePage();
  }

  function updateSentinelUI() {
    const supportsScroll =
      (isPhotoSearchableView() && !state.similarId && state.mode !== "random") ||
      (state.tab === "people" && (Boolean(state.personId) || Boolean(state.coPair))) ||
      isVideoMode() ||
      isFlawsMode() ||
      isSimilarGroupsMode();

    if (!supportsScroll || viewFailure) {
      el.loadMoreSentinel.classList.add("hidden");
      return;
    }

    if (state.showLowConfidenceSearch) {
      if (state.lowConfidenceLoading) {
        el.loadMoreSentinel.classList.remove("hidden");
        el.loadMoreText.textContent = i18n.t("loadMoreLoading");
      } else if (state.lowConfidenceHasMore && !state.lowConfidenceError) {
        el.loadMoreSentinel.classList.remove("hidden");
        el.loadMoreText.textContent = i18n.t("loadMoreScroll");
      } else {
        const doneTxt = i18n.t("loadMoreDone");
        el.loadMoreText.textContent = doneTxt;
        el.loadMoreSentinel.classList.toggle("hidden", !doneTxt);
      }
      return;
    }

    const curCount = isSimilarGroupsMode() ? state.similarGroups.length : state.items.length;
    if (curCount === 0) {
      el.loadMoreSentinel.classList.add("hidden");
      return;
    }

    if (state.pagination.loading) {
      el.loadMoreSentinel.classList.remove("hidden");
      el.loadMoreText.textContent = i18n.t("loadMoreLoading");
    } else if (state.pagination.hasMore) {
      const scrollTxt = i18n.t("loadMoreScroll");
      el.loadMoreSentinel.classList.remove("hidden");
      el.loadMoreText.textContent = scrollTxt;
    } else {
      const doneTxt = i18n.t("loadMoreDone");
      el.loadMoreText.textContent = doneTxt;
      el.loadMoreSentinel.classList.toggle("hidden", !doneTxt);
    }
  }

  function updateResultStatsText(elapsedMs = null) {
    const elapsed = elapsedMs != null ? i18n.t("statsElapsed", { ms: elapsedMs }) : "";
    const totalFmt = formatNumber(state.pagination.totalInScope);
    if (isSimilarGroupsMode()) {
      el.resultStats.textContent = i18n.t("statsSimilar", {
        shown: state.similarGroups.length,
        total: totalFmt,
      });
      return;
    }
    if (isVideoMode()) {
      el.resultStats.textContent = state.query
        ? i18n.t("statsVideoQuery", { shown: state.items.length, elapsed })
        : i18n.t("statsVideoBrowse", { shown: state.items.length, total: totalFmt });
      return;
    }
    if (isFlawsMode()) {
      el.resultStats.textContent = i18n.t("statsFlaws", {
        shown: state.items.length,
        total: totalFmt,
      });
      return;
    }
    if (state.tab === "people" && state.coPair) {
      el.resultStats.textContent = i18n.t("statsCoPhotos", {
        shown: state.items.length,
        total: totalFmt,
      });
      return;
    }
    if (state.tab === "people" && state.personId && state.personInfo) {
      el.resultStats.textContent = state.query
        ? i18n.t("statsPersonQuery", {
            name: state.personInfo.display_name,
            shown: state.items.length,
          })
        : i18n.t("statsPersonBrowse", {
            name: state.personInfo.display_name,
            shown: state.items.length,
            total: totalFmt,
          });
      return;
    }
    if (state.similarId) {
      el.resultStats.textContent = i18n.t("statsSimilarPhotos", {
        shown: state.items.length,
        elapsed,
      });
      return;
    }
    if (state.query) {
      const moreTxt = state.pagination.hasMore ? "+" : "";
      el.resultStats.textContent = i18n.t("statsPhotoQuery", {
        shown: state.items.length,
        more: moreTxt,
        elapsed,
      });
      return;
    }
    const modeLabel = i18n.t(state.mode === "random" ? "statsModeRandom" : "statsModeLatest");
    el.resultStats.textContent = i18n.t("statsPhotoBrowse", {
      mode: modeLabel,
      shown: state.items.length,
      total: totalFmt,
    });
  }

  async function refreshView(append = false) {
    const token = append ? activeLoadToken : ++activeLoadToken;
    if (!append) {
      resetLowConfidenceGallery();
      state.pagination.offset = 0;
      state.pagination.hasMore = false;
      state.pagination.loading = false;
      updateTabChrome();
      el.btnClearSearch.classList.toggle("hidden", !state.query && !state.similarId);
      el.shortcutHint.classList.toggle("hidden", Boolean(state.query));
      el.similarBar.classList.add("hidden");
      el.personBar.classList.add("hidden");
      el.coPhotoBar.classList.add("hidden");
    } else {
      if (state.pagination.loading || !state.pagination.hasMore) return;
    }

    viewFailure = null;
    el.viewError.classList.add("hidden");
    const offset = append ? state.pagination.offset : 0;
    state.pagination.loading = true;
    updateSentinelUI();

    try {
      if (state.tab === "people") {
        if (!state.personId && !state.coPair) {
          if (state.peopleSubView === "graph") {
            const gUrl = state.graphFolder
              ? `/api/people/graph?folder=${encodeURIComponent(state.graphFolder)}`
              : "/api/people/graph";
            const gData = await apiJson(gUrl);
            if (token !== activeLoadToken) return;
            state.graphRawData = gData;
            renderPeopleGraph(gData);
          } else {
            const [pData, sugData] = await Promise.all([
              apiJson("/api/people"),
              apiJson("/api/people/similar"),
            ]);
            if (token !== activeLoadToken) return;
            renderSimilarPeopleSuggestions(sugData.suggestions || []);
            renderPeopleGrid(pData.people || []);
          }
          state.pagination.hasMore = false;
          state.pagination.loading = false;
          return;
        }

        if (state.coPair) {
          el.coPhotoBar.classList.remove("hidden");
          const limit = 60;
          const params = new URLSearchParams({
            person_a: String(state.coPair.a.id),
            person_b: String(state.coPair.b.id),
            limit: String(limit),
            offset: String(offset),
          });
          if (state.folder) params.set("folder", state.folder);
          const data = await apiJson(`/api/people/co-photos?${params.toString()}`);
          if (token !== activeLoadToken) return;
          const pa = data.person_a || state.coPair.a;
          const pb = data.person_b || state.coPair.b;
          el.coAvatarA.src = `/api/face/${pa.cover_face_id}`;
          el.coAvatarB.src = `/api/face/${pb.cover_face_id}`;
          el.coPhotoTitle.textContent = `${pa.display_name} & ${pb.display_name}`;
          if (el.coPhotoSub) {
            el.coPhotoSub.textContent = i18n.t("coPhotoBarSub", {
              n: formatNumber(data.total_in_scope),
            });
          }
          renderGallery(data.results || [], false, append);
          state.pagination.offset = offset + (data.results || []).length;
          state.pagination.hasMore = Boolean(data.has_more);
          state.pagination.totalInScope = Number(data.total_in_scope || 0);
          updateResultStatsText(data.elapsed_ms);
          return;
        }

        el.personBar.classList.remove("hidden");
        const limit = 60;
        const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
        if (state.query) {
          params.set("q", state.query);
          params.set("include_low_confidence", "0");
        }
        if (state.folder) params.set("folder", state.folder);
        if (state.foldSimilar) params.set("fold_similar", "1");
        const data = await apiJson(`/api/people/${state.personId}/photos?${params.toString()}`);
        if (token !== activeLoadToken) return;
        const person = data.person;
        state.personInfo = person;
        el.personBarAvatar.src = `/api/face/${person.cover_face_id}`;
        if (!append) {
          el.personRenameInput.value = person.name || person.display_name;
        }
        el.personBarSub.textContent = i18n.t("personBarSub", {
          n: formatNumber(data.total_in_scope),
          name: person.display_name,
        });
        state.lowConfidenceSearchCount = Number(data.low_confidence_count || 0);
        if (!append && state.query) {
          const lowParams = new URLSearchParams(params);
          lowParams.set("only_low_confidence", "1");
          lowParams.set("offset", "0");
          lowParams.set("limit", "120");
          state.lowConfidenceEndpoint = `/api/people/${state.personId}/photos?${lowParams.toString()}`;
          state.lowConfidenceVideoMode = false;
        }
        renderGallery(data.results || [], false, append);
        state.highConfidenceCount = state.items.length;
        state.pagination.offset = offset + (data.results || []).length;
        state.pagination.hasMore = Boolean(data.has_more);
        state.pagination.totalInScope = Number(data.total_in_scope || 0);
        updateResultStatsText(data.elapsed_ms);
        return;
      }

      if (isCollectionsOverview()) {
        const cData = await apiJson("/api/collections");
        if (token !== activeLoadToken) return;
        state.collectionsCache = cData.collections || [];
        state.totals.collections = state.collectionsCache.length;
        if (el.tabCountCollections) {
          el.tabCountCollections.textContent = formatNumber(state.totals.collections);
        }
        renderCollectionsGrid(state.collectionsCache);
        state.pagination.hasMore = false;
        state.pagination.loading = false;
        return;
      }

      if (isVideoMode()) {
        const limit = 40;
        const params = new URLSearchParams({
          q: state.query,
          limit: String(limit),
          offset: String(offset),
        });
        if (state.query) {
          params.set("include_low_confidence", "0");
        }
        if (state.folder) params.set("folder", state.folder);
        const data = await apiJson(`/api/videos/search?${params.toString()}`);
        if (token !== activeLoadToken) return;
        state.lowConfidenceSearchCount = Number(data.low_confidence_count || 0);
        if (!append && state.query) {
          const lowParams = new URLSearchParams(params);
          lowParams.set("only_low_confidence", "1");
          lowParams.set("offset", "0");
          lowParams.set("limit", "120");
          state.lowConfidenceEndpoint = `/api/videos/search?${lowParams.toString()}`;
          state.lowConfidenceVideoMode = true;
        }
        renderGallery(data.results || [], true, append);
        state.highConfidenceCount = state.items.length;
        state.pagination.offset = offset + (data.results || []).length;
        state.pagination.hasMore = Boolean(data.has_more);
        state.pagination.totalInScope = Number(data.total_in_scope || 0);
        updateResultStatsText(data.elapsed_ms);
        return;
      }

      if (isSimilarGroupsMode()) {
        const limit = 15;
        const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
        if (state.folder) params.set("folder", state.folder);
        const data = await apiJson(`/api/similar-groups?${params.toString()}`);
        if (token !== activeLoadToken) return;
        renderSimilarGroups(data.groups || [], append);
        state.pagination.offset = offset + (data.groups || []).length;
        state.pagination.hasMore = Boolean(data.has_more);
        state.pagination.totalInScope = Number(data.total_groups || 0);
        updateResultStatsText(data.elapsed_ms);
        return;
      }

      if (isFlawsMode()) {
        const limit = 60;
        const params = new URLSearchParams({
          kind: state.flawKind,
          limit: String(limit),
          offset: String(offset),
        });
        if (state.folder) params.set("folder", state.folder);
        const data = await apiJson(`/api/flaws?${params.toString()}`);
        if (token !== activeLoadToken) return;
        const c = data.counts || {};
        el.flawCntAll.textContent = formatNumber(c.all || 0);
        el.flawCntBlur.textContent = formatNumber(c.blur || 0);
        el.flawCntUnder.textContent = formatNumber(c.underexposed || 0);
        el.flawCntOver.textContent = formatNumber(c.overexposed || 0);
        el.flawCntBlink.textContent = formatNumber(c.blink || 0);
        el.flawPills.querySelectorAll(".flaw-pill").forEach((btn) => {
          btn.classList.toggle("active", btn.dataset.kind === state.flawKind);
        });
        renderGallery(data.results || [], false, append);
        state.pagination.offset = offset + (data.results || []).length;
        state.pagination.hasMore = Boolean(data.has_more);
        state.pagination.totalInScope = Number(data.total_in_scope || 0);
        updateResultStatsText(data.elapsed_ms);
        return;
      }

      // Default: photos / screenshots / collection detail
      if (state.similarId) {
        el.similarBar.classList.remove("hidden");
        const params = new URLSearchParams({ limit: "48" });
        if (state.folder) params.set("folder", state.folder);
        const data = await apiJson(`/api/similar/${state.similarId}?${params.toString()}`);
        if (token !== activeLoadToken) return;
        renderGallery(data.results || [], false, false);
        state.pagination.hasMore = false;
        state.pagination.totalInScope = (data.results || []).length;
        updateResultStatsText(data.elapsed_ms);
        return;
      }

      const activeCol = state.tab === "collections" ? getActiveCollection() : null;
      if (state.tab === "collections" && state.activeCollectionId && activeCol) {
        el.collectionBar?.classList.remove("hidden");
        if (!append && el.collectionRenameInput) {
          el.collectionRenameInput.value = activeCol.name || "";
        }
      }

      const limit = 60;
      const params = new URLSearchParams({
        q: state.query,
        mode: state.mode,
        limit: String(limit),
        offset: String(offset),
      });
      if (state.folder && state.tab !== "collections") params.set("folder", state.folder);
      if (state.foldSimilar) params.set("fold_similar", "1");
      if (state.favoritesOnly) params.set("favorites_only", "1");
      if (state.activeTag) params.set("tag", state.activeTag);
      if (state.activeLocation) params.set("location", state.activeLocation);
      if (state.orientation) params.set("orientation", state.orientation);
      if (state.fileKind) params.set("file_kind", state.fileKind);
      if (state.cullFilter) params.set("cull", state.cullFilter);
      if (state.activeColor) params.set("color", state.activeColor);
      if (state.tab === "screenshots") {
        params.set("asset_kind", "screenshots");
      } else if (state.tab === "photos" && state.mediaScope === "photos") {
        params.set("asset_kind", "photos");
      }
      if (state.tab === "collections" && state.activeCollectionId) {
        params.set("collection_id", String(state.activeCollectionId));
      }
      if (state.searchPerson && isPhotoSearchableView()) {
        params.set("person_id", String(state.searchPerson.id));
      }
      if (
        state.tab === "photos" &&
        state.mediaScope !== "videos" &&
        state.query &&
        offset === 0 &&
        !state.searchPerson
      ) {
        params.set("include_videos", "1");
      }
      if (state.activeYm) {
        params.set("ym", state.activeYm);
      } else if (state.timeRange) {
        if (/^\d{4}$/.test(state.timeRange)) {
          params.set("ym", state.timeRange);
        } else if (state.timeRange.endsWith("d")) {
          const days = parseInt(state.timeRange, 10);
          if (Number.isFinite(days) && days > 0) {
            const d = new Date(Date.now() - days * 86400000);
            const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
            params.set("date_from", iso);
          }
        }
      }
      if (state.query) {
        params.set("include_low_confidence", "0");
      }
      const data = await apiJson(`/api/search?${params.toString()}`);
      if (token !== activeLoadToken) return;
      state.lowConfidenceSearchCount = Number(data.low_confidence_count || 0);
      if (!append && state.query) {
        const lowParams = new URLSearchParams(params);
        lowParams.delete("include_videos");
        lowParams.set("only_low_confidence", "1");
        lowParams.set("offset", "0");
        lowParams.set("limit", "120");
        state.lowConfidenceEndpoint = `/api/search?${lowParams.toString()}`;
        state.lowConfidenceVideoMode = false;
      }
      renderGallery(data.results || [], false, append);
      state.highConfidenceCount = state.items.length;
      state.pagination.offset = offset + (data.results || []).length;
      state.pagination.hasMore = Boolean(data.has_more);
      state.pagination.totalInScope = Number(data.total_in_scope || 0);
      if (state.tab === "collections" && state.activeCollectionId && el.collectionBarSub) {
        el.collectionBarSub.textContent = i18n.t("collectionPhotoCount", {
          n: formatNumber(data.total_in_scope || 0),
        });
      }
      if (!append) {
        const vCnt = Number(data.video_matches_count || 0);
        state.videoMatchesCount = vCnt;
        if (el.searchVideoHint && el.searchVideoHintText) {
          const showVHint = state.tab === "photos" && state.mediaScope !== "videos" && Boolean(state.query) && vCnt > 0;
          el.searchVideoHint.classList.toggle("hidden", !showVHint);
          if (showVHint) {
            el.searchVideoHintText.textContent = i18n.t("searchVideoMatchesFmt", { n: vCnt });
          }
        }
      }
      updateResultStatsText(data.elapsed_ms);
      if (!append) void refreshTimelineRail();
    } catch (err) {
      if (token !== activeLoadToken) return;
      viewFailure = { append };
      el.emptyState.classList.add("hidden");
      const hasPrevious = [el.gallery, el.peopleGrid, el.peopleGraphWrap, el.similarGroupsList]
        .some((view) => view.childElementCount && !view.classList.contains("hidden"));
      const message = i18n.t(append ? "viewLoadMoreFailed" : hasPrevious ? "viewLoadFailedPrevious" : "viewLoadFailed");
      const detail = String(err?.message || "").trim().slice(0, 180);
      el.viewErrorText.textContent = detail ? `${message} (${detail})` : message;
      el.viewError.classList.remove("hidden");
    } finally {
      if (token === activeLoadToken) {
        state.pagination.loading = false;
        updateSentinelUI();
        updateSearchShowMoreUI();
      }
    }
  }

  function switchTab(nextTab) {
    if (nextTab === state.tab) {
      if (nextTab === "people" && (state.personId || state.coPair)) {
        state.personId = null;
        state.coPair = null;
        state.query = "";
        el.searchInput.value = "";
        clearSelectedPhotos();
        refreshView();
      } else if (nextTab === "collections" && state.activeCollectionId) {
        state.activeCollectionId = null;
        state.query = "";
        el.searchInput.value = "";
        clearSelectedPhotos();
        refreshView();
      }
      return;
    }
    state.similarId = null;
    state.selectedPhotoIds = [];
    if (nextTab !== "people") {
      state.personId = null;
      state.coPair = null;
      state.similarPeopleOpen = false;
    }
    if (nextTab !== "collections") {
      state.activeCollectionId = null;
    }
    if (nextTab === "videos" && state.folder) {
      const folderRow = state.foldersCache.find((f) => f.folder === state.folder);
      if (!folderRow || Number(folderRow.video_count || 0) === 0) {
        state.folder = "";
      }
    }
    state.tab = nextTab;
    refreshView();
  }

  function openCollection(collectionId) {
    state.tab = "collections";
    state.activeCollectionId = collectionId;
    state.similarId = null;
    state.query = "";
    el.searchInput.value = "";
    clearSelectedPhotos();
    refreshView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function selectPerson(personId) {
    state.tab = "people";
    state.personId = personId;
    state.coPair = null;
    state.similarId = null;
    state.query = "";
    el.searchInput.value = "";
    closeLightbox();
    refreshView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function openCoPhotos(personA, personB) {
    state.tab = "people";
    state.personId = null;
    state.coPair = { a: personA, b: personB };
    state.similarId = null;
    state.query = "";
    el.searchInput.value = "";
    closeLightbox();
    refreshView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function startSimilarSearch(photo) {
    state.tab = "photos";
    state.personId = null;
    state.coPair = null;
    state.similarId = photo.id;
    state.query = "";
    el.searchInput.value = "";
    el.similarAnchorThumb.src = `/api/photo/${photo.id}?thumb=1`;
    el.similarTitle.textContent = `正在查找与「${photo.filename}」画面相似的照片`;
    closeLightbox();
    refreshView();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function clearSearchOnly() {
    state.similarId = null;
    state.query = "";
    state.mode = "latest";
    el.searchInput.value = "";
    refreshView();
  }

  async function dismissFlaw(photoId) {
    try {
      await apiJson(`/api/flaws/${photoId}/dismiss`, { method: "POST" });
      showToast("已忽略该异常提醒");
      closeLightbox();
      await Promise.all([pollStatus(), refreshView()]);
    } catch (err) {
      showToast(err.message || "操作失败");
    }
  }

  async function savePersonName() {
    if (!state.personId) return;
    const raw = el.personRenameInput.value.trim();
    try {
      const data = await apiJson(`/api/people/${state.personId}/rename`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: raw }),
      });
      const updated = data.person;
      state.personInfo = updated;
      el.personRenameInput.value = updated.display_name;
      showToast(`已保存人物名称为「${updated.display_name}」`);
      await refreshView();
    } catch (err) {
      showToast(err.message || "保存名称失败");
    }
  }

  let lightboxToken = 0;

  function renderSceneStrip(frames, activeFrameId) {
    if (!frames || frames.length === 0) {
      el.sceneStrip.classList.add("hidden");
      el.sceneStrip.replaceChildren();
      return;
    }
    const frag = document.createDocumentFragment();
    for (const sf of frames) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `scene-chip ${sf.frame_id === activeFrameId ? "active" : ""}`;
      chip.title = `跳转到 ${formatDuration(sf.timestamp_sec)}`;
      const img = document.createElement("img");
      img.src = `/api/video/frame/${sf.frame_id}`;
      img.alt = formatDuration(sf.timestamp_sec);
      const label = document.createElement("span");
      label.textContent =
        typeof sf.match_pct === "number"
          ? `${formatDuration(sf.timestamp_sec)} · ${sf.match_pct}%`
          : formatDuration(sf.timestamp_sec);
      chip.append(img, label);
      chip.addEventListener("click", () => {
        el.sceneStrip.querySelectorAll(".scene-chip").forEach((c) => c.classList.remove("active"));
        chip.classList.add("active");
        const targetTime = Number(sf.timestamp_sec || 0);
        if (el.lightboxVideo.readyState >= 1) {
          el.lightboxVideo.currentTime = targetTime;
          el.lightboxVideo.play().catch(() => {});
        } else {
          el.lightboxVideo.addEventListener(
            "loadedmetadata",
            () => {
              el.lightboxVideo.currentTime = targetTime;
              el.lightboxVideo.play().catch(() => {});
            },
            { once: true }
          );
        }
      });
      frag.appendChild(chip);
    }
    el.sceneStrip.replaceChildren(frag);
    el.sceneStrip.classList.remove("hidden");
  }

  function showLightboxPhoto(photo, token) {
    state.lightboxActivePhoto = photo;
    el.lbAlbum.textContent = photo.album_name || (i18n.getLang() === "en" ? "Album" : "相册");
    el.lbFilename.textContent = photo.filename;
    resetLightboxCutoutPreview();
    renderLightboxPalette(photo.palette || []);
    renderLightboxCameraExif(photo, token);
    updateLightboxCullUI(photo);
    el.lbDate.textContent = photo.taken_at || "-";
    if (el.lbLocationRow && el.lbLocation) {
      const locText =
        i18n.getLang() === "en"
          ? photo.location_en || photo.location_zh || ""
          : photo.location_zh || photo.location_en || "";
      if (locText) {
        el.lbLocation.textContent = locText;
        el.lbLocationRow.classList.remove("hidden");
      } else {
        el.lbLocationRow.classList.add("hidden");
      }
    }
    el.lbDimLabel.textContent = i18n.t("lbDimPhoto");
    el.lbDim.textContent = photo.width && photo.height ? `${photo.width} × ${photo.height}` : "-";
    el.lbSize.textContent = formatSize(photo.size_bytes);
    el.lbPath.textContent = photo.path;

    el.lightboxImg.classList.remove("hidden");
    el.lightboxImg.src = `/api/photo/${photo.id}?thumb=1`;
    el.lightboxImg.title = i18n.t("dragCardHint");
    el.lightboxImg.ondragstart = (ev) => {
      if (desktopBridge && typeof desktopBridge.startFileDrag === "function" && photo.path) {
        ev.preventDefault();
        desktopBridge.startFileDrag({
          paths: [photo.path],
          thumbDataUrl: captureImgThumbDataUrl(el.lightboxImg),
        });
      }
    };
    el.lightboxImg.alt = photo.filename;
    const fullImg = new Image();
    fullImg.onload = () => {
      if (
        token === lightboxToken &&
        !el.lightbox.classList.contains("hidden") &&
        state.lightboxActivePhoto &&
        state.lightboxActivePhoto.id === photo.id
      ) {
        el.lightboxImg.src = fullImg.src;
      }
    };
    fullImg.src = `/api/photo/${photo.id}?thumb=0`;

    const people = photo.people || [];
    if (people.length > 0) {
      const frag = document.createDocumentFragment();
      for (const per of people) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "lb-person-chip";
        const av = document.createElement("img");
        av.src = `/api/face/${per.face_id}`;
        av.alt = per.name;
        const nm = document.createElement("span");
        nm.textContent = per.name;
        chip.append(av, nm);
        chip.addEventListener("click", () => selectPerson(per.id));
        frag.appendChild(chip);
      }
      el.lbPeopleChips.replaceChildren(frag);
      el.lbPeopleBlock.classList.remove("hidden");
    } else {
      el.lbPeopleBlock.classList.add("hidden");
    }

    if (photo.flaw) {
      el.lbFlawText.textContent = photo.flaw.detail_label;
      el.lbFlawBox.classList.remove("hidden");
      el.btnLbDismissFlaw.classList.remove("hidden");
    } else {
      el.lbFlawBox.classList.add("hidden");
      el.btnLbDismissFlaw.classList.add("hidden");
    }

    if (el.btnLbFavorite) {
      el.btnLbFavorite.classList.remove("hidden");
      setLbActionLabel(
        el.btnLbFavorite,
        i18n.t(photo.is_favorite ? "btnLbFavoriteOn" : "btnLbFavoriteOff")
      );
      el.btnLbFavorite.classList.toggle("active", Boolean(photo.is_favorite));
    }
    if (el.btnLbTrash) {
      el.btnLbTrash.classList.remove("hidden");
    }
    if (el.lbTagsBlock && el.lbTagsChips) {
      el.lbTagsBlock.classList.remove("hidden");
      const tFrag = document.createDocumentFragment();
      for (const tag of photo.tags || []) {
        const chip = document.createElement("span");
        chip.className = "lb-tag-chip";
        const span = document.createElement("span");
        span.textContent = `#${tag}`;
        const rm = document.createElement("button");
        rm.type = "button";
        rm.className = "lb-tag-remove";
        rm.textContent = "×";
        rm.title = "移除标签";
        rm.addEventListener("click", () => updateTagsForPhotos([photo.id], [], [tag], photo));
        chip.append(span, rm);
        tFrag.appendChild(chip);
      }
      el.lbTagsChips.replaceChildren(tFrag);
    }

    el.lbStackStrip.querySelectorAll(".stack-thumb-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.pid || 0) === photo.id);
    });
  }

  function renderStackStrip(stackItems, activeId, token) {
    if (!stackItems || stackItems.length <= 1) {
      el.lbStackStrip.classList.add("hidden");
      el.lbStackStrip.replaceChildren();
      return;
    }
    const frag = document.createDocumentFragment();
    const label = document.createElement("span");
    label.className = "stack-strip-label";
    label.textContent = i18n.t("lbStackStripLabel", { n: stackItems.length });
    frag.appendChild(label);

    for (const sib of stackItems) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `stack-thumb-btn ${sib.id === activeId ? "active" : ""}`;
      btn.dataset.pid = String(sib.id);
      btn.title = sib.filename;
      const img = document.createElement("img");
      img.src = `/api/photo/${sib.id}?thumb=1`;
      img.alt = sib.filename;
      btn.appendChild(img);
      btn.addEventListener("click", () => showLightboxPhoto(sib, token));
      frag.appendChild(btn);
    }
    el.lbStackStrip.replaceChildren(frag);
    el.lbStackStrip.classList.remove("hidden");
  }

  function openLightbox(idx) {
    if (idx < 0 || idx >= state.items.length) return;
    state.lightboxIndex = idx;
    const item = state.items[idx];
    const token = ++lightboxToken;
    const isVideo = item._kind === "video";

    el.lightboxVideo.pause();
    el.lightboxVideo.removeAttribute("src");
    el.lightboxVideo.load();

    if (isVideo) {
      state.lightboxActivePhoto = null;
      el.lbAlbum.textContent = item.album_name || (i18n.getLang() === "en" ? "Album" : "相册");
      el.lbFilename.textContent = item.filename;
      el.lbDate.textContent = item.taken_at || "-";
      el.lbLocationRow?.classList.add("hidden");
      el.lbCameraRow?.classList.add("hidden");
      el.lbLensRow?.classList.add("hidden");
      el.lbExposureRow?.classList.add("hidden");
      el.lbDimLabel.textContent = i18n.t("lbDimVideo");
      el.lbDim.textContent = item.width && item.height ? `${item.width} × ${item.height}` : "-";
      el.lbSize.textContent = formatSize(item.size_bytes);
      el.lbPath.textContent = item.path;

      el.lightboxImg.classList.add("hidden");
      el.lightboxImg.src = "";
      el.lbStackStrip.classList.add("hidden");
      el.lightboxVideoWrap.classList.remove("hidden");
      el.lbDurationRow.classList.remove("hidden");
      el.lbDuration.textContent = formatDuration(item.duration_sec);
      el.btnLbSimilar.classList.add("hidden");
      el.btnLbDismissFlaw.classList.add("hidden");
      el.btnLbFavorite?.classList.add("hidden");
      el.btnLbCollection?.classList.add("hidden");
      el.btnLbTrash?.classList.add("hidden");
      el.lbCullBlock?.classList.add("hidden");
      el.lbPaletteStrip?.classList.add("hidden");
      el.lbOcrBlock?.classList.add("hidden");
      el.btnLbCutout?.classList.add("hidden");
      el.btnLbCutoutSave?.classList.add("hidden");
      el.lbTagsBlock?.classList.add("hidden");
      el.lbPeopleBlock.classList.add("hidden");
      el.lbFlawBox.classList.add("hidden");

      renderSceneStrip(item.scene_frames || [], item.best_frame_id);
      const startSec = Number(item.best_timestamp_sec || 0);
      el.lightboxVideo.poster = `/api/video/frame/${item.best_frame_id}`;
      el.lightboxVideo.src = `/api/video/stream/${item.id}`;
      el.lightboxVideo.addEventListener(
        "loadedmetadata",
        () => {
          if (token !== lightboxToken || el.lightbox.classList.contains("hidden")) return;
          if (startSec > 0 && startSec < (el.lightboxVideo.duration || Infinity)) {
            el.lightboxVideo.currentTime = startSec;
          }
          el.lightboxVideo.play().catch(() => {});
        },
        { once: true }
      );
    } else {
      el.lightboxVideoWrap.classList.add("hidden");
      el.sceneStrip.classList.add("hidden");
      el.lbDurationRow.classList.add("hidden");
      el.lbCullBlock?.classList.remove("hidden");
      el.btnLbCutout?.classList.remove("hidden");
      el.btnLbCollection?.classList.remove("hidden");
      el.btnLbSimilar.classList.remove("hidden");
      showLightboxPhoto(item, token);
      renderStackStrip(item.similar_stack_items || [], item.id, token);
    }

    el.lightbox.classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closeLightbox() {
    lightboxToken += 1;
    state.lightboxActivePhoto = null;
    el.lightbox.classList.add("hidden");
    el.lightboxImg.src = "";
    el.lbStackStrip.classList.add("hidden");
    el.lbStackStrip.replaceChildren();
    el.lightboxVideo.pause();
    el.lightboxVideo.removeAttribute("src");
    el.lightboxVideo.load();
    state.lightboxIndex = -1;
    document.body.style.overflow = "";
    refreshAfterIndex();
  }

  function stepLightbox(delta) {
    if (state.items.length === 0) return;
    const next = (state.lightboxIndex + delta + state.items.length) % state.items.length;
    openLightbox(next);
  }

  async function toggleFavoritePhoto(photo, nextFav, btnEl = null) {
    try {
      const res = await apiJson("/api/photos/favorite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photo_ids: [photo.id], favorite: nextFav }),
      });
      photo.is_favorite = nextFav;
      const syncStarEl = (starEl) => {
        if (!starEl) return;
        starEl.classList.toggle("active", nextFav);
        starEl.textContent = nextFav ? "★" : "☆";
        starEl.title = i18n.t(nextFav ? "btnLbFavoriteOn" : "btnLbFavoriteOff");
      };
      syncStarEl(btnEl);
      for (const root of [el.gallery, el.galleryLowConfidence, el.similarGroupsList].filter(Boolean)) {
        const cardStar = root.querySelector(`.photo-card[data-pid="${photo.id}"] .card-star-btn`);
        syncStarEl(cardStar);
      }
      for (const it of state.items) {
        if (it.id === photo.id) it.is_favorite = nextFav;
      }
      if (state.lightboxActivePhoto && state.lightboxActivePhoto.id === photo.id && el.btnLbFavorite) {
        setLbActionLabel(
          el.btnLbFavorite,
          i18n.t(nextFav ? "btnLbFavoriteOn" : "btnLbFavoriteOff")
        );
        el.btnLbFavorite.classList.toggle("active", nextFav);
      }
      state.totalFavorites = Number(res.total_favorites || 0);
      if (el.favFilterCount) {
        el.favFilterCount.textContent = formatNumber(state.totalFavorites);
        el.favFilterCount.classList.toggle("hidden", state.totalFavorites === 0);
      }
      updateBatchBarUI();
      if (state.favoritesOnly && !nextFav) {
        refreshView();
      }
      showToast(i18n.t(nextFav ? "toastFavOn" : "toastFavOff"));
    } catch (err) {
      showToast(err.message || "更新收藏失败");
    }
  }

  async function setFavoritesBatch(photoIds, nextFav) {
    if (!photoIds || photoIds.length === 0) return;
    try {
      const res = await apiJson("/api/photos/favorite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photo_ids: photoIds, favorite: nextFav }),
      });
      const idSet = new Set(photoIds);
      for (const it of state.items) {
        if (idSet.has(it.id)) it.is_favorite = nextFav;
      }
      for (const grp of state.similarGroups || []) {
        for (const ph of grp.photos || []) {
          if (idSet.has(ph.id)) ph.is_favorite = nextFav;
        }
      }
      state.totalFavorites = Number(res.total_favorites || 0);
      showToast(i18n.t(nextFav ? "toastBatchFavOn" : "toastBatchFavOff", { n: photoIds.length }));
      await Promise.all([pollStatus(), refreshView()]);
    } catch (err) {
      showToast(err.message || "批量收藏失败");
    }
  }

  async function updateTagsForPhotos(photoIds, addTags, removeTags, activePhotoObj = null) {
    if (!photoIds || photoIds.length === 0) return;
    try {
      const res = await apiJson("/api/photos/tags", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photo_ids: photoIds, add_tags: addTags, remove_tags: removeTags }),
      });
      state.tagsCache = res.tags || [];
      let activeTagChanged = false;
      if (state.activeTag) {
        const stillExists = state.tagsCache.some((t) => t.tag === state.activeTag);
        if (!stillExists) {
          state.activeTag = "";
          activeTagChanged = true;
        } else if (removeTags.includes(state.activeTag)) {
          activeTagChanged = true;
        }
      }
      renderTagPills();

      const idSet = new Set(photoIds);
      const patchTags = (obj) => {
        if (!obj || !idSet.has(obj.id)) return;
        let cur = [...(obj.tags || [])];
        for (const r of removeTags) cur = cur.filter((x) => x !== r);
        for (const a of addTags) {
          if (a && !cur.includes(a)) cur.push(a);
        }
        obj.tags = cur;
      };
      state.items.forEach(patchTags);
      if (activePhotoObj) {
        patchTags(activePhotoObj);
        if (!el.lightbox.classList.contains("hidden")) {
          showLightboxPhoto(activePhotoObj, lightboxToken);
        }
      }
      if (activeTagChanged) {
        refreshView();
      }
      showToast(
        addTags.length
          ? i18n.t("toastTagAdded", { tags: addTags.join(" #") })
          : i18n.t("toastTagUpdated")
      );
    } catch (err) {
      showToast(err.message || "更新标签失败");
    }
  }

  async function exportSelectedPhotos(photoIds) {
    if (!photoIds || photoIds.length === 0) return;
    try {
      let destDir = null;
      if (desktopBridge && typeof desktopBridge.pickFolder === "function") {
        destDir = await desktopBridge.pickFolder(i18n.t("pickExportTitle"));
        if (!destDir) return;
      }
      const res = await apiJson("/api/photos/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photo_ids: photoIds, dest_dir: destDir }),
      });
      if (res.cancelled) return;
      const failedCount = (res.failed || []).length;
      const missingCount = Number(res.missing || 0);
      let msg = i18n.t("toastExported", { n: res.exported, dir: res.dest_dir });
      if (missingCount > 0 || failedCount > 0) {
        msg +=
          i18n.getLang() === "en"
            ? ` (${missingCount} missing, ${failedCount} failed)`
            : `（${missingCount} 个缺失，${failedCount} 个失败）`;
      }
      showToast(msg);
    } catch (err) {
      showToast(err.message || (i18n.getLang() === "en" ? "Export failed" : "导出失败"));
    }
  }

  function trashPhotosWithConfirm(photoIds) {
    if (!photoIds || photoIds.length === 0) return;
    openConfirmDialog(
      i18n.t("trashConfirmTitle", { n: photoIds.length }),
      i18n.t("trashConfirmDesc"),
      i18n.t("trashConfirmOk"),
      async () => {
        try {
          const res = await apiJson("/api/photos/trash", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ photo_ids: photoIds }),
          });
          state.selectedPhotoIds = state.selectedPhotoIds.filter((id) => !photoIds.includes(id));
          if (!el.lightbox.classList.contains("hidden")) {
            closeLightbox();
          }
          const failCnt = (res.failed || []).length;
          let msg = i18n.t("toastTrashed", { n: res.trashed });
          if (failCnt > 0) {
            msg +=
              i18n.getLang() === "en"
                ? ` (${failCnt} failed)`
                : `（另有 ${failCnt} 个处理失败）`;
          }
          showToast(msg);
          await Promise.all([pollStatus(), refreshView()]);
        } catch (err) {
          showToast(err.message || (i18n.getLang() === "en" ? "Move to Trash failed" : "移入回收站失败"));
        }
      }
    );
  }

  const PACK_ICONS = {
    core: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="14.3" y1="3.6" x2="9.6" y2="12.2"/><line x1="19.6" y1="8.7" x2="10.2" y2="10.1"/><line x1="18.2" y1="16.4" x2="12.3" y2="9.4"/><line x1="9.7" y1="20.4" x2="14.4" y2="11.8"/><line x1="4.4" y1="15.3" x2="13.8" y2="13.9"/><line x1="5.8" y1="7.6" x2="11.7" y2="14.6"/></svg>',
    faces: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3.5"/><path d="M3 19a6 6 0 0 1 12 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.5a4.5 4.5 0 0 1 5 4.5"/></svg>',
    ocr: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7V5a1 1 0 0 1 1-1h2m10 0h2a1 1 0 0 1 1 1v2M4 17v2a1 1 0 0 0 1 1h2m10 0h2a1 1 0 0 0 1-1v-2"/><path d="M8 9h8M8 13h6M8 17h4"/></svg>',
    anime: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z"/></svg>',
    cutout: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>',
  };

  let activeSettingsPane = "packs";

  function switchSettingsPane(paneName) {
    activeSettingsPane = paneName || "packs";
    for (const tab of el.settingsTabs || []) {
      const isAct = tab.dataset.pane === activeSettingsPane;
      tab.classList.toggle("active", isAct);
      tab.setAttribute("aria-selected", isAct ? "true" : "false");
    }
    for (const pane of el.settingsPanes || []) {
      pane.classList.toggle("hidden", pane.dataset.pane !== activeSettingsPane);
    }
    if (el.settingsPaneHeading) {
      if (activeSettingsPane === "perf") {
        el.settingsPaneHeading.textContent = i18n.t("settingsPanePerfTitle");
        if (el.settingsPaneDesc) el.settingsPaneDesc.textContent = i18n.t("settingsPanePerfDesc");
      } else if (activeSettingsPane === "updates") {
        el.settingsPaneHeading.textContent = i18n.t("settingsPaneUpdatesTitle");
        if (el.settingsPaneDesc) el.settingsPaneDesc.textContent = i18n.t("settingsPaneUpdatesDesc");
      } else {
        el.settingsPaneHeading.textContent = i18n.t("packsTitle");
        if (el.settingsPaneDesc) el.settingsPaneDesc.textContent = i18n.t("packsDesc");
      }
    }
  }

  function renderPacksModal() {
    if (!el.packsList) return;
    const lang = i18n.getLang();
    if (el.toggleAutoWatch) {
      el.toggleAutoWatch.checked = Boolean(state.autoWatchEnabled);
    }
    const allPacks = state.packsCache || [];
    const installedPacks = allPacks.filter((p) => p.installed);
    const totalMb = installedPacks.reduce((acc, p) => acc + Number(p.size_mb || 0), 0);
    if (el.settingsPacksCount) {
      el.settingsPacksCount.textContent = allPacks.length ? `${installedPacks.length}/${allPacks.length}` : "";
    }
    if (el.settingsStorageVal) {
      el.settingsStorageVal.textContent = totalMb >= 1024
        ? `${(totalMb / 1024).toFixed(2)} GB`
        : `${totalMb} MB`;
    }

    const cards = new Map(Array.from(el.packsList.children, (card) => [card.dataset.packId, card]));
    let position = 0;
    for (const pk of allPacks) {
      const card = document.createElement("div");
      card.className = `pack-card${pk.installed ? " is-installed" : ""}`;
      card.dataset.packId = pk.id;

      const head = document.createElement("div");
      head.className = "pack-card-head";

      const iconWrap = document.createElement("span");
      iconWrap.className = "pack-icon";
      iconWrap.setAttribute("aria-hidden", "true");
      iconWrap.innerHTML = PACK_ICONS[pk.id] || PACK_ICONS.core;

      const badges = document.createElement("div");
      badges.className = "pack-badges";
      const sizeBadge = document.createElement("span");
      sizeBadge.className = "pack-badge";
      sizeBadge.textContent = `${pk.size_mb} MB`;
      const reqBadge = document.createElement("span");
      reqBadge.className = `pack-badge ${pk.installed ? "ok" : ""}`;
      reqBadge.textContent = pk.installed
        ? i18n.t("packInstalled")
        : pk.required
          ? i18n.t("packRequired")
          : i18n.t("packOptional");
      badges.append(sizeBadge, reqBadge);
      head.append(iconWrap, badges);

      const meta = document.createElement("div");
      meta.className = "pack-meta";
      const nm = document.createElement("span");
      nm.className = "pack-name";
      nm.textContent = lang === "en" ? pk.name_en : pk.name_zh;
      const desc = document.createElement("span");
      desc.className = "pack-desc";
      desc.textContent = lang === "en" ? pk.desc_en : pk.desc_zh;
      meta.append(nm, desc);

      const foot = document.createElement("div");
      foot.className = "pack-card-foot";

      const statusWrap = document.createElement("div");
      statusWrap.className = "pack-foot-status";
      if (pk.analysis?.running || pk.analysis?.error) {
        const status = document.createElement("span");
        status.className = "pack-analysis-text";
        status.textContent = pk.analysis.running
          ? (pk.analysis.total > 0 ? i18n.t("packAnalyzingCount", pk.analysis) : i18n.t("packAnalyzing"))
          : i18n.t("packAnalysisError");
        if (pk.analysis.error) status.title = pk.analysis.error;
        statusWrap.appendChild(status);
      } else if (pk.error) {
        const errEl = document.createElement("span");
        errEl.className = "pack-err";
        errEl.textContent = pk.error;
        statusWrap.appendChild(errEl);
      }

      const actWrap = document.createElement("div");
      actWrap.className = "pack-actions";
      actWrap.dataset.action = pk.downloading ? "busy" : !pk.installed ? "install" : pk.required ? "none" : "remove";
      if (pk.downloading) {
        const busyBtn = document.createElement("button");
        busyBtn.type = "button";
        busyBtn.className = "btn btn-secondary btn-sm";
        busyBtn.disabled = true;
        busyBtn.textContent = `${i18n.t("packDownloading")} ${Math.round(pk.progress_pct || 0)}%`;
        actWrap.appendChild(busyBtn);
      } else if (!pk.installed) {
        const dlBtn = document.createElement("button");
        dlBtn.type = "button";
        dlBtn.className = "btn btn-primary btn-sm";
        dlBtn.textContent = i18n.t("packInstall");
        dlBtn.addEventListener("click", async () => {
          try {
            const res = await apiJson(`/api/models/packs/${pk.id}/download`, { method: "POST" });
            state.packsCache = res.packs || [];
            renderPacksModal();
          } catch (err) {
            showToast(err.message || "开始下载失败");
          }
        });
        actWrap.appendChild(dlBtn);
      } else if (!pk.required) {
        const rmBtn = document.createElement("button");
        rmBtn.type = "button";
        rmBtn.className = "btn btn-ghost btn-sm";
        rmBtn.textContent = i18n.t("packRemove");
        rmBtn.addEventListener("click", async () => {
          try {
            const res = await apiJson(`/api/models/packs/${pk.id}`, { method: "DELETE" });
            state.packsCache = res.packs || [];
            renderPacksModal();
            showToast("已卸载该可选能力包");
          } catch (err) {
            showToast(err.message || "卸载失败");
          }
        });
        actWrap.appendChild(rmBtn);
      }

      foot.append(statusWrap, actWrap);
      card.append(head, meta);

      if (pk.downloading) {
        const track = document.createElement("div");
        track.className = "pack-progress-track";
        const fill = document.createElement("div");
        fill.className = "pack-progress-fill";
        fill.style.width = `${Math.max(4, Math.min(100, pk.progress_pct || 0))}%`;
        track.appendChild(fill);
        card.appendChild(track);
      }
      card.appendChild(foot);

      const current = cards.get(pk.id);
      if (current) {
        cards.delete(pk.id);
        current.className = card.className;
        const oldBadges = current.querySelector(".pack-badges");
        if (oldBadges && !oldBadges.isEqualNode(badges)) oldBadges.replaceWith(badges);
        const oldMeta = current.querySelector(".pack-meta");
        if (oldMeta && !oldMeta.isEqualNode(meta)) oldMeta.replaceWith(meta);
        const oldStatus = current.querySelector(".pack-foot-status");
        if (oldStatus && !oldStatus.isEqualNode(statusWrap)) oldStatus.replaceWith(statusWrap);
        const oldAction = current.querySelector(".pack-actions");
        if (oldAction) {
          if (oldAction.dataset.action !== actWrap.dataset.action) {
            const hadFocus = oldAction.contains(document.activeElement);
            oldAction.replaceWith(actWrap);
            if (hadFocus) (actWrap.querySelector("button:not(:disabled)") || el.btnClosePacks).focus();
          } else if (oldAction.firstElementChild && oldAction.textContent !== actWrap.textContent) {
            oldAction.firstElementChild.textContent = actWrap.textContent;
          }
        }
        const oldTrack = current.querySelector(".pack-progress-track");
        const nextTrack = card.querySelector(".pack-progress-track");
        if (oldTrack && nextTrack) oldTrack.firstElementChild.style.width = nextTrack.firstElementChild.style.width;
        else if (oldTrack) oldTrack.remove();
        else if (nextTrack) current.insertBefore(nextTrack, current.querySelector(".pack-card-foot"));
      }
      const next = current || card;
      const anchor = el.packsList.children[position++] || null;
      if (next !== anchor) {
        const focused = next.contains(document.activeElement) ? document.activeElement : null;
        el.packsList.insertBefore(next, anchor);
        focused?.focus();
      }
    }
    for (const card of cards.values()) {
      if (card.contains(document.activeElement)) el.btnClosePacks.focus();
      card.remove();
    }
  }

  function openPacksModal() {
    if (!el.packsModal || !el.packsModal.classList.contains("hidden")) return;
    packsReturnFocus = document.activeElement;
    renderPacksModal();
    el.packsModal.classList.remove("hidden");
    el.btnClosePacks.focus();
    document.dispatchEvent(new Event("aperdex:packs-opened"));
  }

  function closePacksModal() {
    if (!el.packsModal) return;
    el.packsModal.classList.add("hidden");
    const target = packsReturnFocus;
    packsReturnFocus = null;
    if (target && target !== document.body && target.isConnected && target.getClientRects().length) target.focus();
    else el.btnPacks?.focus();
  }

  async function toggleFavoriteIds(photoIds, favorite) {
    return setFavoritesBatch(photoIds, favorite);
  }

  async function revealItem(itemId, isVideo, directPath = "") {
    try {
      if (desktopBridge && typeof desktopBridge.revealPath === "function" && directPath) {
        await desktopBridge.revealPath(directPath);
        showToast("已在文件管理器中选中该文件");
        return;
      }
      const url = isVideo ? `/api/video/reveal/${itemId}` : `/api/reveal/${itemId}`;
      await apiJson(url, { method: "POST" });
      showToast("已在文件管理器中选中该文件");
    } catch (err) {
      showToast(err.message || "无法打开文件位置");
    }
  }

  function closeDeviceDropdown() {
    el.deviceDropdown.classList.add("hidden");
    el.npuPill.setAttribute("aria-expanded", "false");
  }

  function toggleDeviceDropdown() {
    if (!state.devices.length) return;
    const willOpen = el.deviceDropdown.classList.contains("hidden");
    el.deviceDropdown.classList.toggle("hidden", !willOpen);
    el.npuPill.setAttribute("aria-expanded", willOpen ? "true" : "false");
  }

  function renderDeviceOptions() {
    const list = state.devices || [];
    if (!list.length) {
      el.deviceDropdown.replaceChildren();
      return;
    }
    const frag = document.createDocumentFragment();
    for (const opt of list) {
      const isSelected = opt.id === state.devicePref;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `device-option ${isSelected ? "active" : ""}`;
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
      btn.disabled = state.switchingDevice;

      const textWrap = document.createElement("span");
      textWrap.className = "device-opt-text";
      const labelSpan = document.createElement("span");
      labelSpan.className = "device-opt-label";
      labelSpan.textContent = opt.label;
      const descSpan = document.createElement("span");
      descSpan.className = "device-opt-desc";
      descSpan.textContent = opt.desc || "";
      textWrap.append(labelSpan, descSpan);
      btn.appendChild(textWrap);

      if (isSelected) {
        btn.insertAdjacentHTML(
          "beforeend",
          `<svg class="device-opt-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m20 6-11 11-5-5"/></svg>`
        );
      }

      btn.addEventListener("click", () => selectDevice(opt.id));
      frag.appendChild(btn);
    }
    el.deviceDropdown.replaceChildren(frag);
  }

  async function selectDevice(deviceId) {
    if (state.switchingDevice) return;
    if (deviceId === state.devicePref) {
      closeDeviceDropdown();
      return;
    }
    state.switchingDevice = true;
    closeDeviceDropdown();
    el.npuDot.className = "status-dot";
    el.npuSummary.textContent = "正在切换加速设备…";
    renderDeviceOptions();
    try {
      const res = await apiJson("/api/device", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device: deviceId }),
      });
      state.devicePref = res.device_pref || deviceId;
      if (Array.isArray(res.devices)) {
        state.devices = res.devices;
      }
      await pollStatus();
      showToast(`已切换至：${res.accel_label}`);
    } catch (err) {
      await pollStatus();
      showToast(err.message || "切换设备失败");
    } finally {
      state.switchingDevice = false;
      renderDeviceOptions();
    }
  }

  function updateIndexButton() {
    el.btnReindex.disabled = indexBusy || indexRequestPending;
  }

  function refreshAfterIndex() {
    if (!indexRefreshPending || state.lightboxIndex >= 0) return;
    indexRefreshPending = false;
    if (!viewFailure) refreshView();
  }

  async function pollStatus() {
    if (state.switchingDevice || statusPollPending) return;
    statusPollPending = true;
    const requestVersion = indexRequestVersion;
    try {
      const s = await apiJson("/api/status");
      if (requestVersion !== indexRequestVersion) return;
      const active = Boolean(s.app_context_active);
      const indexing = s.indexing || {};
      const wasIndexBusy = indexBusy;
      const running = Boolean(indexing.running || indexing.indexing);
      indexBusy = running || Number(indexing.queued) > 0;
      const completed = !indexBusy && (
        (indexRevision !== null && typeof indexing.revision === "number" && indexing.revision !== indexRevision) ||
        wasIndexBusy
      );
      if (!indexBusy || indexRevision === null) indexRevision = indexing.revision ?? null;
      const isBusy = indexBusy || Boolean(s.benchmark?.running);
      updateIndexButton();

      if (Array.isArray(s.devices)) {
        state.devices = s.devices;
      }
      if (s.device_pref) {
        state.devicePref = s.device_pref;
      }
      renderDeviceOptions();

      el.npuDot.className = `status-dot ${isBusy ? "busy" : s.npu_ready ? "ready" : ""}`;
      if (s.models_ready === false) {
        el.npuSummary.textContent = i18n.t("hwNeedCorePack");
      } else if (s.npu_ready) {
        const speedPart = s.avg_image_ms ? i18n.t("hwSpeedPart", { ms: s.avg_image_ms }) : "";
        if (s.accel_mode === "npu") {
          const subs = formatNumber(s.app_npu_submissions || 0);
          const isEn = i18n.getLang() === "en";
          const corePrefix = s.npu_cores
            ? isEn
              ? `NPU ${s.npu_cores}-Core `
              : `NPU ${s.npu_cores} 核`
            : "NPU ";
          const stateText = isBusy
            ? `${corePrefix}${isEn ? "Busy" : "满载"}`
            : active
              ? `${corePrefix}${isEn ? "Ready" : "就绪"}`
              : `${corePrefix}${isEn ? "Standby" : "待命"}`;
          el.npuSummary.textContent = i18n.t("hwNpuSummary", {
            state: stateText,
            subs,
            speed: speedPart,
          });
        } else {
          const hwPrefix =
            s.accel_label || (i18n.getLang() === "en" ? "Local Hardware" : "本地显卡加速");
          el.npuSummary.textContent = `${hwPrefix}${speedPart}`;
        }
      } else {
        el.npuSummary.textContent = i18n.t("hwLoadingModel");
      }

      state.indexPaused = Boolean(indexing.paused);
      state.indexLowPower = Boolean(indexing.low_power);
      if (el.btnIndexPause) {
        el.btnIndexPause.textContent = i18n.t(state.indexPaused ? "btnIndexResume" : "btnIndexPause");
      }
      if (el.btnIndexLowPower) {
        el.btnIndexLowPower.setAttribute("aria-pressed", state.indexLowPower ? "true" : "false");
        el.btnIndexLowPower.textContent = i18n.t("btnIndexLowPower");
      }
      if (el.toggleLowPower) {
        el.toggleLowPower.checked = state.indexLowPower;
      }

      if (indexBusy) {
        el.indexBanner.classList.remove("hidden");
        const pct = running && indexing.total
          ? Math.min(100, Math.round((indexing.processed / indexing.total) * 100))
          : 0;
        el.indexFill.style.width = `${pct}%`;
        el.indexText.textContent = state.indexPaused
          ? i18n.t("toastIndexPaused")
          : !running ? i18n.t("indexQueued") : !indexing.total
            ? i18n.t("indexRunning") : i18n.t("hwIndexing", {
            album: indexing.current_album || (i18n.getLang() === "en" ? "Album" : "相册"),
            done: indexing.processed,
            total: indexing.total,
            speed: indexing.speed_per_sec,
          });
      } else {
        el.indexBanner.classList.add("hidden");

      }

      const benchLabelIdle = i18n.t(
        s.accel_mode === "npu" ? "btnBenchmarkNpuIdle" : "btnBenchmarkIdle"
      );
      if (s.benchmark && s.benchmark.running) {
        el.btnBenchmark.disabled = true;
        const pct = Math.min(100, Math.round((s.benchmark.progress || 0) * 100));
        el.benchmarkBar.style.width = `${pct}%`;
        el.benchmarkLabel.textContent = i18n.t("btnBenchmarkRunning", {
          pct,
          n: s.benchmark.processed || 0,
        });
      } else {
        el.btnBenchmark.disabled = false;
        el.benchmarkBar.style.width = "0%";
        el.benchmarkLabel.textContent = benchLabelIdle;
      }

      state.totals = {
        photos: Number(s.total_photos || 0),
        people: Number(s.total_people || 0),
        videos: Number(s.total_videos || 0),
        screenshots: Number(s.total_screenshots || 0),
        collections: Number(s.total_collections || 0),
        similarGroups: Number(s.total_similar_groups || 0),
        flaws: Number(s.total_flaws || 0),
      };
      if (Array.isArray(s.collections)) {
        state.collectionsCache = s.collections;
      }
      state.totalFavorites = Number(s.total_favorites || 0);
      if (s.rejected_summary) {
        state.rejectedSummary = s.rejected_summary;
        updateCleanRejectedUI();
      }
      if (el.favFilterCount) {
        el.favFilterCount.textContent = formatNumber(state.totalFavorites);
        el.favFilterCount.classList.toggle("hidden", state.totalFavorites === 0);
      }
      if (Array.isArray(s.tags)) {
        state.tagsCache = s.tags;
        renderTagPills();
      }
      if (Array.isArray(s.locations)) {
        state.locationsCache = s.locations;
        renderLocationPills();
      }
      if (s.auto_watch) {
        state.autoWatchEnabled = Boolean(s.auto_watch.enabled);
      }
      if (Array.isArray(s.packs)) {
        state.packsCache = s.packs;
        if (el.packsModal && !el.packsModal.classList.contains("hidden")) {
          renderPacksModal();
        }
      }
      if (s.models_ready === false && !state.onboardingPrompted) {
        state.onboardingPrompted = true;
        openPacksModal();
      }
      el.tabCountPhotos.textContent = formatNumber(state.totals.photos);
      el.tabCountPeople.textContent = formatNumber(state.totals.people);
      if (el.tabCountScreenshots) {
        el.tabCountScreenshots.textContent = formatNumber(state.totals.screenshots);
      }
      if (el.tabCountCollections) {
        el.tabCountCollections.textContent = formatNumber(state.totals.collections);
      }
      if (el.tabCountCleanup) {
        el.tabCountCleanup.textContent = formatNumber(
          state.totals.similarGroups + state.totals.flaws
        );
      }
      if (el.tabCountVideos) el.tabCountVideos.textContent = formatNumber(state.totals.videos);
      if (el.tabCountVideosNav) el.tabCountVideosNav.textContent = formatNumber(state.totals.videos);
      if (el.tabCountSimilar) el.tabCountSimilar.textContent = formatNumber(state.totals.similarGroups);
      if (el.tabCountSimilarNav) {
        el.tabCountSimilarNav.textContent = formatNumber(state.totals.similarGroups);
      }
      if (el.tabCountFlaws) el.tabCountFlaws.textContent = formatNumber(state.totals.flaws);
      if (el.tabCountFlawsNav) el.tabCountFlawsNav.textContent = formatNumber(state.totals.flaws);
      if (el.navCustomizeMenu && !el.navCustomizeMenu.classList.contains("hidden")) {
        renderNavCustomizeList();
      }

      state.foldersCache = s.folders || [];
      renderAlbums();
      const peopleEmpty = state.tab === "people" && !state.personId && !state.coPair &&
        !el.emptyState.classList.contains("hidden");
      if (peopleEmpty && el.emptyState.dataset.view === `people-${state.peopleSubView}`) updatePeopleEmptyAction(state.peopleSubView === "graph");
      if (completed) {
        const error = indexing.error || indexing.last_error;
        showToast(error ? `${i18n.t("indexFailed")} (${error})` : i18n.t("indexDone"));
        indexRefreshPending = true;
        refreshAfterIndex();
      }
    } catch {
      el.npuSummary.textContent = i18n.t("hwConnecting");
    } finally {
      statusPollPending = false;
    }
  }

  async function startBenchmark() {
    if (el.btnBenchmark.disabled) return;
    el.btnBenchmark.disabled = true;
    el.benchmarkLabel.textContent = i18n.t("btnBenchmarkStarting");
    try {
      const fastPoll = setInterval(pollStatus, 450);
      const res = await apiJson("/api/benchmark", { method: "POST" });
      clearInterval(fastPoll);
      await pollStatus();
      const extra =
        res.accel_mode === "npu" ? `，NPU 硬件调度 +${res.npu_submissions_delta} 次` : "";
      showToast(
        `压测完成（${res.accel_label}）：${res.elapsed_s} 秒处理 ${res.images_processed} 张（${res.imgs_per_sec} 张/秒）${extra}`
      );
    } catch (err) {
      await pollStatus();
      showToast(err.message || "压测失败");
    }
  }

  let discoveredFolderPaths = new Set();

  function updateRecommendedAddBtn() {
    if (!el.btnAddRecommendedFolders) return;
    const n = discoveredFolderPaths.size;
    el.btnAddRecommendedFolders.disabled = n === 0;
    el.btnAddRecommendedFolders.textContent = n > 0
      ? i18n.t("btnAddRecommendedFoldersN", { n })
      : i18n.t("btnAddRecommendedFolders");
  }

  function setFolderRecsMessage(text) {
    if (!el.folderRecsList) return;
    el.folderRecsList.innerHTML = "";
    const msg = document.createElement("div");
    msg.className = "folder-recs-empty";
    msg.textContent = text;
    el.folderRecsList.append(msg);
  }

  async function loadFolderRecommendations(refresh = false) {
    if (!el.folderRecsList) return;
    discoveredFolderPaths = new Set();
    updateRecommendedAddBtn();
    el.folderRecsFooter?.classList.add("hidden");
    el.folderRecsSource?.classList.add("hidden");
    if (el.btnRefreshFolderRecs) el.btnRefreshFolderRecs.disabled = true;
    setFolderRecsMessage(i18n.t("folderRecsScanning"));
    try {
      const data = await apiJson(`/api/folders/discover?refresh=${refresh ? "1" : "0"}&limit=8`);
      const folders = Array.isArray(data.folders) ? data.folders : [];
      if (el.folderRecsSource && data.source) {
        const srcKey = data.source === "everything"
          ? "folderRecsSourceEverything"
          : data.source === "spotlight"
            ? "folderRecsSourceSpotlight"
            : "folderRecsSourceScan";
        el.folderRecsSource.textContent = i18n.t(srcKey);
        el.folderRecsSource.classList.remove("hidden");
      }
      if (!folders.length) {
        setFolderRecsMessage(i18n.t("folderRecsEmpty"));
        return;
      }
      const frag = document.createDocumentFragment();
      let hasSelectable = false;
      for (const item of folders) {
        const row = document.createElement("label");
        row.className = `folder-rec-item${item.already_added ? " is-added" : ""}`;
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.value = item.path;
        cb.disabled = Boolean(item.already_added);
        if (!item.already_added) {
          hasSelectable = true;
          cb.addEventListener("change", () => {
            if (cb.checked) discoveredFolderPaths.add(item.path);
            else discoveredFolderPaths.delete(item.path);
            updateRecommendedAddBtn();
          });
        }
        const meta = document.createElement("div");
        meta.className = "folder-rec-meta";
        const nameEl = document.createElement("span");
        nameEl.className = "folder-rec-name";
        nameEl.textContent = item.name || item.path;
        const pathEl = document.createElement("span");
        pathEl.className = "folder-rec-path";
        pathEl.textContent = item.path;
        pathEl.title = item.path;
        meta.append(nameEl, pathEl);

        const countEl = document.createElement("span");
        countEl.className = "folder-rec-count";
        countEl.textContent = i18n.t("folderRecsCount", { n: Number(item.count || 0).toLocaleString() });

        row.append(cb, meta, countEl);
        if (item.already_added) {
          const addedEl = document.createElement("span");
          addedEl.className = "folder-rec-added";
          addedEl.textContent = i18n.t("folderRecsAdded");
          row.append(addedEl);
        }
        frag.append(row);
      }
      el.folderRecsList.innerHTML = "";
      el.folderRecsList.append(frag);
      el.folderRecsFooter?.classList.toggle("hidden", !hasSelectable);
      updateRecommendedAddBtn();
    } catch {
      setFolderRecsMessage(i18n.t("folderRecsFailed"));
    } finally {
      if (el.btnRefreshFolderRecs) el.btnRefreshFolderRecs.disabled = false;
    }
  }

  async function submitRecommendedFolders() {
    const folders = Array.from(discoveredFolderPaths);
    if (!folders.length || !el.btnAddRecommendedFolders) return;
    el.btnAddRecommendedFolders.disabled = true;
    try {
      const res = await apiJson("/api/folders/add-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folders }),
      });
      closeManualFolderModal();
      showToast(i18n.t("toastFoldersBatchAdded", { n: res.count || folders.length }));
      pollStatus();
    } catch (err) {
      showToast(err.message || i18n.t("toastFolderAddFailed"));
      updateRecommendedAddBtn();
    }
  }

  function openManualFolderModal() {
    if (!el.manualFolderModal || !el.manualFolderInput) return;
    el.manualFolderInput.value = "";
    el.btnFindSampleImage.classList.toggle("hidden", typeof desktopBridge?.pickImageFolder !== "function");
    el.manualFolderModal.classList.remove("hidden");
    void loadFolderRecommendations(false);
    setTimeout(() => (desktopBridge?.pickImageFolder ? el.btnFindSampleImage : el.manualFolderInput).focus(), 30);
  }

  async function addFolderPath(folder) {
    const res = await apiJson("/api/folders/add", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folder }),
    });
    closeManualFolderModal();
    showToast(i18n.t("toastFolderAdded", { name: res.name }));
    pollStatus();
  }

  async function browseForFolder() {
    el.btnBrowseFolder.disabled = true;
    try {
      let folder;
      if (desktopBridge?.pickFolder) {
        folder = await desktopBridge.pickFolder(i18n.t("pickFolderTitle"));
      } else {
        const result = await apiJson("/api/folders/pick", { method: "POST" });
        if (result.cancelled) return;
        folder = result.folder;
      }
      if (folder) await addFolderPath(folder);
    } catch (err) {
      showToast(err.message || i18n.t("toastFolderAddFailed"));
    } finally {
      el.btnBrowseFolder.disabled = false;
    }
  }

  async function findSampleImageFolder() {
    if (!desktopBridge?.pickImageFolder) return;
    el.btnFindSampleImage.disabled = true;
    el.btnFindSampleImage.textContent = i18n.t("btnSearchingImage");
    try {
      const folder = await desktopBridge.pickImageFolder();
      if (!folder) return;
      await addFolderPath(folder);
    } catch (err) {
      showToast(err.message || i18n.t("toastFolderAddFailed"));
    } finally {
      el.btnFindSampleImage.disabled = false;
      el.btnFindSampleImage.textContent = i18n.t("btnFindSampleImage");
    }
  }

  function closeManualFolderModal() {
    el.manualFolderModal?.classList.add("hidden");
  }

  async function submitManualFolder() {
    const raw = (el.manualFolderInput?.value || "").trim();
    if (!raw) return;
    el.btnManualFolderSubmit.disabled = true;
    try {
      await addFolderPath(raw);
    } catch (err) {
      showToast(err.message || i18n.t("toastFolderAddFailed"));
    } finally {
      el.btnManualFolderSubmit.disabled = false;
    }
  }

  async function pickAndAddFolder(ev) {
    if (ev && ev.shiftKey) openManualFolderModal();
    else openManualFolderModal();
  }

  async function triggerReindex() {
    if (indexBusy || indexRequestPending) return;
    indexRequestPending = true;
    updateIndexButton();
    try {
      const result = await apiJson("/api/reindex", { method: "POST" });
      indexRequestVersion += 1;
      indexBusy = true;
      el.indexBanner.classList.remove("hidden");
      el.indexFill.style.width = "0%";
      el.indexText.textContent = i18n.t(result.status === "already_queued" ? "indexAlreadyQueued" : "indexQueued");
      pollStatus();
    } catch (err) {
      showToast(err.message || i18n.t("indexFailed"));
    } finally {
      indexRequestPending = false;
      updateIndexButton();
    }
  }

  function setupInfiniteScroll() {
    if (!("IntersectionObserver" in window)) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          if (
            !viewFailure &&
            state.showLowConfidenceSearch &&
            state.lowConfidenceHasMore &&
            !state.lowConfidenceLoading &&
            !state.lowConfidenceError
          ) {
            loadLowConfidencePage();
          } else if (!viewFailure && state.pagination.hasMore && !state.pagination.loading) {
            refreshView(true);
          }
        }
      },
      { rootMargin: "650px 0px" }
    );
    obs.observe(el.loadMoreSentinel);
  }

  function bindEvents() {
    el.btnTheme.addEventListener("click", () => {
      const cur = document.documentElement.getAttribute("data-theme") || "light";
      applyTheme(cur === "dark" ? "light" : "dark");
    });

    el.npuPill.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleDeviceDropdown();
    });

    document.addEventListener("click", (ev) => {
      if (!el.deviceMenuWrap.contains(ev.target)) {
        closeDeviceDropdown();
      }
      if (el.navCustomizeWrap && !el.navCustomizeWrap.contains(ev.target)) {
        closeNavCustomizeMenu();
      }
    });

    el.btnCustomizeNav?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      toggleNavCustomizeMenu();
    });
    el.btnResetNavTabs?.addEventListener("click", () => {
      state.visibleNavTabs = [...DEFAULT_NAV_TABS];
      saveNavTabs();
      applyNavTabs();
      renderNavCustomizeList();
    });

    el.modeNav.addEventListener("click", (ev) => {
      const btn = ev.target.closest(".mode-tab");
      if (!btn) return;
      switchTab(btn.dataset.tab || "photos");
    });

    el.searchForm.addEventListener("submit", (ev) => {
      ev.preventDefault();
      state.similarId = null;
      state.query = el.searchInput.value.trim();
      clearSelectedPhotos();
      refreshView();
    });

    el.searchInput.addEventListener("input", () => {
      const val = el.searchInput.value.trim();
      el.btnClearSearch.classList.toggle("hidden", !val && !state.similarId);
      el.shortcutHint.classList.toggle("hidden", Boolean(el.searchInput.value));
    });
    el.searchInput.addEventListener("focus", () => {
      void ensurePeopleForSearch();
    });
    el.btnClearSearchPerson?.addEventListener("click", () => {
      state.searchPerson = null;
      updateSearchPersonChipUI();
      renderSearchPeopleRow();
      refreshView();
    });
    el.btnViewVideoMatches?.addEventListener("click", () => {
      el.searchVideoHint?.classList.add("hidden");
      if (state.visibleNavTabs.includes("videos")) {
        state.tab = "videos";
      } else {
        state.tab = "photos";
        state.mediaScope = "videos";
      }
      refreshView();
    });

    el.mediaScopeGroup?.addEventListener("click", (ev) => {
      const btn = ev.target.closest(".seg-btn[data-scope]");
      if (!btn) return;
      const nextScope = btn.dataset.scope || "all";
      if (nextScope === state.mediaScope) return;
      state.mediaScope = nextScope;
      if (nextScope === "videos" && state.folder) {
        const folderRow = state.foldersCache.find((f) => f.folder === state.folder);
        if (!folderRow || Number(folderRow.video_count || 0) === 0) {
          state.folder = "";
        }
      }
      clearSelectedPhotos();
      refreshView();
    });

    el.btnCleanupSimilar?.addEventListener("click", () => {
      state.cleanupSubView = "similar";
      clearSelectedPhotos();
      refreshView();
    });
    el.btnCleanupFlaws?.addEventListener("click", () => {
      state.cleanupSubView = "flaws";
      clearSelectedPhotos();
      refreshView();
    });

    el.btnOpenOcrPack?.addEventListener("click", () => {
      openPacksModal();
      const ocrCard = el.packsList?.querySelector('[data-pack-id="ocr"]');
      ocrCard?.querySelector("button:not(:disabled)")?.focus();
    });

    el.btnPrivacy?.addEventListener("click", () => void openPrivacyModal());
    el.btnClosePrivacy?.addEventListener("click", closePrivacyModal);
    el.privacyModal?.addEventListener("click", (ev) => {
      if (ev.target === el.privacyModal) closePrivacyModal();
    });
    el.btnClearFaces?.addEventListener("click", confirmClearFaces);

    el.btnNewCollection?.addEventListener("click", () => openCollectionPicker([], ""));
    el.btnSaveAsCollection?.addEventListener("click", () => {
      const ids = (state.items || [])
        .filter((it) => it._kind !== "video")
        .map((it) => it.id);
      if (!ids.length) return;
      const suggested =
        state.query ||
        (state.searchPerson ? state.searchPerson.display_name : "") ||
        (state.activeTag ? state.activeTag : "") ||
        (state.activeLocation ? state.activeLocation : "");
      openCollectionPicker(ids, suggested);
    });
    el.btnBatchCollection?.addEventListener("click", () => {
      if (state.selectedPhotoIds.length === 0) return;
      openCollectionPicker([...state.selectedPhotoIds], "");
    });
    el.btnBatchRemoveFromCollection?.addEventListener("click", async () => {
      if (!state.activeCollectionId || state.selectedPhotoIds.length === 0) return;
      await removePhotosFromCollection(state.activeCollectionId, [...state.selectedPhotoIds]);
      clearSelectedPhotos();
      refreshView();
    });
    el.btnExitCollection?.addEventListener("click", () => {
      state.activeCollectionId = null;
      state.query = "";
      el.searchInput.value = "";
      clearSelectedPhotos();
      refreshView();
    });
    el.btnSaveCollectionName?.addEventListener("click", () => void renameActiveCollection());
    el.collectionRenameInput?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        void renameActiveCollection();
      }
    });
    el.btnDeleteCollection?.addEventListener("click", confirmDeleteActiveCollection);

    el.btnCloseCollectionPicker?.addEventListener("click", closeCollectionPicker);
    el.collectionPickerModal?.addEventListener("click", (ev) => {
      if (ev.target === el.collectionPickerModal) closeCollectionPicker();
    });
    el.btnCreateCollectionConfirm?.addEventListener("click", () => void submitCreateCollection());
    el.newCollectionNameInput?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        void submitCreateCollection();
      }
    });

    el.btnClearSearch.addEventListener("click", clearSearchOnly);
    el.btnExitSimilar.addEventListener("click", clearSearchOnly);
    el.btnExitPerson.addEventListener("click", () => {
      state.personId = null;
      state.query = "";
      el.searchInput.value = "";
      refreshView();
    });
    el.btnExitCoPhotos.addEventListener("click", () => {
      state.coPair = null;
      state.peopleSubView = "graph";
      refreshView();
    });

    el.btnPeopleListView.addEventListener("click", () => {
      state.peopleSubView = "list";
      refreshView();
    });
    el.btnPeopleGraphView.addEventListener("click", () => {
      state.peopleSubView = "graph";
      state.similarPeopleOpen = false;
      refreshView();
    });
    el.btnToggleSimilarPeople?.addEventListener("click", () => {
      state.similarPeopleOpen = !state.similarPeopleOpen;
      syncSimilarPeopleVisibility();
    });

    el.btnSavePersonName.addEventListener("click", savePersonName);
    el.personRenameInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        savePersonName();
      }
    });

    el.flawPills.addEventListener("click", (ev) => {
      const pill = ev.target.closest(".flaw-pill");
      if (!pill) return;
      const clicked = pill.dataset.kind || "all";
      // Click active specific flaw pill again to return to All.
      state.flawKind = state.flawKind === clicked && clicked !== "all" ? "all" : clicked;
      refreshView();
    });

    el.btnRetryView.addEventListener("click", () => {
      if (viewFailure) refreshView(viewFailure.append);
    });
    el.btnEmptyReset.addEventListener("click", () => {
      const { action } = el.btnEmptyReset.dataset;
      if (action === "folder") return pickAndAddFolder();
      if (action === "packs") {
        openPacksModal();
        const faces = el.packsList.querySelector('[data-pack-id="faces"]');
        faces?.querySelector("button:not(:disabled)")?.focus();
        return;
      }
      if (action === "peopleList") return el.btnPeopleListView.click();
      if (action === "newCollection") return openCollectionPicker([], "");
      if (action !== "reset") return;
      state.folder = "";
      state.flawKind = "all";
      state.personId = null;
      state.coPair = null;
      state.searchPerson = null;
      state.favoritesOnly = false;
      state.activeTag = "";
      state.activeLocation = "";
      state.activeColor = "";
      clearSelectedPhotos();
      if (state.tab === "cleanup" || state.tab === "similar") {
        state.tab = "photos";
      }
      clearSearchOnly();
    });

    el.quickChips.addEventListener("click", (ev) => {
      const chip = ev.target.closest(".chip");
      if (!chip) return;
      const nextQ = chip.dataset.q || "";
      // Click active chip again to deselect and return to browse.
      if (!state.similarId && state.query === nextQ) {
        clearSearchOnly();
        return;
      }
      state.similarId = null;
      state.query = nextQ;
      el.searchInput.value = state.query;
      el.searchInput.blur();
      refreshView();
    });

    el.btnFoldSimilar.addEventListener("click", () => {
      state.foldSimilar = !state.foldSimilar;
      localStorage.setItem("aperdex.foldSimilar", state.foldSimilar ? "1" : "0");
      updateTabChrome();
      showToast(state.foldSimilar ? "已开启搜图与浏览折叠相似照片" : "已关闭折叠相似，显示全部照片");
      refreshView();
    });

    el.graphMinSharedGroup.addEventListener("click", (ev) => {
      const btn = ev.target.closest(".seg-btn");
      if (!btn) return;
      state.graphMinShared = Number(btn.dataset.min || 1);
      if (state.graphRawData) {
        renderPeopleGraph(state.graphRawData);
      }
    });
    el.graphFolderSelect.addEventListener("change", () => {
      state.graphFolder = el.graphFolderSelect.value || "";
      state.graphFocusPersonId = 0;
      state.graphMinShared = null;
      refreshView();
    });
    el.graphFocusSelect.addEventListener("change", () => {
      state.graphFocusPersonId = Number(el.graphFocusSelect.value || 0);
      if (state.graphRawData) {
        renderPeopleGraph(state.graphRawData);
      }
    });
    el.graphLimitSelect.addEventListener("change", () => {
      state.graphMaxNodes = Number(el.graphLimitSelect.value || 20);
      if (state.graphRawData) {
        renderPeopleGraph(state.graphRawData);
      }
    });
    el.btnGraphZoomIn.addEventListener("click", () => state.graphController?.zoomBy(1.22));
    el.btnGraphZoomOut.addEventListener("click", () => state.graphController?.zoomBy(1 / 1.22));
    el.btnGraphZoomReset.addEventListener("click", () => state.graphController?.resetZoom());
    el.btnGraphFit.addEventListener("click", () => state.graphController?.fitToView());

    el.btnShuffle.addEventListener("click", () => {
      state.mode = "random";
      refreshView();
    });

    el.btnAspectNatural.addEventListener("click", () => {
      state.aspect = "natural";
      localStorage.setItem("photoAspect", state.aspect);
      applyViewPreferences();
      refreshView();
    });
    el.btnAspectSquare.addEventListener("click", () => {
      state.aspect = "square";
      localStorage.setItem("photoAspect", state.aspect);
      applyViewPreferences();
      refreshView();
    });

    el.btnDensityComfortable.addEventListener("click", () => {
      state.density = "comfortable";
      localStorage.setItem("photoDensity", state.density);
      applyViewPreferences();
    });
    el.btnDensityCompact.addEventListener("click", () => {
      state.density = "compact";
      localStorage.setItem("photoDensity", state.density);
      applyViewPreferences();
    });

    el.btnBenchmark.addEventListener("click", startBenchmark);
    el.btnAddFolder.addEventListener("click", (ev) => pickAndAddFolder(ev));
    el.btnIndexPause?.addEventListener("click", () => setIndexingControl({ paused: !state.indexPaused }));
    el.btnIndexLowPower?.addEventListener("click", () => setIndexingControl({ low_power: !state.indexLowPower }));
    el.toggleLowPower?.addEventListener("change", () => setIndexingControl({ low_power: Boolean(el.toggleLowPower.checked) }));
    el.btnToggleFilters?.addEventListener("click", () => {
      state.filtersOpen = !state.filtersOpen;
      updateTabChrome();
      updateFilterBarUI();
    });
    el.filterOrientation?.addEventListener("change", () => {
      state.orientation = el.filterOrientation.value;
      updateFilterBarUI();
      refreshView();
    });
    el.filterFileKind?.addEventListener("change", () => {
      state.fileKind = el.filterFileKind.value;
      updateFilterBarUI();
      refreshView();
    });
    el.filterTimeRange?.addEventListener("change", () => {
      state.timeRange = el.filterTimeRange.value;
      state.activeYm = "";
      updateFilterBarUI();
      refreshView();
    });
    el.filterCull?.addEventListener("change", () => {
      state.cullFilter = el.filterCull.value;
      updateFilterBarUI();
      refreshView();
    });
    el.btnClearFilters?.addEventListener("click", clearAllFilters);
    el.colorSwatchBar?.addEventListener("click", (ev) => {
      const dot = ev.target.closest(".color-dot[data-color]");
      if (!dot) return;
      const hex = String(dot.dataset.color || "").toLowerCase();
      state.activeColor = state.activeColor === hex ? "" : hex;
      updateFilterBarUI();
      refreshView();
    });
    el.filterColorPicker?.addEventListener("input", () => {
      const hex = String(el.filterColorPicker.value || "").toLowerCase();
      if (!hex) return;
      state.activeColor = hex;
      updateFilterBarUI();
      refreshView();
    });
    el.btnLbCutout?.addEventListener("click", toggleLightboxCutout);
    el.btnLbCutoutSave?.addEventListener("click", saveLightboxCutout);
    el.btnCleanRejected?.addEventListener("click", confirmCleanRejected);
    el.btnBatchCompare?.addEventListener("click", () => {
      const selSet = new Set(state.selectedPhotoIds);
      const picked = state.items.filter((it) => it._kind !== "video" && selSet.has(it.id)).slice(0, 4);
      if (picked.length >= 2) openCompareModal(picked);
    });
    el.lbCullStars?.addEventListener("click", (ev) => {
      const btn = ev.target.closest(".cull-star");
      if (!btn || !state.lightboxActivePhoto) return;
      const star = Number(btn.dataset.star || 0);
      const cur = Number(state.lightboxActivePhoto.rating || 0);
      void updatePhotoCull(state.lightboxActivePhoto.id, { rating: cur === star ? 0 : star });
    });
    el.btnLbReject?.addEventListener("click", () => {
      if (!state.lightboxActivePhoto) return;
      void updatePhotoCull(state.lightboxActivePhoto.id, { rejected: !state.lightboxActivePhoto.rejected });
    });
    el.btnCompareZoom?.addEventListener("click", toggleCompareZoom);
    el.btnCloseCompare?.addEventListener("click", closeCompareModal);
    el.compareModal?.addEventListener("click", (ev) => {
      if (ev.target === el.compareModal) closeCompareModal();
    });
    el.btnManualFolderCancel?.addEventListener("click", closeManualFolderModal);
    el.btnFindSampleImage?.addEventListener("click", findSampleImageFolder);
    el.btnBrowseFolder?.addEventListener("click", browseForFolder);
    el.btnManualFolderSubmit?.addEventListener("click", submitManualFolder);
    el.btnRefreshFolderRecs?.addEventListener("click", () => loadFolderRecommendations(true));
    el.btnAddRecommendedFolders?.addEventListener("click", submitRecommendedFolders);
    el.manualFolderInput?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        submitManualFolder();
      } else if (ev.key === "Escape") {
        closeManualFolderModal();
      }
    });
    el.btnReindex.addEventListener("click", triggerReindex);
    el.btnPacks?.addEventListener("click", openPacksModal);
    el.btnClosePacks?.addEventListener("click", closePacksModal);
    for (const tab of el.settingsTabs || []) {
      tab.addEventListener("click", () => switchSettingsPane(tab.dataset.pane));
    }
    el.updateDetails?.addEventListener("click", () => switchSettingsPane("updates"));
    document.addEventListener("aperdex:language-changed", () => switchSettingsPane(activeSettingsPane));
    el.packsModal?.addEventListener("click", (ev) => {
      if (ev.target === el.packsModal) closePacksModal();
    });
    el.btnClosePersonPreview?.addEventListener("click", closePersonPreviewModal);
    el.btnPersonPreviewOpenAll?.addEventListener("click", () => {
      const targetId = personPreviewActiveId;
      closePersonPreviewModal();
      if (targetId) selectPerson(targetId);
    });
    el.personPreviewModal?.addEventListener("click", (ev) => {
      if (ev.target === el.personPreviewModal) closePersonPreviewModal();
    });
    el.toggleAutoWatch?.addEventListener("change", async () => {
      const enabled = Boolean(el.toggleAutoWatch.checked);
      try {
        await apiJson("/api/settings/auto-watch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled }),
        });
        state.autoWatchEnabled = enabled;
        showToast(enabled ? "已开启后台自动监听文件夹" : "已暂停后台自动监听");
      } catch (err) {
        el.toggleAutoWatch.checked = !enabled;
        showToast(err.message || "保存监听设置失败");
      }
    });

    el.btnLang?.addEventListener("click", () => {
      i18n.toggleLang();
      document.dispatchEvent(new Event("aperdex:language-changed"));
      updateTabChrome();
      if (el.packsModal && !el.packsModal.classList.contains("hidden")) {
        renderPacksModal();
      }
      updateResultStatsText();
      updateSentinelUI();
      pollStatus();
      refreshView();
    });

    el.btnPeopleShowMore?.addEventListener("click", () => {
      state.showLowConfidencePeople = !state.showLowConfidencePeople;
      renderPeopleGrid(state.peopleCache || []);
    });
    el.btnSearchShowMore?.addEventListener("click", () => {
      void toggleSearchLowConfidence();
    });

    el.btnFilterFavs?.addEventListener("click", () => {
      state.favoritesOnly = !state.favoritesOnly;
      clearSelectedPhotos();
      refreshView();
    });
    el.btnSelectMode?.addEventListener("click", () => {
      state.selectMode = !state.selectMode;
      state.selectedPhotoIds = [];
      updateTabChrome();
    });
    el.btnBatchSelectAll?.addEventListener("click", () => {
      state.selectedPhotoIds = getAllVisibleSelectablePhotos().map((it) => it.id);
      updateBatchBarUI();
    });
    el.btnBatchClear?.addEventListener("click", () => {
      state.selectedPhotoIds = [];
      updateBatchBarUI();
    });
    el.btnBatchFav?.addEventListener("click", () => {
      const nextFav = !areAllSelectedFavorited();
      toggleFavoriteIds([...state.selectedPhotoIds], nextFav);
    });
    const submitBatchTag = () => {
      const raw = el.batchTagInput?.value.trim();
      if (!raw || state.selectedPhotoIds.length === 0) return;
      el.batchTagInput.value = "";
      updateTagsForPhotos([...state.selectedPhotoIds], [raw], []);
    };
    el.btnBatchTag?.addEventListener("click", submitBatchTag);
    el.batchTagInput?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        submitBatchTag();
      }
    });
    el.btnBatchExport?.addEventListener("click", () => {
      exportSelectedPhotos([...state.selectedPhotoIds]);
    });
    el.btnBatchTrash?.addEventListener("click", () => {
      trashPhotosWithConfirm([...state.selectedPhotoIds]);
    });

    el.btnConfirmCancel.addEventListener("click", closeConfirmDialog);
    el.btnConfirmOk.addEventListener("click", async () => {
      const fn = confirmCallback;
      closeConfirmDialog();
      if (typeof fn === "function") await fn();
    });
    el.confirmModal.addEventListener("click", (ev) => {
      if (ev.target === el.confirmModal) closeConfirmDialog();
    });

    el.btnLightboxClose.addEventListener("click", closeLightbox);
    el.btnLightboxPrev.addEventListener("click", () => stepLightbox(-1));
    el.btnLightboxNext.addEventListener("click", () => stepLightbox(1));
    el.lightbox.addEventListener("click", (ev) => {
      if (ev.target === el.lightbox) closeLightbox();
    });

    el.btnLbSimilar.addEventListener("click", () => {
      const active = state.lightboxActivePhoto || state.items[state.lightboxIndex];
      if (active && state.items[state.lightboxIndex]?._kind === "photo") {
        startSimilarSearch(active);
      }
    });
    el.btnLbDismissFlaw.addEventListener("click", () => {
      const active = state.lightboxActivePhoto || state.items[state.lightboxIndex];
      if (active && state.items[state.lightboxIndex]?._kind === "photo") {
        dismissFlaw(active.id);
      }
    });
    el.btnLbReveal.addEventListener("click", () => {
      if (state.lightboxIndex >= 0) {
        const base = state.items[state.lightboxIndex];
        const cur = state.lightboxActivePhoto || base;
        revealItem(cur.id, base._kind === "video", cur.path || "");
      }
    });
    el.btnLbCopyPath.addEventListener("click", async () => {
      if (state.lightboxIndex < 0) return;
      const p = state.lightboxActivePhoto || state.items[state.lightboxIndex];
      try {
        await navigator.clipboard.writeText(p.path);
        showToast("已复制完整文件路径");
      } catch {
        showToast(p.path);
      }
    });
    el.btnLbFavorite?.addEventListener("click", () => {
      const active = state.lightboxActivePhoto || state.items[state.lightboxIndex];
      if (active && state.items[state.lightboxIndex]?._kind === "photo") {
        toggleFavoritePhoto(active, !Boolean(active.is_favorite));
      }
    });
    el.lbTagInput?.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        const raw = el.lbTagInput.value.trim();
        const active = state.lightboxActivePhoto || state.items[state.lightboxIndex];
        if (!raw || !active) return;
        el.lbTagInput.value = "";
        updateTagsForPhotos([active.id], [raw], [], active);
      }
    });
    el.btnLbTrash?.addEventListener("click", () => {
      const active = state.lightboxActivePhoto || state.items[state.lightboxIndex];
      if (active && state.items[state.lightboxIndex]?._kind === "photo") {
        trashPhotosWithConfirm([active.id]);
      }
    });
    el.btnLbCollection?.addEventListener("click", () => {
      const active = state.lightboxActivePhoto || state.items[state.lightboxIndex];
      if (active && state.items[state.lightboxIndex]?._kind === "photo") {
        openCollectionPicker([active.id], "");
      }
    });
    el.btnLbCopyOcr?.addEventListener("click", async () => {
      const raw = el.lbOcrBlock?.dataset.rawText || "";
      if (!raw) return;
      try {
        await navigator.clipboard.writeText(raw);
        showToast(i18n.t("toastCopiedOcr"));
      } catch {
        showToast(raw.slice(0, 80));
      }
    });

    document.addEventListener("keydown", (ev) => {
      if (el.privacyModal && !el.privacyModal.classList.contains("hidden")) {
        if (ev.key === "Escape") closePrivacyModal();
        return;
      }
      if (el.navCustomizeMenu && !el.navCustomizeMenu.classList.contains("hidden")) {
        if (ev.key === "Escape") {
          closeNavCustomizeMenu();
          return;
        }
      }
      if (el.collectionPickerModal && !el.collectionPickerModal.classList.contains("hidden")) {
        if (ev.key === "Escape") closeCollectionPicker();
        return;
      }
      if (el.packsModal && !el.packsModal.classList.contains("hidden")) {
        if (ev.key === "Escape") closePacksModal();
        if (ev.key === "Tab") {
          const controls = Array.from(el.packsModal.querySelectorAll("button:not(:disabled), input:not(:disabled), summary"))
            .filter((control) => control.getClientRects().length);
          const current = controls.indexOf(document.activeElement);
          if (current < 0 || (ev.shiftKey ? current === 0 : current === controls.length - 1)) {
            ev.preventDefault();
            controls[ev.shiftKey ? controls.length - 1 : 0]?.focus();
          }
        }
        return;
      }
      if (!el.confirmModal.classList.contains("hidden") && ev.key === "Escape") {
        closeConfirmDialog();
        return;
      }
      if (!el.deviceDropdown.classList.contains("hidden") && ev.key === "Escape") {
        closeDeviceDropdown();
        return;
      }
      if (el.compareModal && !el.compareModal.classList.contains("hidden")) {
        if (ev.key === "Escape") closeCompareModal();
        else if (ev.key.toLowerCase() === "z") toggleCompareZoom();
        return;
      }
      if (!el.lightbox.classList.contains("hidden")) {
        const activeTag = document.activeElement?.tagName || "";
        const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(activeTag);
        if (ev.key === "Escape") closeLightbox();
        else if (!typing && ev.key === "ArrowLeft") stepLightbox(-1);
        else if (!typing && ev.key === "ArrowRight") stepLightbox(1);
        else if (!typing && state.lightboxActivePhoto && /^[0-5]$/.test(ev.key)) {
          ev.preventDefault();
          void updatePhotoCull(state.lightboxActivePhoto.id, { rating: Number(ev.key) });
        } else if (!typing && state.lightboxActivePhoto && ev.key.toLowerCase() === "x") {
          ev.preventDefault();
          void updatePhotoCull(state.lightboxActivePhoto.id, { rejected: !state.lightboxActivePhoto.rejected });
        }
        return;
      }
      if (
        el.personPreviewModal &&
        !el.personPreviewModal.classList.contains("hidden") &&
        ev.key === "Escape"
      ) {
        closePersonPreviewModal();
        return;
      }
      if (
        ev.key === "/" &&
        document.activeElement !== el.searchInput &&
        !["INPUT", "TEXTAREA"].includes(document.activeElement?.tagName || "")
      ) {
        ev.preventDefault();
        el.searchInput.focus();
      }
    });
  }

  async function setIndexingControl(payload) {
    try {
      const next = await apiJson("/api/indexing/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      state.indexPaused = Boolean(next.paused);
      state.indexLowPower = Boolean(next.low_power);
      if (el.btnIndexPause) {
        el.btnIndexPause.textContent = i18n.t(state.indexPaused ? "btnIndexResume" : "btnIndexPause");
      }
      if (el.btnIndexLowPower) {
        el.btnIndexLowPower.setAttribute("aria-pressed", state.indexLowPower ? "true" : "false");
      }
      if (el.toggleLowPower) {
        el.toggleLowPower.checked = state.indexLowPower;
      }
      if (typeof payload.paused === "boolean") {
        showToast(i18n.t(state.indexPaused ? "toastIndexPaused" : "toastIndexResumed"));
      } else if (typeof payload.low_power === "boolean") {
        showToast(i18n.t(state.indexLowPower ? "toastLowPowerOn" : "toastLowPowerOff"));
      }
    } catch (err) {
      showToast(err.message || i18n.t("toastActionFailed"));
    }
  }

  function updateFilterBarUI() {
    const activeCount = [
      state.orientation,
      state.fileKind,
      state.timeRange || state.activeYm,
      state.cullFilter,
      state.activeLocation,
      state.activeTag,
      state.activeColor,
    ].filter(Boolean).length;
    el.btnClearFilters?.classList.toggle("hidden", activeCount === 0);
    el.btnToggleFilters?.classList.toggle("is-active", activeCount > 0);
    if (el.filterActiveCount) {
      el.filterActiveCount.textContent = String(activeCount);
      el.filterActiveCount.classList.toggle("hidden", activeCount === 0);
    }
    el.filterOrientation?.classList.toggle("is-active", Boolean(state.orientation));
    el.filterFileKind?.classList.toggle("is-active", Boolean(state.fileKind));
    el.filterTimeRange?.classList.toggle("is-active", Boolean(state.timeRange || state.activeYm));
    el.filterCull?.classList.toggle("is-active", Boolean(state.cullFilter));
    if (el.colorSwatchBar) {
      let matchedPreset = false;
      el.colorSwatchBar.querySelectorAll(".color-dot[data-color]").forEach((btn) => {
        const isAct = Boolean(state.activeColor) && btn.dataset.color?.toLowerCase() === state.activeColor;
        btn.classList.toggle("active", isAct);
        if (isAct) matchedPreset = true;
      });
      if (el.colorCustomWrap) {
        const isCustom = Boolean(state.activeColor) && !matchedPreset;
        el.colorCustomWrap.classList.toggle("active", isCustom);
        el.colorCustomWrap.style.setProperty("--swatch", isCustom ? state.activeColor : "");
        if (isCustom && el.filterColorPicker) el.filterColorPicker.value = state.activeColor;
      }
    }
  }

  function clearAllFilters() {
    state.orientation = "";
    state.fileKind = "";
    state.timeRange = "";
    state.activeYm = "";
    state.cullFilter = "";
    state.activeLocation = "";
    state.activeTag = "";
    state.activeColor = "";
    if (el.filterOrientation) el.filterOrientation.value = "";
    if (el.filterFileKind) el.filterFileKind.value = "";
    if (el.filterTimeRange) el.filterTimeRange.value = "";
    if (el.filterCull) el.filterCull.value = "";
    renderLocationPills();
    renderTagPills();
    updateFilterBarUI();
    refreshView();
  }

  function applyLightboxCameraFields(camera, lens, exposure) {
    if (el.lbCameraRow && el.lbCamera) {
      el.lbCamera.textContent = camera || "";
      el.lbCameraRow.classList.toggle("hidden", !camera);
    }
    if (el.lbLensRow && el.lbLens) {
      el.lbLens.textContent = lens || "";
      el.lbLensRow.classList.toggle("hidden", !lens);
    }
    if (el.lbExposureRow && el.lbExposure) {
      el.lbExposure.textContent = exposure || "";
      el.lbExposureRow.classList.toggle("hidden", !exposure);
    }
  }

  function renderLightboxCameraExif(photo, token) {
    const cam = String(photo.camera || "").trim();
    const lens = String(photo.lens || "").trim();
    const exp = String(photo.exposure || "").trim();
    applyLightboxCameraFields(cam, lens, exp);
    renderLightboxOcrText(photo._fullOcrText || photo.ocr_text || "", state.query);
    if (!photo._metaChecked) {
      photo._metaChecked = true;
      apiJson(`/api/photo/${photo.id}/meta`)
        .then((meta) => {
          photo.camera = meta.camera || "";
          photo.lens = meta.lens || "";
          photo.exposure = meta.exposure || "";
          photo._fullOcrText = meta.ocr_text || "";
          if (Array.isArray(meta.collection_ids)) {
            photo.collection_ids = meta.collection_ids;
          }
          if (
            token === lightboxToken &&
            !el.lightbox.classList.contains("hidden") &&
            state.lightboxActivePhoto &&
            state.lightboxActivePhoto.id === photo.id
          ) {
            applyLightboxCameraFields(photo.camera, photo.lens, photo.exposure);
            renderLightboxOcrText(photo._fullOcrText || photo.ocr_text || "", state.query);
          }
        })
        .catch(() => {});
    }
  }

  function renderLightboxPalette(palette) {
    if (!el.lbPaletteStrip) return;
    if (!Array.isArray(palette) || palette.length === 0) {
      el.lbPaletteStrip.classList.add("hidden");
      el.lbPaletteStrip.replaceChildren();
      return;
    }
    const frag = document.createDocumentFragment();
    for (const hex of palette.slice(0, 5)) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "lb-palette-chip";
      chip.style.setProperty("--chip-color", hex);
      chip.title = hex.toUpperCase();
      chip.setAttribute("aria-label", hex);
      chip.addEventListener("click", () => {
        closeLightbox();
        state.tab = "photos";
        state.similarId = null;
        state.activeColor = String(hex).toLowerCase();
        state.filtersOpen = true;
        updateTabChrome();
        updateFilterBarUI();
        refreshView();
      });
      frag.appendChild(chip);
    }
    el.lbPaletteStrip.replaceChildren(frag);
    el.lbPaletteStrip.classList.remove("hidden");
  }

  let lbCutoutObjectUrl = "";
  let lbCutoutShowing = false;
  let lbCutoutOriginalSrc = "";

  function setLbActionLabel(btn, text) {
    if (!btn) return;
    const span = btn.querySelector(".lb-action-label");
    if (span) {
      span.textContent = text;
    } else {
      btn.textContent = text;
    }
  }

  function resetLightboxCutoutPreview() {
    if (lbCutoutObjectUrl) {
      URL.revokeObjectURL(lbCutoutObjectUrl);
      lbCutoutObjectUrl = "";
    }
    lbCutoutShowing = false;
    lbCutoutOriginalSrc = "";
    el.lightboxStage?.classList.remove("is-cutout-preview");
    el.btnLbCutoutSave?.classList.add("hidden");
    if (el.btnLbCutout) {
      el.btnLbCutout.disabled = false;
      setLbActionLabel(el.btnLbCutout, i18n.t("btnLbCutout"));
    }
  }

  async function toggleLightboxCutout() {
    const photo = state.lightboxActivePhoto;
    if (!photo || !el.btnLbCutout) return;
    if (lbCutoutShowing) {
      const orig = lbCutoutOriginalSrc || `/api/photo/${photo.id}?thumb=0`;
      resetLightboxCutoutPreview();
      el.lightboxImg.src = orig;
      return;
    }
    el.btnLbCutout.disabled = true;
    setLbActionLabel(el.btnLbCutout, i18n.t("btnLbCutoutBusy"));
    try {
      const resp = await fetch(`/api/photos/${photo.id}/cutout`, { method: "POST" });
      if (resp.status === 409) {
        resetLightboxCutoutPreview();
        closeLightbox();
        switchSettingsPane("packs");
        openPacksModal();
        showToast(i18n.t("toastCutoutNeedPack"));
        return;
      }
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.detail || `HTTP ${resp.status}`);
      }
      const blob = await resp.blob();
      if (!state.lightboxActivePhoto || state.lightboxActivePhoto.id !== photo.id) return;
      lbCutoutOriginalSrc = el.lightboxImg.src;
      lbCutoutObjectUrl = URL.createObjectURL(blob);
      lbCutoutShowing = true;
      el.lightboxImg.src = lbCutoutObjectUrl;
      el.lightboxStage?.classList.add("is-cutout-preview");
      el.btnLbCutout.disabled = false;
      setLbActionLabel(el.btnLbCutout, i18n.t("btnLbCutoutBack"));
      el.btnLbCutoutSave?.classList.remove("hidden");
    } catch (err) {
      resetLightboxCutoutPreview();
      showToast(err.message || i18n.t("toastActionFailed"));
    }
  }

  async function saveLightboxCutout() {
    const photo = state.lightboxActivePhoto;
    if (!photo || !el.btnLbCutoutSave) return;
    el.btnLbCutoutSave.disabled = true;
    try {
      const res = await apiJson(`/api/photos/${photo.id}/cutout/save`, { method: "POST" });
      showToast(i18n.t("toastCutoutSaved", { name: res.filename }));
    } catch (err) {
      showToast(err.message || i18n.t("toastActionFailed"));
    } finally {
      el.btnLbCutoutSave.disabled = false;
    }
  }

  function updateCleanRejectedUI() {
    if (!el.btnCleanRejected) return;
    const count = Number(state.rejectedSummary?.count || 0);
    const bytes = Number(state.rejectedSummary?.total_bytes || 0);
    el.btnCleanRejected.classList.toggle("hidden", count <= 0);
    if (count > 0) {
      el.btnCleanRejected.textContent = i18n.t("btnCleanRejectedFmt", {
        n: formatNumber(count),
        size: formatSize(bytes),
      });
    }
  }

  async function refreshTimelineRail() {
    if (!el.timelineRail) return;
    if (!isPhotoSearchableView() || state.similarId || state.query || state.mode === "random") {
      el.timelineRail.classList.add("hidden");
      return;
    }
    try {
      const params = new URLSearchParams();
      if (state.folder && state.tab !== "collections") params.set("folder", state.folder);
      if (state.favoritesOnly) params.set("favorites_only", "1");
      if (state.activeTag) params.set("tag", state.activeTag);
      if (state.activeLocation) params.set("location", state.activeLocation);
      if (state.orientation) params.set("orientation", state.orientation);
      if (state.fileKind) params.set("file_kind", state.fileKind);
      if (state.cullFilter) params.set("cull", state.cullFilter);
      if (state.activeColor) params.set("color", state.activeColor);
      if (state.tab === "screenshots") {
        params.set("asset_kind", "screenshots");
      } else if (state.tab === "photos" && state.mediaScope === "photos") {
        params.set("asset_kind", "photos");
      }
      if (state.tab === "collections" && state.activeCollectionId) {
        params.set("collection_id", String(state.activeCollectionId));
      }
      if (state.searchPerson && isPhotoSearchableView()) {
        params.set("person_id", String(state.searchPerson.id));
      }
      const data = await apiJson(`/api/timeline?${params.toString()}`);
      const months = Array.isArray(data.months) ? data.months : [];
      state.timelineMonths = months;

      if (el.filterTimeRange) {
        const years = Array.from(new Set(months.map((m) => m.year).filter((y) => /^\d{4}$/.test(y))));
        Array.from(el.filterTimeRange.querySelectorAll("option[data-dyn-year]")).forEach((o) => o.remove());
        for (const y of years) {
          const opt = document.createElement("option");
          opt.value = y;
          opt.dataset.dynYear = "1";
          opt.textContent = i18n.getLang() === "en" ? y : `${y} 年`;
          el.filterTimeRange.appendChild(opt);
        }
        el.filterTimeRange.value = state.timeRange || "";
      }

      if (months.length < 2) {
        el.timelineRail.classList.add("hidden");
        return;
      }
      const frag = document.createDocumentFragment();
      const allBtn = document.createElement("button");
      allBtn.type = "button";
      allBtn.className = `timeline-tick${!state.activeYm ? " active" : ""}`;
      allBtn.textContent = i18n.t("timelineAll");
      allBtn.addEventListener("click", () => {
        state.activeYm = "";
        updateFilterBarUI();
        refreshView();
      });
      frag.appendChild(allBtn);

      for (const m of months.slice(0, 28)) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `timeline-tick${state.activeYm === m.ym ? " active" : ""}`;
        btn.textContent = m.ym;
        btn.title = `${m.ym} (${m.count})`;
        btn.addEventListener("click", () => {
          state.activeYm = state.activeYm === m.ym ? "" : m.ym;
          state.timeRange = "";
          if (el.filterTimeRange) el.filterTimeRange.value = "";
          updateFilterBarUI();
          refreshView();
        });
        frag.appendChild(btn);
      }
      el.timelineRail.replaceChildren(frag);
      el.timelineRail.classList.remove("hidden");
    } catch {
      el.timelineRail.classList.add("hidden");
    }
  }

  function updateLightboxCullUI(photo) {
    if (!photo) return;
    const rating = Number(photo.rating || 0);
    const rejected = Boolean(photo.rejected);
    if (el.lbCullStars) {
      el.lbCullStars.querySelectorAll(".cull-star").forEach((btn) => {
        const s = Number(btn.dataset.star || 0);
        btn.classList.toggle("active", !rejected && s <= rating);
      });
    }
    if (el.btnLbReject) {
      el.btnLbReject.classList.toggle("is-rejected", rejected);
      el.btnLbReject.textContent = i18n.t(rejected ? "btnLbUnreject" : "btnLbReject");
    }
  }

  function syncPhotoCullInMemory(photoId, rating, rejected) {
    for (const it of state.items) {
      if (it._kind !== "video" && it.id === photoId) {
        it.rating = rating;
        it.rejected = rejected;
      }
    }
    if (state.lightboxActivePhoto && state.lightboxActivePhoto.id === photoId) {
      state.lightboxActivePhoto.rating = rating;
      state.lightboxActivePhoto.rejected = rejected;
      updateLightboxCullUI(state.lightboxActivePhoto);
    }
    document.querySelectorAll(`.photo-card[data-pid="${photoId}"]`).forEach((card) => {
      card.classList.toggle("is-rejected", rejected);
      card.querySelector(".card-cull-badge")?.remove();
      if (rejected) {
        const b = document.createElement("span");
        b.className = "card-cull-badge is-rejected";
        b.textContent = i18n.t("cardRejectedBadge");
        card.appendChild(b);
      } else if (rating > 0) {
        const b = document.createElement("span");
        b.className = "card-cull-badge";
        b.textContent = "★".repeat(Math.min(5, rating));
        card.appendChild(b);
      }
    });
  }

  async function updatePhotoCull(photoId, payload) {
    try {
      const res = await apiJson(`/api/photos/${photoId}/cull`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      syncPhotoCullInMemory(photoId, Number(res.rating || 0), Boolean(res.rejected));
      if (res.rejected_summary) {
        state.rejectedSummary = res.rejected_summary;
        updateCleanRejectedUI();
      }
      return res;
    } catch (err) {
      showToast(err.message || i18n.t("toastActionFailed"));
      return null;
    }
  }

  function confirmCleanRejected() {
    const count = Number(state.rejectedSummary?.count || 0);
    const bytes = Number(state.rejectedSummary?.total_bytes || 0);
    if (count <= 0) return;
    const sizeText = formatSize(bytes);
    openConfirmDialog(
      i18n.t("confirmCleanRejectedTitle", { n: formatNumber(count) }),
      i18n.t("confirmCleanRejectedDesc", { size: sizeText }),
      i18n.t("confirmCleanRejectedOk"),
      async () => {
        try {
          const res = await apiJson("/api/photos/rejected/trash", { method: "POST" });
          if (res.rejected_summary) {
            state.rejectedSummary = res.rejected_summary;
            updateCleanRejectedUI();
          }
          showToast(i18n.t("toastCleanedRejected", {
            n: formatNumber(res.trashed || 0),
            size: formatSize(res.freed_bytes || 0),
          }));
          await pollStatus();
          await refreshView();
        } catch (err) {
          showToast(err.message || i18n.t("toastActionFailed"));
        }
      }
    );
  }

  let comparePhotos = [];
  let compareZoomed = false;
  let comparePan = { x: 0, y: 0 };

  function applyCompareTransform() {
    if (!el.compareGrid) return;
    el.compareGrid.querySelectorAll(".compare-viewport").forEach((vp) => {
      vp.classList.toggle("is-zoomed", compareZoomed);
      const img = vp.querySelector("img");
      if (!img) return;
      img.style.transform = compareZoomed
        ? `translate(${comparePan.x}px, ${comparePan.y}px)`
        : "";
    });
    if (el.btnCompareZoom) {
      el.btnCompareZoom.setAttribute("aria-pressed", compareZoomed ? "true" : "false");
      el.btnCompareZoom.textContent = i18n.t(compareZoomed ? "btnCompareZoomExit" : "btnCompareZoom");
    }
  }

  function toggleCompareZoom() {
    compareZoomed = !compareZoomed;
    if (!compareZoomed) comparePan = { x: 0, y: 0 };
    applyCompareTransform();
  }

  function openCompareModal(photos) {
    if (!el.compareModal || !el.compareGrid || !Array.isArray(photos) || photos.length < 2) return;
    comparePhotos = photos.slice(0, 4).map((p) => ({ ...p }));
    compareZoomed = false;
    comparePan = { x: 0, y: 0 };
    renderCompareGrid();
    el.compareModal.classList.remove("hidden");
    document.body.style.overflow = "hidden";
    applyCompareTransform();
  }

  function closeCompareModal() {
    if (!el.compareModal) return;
    el.compareModal.classList.add("hidden");
    document.body.style.overflow = "";
  }

  function renderCompareGrid() {
    if (!el.compareGrid) return;
    const frag = document.createDocumentFragment();
    for (const ph of comparePhotos) {
      const pane = document.createElement("div");
      pane.className = `compare-pane${ph.rejected ? " is-rejected" : Number(ph.rating || 0) > 0 ? " is-starred" : ""}`;

      const vp = document.createElement("div");
      vp.className = "compare-viewport";
      const img = document.createElement("img");
      img.src = `/api/photo/${ph.id}?thumb=1`;
      img.alt = ph.filename || "";
      const fullImg = new Image();
      fullImg.onload = () => {
        img.src = fullImg.src;
      };
      fullImg.src = `/api/photo/${ph.id}?thumb=0`;
      vp.appendChild(img);

      let dragging = false;
      let startX = 0;
      let startY = 0;
      let baseX = 0;
      let baseY = 0;
      vp.addEventListener("pointerdown", (ev) => {
        if (!compareZoomed) return;
        dragging = true;
        startX = ev.clientX;
        startY = ev.clientY;
        baseX = comparePan.x;
        baseY = comparePan.y;
        vp.classList.add("is-dragging");
        vp.setPointerCapture(ev.pointerId);
      });
      vp.addEventListener("pointermove", (ev) => {
        if (!dragging) return;
        comparePan = { x: baseX + (ev.clientX - startX), y: baseY + (ev.clientY - startY) };
        applyCompareTransform();
      });
      const stopDrag = () => {
        dragging = false;
        vp.classList.remove("is-dragging");
      };
      vp.addEventListener("pointerup", stopDrag);
      vp.addEventListener("pointercancel", stopDrag);
      vp.addEventListener("dblclick", toggleCompareZoom);

      const meta = document.createElement("div");
      meta.className = "compare-meta";
      const top = document.createElement("div");
      top.className = "compare-meta-top";
      const fn = document.createElement("span");
      fn.className = "compare-filename";
      fn.textContent = ph.filename || "";
      fn.title = ph.filename || "";
      const sp = document.createElement("span");
      sp.className = "compare-specs";
      const gearPart = ph.exposure ? ` · ${ph.exposure}` : ph.camera ? ` · ${ph.camera}` : "";
      sp.textContent = `${ph.width || "-"}×${ph.height || "-"} · ${formatSize(ph.size_bytes)}${gearPart}`;
      top.append(fn, sp);

      const actions = document.createElement("div");
      actions.className = "compare-actions";

      const starsWrap = document.createElement("div");
      starsWrap.className = "cull-stars";
      for (let s = 1; s <= 5; s++) {
        const sb = document.createElement("button");
        sb.type = "button";
        sb.className = `cull-star${!ph.rejected && s <= Number(ph.rating || 0) ? " active" : ""}`;
        sb.textContent = "★";
        sb.addEventListener("click", async () => {
          const nextRating = Number(ph.rating || 0) === s ? 0 : s;
          const res = await updatePhotoCull(ph.id, { rating: nextRating });
          if (res) {
            ph.rating = res.rating;
            ph.rejected = res.rejected;
            renderCompareGrid();
            applyCompareTransform();
          }
        });
        starsWrap.appendChild(sb);
      }

      const rejBtn = document.createElement("button");
      rejBtn.type = "button";
      rejBtn.className = `btn btn-secondary btn-sm compare-btn-reject${ph.rejected ? " is-rejected" : ""}`;
      rejBtn.textContent = i18n.t(ph.rejected ? "compareRejected" : "compareReject");
      rejBtn.addEventListener("click", async () => {
        const res = await updatePhotoCull(ph.id, { rejected: !ph.rejected });
        if (res) {
          ph.rating = res.rating;
          ph.rejected = res.rejected;
          renderCompareGrid();
          applyCompareTransform();
        }
      });

      actions.append(starsWrap, rejBtn);
      meta.append(top, actions);
      pane.append(vp, meta);
      frag.appendChild(pane);
    }
    el.compareGrid.replaceChildren(frag);
  }

  async function openPrivacyModal() {
    if (!el.privacyModal) return;
    el.privacyModal.classList.remove("hidden");
    try {
      const s = await apiJson("/api/privacy/summary");
      if (el.privacyModeVal) {
        el.privacyModeVal.textContent = i18n.t(
          s.lan_enabled ? "privacyModeLan" : "privacyModeOffline"
        );
      }
      if (el.privacyDataDirVal) el.privacyDataDirVal.textContent = s.data_dir || "-";
      if (el.privacyDbSizeVal) {
        el.privacyDbSizeVal.textContent = `${Number(s.db_size_mb || 0).toFixed(1)} MB`;
      }
      if (el.privacyFacesVal) {
        el.privacyFacesVal.textContent = i18n.t("privacyFacesValFmt", {
          n: formatNumber(s.total_people || 0),
        });
      }
      if (el.btnClearFaces) {
        el.btnClearFaces.disabled = Number(s.total_people || 0) === 0;
      }
    } catch {
      // Keep default values on transient error.
    }
  }

  function closePrivacyModal() {
    el.privacyModal?.classList.add("hidden");
  }

  function confirmClearFaces() {
    closePrivacyModal();
    openConfirmDialog(
      i18n.t("confirmClearFacesTitle"),
      i18n.t("confirmClearFacesDesc"),
      i18n.t("confirmClearFacesOk"),
      async () => {
        try {
          const res = await apiJson("/api/privacy/clear-faces", { method: "POST" });
          state.peopleCache = [];
          state.searchPerson = null;
          state.personId = null;
          state.coPair = null;
          updateSearchPersonChipUI();
          showToast(
            i18n.t("toastFacesCleared", { n: formatNumber(res.cleared_people || 0) })
          );
          await Promise.all([pollStatus(), refreshView()]);
        } catch (err) {
          showToast(err.message || "清除人脸数据失败");
        }
      }
    );
  }

  let pickerPhotoIds = [];

  function syncCollectionsCache(list) {
    if (Array.isArray(list)) {
      state.collectionsCache = list;
      state.totals.collections = list.length;
      if (el.tabCountCollections) {
        el.tabCountCollections.textContent = formatNumber(list.length);
      }
    }
  }

  function renderCollectionPickerList() {
    if (!el.collectionPickerList) return;
    const cols = state.collectionsCache || [];
    const singlePid = pickerPhotoIds.length === 1 ? pickerPhotoIds[0] : null;
    const singlePhoto =
      singlePid && state.lightboxActivePhoto && state.lightboxActivePhoto.id === singlePid
        ? state.lightboxActivePhoto
        : singlePid
          ? (state.items || []).find((it) => it.id === singlePid)
          : null;
    const memberSet = new Set(singlePhoto?.collection_ids || []);

    const frag = document.createDocumentFragment();
    for (const col of cols) {
      const row = document.createElement("div");
      row.className = "collection-picker-row";
      const info = document.createElement("div");
      info.className = "collection-picker-info";
      const nm = document.createElement("span");
      nm.className = "collection-picker-name";
      nm.textContent = col.name;
      const cnt = document.createElement("span");
      cnt.className = "collection-picker-cnt";
      cnt.textContent = i18n.t("collectionPhotoCount", {
        n: formatNumber(col.photo_count || 0),
      });
      info.append(nm, cnt);

      const isMember = Boolean(singlePid && memberSet.has(col.id));
      const actBtn = document.createElement("button");
      actBtn.type = "button";
      actBtn.className = isMember ? "btn btn-secondary btn-sm" : "btn btn-primary btn-sm";
      actBtn.textContent =
        pickerPhotoIds.length === 0
          ? i18n.getLang() === "en"
            ? "Open"
            : "打开"
          : isMember
            ? i18n.t("collectionRemoveBtn")
            : i18n.t("collectionAddBtn");
      actBtn.addEventListener("click", async () => {
        if (pickerPhotoIds.length === 0) {
          closeCollectionPicker();
          openCollection(col.id);
          return;
        }
        if (isMember) {
          await removePhotosFromCollection(col.id, pickerPhotoIds);
          if (singlePhoto) {
            singlePhoto.collection_ids = (singlePhoto.collection_ids || []).filter(
              (id) => id !== col.id
            );
          }
          renderCollectionPickerList();
        } else {
          await addPhotosToCollection(col.id, pickerPhotoIds);
          if (singlePhoto) {
            singlePhoto.collection_ids = Array.from(
              new Set([...(singlePhoto.collection_ids || []), col.id])
            );
          }
          if (pickerPhotoIds.length > 1) {
            closeCollectionPicker();
          } else {
            renderCollectionPickerList();
          }
        }
      });
      row.append(info, actBtn);
      frag.appendChild(row);
    }
    el.collectionPickerList.replaceChildren(frag);
  }

  async function openCollectionPicker(photoIds = [], suggestedName = "") {
    if (!el.collectionPickerModal) return;
    pickerPhotoIds = Array.from(new Set((photoIds || []).map(Number).filter(Boolean)));
    if (el.collectionPickerSub) {
      const showSub = pickerPhotoIds.length > 1;
      el.collectionPickerSub.classList.toggle("hidden", !showSub);
      el.collectionPickerSub.textContent = showSub
        ? i18n.t("collectionPickerSubMany", { n: formatNumber(pickerPhotoIds.length) })
        : "";
    }
    if (el.newCollectionNameInput) {
      el.newCollectionNameInput.value = suggestedName || "";
    }
    el.collectionPickerModal.classList.remove("hidden");
    try {
      const data = await apiJson("/api/collections");
      syncCollectionsCache(data.collections || []);
    } catch {
      // Keep cached collections.
    }
    renderCollectionPickerList();
    el.newCollectionNameInput?.focus();
  }

  function closeCollectionPicker() {
    el.collectionPickerModal?.classList.add("hidden");
    pickerPhotoIds = [];
  }

  async function submitCreateCollection() {
    const name = (el.newCollectionNameInput?.value || "").trim();
    if (!name) {
      el.newCollectionNameInput?.focus();
      return;
    }
    try {
      const data = await apiJson("/api/collections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, photo_ids: pickerPhotoIds }),
      });
      syncCollectionsCache(data.collections || []);
      const created = data.collection;
      if (pickerPhotoIds.length === 1 && state.lightboxActivePhoto?.id === pickerPhotoIds[0] && created) {
        state.lightboxActivePhoto.collection_ids = Array.from(
          new Set([...(state.lightboxActivePhoto.collection_ids || []), created.id])
        );
      }
      showToast(
        pickerPhotoIds.length > 0
          ? i18n.t("toastCollectionSaved", { n: pickerPhotoIds.length, name })
          : i18n.t("toastCollectionCreated", { name })
      );
      closeCollectionPicker();
      if (isCollectionsOverview()) {
        renderCollectionsGrid(state.collectionsCache);
      }
    } catch (err) {
      showToast(err.message || "创建收藏集失败");
    }
  }

  async function addPhotosToCollection(collectionId, photoIds) {
    try {
      const data = await apiJson(`/api/collections/${collectionId}/photos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photo_ids: photoIds }),
      });
      syncCollectionsCache(data.collections || []);
      const col = data.collection;
      showToast(
        i18n.t("toastCollectionSaved", {
          n: photoIds.length,
          name: col?.name || "",
        })
      );
    } catch (err) {
      showToast(err.message || "加入收藏集失败");
    }
  }

  async function removePhotosFromCollection(collectionId, photoIds) {
    try {
      const data = await apiJson(`/api/collections/${collectionId}/photos/remove`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ photo_ids: photoIds }),
      });
      syncCollectionsCache(data.collections || []);
      showToast(i18n.t("toastCollectionRemoved", { n: photoIds.length }));
    } catch (err) {
      showToast(err.message || "移出收藏集失败");
    }
  }

  async function renameActiveCollection() {
    if (!state.activeCollectionId || !el.collectionRenameInput) return;
    const name = el.collectionRenameInput.value.trim();
    if (!name) return;
    try {
      const data = await apiJson(`/api/collections/${state.activeCollectionId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      syncCollectionsCache(data.collections || []);
      showToast(i18n.t("toastCollectionRenamed", { name }));
    } catch (err) {
      showToast(err.message || "重命名失败");
    }
  }

  function confirmDeleteActiveCollection() {
    const col = getActiveCollection();
    if (!col) return;
    openConfirmDialog(
      i18n.t("confirmDeleteCollectionTitle", { name: col.name }),
      i18n.t("confirmDeleteCollectionDesc"),
      i18n.t("confirmDeleteCollectionOk"),
      async () => {
        try {
          const data = await apiJson(`/api/collections/${col.id}`, { method: "DELETE" });
          syncCollectionsCache(data.collections || []);
          state.activeCollectionId = null;
          showToast(i18n.t("toastCollectionDeleted"));
          refreshView();
        } catch (err) {
          showToast(err.message || "删除收藏集失败");
        }
      }
    );
  }

  function saveNavTabs() {
    localStorage.setItem("aperdex.navTabs", JSON.stringify(state.visibleNavTabs));
  }

  function applyNavTabs() {
    const enabled = new Set(state.visibleNavTabs || DEFAULT_NAV_TABS);
    enabled.add("photos");
    el.modeNav.querySelectorAll(".mode-tab[data-tab]").forEach((btn) => {
      btn.classList.toggle("hidden", !enabled.has(btn.dataset.tab));
    });
    if (!enabled.has(state.tab)) {
      state.tab = "photos";
      refreshView();
    }
  }

  function getNavTabCount(countKey) {
    if (countKey === "cleanup") {
      return Number(state.totals.similarGroups || 0) + Number(state.totals.flaws || 0);
    }
    return Number(state.totals[countKey] || 0);
  }

  function renderNavCustomizeList() {
    if (!el.navCustomizeList) return;
    const enabled = new Set(state.visibleNavTabs || DEFAULT_NAV_TABS);
    const frag = document.createDocumentFragment();
    for (const item of NAV_TAB_CATALOG) {
      if (item.divider) {
        const div = document.createElement("div");
        div.className = "nav-customize-divider";
        frag.appendChild(div);
        continue;
      }
      const row = document.createElement("label");
      row.className = `nav-customize-item${item.locked ? " is-locked" : ""}`;
      const left = document.createElement("span");
      left.className = "nav-customize-item-left";
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.checked = item.locked || enabled.has(item.id);
      chk.disabled = Boolean(item.locked);
      if (!item.locked) {
        chk.addEventListener("change", () => {
          const next = new Set(state.visibleNavTabs || DEFAULT_NAV_TABS);
          if (chk.checked) {
            next.add(item.id);
          } else {
            next.delete(item.id);
          }
          next.add("photos");
          state.visibleNavTabs = NAV_TAB_CATALOG.filter((x) => x.id && next.has(x.id)).map(
            (x) => x.id
          );
          saveNavTabs();
          applyNavTabs();
        });
      }
      const lbl = document.createElement("span");
      lbl.textContent = i18n.t(item.i18nKey);
      left.append(chk, lbl);

      const cnt = document.createElement("span");
      cnt.className = "nav-customize-count";
      cnt.textContent = item.locked
        ? i18n.t("navCustomizePinned")
        : formatNumber(getNavTabCount(item.countKey));

      row.append(left, cnt);
      frag.appendChild(row);
    }
    el.navCustomizeList.replaceChildren(frag);
  }

  function closeNavCustomizeMenu() {
    el.navCustomizeMenu?.classList.add("hidden");
    el.btnCustomizeNav?.setAttribute("aria-expanded", "false");
  }

  function toggleNavCustomizeMenu() {
    if (!el.navCustomizeMenu) return;
    const isHidden = el.navCustomizeMenu.classList.contains("hidden");
    if (isHidden) {
      renderNavCustomizeList();
      el.navCustomizeMenu.classList.remove("hidden");
      el.btnCustomizeNav?.setAttribute("aria-expanded", "true");
    } else {
      closeNavCustomizeMenu();
    }
  }

  async function init() {
    state.visibleNavTabs = loadSavedNavTabs();
    applyNavTabs();
    applyTheme();
    i18n.applyDom();
    applyViewPreferences();
    bindEvents();
    setupInfiniteScroll();
    await pollStatus();
    setInterval(pollStatus, 2000);
    await refreshView();
  }

  init();
})();
