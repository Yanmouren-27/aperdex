(() => {
  const isTauri = Boolean(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke);
  const ARCHIVES_STORAGE_KEY = "aperdex.mobile.archives.v1";
  const ZOOM_LEVELS = [2, 3, 5, 20];

  const state = {
    lang: "zh",
    theme: "light",
    activeTab: "tabPhotos",
    zoomLevel: 2,
    initialBottomScrolled: false,
    photosScrollY: null,
    filters: {
      q: "",
      favorites_only: false,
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
    similarGroups: [],
    timeline: [],
    status: null,
    scanProgress: null,
    lastIndexedRefreshCount: 0,
    pendingRescanAfterCurrent: false,
    archives: loadStoredArchives(),

    // Screen 2 Search state
    searchOpen: false,
    searchSelectedPeople: [],
    searchSubmitting: false,

    // Screen 3 Triage state
    triageOpen: false,
    triagePhotos: [],
    triageIndex: 0,
    triageSelectedIds: [],
    triageQueryRaw: "",
    triageKeyword: "",
    triagePeople: [],
    triageHintsDismissed: false,
    triageAnimating: false,
    // Search results open as a grid; card triage is an opt-in "快速整理" mode.
    triageMode: "grid",
    triageHistory: [],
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
    viewerPhotosList: [],
    viewerIndex: -1,
    viewerKeyword: "",
    viewerPeople: [],
    viewerSourceLabel: "",
    viewerArchiveId: null,
    viewerInfoOpen: false,
    refreshAfterViewer: false,

    // Settings & Modals
    settingsOpen: false,
    renamePersonId: null,
    clearingFaceData: false,
  };

  const I18N = {
    zh: {
      recent_title: "最近",
      people_title: "人物",
      people_empty_hint: "暂未识别到人物分组",
      organize_title: "整理",
      search_title: "搜索",
      detail_sheet_title: "详情",
      cleanup_title: "清理",
      collapse: "收起",
      pause: "暂停",
      scan_local_gallery: "扫描本机相册",
      clear_filters: "清除筛选",
      reclaim_label: "已标记的废片",
      cleanup_note: "仅移除本机索引，系统相册原图会保留。移除后重新扫描也不会再加入。",
      purge_rejected: "从索引移除废片",
      similar_empty: "尚未发现相似连拍",
      photo_set: "照片集",
      done: "完成",
      meta_filename: "文件名",
      meta_date: "时间",
      meta_album: "相册",
      meta_gear: "器材",
      meta_exposure: "参数",
      meta_specs: "规格",
      remove_note: "系统相册原图会保留，收藏和评分将一并移除。重新扫描也不会再加入，可在设置中恢复。",
      cancel: "取消",
      save: "保存",
      close: "关闭",
      remove_confirm: "移除索引",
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
      undo: "撤销",
      face_recognition_toggle: "人物识别",
      restore_removed_hint: "移除的照片不会在重新扫描时回来",
      restore_removed_btn: "恢复已移除照片",
      add_to_collection: "加入合集",
      create_collection: "新建",
    },
    en: {
      recent_title: "Recent",
      people_title: "People",
      people_empty_hint: "No people grouped yet",
      organize_title: "Organize",
      search_title: "Search",
      detail_sheet_title: "Details",
      cleanup_title: "Cleanup",
      collapse: "Close",
      pause: "Pause",
      scan_local_gallery: "Scan local gallery",
      clear_filters: "Clear filters",
      reclaim_label: "Rejected photos",
      cleanup_note: "Only index entries are removed. Originals stay in your gallery and will not be re-added by later scans.",
      purge_rejected: "Remove rejected photos from index",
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
      undo: "Undo",
      face_recognition_toggle: "People recognition",
      restore_removed_hint: "Removed photos stay out of later scans",
      restore_removed_btn: "Restore removed photos",
      add_to_collection: "Add to collection",
      create_collection: "Create",
    },
  };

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
  // `action` = { label, onClick } renders an inline button (e.g. 撤销).
  function showToast(msg, action = null) {
    const el = document.getElementById("toast");
    if (!el) return;
    const textEl = document.getElementById("toastText");
    const actionBtn = document.getElementById("toastActionBtn");
    if (textEl) textEl.textContent = msg;
    else el.textContent = msg;
    if (actionBtn) {
      actionBtn.classList.toggle("hidden", !action);
      actionBtn.textContent = action ? action.label : "";
      actionBtn.onclick = action
        ? () => {
            el.classList.add("hidden");
            action.onClick();
          }
        : null;
    }
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), action ? 4200 : 2200);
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
    document.getElementById("confirmCancelBtn").focus();
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  function closeConfirmDialog(result) {
    document.getElementById("confirmModal").classList.add("hidden");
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
  // Extract crisp semantic keywords (not full sentence), strip person names from text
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
      [person.name, person.display_name].forEach((n) => {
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
      const dot = document.createElement("span");
      dot.className = "inline-avatar-dot";
      dot.title = person.display_name || person.name || "";
      if (person.cover_face_id != null || person.cover_photo_id != null) {
        const img = document.createElement("img");
        img.alt = person.display_name || "";
        setPersonAvatarImg(img, person);
        dot.appendChild(img);
      } else {
        dot.textContent = String(person.display_name || person.name || "人").slice(0, 1);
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

  function buildSearchUrl(params, offset, limit = 120) {
    const p = new URLSearchParams();
    if (params.q) p.set("q", params.q);
    if (params.favorites_only) p.set("favorites", "1");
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
    if (!badge || !text) return;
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

    // Figma Annotation 2: 长按图片进入详情页 (also supports crisp single tap on Recent)
    const openThisDetail = () => {
      openDetailViewer({
        photos: orderedPhotos,
        index: orderedIdx,
        keyword: "",
        people: [],
        sourceLabel: state.lang === "zh" ? "最近" : "Recent",
      });
    };
    attachLongPress(tile, {
      onLongPress: openThisDetail,
      onTap: openThisDetail,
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
      f.q || f.favorites_only || f.cull || f.orientation || f.color || f.ym || f.person_id
    );
  }

  function clearGalleryFilters() {
    state.filters = {
      q: "",
      favorites_only: false,
      cull: "",
      orientation: "",
      color: "",
      ym: "",
      person_id: null,
      person_name: "",
    };
    state.photosScrollY = 0;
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
        closeSearchOverlay();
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
        const selected = state.searchSelectedPeople.some((sp) => sp.id === person.id);
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `rec-person-btn${selected ? " selected" : ""}`;
        btn.setAttribute("aria-label", person.display_name || `人物 ${person.id}`);
        btn.setAttribute("aria-pressed", selected ? "true" : "false");

        if (person.cover_face_id != null || person.cover_photo_id != null) {
          const img = document.createElement("img");
          img.alt = person.display_name || "";
          setPersonAvatarImg(img, person);
          btn.appendChild(img);
        } else {
          const fb = document.createElement("span");
          fb.className = "rec-person-fallback";
          fb.textContent = String(person.display_name || "人").slice(0, 2);
          btn.appendChild(fb);
        }
        if (selected) {
          const ck = document.createElement("span");
          ck.className = "rec-person-check";
          ck.textContent = "✓";
          btn.appendChild(ck);
        }

        btn.onclick = () => {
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

  function openSearchOverlay(prefill = null) {
    state.searchOpen = true;
    const input = document.getElementById("searchInput");
    if (prefill) {
      input.value = prefill.keyword || "";
      state.searchSelectedPeople = Array.isArray(prefill.people) ? prefill.people.slice() : [];
    } else {
      input.value = "";
      state.searchSelectedPeople = [];
    }
    syncSearchClearButton();
    renderSearchRecommend();
    document.getElementById("searchOverlay").classList.remove("hidden");
    syncBottomNavVisibility();
    requestAnimationFrame(() => input.focus());
  }

  function closeSearchOverlay() {
    state.searchOpen = false;
    document.getElementById("searchInput").blur();
    document.getElementById("searchOverlay").classList.add("hidden");
    syncBottomNavVisibility();
  }

  function syncBottomNavVisibility() {
    const hide = state.searchOpen || state.triageOpen || state.viewerOpen || state.settingsOpen;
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
      const extracted = extractQueryPill(rawQuery, state.searchSelectedPeople);
      const fromRect = document.getElementById("searchInputWrap").getBoundingClientRect();
      const hadSoftKeyboard = Boolean(
        window.visualViewport && window.innerHeight - window.visualViewport.height > 120
      );
      // Start dismissing soft keyboard early while the query runs in parallel
      input.blur();

      // Prepare Screen 3 underneath so we know the exact destination rect
      const triageEl = document.getElementById("triageOverlay");
      state.triageQueryRaw = rawQuery;
      state.triageKeyword = extracted.keyword;
      state.triagePeople = extracted.people;
      state.triageIndex = 0;
      state.triageSelectedIds = [];
      state.triageHistory = [];
      state.triagePhotos = [];
      state.triageMode = "grid";
      state.searchHasMore = false;
      state.searchTotal = 0;

      syncInteractivePill(
        document.getElementById("triageKeywordText"),
        document.getElementById("triageAvatars"),
        extracted.keyword,
        extracted.people
      );

      // Fetch matching photos (if offline/static preview, filter local state.photos gracefully)
      let matched = [];
      const personIds = extracted.people.map((p) => p.id);
      const primaryPersonId = personIds.length === 1 ? personIds[0] : null;
      state.searchParams = { q: extracted.searchQuery, person_id: primaryPersonId, person_ids: personIds };
      try {
        const res = await queryPhotosBackend(state.searchParams, 0, 120);
        matched = res.results || [];
        state.searchHasMore = Boolean(res.has_more && matched.length);
        state.searchTotal = res.total_in_scope == null ? matched.length : res.total_in_scope;
      } catch (err) {
        if (extracted.people.length > 0) {
          showToast(errorText(err));
          matched = [];
        } else {
          // Fallback local substring match when backend is unavailable
          const kw = (extracted.searchQuery || "").toLowerCase();
          matched = state.photos.filter((p) => {
            const hay = `${p.filename || ""} ${p.album_name || ""} ${p.taken_at || ""}`.toLowerCase();
            return !kw || hay.includes(kw);
          });
        }
      }
      state.triagePhotos = matched;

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
      tile.setAttribute("role", "listitem");
      tile.setAttribute("aria-label", p.filename || `Photo ${p.id}`);
      const img = document.createElement("img");
      img.src = thumbUrl(p.id);
      img.alt = p.filename || "";
      img.loading = "lazy";
      attachFallback(img, p.id, false);
      tile.appendChild(img);
      tile.onclick = () =>
        openDetailViewer({
          photos: list,
          index: idx,
          keyword: state.triageKeyword,
          people: state.triagePeople,
          sourceLabel: state.triageKeyword || state.triageQueryRaw || (state.lang === "zh" ? "搜索结果" : "Search Results"),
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
  }

  // ==================== SCREEN 3: 筛选 SWIPE TRIAGE ====================
  function renderTriageStack() {
    const front = document.getElementById("triageCardFront");
    const back = document.getElementById("triageCardBack");
    const empty = document.getElementById("triageEmpty");
    const progress = document.getElementById("triageProgressPill");
    const openDetailBtn = document.getElementById("triageOpenDetailBtn");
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
    hintLeft.classList.remove("is-hot-left");
    hintRight.classList.remove("is-hot-right");
    hintLeft.classList.toggle("is-faded", state.triageHintsDismissed);
    hintRight.classList.toggle("is-faded", state.triageHintsDismissed);

    if (!current) {
      front.classList.add("hidden");
      back.classList.add("hidden");
      progress.classList.add("hidden");
      openDetailBtn.classList.toggle("hidden", state.triageSelectedIds.length === 0 && list.length === 0);
      empty.classList.remove("hidden");
      if (list.length > 0 && idx >= list.length) {
        document.getElementById("triageEmptyTitle").textContent =
          state.triageSelectedIds.length > 0
            ? (state.lang === "zh"
                ? `已保留 ${state.triageSelectedIds.length} 张照片`
                : `Kept ${state.triageSelectedIds.length} photos`)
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

    const entry = {
      index: state.triageIndex,
      id: current.id,
      direction,
      prevRejected: Boolean(current.rejected),
    };
    state.triageHistory.push(entry);
    if (direction === "right") {
      // Right = keep for this session only. Nothing is written, so a swipe
      // can never silently change favorites.
      if (!state.triageSelectedIds.includes(current.id)) state.triageSelectedIds.push(current.id);
    } else {
      // Left = mark as 废片 (reversible). Photos are only removed later after
      // an explicit preview + confirm in Organize.
      writeTriageReject(current, true).catch((err) => {
        state.triageHistory = state.triageHistory.filter((h) => h !== entry);
        if (state.triageOpen && state.triageIndex === entry.index + 1) {
          state.triageIndex = entry.index;
          renderTriageStack();
        }
        syncTriageUndoButton();
        showToast(state.lang === "zh" ? `未能标记，已恢复：${errorText(err)}` : `Could not mark, restored: ${errorText(err)}`);
      });
    }
    syncTriageUndoButton();

    clearTimeout(triageSwipeTimer);
    triageSwipeTimer = setTimeout(() => {
      triageSwipeTimer = null;
      state.triageAnimating = false;
      if (!state.triageOpen) return;
      state.triageIndex += 1;
      renderTriageStack();
    }, 220);
  }

  async function writeTriageReject(photo, rejected) {
    await bridgeCall("update_cull", "POST", `/api/cull/${photo.id}`, { photo_id: photo.id, rejected });
    photo.rejected = rejected;
    const local = state.photos.find((p) => p.id === photo.id);
    if (local) {
      local.rejected = rejected;
      updateGalleryTile(local);
    }
    refreshStatus().catch(() => {});
  }

  async function undoTriageSwipe() {
    if (state.triageAnimating) return;
    const entry = state.triageHistory.pop();
    if (!entry) return;
    state.triageIndex = entry.index;
    if (entry.direction === "right") {
      state.triageSelectedIds = state.triageSelectedIds.filter((id) => id !== entry.id);
    } else {
      const photo = state.triagePhotos.find((p) => p.id === entry.id);
      if (photo) {
        writeTriageReject(photo, entry.prevRejected).catch((err) => showToast(errorText(err)));
      }
    }
    renderTriageStack();
    syncTriageUndoButton();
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

  function closeTriageOverlay() {
    clearTimeout(triageSwipeTimer);
    triageSwipeTimer = null;
    state.triageAnimating = false;
    state.triageOpen = false;
    document.getElementById("triageOverlay").classList.add("hidden");
    closeCollectionPicker();
    syncBottomNavVisibility();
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

    const endDrag = () => {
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
      }
    };

    card.addEventListener("pointerup", endDrag);
    card.addEventListener("pointercancel", endDrag);
    card.addEventListener("contextmenu", (ev) => ev.preventDefault());
  }

  // ==================== SCREEN 4: 详情 VIEWER + CENTERED FILMSTRIP + ARCHIVE ====================
  let filmstripProgrammatic = false;
  let filmstripRaf = null;

  function openDetailViewer({ photos, index = 0, keyword = "", people = [], sourceLabel = "", archiveId = null }) {
    if (!photos || !photos.length) return;
    state.viewerOpen = true;
    state.viewerPhotosList = photos.slice();
    state.viewerIndex = Math.max(0, Math.min(index, state.viewerPhotosList.length - 1));
    state.viewerKeyword = keyword || "";
    state.viewerPeople = Array.isArray(people) ? people.slice() : [];
    state.viewerSourceLabel = sourceLabel || "";
    state.viewerArchiveId = archiveId;
    state.viewerInfoOpen = false;

    document.getElementById("viewerInfoBackdrop").classList.add("hidden");
    document.getElementById("viewerModal").classList.remove("hidden");
    syncBottomNavVisibility();

    renderDetailFilmstrip();
    renderDetailCurrent(true);
  }

  function closeViewer() {
    state.viewerOpen = false;
    state.viewerInfoOpen = false;
    document.getElementById("viewerModal").classList.add("hidden");
    document.getElementById("viewerInfoBackdrop").classList.add("hidden");
    const img = document.getElementById("viewerImg");
    img.onerror = null;
    delete img.dataset.photoId;
    img.removeAttribute("src");
    state.viewerIndex = -1;
    state.viewerPhotosList = [];
    syncBottomNavVisibility();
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
      delete viewerImg.dataset.fallbackDone;
      viewerImg.dataset.photoId = String(p.id);
      attachFallback(viewerImg, p.id, true);
      viewerImg.src = fullUrl(p.id);
      viewerImg.alt = p.filename || "";
    }

    document.getElementById("viewerLocationText").textContent = getPhotoLocationLabel(p);
    document.getElementById("viewerTimeText").textContent = formatShortTime(p.taken_at) || `${state.viewerIndex + 1} / ${state.viewerPhotosList.length}`;

    syncInteractivePill(
      document.getElementById("viewerKeywordText"),
      document.getElementById("viewerAvatars"),
      state.viewerKeyword || state.viewerSourceLabel,
      state.viewerPeople
    );

    // Highlight the collection button when this photo already belongs to one
    const inCollection = state.archives.some((a) => (a.photoIds || []).includes(p.id));
    document.getElementById("viewerArchiveBtn").classList.toggle("is-archived", inCollection);

    syncFilmstripActiveClass();
    if (scrollStrip) {
      requestAnimationFrame(() => centerFilmstripOnIndex(state.viewerIndex, false));
    }

    // Sync detail info sheet fields (详细详情页)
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
      ? (state.lang === "zh" ? "取消废片" : "Unreject")
      : (state.lang === "zh" ? "废片" : "Reject");

    const pal = document.getElementById("viewerPalette");
    pal.innerHTML = "";
    (p.palette || []).slice(0, 5).forEach((hex) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "viewer-swatch";
      btn.style.background = hex;
      btn.setAttribute("aria-label", hex);
      btn.onclick = () => {
        closeViewer();
        if (state.triageOpen) closeTriageOverlay();
        state.filters.color = hex;
        state.photosScrollY = 0;
        renderActiveFilterChip();
        switchTab("tabPhotos");
        refreshPhotos();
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
  }

  // Top-right button: add the CURRENT photo to a collection (not the whole list).
  function openCollectionPicker(ids) {
    const targetIds = (ids || []).filter((id) => id != null);
    if (!targetIds.length) return;
    state.collectionTargetIds = targetIds;
    renderCollectionPicker();
    document.getElementById("collectionNameInput").value = "";
    document.getElementById("collectionModal").classList.remove("hidden");
  }

  function closeCollectionPicker() {
    state.collectionTargetIds = [];
    document.getElementById("collectionModal").classList.add("hidden");
  }

  function renderCollectionPicker() {
    const list = document.getElementById("collectionList");
    list.innerHTML = "";
    const ids = state.collectionTargetIds;
    if (!state.archives.length) {
      const empty = document.createElement("p");
      empty.className = "card-sub";
      empty.textContent = state.lang === "zh" ? "还没有合集，在下方输入名称新建。" : "No collections yet. Create one below.";
      list.appendChild(empty);
      return;
    }
    state.archives.forEach((arc) => {
      const members = arc.photoIds || [];
      const allIn = ids.every((id) => members.includes(id));
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `collection-item${allIn ? " is-member" : ""}`;
      btn.setAttribute("role", "listitem");
      const name = document.createElement("span");
      name.textContent = arc.title || (state.lang === "zh" ? "未命名合集" : "Untitled");
      const meta = document.createElement("span");
      meta.className = "mono muted";
      meta.textContent = `${allIn ? "✓ " : ""}${members.length}`;
      btn.append(name, meta);
      btn.onclick = () => toggleCollectionMembership(arc.id);
      list.appendChild(btn);
    });
  }

  function toggleCollectionMembership(archiveId) {
    const arc = state.archives.find((a) => a.id === archiveId);
    if (!arc) return;
    const ids = state.collectionTargetIds;
    arc.photoIds = arc.photoIds || [];
    const allIn = ids.every((id) => arc.photoIds.includes(id));
    if (allIn) {
      arc.photoIds = arc.photoIds.filter((id) => !ids.includes(id));
      if (!arc.photoIds.includes(arc.coverPhotoId)) arc.coverPhotoId = arc.photoIds[0] ?? null;
    } else {
      ids.forEach((id) => {
        if (!arc.photoIds.includes(id)) arc.photoIds.push(id);
      });
      if (arc.coverPhotoId == null) arc.coverPhotoId = ids[0];
    }
    saveStoredArchives();
    renderCollectionPicker();
    renderOrganizeGrid();
    if (state.viewerOpen) renderDetailCurrent(false);
    showToast(
      allIn
        ? (state.lang === "zh" ? `已从「${arc.title}」移出` : `Removed from "${arc.title}"`)
        : (state.lang === "zh" ? `已加入「${arc.title}」` : `Added to "${arc.title}"`)
    );
  }

  function createCollectionFromPicker() {
    const input = document.getElementById("collectionNameInput");
    const title = input.value.trim();
    if (!title) {
      input.focus();
      return;
    }
    const ids = state.collectionTargetIds.slice();
    const arc = {
      id: `arc_${Date.now()}`,
      title,
      keyword: title,
      people: [],
      photoIds: ids,
      coverPhotoId: ids[0] ?? null,
      createdAt: Date.now(),
    };
    state.archives.unshift(arc);
    saveStoredArchives();
    input.value = "";
    renderCollectionPicker();
    renderOrganizeGrid();
    if (state.viewerOpen) renderDetailCurrent(false);
    showToast(state.lang === "zh" ? `已新建合集「${title}」` : `Created "${title}"`);
  }

  function openDetailInfoSheet() {
    state.viewerInfoOpen = true;
    document.getElementById("viewerInfoBackdrop").classList.remove("hidden");
  }

  function closeDetailInfoSheet() {
    state.viewerInfoOpen = false;
    document.getElementById("viewerInfoBackdrop").classList.add("hidden");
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
    if (state.activeTab === "tabCleanup") refreshCleanup().catch(() => {});
  }

  // ==================== SCREEN 5: 人物 ORBITAL RELATIONSHIP CANVAS ====================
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
          ? (state.lang === "zh" ? `当前已识别 ${count} 位人物` : `${count} people grouped`)
          : (state.lang === "zh" ? "暂无人脸分组" : "No people grouped");
    }
    if (btn) {
      btn.disabled = state.clearingFaceData;
    }
  }

  function renderPeopleOrbit() {
    const container = document.getElementById("peopleOrbitNodes");
    const emptyNote = document.getElementById("peopleEmpty");
    const sub = document.getElementById("peopleSubtitle");
    container.innerHTML = "";
    renderPrivacyFaceCount();

    if (!state.people.length) {
      sub.textContent = "";
      emptyNote.classList.remove("hidden");
      // Render calm Figma orbital placeholder circles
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
    sub.textContent = state.lang === "zh" ? `${state.people.length} 位` : `${state.people.length}`;

    const sorted = state.people.slice().sort((a, b) => Number(b.photo_count || 0) - Number(a.photo_count || 0));
    sorted.slice(0, ORBIT_SLOTS.length).forEach((person, idx) => {
      const slot = ORBIT_SLOTS[idx];
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "orbit-node";
      btn.style.left = `${slot.x}%`;
      btn.style.top = `${slot.y}%`;
      btn.style.width = `${slot.size}px`;
      btn.style.height = `${slot.size}px`;
      btn.setAttribute("aria-label", person.display_name || `人物 ${person.id}`);

      const wrap = document.createElement("span");
      wrap.className = "orbit-node-img-wrap";
      if (person.cover_face_id != null || person.cover_photo_id != null) {
        const img = document.createElement("img");
        img.alt = person.display_name || "";
        setPersonAvatarImg(img, person);
        wrap.appendChild(img);
      }
      btn.appendChild(wrap);

      if (slot.size >= 46) {
        const label = document.createElement("span");
        label.className = "orbit-node-label";
        label.textContent = person.display_name || `人物 ${person.id}`;
        btn.appendChild(label);
      }

      attachLongPress(btn, {
        onLongPress: () => openRenameModal(person),
        onTap: async () => {
          try {
            const res = await queryPhotosBackend({ person_id: person.id }, 0, 120);
            const list = res.results || [];
            if (!list.length) {
              showToast(state.lang === "zh" ? "该人物暂无照片" : "No photos for this person");
              return;
            }
            openDetailViewer({
              photos: list,
              index: 0,
              keyword: "",
              people: [person],
              sourceLabel: person.display_name || "",
            });
          } catch (err) {
            showToast(errorText(err));
          }
        },
        delay: 420,
      });

      container.appendChild(btn);
    });
  }

  // ==================== SCREEN 6: 整理 (2x2 ARCHIVE UNITS + SETTINGS SHEET) ====================
  function renderOrganizeGrid() {
    const grid = document.getElementById("archiveGrid");
    if (!grid) return;
    grid.innerHTML = "";

    const photoUnit = (n) => (state.lang === "zh" ? `${n} 张` : `${n} photos`);
    const groupUnit = (n) => (state.lang === "zh" ? `${n} 组` : `${n} groups`);

    const cards = [];
    // 1. User-archived collections created from Screen 4 归档 button
    state.archives.forEach((arc) => {
      cards.push({
        type: "user-archive",
        id: arc.id,
        title: arc.title || arc.keyword || (state.lang === "zh" ? "整理集" : "Collection"),
        keyword: arc.keyword || arc.title || "",
        people: arc.people || [],
        photoIds: arc.photoIds || [],
        coverPhotoId: arc.coverPhotoId,
        countText: photoUnit((arc.photoIds || []).length),
      });
    });

    // 2. Smart built-in units. Counts come from the backend for the WHOLE library.
    const favTotal = Number((state.status && state.status.total_favorites) || 0);
    const localFav = state.photos.find((p) => p.is_favorite);
    cards.push({
      type: "favorites",
      title: state.lang === "zh" ? "收藏" : "Favorites",
      keyword: state.lang === "zh" ? "收藏" : "Favorites",
      coverPhotoId: localFav ? localFav.id : null,
      countText: photoUnit(favTotal),
    });

    const burstCover = state.similarGroups.length && state.similarGroups[0].photos && state.similarGroups[0].photos[0]
      ? state.similarGroups[0].photos[0].id
      : null;
    cards.push({
      type: "bursts",
      title: state.lang === "zh" ? "相似连拍" : "Similar Bursts",
      coverPhotoId: burstCover,
      countText: groupUnit(state.similarGroups.length),
    });

    const rejSummary = (state.status && state.status.rejected_summary) || {};
    const rejCount = rejSummary.count || 0;
    const rejIds = rejSummary.photo_ids || [];
    cards.push({
      type: "rejected",
      title: state.lang === "zh" ? "待清理废片" : "Rejected",
      coverPhotoId: rejIds.length ? rejIds[0] : null,
      countText: photoUnit(rejCount),
    });

    cards.forEach((item) => {
      const onTap = async () => {
        if (item.type === "bursts" || item.type === "rejected") {
          const drawer = document.getElementById("cleanupDrawer");
          drawer.classList.remove("hidden");
          drawer.scrollIntoView({ behavior: "smooth", block: "start" });
          refreshCleanup().catch(() => {});
          return;
        }
        let list = [];
        try {
          list = await resolveArchivePhotos(item);
        } catch (err) {
          showToast(errorText(err));
          return;
        }
        if (!list.length) {
          showToast(state.lang === "zh" ? "该整理集暂无照片" : "No photos in this set");
          return;
        }
        openDetailViewer({
          photos: list,
          index: Math.max(0, list.length - 1),
          keyword: item.keyword || item.title,
          people: item.people || [],
          sourceLabel: item.title,
          archiveId: item.type === "user-archive" ? item.id : null,
        });
      };

      const onLong = item.type === "user-archive"
        ? async () => {
            const ok = await confirmDialog({
              title: state.lang === "zh" ? `删除合集「${item.title}」？` : `Delete collection "${item.title}"?`,
              note: state.lang === "zh" ? "只删除合集本身，照片不会被删除。" : "Only the collection is deleted. Photos are kept.",
              ok: state.lang === "zh" ? "删除合集" : "Delete",
            });
            if (!ok) return;
            state.archives = state.archives.filter((a) => a.id !== item.id);
            saveStoredArchives();
            renderOrganizeGrid();
            showToast(state.lang === "zh" ? `已移除整理集「${item.title}」` : `Removed "${item.title}"`);
          }
        : null;

      grid.appendChild(createArchiveUnitCard(item, onTap, onLong));
    });
  }

  function openSettingsSheet() {
    state.settingsOpen = true;
    document.getElementById("settingsBackdrop").classList.remove("hidden");
    syncBottomNavVisibility();
    refreshStatus().catch(() => {});
  }

  function closeSettingsSheet() {
    state.settingsOpen = false;
    document.getElementById("settingsBackdrop").classList.add("hidden");
    syncBottomNavVisibility();
  }

  // ==================== CLEANUP & SAFE INDEX REMOVAL ====================
  function renderCleanupHeader() {
    const st = canRead() ? state.status : null;
    const rejCount = st && st.rejected_summary ? st.rejected_summary.count : 0;
    document.getElementById("reclaimTotalVal").textContent = state.lang === "zh" ? `${rejCount} 张` : String(rejCount);
    const purgeBtn = document.getElementById("purgeRejectedBtn");
    purgeBtn.textContent = state.lang === "zh" ? "从索引移除废片" : "Remove rejected photos from index";
    purgeBtn.disabled = rejCount === 0;
  }

  let removalIds = [];

  function confirmRemoval(ids) {
    if (!canRead() || !ids.length) return;
    removalIds = ids.slice();
    document.getElementById("removeTitle").textContent = state.lang === "zh"
      ? `从 Aperdex 索引移除 ${ids.length} 张照片？`
      : `Remove ${ids.length} from the Aperdex index?`;
    const preview = document.getElementById("removePreviewGrid");
    if (preview) {
      const shown = ids.slice(0, 60);
      preview.innerHTML = shown.map((id) => `<img src="${thumbUrl(id)}" alt="" loading="lazy" />`).join("")
        + (ids.length > shown.length ? `<span class="remove-more">+${ids.length - shown.length}</span>` : "");
    }
    document.getElementById("removeModal").classList.remove("hidden");
    document.getElementById("removeCancelBtn").focus();
  }

  function closeRemoval() {
    removalIds = [];
    const preview = document.getElementById("removePreviewGrid");
    if (preview) preview.innerHTML = "";
    document.getElementById("removeModal").classList.add("hidden");
  }

  async function removeFromIndex() {
    if (!canRead() || !removalIds.length) return;
    const ids = removalIds;
    const revision = state.accessRevision;
    closeRemoval();
    try {
      const result = await bridgeCall("delete_photos", "POST", "/api/photos/delete", {
        ids,
        remove_files: false,
      });
      if (revision !== state.accessRevision) return;
      showToast(state.lang === "zh" ? `已移除 ${result.deleted} 张，原图仍在系统相册，重新扫描也不会再出现` : `Removed ${result.deleted}. Originals kept; they won't return on rescan.`);
      await Promise.all([refreshStatus(), refreshCleanup(), refreshPhotos(), refreshTimeline(), refreshPeople()]);
    } catch (err) {
      showToast(errorText(err));
    }
  }

  function renderSimilarGroups() {
    const list = document.getElementById("similarList");
    const empty = document.getElementById("similarEmpty");
    document.getElementById("similarCountBadge").textContent =
      state.lang === "zh" ? `${state.similarGroups.length} 组` : `${state.similarGroups.length} groups`;
    list.innerHTML = "";

    if (!state.similarGroups.length) {
      empty.querySelector("p").textContent = canRead()
        ? (state.lang === "zh" ? "尚未发现相似连拍" : "No similar bursts found yet")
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
      const groupTitle = state.lang === "zh" ? `${g.count} 张相似照片` : `${g.count} similar photos`;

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

  async function startIndex() {
    if ((state.scanProgress && state.scanProgress.running) || !canRead()) return;
    const revision = state.accessRevision;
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
    closeTriageOverlay();
    closeSearchOverlay();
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
          refreshPhotos(),
          refreshTimeline(),
          refreshPeople(),
          state.activeTab === "tabCleanup" && refreshCleanup(),
        ]);
        await startIndex();
      } else {
        // Resume with unchanged access: keep the current view and scroll position.
        await Promise.all([refreshStatus(), refreshTimeline()]);
        if (state.access === "limited") await startIndex();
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

    if (p.running) {
      banner.classList.remove("hidden");
      document.getElementById("scanBannerTitle").textContent =
        p.phase === "discovering"
          ? (state.lang === "zh" ? "正在发现相册照片…" : "Discovering photos…")
          : (state.lang === "zh"
              ? `正在整理相册 ${processed} / ${total}（新增 ${p.indexed}）`
              : `Indexing ${processed} / ${total} (+${p.indexed})`);
      document.getElementById("scanBannerFile").textContent = p.current_file || "";
      document.getElementById("scanBannerBar").style.width = `${Math.max(4, pct)}%`;
      scanBtn.textContent = state.lang === "zh" ? "暂停扫描" : "Pause";
    } else {
      banner.classList.add("hidden");
      scanBtn.textContent = state.lang === "zh" ? "扫描相册" : "Scan gallery";
    }

    statsBox.classList.remove("hidden");
    const phaseLabel =
      state.lang === "zh"
        ? ({ paused: "已暂停", stopped: "已停止", failed: "扫描失败" }[p.phase] || "扫描完成")
        : ({ paused: "Paused", stopped: "Stopped", failed: "Failed" }[p.phase] || "Scan complete");
    const line = p.running
      ? (state.lang === "zh"
          ? `整理进度：${processed} / ${total}（新增 ${p.indexed} · 跳过 ${p.skipped}${p.failed ? ` · 异常跳过 ${p.failed}` : ""}）`
          : `Progress: ${processed} / ${total} (+${p.indexed} · skipped ${p.skipped}${p.failed ? ` · failed ${p.failed}` : ""})`)
      : (state.lang === "zh"
          ? `${phaseLabel}：共 ${total} 张 · 新增 ${p.indexed} · 跳过 ${p.skipped}${p.failed ? ` · 异常跳过 ${p.failed}` : ""}`
          : `${phaseLabel}: ${total} total · +${p.indexed} · skipped ${p.skipped}${p.failed ? ` · failed ${p.failed}` : ""}`);
    document.getElementById("settingsScanLine").textContent = line;
    document.getElementById("settingsScanFile").textContent = p.running ? (p.current_file || "") : (p.last_error || "");
    const barWrap = document.getElementById("settingsScanBarWrap");
    barWrap.classList.toggle("hidden", !p.running);
    document.getElementById("settingsScanBar").style.width = `${Math.max(4, pct)}%`;
  }

  function applyScanProgress(prog, isCompleteEvent) {
    if (!canRead()) return;
    const prevRunning = Boolean(state.scanProgress && state.scanProgress.running);
    state.scanProgress = prog;
    renderScanProgressUI();
    renderGalleryAccess();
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
        const tasks = [refreshStatus(), refreshTimeline(), refreshPeople(), state.activeTab === "tabCleanup" && refreshCleanup()];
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
            showToast(state.lang === "zh" ? `整理完成，${prog.failed} 张照片未能读取` : `Scan complete (${prog.failed} unreadable)`);
          } else if (prog.indexed > 0) {
            showToast(state.lang === "zh" ? `整理完成，新增 ${prog.indexed} 张照片` : `Scan complete, indexed ${prog.indexed} photos`);
          }
        } else if (prog && ["paused", "stopped"].includes(prog.phase)) {
          state.pendingRescanAfterCurrent = false;
          showToast(prog.last_error || (state.lang === "zh" ? "已暂停扫描，可随时继续" : "Scan paused"));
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
    if (accel.device_arch) archParts.push(accel.device_arch);
    if (accel.backend === "qnn_htp" || accel.qnn_ready) {
      if (accel.context_cached) {
        archParts.push(state.lang === "zh" ? "NPU 缓存就绪" : "NPU cache ready");
      } else if (accel.backend === "qnn_htp") {
        archParts.push(state.lang === "zh" ? "NPU 实时编译" : "NPU compiling");
      }
    }
    document.getElementById("accelArchLine").textContent = archParts.length
      ? `${state.lang === "zh" ? "设备规格" : "Hardware"}：${archParts.join(" · ")}`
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
          const aiReady = ((state.status && state.status.packs) || []).some(
            (p) => (p.id === "mobile_core" || p.id === "mobile_face") && p.installed
          );
          showToast(
            !aiReady
              ? (state.lang === "zh"
                  ? `已设为优先使用${opt.label_zh}（下载语义或人物模型包后生效）`
                  : `${opt.label_en} preferred (takes effect after downloading a model pack)`)
              : state.lang === "zh"
                ? `已切换引擎：${state.status.accel.label_zh || opt.label_zh}`
                : `Switched to ${state.status.accel.label_en || opt.label_en}`
          );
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
    const thumb = document.getElementById("navActiveThumb");
    document.querySelectorAll(".bottom-nav .nav-btn").forEach((btn) => {
      const isAct = btn.dataset.tab === tabId;
      btn.classList.toggle("active", isAct);
      btn.setAttribute("aria-selected", isAct ? "true" : "false");
      if (isAct && thumb) {
        thumb.className = `nav-active-thumb pos-${btn.dataset.pos || "center"}`;
      }
    });
    renderTimelineRail();
    if (tabId === "tabPeople") {
      renderPeopleOrbit();
      refreshPeople().catch(() => {});
    }
    if (tabId === "tabCleanup") {
      renderOrganizeGrid();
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
    state.renamePersonId = person.id;
    const input = document.getElementById("renameInput");
    input.value = person.name || person.display_name || "";
    document.getElementById("renameModal").classList.remove("hidden");
    input.focus();
  }

  function closeRenameModal() {
    state.renamePersonId = null;
    document.getElementById("renameModal").classList.add("hidden");
  }

  async function saveRenameModal() {
    const name = document.getElementById("renameInput").value.trim();
    if (!state.renamePersonId || !name) return;
    const personId = state.renamePersonId;
    try {
      await bridgeCall("rename_person", "POST", `/api/people/${personId}/rename`, {
        person_id: personId,
        name,
      });
      closeRenameModal();
      showToast(state.lang === "zh" ? "已更新人物名称" : "Person renamed");
      refreshPeople().catch(() => {});
    } catch (err) {
      showToast(errorText(err));
    }
  }

  function openClearFaceModal() {
    if (state.clearingFaceData) return;
    document.getElementById("clearFaceModal").classList.remove("hidden");
    document.getElementById("clearFaceCancelBtn").focus();
  }

  function closeClearFaceModal() {
    document.getElementById("clearFaceModal").classList.add("hidden");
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

  function applyLanguage() {
    const dict = I18N[state.lang];
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.dataset.i18n;
      if (dict[key]) el.textContent = dict[key];
    });
    document.getElementById("searchInput").placeholder = dict.search_placeholder;
    const renameInput = document.getElementById("renameInput");
    if (renameInput) renameInput.placeholder = dict.rename_placeholder;
    const zoomPill = document.getElementById("zoomLevelPill");
    if (zoomPill) {
      zoomPill.textContent = state.lang === "zh" ? `${state.zoomLevel} 栏` : `${state.zoomLevel} cols`;
    }
    document.getElementById("langToggleBtn").textContent = state.lang === "zh" ? "EN" : "中";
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
    if (state.triageOpen) setTriageMode(state.triageMode);
    if (state.viewerOpen) renderDetailCurrent(false);
    renderNewPhotosPill();
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    // 3-slot bottom nav + detached search button
    document.querySelectorAll(".bottom-nav .nav-btn").forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });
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
      if (state.activeTab !== "tabPhotos" || state.searchOpen || state.triageOpen || state.viewerOpen) return;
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
    });
    searchInput.addEventListener("input", () => {
      syncSearchClearButton();
    });
    clearBtn.onclick = () => {
      searchInput.value = "";
      state.searchSelectedPeople = [];
      renderAvatarStack(document.getElementById("searchInputAvatars"), state.searchSelectedPeople, 3);
      renderSearchRecommend();
      syncSearchClearButton();
      searchInput.focus();
    };
    searchInput.addEventListener("keydown", (ev) => {
      if (searchComposing || ev.isComposing || ev.keyCode === 229) return;
      if (ev.key === "Enter") {
        ev.preventDefault();
        submitSearchWithMorph();
      } else if (ev.key === "Escape") {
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
    document.getElementById("triageBackBtn").onclick = closeTriageOverlay;
    document.getElementById("triageDeleteBtn").onclick = () => commitTriageSwipe("left");
    document.getElementById("triageSelectBtn").onclick = () => commitTriageSwipe("right");
    document.getElementById("triageOpenDetailBtn").onclick = () => openDetailFromTriage(false);
    document.getElementById("triageModeBtn").onclick = () =>
      setTriageMode(state.triageMode === "grid" ? "swipe" : "grid");
    document.getElementById("triageUndoBtn").onclick = () => undoTriageSwipe();
    document.getElementById("searchResultsMore").onclick = () => loadMoreSearchResults();
    document.getElementById("newPhotosPill").onclick = () => {
      refreshPhotos().then(scrollGalleryToNewest).catch((err) => showToast(errorText(err)));
    };
    document.getElementById("triageSearchPill").onclick = () => {
      closeTriageOverlay();
      openSearchOverlay({ keyword: state.triageQueryRaw || state.triageKeyword, people: state.triagePeople });
    };
    document.getElementById("triageRetrySearchBtn").onclick = () => {
      if (state.triageSelectedIds.length > 0 && state.triageIndex >= state.triagePhotos.length) {
        openDetailFromTriage(true);
      } else {
        closeTriageOverlay();
        openSearchOverlay({ keyword: state.triageQueryRaw, people: state.triagePeople });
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
      const ppl = state.viewerPeople;
      closeViewer();
      if (state.triageOpen) closeTriageOverlay();
      openSearchOverlay({ keyword: kw, people: ppl });
    };
    document.getElementById("viewerShareBtn").onclick = async () => {
      const p = state.viewerPhotosList[state.viewerIndex];
      if (!p) return;
      if (navigator.share) {
        try {
          await navigator.share({ title: p.filename || "Aperdex Photo", text: getPhotoLocationLabel(p) });
          return;
        } catch (_) {}
      }
      showToast(state.lang === "zh" ? `已准备分享：${p.filename || "当前照片"}` : `Ready to share: ${p.filename || "photo"}`);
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

    // Detail main stage swipe left/right -> sync filmstrip; swipe up -> open frosted detail sheet
    let stageStartX = 0;
    let stageStartY = 0;
    const stage = document.getElementById("viewerStage");
    stage.addEventListener("touchstart", (e) => {
      stageStartX = e.changedTouches[0].clientX;
      stageStartY = e.changedTouches[0].clientY;
    }, { passive: true });
    stage.addEventListener("touchend", (e) => {
      const dx = e.changedTouches[0].clientX - stageStartX;
      const dy = e.changedTouches[0].clientY - stageStartY;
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

    // Screen 6 Organize + Settings Frosted Sheet (Annotation 15)
    document.getElementById("openSettingsBtn").onclick = openSettingsSheet;
    document.getElementById("closeSettingsBtn").onclick = closeSettingsSheet;
    document.getElementById("settingsBackdrop").onclick = (ev) => {
      if (ev.target.id === "settingsBackdrop") closeSettingsSheet();
    };
    document.getElementById("closeCleanupDrawerBtn").onclick = () => {
      document.getElementById("cleanupDrawer").classList.add("hidden");
    };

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
      if (ev.key === "Escape") closeRemoval();
    });

    // Privacy: clear on-device face data with confirmation modal
    document.getElementById("clearFaceDataBtn").onclick = openClearFaceModal;
    document.getElementById("clearFaceCancelBtn").onclick = closeClearFaceModal;
    document.getElementById("clearFaceConfirmBtn").onclick = executeClearFaceData;
    document.getElementById("clearFaceModal").onclick = (ev) => {
      if (ev.target.id === "clearFaceModal") closeClearFaceModal();
    };
    document.getElementById("clearFaceModal").addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") closeClearFaceModal();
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

    document.getElementById("restoreRemovedBtn").onclick = async () => {
      const ok = await confirmDialog({
        title: state.lang === "zh" ? "恢复已移除的照片？" : "Restore removed photos?",
        note: state.lang === "zh"
          ? "之前从 Aperdex 移除、但仍在系统相册里的照片会在重新扫描后回来。"
          : "Photos you removed from Aperdex that still exist on the device will come back after a rescan.",
        ok: state.lang === "zh" ? "恢复" : "Restore",
        danger: false,
      });
      if (!ok) return;
      try {
        const res = await bridgeCall("restore_deleted_photos", "POST", "/api/photos/restore-deleted");
        const n = typeof res === "number" ? res : Number((res && (res.restored ?? res.count)) || 0);
        showToast(state.lang === "zh" ? `已恢复 ${n} 张，正在重新扫描` : `Restored ${n}, rescanning…`);
        await refreshStatus();
        startIndex().catch((err) => showToast(errorText(err)));
      } catch (err) {
        showToast(errorText(err));
      }
    };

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
    document.getElementById("stopScanBtn").onclick = async () => {
      try {
        const prog = await bridgeCall("stop_scan", "POST", "/api/scan/stop");
        applyScanProgress(prog, false);
      } catch (_) {}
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
      document.documentElement.setAttribute("data-theme", state.theme);
      const themeMeta = document.querySelector('meta[name="theme-color"]');
      if (themeMeta) themeMeta.setAttribute("content", state.theme === "dark" ? "#0f0f11" : "#f5f5f5");
      applyLanguage();
    };

    document.getElementById("langToggleBtn").onclick = () => {
      state.lang = state.lang === "zh" ? "en" : "zh";
      applyLanguage();
    };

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
        closeRenameModal();
      }
    });
    renameModal.onclick = (ev) => {
      if (ev.target.id === "renameModal") closeRenameModal();
    };
    document.getElementById("renameCancelBtn").onclick = closeRenameModal;
    document.getElementById("renameSaveBtn").onclick = saveRenameModal;
  }

  function bindAndroidBack() {
    const app = window.__TAURI__.app;
    if (!app || !app.onBackButtonPress) return;
    const clearFace = document.getElementById("clearFaceModal");
    const remove = document.getElementById("removeModal");
    const rename = document.getElementById("renameModal");
    const settings = document.getElementById("settingsBackdrop");
    const detailInfo = document.getElementById("viewerInfoBackdrop");
    const viewer = document.getElementById("viewerModal");
    const triage = document.getElementById("triageOverlay");
    const search = document.getElementById("searchOverlay");
    const confirmM = document.getElementById("confirmModal");
    const collection = document.getElementById("collectionModal");
    const cleanupDrawer = document.getElementById("cleanupDrawer");
    const visible = (node) => !node.classList.contains("hidden");
    let listener = null;

    function goBack() {
      if (visible(confirmM)) closeConfirmDialog(false);
      else if (visible(collection)) closeCollectionPicker();
      else if (visible(clearFace)) closeClearFaceModal();
      else if (visible(remove)) closeRemoval();
      else if (visible(rename)) closeRenameModal();
      else if (visible(settings)) closeSettingsSheet();
      else if (visible(detailInfo)) closeDetailInfoSheet();
      else if (visible(viewer)) closeViewer();
      else if (visible(triage)) closeTriageOverlay();
      else if (visible(search)) closeSearchOverlay();
      else if (visible(cleanupDrawer)) cleanupDrawer.classList.add("hidden");
      else switchTab("tabPhotos");
    }

    const update = () => {
      const required =
        visible(clearFace) || visible(remove) || visible(rename) || visible(settings) ||
        visible(detailInfo) || visible(viewer) || visible(triage) || visible(search) ||
        visible(confirmM) || visible(collection) || visible(cleanupDrawer) ||
        state.activeTab !== "tabPhotos";
      if (required && !listener) {
        listener = app.onBackButtonPress(goBack).catch(() => null);
      } else if (!required && listener) {
        listener.then((handle) => handle && handle.unregister()).catch(() => {});
        listener = null;
      }
    };

    const observer = new MutationObserver(update);
    [clearFace, remove, rename, settings, detailInfo, viewer, triage, search, confirmM, collection, cleanupDrawer, document.getElementById("tabPhotos")].forEach((node) =>
      observer.observe(node, { attributes: true, attributeFilter: ["class"] })
    );
  }

  async function init() {
    bindEvents();
    applyLanguage();
    renderOrganizeGrid();
    renderPeopleOrbit();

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
