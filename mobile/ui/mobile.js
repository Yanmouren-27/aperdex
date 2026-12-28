(() => {
  const isTauri = Boolean(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke);
  const ARCHIVES_STORAGE_KEY = "aperdex.mobile.archives.v1";
  const ARCHIVES_MIGRATED_KEY = "aperdex.mobile.archives.migrated.v1";
  const THEME_STORAGE_KEY = "aperdex.mobile.theme.v1";
  const LANG_STORAGE_KEY = "aperdex.mobile.lang.v1";
  const ZOOM_STORAGE_KEY = "aperdex.mobile.zoom.v1";
  const ZOOM_LEVELS = [2, 3, 5, 20];

  function loadStoredPref(key, allowed, fallback) {
    try {
      const val = localStorage.getItem(key);
      if (val && allowed.includes(val)) return val;
    } catch (_) {}
    return fallback;
  }

  function saveStoredPref(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (_) {}
  }

  const state = {
    lang: loadStoredPref(LANG_STORAGE_KEY, ["zh", "en"], "zh"),
    theme: loadStoredPref(THEME_STORAGE_KEY, ["light", "dark"], "light"),
    activeTab: "tabPhotos",
    zoomLevel: Number(loadStoredPref(ZOOM_STORAGE_KEY, ["2", "3", "5", "20"], "2")) || 2,
    initialBottomScrolled: false,
    photosScrollY: null,
    filters: {
      q: "",
      favorites_only: false,
      screenshots_only: false,
      album: "",
      cull: "",
      orientation: "",
      color: "",
      ym: "",
      person_id: null,
      person_name: "",
    },
    photos: [],
    photosLoading: true,
    hasMore: false,
    loadingMore: false,
    photoRequest: 0,
    accessRevision: 0,
    access: null,
    checkingAccess: false,
    photoLoadError: "",
    totalInScope: 0,
    people: [],
    peopleVisibleLimit: 60,
    similarGroups: [],
    timeline: [],
    status: null,
    scanProgress: null,
    lastIndexedRefreshCount: 0,
    pendingRescanAfterCurrent: false,
    archives: loadStoredArchives(),

    // Cleanup full-screen overlay state
    cleanupOpen: false,

    // Screen 2 Search state
    searchOpen: false,
    searchSelectedPeople: [],
    searchSubmitting: false,
    searchReturnContext: null,

    // Screen 3 Triage state
    triageOpen: false,
    triageSuspended: false,
    triageOpenedFromSearch: false,
    triagePhotos: [],
    triageIndex: 0,
    triageSelectedIds: [],
    triageHistory: [],
    triageQueryRaw: "",
    triageKeyword: "",
    triagePeople: [],
    triageHintsDismissed: false,
    triageAnimating: false,
    // Search results open as a grid; card triage is an opt-in "快速整理" mode.
    triageMode: "grid",
    searchParams: null,
    searchHasMore: false,
    searchTotal: 0,
    searchLoadingMore: false,

    // New photos indexed while the user is browsing (shown as a pill, never a reset)
    pendingNewPhotos: 0,
    lastPeopleRefreshAt: 0,
    similarChecked: {},
    collectionTargetIds: [],

    // Screen 4 Detail Viewer state
    viewerOpen: false,
    viewerSuspended: false,
    viewerPhotosList: [],
    viewerIndex: -1,
    viewerKeyword: "",
    viewerPeople: [],
    viewerSourceLabel: "",
    viewerArchiveId: null,
    viewerInfoOpen: false,
    refreshAfterViewer: false,

    // Phase 3 & 4 state
    collections: [],
    hiddenPeopleCount: 0,
    hiddenPeople: [],
    silentScanCheck: false,
    viewerFromSearch: false,
    viewerChromeHidden: false,
    viewerZoom: { scale: 1, tx: 0, ty: 0 },
    collectionGrid: {
      open: false,
      type: "",
      id: null,
      title: "",
      subtitle: "",
      person: null,
      album: "",
      color: "",
      photos: [],
      total: 0,
      hasMore: false,
      loading: false,
      pickCoverMode: false,
      scrollTop: 0,
    },
    multiSelect: {
      active: false,
      context: "photos",
      selectedIds: new Set(),
      dragging: false,
      dragMode: "add",
      lastHoverId: null,
    },
    actionSheetOpen: false,
    personMergeOpen: false,
    renameMode: "person",
    renameCollectionId: null,
    onboardingOpen: false,
    onboardingStep: 0,
    autoSelfSelected: false,

    // Settings & Modals
    settingsOpen: false,
    renamePersonId: null,
    clearingFaceData: false,
  };

  const I18N = {
    zh: {
      recent_title: "最近",
      people_title: "人物",
      people_all_title: "全部人物",
      people_empty_hint: "暂未识别到人物分组",
      people_gesture_hint: "拖动画布旋转星系 · 悬停暂停 · 点按进入主页",
      organize_title: "整理",
      person_self_btn: "设为「我」",
      quick_triage: "快速整理",
      meta_gps: "坐标",
      onboarding_entry_label: "使用指南",
      onboarding_open_btn: "查看新手引导",
      skip_action: "跳过",
      next_step: "下一步",
      select_action: "选择",
      select_all: "全选",
      filter_all: "全部",
      filter_favorites: "收藏",
      filter_screenshots: "截图",
      filter_landscape: "横图",
      filter_portrait: "竖图",
      new_collection_btn: "+ 新建合集",
      my_collections_title: "我的合集",
      collections_empty_hint: "还没有合集，点右上角「新建合集」或长按照片批量添加",
      smart_and_sources_title: "精选与来源相册",
      cleanup_tools_title: "清理工具",
      enable_people_recognition: "开启人物识别",
      person_rename_btn: "命名",
      person_merge_btn: "合并",
      person_hide_btn: "隐藏",
      unflag_all_btn: "全部取消标记",
      fav_short: "收藏",
      add_to_short: "合集",
      delete_action: "删除",
      settings_group_general: "通用",
      settings_group_access: "相册权限",
      settings_group_smart: "智能功能",
      settings_group_about: "关于",
      appearance_label: "外观与语言",
      default_zoom_label: "默认网格栏数",
      scan_status_label: "分析进度",
      advanced_info: "高级信息",
      search_title: "搜索",
      detail_sheet_title: "详情",
      cleanup_title: "清理",
      collapse: "收起",
      pause: "暂停",
      resume: "继续",
      undo: "撤销",
      refresh: "刷新",
      flag_cleanup: "待清理",
      keep_fav: "收藏",
      archive_action: "加入合集",
      archived_action: "已在合集",
      share_action: "分享",
      triage_gesture_hint: "左滑标为待清理（原图保留） · 右滑收藏 · 点按/长按看详情",
      swipe_hint_left: "左滑标为待清理（不删原图）",
      swipe_hint_right: "右滑收藏保留",
      scan_local_gallery: "扫描本机相册",
      clear_filters: "清除筛选",
      reclaim_label: "已标记待删除",
      cleanup_note: "可在预览确认后移至系统回收站或从索引移除，不再自动重新收录。",
      purge_rejected: "删除待删除照片",
      similar_empty: "尚未发现相似连拍",
      photo_set: "照片集",
      done: "完成",
      meta_filename: "文件名",
      meta_date: "时间",
      meta_album: "相册",
      meta_gear: "器材",
      meta_exposure: "参数",
      meta_specs: "规格",
      remove_note: "将移至系统回收站（支持 30 天内恢复）或从 Aperdex 索引移除，重新分析也不会再出现。",
      cancel: "取消",
      save: "保存",
      close: "关闭",
      remove_confirm: "确认移除",
      burst_title: "相似连拍",
      settings_title: "设置",
      local_gallery: "本机相册",
      manage_access: "管理权限",
      system_settings: "打开系统设置",
      accel_title: "检索引擎",
      scan_gallery: "扫描相册",
      recheck_accel: "重新自检",
      update_title: "应用版本与更新",
      update_idle: "点击检查是否有新版安装包",
      check_update: "检查更新",
      download_update: "下载新版",
      power_title: "省电与温控整理",
      charging_only: "仅在充电息屏时后台补全索引",
      device_state: "设备状态",
      thermal_nominal: "正常",
      thermal_fair: "微热降速",
      thermal_serious: "过热暂停",
      privacy_title: "隐私与本机数据",
      privacy_desc: "照片索引与人物聚类 100% 保存在本机，不会上传云端。可随时清除本机人脸数据，系统相册原图不受影响。",
      clear_face_btn: "清除本机人脸数据",
      clear_face_confirm_title: "清除本机人脸数据？",
      clear_face_confirm_note: "将删除本机所有人脸缩略图与人物分组，并关闭人物识别，系统相册原图不受影响。可随时在上方重新开启。",
      clear_face_confirm_ok: "确认清除",
      rename_title: "修改人物名称",
      rename_placeholder: "输入名字…",
      packs_title: "离线能力包",
      packs_caption: "索引保存在本机 · 更新与资源下载需联网",
      search_placeholder: "搜索画面、时间、相册或人物…",
      theme_light: "浅色",
      theme_dark: "暗房",
      keyword_fallback: "搜索关键词",
      face_recognition_toggle: "人物识别",
      restore_removed_hint: "移除的照片不会在重新分析时回来",
      restore_removed_btn: "恢复已移除照片",
      add_to_collection: "加入合集",
      create_collection: "新建",
    },
    en: {
      recent_title: "Recent",
      people_title: "People",
      people_all_title: "All People",
      people_empty_hint: "No people grouped yet",
      people_gesture_hint: "Drag canvas to rotate · Hold to pause · Tap profile",
      organize_title: "Organize",
      person_self_btn: "Set as Me",
      quick_triage: "Quick Sort",
      meta_gps: "GPS",
      onboarding_entry_label: "Guide",
      onboarding_open_btn: "View Guide",
      skip_action: "Skip",
      next_step: "Next",
      select_action: "Select",
      select_all: "Select all",
      filter_all: "All",
      filter_favorites: "Favorites",
      filter_screenshots: "Screenshots",
      filter_landscape: "Landscape",
      filter_portrait: "Portrait",
      new_collection_btn: "+ New",
      my_collections_title: "My Collections",
      collections_empty_hint: "No collections yet. Tap + New or hold photos to add.",
      smart_and_sources_title: "Highlights & Sources",
      cleanup_tools_title: "Cleanup Tools",
      enable_people_recognition: "Enable people recognition",
      person_rename_btn: "Rename",
      person_merge_btn: "Merge",
      person_hide_btn: "Hide",
      unflag_all_btn: "Clear flags",
      fav_short: "Favorite",
      add_to_short: "Collect",
      delete_action: "Delete",
      settings_group_general: "General",
      settings_group_access: "Library Access",
      settings_group_smart: "Smart Features",
      settings_group_about: "About",
      appearance_label: "Appearance & Language",
      default_zoom_label: "Default columns",
      scan_status_label: "Analysis status",
      advanced_info: "Advanced",
      search_title: "Search",
      detail_sheet_title: "Info",
      cleanup_title: "Cleanup",
      collapse: "Close",
      pause: "Pause",
      resume: "Resume",
      undo: "Undo",
      refresh: "Refresh",
      flag_cleanup: "Flag",
      keep_fav: "Keep",
      archive_action: "Add to",
      archived_action: "In collection",
      share_action: "Share",
      triage_gesture_hint: "Swipe left: flag for cleanup (keeps original) · Right: keep · Tap/hold: detail",
      swipe_hint_left: "Swipe left to flag (keeps original)",
      swipe_hint_right: "Swipe right to keep",
      scan_local_gallery: "Scan local gallery",
      clear_filters: "Clear filters",
      reclaim_label: "Flagged photos",
      cleanup_note: "Only index entries are removed. Originals stay in your gallery and will not be re-added by later scans.",
      purge_rejected: "Remove flagged photos from index",
      similar_empty: "No similar bursts found yet",
      photo_set: "Photo set",
      done: "Done",
      meta_filename: "File",
      meta_date: "Date",
      meta_album: "Album",
      meta_gear: "Camera",
      meta_exposure: "Exposure",
      meta_specs: "Specs",
      remove_note: "Originals stay in your gallery. Favorites and ratings are removed. Later scans will not re-add them; restore anytime in Settings.",
      cancel: "Cancel",
      save: "Save",
      close: "Close",
      remove_confirm: "Remove from index",
      burst_title: "Similar Bursts",
      settings_title: "Settings",
      local_gallery: "Local Gallery",
      manage_access: "Manage access",
      system_settings: "System settings",
      accel_title: "Search engine",
      scan_gallery: "Scan gallery",
      recheck_accel: "Self-check",
      update_title: "App Version & Updates",
      update_idle: "Tap to check for a newer installer",
      check_update: "Check updates",
      download_update: "Download",
      power_title: "Battery & Thermal Guard",
      charging_only: "Only backfill index while charging",
      device_state: "Device state",
      thermal_nominal: "Normal",
      thermal_fair: "Warm",
      thermal_serious: "Hot",
      privacy_title: "Privacy & On-Device Data",
      privacy_desc: "Photo indexes and people clusters stay 100% on this device and are never uploaded. You can clear on-device face data anytime without touching original photos.",
      clear_face_btn: "Clear face data",
      clear_face_confirm_title: "Clear on-device face data?",
      clear_face_confirm_note: "This removes all face thumbnails and people groups on this device and turns people recognition off. Original photos are never touched. You can turn it back on above.",
      clear_face_confirm_ok: "Clear data",
      rename_title: "Rename person",
      rename_placeholder: "Enter name…",
      packs_title: "Offline Packs",
      packs_caption: "Indexes stay on this device · updates and downloads need internet",
      search_placeholder: "Search scenes, dates, albums, or people…",
      theme_light: "Light",
      theme_dark: "Darkroom",
      keyword_fallback: "Keywords",
      face_recognition_toggle: "People recognition",
      restore_removed_hint: "Removed photos stay out of later scans",
      restore_removed_btn: "Restore removed photos",
      add_to_collection: "Add to collection",
      create_collection: "Create",
    },
  };

  function applyThemeVisual() {
    document.documentElement.setAttribute("data-theme", state.theme);
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute("content", state.theme === "dark" ? "#0f0f11" : "#f5f5f5");
  }
  applyThemeVisual();

  function loadStoredArchives() {
    try {
      const raw = localStorage.getItem(ARCHIVES_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveStoredArchives() {
    try {
      localStorage.setItem(ARCHIVES_STORAGE_KEY, JSON.stringify(state.archives.slice(0, 32)));
    } catch (_) {}
  }

  async function bridgeCall(tauriCmd, httpMethod, httpPath, body) {
    if (isTauri) {
      return window.__TAURI__.core.invoke(tauriCmd, body || {});
    }
    const opts = { method: httpMethod, headers: {} };
    if (body !== undefined && httpMethod !== "GET") {
      opts.headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body);
    }
    const resp = await fetch(httpPath, opts);
    const data = await resp.json();
    if (!resp.ok || data.error) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }
    return data;
  }

  const isAndroid = /Android/i.test(navigator.userAgent || "");
  const nativeGallery = isTauri && isAndroid;
  const canRead = () => !nativeGallery || ["authorized", "limited"].includes(state.access);
  const errorText = (err) => String((err && err.message) || err || (state.lang === "zh" ? "请稍后重试" : "Please try again"));

  function thumbUrl(id) {
    if (isTauri) {
      return isAndroid
        ? `http://aperdex.localhost/thumb/${id}.jpg`
        : `aperdex://localhost/thumb/${id}.jpg`;
    }
    return `/thumb/${id}.jpg`;
  }

  function fullUrl(id) {
    if (isTauri) {
      return isAndroid
        ? `http://aperdex.localhost/photo/${id}`
        : `aperdex://localhost/photo/${id}`;
    }
    return `/photo/${id}`;
  }

  function faceAvatarUrl(faceId) {
    if (isTauri) {
      return isAndroid
        ? `http://aperdex.localhost/face/${faceId}.jpg`
        : `aperdex://localhost/face/${faceId}.jpg`;
    }
    return `/face/${faceId}.jpg`;
  }

  function setPersonAvatarImg(imgEl, person) {
    if (!imgEl || !person) return;
    if (person.cover_face_id != null && Number(person.cover_face_id) > 0) {
      const fid = Number(person.cover_face_id);
      imgEl.src = faceAvatarUrl(fid);
      imgEl.onerror = async () => {
        if (imgEl.dataset.faceFallbackDone) return;
        imgEl.dataset.faceFallbackDone = "1";
        if (isTauri) {
          try {
            const dataUrl = await window.__TAURI__.core.invoke("read_face_avatar_data_url", {
              face_id: fid,
            });
            if (dataUrl && canRead()) {
              imgEl.src = dataUrl;
              return;
            }
          } catch (_) {}
        }
        if (person.cover_photo_id != null) {
          imgEl.src = thumbUrl(person.cover_photo_id);
          attachFallback(imgEl, person.cover_photo_id, false);
        }
      };
      return;
    }
    if (person.cover_photo_id != null) {
      imgEl.src = thumbUrl(person.cover_photo_id);
      attachFallback(imgEl, person.cover_photo_id, false);
    }
  }

  function attachFallback(imgEl, photoId, full) {
    if (!isTauri || !imgEl) return;
    imgEl.dataset.photoId = String(photoId);
    imgEl.onerror = async () => {
      if (imgEl.dataset.fallbackDone) return;
      imgEl.dataset.fallbackDone = "1";
      try {
        const dataUrl = await window.__TAURI__.core.invoke("read_image_data_url", {
          photo_id: photoId,
          full: Boolean(full),
        });
        if (dataUrl && imgEl.dataset.photoId === String(photoId) && canRead()) imgEl.src = dataUrl;
      } catch (err) {
        if (full && imgEl.dataset.photoId === String(photoId)) showToast(errorText(err));
      }
    };
  }

  function fmtBytes(bytes) {
    const b = Math.max(0, Number(bytes) || 0);
    if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
    if (b >= 1024) return `${Math.round(b / 1024)} KB`;
    return `${b} B`;
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  let toastTimer = null;
  function hideToast() {
    const el = document.getElementById("toast");
    const actionBtn = document.getElementById("toastActionBtn");
    clearTimeout(toastTimer);
    toastTimer = null;
    if (el) {
      el.classList.add("hidden");
      el.classList.remove("has-action");
    }
    if (actionBtn) {
      actionBtn.classList.add("hidden");
      actionBtn.onclick = null;
    }
  }

  function showToast(msg, opts = null) {
    const el = document.getElementById("toast");
    if (!el) return;
    const textEl = document.getElementById("toastText");
    const actionBtn = document.getElementById("toastActionBtn");
    if (textEl) {
      textEl.textContent = msg;
    } else {
      el.textContent = msg;
    }
    const hasAction = Boolean(opts && opts.actionLabel && typeof opts.onAction === "function" && actionBtn);
    if (actionBtn) {
      if (hasAction) {
        actionBtn.textContent = opts.actionLabel;
        actionBtn.classList.remove("hidden");
        actionBtn.onclick = () => {
          hideToast();
          opts.onAction();
        };
      } else {
        actionBtn.classList.add("hidden");
        actionBtn.onclick = null;
      }
    }
    el.classList.toggle("has-action", hasAction);
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    const duration = (opts && Number(opts.duration)) || (hasAction ? 4200 : 2400);
    toastTimer = setTimeout(hideToast, duration);
  }

  function pluralPhotos(n) {
    const num = Math.max(0, Number(n) || 0);
    if (state.lang === "zh") return `${num} 张`;
    return num === 1 ? "1 photo" : `${num} photos`;
  }

  function pluralGroups(n) {
    const num = Math.max(0, Number(n) || 0);
    if (state.lang === "zh") return `${num} 组`;
    return num === 1 ? "1 group" : `${num} groups`;
  }

  function pluralPeople(n) {
    const num = Math.max(0, Number(n) || 0);
    if (state.lang === "zh") return `${num} 位`;
    return num === 1 ? "1 person" : `${num} people`;
  }

  function formatPersonName(person) {
    if (!person) return "";
    const custom = String(person.name || "").trim();
    if (custom) return custom;
    const raw = String(person.display_name || "").trim();
    if (state.lang === "en") {
      const m = raw.match(/^人物\s*(\d+)$/);
      if (m) return `Person ${m[1]}`;
      if (!raw) return `Person ${person.id}`;
      return raw;
    }
    return raw || `人物 ${person.id}`;
  }

  function formatArchLabel(raw) {
    const text = String(raw || "").trim();
    if (!text || state.lang === "zh") return text;
    return text.replace(/(\d+)\s*核/g, "$1 cores").replace(/多核/g, "Multi-core");
  }

  function formatEta(secs) {
    const n = Number(secs);
    if (!Number.isFinite(n) || n <= 0) return "";
    const s = Math.max(1, Math.round(n));
    if (s < 60) {
      return state.lang === "zh" ? `约剩 ${s} 秒` : `~${s}s left`;
    }
    if (s < 3600) {
      const m = Math.ceil(s / 60);
      return state.lang === "zh" ? `约剩 ${m} 分钟` : `~${m}m left`;
    }
    const h = Math.floor(s / 3600);
    const m = Math.round((s % 3600) / 60);
    if (state.lang === "zh") {
      return m > 0 ? `约剩 ${h} 小时 ${m} 分` : `约剩 ${h} 小时`;
    }
    return m > 0 ? `~${h}h ${m}m left` : `~${h}h left`;
  }

  function setLayerInert(el, shouldHide) {
    if (!el) return;
    if (shouldHide) {
      el.setAttribute("aria-hidden", "true");
      el.inert = true;
    } else {
      el.removeAttribute("aria-hidden");
      el.inert = false;
    }
  }

  function syncLayerAccessibility(focusTarget = null) {
    const app = document.getElementById("app");
    const confirmM = document.getElementById("confirmModal");
    const onboarding = document.getElementById("onboardingModal");
    const actionSheet = document.getElementById("actionSheetModal");
    const personMerge = document.getElementById("personMergeModal");
    const collection = document.getElementById("collectionModal");
    const clearFace = document.getElementById("clearFaceModal");
    const remove = document.getElementById("removeModal");
    const rename = document.getElementById("renameModal");
    const settings = document.getElementById("settingsBackdrop");
    const viewer = document.getElementById("viewerModal");
    const viewerInfo = document.getElementById("viewerInfoBackdrop");
    const triage = document.getElementById("triageOverlay");
    const collGrid = document.getElementById("collectionGridOverlay");
    const search = document.getElementById("searchOverlay");
    const cleanup = document.getElementById("cleanupDrawer");

    const overlays = [
      confirmM,
      onboarding,
      actionSheet,
      personMerge,
      collection,
      clearFace,
      remove,
      rename,
      settings,
      viewer,
      triage,
      collGrid,
      search,
      cleanup,
    ].filter(Boolean);
    const topOverlay = overlays.find((el) => !el.classList.contains("hidden")) || null;

    setLayerInert(app, Boolean(topOverlay));
    overlays.forEach((el) => {
      setLayerInert(el, el !== topOverlay);
    });

    // Isolate inactive root tabs inside #app so TalkBack/screen readers only inspect the active tab
    document.querySelectorAll("#app > .tab-panel").forEach((panel) => {
      const inactive = Boolean(topOverlay) || panel.id !== state.activeTab;
      setLayerInert(panel, inactive);
    });

    // Isolate Viewer main chrome when the Detail Info bottom sheet is open on top of it
    let activeScope = topOverlay || document.getElementById(state.activeTab) || app;
    if (viewer && viewerInfo) {
      const infoOpen = topOverlay === viewer && !viewerInfo.classList.contains("hidden");
      Array.from(viewer.children).forEach((child) => {
        if (child === viewerInfo) {
          setLayerInert(child, !infoOpen);
        } else {
          setLayerInert(child, topOverlay !== viewer || infoOpen);
        }
      });
      if (infoOpen) activeScope = viewerInfo;
    }

    const activeEl = document.activeElement;
    const focusStranded = Boolean(
      activeEl &&
        activeEl !== document.body &&
        activeEl.closest &&
        activeEl.closest("[inert], [aria-hidden='true'], .hidden")
    );

    let nextFocus = focusTarget;
    if (
      nextFocus &&
      (nextFocus.closest?.("[inert], [aria-hidden='true'], .hidden") || nextFocus.disabled)
    ) {
      nextFocus = null;
    }
    if (!nextFocus && focusStranded && activeScope) {
      nextFocus = activeScope.querySelector(
        "button:not([disabled]):not(.hidden), input:not([disabled]):not(.hidden), [tabindex='0']:not(.hidden)"
      );
    }
    if (nextFocus && typeof nextFocus.focus === "function") {
      try {
        nextFocus.focus({ preventScroll: true });
      } catch (_) {
        nextFocus.focus();
      }
    }
  }

  // Promise-based confirmation for every destructive action (D-07).
  let confirmResolver = null;
  function confirmDialog({ title, note = "", ok, danger = true }) {
    const modal = document.getElementById("confirmModal");
    if (!modal) return Promise.resolve(window.confirm(title));
    if (confirmResolver) confirmResolver(false);
    document.getElementById("confirmTitle").textContent = title;
    document.getElementById("confirmNote").textContent = note;
    const okBtn = document.getElementById("confirmOkBtn");
    okBtn.textContent = ok || (state.lang === "zh" ? "确定" : "OK");
    okBtn.classList.toggle("danger-fill", Boolean(danger));
    modal.classList.remove("hidden");
    syncLayerAccessibility(document.getElementById("confirmCancelBtn"));
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  function closeConfirmDialog(result) {
    document.getElementById("confirmModal").classList.add("hidden");
    syncLayerAccessibility();
    const resolve = confirmResolver;
    confirmResolver = null;
    if (resolve) resolve(Boolean(result));
  }

  function photoTimestamp(p) {
    if (p && p.taken_at) {
      const parsed = Date.parse(String(p.taken_at).replace(" ", "T"));
      if (!Number.isNaN(parsed)) return parsed;
    }
    return Number((p && p.mtime_ns) || 0) / 1e6;
  }

  // Figma Annotation 1: 拍摄越晚的照片越在最底下 (chronological ascending: oldest top -> newest bottom)
  function getChronologicalPhotos(list) {
    return (list || []).slice().sort((a, b) => {
      const diff = photoTimestamp(a) - photoTimestamp(b);
      return diff !== 0 ? diff : Number(a.id || 0) - Number(b.id || 0);
    });
  }

  function photoMonthKey(p) {
    const raw = String((p && p.taken_at) || "");
    if (/^\d{4}[-/]\d{2}/.test(raw)) return raw.slice(0, 7).replace("/", "-");
    const ts = photoTimestamp(p);
    if (ts > 0) {
      const d = new Date(ts);
      if (!Number.isNaN(d.getTime())) {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      }
    }
    return "";
  }

  function formatShortTime(takenAt) {
    const s = String(takenAt || "").trim();
    if (!s) return "";
    return s.length > 16 ? s.slice(0, 16) : s;
  }

  function getPhotoLocationLabel(p) {
    if (!p) return "—";
    if (p.location && String(p.location).trim()) return String(p.location).trim();
    if (p.album_name && String(p.album_name).trim()) return String(p.album_name).trim();
    return state.lang === "zh" ? "本机相册" : "Local Gallery";
  }

  // Figma Annotations 7 & 8:
  // Extract crisp search keywords (not full sentence), strip person names from text
  // and move both user-selected & query-extracted people into the circular avatar stack.
  function extractQueryPill(rawQuery, selectedPeople) {
    let working = String(rawQuery || "").trim();
    const peopleMap = new Map();
    (selectedPeople || []).forEach((person) => {
      if (person && person.id != null) peopleMap.set(String(person.id), person);
    });

    const candidateNames = [];
    (state.people || []).forEach((person) => {
      const seen = new Set();
      [person.name, person.display_name, formatPersonName(person)].forEach((n) => {
        const trimmed = String(n || "").trim();
        if (trimmed.length >= 2 && !seen.has(trimmed.toLowerCase())) {
          seen.add(trimmed.toLowerCase());
          candidateNames.push({ person, name: trimmed });
        }
      });
    });
    candidateNames.sort((a, b) => b.name.length - a.name.length);
    for (const { person, name } of candidateNames) {
      if (working.toLowerCase().includes(name.toLowerCase())) {
        peopleMap.set(String(person.id), person);
        working = working.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " ");
      }
    }

    // Strip natural-language conversational filler while preserving concrete nouns/scenes/dates/colors
    const fillerPatterns = [
      /帮我(找一下|查一下|搜一下|找找|找|搜|看看|筛选)?/g,
      /请(帮我)?(找一下|搜一下|找出|找|搜|显示)/g,
      /(找出|查找|搜索|筛选出|看看|给我看)/g,
      /(里面的|里的|中的|关于|有关|包含|带有|拍到的|拍的|拍摄的)/g,
      /(所有|全部|那些|这些|一些|几张|一张)/g,
      /(的照片|的照片集|图片|照片|相片)/g,
      /(?:^|\s)(?:和|与|跟|还有|以及)(?=\s|$)/g,
      /\b(show me|find me|search for|photos of|pictures of|images of|with|and|the|all|my)\b/gi,
    ];
    for (const pat of fillerPatterns) {
      working = working.replace(pat, " ");
    }
    const tokens = working
      .replace(/[，。！？、,.!?;；：:]+/g, " ")
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean);

    const keyword = tokens.slice(0, 6).join(" ").trim();
    const mergedPeople = Array.from(peopleMap.values());
    return {
      keyword,
      people: mergedPeople,
      searchQuery: mergedPeople.length > 0 ? keyword : (keyword || String(rawQuery || "").trim()),
    };
  }

  function renderAvatarStack(container, people, maxVisible = 4) {
    if (!container) return;
    const list = (people || []).slice(0, maxVisible);
    container.innerHTML = "";
    container.classList.toggle("hidden", list.length === 0);
    list.forEach((person) => {
      const label = formatPersonName(person);
      const dot = document.createElement("span");
      dot.className = "inline-avatar-dot";
      dot.title = label;
      if (person.cover_face_id != null || person.cover_photo_id != null) {
        const img = document.createElement("img");
        img.alt = label;
        setPersonAvatarImg(img, person);
        dot.appendChild(img);
      } else {
        dot.textContent = String(label || (state.lang === "zh" ? "人" : "P")).slice(0, 1);
      }
      container.appendChild(dot);
    });
  }

  function syncInteractivePill(textEl, avatarEl, keyword, people) {
    const cleanKw = String(keyword || "").trim();
    if (textEl) {
      if (cleanKw) {
        textEl.textContent = cleanKw;
      } else if (people && people.length > 0) {
        textEl.textContent = state.lang === "zh" ? "人物" : "People";
      } else {
        textEl.textContent = I18N[state.lang].keyword_fallback;
      }
    }
    renderAvatarStack(avatarEl, people || []);
  }

  // Long-press helper (supports both touch & desktop mouse hold >= 360ms)
  function attachLongPress(el, { onLongPress, onTap, delay = 360 }) {
    let timer = null;
    let startX = 0;
    let startY = 0;
    let longFired = false;
    let moved = false;

    el.addEventListener("pointerdown", (ev) => {
      if (ev.button && ev.button !== 0) return;
      startX = ev.clientX;
      startY = ev.clientY;
      longFired = false;
      moved = false;
      el.classList.add("is-pressing");
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!moved) {
          longFired = true;
          el.classList.remove("is-pressing");
          if (onLongPress) onLongPress(ev);
        }
      }, delay);
    });

    el.addEventListener("pointermove", (ev) => {
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) > 10) {
        moved = true;
        clearTimeout(timer);
        el.classList.remove("is-pressing");
      }
    });

    const cancel = () => {
      clearTimeout(timer);
      el.classList.remove("is-pressing");
    };
    el.addEventListener("pointercancel", cancel);
    el.addEventListener("pointerleave", cancel);
    el.addEventListener("pointerup", (ev) => {
      clearTimeout(timer);
      el.classList.remove("is-pressing");
      if (!longFired && !moved && onTap) {
        onTap(ev);
      }
    });
    el.addEventListener("contextmenu", (ev) => ev.preventDefault());
  }

  const SOURCE_ALBUM_ZH = {
    camera: "相机",
    dcim: "相机",
    weixin: "微信",
    wechat: "微信",
    screenshots: "截图",
    screenshot: "截图",
    download: "下载",
    downloads: "下载",
    qq_images: "QQ",
    qq: "QQ",
    pictures: "图片",
    movies: "视频",
    xiaohongshu: "小红书",
    rednote: "小红书",
    douyin: "抖音",
    bilibili: "哔哩哔哩",
  };

  function formatSourceAlbumName(rawName) {
    const raw = String(rawName || "").trim();
    if (!raw) return state.lang === "zh" ? "其他相册" : "Other";
    if (state.lang === "zh") {
      const mapped = SOURCE_ALBUM_ZH[raw.toLowerCase()];
      if (mapped) return mapped;
    }
    return raw;
  }

  function buildSearchUrl(params, offset, limit = 120) {
    const p = new URLSearchParams();
    if (params.q) p.set("q", params.q);
    if (params.favorites_only) p.set("favorites", "1");
    if (params.screenshots_only) p.set("screenshots", "1");
    if (params.album) p.set("album", params.album);
    if (params.cull) p.set("cull", params.cull);
    if (params.orientation) p.set("orientation", params.orientation);
    if (params.color) p.set("color", params.color);
    if (params.ym) p.set("ym", params.ym);
    if (params.person_id) p.set("person_id", String(params.person_id));
    if (Array.isArray(params.person_ids) && params.person_ids.length > 0) {
      p.set("person_ids", params.person_ids.map((id) => String(id)).join(","));
    }
    p.set("limit", String(limit));
    p.set("offset", String(offset));
    return `/api/search?${p.toString()}`;
  }

  async function queryPhotosBackend(params, offset = 0, limit = 120) {
    const personIds = Array.isArray(params.person_ids)
      ? params.person_ids.map((id) => Number(id)).filter((id) => Number.isFinite(id))
      : [];
    const payload = {
      params: {
        q: params.q || "",
        favorites_only: Boolean(params.favorites_only),
        screenshots_only: Boolean(params.screenshots_only),
        album: params.album || null,
        cull: params.cull || null,
        orientation: params.orientation || null,
        color: params.color || null,
        ym: params.ym || null,
        person_id: params.person_id || null,
        person_ids: personIds,
        limit,
        offset,
      },
    };
    return bridgeCall(
      "search_photos",
      "GET",
      buildSearchUrl({ ...params, person_ids: personIds }, offset, limit),
      payload
    );
  }

  // ==================== PROTOTYPE V2 HELPERS ====================
  const SELF_TERMS = new Set(["我", "自己", "本人"]);
  const V2_KEYWORD_TERMS = [
    "玻璃花房", "安福路", "中山北路", "滨江大道", "复兴公园", "老洋房", "下午茶",
    "咖啡馆", "植物园", "登机牌", "朋友们", "自己", "本人", "阳光", "自拍", "暖阳",
    "日光", "日落", "夕阳", "黄昏", "晨光", "光影", "太阳", "午后", "合影", "合照",
    "独照", "单人", "人像", "街拍", "咖啡", "拿铁", "海边", "海滩", "海岸", "运河",
    "雪山", "公园", "草坪", "野餐", "花房", "绿植", "天台", "露台", "窗台", "窗边",
    "梧桐", "秋日", "夜景", "夜晚", "街头", "小狗", "黑狗", "宠物", "旅行", "徒步",
    "散步", "喝茶", "读书", "阅读", "书桌", "聚会", "机票", "航班", "发票", "酒店",
    "朋友", "好友", "家人", "父母", "爸妈", "截图", "订单", "火车票", "猫咪", "橘猫",
    "拉面", "美食", "樱花", "星空", "露营", "建筑", "霓虹", "雨夜", "我",
    "sunlight", "selfie", "sunset", "beach", "cafe", "coffee", "park", "dog",
    "cat", "puppy", "invoice", "screenshot", "mountain", "lake", "night", "food",
  ];

  function tokenizeSearchQuery(rawText = "") {
    const src = String(rawText || "");
    if (!src) return [];
    const dynamicNames = (state.people || [])
      .map((p) => String(p.name || "").trim())
      .filter((n) => n.length >= 1 && n.length <= 16);
    const lexicon = Array.from(new Set([...dynamicNames, ...V2_KEYWORD_TERMS]))
      .sort((a, b) => b.length - a.length);
    const lower = src.toLowerCase();
    const segments = [];
    let i = 0;
    const pushPlain = (ch) => {
      const prev = segments[segments.length - 1];
      if (prev && !prev.isPill) prev.text += ch;
      else segments.push({ text: ch, isPill: false, kind: "plain" });
    };
    while (i < src.length) {
      let matched = null;
      for (const term of lexicon) {
        const tl = term.toLowerCase();
        if (lower.startsWith(tl, i)) {
          const isAscii = /^[a-z0-9]+$/i.test(term);
          if (isAscii) {
            const pCh = i > 0 ? src[i - 1] : "";
            const nCh = i + term.length < src.length ? src[i + term.length] : "";
            if (/[a-z0-9]/i.test(pCh) || /[a-z0-9]/i.test(nCh)) continue;
          }
          matched = term;
          break;
        }
      }
      if (matched) {
        const kind = SELF_TERMS.has(matched) ? "self" : (dynamicNames.includes(matched) ? "person" : "keyword");
        segments.push({ text: src.slice(i, i + matched.length), isPill: true, kind });
        i += matched.length;
      } else {
        pushPlain(src[i]);
        i += 1;
      }
    }
    return segments;
  }

  function findSelfPerson() {
    if (!state.people.length) return null;
    return state.people.find((p) => p.is_self) || state.people[0] || null;
  }

  function syncSearchMirrorAndSelf() {
    const input = document.getElementById("searchInput");
    const mirror = document.getElementById("searchInputMirror");
    const fieldWrap = input ? input.closest(".search-input-field-wrap") : null;
    if (!input || !mirror || !fieldWrap) return;
    const val = input.value || "";
    const segments = tokenizeSearchQuery(val);
    const hasPill = segments.some((s) => s.isPill);
    mirror.innerHTML = "";
    fieldWrap.classList.toggle("has-mirror", Boolean(val && hasPill));
    if (val && hasPill) {
      segments.forEach((seg) => {
        if (seg.isPill) {
          const sp = document.createElement("span");
          sp.className = `search-token-pill kind-${seg.kind}`;
          sp.textContent = seg.text;
          mirror.appendChild(sp);
        } else {
          mirror.appendChild(document.createTextNode(seg.text));
        }
      });
      mirror.scrollLeft = input.scrollLeft;
    }

    const hasSelfTerm = segments.some((s) => s.isPill && s.kind === "self");
    const selfPerson = findSelfPerson();
    if (selfPerson) {
      const alreadySelected = state.searchSelectedPeople.some((sp) => sp.id === selfPerson.id);
      if (hasSelfTerm && !alreadySelected) {
        state.searchSelectedPeople = [selfPerson, ...state.searchSelectedPeople];
        state.autoSelfSelected = true;
        renderSearchRecommend();
      } else if (!hasSelfTerm && state.autoSelfSelected && alreadySelected) {
        state.searchSelectedPeople = state.searchSelectedPeople.filter((sp) => sp.id !== selfPerson.id);
        state.autoSelfSelected = false;
        renderSearchRecommend();
      }
    }
  }

  function createHandDrawnOrbitSvg(size, { dashed = false, seed = 1 } = {}) {
    const cx = size / 2;
    const cy = size / 2;
    const baseR = size / 2 - 2.5;
    const wobble = Math.min(3.2, Math.max(1.6, baseR * 0.017));
    const steps = size > 380 ? 44 : size > 240 ? 36 : 28;
    const startOffset = seed * 1.17;
    const buildSketchPath = (radiusScale, phaseShift, extraOverlapRad) => {
      const pts = [];
      const totalAngle = Math.PI * 2 + extraOverlapRad;
      for (let i = 0; i <= steps; i += 1) {
        const t = i / steps;
        const theta = startOffset + t * totalAngle;
        const dr =
          wobble *
          (0.46 * Math.sin(2 * theta + seed * 1.9 + phaseShift) +
            0.32 * Math.cos(3 * theta - seed * 2.3 + phaseShift) +
            0.22 * Math.sin(5 * theta + seed * 0.7 - phaseShift) +
            0.14 * Math.cos(7 * theta + seed * 3.1));
        const r = baseR * radiusScale + dr;
        pts.push([cx + Math.cos(theta) * r, cy + Math.sin(theta) * r]);
      }
      let d = `M${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`;
      for (let i = 0; i < pts.length - 1; i += 1) {
        const p0 = pts[Math.max(0, i - 1)];
        const p1 = pts[i];
        const p2 = pts[i + 1];
        const p3 = pts[Math.min(pts.length - 1, i + 2)];
        const c1x = p1[0] + (p2[0] - p0[0]) / 6;
        const c1y = p1[1] + (p2[1] - p0[1]) / 6;
        const c2x = p2[0] - (p3[0] - p1[0]) / 6;
        const c2y = p2[1] - (p3[1] - p1[1]) / 6;
        d += ` C${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${p2[0].toFixed(2)} ${p2[1].toFixed(2)}`;
      }
      return d;
    };
    if (dashed) {
      const dMain = buildSketchPath(1, 0, 0.04);
      return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="${dMain}" stroke="#B8B8B8" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="5.5 5.5 3.5 5 6.5 5 4 5.5"/></svg>`;
    }
    const dPrimary = buildSketchPath(1, 0, 0.14);
    const dWhisper = buildSketchPath(1.004, 1.35, -Math.PI * 0.85);
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"><path d="${dPrimary}" stroke="#B8B8B8" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/><path d="${dWhisper}" stroke="#CECECE" stroke-opacity="0.55" stroke-width="0.9" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  function bindSheetDismissDrag(sheetEl, onDismiss) {
    if (!sheetEl) return () => {};
    let pointerId = null;
    let startY = 0;
    let currentDy = 0;
    const onDown = (e) => {
      if (e.target.closest("button, input, a, summary, .settings-scroll-body, .detail-meta-body")) return;
      pointerId = e.pointerId;
      startY = e.clientY;
      currentDy = 0;
      sheetEl.style.transition = "none";
      try { sheetEl.setPointerCapture(pointerId); } catch (_) {}
    };
    const onMove = (e) => {
      if (pointerId !== e.pointerId) return;
      currentDy = Math.max(0, e.clientY - startY);
      sheetEl.style.transform = currentDy > 0 ? `translateY(${currentDy}px)` : "";
    };
    const onEnd = (e) => {
      if (pointerId !== e.pointerId) return;
      pointerId = null;
      sheetEl.style.transition = "";
      if (currentDy > 60) {
        sheetEl.style.transform = "";
        onDismiss();
      } else {
        sheetEl.style.transform = "";
      }
      currentDy = 0;
    };
    sheetEl.addEventListener("pointerdown", onDown);
    sheetEl.addEventListener("pointermove", onMove);
    sheetEl.addEventListener("pointerup", onEnd);
    sheetEl.addEventListener("pointercancel", onEnd);
    return () => {
      sheetEl.removeEventListener("pointerdown", onDown);
      sheetEl.removeEventListener("pointermove", onMove);
      sheetEl.removeEventListener("pointerup", onEnd);
      sheetEl.removeEventListener("pointercancel", onEnd);
    };
  }

  const ONBOARDING_STEPS = [
    {
      zh: { title: "100% 本机离线相册", body: "照片分析、语义搜图与人物分组均在你的设备上本地完成，不会上传任何原图或人脸信息。" },
      en: { title: "100% Offline & Private", body: "Analysis, visual search, and people grouping run strictly on your device — no photos or faces leave your phone." },
    },
    {
      zh: { title: "自然手势 · 安全整理", body: "长按底部黑块可拖动切换；大图下拉关闭、上滑看详情；左滑「快速整理」仅标为待删除，随时可撤销并在确认后移入回收站。" },
      en: { title: "Fluid Gestures · Safe Sorting", body: "Drag the bottom pill to switch tabs; pull down a photo to close or swipe up for details; Quick Sort flags items safely with Undo." },
    },
    {
      zh: { title: "按需下载离线能力包", body: "基础浏览无需下载；在「设置」中可按需获取语义搜图包（201 MB）与人物识别包（42 MB），支持高通 NPU 与多核加速。" },
      en: { title: "Optional Offline Packs", body: "Browse immediately with zero downloads. Grab the Semantic pack (201 MB) or People pack (42 MB) in Settings when ready." },
    },
  ];

  function renderOnboardingStep() {
    const idx = Math.max(0, Math.min(ONBOARDING_STEPS.length - 1, state.onboardingStep));
    const step = ONBOARDING_STEPS[idx][state.lang === "en" ? "en" : "zh"];
    document.getElementById("onboardingTitle").textContent = step.title;
    document.getElementById("onboardingBody").textContent = step.body;
    document.querySelectorAll("#onboardingModal .onboarding-dot").forEach((d, i) => {
      d.classList.toggle("active", i === idx);
    });
    const nextBtn = document.getElementById("onboardingNextBtn");
    if (nextBtn) {
      nextBtn.textContent = idx === ONBOARDING_STEPS.length - 1
        ? (state.lang === "zh" ? "开始使用" : "Get Started")
        : I18N[state.lang].next_step;
    }
  }

  function openOnboardingModal() {
    state.onboardingOpen = true;
    state.onboardingStep = 0;
    renderOnboardingStep();
    document.getElementById("onboardingModal").classList.remove("hidden");
    syncLayerAccessibility(document.getElementById("onboardingNextBtn"));
  }

  function closeOnboardingModal() {
    state.onboardingOpen = false;
    document.getElementById("onboardingModal").classList.add("hidden");
    syncLayerAccessibility();
  }

  function openQuickTriageFromPhotos(photosList, startIdx = 0) {
    const list = (photosList || []).slice();
    if (!list.length) {
      showToast(state.lang === "zh" ? "当前没有可整理的照片" : "No photos to sort");
      return;
    }
    state.triageOpen = true;
    state.triageSuspended = false;
    state.triageOpenedFromSearch = false;
    state.triagePhotos = list;
    state.triageIndex = Math.max(0, Math.min(startIdx, list.length - 1));
    state.triageSelectedIds = [];
    state.triageHistory = [];
    state.triageQueryRaw = "";
    state.triageKeyword = state.lang === "zh" ? "快速整理" : "Quick Sort";
    state.triagePeople = [];
    state.triageHintsDismissed = false;
    state.triageMode = "swipe";
    document.getElementById("triageOverlay").classList.remove("hidden");
    syncBottomNavVisibility();
    syncTriageUndoButton();
    syncTriageBatchDeleteButton();
    setTriageMode("swipe");
    syncLayerAccessibility(document.getElementById("triageBackBtn"));
  }

  function syncTriageBatchDeleteButton() {
    const btn = document.getElementById("triageBatchDeleteBtn");
    if (!btn) return;
    const rejCount = Number((state.status && state.status.rejected_summary && state.status.rejected_summary.count) || 0);
    btn.classList.toggle("hidden", rejCount === 0);
    btn.textContent = state.lang === "zh" ? `待删除 (${rejCount})` : `Delete (${rejCount})`;
  }

    // ==================== DATA REFRESH ====================
  function packShapeKey(st) {
    return ((st && st.packs) || [])
      .map((p) => `${p.id}:${p.installed ? 1 : 0}${p.downloading ? 1 : 0}${p.error ? 1 : 0}`)
      .join("|");
  }

  // Update only download percentages in place so the settings sheet does not
  // rebuild (and lose taps/scroll) every 800 ms while a pack downloads.
  function updatePackProgressOnly() {
    ((state.status && state.status.packs) || []).forEach((pk) => {
      if (!pk.downloading) return;
      const card = document.querySelector(`.pack-card[data-pack="${CSS.escape(pk.id)}"]`);
      if (!card) return;
      const fill = card.querySelector(".pack-progress-fill");
      if (fill) fill.style.width = `${Math.max(4, pk.progress_pct)}%`;
      const pill = card.querySelector(".pack-pct");
      if (pill) pill.textContent = `${pk.progress_pct}%`;
    });
  }

  let collectionsMigrating = false;
  async function migrateLegacyLocalArchivesIfNeeded() {
    if (collectionsMigrating) return;
    let migrated = false;
    try {
      migrated = localStorage.getItem(ARCHIVES_MIGRATED_KEY) === "1";
    } catch (_) {}
    if (migrated) return;
    const legacy = loadStoredArchives();
    if (!legacy.length) {
      try { localStorage.setItem(ARCHIVES_MIGRATED_KEY, "1"); } catch (_) {}
      return;
    }
    collectionsMigrating = true;
    try {
      for (const arc of legacy) {
        const title = String(arc.title || arc.keyword || "").trim();
        const ids = Array.isArray(arc.photoIds) ? arc.photoIds.filter((x) => Number.isFinite(Number(x))).map(Number) : [];
        if (!title) continue;
        await bridgeCall("create_collection", "POST", "/api/collections", { title, photo_ids: ids });
      }
      try { localStorage.setItem(ARCHIVES_MIGRATED_KEY, "1"); } catch (_) {}
    } catch (_) {
      // Keep legacy copy intact if migration fails; retry on next refresh.
    } finally {
      collectionsMigrating = false;
    }
  }

  async function refreshCollections() {
    const revision = state.accessRevision;
    if (!canRead()) {
      state.collections = [];
      renderOrganizeGrid();
      return;
    }
    try {
      await migrateLegacyLocalArchivesIfNeeded();
      const rows = await bridgeCall("list_collections", "GET", "/api/collections");
      if (revision !== state.accessRevision) return;
      state.collections = Array.isArray(rows) ? rows : [];
      state.archives = state.collections.map((c) => ({
        id: c.id,
        title: c.title,
        keyword: c.title,
        people: [],
        photoIds: c.photo_ids || [],
        coverPhotoId: c.cover_photo_id ?? null,
        createdAt: c.created_at || 0,
      }));
      renderOrganizeGrid();
      if (state.searchOpen) renderSearchRecommend();
      if (state.viewerOpen) renderDetailCurrent(false);
    } catch (_) {}
  }

  async function refreshStatus(opts = {}) {
    const revision = state.accessRevision;
    const prevKey = packShapeKey(state.status);
    const status = await bridgeCall("get_status", "GET", "/api/status");
    if (revision !== state.accessRevision) return;
    state.status = status;
    if (state.status && state.status.scan_progress) {
      applyScanProgress(state.status.scan_progress, false);
    }
    if (opts.light && prevKey === packShapeKey(status)) {
      updatePackProgressOnly();
      return;
    }
    renderSettings();
    renderCleanupHeader();
    renderOrganizeGrid();
  }

  async function refreshPhotos(append = false) {
    if (append && (!state.hasMore || state.loadingMore || state.photosLoading)) return;
    const requestId = ++state.photoRequest;
    const offset = append ? state.photos.length : 0;
    if (!canRead()) {
      state.photos = [];
      state.hasMore = state.loadingMore = state.photosLoading = false;
      state.totalInScope = 0;
      renderPhotoGrid();
      return;
    }
    state.loadingMore = append;
    state.photosLoading = !state.photos.length;
    state.photoLoadError = "";
    if (!append) {
      state.pendingNewPhotos = 0;
      state.lastIndexedRefreshCount = (state.scanProgress && state.scanProgress.indexed) || 0;
      renderNewPhotosPill();
    }
    // Older photos are inserted ABOVE the current view; remember the distance
    // from the bottom so the photo under the user's finger does not jump.
    const anchorFromBottom = append
      ? document.documentElement.scrollHeight - window.scrollY
      : null;
    const more = document.getElementById("loadMorePhotos");
    more.disabled = append;
    if (append) more.textContent = state.lang === "zh" ? "加载中…" : "Loading…";
    if (state.photosLoading) renderPhotoGrid();

    try {
      const res = await queryPhotosBackend(state.filters, offset, 120);
      if (requestId !== state.photoRequest || !canRead()) return;
      const page = res.results || [];
      state.photos = append ? state.photos.concat(page) : page;
      state.hasMore = Boolean(res.has_more && page.length);
      state.totalInScope = res.total_in_scope == null ? state.photos.length : res.total_in_scope;
    } catch (err) {
      if (requestId !== state.photoRequest) return;
      if (append) {
        showToast(errorText(err));
        return;
      }
      state.photos = [];
      state.hasMore = false;
      state.totalInScope = 0;
      state.photoLoadError = errorText(err);
    } finally {
      if (requestId === state.photoRequest) {
        state.photosLoading = state.loadingMore = false;
        more.disabled = false;
        renderPhotoGrid();
        if (anchorFromBottom != null) {
          window.scrollTo({
            top: Math.max(0, document.documentElement.scrollHeight - anchorFromBottom),
            behavior: "instant",
          });
        }
        renderTimelineRail();
        renderOrganizeGrid();
        renderGalleryAccess();
        if (!append && !state.initialBottomScrolled && state.photos.length >= 12 && state.activeTab === "tabPhotos") {
          state.initialBottomScrolled = true;
          requestAnimationFrame(() => {
            const overflow = document.documentElement.scrollHeight - window.innerHeight;
            if (overflow > 360) {
              window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
            }
          });
        }
      }
    }
  }

  function renderNewPhotosPill() {
    const pill = document.getElementById("newPhotosPill");
    if (!pill) return;
    const n = state.pendingNewPhotos;
    const show = n > 0 && state.activeTab === "tabPhotos" && !state.viewerOpen && !state.triageOpen;
    pill.classList.toggle("hidden", !show);
    pill.textContent = state.lang === "zh" ? `新增 ${n} 张照片 · 点按查看` : `${n} new photos · Tap to show`;
  }

  function scrollGalleryToNewest() {
    requestAnimationFrame(() => {
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
    });
  }

  function isNearGalleryBottom() {
    return window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 240;
  }

  async function refreshPeople() {
    const revision = state.accessRevision;
    const people = canRead() ? await bridgeCall("list_people", "GET", "/api/people") : [];
    if (revision !== state.accessRevision) return;
    state.people = Array.isArray(people) ? people : [];
    renderPeopleOrbit();
    if (state.searchOpen) renderSearchRecommend();
  }

  async function refreshCleanup() {
    const revision = state.accessRevision;
    const groups = canRead()
      ? await bridgeCall("get_similar_groups", "GET", "/api/similar?threshold=0.93", { threshold: 0.93 })
      : [];
    if (revision !== state.accessRevision) return;
    state.similarGroups = Array.isArray(groups) ? groups : [];
    renderCleanupHeader();
    renderSimilarGroups();
    renderOrganizeGrid();
  }

  async function refreshTimeline() {
    const revision = state.accessRevision;
    const timeline = canRead() ? await bridgeCall("get_timeline", "GET", "/api/timeline") : [];
    if (revision !== state.accessRevision) return;
    state.timeline = Array.isArray(timeline) ? timeline : [];
    renderTimelineRail();
  }

  // ==================== SCREEN 1: 最近 GALLERY + ZOOM (2/3/5/20) + TIMELINE ====================
  let zoomPillHideTimer = null;

  function setZoomLevel(nextLevel, announce = true) {
    if (!ZOOM_LEVELS.includes(nextLevel)) return;
    state.zoomLevel = nextLevel;
    saveStoredPref(ZOOM_STORAGE_KEY, String(nextLevel));
    document.querySelectorAll("#defaultZoomSeg .seg-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.zoom) === nextLevel);
    });
    const grid = document.getElementById("photoGrid");
    grid.className = `photo-grid zoom-${nextLevel}`;
    grid.dataset.zoom = String(nextLevel);

    const pill = document.getElementById("zoomLevelPill");
    if (pill) {
      pill.textContent = state.lang === "zh" ? `${nextLevel} 栏` : `${nextLevel} cols`;
      pill.classList.remove("hidden");
      if (announce) {
        clearTimeout(zoomPillHideTimer);
        zoomPillHideTimer = setTimeout(() => {
          if (state.zoomLevel === 2) pill.classList.add("hidden");
        }, 2800);
      }
    }
    renderPhotoGrid();
  }

  function stepZoomLevel(delta) {
    const idx = ZOOM_LEVELS.indexOf(state.zoomLevel);
    const nextIdx = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, idx + delta));
    if (nextIdx !== idx) {
      setZoomLevel(ZOOM_LEVELS[nextIdx], true);
    }
  }

  function renderTimelineRail() {
    const rail = document.getElementById("timelineRail");
    if (!rail) return;
    // Use the whole library's months, not just the ~120 loaded photos.
    let months = (state.timeline || [])
      .map((m) => String(m.ym || ""))
      .filter(Boolean)
      .sort();
    if (!months.length) {
      const seen = new Set();
      getChronologicalPhotos(state.photos).forEach((p) => {
        const ym = photoMonthKey(p);
        if (ym && !seen.has(ym)) {
          seen.add(ym);
          months.push(ym);
        }
      });
    }
    if (months.length < 2 || state.activeTab !== "tabPhotos") {
      rail.classList.add("hidden");
      rail.innerHTML = "";
      return;
    }
    rail.classList.remove("hidden");
    rail.innerHTML = "";
    const step = Math.max(1, Math.ceil(months.length / 8));
    months.filter((_, i) => i % step === 0 || i === months.length - 1).forEach((ym) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "timeline-tick";
      btn.dataset.ym = ym;
      btn.textContent = ym.slice(2);
      btn.onclick = () => {
        const target =
          document.querySelector(`.photo-date-divider[data-ym="${ym}"]`) ||
          document.querySelector(`.photo-tile[data-ym="${ym}"]`);
        if (target) {
          target.scrollIntoView({ behavior: "smooth", block: "center" });
          flashTimelineBadge(ym);
        } else {
          // Month not loaded yet: show that month instead of doing nothing.
          state.filters.ym = ym;
          state.photosScrollY = 0;
          renderActiveFilterChip();
          refreshPhotos();
          flashTimelineBadge(ym);
        }
      };
      rail.appendChild(btn);
    });
  }

  let timelineBadgeTimer = null;
  function flashTimelineBadge(text) {
    const badge = document.getElementById("timelineFloatBadge");
    if (!badge || !text || window.scrollY < 40) {
      if (badge) badge.classList.add("hidden");
      return;
    }
    badge.textContent = text;
    badge.classList.remove("hidden");
    clearTimeout(timelineBadgeTimer);
    timelineBadgeTimer = setTimeout(() => badge.classList.add("hidden"), 1100);
  }

  function buildGalleryTile(p, orderedPhotos, orderedIdx) {
    const tile = document.createElement("button");
    tile.type = "button";
    tile.className = `photo-tile${p.rejected ? " rejected" : ""}`;
    const ym = photoMonthKey(p);
    if (ym) tile.dataset.ym = ym;
    tile.dataset.pid = String(p.id);
    if (state.zoomLevel === 2) {
      const ratio = p.width && p.height ? Math.max(0.58, Math.min(1.8, p.width / p.height)) : 1;
      tile.style.aspectRatio = String(ratio);
    }
    tile.setAttribute("role", "listitem");
    tile.setAttribute("aria-label", p.filename || `Photo ${p.id}`);

    const img = document.createElement("img");
    img.src = thumbUrl(p.id);
    img.alt = p.filename || "";
    img.loading = "lazy";
    attachFallback(img, p.id, false);
    tile.appendChild(img);

    if (p.is_favorite && state.zoomLevel <= 3) {
      const fav = document.createElement("span");
      fav.className = "tile-fav";
      fav.textContent = "♥";
      tile.appendChild(fav);
    }

    const check = document.createElement("span");
    check.className = `tile-select-check${state.multiSelect.active ? "" : " hidden"}`;
    const isSel = state.multiSelect.active && state.multiSelect.selectedIds.has(p.id);
    check.textContent = isSel ? "✓" : "";
    tile.classList.toggle("is-selected", isSel);
    tile.appendChild(check);

    attachLongPress(tile, {
      onLongPress: () => enterMultiSelect("photos", p.id),
      onTap: () => {
        if (state.multiSelect.active) {
          toggleMultiSelectId(p.id);
          return;
        }
        openDetailViewer({
          photos: orderedPhotos,
          index: orderedIdx,
          keyword: "",
          people: [],
          sourceLabel: I18N[state.lang].recent_title,
          fromSearch: false,
        });
      },
      delay: 360,
    });

    return tile;
  }

  function updateGalleryTile(p) {
    const tile = document.querySelector(`#photoGrid .photo-tile[data-pid="${p.id}"]`);
    if (!tile) return;
    tile.classList.toggle("rejected", Boolean(p.rejected));
    let fav = tile.querySelector(".tile-fav");
    if (p.is_favorite && state.zoomLevel <= 3 && !fav) {
      fav = document.createElement("span");
      fav.className = "tile-fav";
      fav.textContent = "♥";
      tile.appendChild(fav);
    } else if (!p.is_favorite && fav) {
      fav.remove();
    }
  }

  function hasActiveGalleryFilters() {
    const f = state.filters;
    return Boolean(
      f.q || f.favorites_only || f.screenshots_only || f.album || f.cull || f.orientation || f.color || f.ym || f.person_id
    );
  }

  function clearGalleryFilters() {
    state.filters = {
      q: "",
      favorites_only: false,
      screenshots_only: false,
      album: "",
      cull: "",
      orientation: "",
      color: "",
      ym: "",
      person_id: null,
      person_name: "",
    };
    state.photosScrollY = 0;
    syncPhotoFilterBar();
    renderActiveFilterChip();
  }

  function renderActiveFilterChip() {
    const chip = document.getElementById("activeFilterChip");
    if (!chip) return;
    const f = state.filters;
    const active = hasActiveGalleryFilters();
    chip.classList.toggle("hidden", !active);
    if (!active) {
      chip.innerHTML = "";
      return;
    }

    const parts = [];
    if (f.color) parts.push(state.lang === "zh" ? "色系" : "Color");
    if (f.ym) parts.push(f.ym);
    if (f.favorites_only) parts.push(state.lang === "zh" ? "收藏" : "Favorites");
    if (f.screenshots_only) parts.push(state.lang === "zh" ? "截图" : "Screenshots");
    if (f.album) parts.push(formatSourceAlbumName(f.album));
    if (f.cull) {
      parts.push(
        f.cull === "rejected" ? (state.lang === "zh" ? "废片" : "Rejected") : f.cull
      );
    }
    if (f.orientation) parts.push(f.orientation);
    if (f.person_id) parts.push(f.person_name || (state.lang === "zh" ? "人物" : "Person"));
    if (f.q) parts.push(f.q);

    chip.innerHTML = "";
    if (f.color) {
      const dot = document.createElement("span");
      dot.className = "filter-color-dot";
      dot.style.background = f.color;
      chip.appendChild(dot);
    }
    const label = document.createElement("span");
    label.className = "active-filter-label";
    label.textContent = parts.join(" · ");
    chip.appendChild(label);

    const x = document.createElement("span");
    x.className = "active-filter-x";
    x.setAttribute("aria-hidden", "true");
    x.textContent = "×";
    chip.appendChild(x);

    chip.setAttribute(
      "aria-label",
      state.lang === "zh" ? `清除筛选：${parts.join(" ")}` : `Clear filter: ${parts.join(" ")}`
    );
  }

  function renderPhotoGrid() {
    const grid = document.getElementById("photoGrid");
    const empty = document.getElementById("photoEmpty");
    const more = document.getElementById("loadMorePhotos");
    grid.className = `photo-grid zoom-${state.zoomLevel}`;
    grid.dataset.zoom = String(state.zoomLevel);
    grid.innerHTML = "";

    renderActiveFilterChip();

    more.classList.toggle("hidden", !state.hasMore);
    more.textContent =
      state.lang === "zh"
        ? `加载更早的照片（${state.photos.length} / ${state.totalInScope}）`
        : `Load earlier photos (${state.photos.length} / ${state.totalInScope})`;

    const hasFilters = hasActiveGalleryFilters();
    const showPlaceholders = !state.photos.length && (state.photosLoading || !hasFilters || !canRead());

    if (showPlaceholders) {
      if (state.photosLoading || nativeGallery) {
        empty.classList.add("hidden");
      } else {
        empty.classList.remove("hidden");
        document.getElementById("photoEmptyTitle").textContent =
          state.lang === "zh" ? "还没有导入手机照片" : "No photos imported yet";
        document.getElementById("photoEmptySub").textContent = state.photoLoadError
          ? (state.lang === "zh" ? "请检查手机相册权限，稍后重试。" : "Check gallery permission and try again.")
          : (state.lang === "zh" ? "从手机相册导入后，照片会显示在这里。" : "Scan your gallery to see photos here.");
        document.getElementById("resetFiltersBtn").classList.add("hidden");
        document.getElementById("scanGalleryBtn").classList.remove("hidden");
      }
      // Match Figma Screen 1 staggered 2-column light gray skeleton mosaic
      if (state.zoomLevel === 2) {
        const colL = document.createElement("div");
        const colR = document.createElement("div");
        colL.className = colR.className = "photo-column";
        [156, 89, 249, 235, 190].forEach((h) => {
          const t = document.createElement("div");
          t.className = "photo-tile photo-skeleton";
          t.style.setProperty("--skeleton-height", `${h}px`);
          t.setAttribute("aria-hidden", "true");
          colL.appendChild(t);
        });
        [238, 147, 239, 249].forEach((h) => {
          const t = document.createElement("div");
          t.className = "photo-tile photo-skeleton";
          t.style.setProperty("--skeleton-height", `${h}px`);
          t.setAttribute("aria-hidden", "true");
          colR.appendChild(t);
        });
        grid.append(colL, colR);
      } else {
        const count = state.zoomLevel === 20 ? 80 : state.zoomLevel * 6;
        for (let i = 0; i < count; i += 1) {
          const t = document.createElement("div");
          t.className = "photo-tile photo-skeleton";
          t.setAttribute("aria-hidden", "true");
          grid.appendChild(t);
        }
      }
      return;
    }

    if (!state.photos.length) {
      document.getElementById("photoEmptyTitle").textContent = state.photoLoadError
        ? (state.lang === "zh" ? "照片暂时无法加载" : "Unable to load photos")
        : (state.lang === "zh" ? "没有符合条件的照片" : "No matching photos");
      document.getElementById("photoEmptySub").textContent = "";
      document.getElementById("resetFiltersBtn").classList.toggle("hidden", !hasFilters);
      document.getElementById("scanGalleryBtn").classList.toggle("hidden", hasFilters);
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    const ordered = getChronologicalPhotos(state.photos);

    if (state.zoomLevel === 2) {
      const cols = [document.createElement("div"), document.createElement("div")];
      const buckets = [[], []];
      const heights = [0, 0];
      cols.forEach((c) => {
        c.className = "photo-column";
        c.setAttribute("role", "presentation");
      });
      // Fill from the newest photo upwards: loading older photos only adds
      // tiles to the top of each column, so visible tiles never change sides.
      for (let idx = ordered.length - 1; idx >= 0; idx -= 1) {
        const p = ordered[idx];
        const ratio = p.width && p.height ? Math.max(0.58, Math.min(1.8, p.width / p.height)) : 1;
        const side = heights[0] <= heights[1] ? 0 : 1;
        heights[side] += 1 / ratio + 0.02;
        buckets[side].push(idx);
      }
      buckets.forEach((list, side) => {
        list.reverse().forEach((idx) => cols[side].appendChild(buildGalleryTile(ordered[idx], ordered, idx)));
      });
      grid.append(...cols);
      return;
    }

    // 3 / 5 / 20 column modes include crisp chronological month timeline dividers
    let lastYm = "";
    const frag = document.createDocumentFragment();
    ordered.forEach((p, idx) => {
      const ym = photoMonthKey(p);
      if (ym && ym !== lastYm) {
        lastYm = ym;
        const div = document.createElement("div");
        div.className = "photo-date-divider mono";
        div.dataset.ym = ym;
        div.textContent = ym;
        frag.appendChild(div);
      }
      frag.appendChild(buildGalleryTile(p, ordered, idx));
    });
    grid.appendChild(frag);
  }

  // ==================== SCREEN 2: 搜索 OVERLAY + SMART MORPH ====================
  function buildRecommendedCollections() {
    const items = [];
    // User-archived collections first
    state.archives.forEach((arc) => {
      items.push({
        id: arc.id,
        title: arc.title || arc.keyword || "整理集",
        keyword: arc.keyword || arc.title || "",
        people: arc.people || [],
        coverPhotoId: arc.coverPhotoId,
        photoIds: arc.photoIds || [],
        isArchive: true,
      });
    });

    // Built-in recommendations use library-wide counts from the backend,
    // never just the ~120 photos currently loaded in the grid.
    const st = state.status || {};
    const favTotal = Number(st.total_favorites || 0);
    if (favTotal > 0) {
      const localFav = state.photos.find((p) => p.is_favorite);
      items.push({
        id: "rec_favs",
        type: "favorites",
        title: state.lang === "zh" ? "收藏" : "Favorites",
        keyword: state.lang === "zh" ? "收藏" : "Favorites",
        people: [],
        coverPhotoId: localFav ? localFav.id : null,
        countText: state.lang === "zh" ? `${favTotal} 张` : `${favTotal}`,
      });
    }

    (st.albums || [])
      .filter((a) => a && a.name && a.count > 0)
      .slice()
      .sort((a, b) => b.count - a.count)
      .slice(0, 4)
      .forEach((album) => {
        const cover = state.photos.find((p) => p.album_name === album.name);
        items.push({
          id: `rec_album_${album.name}`,
          type: "album",
          title: album.name,
          keyword: album.name,
          people: [],
          coverPhotoId: cover ? cover.id : null,
          countText: state.lang === "zh" ? `${album.count} 张` : `${album.count}`,
        });
      });
    return items.slice(0, 8);
  }

  function createArchiveUnitCard(item, onClick, onLongPress = null) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "archive-unit-card";
    btn.setAttribute("role", "listitem");

    if (item.coverPhotoId != null) {
      const img = document.createElement("img");
      img.className = "archive-unit-cover";
      img.src = thumbUrl(item.coverPhotoId);
      img.alt = item.title || "";
      img.loading = "lazy";
      attachFallback(img, item.coverPhotoId, false);
      btn.appendChild(img);

      const scrim = document.createElement("div");
      scrim.className = "archive-unit-scrim";
      btn.appendChild(scrim);
    }

    const titleWrap = document.createElement("div");
    titleWrap.className = "archive-unit-title-wrap";
    const titleEl = document.createElement("span");
    titleEl.className = "archive-unit-title";
    titleEl.textContent = item.title || "";
    titleWrap.appendChild(titleEl);

    if (item.people && item.people.length > 0) {
      const avWrap = document.createElement("span");
      avWrap.className = "inline-avatar-stack";
      renderAvatarStack(avWrap, item.people, 3);
      titleWrap.appendChild(avWrap);
    } else if (item.countText) {
      const cnt = document.createElement("span");
      cnt.className = "archive-unit-count mono";
      cnt.textContent = item.countText;
      titleWrap.appendChild(cnt);
    }
    btn.appendChild(titleWrap);

    const arrow = document.createElement("span");
    arrow.className = "archive-unit-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.innerHTML = '<img class="figma-ico" src="./assets/ico-arrow-up-right.svg" width="24" height="24" alt="" />';
    btn.appendChild(arrow);

    if (onLongPress) {
      attachLongPress(btn, { onTap: onClick, onLongPress, delay: 450 });
    } else {
      btn.onclick = onClick;
    }
    return btn;
  }

  async function fetchPhotosByIds(ids) {
    if (!ids.length) return [];
    const res = await bridgeCall("get_photos_by_ids", "POST", "/api/photos/by-ids", { ids });
    return Array.isArray(res) ? res : [];
  }

  // Resolve a collection to real photos. Never falls back to unrelated recent
  // photos; ids that no longer exist are reported and pruned.
  async function resolveArchivePhotos(item) {
    if (Array.isArray(item.photos) && item.photos.length) return item.photos;
    if (item.type === "favorites") {
      const res = await queryPhotosBackend({ favorites_only: true }, 0, 500);
      return getChronologicalPhotos(res.results || []);
    }
    if (item.type === "album") {
      const res = await queryPhotosBackend({ q: item.keyword }, 0, 500);
      return getChronologicalPhotos(res.results || []);
    }
    if (Array.isArray(item.photoIds) && item.photoIds.length) {
      const found = await fetchPhotosByIds(item.photoIds);
      const missing = item.photoIds.length - found.length;
      if (missing > 0 && item.isArchive !== false) {
        const arc = state.archives.find((a) => a.id === item.id);
        if (arc) {
          const alive = new Set(found.map((p) => p.id));
          arc.photoIds = arc.photoIds.filter((id) => alive.has(id));
          if (!alive.has(arc.coverPhotoId)) arc.coverPhotoId = arc.photoIds[0] ?? null;
          saveStoredArchives();
          renderOrganizeGrid();
        }
        showToast(state.lang === "zh" ? `其中 ${missing} 张已被移除` : `${missing} photos were removed`);
      }
      return found;
    }
    return [];
  }

  function renderSearchRecommend() {
    const recRow = document.getElementById("searchRecommendRow");
    const pplRow = document.getElementById("searchPeopleRow");
    recRow.innerHTML = "";
    pplRow.innerHTML = "";

    // Annotation 3 + Prototype Link 2: Click 推荐归档集 -> NAVIGATE_TO Screen 4 详情 (with photo set)
    buildRecommendedCollections().forEach((item) => {
      const card = createArchiveUnitCard(item, async () => {
        if (state.viewerSuspended) closeViewer();
        if (state.triageSuspended) closeTriageOverlay({ returnToSearch: false });
        closeSearchOverlay({ clearReturnContext: true });
        let list = [];
        try {
          list = await resolveArchivePhotos(item);
        } catch (err) {
          showToast(errorText(err));
          return;
        }
        if (!list.length) {
          showToast(state.lang === "zh" ? "该推荐集暂无照片" : "No photos in this set yet");
          return;
        }
        openDetailViewer({
          photos: list,
          index: Math.max(0, list.length - 1),
          keyword: item.keyword || item.title,
          people: item.people || [],
          sourceLabel: item.title,
          archiveId: item.isArchive ? item.id : null,
        });
      });
      recRow.appendChild(card);
    });

    // Annotation 4: 推荐人物头像集 (5–6 circular avatars, selectable)
    const peopleToShow = state.people.slice(0, 8);
    if (peopleToShow.length > 0) {
      peopleToShow.forEach((person) => {
        const label = formatPersonName(person);
        const selected = state.searchSelectedPeople.some((sp) => sp.id === person.id);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `rec-person-btn${selected ? " selected" : ""}`;
        btn.setAttribute("aria-label", label);
        btn.setAttribute("aria-pressed", selected ? "true" : "false");

        if (person.cover_face_id != null || person.cover_photo_id != null) {
          const img = document.createElement("img");
          img.alt = label;
          setPersonAvatarImg(img, person);
          btn.appendChild(img);
        } else {
          const fb = document.createElement("span");
          fb.className = "rec-person-fallback";
          fb.textContent = String(label || (state.lang === "zh" ? "人" : "P")).slice(0, 2);
          btn.appendChild(fb);
        }
        if (selected) {
          const ck = document.createElement("span");
          ck.className = "rec-person-check";
          ck.textContent = "✓";
          btn.appendChild(ck);
        }

        btn.onclick = () => {
          const selfPerson = findSelfPerson();
          if (selfPerson && person.id === selfPerson.id) state.autoSelfSelected = false;
          const exists = state.searchSelectedPeople.some((sp) => sp.id === person.id);
          if (exists) {
            state.searchSelectedPeople = state.searchSelectedPeople.filter((sp) => sp.id !== person.id);
          } else {
            state.searchSelectedPeople = state.searchSelectedPeople.concat([person]);
          }
          renderSearchRecommend();
          syncSearchClearButton();
          document.getElementById("searchInput")?.focus();
        };
        pplRow.appendChild(btn);
      });
    } else {
      // Calm Figma circular placeholders when no faces have been grouped yet
      for (let i = 0; i < 5; i += 1) {
        const dot = document.createElement("div");
        dot.className = "rec-person-btn";
        dot.setAttribute("aria-hidden", "true");
        pplRow.appendChild(dot);
      }
    }
    renderAvatarStack(document.getElementById("searchInputAvatars"), state.searchSelectedPeople, 3);
    syncSearchClearButton();
  }

  function syncSearchClearButton() {
    const input = document.getElementById("searchInput");
    const clearBtn = document.getElementById("clearSearchBtn");
    if (!clearBtn) return;
    const hasQuery = Boolean(input && input.value.trim());
    const hasPeople = state.searchSelectedPeople.length > 0;
    clearBtn.classList.toggle("hidden", !hasQuery && !hasPeople);
  }

  function openSearchOverlay(prefill = null, opts = null) {
    state.searchReturnContext = (opts && opts.returnTo) || null;
    state.searchOpen = true;
    const input = document.getElementById("searchInput");
    if (prefill) {
      input.value = prefill.keyword || "";
      state.searchSelectedPeople = Array.isArray(prefill.people) ? prefill.people.slice() : [];
    } else {
      input.value = "";
      state.searchSelectedPeople = [];
    }
    state.autoSelfSelected = false;
    syncSearchClearButton();
    renderSearchRecommend();
    syncSearchMirrorAndSelf();
    document.getElementById("searchOverlay").classList.remove("hidden");
    syncBottomNavVisibility();
    syncLayerAccessibility(input);
    requestAnimationFrame(() => input.focus());
  }

  function closeSearchOverlay(opts = null) {
    const clearReturn = Boolean(opts && opts.clearReturnContext);
    const returnTo = clearReturn ? null : state.searchReturnContext;
    state.searchReturnContext = null;
    state.searchOpen = false;
    document.getElementById("searchInput").blur();
    document.getElementById("searchOverlay").style.height = "";
    document.getElementById("searchOverlay").classList.add("hidden");

    if (returnTo === "viewer" && state.viewerSuspended) {
      state.viewerSuspended = false;
      document.getElementById("viewerModal").classList.remove("hidden");
      syncBottomNavVisibility();
      syncLayerAccessibility(document.getElementById("viewerSearchPill"));
      return;
    }
    if (returnTo === "triage" && state.triageSuspended) {
      state.triageSuspended = false;
      document.getElementById("triageOverlay").classList.remove("hidden");
      syncBottomNavVisibility();
      syncLayerAccessibility(document.getElementById("triageSearchPill"));
      return;
    }

    syncBottomNavVisibility();
    syncLayerAccessibility();
  }

  function syncBottomNavVisibility() {
    const hide =
      state.cleanupOpen ||
      state.collectionGrid.open ||
      state.multiSelect.active ||
      state.searchOpen ||
      state.triageOpen ||
      state.viewerOpen ||
      state.settingsOpen;
    document.getElementById("bottomNav").classList.toggle("hidden", hide);
    const rail = document.getElementById("timelineRail");
    if (rail && hide) {
      rail.classList.add("hidden");
    } else if (rail && state.activeTab === "tabPhotos") {
      renderTimelineRail();
    }
    renderNewPhotosPill();
  }

  let morphTimer = null;
  let triageSwipeTimer = null;

  async function executeTriageQuery(rawQuery, selectedPeople) {
    const extracted = extractQueryPill(rawQuery, selectedPeople);
    let matched = [];
    const personIds = extracted.people.map((p) => p.id);
    const primaryPersonId = personIds.length === 1 ? personIds[0] : null;
    state.searchParams = { q: extracted.searchQuery, person_id: primaryPersonId, person_ids: personIds };
    state.searchHasMore = false;
    state.searchTotal = 0;
    try {
      const res = await queryPhotosBackend(state.searchParams, 0, 120);
      matched = res.results || [];
      state.searchHasMore = Boolean(res.has_more && matched.length);
      state.searchTotal = res.total_in_scope == null ? matched.length : res.total_in_scope;
    } catch (err) {
      // Never silently swap in a different data source (e.g. filename match).
      showToast(state.lang === "zh" ? `搜索失败：${errorText(err)}` : `Search failed: ${errorText(err)}`);
      matched = [];
    }
    return { extracted, matched };
  }

  async function refreshActiveTriageQuery() {
    if (!state.triageOpen || state.searchSubmitting) return;
    const currentId = state.triagePhotos[state.triageIndex]?.id ?? null;
    const { matched } = await executeTriageQuery(
      state.triageQueryRaw || state.triageKeyword,
      state.triagePeople
    );
    state.triagePhotos = matched;
    if (currentId != null) {
      const keptIdx = matched.findIndex((p) => p.id === currentId);
      state.triageIndex = keptIdx >= 0 ? keptIdx : Math.min(state.triageIndex, Math.max(0, matched.length - 1));
    } else {
      state.triageIndex = 0;
    }
    setTriageMode(state.triageMode);
    showToast(
      state.lang === "zh"
        ? `已刷新结果（共 ${matched.length} 张）`
        : `Refreshed (${pluralPhotos(matched.length)})`
    );
  }

  // Figma Annotation 5: Search Enter -> smooth slide-down morph into bottom "搜索交互组件"
  async function submitSearchWithMorph() {
    if (state.searchSubmitting) return;
    const input = document.getElementById("searchInput");
    const rawQuery = input.value.trim();
    if (!rawQuery && state.searchSelectedPeople.length === 0) {
      showToast(state.lang === "zh" ? "输入关键词或点选人物" : "Type keywords or pick a person");
      return;
    }

    state.searchSubmitting = true;
    clearTimeout(triageSwipeTimer);
    triageSwipeTimer = null;
    state.triageAnimating = false;

    try {
      // If Search was opened from a suspended Detail viewer, drop that previous viewer before loading new results
      if (state.viewerSuspended) {
        state.viewerSuspended = false;
        state.viewerOpen = false;
        state.viewerInfoOpen = false;
        state.viewerPhotosList = [];
        state.viewerIndex = -1;
        document.getElementById("viewerModal").classList.add("hidden");
        document.getElementById("viewerInfoBackdrop").classList.add("hidden");
      }
      state.searchReturnContext = null;

      const fromRect = document.getElementById("searchInputWrap").getBoundingClientRect();
      const hadSoftKeyboard = Boolean(
        window.visualViewport && window.innerHeight - window.visualViewport.height > 120
      );
      // Start dismissing soft keyboard early while the query runs in parallel
      input.blur();

      const { extracted, matched } = await executeTriageQuery(rawQuery, state.searchSelectedPeople);

      // Prepare Screen 3 underneath so we know the exact destination rect
      const triageEl = document.getElementById("triageOverlay");
      state.triageQueryRaw = rawQuery;
      state.triageKeyword = extracted.keyword;
      state.triagePeople = extracted.people;
      state.triageIndex = 0;
      state.triageSelectedIds = [];
      state.triageHistory = [];
      state.triagePhotos = matched;
      state.triageSuspended = false;
      state.triageOpenedFromSearch = true;
      state.triageMode = "grid";

      syncInteractivePill(
        document.getElementById("triageKeywordText"),
        document.getElementById("triageAvatars"),
        extracted.keyword,
        extracted.people
      );

      // Wait briefly for Android soft keyboard collapse before measuring full-screen target rect
      if (hadSoftKeyboard && window.visualViewport && window.innerHeight - window.visualViewport.height > 120) {
        await new Promise((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            window.visualViewport.removeEventListener("resize", onResize);
            resolve();
          };
          const onResize = () => {
            if (window.innerHeight - window.visualViewport.height < 80) finish();
          };
          window.visualViewport.addEventListener("resize", onResize);
          setTimeout(finish, 240);
        });
      }

      // Show Screen 3 & measure destination pill
      state.searchOpen = false;
      document.getElementById("searchOverlay").style.height = "";
      state.triageOpen = true;
      triageEl.classList.remove("hidden");
      const targetPill = document.getElementById("triageSearchPill");
      const toRect = targetPill.getBoundingClientRect();

      // Animate morphing clone pill sliding smoothly down into 搜索交互组件
      const morph = document.getElementById("morphPill");
      clearTimeout(morphTimer);
      morphTimer = null;
      if (fromRect.width > 0 && toRect.width > 0) {
        morph.innerHTML = "";
        const kwSpan = document.createElement("span");
        kwSpan.className = "pill-keyword";
        kwSpan.textContent = document.getElementById("triageKeywordText").textContent;
        morph.appendChild(kwSpan);
        if (extracted.people.length > 0) {
          const av = document.createElement("span");
          av.className = "inline-avatar-stack";
          renderAvatarStack(av, extracted.people, 4);
          morph.appendChild(av);
        }

        morph.style.left = `${fromRect.left}px`;
        morph.style.top = `${fromRect.top}px`;
        morph.style.width = `${fromRect.width}px`;
        morph.style.height = `${fromRect.height}px`;
        morph.style.opacity = "1";
        morph.classList.remove("hidden");
        targetPill.style.opacity = "0";
        document.getElementById("searchOverlay").classList.add("hidden");

        requestAnimationFrame(() => {
          morph.style.left = `${toRect.left}px`;
          morph.style.top = `${toRect.top}px`;
          morph.style.width = `${toRect.width}px`;
          morph.style.height = `${toRect.height}px`;
        });

        morphTimer = setTimeout(() => {
          morphTimer = null;
          targetPill.style.opacity = "1";
          morph.classList.add("hidden");
        }, 370);
      } else {
        targetPill.style.opacity = "1";
        morph.classList.add("hidden");
        document.getElementById("searchOverlay").classList.add("hidden");
      }

      setTriageMode("grid");
      syncBottomNavVisibility();
      syncLayerAccessibility(
        matched.length > 0
          ? document.getElementById("triageBackBtn")
          : document.getElementById("triageRetrySearchBtn")
      );
    } finally {
      state.searchSubmitting = false;
    }
  }

  // ==================== SEARCH RESULTS GRID (default) ====================
  function setTriageMode(mode) {
    state.triageMode = mode === "swipe" ? "swipe" : "grid";
    const overlay = document.getElementById("triageOverlay");
    overlay.classList.toggle("mode-grid", state.triageMode === "grid");
    document.getElementById("searchResultsWrap").classList.toggle("hidden", state.triageMode !== "grid");
    const modeBtn = document.getElementById("triageModeBtn");
    modeBtn.textContent = state.triageMode === "grid"
      ? (state.lang === "zh" ? "快速整理" : "Quick sort")
      : (state.lang === "zh" ? "网格" : "Grid");
    modeBtn.classList.toggle("hidden", state.triageMode === "grid" && !state.triagePhotos.length);
    if (state.triageMode === "grid") renderSearchResults();
    else renderTriageStack();
    syncTriageUndoButton();
  }

  function renderSearchResults() {
    const grid = document.getElementById("searchResultsGrid");
    const count = document.getElementById("searchResultsCount");
    const more = document.getElementById("searchResultsMore");
    grid.innerHTML = "";
    document.getElementById("triageOpenDetailBtn").classList.add("hidden");
    const list = state.triagePhotos;
    if (!list.length) {
      count.textContent = state.lang === "zh"
        ? "没有找到匹配的照片，点底部搜索框换个关键词"
        : "No matching photos. Tap the search bar below to try again.";
      more.classList.add("hidden");
      return;
    }
    const total = Math.max(state.searchTotal, list.length);
    count.textContent = state.lang === "zh" ? `找到 ${total} 张照片` : `${total} photos found`;
    const frag = document.createDocumentFragment();
    list.forEach((p, idx) => {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "result-tile";
      tile.dataset.pid = String(p.id);
      tile.setAttribute("role", "listitem");
      tile.setAttribute("aria-label", p.filename || `Photo ${p.id}`);
      const img = document.createElement("img");
      img.src = thumbUrl(p.id);
      img.alt = p.filename || "";
      img.loading = "lazy";
      attachFallback(img, p.id, false);
      tile.appendChild(img);
      const check = document.createElement("span");
      check.className = `tile-select-check${state.multiSelect.active && state.multiSelect.context === "search" ? "" : " hidden"}`;
      const isSel = state.multiSelect.active && state.multiSelect.context === "search" && state.multiSelect.selectedIds.has(p.id);
      check.textContent = isSel ? "✓" : "";
      tile.classList.toggle("is-selected", isSel);
      tile.appendChild(check);
      attachLongPress(tile, {
        onLongPress: () => enterMultiSelect("search", p.id),
        onTap: () => {
          if (state.multiSelect.active && state.multiSelect.context === "search") {
            toggleMultiSelectId(p.id);
            return;
          }
          openDetailViewer({
            photos: list,
            index: idx,
            keyword: state.triageKeyword,
            people: state.triagePeople,
            sourceLabel: state.triageKeyword || state.triageQueryRaw || (state.lang === "zh" ? "搜索结果" : "Search Results"),
            fromSearch: true,
          });
        },
        delay: 360,
      });
      frag.appendChild(tile);
    });
    grid.appendChild(frag);
    more.classList.toggle("hidden", !state.searchHasMore);
    more.disabled = state.searchLoadingMore;
    more.textContent = state.lang === "zh"
      ? `加载更多（${list.length} / ${total}）`
      : `Load more (${list.length} / ${total})`;
  }

  async function loadMoreSearchResults() {
    if (!state.searchHasMore || state.searchLoadingMore || !state.searchParams) return;
    state.searchLoadingMore = true;
    renderSearchResults();
    try {
      const res = await queryPhotosBackend(state.searchParams, state.triagePhotos.length, 120);
      const page = res.results || [];
      state.triagePhotos = state.triagePhotos.concat(page);
      state.searchHasMore = Boolean(res.has_more && page.length);
    } catch (err) {
      showToast(errorText(err));
    } finally {
      state.searchLoadingMore = false;
      if (state.triageOpen && state.triageMode === "grid") renderSearchResults();
    }
  }

  function syncTriageUndoButton() {
    const btn = document.getElementById("triageUndoBtn");
    if (btn) btn.classList.toggle("hidden", state.triageMode !== "swipe" || !state.triageHistory.length);
    syncTriageBatchDeleteButton();
  }

  // ==================== SCREEN 3: 筛选 SWIPE TRIAGE ====================
  // ==================== SCREEN 3: 筛选 SAFE SEARCH RESULTS & TRIAGE ====================
  function renderTriageIndexingNotice() {
    const notice = document.getElementById("triageIndexingNotice");
    const text = document.getElementById("triageIndexingText");
    if (!notice || !text) return;
    const p = state.scanProgress;
    const show = Boolean(state.triageOpen && !state.triageSuspended && p && p.running);
    notice.classList.toggle("hidden", !show);
    if (!show) return;

    if (p.phase === "clustering") {
      text.textContent =
        state.lang === "zh"
          ? "正在整理人物分组，搜索结果可能尚未完整"
          : "Grouping people… results may be incomplete";
      return;
    }
    const total = Math.max(0, Number(p.total_files) || 0);
    const processed = Math.max(0, Number(p.processed) || 0);
    const pct = total > 0 ? Math.min(99, Math.round((processed / total) * 100)) : 0;
    text.textContent =
      state.lang === "zh"
        ? `相册正在索引中${total > 0 ? `（${pct}%）` : ""}，结果可能不完整`
        : `Indexing gallery${total > 0 ? ` (${pct}%)` : ""} — results may be incomplete`;
  }

  function renderTriageStack() {
    const front = document.getElementById("triageCardFront");
    const back = document.getElementById("triageCardBack");
    const empty = document.getElementById("triageEmpty");
    const progress = document.getElementById("triageProgressPill");
    const undoBtn = document.getElementById("triageUndoBtn");
    const openDetailBtn = document.getElementById("triageOpenDetailBtn");
    const gestureHint = document.getElementById("triageGestureHint");
    const hintLeft = document.getElementById("swipeHintLeft");
    const hintRight = document.getElementById("swipeHintRight");

    const list = state.triagePhotos;
    const idx = state.triageIndex;
    const current = list[idx];
    const next = list[idx + 1];

    front.style.transform = "";
    front.style.opacity = "1";
    front.classList.remove("dragging");
    back.style.top = "";
    back.style.height = "";
    back.style.opacity = "";
    hintLeft.textContent = I18N[state.lang].swipe_hint_left;
    hintRight.textContent = I18N[state.lang].swipe_hint_right;
    hintLeft.classList.remove("is-hot-left");
    hintRight.classList.remove("is-hot-right");
    hintLeft.classList.toggle("is-faded", state.triageHintsDismissed);
    hintRight.classList.toggle("is-faded", state.triageHintsDismissed);
    syncTriageUndoButton();
    renderTriageIndexingNotice();

    if (!current) {
      front.classList.add("hidden");
      back.classList.add("hidden");
      progress.classList.add("hidden");
      if (gestureHint) gestureHint.classList.add("hidden");
      openDetailBtn.classList.toggle("hidden", state.triageSelectedIds.length === 0 && list.length === 0);
      empty.classList.remove("hidden");
      if (list.length > 0 && idx >= list.length) {
        document.getElementById("triageEmptyTitle").textContent =
          state.triageSelectedIds.length > 0
            ? (state.lang === "zh"
                ? `已收藏 ${state.triageSelectedIds.length} 张照片`
                : `Saved ${pluralPhotos(state.triageSelectedIds.length)}`)
            : (state.lang === "zh" ? "本组照片已全部浏览完" : "All photos reviewed");
        document.getElementById("triageEmptySub").textContent =
          state.lang === "zh"
            ? "标为废片的照片可在「整理 › 待清理废片」中确认后移除。"
            : "Rejected photos can be reviewed in Organize before removal.";
        document.getElementById("triageRetrySearchBtn").textContent =
          state.triageSelectedIds.length > 0
            ? (state.lang === "zh" ? "查看已保留照片" : "View kept photos")
            : (state.lang === "zh" ? "重新搜索" : "Search again");
      } else {
        document.getElementById("triageEmptyTitle").textContent =
          state.lang === "zh" ? "没有找到匹配的照片" : "No matching photos found";
        document.getElementById("triageEmptySub").textContent =
          state.lang === "zh"
            ? "试试换个关键词，或点底部搜索框调整人物条件。"
            : "Try another keyword or adjust selected people below.";
        document.getElementById("triageRetrySearchBtn").textContent =
          state.lang === "zh" ? "换个关键词" : "Try another search";
      }
      return;
    }

    empty.classList.add("hidden");
    front.classList.remove("hidden");
    progress.classList.remove("hidden");
    progress.textContent = `${idx + 1} / ${list.length}`;
    if (gestureHint) gestureHint.classList.remove("hidden");
    openDetailBtn.classList.remove("hidden");

    const fImg = document.getElementById("triageFrontImg");
    delete fImg.dataset.fallbackDone;
    fImg.src = fullUrl(current.id);
    fImg.alt = current.filename || "";
    attachFallback(fImg, current.id, true);

    if (next) {
      back.classList.remove("hidden");
      const bImg = document.getElementById("triageBackImg");
      delete bImg.dataset.fallbackDone;
      bImg.src = thumbUrl(next.id);
      bImg.alt = next.filename || "";
      attachFallback(bImg, next.id, false);
    } else {
      back.classList.add("hidden");
    }
  }

  async function commitTriageSwipe(direction) {
    if (state.triageAnimating) return;
    const current = state.triagePhotos[state.triageIndex];
    if (!current) return;
    state.triageAnimating = true;
    state.triageHintsDismissed = true;

    const historyEntry = {
      photoId: current.id,
      index: state.triageIndex,
      direction,
      prevRejected: Boolean(current.rejected),
      prevFavorite: Boolean(current.is_favorite),
      wasInSelected: state.triageSelectedIds.includes(current.id),
    };
    state.triageHistory.push(historyEntry);
    if (state.triageHistory.length > 50) state.triageHistory.shift();

    const front = document.getElementById("triageCardFront");
    const back = document.getElementById("triageCardBack");
    const flyX = direction === "left" ? -480 : 480;
    const rot = direction === "left" ? -16 : 16;
    front.classList.remove("dragging");
    front.style.transform = `translate3d(${flyX}px, 16px, 0) rotate(${rot}deg)`;
    front.style.opacity = "0";
    if (!back.classList.contains("hidden")) {
      back.style.top = "0";
      back.style.height = "82%";
      back.style.opacity = "1";
    }

    const patch = direction === "left" ? { rejected: true } : { favorite: true, rejected: false };
    if (direction === "right" && !state.triageSelectedIds.includes(current.id)) {
      state.triageSelectedIds.push(current.id);
    }
    if (patch.rejected !== undefined) current.rejected = patch.rejected;
    if (patch.favorite !== undefined) current.is_favorite = patch.favorite;

    // Persist cull decision safely (never deletes OS original!)
    bridgeCall("update_cull", "POST", `/api/cull/${current.id}`, {
      photo_id: current.id,
      ...patch,
    })
      .then(() => {
        const local = state.photos.find((p) => p.id === current.id);
        if (local) {
          if (patch.rejected !== undefined) local.rejected = patch.rejected;
          if (patch.favorite !== undefined) local.is_favorite = patch.favorite;
          updateGalleryTile(local);
        }
        refreshStatus().catch(() => {});
      })
      .catch((err) => {
        // Write failed: put the card back and drop the history entry.
        current.rejected = historyEntry.prevRejected;
        current.is_favorite = historyEntry.prevFavorite;
        if (direction === "right" && !historyEntry.wasInSelected) {
          state.triageSelectedIds = state.triageSelectedIds.filter((id) => id !== current.id);
        }
        state.triageHistory = state.triageHistory.filter((h) => h !== historyEntry);
        if (state.triageOpen && state.triageIndex === historyEntry.index + 1) {
          state.triageIndex = historyEntry.index;
          renderTriageStack();
        }
        syncTriageUndoButton();
        showToast(state.lang === "zh" ? `未能标记，已恢复：${errorText(err)}` : `Could not mark, restored: ${errorText(err)}`);
      });
    syncTriageUndoButton();

    showToast(
      direction === "left"
        ? (state.lang === "zh" ? "已标为待清理（不删原图）" : "Flagged for cleanup (original kept)")
        : (state.lang === "zh" ? "已收藏保留" : "Saved to Favorites"),
      {
        actionLabel: I18N[state.lang].undo,
        onAction: undoLastTriageAction,
        duration: 4200,
      }
    );

    clearTimeout(triageSwipeTimer);
    triageSwipeTimer = setTimeout(() => {
      triageSwipeTimer = null;
      state.triageAnimating = false;
      if (!state.triageOpen) return;
      state.triageIndex += 1;
      renderTriageStack();
    }, 220);
  }

  async function undoLastTriageAction() {
    if (state.triageAnimating || !state.triageHistory.length) return;
    const entry = state.triageHistory.pop();
    if (!entry) return;

    state.triageIndex = Math.max(0, Math.min(entry.index, Math.max(0, state.triagePhotos.length - 1)));
    if (entry.direction === "right" && !entry.wasInSelected) {
      state.triageSelectedIds = state.triageSelectedIds.filter((id) => id !== entry.photoId);
    }
    const target = state.triagePhotos.find((p) => p.id === entry.photoId);
    if (target) {
      target.rejected = entry.prevRejected;
      target.is_favorite = entry.prevFavorite;
    }
    const local = state.photos.find((p) => p.id === entry.photoId);
    if (local) {
      local.rejected = entry.prevRejected;
      local.is_favorite = entry.prevFavorite;
    }
    renderTriageStack();
    try {
      await bridgeCall("update_cull", "POST", `/api/cull/${entry.photoId}`, {
        photo_id: entry.photoId,
        rejected: entry.prevRejected,
        favorite: entry.prevFavorite,
      });
      refreshStatus().catch(() => {});
      renderPhotoGrid();
      showToast(state.lang === "zh" ? "已撤销上一步操作" : "Undid last action");
    } catch (err) {
      showToast(errorText(err));
    }
  }

  function openDetailFromTriage(preferSelectedOnly = false) {
    const pool = preferSelectedOnly && state.triageSelectedIds.length > 0
      ? state.triagePhotos.filter((p) => state.triageSelectedIds.includes(p.id))
      : state.triagePhotos;
    if (!pool.length) return;
    const startIdx = preferSelectedOnly ? 0 : Math.max(0, Math.min(state.triageIndex, pool.length - 1));
    openDetailViewer({
      photos: pool,
      index: startIdx,
      keyword: state.triageKeyword,
      people: state.triagePeople,
      sourceLabel: state.triageKeyword || state.triageQueryRaw || (state.lang === "zh" ? "搜索结果" : "Search Results"),
    });
  }

  function closeTriageOverlay(opts = null) {
    clearTimeout(triageSwipeTimer);
    triageSwipeTimer = null;
    state.triageAnimating = false;
    const returnToSearch = Boolean(opts && opts.returnToSearch && state.triageOpenedFromSearch);
    const savedQuery = state.triageQueryRaw || state.triageKeyword;
    const savedPeople = state.triagePeople.slice();

    state.triageOpen = false;
    state.triageSuspended = false;
    state.triageOpenedFromSearch = false;
    document.getElementById("triageOverlay").classList.add("hidden");
    closeCollectionPicker();

    if (returnToSearch) {
      openSearchOverlay({ keyword: savedQuery, people: savedPeople }, { returnTo: null });
      return;
    }
    syncBottomNavVisibility();
    syncLayerAccessibility();
  }

  function bindTriageCardGestures() {
    const card = document.getElementById("triageCardFront");
    const hintLeft = document.getElementById("swipeHintLeft");
    const hintRight = document.getElementById("swipeHintRight");
    let startX = 0;
    let startY = 0;
    let dx = 0;
    let dy = 0;
    let active = false;
    let longTimer = null;
    let longFired = false;

    card.addEventListener("pointerdown", (ev) => {
      if (state.triageAnimating || (ev.button && ev.button !== 0)) return;
      active = true;
      longFired = false;
      startX = ev.clientX;
      startY = ev.clientY;
      dx = 0;
      dy = 0;
      card.setPointerCapture?.(ev.pointerId);
      card.classList.add("is-pressing");

      // Figma Annotation 6: 长按图片进入详情页，带有照片集的详情页
      clearTimeout(longTimer);
      longTimer = setTimeout(() => {
        if (active && Math.hypot(dx, dy) < 10) {
          longFired = true;
          active = false;
          card.classList.remove("is-pressing", "dragging");
          card.style.transform = "";
          openDetailFromTriage(false);
        }
      }, 360);
    });

    card.addEventListener("pointermove", (ev) => {
      if (!active) return;
      dx = ev.clientX - startX;
      dy = ev.clientY - startY;
      if (Math.hypot(dx, dy) > 10) {
        clearTimeout(longTimer);
        card.classList.remove("is-pressing");
        card.classList.add("dragging");
      }
      if (!card.classList.contains("dragging")) return;
      const rot = dx * 0.045;
      card.style.transform = `translate3d(${dx}px, ${dy * 0.25}px, 0) rotate(${rot}deg)`;
      hintLeft.classList.toggle("is-hot-left", dx < -42);
      hintRight.classList.toggle("is-hot-right", dx > 42);
    });

    const endDrag = (ev) => {
      clearTimeout(longTimer);
      card.classList.remove("is-pressing");
      if (!active) return;
      active = false;
      hintLeft.classList.remove("is-hot-left");
      hintRight.classList.remove("is-hot-right");
      if (longFired) return;
      if (dx < -85) {
        commitTriageSwipe("left");
      } else if (dx > 85) {
        commitTriageSwipe("right");
      } else {
        card.classList.remove("dragging");
        card.style.transform = "";
        if (ev && ev.type === "pointerup" && Math.hypot(dx, dy) < 10) {
          openDetailFromTriage(false);
        }
      }
    };

    card.addEventListener("pointerup", endDrag);
    card.addEventListener("pointercancel", endDrag);
    card.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        openDetailFromTriage(false);
      } else if (ev.key === "ArrowLeft") {
        ev.preventDefault();
        commitTriageSwipe("left");
      } else if (ev.key === "ArrowRight") {
        ev.preventDefault();
        commitTriageSwipe("right");
      }
    });
    card.addEventListener("contextmenu", (ev) => ev.preventDefault());
  }

  // ==================== SCREEN 4: 详情 VIEWER + CENTERED FILMSTRIP + ARCHIVE ====================
  let filmstripProgrammatic = false;
  let filmstripRaf = null;

  function resetViewerZoom() {
    state.viewerZoom = { scale: 1, tx: 0, ty: 0 };
    const img = document.getElementById("viewerImg");
    if (img) {
      img.style.transition = "";
      img.style.transform = "";
    }
  }

  function applyViewerZoomTransform(smooth = false) {
    const img = document.getElementById("viewerImg");
    if (!img) return;
    const { scale, tx, ty } = state.viewerZoom;
    img.style.transition = smooth ? "transform 0.18s ease" : "none";
    img.style.transform = scale <= 1.001 && !ty ? "" : `translate3d(${tx}px, ${ty}px, 0) scale(${scale})`;
  }

  function openDetailViewer({ photos, index = 0, keyword = "", people = [], sourceLabel = "", archiveId = null, fromSearch = undefined }) {
    if (!photos || !photos.length) return;
    state.viewerOpen = true;
    state.viewerSuspended = false;
    state.viewerPhotosList = photos.slice();
    state.viewerIndex = Math.max(0, Math.min(index, state.viewerPhotosList.length - 1));
    state.viewerKeyword = keyword || "";
    state.viewerPeople = Array.isArray(people) ? people.slice() : [];
    state.viewerSourceLabel = sourceLabel || "";
    state.viewerArchiveId = archiveId;
    state.viewerFromSearch = fromSearch === undefined ? Boolean(keyword) : Boolean(fromSearch);
    state.viewerChromeHidden = false;
    state.viewerInfoOpen = false;
    resetViewerZoom();
    const vm = document.getElementById("viewerModal");
    vm.classList.remove("chrome-hidden");
    document.getElementById("viewerInfoBackdrop").classList.add("hidden");
    vm.classList.remove("hidden");
    syncBottomNavVisibility();

    renderDetailFilmstrip();
    renderDetailCurrent(true);
    syncLayerAccessibility(document.getElementById("viewerCloseBtn"));
  }

  function closeViewer() {
    state.viewerOpen = false;
    state.viewerSuspended = false;
    state.viewerInfoOpen = false;
    resetViewerZoom();
    state.viewerChromeHidden = false;
    const vm = document.getElementById("viewerModal");
    vm.classList.remove("chrome-hidden");
    vm.classList.add("hidden");
    document.getElementById("viewerInfoBackdrop").classList.add("hidden");
    const img = document.getElementById("viewerImg");
    img.onerror = null;
    delete img.dataset.photoId;
    img.removeAttribute("src");
    state.viewerIndex = -1;
    state.viewerPhotosList = [];
    syncBottomNavVisibility();
    syncLayerAccessibility();
    if (state.refreshAfterViewer) {
      state.refreshAfterViewer = false;
      refreshPhotos();
    }
  }

  function renderDetailFilmstrip() {
    const track = document.getElementById("viewerFilmstrip");
    track.innerHTML = "";
    const frag = document.createDocumentFragment();
    state.viewerPhotosList.forEach((p, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `filmstrip-item${i === state.viewerIndex ? " active" : ""}`;
      btn.dataset.index = String(i);
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", i === state.viewerIndex ? "true" : "false");
      const img = document.createElement("img");
      img.src = thumbUrl(p.id);
      img.alt = p.filename || "";
      img.loading = "lazy";
      attachFallback(img, p.id, false);
      btn.appendChild(img);
      btn.onclick = () => {
        state.viewerIndex = i;
        renderDetailCurrent(true);
      };
      frag.appendChild(btn);
    });
    track.appendChild(frag);
  }

  function centerFilmstripOnIndex(index, smooth = false) {
    const track = document.getElementById("viewerFilmstrip");
    const item = track.children[index];
    if (!item) return;
    filmstripProgrammatic = true;
    const targetLeft = item.offsetLeft + item.offsetWidth / 2 - track.clientWidth / 2;
    track.scrollTo({ left: Math.max(0, targetLeft), behavior: smooth ? "smooth" : "instant" });
    setTimeout(() => {
      filmstripProgrammatic = false;
    }, smooth ? 320 : 80);
  }

  function syncFilmstripActiveClass() {
    const track = document.getElementById("viewerFilmstrip");
    Array.from(track.children).forEach((node, i) => {
      const isAct = i === state.viewerIndex;
      node.classList.toggle("active", isAct);
      node.setAttribute("aria-selected", isAct ? "true" : "false");
    });
  }

  function renderDetailCurrent(scrollStrip = false) {
    const p = state.viewerPhotosList[state.viewerIndex];
    if (!p) return;

    const viewerImg = document.getElementById("viewerImg");
    if (viewerImg.dataset.photoId !== String(p.id)) {
      resetViewerZoom();
      delete viewerImg.dataset.fallbackDone;
      viewerImg.dataset.photoId = String(p.id);
      attachFallback(viewerImg, p.id, true);
      viewerImg.src = fullUrl(p.id);
      viewerImg.alt = p.filename || "";
    }

    document.getElementById("viewerLocationText").textContent = getPhotoLocationLabel(p);
    document.getElementById("viewerTimeText").textContent = formatShortTime(p.taken_at) || `${state.viewerIndex + 1} / ${state.viewerPhotosList.length}`;

    const photoPeople = (Array.isArray(p.person_ids) ? p.person_ids : [])
      .map((pid) => state.people.find((per) => per.id === pid))
      .filter(Boolean);
    const pillPeople = photoPeople.length ? photoPeople : state.viewerPeople;
    const showPill = Boolean(state.viewerFromSearch || photoPeople.length > 0);
    const pillWrap = document.getElementById("viewerSearchPillWrap");
    if (pillWrap) {
      pillWrap.classList.toggle("hidden", !showPill);
    }
    if (showPill) {
      syncInteractivePill(
        document.getElementById("viewerKeywordText"),
        document.getElementById("viewerAvatars"),
        state.viewerFromSearch
          ? (state.viewerKeyword || state.viewerSourceLabel)
          : (photoPeople.length ? photoPeople.map(formatPersonName).slice(0, 2).join(" · ") : state.viewerSourceLabel),
        pillPeople
      );
    }

    const peopleRow = document.getElementById("viewerPeopleRow");
    if (peopleRow) {
      peopleRow.innerHTML = "";
      peopleRow.classList.toggle("hidden", photoPeople.length === 0);
      photoPeople.forEach((per) => {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = "viewer-person-chip";
        if (per.cover_face_id != null || per.cover_photo_id != null) {
          const av = document.createElement("img");
          av.alt = formatPersonName(per);
          setPersonAvatarImg(av, per);
          chip.appendChild(av);
        }
        const sp = document.createElement("span");
        sp.textContent = formatPersonName(per) + (per.is_self ? (state.lang === "zh" ? " (我)" : " (Me)") : "");
        chip.appendChild(sp);
        chip.onclick = () => {
          closeDetailInfoSheet();
          closeViewer();
          openPersonPhotos(per);
        };
        peopleRow.appendChild(chip);
      });
    }

    // Highlight the collection button when this photo already belongs to one
    const inCollection = state.archives.some((a) => (a.photoIds || []).includes(p.id));
    const archiveBtn = document.getElementById("viewerArchiveBtn");
    const archiveLabel = document.getElementById("viewerArchiveLabel");
    archiveBtn.classList.toggle("is-archived", inCollection);
    if (archiveLabel) {
      archiveLabel.textContent = inCollection
        ? (state.lang === "zh" ? "已在合集" : "In collection")
        : (state.lang === "zh" ? "加入合集" : "Add to");
    }
    archiveBtn.setAttribute("aria-label", state.lang === "zh" ? "加入合集" : "Add to collection");

    syncFilmstripActiveClass();
    if (scrollStrip) {
      requestAnimationFrame(() => centerFilmstripOnIndex(state.viewerIndex, false));
    }

    // Sync bottom 4-button favorite state + detail info sheet fields
    const bottomFavBtn = document.getElementById("viewerBottomFavBtn");
    const bottomFavIcon = document.getElementById("viewerBottomFavIcon");
    const bottomFavLabel = document.getElementById("viewerBottomFavLabel");
    if (bottomFavBtn) bottomFavBtn.classList.toggle("is-fav", Boolean(p.is_favorite));
    if (bottomFavIcon) bottomFavIcon.textContent = p.is_favorite ? "♥" : "♡";
    if (bottomFavLabel) {
      bottomFavLabel.textContent = p.is_favorite
        ? (state.lang === "zh" ? "已收藏" : "Saved")
        : I18N[state.lang].fav_short;
    }

    const favBtn = document.getElementById("viewerFavBtn");
    favBtn.textContent = p.is_favorite
      ? (state.lang === "zh" ? "♥ 已收藏" : "♥ Favorited")
      : (state.lang === "zh" ? "♡ 收藏" : "♡ Favorite");
    favBtn.classList.toggle("active", Boolean(p.is_favorite));

    document.querySelectorAll("#viewerStars .star-btn").forEach((b) => {
      b.classList.toggle("on", Number(b.dataset.star) <= Number(p.rating || 0));
    });

    const rejBtn = document.getElementById("viewerRejectBtn");
    rejBtn.classList.toggle("danger", Boolean(p.rejected));
    rejBtn.textContent = p.rejected
      ? (state.lang === "zh" ? "取消待清理" : "Unflag")
      : (state.lang === "zh" ? "待清理" : "Flag");

    const pal = document.getElementById("viewerPalette");
    pal.innerHTML = "";
    (p.palette || []).slice(0, 5).forEach((hex) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "viewer-swatch";
      btn.style.background = hex;
      btn.setAttribute("aria-label", hex);
      btn.onclick = () => {
        closeDetailInfoSheet();
        closeViewer();
        openCollectionGrid({
          type: "color",
          color: hex,
          title: state.lang === "zh" ? "相似颜色" : "Similar color",
        });
      };
      pal.appendChild(btn);
    });

    document.getElementById("viewerFileName").textContent = p.filename || "—";
    document.getElementById("viewerDateFull").textContent = p.taken_at || "—";
    document.getElementById("viewerAlbumLoc").textContent = getPhotoLocationLabel(p);
    document.getElementById("viewerGear").textContent = [p.camera, p.lens].filter(Boolean).join(" · ") || "—";
    document.getElementById("viewerExposure").textContent = p.exposure || "—";
    document.getElementById("viewerDimensions").textContent =
      p.width && p.height ? `${p.width} × ${p.height} · ${fmtBytes(p.size_bytes)}` : fmtBytes(p.size_bytes);
    const gpsRow = document.getElementById("viewerGpsRow");
    const gpsLine = document.getElementById("viewerGpsLine");
    if (gpsRow && gpsLine) {
      const hasGps = p.lat != null && p.lon != null && Number.isFinite(Number(p.lat)) && Number.isFinite(Number(p.lon));
      gpsRow.classList.toggle("hidden", !hasGps);
      if (hasGps) gpsLine.textContent = `${Number(p.lat).toFixed(4)}, ${Number(p.lon).toFixed(4)}`;
    }
  }

  // Top-right button: add the CURRENT photo to a collection (not the whole list).
  function openCollectionPicker(ids) {
    const targetIds = (ids || []).filter((id) => id != null);
    if (!targetIds.length) return;
    state.collectionTargetIds = targetIds;
    renderCollectionPicker();
    document.getElementById("collectionNameInput").value = "";
    document.getElementById("collectionModal").classList.remove("hidden");
    syncLayerAccessibility(document.getElementById("collectionNameInput"));
  }

  function closeCollectionPicker() {
    state.collectionTargetIds = [];
    document.getElementById("collectionModal").classList.add("hidden");
    syncLayerAccessibility();
  }

  function renderCollectionPicker() {
    const list = document.getElementById("collectionList");
    list.innerHTML = "";
    const ids = state.collectionTargetIds;
    if (!state.collections.length) {
      const empty = document.createElement("p");
      empty.className = "card-sub";
      empty.textContent = state.lang === "zh" ? "还没有合集，在下方输入名称新建。" : "No collections yet. Create one below.";
      list.appendChild(empty);
      return;
    }
    state.collections.forEach((coll) => {
      const members = coll.photo_ids || [];
      const allIn = ids.length > 0 && ids.every((id) => members.includes(id));
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `collection-item${allIn ? " is-member" : ""}`;
      btn.setAttribute("role", "listitem");
      const name = document.createElement("span");
      name.textContent = coll.title || (state.lang === "zh" ? "未命名合集" : "Untitled");
      const meta = document.createElement("span");
      meta.className = "mono muted";
      meta.textContent = `${allIn ? "✓ " : ""}${coll.photo_count ?? members.length}`;
      btn.append(name, meta);
      btn.onclick = () => toggleCollectionMembership(coll.id);
      list.appendChild(btn);
    });
  }

  async function toggleCollectionMembership(collectionId) {
    const coll = state.collections.find((c) => c.id === collectionId);
    if (!coll) return;
    const ids = state.collectionTargetIds.slice();
    if (!ids.length) return;
    const members = coll.photo_ids || [];
    const allIn = ids.every((id) => members.includes(id));
    const addIds = allIn ? [] : ids.filter((id) => !members.includes(id));
    const removeIds = allIn ? ids : [];
    try {
      await bridgeCall("update_collection_photos", "POST", `/api/collections/${collectionId}/photos`, {
        collection_id: collectionId,
        add_ids: addIds,
        remove_ids: removeIds,
      });
      await refreshCollections();
      renderCollectionPicker();
      if (state.collectionGrid.open && state.collectionGrid.type === "collection" && state.collectionGrid.id === collectionId) {
        reloadCollectionGrid().catch(() => {});
      }
      if (state.multiSelect.active) exitMultiSelect();
      showToast(
        allIn
          ? (state.lang === "zh" ? `已从「${coll.title}」移出` : `Removed from "${coll.title}"`)
          : (state.lang === "zh" ? `已加入「${coll.title}」` : `Added to "${coll.title}"`),
        {
          actionLabel: I18N[state.lang].undo,
          onAction: async () => {
            try {
              await bridgeCall("update_collection_photos", "POST", `/api/collections/${collectionId}/photos`, {
                collection_id: collectionId,
                add_ids: removeIds,
                remove_ids: addIds,
              });
              await refreshCollections();
              if (state.collectionGrid.open && state.collectionGrid.type === "collection" && state.collectionGrid.id === collectionId) {
                reloadCollectionGrid().catch(() => {});
              }
            } catch (err) {
              showToast(errorText(err));
            }
          },
          duration: 4500,
        }
      );
    } catch (err) {
      showToast(errorText(err));
    }
  }

  async function createCollectionFromPicker() {
    const input = document.getElementById("collectionNameInput");
    const title = input.value.trim();
    if (!title) {
      input.focus();
      return;
    }
    const ids = state.collectionTargetIds.slice();
    try {
      const created = await bridgeCall("create_collection", "POST", "/api/collections", {
        title,
        photo_ids: ids,
      });
      input.value = "";
      await refreshCollections();
      renderCollectionPicker();
      if (state.multiSelect.active && ids.length) exitMultiSelect();
      if (!ids.length) closeCollectionPicker();
      showToast(state.lang === "zh" ? `已新建合集「${created.title}」` : `Created "${created.title}"`);
    } catch (err) {
      showToast(errorText(err));
    }
  }

  function openDetailInfoSheet() {
    state.viewerInfoOpen = true;
    document.getElementById("viewerInfoBackdrop").classList.remove("hidden");
    syncLayerAccessibility(document.getElementById("viewerInfoCloseBtn"));
  }

  function closeDetailInfoSheet() {
    state.viewerInfoOpen = false;
    document.getElementById("viewerInfoBackdrop").classList.add("hidden");
    syncLayerAccessibility(document.getElementById("viewerInfoBtn"));
  }

  async function mutateCurrentPhoto(patch) {
    const p = state.viewerPhotosList[state.viewerIndex];
    if (!p) return;
    const revision = state.accessRevision;
    try {
      await bridgeCall("update_cull", "POST", `/api/cull/${p.id}`, {
        photo_id: p.id,
        ...patch,
      });
    } catch (err) {
      showToast(errorText(err));
      return;
    }
    if (revision !== state.accessRevision) return;
    const mainPhoto = state.photos.find((item) => item.id === p.id);
    for (const target of new Set([p, mainPhoto])) {
      if (!target) continue;
      if (patch.rating !== undefined) target.rating = patch.rating;
      if (patch.rejected !== undefined) target.rejected = patch.rejected;
      if (patch.favorite !== undefined) target.is_favorite = patch.favorite;
    }
    renderDetailCurrent(false);
    updateGalleryTile(p);
    if (mainPhoto) updateGalleryTile(mainPhoto);
    refreshStatus().catch(() => {});
    if (state.activeTab === "tabCleanup" || state.cleanupOpen) refreshCleanup().catch(() => {});
  }

  // ==================== SCREEN 5: 人物 ORBITAL RELATIONSHIP CANVAS + FULL GRID ====================
  // Exact Figma concentric geometry: center 主角 + 3 orbits + 4 corner 孤岛人物
  const ORBIT_SLOTS = [
    { x: 50, y: 50, size: 72, role: "center" },     // 主角
    { x: 64, y: 41, size: 54, role: "orbit1" },     // 第一层轨道
    { x: 72, y: 44, size: 32, role: "orbit1" },
    { x: 74, y: 65, size: 58, role: "orbit2" },     // 第二层轨道
    { x: 84, y: 64, size: 30, role: "orbit2" },
    { x: 67, y: 70, size: 32, role: "orbit2" },
    { x: 46, y: 20, size: 66, role: "orbit3" },     // 第三层轨道
    { x: 14, y: 12, size: 54, role: "island" },     // 孤岛人物 (top-left)
    { x: 86, y: 9, size: 50, role: "island" },      // 孤岛人物 (top-right)
    { x: 18, y: 88, size: 48, role: "island" },     // 孤岛人物 (bottom-left)
    { x: 90, y: 88, size: 46, role: "island" },     // 孤岛人物 (bottom-right)
  ];

  function renderPrivacyFaceCount() {
    const el = document.getElementById("privacyFaceCount");
    const btn = document.getElementById("clearFaceDataBtn");
    const count = state.people.length;
    if (el) {
      el.textContent = !canRead()
        ? (state.lang === "zh" ? "本机独立存储" : "Stored on device")
        : count > 0
          ? (state.lang === "zh" ? `当前已识别 ${count} 位人物` : `${pluralPeople(count)} grouped`)
          : (state.lang === "zh" ? "暂无人脸分组" : "No people grouped");
    }
    if (btn) {
      btn.disabled = state.clearingFaceData;
    }
  }

  async function openPersonPhotos(person) {
    if (!person) return;
    await openCollectionGrid({
      type: "person",
      id: person.id,
      person,
      title: formatPersonName(person),
    });
  }

  function renderPeopleOrbit() {
    const container = document.getElementById("peopleOrbitNodes");
    const emptyNote = document.getElementById("peopleEmpty");
    const emptyText = document.getElementById("peopleEmptyText");
    const sub = document.getElementById("peopleSubtitle");
    const gestureHint = document.getElementById("peopleGestureHint");
    const allSection = document.getElementById("peopleAllSection");
    const allBadge = document.getElementById("peopleAllBadge");
    const allGrid = document.getElementById("peopleAllGrid");
    const allActions = document.getElementById("peopleAllActions");
    const showMoreBtn = document.getElementById("peopleShowMoreBtn");

    container.innerHTML = "";
    if (allGrid) allGrid.innerHTML = "";
    renderPrivacyFaceCount();

    if (!state.people.length) {
      if (gestureHint) gestureHint.classList.add("hidden");
      if (allSection) allSection.classList.add("hidden");
      if (allActions) allActions.classList.add("hidden");

      const hiddenBar = document.getElementById("peopleHiddenBar");
      const hiddenBtn = document.getElementById("openHiddenPeopleBtn");
      const hCount = Number((state.status && state.status.hidden_people_count) || 0);
      if (hiddenBar && hiddenBtn) {
        hiddenBar.classList.toggle("hidden", hCount === 0);
        hiddenBtn.textContent = state.lang === "zh"
          ? `已隐藏 ${hCount} 位人物 · 管理`
          : `${pluralPeople(hCount)} hidden · Manage`;
      }

      const emptyActionBtn = document.getElementById("peopleEmptyActionBtn");
      if (emptyActionBtn) emptyActionBtn.classList.add("hidden");

      const recDisabled = Boolean(state.status && state.status.face_recognition_enabled === false);
      const prog = state.scanProgress;
      const facePackInstalled =
        !nativeGallery ||
        Boolean(
          state.status &&
            (state.status.packs || []).some((pk) => pk.id === "mobile_face" && pk.installed)
        );

      if (recDisabled) {
        sub.textContent = "";
        if (emptyText) {
          emptyText.textContent = state.lang === "zh"
            ? "人物识别已关闭"
            : "People recognition is off";
        }
        if (emptyActionBtn) {
          emptyActionBtn.classList.remove("hidden");
          emptyActionBtn.textContent = I18N[state.lang].enable_people_recognition;
        }
      } else if (prog && prog.running && prog.phase === "clustering") {
        sub.textContent = state.lang === "zh" ? "聚类中…" : "Grouping…";
        if (emptyText) {
          emptyText.textContent =
            state.lang === "zh"
              ? "正在聚类人物分组，请稍候…"
              : "Grouping detected faces, please wait…";
        }
      } else if (prog && prog.running) {
        sub.textContent = state.lang === "zh" ? "识别中…" : "Scanning…";
        if (emptyText) {
          emptyText.textContent =
            state.lang === "zh"
              ? "正在扫描相册并识别人脸，完成后将自动生成人物分组…"
              : "Scanning gallery and detecting faces; people groups will appear when ready…";
        }
      } else if (nativeGallery && state.status && !facePackInstalled) {
        sub.textContent = "";
        if (emptyText) {
          emptyText.textContent =
            state.lang === "zh"
              ? "在「设置」下载人物识别包后，可自动按人物分组照片"
              : "Download the People pack in Settings to group photos by person";
        }
      } else {
        sub.textContent = "";
        if (emptyText) emptyText.textContent = I18N[state.lang].people_empty_hint;
      }

      emptyNote.classList.remove("hidden");
      // Render calm orbital placeholder circles
      ORBIT_SLOTS.forEach((slot) => {
        const node = document.createElement("div");
        node.className = "orbit-node is-placeholder";
        node.style.left = `${slot.x}%`;
        node.style.top = `${slot.y}%`;
        node.style.width = `${slot.size}px`;
        node.style.height = `${slot.size}px`;
        node.setAttribute("aria-hidden", "true");
        container.appendChild(node);
      });
      return;
    }

    emptyNote.classList.add("hidden");
    const hiddenBar = document.getElementById("peopleHiddenBar");
    const hiddenBtn = document.getElementById("openHiddenPeopleBtn");
    const hCount = Number((state.status && state.status.hidden_people_count) || 0);
    if (hiddenBar && hiddenBtn) {
      hiddenBar.classList.toggle("hidden", hCount === 0);
      hiddenBtn.textContent = state.lang === "zh"
        ? `已隐藏 ${hCount} 位人物 · 管理`
        : `${pluralPeople(hCount)} hidden · Manage`;
    }
    const sorted = state.people
      .slice()
      .sort((a, b) => Number(b.photo_count || 0) - Number(a.photo_count || 0));

    sub.textContent =
      sorted.length > ORBIT_SLOTS.length
        ? (state.lang === "zh"
            ? `${pluralPeople(sorted.length)} · 向下看全部`
            : `${pluralPeople(sorted.length)} · scroll for all`)
        : pluralPeople(sorted.length);

    if (gestureHint) gestureHint.classList.remove("hidden");

    const canvas = document.getElementById("peopleOrbitCanvas");
    const ringsHost = document.getElementById("peopleOrbitRings");
    if (ringsHost) {
      ringsHost.innerHTML = "";
      [
        { size: 170, dashed: false, seed: 1 },
        { size: 282, dashed: true, seed: 2 },
        { size: 392, dashed: false, seed: 3 },
      ].forEach((spec) => {
        const ring = document.createElement("div");
        ring.className = "orbit-ring-sketch";
        ring.style.width = `${spec.size}px`;
        ring.style.height = `${spec.size}px`;
        ring.innerHTML = createHandDrawnOrbitSvg(spec.size, { dashed: spec.dashed, seed: spec.seed });
        ringsHost.appendChild(ring);
      });
    }

    // Build Keplerian galaxy centered on self person (or top person)
    const selfPerson = sorted.find((p) => p.is_self) || sorted[0];
    const others = sorted.filter((p) => p.id !== selfPerson.id);
    const orbitItems = [];
    const placedIds = new Set([selfPerson.id]);

    orbitItems.push({ person: selfPerson, kind: "sun", size: 70 });
    const ringSpecs = [
      { r: 85, size: 50, period: 36, angleOffset: -0.55 },
      { r: 141, size: 48, period: 54, angleOffset: 1.0 },
      { r: 141, size: 44, period: 54, angleOffset: 3.4 },
      { r: 196, size: 46, period: 76, angleOffset: -2.2 },
      { r: 196, size: 44, period: 76, angleOffset: 0.25 },
      { r: 196, size: 42, period: 76, angleOffset: 2.35 },
    ];
    const planets = [];
    others.slice(0, ringSpecs.length).forEach((person, idx) => {
      const sp = ringSpecs[idx];
      const item = { person, kind: "planet", size: sp.size, radius: sp.r, startAngle: sp.angleOffset, period: sp.period };
      orbitItems.push(item);
      planets.push(item);
      placedIds.add(person.id);
    });
    // Attach real co-occurring friends not already placed as satellites around their parent planet
    let satCount = 0;
    planets.forEach((pl) => {
      const coIds = Array.isArray(pl.person.co_occurring_ids) ? pl.person.co_occurring_ids : [];
      coIds.forEach((cid) => {
        if (satCount >= 4 || placedIds.has(cid)) return;
        const satPerson = sorted.find((p) => p.id === cid);
        if (!satPerson) return;
        orbitItems.push({
          person: satPerson,
          kind: "satellite",
          parentId: pl.person.id,
          size: 30,
          radius: pl.size / 2 + 24,
          startAngle: satCount * 1.9 + 0.4,
          period: 15,
        });
        placedIds.add(satPerson.id);
        satCount += 1;
      });
    });

    const nodeEntries = [];
    let orbitHoverCount = 0;
    orbitItems.forEach((it) => {
      const label = formatPersonName(it.person);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `orbit-node${it.kind === "sun" && it.person.is_self ? " is-self" : ""}${it.kind === "satellite" ? " is-satellite" : ""}`;
      btn.style.width = `${it.size}px`;
      btn.style.height = `${it.size}px`;
      btn.setAttribute("aria-label", `${label}, ${pluralPhotos(it.person.photo_count)}`);

      const wrap = document.createElement("span");
      wrap.className = "orbit-node-img-wrap";
      if (it.person.cover_face_id != null || it.person.cover_photo_id != null) {
        const img = document.createElement("img");
        img.alt = label;
        setPersonAvatarImg(img, it.person);
        wrap.appendChild(img);
      }
      btn.appendChild(wrap);

      if (it.kind === "sun" && it.person.is_self) {
        const badge = document.createElement("span");
        badge.className = "orbit-self-badge";
        badge.textContent = state.lang === "zh" ? "我" : "Me";
        btn.appendChild(badge);
      }
      if (it.size >= 44) {
        const labelEl = document.createElement("span");
        labelEl.className = "orbit-node-label";
        labelEl.textContent = label;
        btn.appendChild(labelEl);
      }

      btn.addEventListener("pointerenter", () => { orbitHoverCount += 1; });
      btn.addEventListener("pointerleave", () => { orbitHoverCount = Math.max(0, orbitHoverCount - 1); });
      attachLongPress(btn, {
        onLongPress: () => openRenameModal(it.person),
        onTap: () => openPersonPhotos(it.person),
        delay: 420,
      });

      nodeEntries.push({ item: it, el: btn });
      container.appendChild(btn);
    });

    if (window.__aperdexOrbitCleanup) {
      window.__aperdexOrbitCleanup();
      window.__aperdexOrbitCleanup = null;
    }
    if (canvas && nodeEntries.length > 0) {
      let elapsed = 0;
      let manualOffset = 0;
      let speedScale = 1;
      let lastTs = null;
      let rafId = 0;
      let dragId = null;
      let lastAng = 0;
      const TWO_PI = Math.PI * 2;
      const place = () => {
        const cw = canvas.clientWidth || 390;
        const ch = canvas.clientHeight || 420;
        const cx = cw / 2;
        const cy = ch / 2;
        const maxScale = Math.min(1, (cw - 32) / 420);
        const centers = new Map();
        nodeEntries.forEach(({ item, el }) => {
          if (item.kind === "sun") {
            el.style.left = `${cx}px`;
            el.style.top = `${cy}px`;
            centers.set(item.person.id, { x: cx, y: cy });
          } else if (item.kind === "planet") {
            const ang = item.startAngle + elapsed * (TWO_PI / item.period) + manualOffset * (36 / item.period);
            const r = item.radius * maxScale;
            const px = cx + Math.cos(ang) * r;
            const py = cy + Math.sin(ang) * r;
            el.style.left = `${px}px`;
            el.style.top = `${py}px`;
            centers.set(item.person.id, { x: px, y: py });
          }
        });
        nodeEntries.forEach(({ item, el }) => {
          if (item.kind !== "satellite") return;
          const parent = centers.get(item.parentId) || { x: cx, y: cy };
          const ang = item.startAngle + elapsed * (TWO_PI / item.period) + manualOffset * 1.5;
          const r = item.radius * maxScale;
          el.style.left = `${parent.x + Math.cos(ang) * r}px`;
          el.style.top = `${parent.y + Math.sin(ang) * r}px`;
        });
      };
      const angAt = (x, y) => {
        const rect = canvas.getBoundingClientRect();
        return Math.atan2(y - (rect.top + rect.height / 2), x - (rect.left + rect.width / 2));
      };
      const onDown = (ev) => {
        if (ev.target.closest("button")) return;
        dragId = ev.pointerId;
        lastAng = angAt(ev.clientX, ev.clientY);
        canvas.classList.add("is-dragging");
        try { canvas.setPointerCapture(dragId); } catch (_) {}
      };
      const onMove = (ev) => {
        if (dragId !== ev.pointerId) return;
        const nextAng = angAt(ev.clientX, ev.clientY);
        let d = nextAng - lastAng;
        if (d > Math.PI) d -= TWO_PI;
        if (d < -Math.PI) d += TWO_PI;
        lastAng = nextAng;
        manualOffset += d;
        place();
      };
      const onUp = (ev) => {
        if (dragId !== ev.pointerId) return;
        dragId = null;
        canvas.classList.remove("is-dragging");
      };
      canvas.addEventListener("pointerdown", onDown);
      canvas.addEventListener("pointermove", onMove);
      canvas.addEventListener("pointerup", onUp);
      canvas.addEventListener("pointercancel", onUp);
      if (ringsHost) {
        const cw = canvas.clientWidth || 390;
        const scale = Math.min(1, (cw - 32) / 420);
        ringsHost.style.transform = scale < 0.99 ? `scale(${scale.toFixed(3)})` : "";
      }
      place();
      const reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const tick = (ts) => {
        const shouldPause =
          state.activeTab !== "tabPeople" ||
          state.searchOpen ||
          state.triageOpen ||
          state.viewerOpen ||
          state.settingsOpen ||
          state.collectionGrid.open ||
          orbitHoverCount > 0 ||
          dragId !== null;
        if (lastTs === null) lastTs = ts;
        const dt = Math.min(0.05, Math.max(0, (ts - lastTs) / 1000));
        lastTs = ts;
        const target = shouldPause ? 0 : 1;
        speedScale += (target - speedScale) * Math.min(1, dt * 8);
        if (speedScale > 0.01) {
          elapsed += dt * speedScale;
          place();
        }
        rafId = requestAnimationFrame(tick);
      };
      if (!reduceMotion) rafId = requestAnimationFrame(tick);
      window.__aperdexOrbitCleanup = () => {
        if (rafId) cancelAnimationFrame(rafId);
        canvas.removeEventListener("pointerdown", onDown);
        canvas.removeEventListener("pointermove", onMove);
        canvas.removeEventListener("pointerup", onUp);
        canvas.removeEventListener("pointercancel", onUp);
      };
    }

    // Render complete browsable directory of all detected people below the orbital view
    if (allSection && allGrid) {
      allSection.classList.remove("hidden");
      if (allBadge) allBadge.textContent = pluralPeople(sorted.length);
      const limit = Math.max(60, Number(state.peopleVisibleLimit) || 60);
      const visiblePeople = sorted.slice(0, limit);
      const frag = document.createDocumentFragment();
      visiblePeople.forEach((person) => {
        const label = formatPersonName(person);
        const countStr = pluralPhotos(person.photo_count);
        const item = document.createElement("button");
        item.type = "button";
        item.className = "person-grid-item";
        item.setAttribute("role", "listitem");
        item.setAttribute("aria-label", `${label}, ${countStr}`);

        const avatar = document.createElement("span");
        avatar.className = "person-grid-avatar";
        if (person.cover_face_id != null || person.cover_photo_id != null) {
          const img = document.createElement("img");
          img.alt = label;
          img.loading = "lazy";
          setPersonAvatarImg(img, person);
          avatar.appendChild(img);
        } else {
          const fb = document.createElement("span");
          fb.className = "person-grid-fallback";
          fb.textContent = String(label || (state.lang === "zh" ? "人" : "P")).slice(0, 2);
          avatar.appendChild(fb);
        }
        item.appendChild(avatar);

        const nameEl = document.createElement("span");
        nameEl.className = "person-grid-name";
        nameEl.textContent = label;
        item.appendChild(nameEl);

        const countEl = document.createElement("span");
        countEl.className = "person-grid-count mono";
        countEl.textContent = countStr;
        item.appendChild(countEl);

        attachLongPress(item, {
          onLongPress: () => openRenameModal(person),
          onTap: () => openPersonPhotos(person),
          delay: 420,
        });
        frag.appendChild(item);
      });
      allGrid.appendChild(frag);

      const remaining = sorted.length - visiblePeople.length;
      if (allActions && showMoreBtn) {
        if (remaining > 0) {
          allActions.classList.remove("hidden");
          showMoreBtn.textContent =
            state.lang === "zh"
              ? `展开更多人物（剩余 ${remaining} 位）`
              : `Show more (${remaining} left)`;
          showMoreBtn.onclick = () => {
            state.peopleVisibleLimit = limit + 60;
            renderPeopleOrbit();
          };
        } else {
          allActions.classList.add("hidden");
        }
      }
    }
  }

  // ==================== SCREEN 6: 整理 (2x2 ARCHIVE UNITS + FULL-SCREEN CLEANUP + SETTINGS) ====================
  function openCleanupOverlay() {
    state.cleanupOpen = true;
    const drawer = document.getElementById("cleanupDrawer");
    drawer.classList.remove("hidden");
    const scrollBody = drawer.querySelector(".cleanup-scroll-body");
    if (scrollBody) scrollBody.scrollTop = 0;
    syncBottomNavVisibility();
    syncLayerAccessibility(document.getElementById("closeCleanupDrawerBtn"));
    refreshCleanup().catch(() => {});
  }

  function closeCleanupOverlay() {
    state.cleanupOpen = false;
    document.getElementById("cleanupDrawer").classList.add("hidden");
    syncBottomNavVisibility();
    syncLayerAccessibility();
  }

  function renderOrganizeGrid() {
    const userGrid = document.getElementById("userCollectionsGrid");
    const userCount = document.getElementById("myCollectionsCount");
    const userEmpty = document.getElementById("userCollectionsEmpty");
    const grid = document.getElementById("archiveGrid");
    const toolsGrid = document.getElementById("cleanupToolsGrid");
    if (!grid) return;

    // 1. My Collections (SQLite)
    if (userGrid) {
      userGrid.innerHTML = "";
      if (userCount) userCount.textContent = String(state.collections.length);
      if (userEmpty) userEmpty.classList.toggle("hidden", state.collections.length > 0);
      state.collections.forEach((coll) => {
        const item = {
          type: "collection",
          id: coll.id,
          title: coll.title,
          coverPhotoId: coll.cover_photo_id ?? null,
          countText: pluralPhotos(coll.photo_count || 0),
        };
        const onTap = () => openCollectionGrid({ type: "collection", id: coll.id, title: coll.title });
        const onLong = () => openCollectionMenu(coll);
        userGrid.appendChild(createArchiveUnitCard(item, onTap, onLong));
      });
    }

    // 2. Highlights & Source Albums
    grid.innerHTML = "";
    const favTotal = Number((state.status && state.status.total_favorites) || 0);
    const favCover = (state.status && state.status.favorite_cover_photo_id) ||
      (state.photos.find((p) => p.is_favorite)?.id ?? null);
    grid.appendChild(
      createArchiveUnitCard(
        {
          type: "favorites",
          title: state.lang === "zh" ? "收藏" : "Favorites",
          coverPhotoId: favCover,
          countText: pluralPhotos(favTotal),
        },
        () => openCollectionGrid({
          type: "favorites",
          title: state.lang === "zh" ? "收藏" : "Favorites",
        })
      )
    );

    const albums = ((state.status && state.status.albums) || []).filter((a) => a.count > 0);
    albums.slice(0, 11).forEach((alb) => {
      const display = formatSourceAlbumName(alb.name);
      grid.appendChild(
        createArchiveUnitCard(
          {
            type: "album",
            title: display,
            coverPhotoId: alb.cover_photo_id ?? null,
            countText: pluralPhotos(alb.count),
          },
          () => openCollectionGrid({
            type: "album",
            album: alb.name,
            title: display,
          })
        )
      );
    });

    // 3. Cleanup Tools
    if (toolsGrid) {
      toolsGrid.innerHTML = "";
      const burstCover = state.similarGroups.length && state.similarGroups[0].photos && state.similarGroups[0].photos[0]
        ? state.similarGroups[0].photos[0].id
        : null;
      toolsGrid.appendChild(
        createArchiveUnitCard(
          {
            type: "bursts",
            title: state.lang === "zh" ? "相似连拍" : "Similar Bursts",
            coverPhotoId: burstCover,
            countText: pluralGroups(state.similarGroups.length),
          },
          () => openCleanupOverlay()
        )
      );

      toolsGrid.appendChild(
        createArchiveUnitCard(
          {
            type: "quick-triage",
            title: state.lang === "zh" ? "快速整理" : "Quick Sort",
            coverPhotoId: state.photos.length ? state.photos[0].id : null,
            countText: pluralPhotos(state.photos.length),
          },
          () => openQuickTriageFromPhotos(state.photos, 0)
        )
      );

      const rejSummary = (state.status && state.status.rejected_summary) || {};
      const rejCount = rejSummary.count || 0;
      const rejIds = rejSummary.photo_ids || [];
      toolsGrid.appendChild(
        createArchiveUnitCard(
          {
            type: "rejected",
            title: state.lang === "zh" ? "待删除" : "To Delete",
            coverPhotoId: rejIds.length ? rejIds[0] : null,
            countText: pluralPhotos(rejCount),
          },
          () => openCollectionGrid({
            type: "rejected",
            title: state.lang === "zh" ? "待删除" : "To Delete",
          })
        )
      );

      const delCount = Number((state.status && state.status.deleted_assets_count) || 0);
      if (delCount > 0) {
        toolsGrid.appendChild(
          createArchiveUnitCard(
            {
              type: "removed",
              title: state.lang === "zh" ? "已移除照片" : "Removed",
              coverPhotoId: null,
              countText: pluralPhotos(delCount),
            },
            () => triggerRestoreRemoved()
          )
        );
      }
    }
  }

  // ==================== ACTION SHEET & PERSON MERGE ====================
  function openActionSheet(title, items) {
    state.actionSheetOpen = true;
    document.getElementById("actionSheetTitle").textContent = title;
    const list = document.getElementById("actionSheetList");
    list.innerHTML = "";
    items.forEach((it) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `action-sheet-item${it.danger ? " danger" : ""}`;
      btn.setAttribute("role", "listitem");
      const label = document.createElement("span");
      label.textContent = it.label;
      btn.appendChild(label);
      if (it.meta) {
        const meta = document.createElement("span");
        meta.className = "mono muted";
        meta.textContent = it.meta;
        btn.appendChild(meta);
      }
      btn.onclick = () => {
        closeActionSheet();
        it.onClick();
      };
      list.appendChild(btn);
    });
    document.getElementById("actionSheetModal").classList.remove("hidden");
    syncLayerAccessibility(document.getElementById("actionSheetCancelBtn"));
  }

  function closeActionSheet() {
    state.actionSheetOpen = false;
    document.getElementById("actionSheetModal").classList.add("hidden");
    syncLayerAccessibility();
  }

  function openCollectionMenu(coll) {
    if (!coll) return;
    openActionSheet(coll.title, [
      {
        label: state.lang === "zh" ? "重命名合集" : "Rename collection",
        onClick: () => openRenameCollectionModal(coll),
      },
      {
        label: state.lang === "zh" ? "更换封面" : "Change cover",
        onClick: async () => {
          await openCollectionGrid({
            type: "collection",
            id: coll.id,
            title: state.lang === "zh" ? "点选一张作为封面" : "Pick a cover photo",
            pickCoverMode: true,
          });
        },
      },
      {
        label: state.lang === "zh" ? "删除合集" : "Delete collection",
        danger: true,
        onClick: async () => {
          const ok = await confirmDialog({
            title: state.lang === "zh" ? `删除合集「${coll.title}」？` : `Delete collection "${coll.title}"?`,
            note: state.lang === "zh" ? "只删除合集本身，照片不会被删除。" : "Only the collection is deleted. Photos are kept.",
            ok: state.lang === "zh" ? "删除合集" : "Delete",
          });
          if (!ok) return;
          try {
            await bridgeCall("delete_collection", "POST", `/api/collections/${coll.id}/delete`, {
              collection_id: coll.id,
            });
            if (state.collectionGrid.open && state.collectionGrid.type === "collection" && state.collectionGrid.id === coll.id) {
              closeCollectionGrid();
            }
            await refreshCollections();
            showToast(state.lang === "zh" ? `已删除合集「${coll.title}」` : `Deleted "${coll.title}"`);
          } catch (err) {
            showToast(errorText(err));
          }
        },
      },
    ]);
  }

  async function openHiddenPeopleSheet() {
    try {
      const hidden = await bridgeCall("list_hidden_people", "GET", "/api/people/hidden");
      state.hiddenPeople = Array.isArray(hidden) ? hidden : [];
      if (!state.hiddenPeople.length) {
        showToast(state.lang === "zh" ? "没有已隐藏的人物" : "No hidden people");
        return;
      }
      openActionSheet(
        state.lang === "zh" ? "已隐藏的人物" : "Hidden people",
        state.hiddenPeople.map((person) => ({
          label: formatPersonName(person),
          meta: `${pluralPhotos(person.photo_count)} · ${state.lang === "zh" ? "取消隐藏" : "Unhide"}`,
          onClick: async () => {
            try {
              await bridgeCall("set_person_hidden", "POST", `/api/people/${person.id}/hide`, {
                person_id: person.id,
                hidden: false,
              });
              await Promise.all([refreshPeople(), refreshStatus()]);
              showToast(state.lang === "zh" ? "已恢复显示人物" : "Person restored");
            } catch (err) {
              showToast(errorText(err));
            }
          },
        }))
      );
    } catch (err) {
      showToast(errorText(err));
    }
  }

  function openPersonMergeModal(sourcePerson) {
    const targets = state.people.filter((p) => p.id !== sourcePerson.id);
    if (!targets.length) {
      showToast(state.lang === "zh" ? "没有其他可合并的人物" : "No other people to merge into");
      return;
    }
    state.personMergeOpen = true;
    document.getElementById("personMergeTitle").textContent =
      state.lang === "zh"
        ? `将「${formatPersonName(sourcePerson)}」合并到…`
        : `Merge "${formatPersonName(sourcePerson)}" into…`;
    const list = document.getElementById("personMergeList");
    list.innerHTML = "";
    targets.forEach((target) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "person-merge-item";
      btn.setAttribute("role", "listitem");
      const left = document.createElement("span");
      left.className = "person-merge-left";
      const img = document.createElement("img");
      img.className = "person-merge-avatar";
      img.alt = formatPersonName(target);
      setPersonAvatarImg(img, target);
      const name = document.createElement("span");
      name.textContent = formatPersonName(target);
      left.append(img, name);
      const cnt = document.createElement("span");
      cnt.className = "mono muted";
      cnt.textContent = pluralPhotos(target.photo_count);
      btn.append(left, cnt);
      btn.onclick = async () => {
        closePersonMergeModal();
        try {
          const merged = await bridgeCall("merge_people", "POST", "/api/people/merge", {
            source_id: sourcePerson.id,
            target_id: target.id,
          });
          await Promise.all([refreshPeople(), refreshStatus()]);
          await openCollectionGrid({
            type: "person",
            id: merged.id,
            person: merged,
            title: formatPersonName(merged),
          });
          showToast(state.lang === "zh" ? "已合并人物" : "People merged");
        } catch (err) {
          showToast(errorText(err));
        }
      };
      list.appendChild(btn);
    });
    document.getElementById("personMergeModal").classList.remove("hidden");
    syncLayerAccessibility(document.getElementById("personMergeCancelBtn"));
  }

  function closePersonMergeModal() {
    state.personMergeOpen = false;
    document.getElementById("personMergeModal").classList.add("hidden");
    syncLayerAccessibility();
  }

  // ==================== UNIFIED COLLECTION GRID OVERLAY (A-02 / A-09) ====================
  async function openCollectionGrid(spec) {
    state.collectionGrid = {
      open: true,
      type: spec.type || "",
      id: spec.id ?? null,
      title: spec.title || "",
      subtitle: "",
      person: spec.person || null,
      album: spec.album || "",
      color: spec.color || "",
      photos: [],
      total: 0,
      hasMore: false,
      loading: true,
      pickCoverMode: Boolean(spec.pickCoverMode),
      scrollTop: 0,
    };
    const overlay = document.getElementById("collectionGridOverlay");
    overlay.classList.remove("hidden");
    const scroller = document.getElementById("collectionGridScroll");
    if (scroller) scroller.scrollTop = 0;
    syncBottomNavVisibility();
    renderCollectionGridView();
    syncLayerAccessibility(document.getElementById("collectionGridBackBtn"));
    await reloadCollectionGrid(false);
  }

  function closeCollectionGrid() {
    if (state.multiSelect.active && state.multiSelect.context === "collectionGrid") {
      exitMultiSelect();
    }
    state.collectionGrid.open = false;
    state.collectionGrid.pickCoverMode = false;
    document.getElementById("collectionGridOverlay").classList.add("hidden");
    syncBottomNavVisibility();
    syncLayerAccessibility();
  }

  async function reloadCollectionGrid(append = false) {
    const cg = state.collectionGrid;
    if (!cg.open) return;
    if (append && (!cg.hasMore || cg.loading)) return;
    const offset = append ? cg.photos.length : 0;
    cg.loading = true;
    renderCollectionGridView();
    try {
      let res;
      if (cg.type === "collection") {
        res = await bridgeCall(
          "collection_photos",
          "GET",
          `/api/collections/${cg.id}/photos?offset=${offset}&limit=120`,
          { collection_id: cg.id, offset, limit: 120 }
        );
      } else if (cg.type === "favorites") {
        res = await queryPhotosBackend({ favorites_only: true }, offset, 120);
      } else if (cg.type === "album") {
        res = await queryPhotosBackend({ album: cg.album }, offset, 120);
      } else if (cg.type === "person") {
        res = await queryPhotosBackend({ person_id: cg.id }, offset, 120);
      } else if (cg.type === "rejected") {
        res = await queryPhotosBackend({ cull: "rejected" }, offset, 120);
      } else if (cg.type === "color") {
        res = await queryPhotosBackend({ color: cg.color }, offset, 120);
      } else {
        res = { results: [], total_in_scope: 0, has_more: false };
      }
      if (!cg.open) return;
      const page = res.results || [];
      cg.photos = append ? cg.photos.concat(page) : page;
      cg.total = res.total_in_scope == null ? cg.photos.length : res.total_in_scope;
      cg.hasMore = Boolean(res.has_more && page.length);
    } catch (err) {
      showToast(errorText(err));
    } finally {
      cg.loading = false;
      if (cg.open) renderCollectionGridView();
    }
  }

  function renderCollectionGridView() {
    const cg = state.collectionGrid;
    const titleEl = document.getElementById("collectionGridTitle");
    const subEl = document.getElementById("collectionGridSubtitle");
    const menuBtn = document.getElementById("collectionGridMenuBtn");
    const selectBtn = document.getElementById("collectionGridSelectBtn");
    const hero = document.getElementById("personHomeHero");
    const rejBar = document.getElementById("rejectedActionsBar");
    const tilesEl = document.getElementById("collectionGridTiles");
    const moreBtn = document.getElementById("collectionGridMore");
    const emptyEl = document.getElementById("collectionGridEmpty");
    const emptyText = document.getElementById("collectionGridEmptyText");

    titleEl.textContent = cg.title || "";
    subEl.textContent = cg.pickCoverMode
      ? (state.lang === "zh" ? "点选一张作为封面" : "Tap a photo as cover")
      : (cg.total > 0 || !cg.loading ? pluralPhotos(cg.total) : "");
    menuBtn.classList.toggle("hidden", cg.type !== "collection" || cg.pickCoverMode);
    selectBtn.classList.toggle("hidden", cg.pickCoverMode || !cg.photos.length);

    const cgOverlay = document.getElementById("collectionGridOverlay");
    if (cg.type === "person" && cg.person) {
      hero.classList.remove("hidden");
      if (cgOverlay) cgOverlay.classList.add("hero-visible");
      const av = document.getElementById("personHomeAvatar");
      av.innerHTML = "";
      const img = document.createElement("img");
      img.alt = formatPersonName(cg.person);
      setPersonAvatarImg(img, cg.person);
      av.appendChild(img);
      document.getElementById("personHomeName").textContent = formatPersonName(cg.person);
      document.getElementById("personHomeMeta").textContent = pluralPhotos(cg.total || cg.person.photo_count || 0);
      const selfBtn = document.getElementById("personSetSelfBtn");
      if (selfBtn) {
        selfBtn.classList.toggle("active", Boolean(cg.person.is_self));
        selfBtn.textContent = cg.person.is_self
          ? (state.lang === "zh" ? "✓ 本人" : "✓ Me")
          : I18N[state.lang].person_self_btn;
      }
    } else {
      hero.classList.add("hidden");
      if (cgOverlay) cgOverlay.classList.remove("hero-visible");
    }

    rejBar.classList.toggle("hidden", cg.type !== "rejected" || !cg.photos.length);
    tilesEl.innerHTML = "";

    if (!cg.photos.length && !cg.loading) {
      emptyEl.classList.remove("hidden");
      emptyText.textContent = cg.type === "favorites"
        ? (state.lang === "zh" ? "还没有收藏的照片" : "No favorited photos yet")
        : cg.type === "rejected"
          ? (state.lang === "zh" ? "当前没有待删除的照片" : "No photos flagged for deletion")
          : (state.lang === "zh" ? "这里还没有照片" : "No photos here yet");
      moreBtn.classList.add("hidden");
      return;
    }
    emptyEl.classList.add("hidden");

    const frag = document.createDocumentFragment();
    cg.photos.forEach((p, idx) => {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "collection-tile";
      tile.dataset.pid = String(p.id);
      tile.setAttribute("role", "listitem");
      tile.setAttribute("aria-label", p.filename || `Photo ${p.id}`);
      const img = document.createElement("img");
      img.src = thumbUrl(p.id);
      img.alt = p.filename || "";
      img.loading = "lazy";
      attachFallback(img, p.id, false);
      tile.appendChild(img);
      if (p.is_favorite) {
        const fav = document.createElement("span");
        fav.className = "tile-fav";
        fav.textContent = "♥";
        tile.appendChild(fav);
      }
      const check = document.createElement("span");
      const msHere = state.multiSelect.active && state.multiSelect.context === "collectionGrid";
      check.className = `tile-select-check${msHere ? "" : " hidden"}`;
      const isSel = msHere && state.multiSelect.selectedIds.has(p.id);
      check.textContent = isSel ? "✓" : "";
      tile.classList.toggle("is-selected", isSel);
      tile.appendChild(check);

      attachLongPress(tile, {
        onLongPress: () => {
          if (!cg.pickCoverMode) enterMultiSelect("collectionGrid", p.id);
        },
        onTap: async () => {
          if (cg.pickCoverMode && cg.type === "collection") {
            try {
              await bridgeCall("set_collection_cover", "POST", `/api/collections/${cg.id}/cover`, {
                collection_id: cg.id,
                photo_id: p.id,
              });
              await refreshCollections();
              cg.pickCoverMode = false;
              const coll = state.collections.find((c) => c.id === cg.id);
              if (coll) cg.title = coll.title;
              renderCollectionGridView();
              showToast(state.lang === "zh" ? "已更新合集封面" : "Cover updated");
            } catch (err) {
              showToast(errorText(err));
            }
            return;
          }
          if (state.multiSelect.active && state.multiSelect.context === "collectionGrid") {
            toggleMultiSelectId(p.id);
            return;
          }
          openDetailViewer({
            photos: cg.photos,
            index: idx,
            keyword: "",
            people: cg.type === "person" && cg.person ? [cg.person] : [],
            sourceLabel: cg.title,
            archiveId: cg.type === "collection" ? cg.id : null,
            fromSearch: false,
          });
        },
        delay: 360,
      });
      frag.appendChild(tile);
    });
    tilesEl.appendChild(frag);
    moreBtn.classList.toggle("hidden", !cg.hasMore);
    moreBtn.disabled = cg.loading;
    moreBtn.textContent = state.lang === "zh"
      ? `加载更多（${cg.photos.length} / ${cg.total}）`
      : `Load more (${cg.photos.length} / ${cg.total})`;
  }

  // ==================== MULTI-SELECT + DRAG SELECT (A-04) ====================
  function getActiveMultiSelectContainer() {
    if (state.multiSelect.context === "collectionGrid") return document.getElementById("collectionGridTiles");
    if (state.multiSelect.context === "search") return document.getElementById("searchResultsGrid");
    return document.getElementById("photoGrid");
  }

  function getActiveMultiSelectIdsPool() {
    if (state.multiSelect.context === "collectionGrid") return state.collectionGrid.photos.map((p) => p.id);
    if (state.multiSelect.context === "search") return state.triagePhotos.map((p) => p.id);
    return state.photos.map((p) => p.id);
  }

  function enterMultiSelect(context, initialId = null) {
    state.multiSelect.active = true;
    state.multiSelect.context = context;
    state.multiSelect.selectedIds = new Set();
    if (initialId != null) state.multiSelect.selectedIds.add(Number(initialId));
    syncMultiSelectChrome();
    syncMultiSelectTileClasses();
  }

  function exitMultiSelect() {
    state.multiSelect.active = false;
    state.multiSelect.selectedIds.clear();
    state.multiSelect.dragging = false;
    state.multiSelect.lastHoverId = null;
    syncMultiSelectChrome();
    syncMultiSelectTileClasses();
  }

  function toggleMultiSelectId(id) {
    const num = Number(id);
    if (state.multiSelect.selectedIds.has(num)) {
      state.multiSelect.selectedIds.delete(num);
      if (state.multiSelect.selectedIds.size === 0) {
        exitMultiSelect();
        return;
      }
    } else {
      state.multiSelect.selectedIds.add(num);
    }
    syncMultiSelectChrome();
    syncMultiSelectTileClasses();
  }

  function syncMultiSelectTileClasses() {
    document.querySelectorAll(".photo-tile, .collection-tile, .result-tile").forEach((tile) => {
      const pid = Number(tile.dataset.pid);
      const inCtx =
        state.multiSelect.active &&
        ((state.multiSelect.context === "photos" && tile.classList.contains("photo-tile")) ||
          (state.multiSelect.context === "collectionGrid" && tile.classList.contains("collection-tile")) ||
          (state.multiSelect.context === "search" && tile.classList.contains("result-tile")));
      const isSel = inCtx && state.multiSelect.selectedIds.has(pid);
      tile.classList.toggle("is-selected", isSel);
      const chk = tile.querySelector(".tile-select-check");
      if (chk) {
        chk.classList.toggle("hidden", !inCtx);
        chk.textContent = isSel ? "✓" : "";
      }
    });
  }

  function syncMultiSelectChrome() {
    const active = state.multiSelect.active;
    const hdr = document.getElementById("multiSelectHeader");
    const bar = document.getElementById("multiSelectBar");
    const countEl = document.getElementById("msCountText");
    const ctxBtn = document.getElementById("msRemoveFromContextBtn");
    const ctxLabel = document.getElementById("msRemoveFromContextLabel");
    const count = state.multiSelect.selectedIds.size;

    if (hdr) hdr.classList.toggle("hidden", !active);
    if (bar) bar.classList.toggle("hidden", !active);
    if (countEl) {
      countEl.textContent = state.lang === "zh" ? `已选 ${count} 张` : `${count} selected`;
    }
    const disableActions = count === 0;
    ["msShareBtn", "msFavBtn", "msCollectBtn", "msDeleteBtn", "msRemoveFromContextBtn"].forEach((id) => {
      const b = document.getElementById(id);
      if (b) b.disabled = disableActions;
    });
    if (ctxBtn && ctxLabel) {
      const showCtx =
        active &&
        state.multiSelect.context === "collectionGrid" &&
        (state.collectionGrid.type === "collection" || state.collectionGrid.type === "person");
      ctxBtn.classList.toggle("hidden", !showCtx);
      if (showCtx) {
        ctxLabel.textContent = state.collectionGrid.type === "collection"
          ? (state.lang === "zh" ? "移出合集" : "Remove")
          : (state.lang === "zh" ? "移出此人" : "Unlink");
      }
    }
    syncBottomNavVisibility();
  }

  // ==================== SHARE & SAFE TRASH HELPERS (N-01 / N-02) ====================
  async function sharePhotosByIds(ids) {
    const list = (ids || []).filter((x) => x != null);
    if (!list.length) return;
    if (nativeGallery) {
      try {
        await window.__TAURI__.core.invoke("share_photos", {
          ids: list,
          title: state.lang === "zh" ? "分享照片" : "Share photos",
        });
        return;
      } catch (err) {
        showToast(errorText(err));
        return;
      }
    }
    if (navigator.share && list.length === 1) {
      const p = state.photos.find((x) => x.id === list[0]) || state.viewerPhotosList.find((x) => x.id === list[0]);
      try {
        await navigator.share({ title: (p && p.filename) || "Aperdex Photo", text: p ? getPhotoLocationLabel(p) : "" });
        return;
      } catch (_) {}
    }
    showToast(state.lang === "zh" ? `已准备分享 ${list.length} 张照片` : `Ready to share ${pluralPhotos(list.length)}`);
  }

  async function triggerRestoreRemoved() {
    const ok = await confirmDialog({
      title: state.lang === "zh" ? "恢复已移除的照片？" : "Restore removed photos?",
      note: state.lang === "zh"
        ? "之前从 Aperdex 移除、但仍在系统相册里的照片会在重新分析后回来。"
        : "Photos removed from Aperdex that still exist on the device will return after analysis.",
      ok: state.lang === "zh" ? "恢复" : "Restore",
      danger: false,
    });
    if (!ok) return;
    try {
      const res = await bridgeCall("restore_deleted_photos", "POST", "/api/photos/restore-deleted");
      const n = typeof res === "number" ? res : Number((res && (res.restored ?? res.count)) || 0);
      showToast(state.lang === "zh" ? `已恢复 ${n} 张，正在重新分析` : `Restored ${n}, analyzing…`);
      await refreshStatus();
      startIndex().catch((err) => showToast(errorText(err)));
    } catch (err) {
      showToast(errorText(err));
    }
  }

  function openSettingsSheet() {
    state.settingsOpen = true;
    document.getElementById("settingsBackdrop").classList.remove("hidden");
    syncBottomNavVisibility();
    syncLayerAccessibility(document.getElementById("closeSettingsBtn"));
    refreshStatus().catch(() => {});
  }

  function closeSettingsSheet() {
    state.settingsOpen = false;
    document.getElementById("settingsBackdrop").classList.add("hidden");
    syncBottomNavVisibility();
    syncLayerAccessibility(document.getElementById("openSettingsBtn"));
  }

  // ==================== CLEANUP & SAFE INDEX REMOVAL ====================
  function renderCleanupHeader() {
    const st = canRead() ? state.status : null;
    const rejCount = st && st.rejected_summary ? st.rejected_summary.count : 0;
    document.getElementById("reclaimTotalVal").textContent = pluralPhotos(rejCount);
    const purgeBtn = document.getElementById("purgeRejectedBtn");
    purgeBtn.textContent = I18N[state.lang].purge_rejected;
    purgeBtn.disabled = rejCount === 0;
    syncTriageBatchDeleteButton();
  }

  let removalIds = [];

  function confirmRemoval(ids) {
    if (!canRead() || !ids.length) return;
    removalIds = ids.slice();
    document.getElementById("removeTitle").textContent = state.lang === "zh"
      ? `从 Aperdex 索引移除 ${ids.length} 张照片？`
      : `Remove ${pluralPhotos(ids.length)} from the Aperdex index?`;
    const preview = document.getElementById("removePreviewGrid");
    if (preview) {
      const shown = ids.slice(0, 60);
      preview.innerHTML = shown.map((id) => `<img src="${thumbUrl(id)}" alt="" loading="lazy" />`).join("")
        + (ids.length > shown.length ? `<span class="remove-more">+${ids.length - shown.length}</span>` : "");
    }
    document.getElementById("removeModal").classList.remove("hidden");
    syncLayerAccessibility(document.getElementById("removeCancelBtn"));
  }

  function closeRemoval() {
    removalIds = [];
    const preview = document.getElementById("removePreviewGrid");
    if (preview) preview.innerHTML = "";
    document.getElementById("removeModal").classList.add("hidden");
    syncLayerAccessibility();
  }

  async function removeFromIndex() {
    if (!canRead() || !removalIds.length) return;
    const ids = removalIds.slice();
    const revision = state.accessRevision;
    closeRemoval();
    try {
      const result = await bridgeCall("delete_photos", "POST", "/api/photos/delete", {
        ids,
        remove_files: false,
        move_to_trash: Boolean(nativeGallery),
      });
      if (revision !== state.accessRevision) return;
      if (result && result.canceled) {
        showToast(state.lang === "zh" ? "已取消删除" : "Deletion canceled");
        return;
      }
      const deletedSet = new Set(ids);
      if (state.multiSelect.active) exitMultiSelect();
      if (state.viewerOpen) {
        const nextList = state.viewerPhotosList.filter((p) => !deletedSet.has(p.id));
        if (!nextList.length) {
          closeViewer();
        } else {
          state.viewerPhotosList = nextList;
          state.viewerIndex = Math.min(state.viewerIndex, nextList.length - 1);
          renderDetailFilmstrip();
          renderDetailCurrent(true);
        }
      }
      if (state.collectionGrid.open) {
        state.collectionGrid.photos = state.collectionGrid.photos.filter((p) => !deletedSet.has(p.id));
        state.collectionGrid.total = Math.max(0, state.collectionGrid.total - ids.length);
        renderCollectionGridView();
      }
      const msg = result && result.mode === "system_trash"
        ? (state.lang === "zh"
            ? `已移到回收站 ${result.deleted} 张，30 天内可在系统相册恢复`
            : `Moved ${pluralPhotos(result.deleted)} to Trash`)
        : (state.lang === "zh"
            ? `已移除 ${result.deleted} 张，重新分析也不会再出现`
            : `Removed ${pluralPhotos(result.deleted)}. They won't return on rescan.`);
      showToast(msg);
      await Promise.all([
        refreshStatus(),
        refreshCollections(),
        refreshCleanup(),
        refreshPhotos(),
        refreshTimeline(),
        refreshPeople(),
      ]);
    } catch (err) {
      showToast(errorText(err));
    }
  }

  function renderSimilarGroups() {
    const list = document.getElementById("similarList");
    const empty = document.getElementById("similarEmpty");
    document.getElementById("similarCountBadge").textContent = pluralGroups(state.similarGroups.length);
    list.innerHTML = "";

    if (!state.similarGroups.length) {
      empty.querySelector("p").textContent = canRead()
        ? I18N[state.lang].similar_empty
        : (state.lang === "zh" ? "请先在照片页授权访问相册" : "Grant gallery access on Photos first");
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    const bestTagLabel = state.lang === "zh" ? "推荐" : "Best";

    state.similarGroups.forEach((g) => {
      const card = document.createElement("article");
      card.className = "sim-card";
      if (!(state.similarChecked[g.group_key] instanceof Set)) {
        state.similarChecked[g.group_key] = new Set(g.photos.filter((p) => p.id !== g.best_photo_id).map((p) => p.id));
      }
      const checked = state.similarChecked[g.group_key];
      const groupTitle = state.lang === "zh"
        ? `${g.count} 张相似照片`
        : (Number(g.count) === 1 ? "1 similar photo" : `${g.count} similar photos`);

      card.innerHTML = `
        <div class="sim-card-head">
          <div>
            <div class="sim-title">${groupTitle}</div>
            <div class="muted mono" style="font-size:11.5px">${escapeHtml(g.taken_at || "")}</div>
          </div>
        </div>
        <div class="sim-strip">
          ${g.photos
            .map((p) => {
              const isBest = p.id === g.best_photo_id;
              return `
                <button class="sim-thumb${isBest ? " best" : ""}${checked.has(p.id) ? " is-checked" : ""}" data-pid="${p.id}" type="button">
                  <img src="${thumbUrl(p.id)}" alt="${escapeHtml(p.filename)}" loading="lazy" />
                  ${isBest ? `<span class="best-tag">${bestTagLabel}</span>` : ""}
                  <span class="sim-check" role="checkbox" aria-checked="${checked.has(p.id)}" aria-label="${state.lang === "zh" ? "选择" : "Select"}"></span>
                </button>
              `;
            })
            .join("")}
        </div>
        <div class="sim-actions">
          <button class="btn-outline sm sim-remove-btn" type="button"></button>
        </div>
      `;

      const removeBtn = card.querySelector(".sim-remove-btn");
      const syncRemoveBtn = () => {
        removeBtn.textContent = state.lang === "zh" ? `移除选中的 ${checked.size} 张` : `Remove ${checked.size} selected`;
        removeBtn.disabled = checked.size === 0;
      };
      syncRemoveBtn();
      removeBtn.onclick = () => confirmRemoval(Array.from(checked));

      card.querySelectorAll(".sim-thumb").forEach((btn, index) => {
        attachFallback(btn.querySelector("img"), Number(btn.dataset.pid), false);
        const check = btn.querySelector(".sim-check");
        check.onclick = (ev) => {
          ev.stopPropagation();
          const pid = Number(btn.dataset.pid);
          if (checked.has(pid)) checked.delete(pid);
          else checked.add(pid);
          btn.classList.toggle("is-checked", checked.has(pid));
          check.setAttribute("aria-checked", String(checked.has(pid)));
          syncRemoveBtn();
        };
        btn.onclick = () =>
          openDetailViewer({
            photos: g.photos,
            index,
            keyword: state.lang === "zh" ? "相似连拍" : "Burst",
            people: [],
            sourceLabel: state.lang === "zh" ? "相似连拍" : "Burst",
          });
      });

      list.appendChild(card);
    });
  }

  // ==================== ANDROID MEDIASTORE PERMISSIONS & SCANNING ====================
  let scanPollTimer = null;

  function renderGalleryAccess() {
    if (!nativeGallery) return;
    const limited = state.access === "limited";
    const denied = state.access === "denied";
    const needAccess = !canRead();
    const running = Boolean(canRead() && state.scanProgress && state.scanProgress.running);
    const action = document.getElementById("galleryAccessBtn");
    const notice = document.getElementById("galleryNotice");
    const manage = document.getElementById("manageGalleryBtn");
    const scanFailed = state.scanProgress && state.scanProgress.phase === "failed";
    const empty = !(state.status && state.status.total_photos) && !state.photos.length;
    const message = denied
      ? (state.lang === "zh"
          ? "未获得照片权限。可以重试，或前往设置管理权限。"
          : "Gallery permission denied. Retry or open system settings.")
      : needAccess
        ? (state.lang === "zh"
            ? "选择要查看的照片，索引仅保存在这台设备上。"
            : "Choose photos to view. Indexes stay on this device.")
        : limited
          ? (state.lang === "zh"
              ? "仅显示已授权的照片，可随时更改选择。"
              : "Showing selected photos only. You can change access anytime.")
          : (state.lang === "zh"
              ? "已允许访问全部照片，索引仅保存在这台设备上。"
              : "Full photo access granted. Indexes stay on this device.");

    document.getElementById("gallerySettings").classList.remove("hidden");
    document.getElementById("gallerySettingsHead")?.classList.remove("hidden");
    document.getElementById("gallerySettingsText").textContent = message;
    action.textContent = denied
      ? (state.lang === "zh" ? "重新授权" : "Grant access")
      : needAccess
        ? (state.lang === "zh" ? "选择照片" : "Select photos")
        : limited
          ? (state.lang === "zh" ? "管理照片" : "Manage photos")
          : (state.lang === "zh" ? "重新扫描" : "Rescan");
    action.classList.toggle("hidden", running || !(empty || limited || needAccess || scanFailed));
    action.disabled = manage.disabled = state.checkingAccess || running;
    manage.textContent = limited
      ? (state.lang === "zh" ? "更改选择" : "Change selection")
      : (state.lang === "zh" ? "选择照片" : "Select photos");
    manage.classList.toggle("hidden", !limited && !needAccess);
    notice.textContent = needAccess
      ? message
      : scanFailed
        ? state.scanProgress.last_error || (state.lang === "zh" ? "未能完成扫描，请重试。" : "Scan could not finish. Please retry.")
        : state.photoLoadError || (limited ? message : empty && !running ? (state.lang === "zh" ? "没有找到可查看的照片。" : "No photos found.") : "");
    notice.classList.toggle("hidden", !notice.textContent);
    document.getElementById("openSearchBtn").disabled = needAccess;
  }

  async function startIndex(silent = false) {
    if ((state.scanProgress && state.scanProgress.running) || !canRead()) return;
    const revision = state.accessRevision;
    state.silentScanCheck = Boolean(silent);
    state.lastIndexedRefreshCount = 0;
    const progress = await bridgeCall("scan_device_gallery", "POST", "/api/scan/start");
    if (revision === state.accessRevision) applyScanProgress(progress, false);
  }

  function clearGalleryView() {
    ++state.accessRevision;
    ++state.photoRequest;
    stopScanPolling();
    state.refreshAfterViewer = false;
    closeViewer();
    closeTriageOverlay({ returnToSearch: false });
    closeSearchOverlay({ clearReturnContext: true });
    closeCleanupOverlay();
    closeCollectionGrid();
    closeActionSheet();
    closePersonMergeModal();
    exitMultiSelect();
    closeRemoval();
    closeClearFaceModal();
    closeRenameModal();
    closeCollectionPicker();
    closeConfirmDialog(false);
    document.getElementById("renameInput").value = "";
    state.pendingRescanAfterCurrent = false;
    state.pendingNewPhotos = 0;
    state.similarChecked = {};
    state.status = null;
    state.photos = [];
    state.people = [];
    state.peopleVisibleLimit = 60;
    state.similarGroups = [];
    state.timeline = [];
    state.scanProgress = null;
    state.totalInScope = state.lastIndexedRefreshCount = 0;
    state.hasMore = state.loadingMore = state.photosLoading = false;
    state.photoLoadError = "";
    clearGalleryFilters();
    renderPhotoGrid();
    renderPeopleOrbit();
    renderCleanupHeader();
    renderSimilarGroups();
    renderOrganizeGrid();
    renderTimelineRail();
    renderScanProgressUI();
  }

  async function syncGallery(ask = false) {
    if (!nativeGallery || state.checkingAccess) return;
    state.checkingAccess = true;
    const previous = state.access;
    let checked = false;
    try {
      state.access = await window.__TAURI__.core.invoke("gallery_access", { ask });
      checked = true;
      const accessChanged = Boolean(previous) && previous !== state.access;
      if (!canRead() || accessChanged) {
        clearGalleryView();
      }
      if (!canRead()) {
        if (ask && state.access === "denied" && previous === "denied") {
          await window.__TAURI__.core.invoke("open_gallery_settings");
        }
        await refreshStatus();
        return;
      }
      const fullRefresh = ask || !previous || accessChanged || !state.photos.length;
      if (fullRefresh) {
        await Promise.all([
          refreshStatus(),
          refreshCollections(),
          refreshPhotos(),
          refreshTimeline(),
          refreshPeople(),
          state.activeTab === "tabCleanup" && refreshCleanup(),
        ]);
        const hasLibrary = Boolean(state.status && state.status.total_photos > 0);
        await startIndex(!ask && hasLibrary);
      } else {
        // Resume with unchanged access: keep the current view and scroll position.
        await Promise.all([refreshStatus(), refreshCollections(), refreshTimeline()]);
        if (state.access === "limited") await startIndex(true);
      }
    } catch (err) {
      if (!checked) {
        state.access = "denied";
        clearGalleryView();
      }
      showToast(errorText(err));
    } finally {
      state.checkingAccess = false;
      renderGalleryAccess();
    }
  }

  function renderScanProgressUI() {
    const p = canRead() ? state.scanProgress : null;
    const banner = document.getElementById("scanBanner");
    const statsBox = document.getElementById("settingsScanStats");
    const scanBtn = document.getElementById("settingsScanBtn");
    const stopBtn = document.getElementById("stopScanBtn");

    if (!p || (p.phase === "idle" && !p.running && p.total_files === 0)) {
      banner.classList.add("hidden");
      statsBox.classList.add("hidden");
      scanBtn.textContent = !canRead()
        ? (state.lang === "zh" ? "选择照片" : "Select photos")
        : (state.lang === "zh" ? "扫描相册" : "Scan gallery");
      return;
    }

    const total = Math.max(0, Number(p.total_files) || 0);
    const processed = Math.max(0, Number(p.processed) || 0);
    const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : (p.running ? 8 : 100);
    const eta = p.running && p.phase === "indexing" ? formatEta(p.eta_seconds) : "";
    const resumablePause = Boolean(!p.running && p.can_resume && ["paused", "stopped"].includes(p.phase));
    const skippedNote = p.failed > 0
      ? (state.lang === "zh"
          ? `已跳过 ${p.failed} 个不支持或无法读取的文件`
          : `Skipped ${p.failed} unsupported or unreadable ${p.failed === 1 ? "file" : "files"}`)
      : "";

    if (p.running) {
      const suppressForSilentCheck = Boolean(state.silentScanCheck && (Number(p.indexed) || 0) === 0);
      banner.classList.toggle("hidden", suppressForSilentCheck);
      if (p.indexed > 0) state.silentScanCheck = false;
      if (stopBtn) stopBtn.textContent = I18N[state.lang].pause;
      if (p.phase === "discovering") {
        document.getElementById("scanBannerTitle").textContent =
          state.lang === "zh" ? "正在检查新增照片…" : "Checking for new photos…";
        document.getElementById("scanBannerFile").textContent = "";
        document.getElementById("scanBannerBar").style.width = "8%";
      } else if (p.phase === "clustering") {
        document.getElementById("scanBannerTitle").textContent =
          state.lang === "zh" ? "正在分组人物…" : "Grouping people…";
        document.getElementById("scanBannerFile").textContent =
          state.lang === "zh"
            ? "照片已分析完成，正在整理人物"
            : "Photos analyzed, organizing people";
        document.getElementById("scanBannerBar").style.width = "99%";
      } else {
        document.getElementById("scanBannerTitle").textContent =
          state.lang === "zh"
            ? `正在分析照片 ${processed} / ${total}（新增 ${p.indexed}）${eta ? ` · ${eta}` : ""}`
            : `Analyzing ${processed} / ${total} (+${p.indexed})${eta ? ` · ${eta}` : ""}`;
        document.getElementById("scanBannerFile").textContent = skippedNote || (state.lang === "zh" ? "分析完全在本机完成" : "Runs privately on this device");
        document.getElementById("scanBannerBar").style.width = `${Math.max(4, Math.min(99, pct))}%`;
      }
      scanBtn.textContent = state.lang === "zh" ? "暂停" : "Pause";
    } else if (resumablePause) {
      banner.classList.remove("hidden");
      if (stopBtn) stopBtn.textContent = I18N[state.lang].resume;
      document.getElementById("scanBannerTitle").textContent =
        state.lang === "zh"
          ? `扫描已暂停 · ${processed} / ${total}`
          : `Scan paused · ${processed} / ${total}`;
      document.getElementById("scanBannerFile").textContent =
        state.lang === "zh"
          ? "点击继续将从当前进度续扫，无需重头开始"
          : "Tap Resume to continue from current progress";
      document.getElementById("scanBannerBar").style.width = `${Math.max(4, pct)}%`;
      scanBtn.textContent = state.lang === "zh" ? "继续扫描" : "Resume scan";
    } else {
      banner.classList.add("hidden");
      if (stopBtn) stopBtn.textContent = I18N[state.lang].pause;
      scanBtn.textContent = state.lang === "zh" ? "扫描相册" : "Scan gallery";
    }

    statsBox.classList.remove("hidden");
    const phaseLabel =
      state.lang === "zh"
        ? ({ paused: "已暂停", stopped: "已暂停", failed: "扫描失败", clustering: "人物聚类中" }[p.phase] || "扫描完成")
        : ({ paused: "Paused", stopped: "Paused", failed: "Failed", clustering: "Grouping people" }[p.phase] || "Scan complete");
    const line = p.running
      ? (p.phase === "clustering"
          ? (state.lang === "zh"
              ? `正在聚类人物分组（已处理 ${processed} / ${total}）`
              : `Grouping people (${processed} / ${total} processed)`)
          : (state.lang === "zh"
              ? `整理进度：${processed} / ${total}（新增 ${p.indexed} · 跳过 ${p.skipped}${p.failed ? ` · 未读取 ${p.failed}` : ""}）${eta ? ` · ${eta}` : ""}`
              : `Progress: ${processed} / ${total} (+${p.indexed} · skipped ${p.skipped}${p.failed ? ` · unreadable ${p.failed}` : ""})${eta ? ` · ${eta}` : ""}`))
      : (state.lang === "zh"
          ? `${phaseLabel}：${processed} / ${total} · 新增 ${p.indexed} · 跳过 ${p.skipped}${p.failed ? ` · 未读取 ${p.failed}` : ""}`
          : `${phaseLabel}: ${processed} / ${total} · +${p.indexed} · skipped ${p.skipped}${p.failed ? ` · unreadable ${p.failed}` : ""}`);
    document.getElementById("settingsScanLine").textContent = line;
    const settingsSub = p.running
      ? (p.phase === "clustering"
          ? (state.lang === "zh" ? "正在合并相似人脸分组…" : "Merging detected face groups…")
          : (skippedNote || (state.lang === "zh" ? "分析完全在本机完成" : "Runs privately on this device")))
      : (p.phase === "failed"
          ? (p.last_error || (state.lang === "zh" ? "扫描遇到异常，请重试" : "Scan encountered an issue"))
          : (resumablePause
              ? (state.lang === "zh" ? "已保存进度，点击「继续扫描」可接着整理" : "Progress saved — tap Resume scan to continue")
              : skippedNote));
    document.getElementById("settingsScanFile").textContent = settingsSub;
    const barWrap = document.getElementById("settingsScanBarWrap");
    barWrap.classList.toggle("hidden", !(p.running || resumablePause));
    document.getElementById("settingsScanBar").style.width = `${p.phase === "clustering" ? 99 : Math.max(4, pct)}%`;
  }

  function applyScanProgress(prog, isCompleteEvent) {
    if (!canRead()) return;
    const prevRunning = Boolean(state.scanProgress && state.scanProgress.running);
    const prevPhase = state.scanProgress && state.scanProgress.phase;
    state.scanProgress = prog;
    renderScanProgressUI();
    renderGalleryAccess();
    renderTriageIndexingNotice();
    if (state.activeTab === "tabPeople" || (!state.people.length && prevPhase !== (prog && prog.phase))) {
      renderPeopleOrbit();
    }
    if (prog && prog.running) {
      if (state.photos.length === 0 && prog.indexed > 0 && !state.photosLoading) {
        state.lastIndexedRefreshCount = prog.indexed;
        state.pendingNewPhotos = 0;
        refreshPhotos();
      } else if (prog.indexed > state.lastIndexedRefreshCount) {
        state.pendingNewPhotos = prog.indexed - state.lastIndexedRefreshCount;
        renderNewPhotosPill();
      }
      const now = Date.now();
      if (prog.indexed > 0 && now - (state.lastPeopleRefreshAt || 0) > 30000) {
        state.lastPeopleRefreshAt = now;
        refreshPeople().catch(() => {});
      }
      startScanPolling();
    } else {
      stopScanPolling();
      if (prevRunning || isCompleteEvent) {
        const nearNewest = isNearGalleryBottom();
        const reloadGrid = state.activeTab !== "tabPhotos" || nearNewest || !state.photos.length || !state.pendingNewPhotos;
        const tasks = [refreshStatus(), refreshTimeline(), refreshPeople(), (state.activeTab === "tabCleanup" || state.cleanupOpen) && refreshCleanup()];
        if (reloadGrid) {
          state.lastIndexedRefreshCount = 0;
          tasks.push(refreshPhotos().then(() => { if (nearNewest) scrollGalleryToNewest(); }));
        } else {
          renderNewPhotosPill();
        }
        Promise.all(tasks).catch((err) => showToast(errorText(err)));
        if (prog && prog.phase === "failed") {
          state.pendingRescanAfterCurrent = false;
          showToast(prog.last_error || (state.lang === "zh" ? "扫描失败，请重试" : "Scan failed, please retry"));
        } else if (prog && ["done", "complete"].includes(prog.phase)) {
          if (state.pendingRescanAfterCurrent) {
            state.pendingRescanAfterCurrent = false;
            showToast(
              state.lang === "zh"
                ? "正在使用新离线模型补全索引…"
                : "Re-indexing library with new offline models…"
            );
            startIndex().catch((err) => showToast(errorText(err)));
          } else if (prog.failed) {
            showToast(
              state.lang === "zh"
                ? `整理完成，已跳过 ${prog.failed} 个不支持或损坏的文件`
                : `Scan complete (${prog.failed} unreadable skipped)`
            );
          } else if (prog.indexed > 0) {
            showToast(
              state.lang === "zh"
                ? `整理完成，新增 ${prog.indexed} 张照片`
                : `Scan complete, indexed ${pluralPhotos(prog.indexed)}`
            );
          }
        } else if (prog && ["paused", "stopped"].includes(prog.phase)) {
          state.pendingRescanAfterCurrent = false;
          showToast(
            prog.can_resume
              ? (state.lang === "zh" ? "已暂停扫描，可随时从当前进度继续" : "Scan paused — resume anytime")
              : (state.lang === "zh" ? "已暂停扫描" : "Scan paused")
          );
        }
      }
    }
  }

  function startScanPolling() {
    if (scanPollTimer) return;
    scanPollTimer = setInterval(async () => {
      try {
        const revision = state.accessRevision;
        const prog = await bridgeCall("get_scan_progress", "GET", "/api/scan/progress");
        if (revision === state.accessRevision) applyScanProgress(prog, false);
      } catch (_) {}
    }, 900);
  }

  function stopScanPolling() {
    if (scanPollTimer) {
      clearInterval(scanPollTimer);
      scanPollTimer = null;
    }
  }

  let packPollTimer = null;

  function schedulePackPollingIfNeeded() {
    const packs = (state.status && state.status.packs) || [];
    const anyDownloading = packs.some((p) => p.downloading);
    if (anyDownloading && !packPollTimer) {
      const prevInstalled = new Set(packs.filter((p) => p.installed).map((p) => p.id));
      packPollTimer = setInterval(async () => {
        try {
          await refreshStatus({ light: true });
          const nowPacks = (state.status && state.status.packs) || [];
          const newlyInstalled = nowPacks.filter((p) => p.installed && !prevInstalled.has(p.id));
          if (newlyInstalled.length > 0) {
            newlyInstalled.forEach((p) => prevInstalled.add(p.id));
            try {
              await bridgeCall("reload_models", "POST", "/api/models/reload");
              await refreshStatus();
              if (canRead() && newlyInstalled.some((p) => p.id === "mobile_core" || p.id === "mobile_face")) {
                if (state.scanProgress && state.scanProgress.running) {
                  state.pendingRescanAfterCurrent = true;
                  showToast(
                    state.lang === "zh"
                      ? "离线模型已就绪，将在当前扫描完成后自动更新索引"
                      : "Offline models ready; will re-index after current scan"
                  );
                } else {
                  showToast(
                    state.lang === "zh"
                      ? "离线模型已就绪，正在更新相册索引…"
                      : "Offline models ready, updating library…"
                  );
                  startIndex().catch(() => {});
                }
              }
            } catch (_) {}
          }
          if (!nowPacks.some((p) => p.downloading)) {
            clearInterval(packPollTimer);
            packPollTimer = null;
          }
        } catch (_) {}
      }, 800);
    } else if (!anyDownloading && packPollTimer) {
      clearInterval(packPollTimer);
      packPollTimer = null;
    }
  }

  // ==================== SETTINGS SHEET RENDERING ====================
  function renderSettings() {
    const st = state.status;
    if (!st) return;

    document.getElementById("versionLine").textContent = `Aperdex Mobile v${st.version}`;

    const accel = st.accel;
    const label = state.lang === "zh" ? accel.label_zh : accel.label_en;
    const runtimeMode = state.lang === "zh" ? accel.runtime_mode_zh : accel.runtime_mode_en;
    const anyAiInstalled = (st.packs || []).some(
      (p) => (p.id === "mobile_core" || p.id === "mobile_face") && p.installed
    );
    document.getElementById("accelEngineName").textContent =
      nativeGallery && !anyAiInstalled
        ? (state.lang === "zh" ? "本机轻量检索" : "Local search")
        : label || (state.lang === "zh" ? "多核低功耗加速" : "Multi-core Acceleration");
    document.getElementById("accelRuntimeMode").textContent = accel.fallback_reason || runtimeMode || "";
    const archParts = [];
    if (accel.soc_name) archParts.push(accel.soc_name);
    if (accel.device_arch) archParts.push(formatArchLabel(accel.device_arch));
    if (accel.backend === "qnn_htp" || accel.qnn_ready) {
      if (accel.context_cached) {
        archParts.push(state.lang === "zh" ? "NPU 缓存就绪" : "NPU cache ready");
      } else if (accel.backend === "qnn_htp") {
        archParts.push(state.lang === "zh" ? "NPU 实时编译" : "NPU compiling");
      }
    }
    const hwPrefix = state.lang === "zh" ? "设备规格：" : "Hardware: ";
    document.getElementById("accelArchLine").textContent = archParts.length
      ? `${hwPrefix}${archParts.join(" · ")}`
      : "";
    document.getElementById("accelLatency").textContent =
      state.lang === "zh"
        ? `启动自检 ${Number(accel.latency_ms || 0).toFixed(1)} ms`
        : `Self-check ${Number(accel.latency_ms || 0).toFixed(1)} ms`;
    const dot = document.getElementById("accelDot");
    dot.textContent = accel.passed
      ? (state.lang === "zh" ? "运行中" : "Active")
      : (state.lang === "zh" ? "已回退" : "Fallback");
    dot.className = `status-pill ${accel.passed ? "ok" : "warn"}`;

    const segEl = document.getElementById("accelBackendSeg");
    segEl.innerHTML = "";
    (accel.available_backends || []).forEach((opt) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `seg-btn${opt.id === accel.preferred_mode ? " active" : ""}`;
      btn.textContent = state.lang === "zh" ? opt.label_zh : opt.label_en;
      btn.onclick = async () => {
        try {
          await bridgeCall("set_accel_preference", "POST", "/api/accel/preference", { mode: opt.id });
          await refreshStatus();
          const hasPacks = (state.status.packs || []).some(
            (p) => (p.id === "mobile_core" || p.id === "mobile_face") && p.installed
          );
          if (!hasPacks) {
            if (opt.id === "qnn_htp") {
              showToast(
                state.lang === "zh"
                  ? "已设为优先使用高通 NPU（下载语义或人物模型包后生效）"
                  : "Preferred Qualcomm NPU (applies after downloading a semantic or people pack)"
              );
            } else if (opt.id === "auto") {
              showToast(
                state.lang === "zh"
                  ? "已设为自动选择引擎（下载离线模型包后生效）"
                  : "Set to Auto engine (applies after downloading an offline pack)"
              );
            } else {
              showToast(
                state.lang === "zh"
                  ? `已设为优先使用：${opt.label_zh}（下载离线模型包后生效）`
                  : `Preferred ${opt.label_en} (applies after downloading an offline pack)`
              );
            }
          } else {
            showToast(
              state.lang === "zh"
                ? `已切换引擎：${state.status.accel.label_zh || opt.label_zh}`
                : `Switched to ${state.status.accel.label_en || opt.label_en}`
            );
          }
        } catch (err) {
          showToast(state.lang === "zh" ? `切换失败：${errorText(err)}` : `Switch failed: ${errorText(err)}`);
        }
      };
      segEl.appendChild(btn);
    });

    const dev = st.device;
    document.getElementById("chargingOnlyToggle").checked = Boolean(dev.charging_only_backfill);
    document.querySelectorAll("#thermalSeg .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.thermal === dev.thermal);
    });

    let policyText = state.lang === "zh" ? "当前策略：正常全速整理" : "Policy: full-speed indexing";
    if (dev.thermal === "serious" || dev.thermal === "critical") {
      policyText = state.lang === "zh" ? "当前策略：机身偏热，已自动暂停后台整理" : "Policy: paused due to high temperature";
    } else if (dev.thermal === "fair") {
      policyText = state.lang === "zh" ? "当前策略：机身微热，已降速护温" : "Policy: throttled to keep device cool";
    } else if (dev.charging_only_backfill && !dev.charging) {
      policyText = state.lang === "zh" ? "当前策略：等待插电后继续后台补全" : "Policy: waiting for charger to backfill";
    }
    document.getElementById("throttleSummary").textContent = policyText;
    const faceToggle = document.getElementById("faceRecognitionToggle");
    if (faceToggle) faceToggle.checked = st.face_recognition_enabled !== false;
    renderPrivacyFaceCount();

    const packsEl = document.getElementById("packsList");
    packsEl.innerHTML = "";
    (st.packs || [])
      .filter((pk) => !nativeGallery || pk.id === "mobile_core" || pk.id === "mobile_face" || pk.installed)
      .forEach((pk) => {
      const name = state.lang === "zh" ? pk.name_zh : pk.name_en;
      const desc = state.lang === "zh" ? pk.desc_zh : pk.desc_en;

      let statusHtml = "";
      let actionHtml = "";
      if (pk.downloading) {
        statusHtml = `<span class="status-pill warn mono">${state.lang === "zh" ? "下载中" : "Downloading"} <span class="pack-pct">${pk.progress_pct}%</span></span>`;
        actionHtml = `<button class="btn-outline sm pack-cancel-btn" data-pack="${escapeHtml(pk.id)}" type="button">${state.lang === "zh" ? "取消" : "Cancel"}</button>`;
      } else if (pk.installed) {
        statusHtml = `<span class="status-pill ok">${state.lang === "zh" ? "已就绪" : "Ready"}</span>`;
        actionHtml = `<button class="btn-outline sm pack-del-btn" data-pack="${escapeHtml(pk.id)}" type="button">${state.lang === "zh" ? "移除" : "Remove"}</button>`;
      } else {
        statusHtml = `<span class="status-pill warn">${state.lang === "zh" ? "未下载" : "Not installed"}</span>`;
        const dlLabel = pk.error
          ? (state.lang === "zh" ? "重试下载" : "Retry")
          : (state.lang === "zh" ? "下载" : "Download");
        actionHtml = `<button class="btn-dark sm pack-dl-btn" data-pack="${escapeHtml(pk.id)}" type="button">${dlLabel}</button>`;
      }

      const card = document.createElement("article");
      card.className = "pack-card";
      card.dataset.pack = pk.id;
      card.innerHTML = `
        <div class="card-row">
          <div class="card-title">${escapeHtml(name)}</div>
          ${statusHtml}
        </div>
        <div class="card-sub">${escapeHtml(desc)}</div>
        ${pk.downloading ? `<div class="pack-progress-track"><div class="pack-progress-fill" style="width:${Math.max(4, pk.progress_pct)}%"></div></div>` : ""}
        ${pk.error ? `<div class="pack-error">${escapeHtml(pk.error)}</div>` : ""}
        <div class="pack-meta">
          <span class="mono">${pk.installed && pk.downloaded_mb > 0 ? `${pk.downloaded_mb} MB` : (state.lang === "zh" ? `约 ${pk.size_mb} MB` : `~${pk.size_mb} MB`)}</span>
          ${actionHtml}
        </div>
      `;

      const dlBtn = card.querySelector(".pack-dl-btn");
      if (dlBtn) {
        dlBtn.onclick = async () => {
          try {
            await bridgeCall("start_pack_download", "POST", `/api/packs/${pk.id}/download`, {
              pack_id: pk.id,
            });
            showToast(state.lang === "zh" ? `开始下载：${name}` : `Downloading ${name}`);
            await refreshStatus();
          } catch (err) {
            showToast(state.lang === "zh" ? `下载失败：${errorText(err)}` : `Download failed: ${errorText(err)}`);
          }
        };
      }

      const cancelBtn = card.querySelector(".pack-cancel-btn");
      if (cancelBtn) {
        cancelBtn.onclick = async () => {
          cancelBtn.disabled = true;
          try {
            await bridgeCall("cancel_pack_download", "POST", `/api/packs/${pk.id}/cancel`, {
              pack_id: pk.id,
            });
            showToast(state.lang === "zh" ? `已取消下载：${name}` : `Cancelled ${name}`);
            await refreshStatus();
          } catch (err) {
            cancelBtn.disabled = false;
            showToast(state.lang === "zh" ? `取消失败：${errorText(err)}` : `Cancel failed: ${errorText(err)}`);
          }
        };
      }

      const delBtn = card.querySelector(".pack-del-btn");
      if (delBtn) {
        delBtn.onclick = async () => {
          const ok = await confirmDialog({
            title: state.lang === "zh" ? `移除「${name}」？` : `Remove ${name}?`,
            note: state.lang === "zh" ? "移除后需重新下载才能使用对应功能。" : "You'll need to download it again to use this feature.",
            ok: state.lang === "zh" ? "移除" : "Remove",
          });
          if (!ok) return;
          delBtn.disabled = true;
          try {
            await bridgeCall("delete_pack", "POST", `/api/packs/${pk.id}/delete`, {
              pack_id: pk.id,
            });
            showToast(state.lang === "zh" ? `已移除：${name}` : `Removed ${name}`);
            await refreshStatus();
          } catch (err) {
            delBtn.disabled = false;
            showToast(state.lang === "zh" ? `移除失败：${errorText(err)}` : `Remove failed: ${errorText(err)}`);
          }
        };
      }

      packsEl.appendChild(card);
    });

    schedulePackPollingIfNeeded();
  }

  // ==================== TAB NAVIGATION ====================
  function switchTab(tabId) {
    if (tabId === "tabSettings") {
      openSettingsSheet();
      return;
    }
    const prevTab = state.activeTab;
    if (prevTab === "tabPhotos" && tabId !== "tabPhotos") {
      state.photosScrollY = window.scrollY;
    }
    state.activeTab = tabId;
    document.querySelectorAll(".tab-panel").forEach((el) => {
      el.classList.toggle("active", el.id === tabId);
    });
    const navPill = document.getElementById("navPill");
    const slotMap = { left: 0, center: 78, right: 155 };
    document.querySelectorAll(".bottom-nav .nav-btn").forEach((btn) => {
      const isAct = btn.dataset.tab === tabId;
      btn.classList.toggle("active", isAct);
      btn.setAttribute("aria-selected", isAct ? "true" : "false");
      if (isAct && navPill) {
        const px = slotMap[btn.dataset.pos || "center"] ?? 78;
        navPill.style.setProperty("--pill-x", `${px}px`);
      }
    });
    renderTimelineRail();
    syncLayerAccessibility();
    if (tabId === "tabPeople") {
      renderPeopleOrbit();
      refreshPeople().catch(() => {});
    }
    if (tabId === "tabCleanup") {
      renderOrganizeGrid();
      refreshCollections().catch(() => {});
      refreshCleanup().catch(() => {});
      refreshStatus().catch(() => {});
    }
    renderNewPhotosPill();
    if (tabId === "tabPhotos") {
      if (prevTab !== "tabPhotos" && state.photosScrollY != null) {
        const targetY = state.photosScrollY;
        requestAnimationFrame(() => {
          window.scrollTo({ top: targetY, behavior: "instant" });
        });
      }
    } else {
      window.scrollTo(0, 0);
    }
  }

  function openRenameModal(person) {
    state.renameMode = "person";
    state.renamePersonId = person.id;
    state.renameCollectionId = null;
    document.getElementById("renameTitle").textContent = I18N[state.lang].rename_title;
    const input = document.getElementById("renameInput");
    input.value = person.name || formatPersonName(person) || "";
    document.getElementById("renameModal").classList.remove("hidden");
    syncLayerAccessibility(input);
  }

  function openRenameCollectionModal(coll) {
    state.renameMode = "collection";
    state.renameCollectionId = coll.id;
    state.renamePersonId = null;
    document.getElementById("renameTitle").textContent =
      state.lang === "zh" ? "重命名合集" : "Rename collection";
    const input = document.getElementById("renameInput");
    input.value = coll.title || "";
    document.getElementById("renameModal").classList.remove("hidden");
    syncLayerAccessibility(input);
  }

  function closeRenameModal() {
    state.renamePersonId = null;
    state.renameCollectionId = null;
    state.renameMode = "person";
    document.getElementById("renameModal").classList.add("hidden");
    syncLayerAccessibility();
  }

  async function saveRenameModal() {
    const name = document.getElementById("renameInput").value.trim();
    if (!name) return;
    if (state.renameMode === "collection" && state.renameCollectionId != null) {
      const cid = state.renameCollectionId;
      try {
        await bridgeCall("rename_collection", "POST", `/api/collections/${cid}/rename`, {
          collection_id: cid,
          title: name,
        });
        closeRenameModal();
        await refreshCollections();
        if (state.collectionGrid.open && state.collectionGrid.type === "collection" && state.collectionGrid.id === cid) {
          state.collectionGrid.title = name;
          renderCollectionGridView();
        }
        showToast(state.lang === "zh" ? "已更新合集名称" : "Collection renamed");
      } catch (err) {
        showToast(errorText(err));
      }
      return;
    }
    if (!state.renamePersonId) return;
    const personId = state.renamePersonId;
    try {
      await bridgeCall("rename_person", "POST", `/api/people/${personId}/rename`, {
        person_id: personId,
        name,
      });
      closeRenameModal();
      await refreshPeople();
      if (state.collectionGrid.open && state.collectionGrid.type === "person" && state.collectionGrid.id === personId) {
        const updated = state.people.find((p) => p.id === personId);
        if (updated) {
          state.collectionGrid.person = updated;
          state.collectionGrid.title = formatPersonName(updated);
          renderCollectionGridView();
        }
      }
      showToast(state.lang === "zh" ? "已更新人物名称" : "Person renamed");
    } catch (err) {
      showToast(errorText(err));
    }
  }

  function openClearFaceModal() {
    if (state.clearingFaceData) return;
    document.getElementById("clearFaceModal").classList.remove("hidden");
    syncLayerAccessibility(document.getElementById("clearFaceCancelBtn"));
  }

  function closeClearFaceModal() {
    document.getElementById("clearFaceModal").classList.add("hidden");
    syncLayerAccessibility(document.getElementById("clearFaceDataBtn"));
  }

  function pruneDeletedPeopleFromArchives() {
    const remainingById = new Map(state.people.map((p) => [String(p.id), p]));
    let changed = false;
    state.archives.forEach((arc) => {
      if (!Array.isArray(arc.people) || arc.people.length === 0) return;
      const nextPeople = arc.people
        .filter((per) => per && remainingById.has(String(per.id)))
        .map((per) => {
          const live = remainingById.get(String(per.id));
          return {
            ...per,
            cover_face_id: live && live.cover_face_id != null ? live.cover_face_id : null,
          };
        });
      if (
        nextPeople.length !== arc.people.length ||
        nextPeople.some((np, idx) => np.cover_face_id !== arc.people[idx].cover_face_id)
      ) {
        arc.people = nextPeople;
        changed = true;
      }
    });
    if (changed) saveStoredArchives();
  }

  async function executeClearFaceData() {
    if (state.clearingFaceData) return;
    const revision = state.accessRevision;
    state.clearingFaceData = true;
    renderPrivacyFaceCount();
    closeClearFaceModal();
    try {
      const res = await bridgeCall("clear_face_data", "POST", "/api/people/clear-faces");
      const hadAccess = canRead();
      const deletedFaces = typeof res === "number" ? res : Number((res && res.deleted_faces) || 0);
      state.searchSelectedPeople = [];
      if (revision === state.accessRevision) {
        await Promise.all([refreshPeople(), refreshStatus()]);
      }
      pruneDeletedPeopleFromArchives();
      renderOrganizeGrid();
      if (state.searchOpen) renderSearchRecommend();
      if (revision !== state.accessRevision) return;
      showToast(
        hadAccess && deletedFaces > 0
          ? (state.lang === "zh" ? `已清除本机 ${deletedFaces} 条人脸数据` : `Cleared ${deletedFaces} face records on device`)
          : (state.lang === "zh" ? "已清除本机人脸数据" : "Cleared on-device face data")
      );
    } catch (err) {
      showToast(errorText(err));
    } finally {
      state.clearingFaceData = false;
      renderPrivacyFaceCount();
    }
  }

  function setAriaLabel(selector, label) {
    const el = document.querySelector(selector);
    if (el) el.setAttribute("aria-label", label);
  }

  function applyLanguage() {
    const dict = I18N[state.lang];
    const isZh = state.lang === "zh";
    document.documentElement.lang = isZh ? "zh-CN" : "en";
    document.title = isZh ? "Aperdex · 移动相册" : "Aperdex Mobile";

    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.dataset.i18n;
      if (dict[key]) el.textContent = dict[key];
    });
    document.getElementById("searchInput").placeholder = dict.search_placeholder;
    const renameInput = document.getElementById("renameInput");
    if (renameInput) renameInput.placeholder = dict.rename_placeholder;
    const zoomPill = document.getElementById("zoomLevelPill");
    if (zoomPill) {
      zoomPill.textContent = isZh ? `${state.zoomLevel} 栏` : `${state.zoomLevel} cols`;
    }
    const hintLeft = document.getElementById("swipeHintLeft");
    const hintRight = document.getElementById("swipeHintRight");
    if (hintLeft) hintLeft.textContent = dict.swipe_hint_left;
    if (hintRight) hintRight.textContent = dict.swipe_hint_right;

    // Localize all landmark & control aria-labels so English mode has zero Chinese leftovers
    setAriaLabel("#tabPhotos", dict.recent_title);
    setAriaLabel("#tabPeople", dict.people_title);
    setAriaLabel("#tabCleanup", dict.organize_title);
    setAriaLabel("#bottomNav", isZh ? "主导航" : "Main navigation");
    setAriaLabel('.nav-btn[data-tab="tabCleanup"]', dict.organize_title);
    setAriaLabel('.nav-btn[data-tab="tabPhotos"]', dict.recent_title);
    setAriaLabel('.nav-btn[data-tab="tabPeople"]', dict.people_title);
    setAriaLabel("#openSearchBtn", dict.search_title);
    document.querySelectorAll(".settings-trigger-btn").forEach((b) => b.setAttribute("aria-label", dict.settings_title));
    setAriaLabel("#photoFilterBar", isZh ? "照片筛选" : "Photo filters");
    setAriaLabel("#collectionGridBackBtn", isZh ? "返回" : "Back");
    setAriaLabel("#viewerBottomFavBtn", dict.fav_short);
    setAriaLabel("#viewerDeleteBtn", dict.delete_action);
    setAriaLabel("#multiSelectHeader", isZh ? "多选操作栏" : "Selection toolbar");
    setAriaLabel("#multiSelectBar", isZh ? "批量操作" : "Batch actions");
    document.querySelectorAll("#defaultZoomSeg .seg-btn").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.zoom) === state.zoomLevel);
    });
    setAriaLabel("#zoomLevelPill", isZh ? "切换图库列数" : "Switch gallery columns");
    setAriaLabel("#timelineRail", isZh ? "时间线" : "Timeline");
    setAriaLabel("#peopleOrbitCanvas", isZh ? "人物关系轨道画布" : "People orbit view");
    setAriaLabel("#peopleAllGrid", isZh ? "全部人物列表" : "All people list");
    setAriaLabel("#archiveGrid", isZh ? "归档整理集" : "Collections");
    setAriaLabel("#searchOverlay", dict.search_title);
    setAriaLabel("#searchRecommendRow", isZh ? "推荐归档集" : "Recommended collections");
    setAriaLabel("#searchPeopleRow", isZh ? "推荐人物头像" : "Suggested people");
    setAriaLabel("#searchInputAvatars", isZh ? "已选人物" : "Selected people");
    setAriaLabel("#clearSearchBtn", isZh ? "清空搜索" : "Clear search");
    setAriaLabel("#closeSearchBtn", isZh ? "返回" : "Back");
    setAriaLabel("#triageOverlay", isZh ? "搜索结果" : "Search results");
    setAriaLabel("#triageBackBtn", isZh ? "返回" : "Back");
    setAriaLabel(
      "#triageCardFront",
      isZh
        ? "左滑标为待清理（不删原图），右滑收藏保留，点按或长按查看照片详情"
        : "Swipe left to flag for cleanup (keeps original), swipe right to keep, tap or hold for details"
    );
    setAriaLabel("#triageDeleteBtn", isZh ? "标为待清理（不删原图）" : "Flag for cleanup (keeps original)");
    setAriaLabel("#triageSelectBtn", isZh ? "收藏保留" : "Keep in Favorites");
    setAriaLabel("#triageSearchPill", isZh ? "修改搜索条件" : "Edit search query");
    setAriaLabel("#viewerModal", dict.detail_sheet_title);
    setAriaLabel("#viewerCloseBtn", isZh ? "返回" : "Back");
    setAriaLabel("#viewerFilmstrip", dict.photo_set);
    setAriaLabel("#viewerShareBtn", isZh ? "分享照片" : "Share photo");
    setAriaLabel("#viewerSearchPill", dict.keyword_fallback);
    setAriaLabel("#viewerInfoBtn", isZh ? "查看照片信息" : "View photo details");
    setAriaLabel("#viewerInfoSheet", isZh ? "详细详情页" : "Photo details");
    setAriaLabel("#viewerFavBtn", isZh ? "收藏" : "Favorite");
    setAriaLabel("#viewerStars", isZh ? "星级" : "Rating");
    setAriaLabel("#viewerPalette", isZh ? "照片主色" : "Dominant colors");
    setAriaLabel("#tabSettings", dict.settings_title);
    setAriaLabel("#themeToggleBtn", isZh ? "切换浅色与暗房模式" : "Toggle light and darkroom theme");

    document.getElementById("langToggleBtn").textContent = isZh ? "EN" : "中";
    document.getElementById("themeToggleBtn").textContent =
      state.theme === "dark" ? dict.theme_light : dict.theme_dark;
    renderActiveFilterChip();
    renderPhotoGrid();
    renderPeopleOrbit();
    renderCleanupHeader();
    renderSimilarGroups();
    renderSettings();
    renderOrganizeGrid();
    renderScanProgressUI();
    if (state.access !== null) renderGalleryAccess();
    if (state.searchOpen) renderSearchRecommend();
    if (state.triageOpen) setTriageMode(state.triageMode);
    if (state.collectionGrid.open) renderCollectionGridView();
    if (state.multiSelect.active) syncMultiSelectChrome();
    if (state.viewerOpen) renderDetailCurrent(false);
    renderNewPhotosPill();
    syncLayerAccessibility();
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    // 3-slot bottom nav with collaborator long-press / drag black↔white inversion pill
    const navPillEl = document.getElementById("navPill");
    const navSlotOrder = [
      { tab: "tabCleanup", x: 0 },
      { tab: "tabPhotos", x: 78 },
      { tab: "tabPeople", x: 155 },
    ];
    let navSuppressClick = false;
    document.querySelectorAll(".bottom-nav .nav-btn").forEach((btn) => {
      btn.onclick = () => {
        if (navSuppressClick) { navSuppressClick = false; return; }
        switchTab(btn.dataset.tab);
      };
    });
    if (navPillEl) {
      let ptrId = null;
      let startX = 0;
      let startPillX = 78;
      let curPillX = 78;
      let dragging = false;
      let pressTimer = 0;
      const getCurrentSlotX = () => {
        const found = navSlotOrder.find((s) => s.tab === state.activeTab);
        return found ? found.x : 78;
      };
      const applyX = (x) => {
        curPillX = Math.max(0, Math.min(155, x));
        navPillEl.style.setProperty("--pill-x", `${curPillX}px`);
      };
      const beginDrag = (clientX) => {
        if (dragging) return;
        dragging = true;
        navPillEl.classList.add("is-dragging");
        const rect = navPillEl.getBoundingClientRect();
        const scale = rect.width > 0 ? rect.width / 253 : 1;
        const rel = (clientX - rect.left) / scale;
        if (rel < curPillX || rel > curPillX + 98) {
          startPillX = Math.max(0, Math.min(155, rel - 49));
          startX = clientX;
          applyX(startPillX);
        }
        try { navPillEl.setPointerCapture(ptrId); } catch (_) {}
      };
      navPillEl.addEventListener("pointerdown", (ev) => {
        if (ev.pointerType === "mouse" && ev.button !== 0) return;
        ptrId = ev.pointerId;
        startX = ev.clientX;
        startPillX = getCurrentSlotX();
        curPillX = startPillX;
        dragging = false;
        clearTimeout(pressTimer);
        pressTimer = setTimeout(() => { if (ptrId !== null) beginDrag(startX); }, 160);
      });
      navPillEl.addEventListener("pointermove", (ev) => {
        if (ptrId !== ev.pointerId) return;
        const rect = navPillEl.getBoundingClientRect();
        const scale = rect.width > 0 ? rect.width / 253 : 1;
        const dx = (ev.clientX - startX) / scale;
        if (!dragging && Math.abs(dx) > 5) {
          clearTimeout(pressTimer);
          beginDrag(ev.clientX);
        }
        if (dragging) {
          ev.preventDefault();
          applyX(startPillX + dx);
        }
      });
      const endDrag = (ev) => {
        if (ptrId !== ev.pointerId) return;
        clearTimeout(pressTimer);
        ptrId = null;
        if (!dragging) return;
        dragging = false;
        navPillEl.classList.remove("is-dragging");
        navSuppressClick = true;
        setTimeout(() => { navSuppressClick = false; }, 0);
        const target = curPillX < 39 ? navSlotOrder[0] : (curPillX < 116.5 ? navSlotOrder[1] : navSlotOrder[2]);
        applyX(target.x);
        if (target.tab !== state.activeTab) switchTab(target.tab);
      };
      navPillEl.addEventListener("pointerup", endDrag);
      navPillEl.addEventListener("pointercancel", endDrag);
      navPillEl.addEventListener("contextmenu", (ev) => ev.preventDefault());
    }
    document.getElementById("openSearchBtn").onclick = () => openSearchOverlay();
    document.getElementById("closeSearchBtn").onclick = () => closeSearchOverlay();

    // Screen 1 Pinch-to-Zoom (2 / 3 / 5 / 20 cols) + wheel zoom + zoom pill cycle
    const photoGrid = document.getElementById("photoGrid");
    let pinchStartDist = 0;
    let pinchStepped = false;
    photoGrid.addEventListener("touchstart", (ev) => {
      if (ev.touches.length === 2) {
        pinchStartDist = Math.hypot(
          ev.touches[0].clientX - ev.touches[1].clientX,
          ev.touches[0].clientY - ev.touches[1].clientY
        );
        pinchStepped = false;
      }
    }, { passive: true });
    photoGrid.addEventListener("touchmove", (ev) => {
      if (ev.touches.length === 2 && pinchStartDist > 0 && !pinchStepped) {
        const dist = Math.hypot(
          ev.touches[0].clientX - ev.touches[1].clientX,
          ev.touches[0].clientY - ev.touches[1].clientY
        );
        const ratio = dist / pinchStartDist;
        if (ratio < 0.78) {
          pinchStepped = true;
          stepZoomLevel(1); // Pinch in -> more columns (2 -> 3 -> 5 -> 20)
        } else if (ratio > 1.28) {
          pinchStepped = true;
          stepZoomLevel(-1); // Spread out -> fewer columns (20 -> 5 -> 3 -> 2)
        }
      }
    }, { passive: true });
    photoGrid.addEventListener("touchend", () => {
      pinchStartDist = 0;
      pinchStepped = false;
    }, { passive: true });
    photoGrid.addEventListener("wheel", (ev) => {
      if (ev.ctrlKey) {
        ev.preventDefault();
        stepZoomLevel(ev.deltaY > 0 ? 1 : -1);
      }
    }, { passive: false });

    document.getElementById("activeFilterChip").onclick = () => {
      clearGalleryFilters();
      refreshPhotos();
    };
    document.getElementById("zoomLevelPill").onclick = () => {
      const nextIdx = (ZOOM_LEVELS.indexOf(state.zoomLevel) + 1) % ZOOM_LEVELS.length;
      setZoomLevel(ZOOM_LEVELS[nextIdx], true);
    };
    document.querySelector("#photosPageHeader h1")?.addEventListener("dblclick", () => {
      const nextIdx = (ZOOM_LEVELS.indexOf(state.zoomLevel) + 1) % ZOOM_LEVELS.length;
      setZoomLevel(ZOOM_LEVELS[nextIdx], true);
    });

    // Floating timeline badge while scrolling Screen 1
    let scrollRaf = null;
    window.addEventListener("scroll", () => {
      if (
        state.activeTab !== "tabPhotos" ||
        state.cleanupOpen ||
        state.searchOpen ||
        state.triageOpen ||
        state.viewerOpen
      ) {
        return;
      }
      if (state.initialBottomScrolled && window.scrollY < 400 && state.hasMore && !state.loadingMore && !state.photosLoading) {
        refreshPhotos(true).catch(() => {});
      }
      if (isNearGalleryBottom() && state.pendingNewPhotos > 0 && !state.photosLoading) {
        // Already at the newest edge: fold new photos in without moving the view.
        refreshPhotos().then(scrollGalleryToNewest).catch(() => {});
      }
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = null;
        const midEl = document.elementFromPoint(window.innerWidth / 2, window.innerHeight * 0.45);
        const tile = midEl && midEl.closest ? midEl.closest("[data-ym]") : null;
        if (tile && tile.dataset.ym) {
          flashTimelineBadge(tile.dataset.ym);
          document.querySelectorAll("#timelineRail .timeline-tick").forEach((t) => {
            t.classList.toggle("active", t.dataset.ym === tile.dataset.ym);
          });
        }
      });
    }, { passive: true });

    // Screen 2 Search Input (with Chinese IME composition guard)
    const searchInput = document.getElementById("searchInput");
    const clearBtn = document.getElementById("clearSearchBtn");
    let searchComposing = false;
    searchInput.addEventListener("compositionstart", () => {
      searchComposing = true;
    });
    searchInput.addEventListener("compositionend", () => {
      searchComposing = false;
      syncSearchClearButton();
      syncSearchMirrorAndSelf();
    });
    searchInput.addEventListener("input", () => {
      syncSearchClearButton();
      if (!searchComposing) syncSearchMirrorAndSelf();
    });
    searchInput.addEventListener("scroll", () => {
      const m = document.getElementById("searchInputMirror");
      if (m) m.scrollLeft = searchInput.scrollLeft;
    }, { passive: true });
    clearBtn.onclick = () => {
      searchInput.value = "";
      state.searchSelectedPeople = [];
      state.autoSelfSelected = false;
      renderAvatarStack(document.getElementById("searchInputAvatars"), state.searchSelectedPeople, 3);
      renderSearchRecommend();
      syncSearchClearButton();
      syncSearchMirrorAndSelf();
      searchInput.focus();
    };
    searchInput.addEventListener("keydown", (ev) => {
      if (searchComposing || ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Enter") {
        ev.preventDefault();
        submitSearchWithMorph();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeSearchOverlay();
      }
    });

    // Keep search input docked smoothly above soft keyboard on mobile
    if (window.visualViewport) {
      const syncViewportHeight = () => {
        const overlay = document.getElementById("searchOverlay");
        if (state.searchOpen) {
          overlay.style.height = `${window.visualViewport.height}px`;
        } else {
          overlay.style.height = "";
        }
      };
      window.visualViewport.addEventListener("resize", syncViewportHeight);
    }

    // Screen 3 Triage actions
    bindTriageCardGestures();
    document.getElementById("triageBackBtn").onclick = () => closeTriageOverlay({ returnToSearch: true });
    document.getElementById("triageUndoBtn").onclick = undoLastTriageAction;
    document.getElementById("triageBatchDeleteBtn")?.addEventListener("click", () => {
      const rejIds = ((state.status && state.status.rejected_summary && state.status.rejected_summary.photo_ids) || []).slice();
      if (!rejIds.length) return;
      confirmRemoval(rejIds);
    });
    document.getElementById("viewerQuickTriageBtn")?.addEventListener("click", () => {
      const list = state.viewerPhotosList.slice();
      const idx = Math.max(0, state.viewerIndex);
      closeDetailInfoSheet();
      closeViewer();
      openQuickTriageFromPhotos(list, idx);
    });
    document.getElementById("personSetSelfBtn")?.addEventListener("click", async () => {
      const p = state.collectionGrid.person;
      if (!p) return;
      const nextSelf = p.is_self ? null : p.id;
      try {
        await bridgeCall("set_self_person", "POST", "/api/people/self", { person_id: nextSelf });
        await refreshPeople();
        const updated = state.people.find((x) => x.id === p.id);
        if (updated) state.collectionGrid.person = updated;
        renderCollectionGridView();
        showToast(
          nextSelf != null
            ? (state.lang === "zh" ? `已将「${formatPersonName(p)}」设为「我」` : `Set ${formatPersonName(p)} as Me`)
            : (state.lang === "zh" ? "已取消「我」标记" : "Cleared Me marker")
        );
      } catch (err) {
        showToast(errorText(err));
      }
    });
    document.getElementById("openOnboardingBtn")?.addEventListener("click", () => {
      closeSettingsSheet();
      openOnboardingModal();
    });
    document.getElementById("onboardingSkipBtn")?.addEventListener("click", closeOnboardingModal);
    document.getElementById("onboardingNextBtn")?.addEventListener("click", () => {
      if (state.onboardingStep < ONBOARDING_STEPS.length - 1) {
        state.onboardingStep += 1;
        renderOnboardingStep();
      } else {
        closeOnboardingModal();
      }
    });
    document.getElementById("onboardingModal")?.addEventListener("click", (ev) => {
      if (ev.target.id === "onboardingModal") closeOnboardingModal();
    });
    document.getElementById("collectionGridScroll")?.addEventListener("scroll", (ev) => {
      const ov = document.getElementById("collectionGridOverlay");
      if (state.collectionGrid.type === "person" && ov) {
        ov.classList.toggle("hero-visible", ev.target.scrollTop < 120);
      }
    }, { passive: true });
    bindSheetDismissDrag(document.getElementById("viewerInfoSheet"), closeDetailInfoSheet);
    bindSheetDismissDrag(document.getElementById("tabSettings"), closeSettingsSheet);
    document.getElementById("triageRefreshBtn").onclick = refreshActiveTriageQuery;
    document.getElementById("triageDeleteBtn").onclick = () => commitTriageSwipe("left");
    document.getElementById("triageSelectBtn").onclick = () => commitTriageSwipe("right");
    document.getElementById("triageOpenDetailBtn").onclick = () => openDetailFromTriage(false);
    document.getElementById("triageModeBtn").onclick = () =>
      setTriageMode(state.triageMode === "grid" ? "swipe" : "grid");
    document.getElementById("searchResultsMore").onclick = () => loadMoreSearchResults();
    document.getElementById("newPhotosPill").onclick = () => {
      refreshPhotos().then(scrollGalleryToNewest).catch((err) => showToast(errorText(err)));
    };
    document.getElementById("triageSearchPill").onclick = () => {
      state.triageSuspended = true;
      document.getElementById("triageOverlay").classList.add("hidden");
      openSearchOverlay(
        { keyword: state.triageQueryRaw || state.triageKeyword, people: state.triagePeople },
        { returnTo: "triage" }
      );
    };
    document.getElementById("triageRetrySearchBtn").onclick = () => {
      if (state.triageSelectedIds.length > 0 && state.triageIndex >= state.triagePhotos.length) {
        openDetailFromTriage(true);
      } else {
        state.triageOpenedFromSearch = true;
        closeTriageOverlay({ returnToSearch: true });
      }
    };

    // Screen 4 Detail Viewer actions + Filmstrip center synchronization (Annotations 9, 10, 11, 12, 13, 14)
    document.getElementById("viewerCloseBtn").onclick = closeViewer;
    document.getElementById("viewerArchiveBtn").onclick = () => {
      const p = state.viewerPhotosList[state.viewerIndex];
      if (p) openCollectionPicker([p.id]);
    };
    document.getElementById("viewerInfoBtn").onclick = openDetailInfoSheet;
    document.getElementById("viewerInfoCloseBtn").onclick = closeDetailInfoSheet;
    document.getElementById("viewerInfoBackdrop").onclick = (ev) => {
      if (ev.target.id === "viewerInfoBackdrop") closeDetailInfoSheet();
    };
    document.getElementById("viewerSearchPill").onclick = () => {
      const kw = state.viewerKeyword;
      const ppl = state.viewerPeople.slice();
      state.viewerSuspended = true;
      document.getElementById("viewerModal").classList.add("hidden");
      openSearchOverlay({ keyword: kw, people: ppl }, { returnTo: "viewer" });
    };
    document.getElementById("viewerShareBtn").onclick = () => {
      const p = state.viewerPhotosList[state.viewerIndex];
      if (p) sharePhotosByIds([p.id]);
    };
    document.getElementById("viewerBottomFavBtn").onclick = async () => {
      const p = state.viewerPhotosList[state.viewerIndex];
      if (!p) return;
      const nextFav = !p.is_favorite;
      await mutateCurrentPhoto({ favorite: nextFav });
      showToast(
        nextFav
          ? (state.lang === "zh" ? "已收藏" : "Added to Favorites")
          : (state.lang === "zh" ? "已取消收藏" : "Removed from Favorites"),
        {
          actionLabel: I18N[state.lang].undo,
          onAction: () => mutateCurrentPhoto({ favorite: !nextFav }),
          duration: 4500,
        }
      );
    };
    document.getElementById("viewerDeleteBtn").onclick = () => {
      const p = state.viewerPhotosList[state.viewerIndex];
      if (p) confirmRemoval([p.id]);
    };

    // Detail filmstrip horizontal scroll -> centered thumbnail drives main photo
    const filmstrip = document.getElementById("viewerFilmstrip");
    filmstrip.addEventListener("scroll", () => {
      if (filmstripProgrammatic || !state.viewerOpen) return;
      if (filmstripRaf) return;
      filmstripRaf = requestAnimationFrame(() => {
        filmstripRaf = null;
        const centerX = filmstrip.scrollLeft + filmstrip.clientWidth / 2;
        let bestIdx = state.viewerIndex;
        let bestDist = Infinity;
        Array.from(filmstrip.children).forEach((item, i) => {
          const itemCenter = item.offsetLeft + item.offsetWidth / 2;
          const dist = Math.abs(itemCenter - centerX);
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = i;
          }
        });
        if (bestIdx !== state.viewerIndex) {
          state.viewerIndex = bestIdx;
          renderDetailCurrent(false);
        }
      });
    }, { passive: true });

    // Detail stage gestures: 2-finger pinch (1..4x), pan when zoomed, double-tap (1x<->2.5x),
    // unzoomed swipe left/right (prev/next), swipe up (info), swipe down (close), tap (fullscreen) (N-04).
    const stage = document.getElementById("viewerStage");
    let stageStartX = 0;
    let stageStartY = 0;
    let stageStartTx = 0;
    let stageStartTy = 0;
    let pinchInitDist = 0;
    let pinchInitScale = 1;
    let stageMoved = false;
    let lastStageTapAt = 0;
    let singleTapTimer = null;

    const clampPan = (scale, tx, ty) => {
      const maxX = Math.max(0, (stage.clientWidth * (scale - 1)) / 2);
      const maxY = Math.max(0, (stage.clientHeight * (scale - 1)) / 2);
      return {
        tx: Math.max(-maxX, Math.min(maxX, tx)),
        ty: Math.max(-maxY, Math.min(maxY, ty)),
      };
    };

    stage.addEventListener("touchstart", (e) => {
      if (e.touches.length === 2) {
        clearTimeout(singleTapTimer);
        pinchInitDist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        pinchInitScale = state.viewerZoom.scale;
        stageMoved = true;
      } else if (e.touches.length === 1) {
        stageStartX = e.touches[0].clientX;
        stageStartY = e.touches[0].clientY;
        stageStartTx = state.viewerZoom.tx;
        stageStartTy = state.viewerZoom.ty;
        stageMoved = false;
      }
    }, { passive: true });

    stage.addEventListener("touchmove", (e) => {
      if (e.touches.length === 2 && pinchInitDist > 0) {
        e.preventDefault();
        const dist = Math.hypot(
          e.touches[0].clientX - e.touches[1].clientX,
          e.touches[0].clientY - e.touches[1].clientY
        );
        const nextScale = Math.max(1, Math.min(4, pinchInitScale * (dist / pinchInitDist)));
        const clamped = nextScale <= 1.01 ? { tx: 0, ty: 0 } : clampPan(nextScale, state.viewerZoom.tx, state.viewerZoom.ty);
        state.viewerZoom = { scale: nextScale, tx: clamped.tx, ty: clamped.ty };
        applyViewerZoomTransform(false);
        stageMoved = true;
      } else if (e.touches.length === 1) {
        const dx = e.touches[0].clientX - stageStartX;
        const dy = e.touches[0].clientY - stageStartY;
        if (Math.hypot(dx, dy) > 8) stageMoved = true;
        if (state.viewerZoom.scale > 1.02) {
          e.preventDefault();
          const clamped = clampPan(state.viewerZoom.scale, stageStartTx + dx, stageStartTy + dy);
          state.viewerZoom.tx = clamped.tx;
          state.viewerZoom.ty = clamped.ty;
          applyViewerZoomTransform(false);
        } else if (dy > 14 && Math.abs(dy) > Math.abs(dx)) {
          state.viewerZoom.ty = dy * 0.5;
          applyViewerZoomTransform(false);
        }
      }
    }, { passive: false });

    stage.addEventListener("touchend", (e) => {
      if (e.touches.length > 0) return;
      if (pinchInitDist > 0) {
        pinchInitDist = 0;
        if (state.viewerZoom.scale <= 1.04) {
          resetViewerZoom();
        }
        return;
      }
      const dx = e.changedTouches[0].clientX - stageStartX;
      const dy = e.changedTouches[0].clientY - stageStartY;
      if (!stageMoved) {
        const now = Date.now();
        if (now - lastStageTapAt < 280) {
          clearTimeout(singleTapTimer);
          lastStageTapAt = 0;
          if (state.viewerZoom.scale > 1.05) {
            state.viewerZoom = { scale: 1, tx: 0, ty: 0 };
          } else {
            state.viewerZoom = { scale: 2.5, tx: 0, ty: 0 };
          }
          applyViewerZoomTransform(true);
        } else {
          lastStageTapAt = now;
          singleTapTimer = setTimeout(() => {
            state.viewerChromeHidden = !state.viewerChromeHidden;
            document.getElementById("viewerModal").classList.toggle("chrome-hidden", state.viewerChromeHidden);
          }, 260);
        }
        return;
      }
      if (state.viewerZoom.scale <= 1.02) {
        if (dy > 70 && Math.abs(dy) > Math.abs(dx)) {
          resetViewerZoom();
          closeViewer();
          return;
        }
        if (state.viewerZoom.ty !== 0) {
          state.viewerZoom.ty = 0;
          applyViewerZoomTransform(true);
        }
        if (Math.abs(dy) > Math.abs(dx) && dy < -56) {
          openDetailInfoSheet();
        } else if (Math.abs(dx) > 45) {
          const next = state.viewerIndex + (dx < 0 ? 1 : -1);
          if (next >= 0 && next < state.viewerPhotosList.length) {
            state.viewerIndex = next;
            renderDetailCurrent(false);
            centerFilmstripOnIndex(next, true);
          }
        }
      }
    }, { passive: true });

    // Detail info sheet culling controls
    document.getElementById("viewerFavBtn").onclick = () => {
      const p = state.viewerPhotosList[state.viewerIndex];
      if (p) mutateCurrentPhoto({ favorite: !p.is_favorite });
    };
    document.querySelectorAll("#viewerStars .star-btn").forEach((b) => {
      b.onclick = () => {
        const s = Number(b.dataset.star);
        const p = state.viewerPhotosList[state.viewerIndex];
        if (p) mutateCurrentPhoto({ rating: Number(p.rating) === s ? 0 : s });
      };
    });
    document.getElementById("viewerRejectBtn").onclick = () => {
      const p = state.viewerPhotosList[state.viewerIndex];
      if (p) mutateCurrentPhoto({ rejected: !p.rejected });
    };

    // Screen 6 Organize + Cleanup Overlay + Settings Frosted Sheet (Annotation 15)
    document.querySelectorAll(".settings-trigger-btn").forEach((btn) => {
      btn.onclick = openSettingsSheet;
    });
    document.getElementById("closeSettingsBtn").onclick = closeSettingsSheet;
    document.getElementById("settingsBackdrop").onclick = (ev) => {
      if (ev.target.id === "settingsBackdrop") closeSettingsSheet();
    };
    document.getElementById("closeCleanupDrawerBtn").onclick = closeCleanupOverlay;

    // Cleanup & removal actions
    document.getElementById("purgeRejectedBtn").onclick = () => {
      const ids = (state.status && state.status.rejected_summary && state.status.rejected_summary.photo_ids) || [];
      confirmRemoval(ids);
    };
    document.getElementById("removeCancelBtn").onclick = closeRemoval;
    document.getElementById("removeConfirmBtn").onclick = removeFromIndex;
    document.getElementById("removeModal").onclick = (ev) => {
      if (ev.target.id === "removeModal") closeRemoval();
    };
    document.getElementById("removeModal").addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeRemoval();
      }
    });

    // Privacy: clear on-device face data with confirmation modal
    document.getElementById("clearFaceDataBtn").onclick = openClearFaceModal;
    document.getElementById("clearFaceCancelBtn").onclick = closeClearFaceModal;
    document.getElementById("clearFaceConfirmBtn").onclick = executeClearFaceData;
    document.getElementById("clearFaceModal").onclick = (ev) => {
      if (ev.target.id === "clearFaceModal") closeClearFaceModal();
    };
    document.getElementById("clearFaceModal").addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeClearFaceModal();
      }
    });

    // People recognition master switch (turning off wipes on-device face data)
    const faceToggle = document.getElementById("faceRecognitionToggle");
    faceToggle.addEventListener("change", async () => {
      const enable = faceToggle.checked;
      if (!enable) {
        const ok = await confirmDialog({
          title: state.lang === "zh" ? "关闭人物识别？" : "Turn off people recognition?",
          note: state.lang === "zh"
            ? "将删除本机所有人脸数据与人物分组，之后不再识别人物。照片本身不受影响。"
            : "All on-device face data and people groups will be deleted. Photos are not affected.",
          ok: state.lang === "zh" ? "关闭并删除" : "Turn off",
        });
        if (!ok) {
          faceToggle.checked = true;
          return;
        }
      }
      faceToggle.disabled = true;
      try {
        await bridgeCall("set_face_recognition", "POST", "/api/people/recognition", { enabled: enable });
        state.searchSelectedPeople = [];
        await Promise.all([refreshPeople(), refreshStatus()]);
        if (!enable) pruneDeletedPeopleFromArchives();
        renderOrganizeGrid();
        showToast(enable
          ? (state.lang === "zh" ? "已开启人物识别，正在整理" : "People recognition on, indexing…")
          : (state.lang === "zh" ? "已关闭人物识别并删除人脸数据" : "People recognition off; face data deleted"));
        if (enable) startIndex().catch(() => {});
      } catch (err) {
        faceToggle.checked = !enable;
        showToast(errorText(err));
      } finally {
        faceToggle.disabled = false;
      }
    });

    document.getElementById("restoreRemovedBtn").onclick = () => triggerRestoreRemoved();

    // Generic confirm dialog
    document.getElementById("confirmOkBtn").onclick = () => closeConfirmDialog(true);
    document.getElementById("confirmCancelBtn").onclick = () => closeConfirmDialog(false);
    document.getElementById("confirmModal").onclick = (ev) => {
      if (ev.target.id === "confirmModal") closeConfirmDialog(false);
    };
    document.getElementById("confirmModal").addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeConfirmDialog(false);
    });

    // Collection picker
    document.getElementById("collectionCancelBtn").onclick = closeCollectionPicker;
    document.getElementById("collectionCreateBtn").onclick = createCollectionFromPicker;
    document.getElementById("collectionModal").onclick = (ev) => {
      if (ev.target.id === "collectionModal") closeCollectionPicker();
    };
    const collectionInput = document.getElementById("collectionNameInput");
    let collectionComposing = false;
    collectionInput.addEventListener("compositionstart", () => { collectionComposing = true; });
    collectionInput.addEventListener("compositionend", () => { collectionComposing = false; });
    collectionInput.addEventListener("keydown", (ev) => {
      if (collectionComposing || ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Enter") {
        ev.preventDefault();
        createCollectionFromPicker();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        closeCollectionPicker();
      }
    });

    // Gallery scan & permissions
    async function runGalleryScan() {
      if (!canRead()) return syncGallery(true);
      if (state.scanProgress && state.scanProgress.running) {
        try {
          const prog = await bridgeCall("stop_scan", "POST", "/api/scan/stop");
          applyScanProgress(prog, false);
          showToast(state.lang === "zh" ? "正在暂停扫描…" : "Pausing scan…");
        } catch (err) {
          showToast(state.lang === "zh" ? `暂停失败：${errorText(err)}` : `Pause failed: ${errorText(err)}`);
        }
        return;
      }
      try {
        await startIndex();
      } catch (err) {
        showToast(state.lang === "zh" ? `启动扫描失败：${errorText(err)}` : `Scan failed: ${errorText(err)}`);
      }
    }

    document.getElementById("scanGalleryBtn").onclick = runGalleryScan;
    document.getElementById("resetFiltersBtn").onclick = () => {
      clearGalleryFilters();
      refreshPhotos();
    };
    document.getElementById("galleryAccessBtn").onclick = () =>
      state.access === "authorized" ? runGalleryScan() : syncGallery(true);
    document.getElementById("manageGalleryBtn").onclick = () => syncGallery(true);
    document.getElementById("systemSettingsBtn").onclick = () =>
      window.__TAURI__.core.invoke("open_gallery_settings").catch((err) => showToast(errorText(err)));
    document.getElementById("loadMorePhotos").onclick = () => refreshPhotos(true);
    document.getElementById("settingsScanBtn").onclick = runGalleryScan;
    document.getElementById("stopScanBtn").onclick = () => {
      runGalleryScan();
    };

    document.getElementById("recheckAccelBtn").onclick = async () => {
      try {
        await bridgeCall("run_self_check", "POST", "/api/self-check");
        await refreshStatus();
        showToast(state.lang === "zh" ? "硬件加速自检完成" : "Hardware self-check complete");
      } catch (err) {
        showToast(errorText(err));
      }
    };

    document.getElementById("checkUpdateBtn").onclick = async () => {
      const btn = document.getElementById("checkUpdateBtn");
      const statusEl = document.getElementById("updateStatusText");
      const actionRow = document.getElementById("updateActionRow");
      const metaEl = document.getElementById("updateVersionMeta");
      const dlLink = document.getElementById("downloadApkLink");

      btn.disabled = true;
      btn.textContent = state.lang === "zh" ? "检查中…" : "Checking…";
      statusEl.textContent = state.lang === "zh" ? "正在连接版本服务器…" : "Checking for updates…";
      try {
        const info = await bridgeCall("check_app_update", "GET", "/api/update/check");
        if (info.has_update) {
          statusEl.textContent = state.lang === "zh" ? `发现新版本 v${info.latest_version}` : `New version v${info.latest_version} available`;
          metaEl.textContent = info.apk_size_mb > 0 ? `${info.latest_tag} · ${info.apk_size_mb} MB` : info.latest_tag;
          const rawUrl = String(info.download_url || info.release_url || "").trim();
          if (/^https:\/\//i.test(rawUrl)) {
            dlLink.href = rawUrl;
            dlLink.classList.remove("hidden");
          } else {
            dlLink.removeAttribute("href");
            dlLink.classList.add("hidden");
          }
          dlLink.textContent = state.lang === "zh" ? "下载新版安装包" : "Download APK";
          actionRow.classList.remove("hidden");
        } else {
          statusEl.textContent = state.lang === "zh" ? `已是最新版本（v${info.current_version}）` : `Up to date (v${info.current_version})`;
          actionRow.classList.add("hidden");
        }
      } catch (err) {
        statusEl.textContent = errorText(err);
        actionRow.classList.add("hidden");
      } finally {
        btn.disabled = false;
        btn.textContent = I18N[state.lang].check_update;
      }
    };

    async function pushDevicePatch(patch) {
      try {
        const next = { ...((state.status && state.status.device) || {}), ...patch };
        await bridgeCall("set_device_state", "POST", "/api/device", next);
        await refreshStatus();
      } catch (err) {
        showToast(errorText(err));
      }
    }

    document.getElementById("chargingOnlyToggle").addEventListener("change", (ev) => {
      pushDevicePatch({ charging_only_backfill: ev.target.checked });
    });

    document.querySelectorAll("#thermalSeg .seg-btn").forEach((b) => {
      b.onclick = () => pushDevicePatch({ thermal: b.dataset.thermal });
    });

    document.getElementById("themeToggleBtn").onclick = () => {
      state.theme = state.theme === "dark" ? "light" : "dark";
      saveStoredPref(THEME_STORAGE_KEY, state.theme);
      applyThemeVisual();
      applyLanguage();
    };

    document.getElementById("langToggleBtn").onclick = () => {
      state.lang = state.lang === "zh" ? "en" : "zh";
      saveStoredPref(LANG_STORAGE_KEY, state.lang);
      applyLanguage();
    };

    // Global Escape dismissal for desktop/keyboard accessibility
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || ev.isComposing || ev.keyCode === 229) return;
      popTopLayer();
    });

    const renameModal = document.getElementById("renameModal");
    const renameInput = document.getElementById("renameInput");
    let renameComposing = false;
    renameInput.addEventListener("compositionstart", () => {
      renameComposing = true;
    });
    renameInput.addEventListener("compositionend", () => {
      renameComposing = false;
    });
    renameInput.addEventListener("keydown", (ev) => {
      if (renameComposing || ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Enter") {
        ev.preventDefault();
        saveRenameModal();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        closeRenameModal();
      }
    });
    renameModal.onclick = (ev) => {
      if (ev.target.id === "renameModal") closeRenameModal();
    };
    document.getElementById("renameCancelBtn").onclick = closeRenameModal;
    document.getElementById("renameSaveBtn").onclick = saveRenameModal;

    // Phase 3 bindings: photo filter bar, default columns, select mode, albums, collection grid, person home, multi-select, action sheet, merge modal
    document.querySelectorAll("#photoFilterBar .filter-pill").forEach((chip) => {
      chip.onclick = () => {
        const kind = chip.dataset.filter;
        state.filters.favorites_only = kind === "favorites";
        state.filters.screenshots_only = kind === "screenshots";
        state.filters.orientation = kind === "landscape" || kind === "portrait" ? kind : "";
        state.filters.ym = "";
        state.filters.color = "";
        state.filters.album = "";
        state.photosScrollY = 0;
        syncPhotoFilterBar();
        renderActiveFilterChip();
        refreshPhotos();
      };
    });

    document.querySelectorAll("#defaultZoomSeg .seg-btn").forEach((btn) => {
      btn.onclick = () => setZoomLevel(Number(btn.dataset.zoom), true);
    });

    document.getElementById("photosSelectBtn").onclick = () => {
      if (state.multiSelect.active) exitMultiSelect();
      else enterMultiSelect("photos");
    };

    document.getElementById("newCollectionBtn").onclick = () => openCollectionPicker([]);

    document.getElementById("peopleEmptyActionBtn").onclick = async () => {
      try {
        await bridgeCall("set_face_recognition", "POST", "/api/people/recognition", { enabled: true });
        await Promise.all([refreshStatus(), refreshPeople()]);
        showToast(state.lang === "zh" ? "已开启人物识别，正在分析" : "People recognition on, analyzing…");
        startIndex().catch(() => {});
      } catch (err) {
        showToast(errorText(err));
      }
    };

    document.getElementById("openHiddenPeopleBtn").onclick = () => openHiddenPeopleSheet();

    // Collection grid overlay & Person Home actions
    document.getElementById("collectionGridBackBtn").onclick = closeCollectionGrid;
    document.getElementById("collectionGridMore").onclick = () => reloadCollectionGrid(true);
    document.getElementById("collectionGridSelectBtn").onclick = () => {
      if (state.multiSelect.active) exitMultiSelect();
      else enterMultiSelect("collectionGrid");
    };
    document.getElementById("collectionGridMenuBtn").onclick = () => {
      const coll = state.collections.find((c) => c.id === state.collectionGrid.id);
      if (coll) openCollectionMenu(coll);
    };
    document.getElementById("personRenameBtn").onclick = () => {
      if (state.collectionGrid.person) openRenameModal(state.collectionGrid.person);
    };
    document.getElementById("personMergeBtn").onclick = () => {
      if (state.collectionGrid.person) openPersonMergeModal(state.collectionGrid.person);
    };
    document.getElementById("personHideBtn").onclick = async () => {
      const person = state.collectionGrid.person;
      if (!person) return;
      const ok = await confirmDialog({
        title: state.lang === "zh" ? `隐藏「${formatPersonName(person)}」？` : `Hide "${formatPersonName(person)}"?`,
        note: state.lang === "zh" ? "隐藏后可在人物页底部随时恢复显示。" : "You can unhide anytime from the bottom of People.",
        ok: state.lang === "zh" ? "隐藏" : "Hide",
        danger: false,
      });
      if (!ok) return;
      try {
        await bridgeCall("set_person_hidden", "POST", `/api/people/${person.id}/hide`, {
          person_id: person.id,
          hidden: true,
        });
        closeCollectionGrid();
        await Promise.all([refreshPeople(), refreshStatus()]);
        showToast(state.lang === "zh" ? "已隐藏人物" : "Person hidden");
      } catch (err) {
        showToast(errorText(err));
      }
    };
    document.getElementById("rejectedDeleteAllBtn").onclick = () => {
      const ids = state.collectionGrid.photos.map((p) => p.id);
      if (ids.length) confirmRemoval(ids);
    };
    document.getElementById("rejectedRestoreAllBtn").onclick = async () => {
      const ids = state.collectionGrid.photos.map((p) => p.id);
      if (!ids.length) return;
      try {
        await Promise.all(ids.map((id) =>
          bridgeCall("update_cull", "POST", `/api/cull/${id}`, { photo_id: id, rejected: false })
        ));
        await Promise.all([refreshStatus(), refreshPhotos(), reloadCollectionGrid(false)]);
        showToast(state.lang === "zh" ? "已全部取消待删除标记" : "Cleared all deletion flags");
      } catch (err) {
        showToast(errorText(err));
      }
    };

    // Multi-select header & bar actions
    document.getElementById("msCancelBtn").onclick = exitMultiSelect;
    document.getElementById("msSelectAllBtn").onclick = () => {
      const pool = getActiveMultiSelectIdsPool();
      if (state.multiSelect.selectedIds.size >= pool.length && pool.length > 0) {
        state.multiSelect.selectedIds.clear();
      } else {
        pool.forEach((id) => state.multiSelect.selectedIds.add(id));
      }
      syncMultiSelectChrome();
      syncMultiSelectTileClasses();
    };
    document.getElementById("msShareBtn").onclick = () => sharePhotosByIds(Array.from(state.multiSelect.selectedIds));
    document.getElementById("msFavBtn").onclick = async () => {
      const ids = Array.from(state.multiSelect.selectedIds);
      if (!ids.length) return;
      try {
        await Promise.all(ids.map((id) =>
          bridgeCall("update_cull", "POST", `/api/cull/${id}`, { photo_id: id, favorite: true })
        ));
        ids.forEach((id) => {
          const p = state.photos.find((x) => x.id === id);
          if (p) { p.is_favorite = true; updateGalleryTile(p); }
        });
        exitMultiSelect();
        await refreshStatus();
        showToast(
          state.lang === "zh" ? `已收藏 ${ids.length} 张` : `Favorited ${pluralPhotos(ids.length)}`,
          {
            actionLabel: I18N[state.lang].undo,
            onAction: async () => {
              await Promise.all(ids.map((id) =>
                bridgeCall("update_cull", "POST", `/api/cull/${id}`, { photo_id: id, favorite: false })
              ));
              await Promise.all([refreshStatus(), refreshPhotos()]);
            },
            duration: 4500,
          }
        );
      } catch (err) {
        showToast(errorText(err));
      }
    };
    document.getElementById("msCollectBtn").onclick = () => openCollectionPicker(Array.from(state.multiSelect.selectedIds));
    document.getElementById("msRemoveFromContextBtn").onclick = async () => {
      const ids = Array.from(state.multiSelect.selectedIds);
      if (!ids.length) return;
      const cg = state.collectionGrid;
      try {
        if (cg.type === "collection") {
          await bridgeCall("update_collection_photos", "POST", `/api/collections/${cg.id}/photos`, {
            collection_id: cg.id,
            add_ids: [],
            remove_ids: ids,
          });
          await refreshCollections();
          showToast(state.lang === "zh" ? `已从合集移出 ${ids.length} 张` : `Removed ${pluralPhotos(ids.length)}`);
        } else if (cg.type === "person") {
          await bridgeCall("remove_photos_from_person", "POST", `/api/people/${cg.id}/remove-photos`, {
            person_id: cg.id,
            photo_ids: ids,
          });
          await Promise.all([refreshPeople(), refreshStatus()]);
          showToast(state.lang === "zh" ? `已从此人物移出 ${ids.length} 张` : `Unlinked ${pluralPhotos(ids.length)}`);
        }
        exitMultiSelect();
        await reloadCollectionGrid(false);
      } catch (err) {
        showToast(errorText(err));
      }
    };
    document.getElementById("msDeleteBtn").onclick = () => confirmRemoval(Array.from(state.multiSelect.selectedIds));

    // Drag-to-select across tiles while in multi-select mode (A-04)
    const bindDragSelect = (container) => {
      if (!container) return;
      container.addEventListener("touchmove", (ev) => {
        if (!state.multiSelect.active || ev.touches.length !== 1) return;
        const touch = ev.touches[0];
        const el = document.elementFromPoint(touch.clientX, touch.clientY);
        const tile = el && el.closest ? el.closest("[data-pid]") : null;
        if (!tile) return;
        const pid = Number(tile.dataset.pid);
        if (!Number.isFinite(pid) || pid === state.multiSelect.lastHoverId) return;
        state.multiSelect.lastHoverId = pid;
        if (!state.multiSelect.selectedIds.has(pid)) {
          state.multiSelect.selectedIds.add(pid);
          syncMultiSelectChrome();
          syncMultiSelectTileClasses();
        }
      }, { passive: true });
      container.addEventListener("touchend", () => {
        state.multiSelect.lastHoverId = null;
      }, { passive: true });
    };
    bindDragSelect(document.getElementById("photoGrid"));
    bindDragSelect(document.getElementById("collectionGridTiles"));
    bindDragSelect(document.getElementById("searchResultsGrid"));

    // Action sheet & merge modal dismiss
    document.getElementById("actionSheetCancelBtn").onclick = closeActionSheet;
    document.getElementById("actionSheetModal").onclick = (ev) => {
      if (ev.target.id === "actionSheetModal") closeActionSheet();
    };
    document.getElementById("personMergeCancelBtn").onclick = closePersonMergeModal;
    document.getElementById("personMergeModal").onclick = (ev) => {
      if (ev.target.id === "personMergeModal") closePersonMergeModal();
    };
  }

  function syncPhotoFilterBar() {
    const f = state.filters;
    let active = "all";
    if (f.favorites_only) active = "favorites";
    else if (f.screenshots_only) active = "screenshots";
    else if (f.orientation === "landscape") active = "landscape";
    else if (f.orientation === "portrait") active = "portrait";
    document.querySelectorAll("#photoFilterBar .filter-pill").forEach((chip) => {
      chip.classList.toggle("active", chip.dataset.filter === active);
    });
  }

  function popTopLayer() {
    const isVis = (id) => {
      const node = document.getElementById(id);
      return Boolean(node && !node.classList.contains("hidden"));
    };
    if (isVis("confirmModal")) closeConfirmDialog(false);
    else if (isVis("onboardingModal")) closeOnboardingModal();
    else if (isVis("actionSheetModal")) closeActionSheet();
    else if (isVis("personMergeModal")) closePersonMergeModal();
    else if (isVis("collectionModal")) closeCollectionPicker();
    else if (isVis("clearFaceModal")) closeClearFaceModal();
    else if (isVis("removeModal")) closeRemoval();
    else if (isVis("renameModal")) closeRenameModal();
    else if (isVis("settingsBackdrop")) closeSettingsSheet();
    else if (isVis("viewerInfoBackdrop")) closeDetailInfoSheet();
    else if (isVis("viewerModal")) closeViewer();
    else if (state.multiSelect.active) exitMultiSelect();
    else if (isVis("triageOverlay")) closeTriageOverlay({ returnToSearch: true });
    else if (isVis("collectionGridOverlay")) closeCollectionGrid();
    else if (isVis("searchOverlay")) closeSearchOverlay();
    else if (isVis("cleanupDrawer")) closeCleanupOverlay();
    else if (state.activeTab !== "tabPhotos") switchTab("tabPhotos");
    else return false;
    return true;
  }

  function bindAndroidBack() {
    const app = window.__TAURI__.app;
    if (!app || !app.onBackButtonPress) return;
    const watchedIds = [
      "confirmModal",
      "onboardingModal",
      "actionSheetModal",
      "personMergeModal",
      "collectionModal",
      "clearFaceModal",
      "removeModal",
      "renameModal",
      "settingsBackdrop",
      "viewerInfoBackdrop",
      "viewerModal",
      "multiSelectBar",
      "triageOverlay",
      "collectionGridOverlay",
      "searchOverlay",
      "cleanupDrawer",
      "tabPhotos",
    ];
    const watched = watchedIds.map((id) => document.getElementById(id)).filter(Boolean);
    const isVis = (node) => Boolean(node && !node.classList.contains("hidden"));
    let listener = null;

    const update = () => {
      const required =
        watched.some((n) => n.id !== "tabPhotos" && isVis(n)) ||
        state.multiSelect.active ||
        state.activeTab !== "tabPhotos";
      if (required && !listener) {
        listener = app.onBackButtonPress(() => popTopLayer()).catch(() => null);
      } else if (!required && listener) {
        listener.then((handle) => handle && handle.unregister()).catch(() => {});
        listener = null;
      }
    };

    const observer = new MutationObserver(update);
    watched.forEach((node) =>
      observer.observe(node, { attributes: true, attributeFilter: ["class"] })
    );
  }

  async function init() {
    bindEvents();
    applyLanguage();
    renderOrganizeGrid();
    renderPeopleOrbit();
    syncLayerAccessibility();

    if (isTauri && window.__TAURI__.event && window.__TAURI__.event.listen) {
      await window.__TAURI__.event.listen("aperdex://scan-progress", (ev) => {
        if (ev && ev.payload) applyScanProgress(ev.payload, false);
      });
      await window.__TAURI__.event.listen("aperdex://scan-complete", (ev) => {
        if (ev && ev.payload) applyScanProgress(ev.payload, true);
      });
      await window.__TAURI__.event.listen("aperdex://models-ready", () => {
        refreshStatus().catch(() => {});
      });
    }

    if (nativeGallery) {
      document.getElementById("chargingOnlyToggle").closest("article").classList.add("hidden");
      bindAndroidBack();
      document.addEventListener("visibilitychange", () => {
        if (!document.hidden) syncGallery();
      });
      await syncGallery();
      return;
    }

    await Promise.allSettled([
      refreshStatus(),
      refreshCollections(),
      refreshPhotos(),
      refreshTimeline(),
      refreshPeople(),
      refreshCleanup(),
    ]);

    if (isTauri && state.status && state.status.total_photos === 0 && !(state.scanProgress && state.scanProgress.running)) {
      try {
        const prog = await window.__TAURI__.core.invoke("scan_device_gallery");
        applyScanProgress(prog, false);
      } catch (_) {}
    }
  }

  init().catch((err) => {
    console.error("Aperdex Mobile init error:", err);
    showToast(`初始化失败：${errorText(err)}`);
  });
})();
