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
    archives: loadStoredArchives(),

    // Screen 2 Search state
    searchOpen: false,
    searchSelectedPeople: [],

    // Screen 3 Triage state
    triageOpen: false,
    triagePhotos: [],
    triageIndex: 0,
    triageSelectedIds: [],
    triageQueryRaw: "",
    triageKeyword: "",
    triagePeople: [],
    triageHintsDismissed: false,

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
  };

  const I18N = {
    zh: {
      recent_title: "最近",
      people_title: "人物",
      people_empty_hint: "暂未识别到人物分组",
      organize_title: "整理",
      search_title: "搜索",
      detail_sheet_title: "详情",
      reclaim_label: "已标记的废片",
      cleanup_note: "仅移除本机索引，系统相册原图会保留。重新扫描后照片可能再次出现。",
      remove_note: "系统相册原图会保留，收藏和评分将一并移除。重新扫描后照片可能再次出现。",
      cancel: "取消",
      remove_confirm: "移除索引",
      burst_title: "相似连拍",
      settings_title: "设置",
      accel_title: "检索引擎",
      update_title: "应用版本与更新",
      power_title: "省电与温控整理",
      packs_title: "离线能力包",
      packs_caption: "索引保存在本机 · 更新与资源下载需联网",
      search_placeholder: "搜索画面、地点、时间或人物…",
      theme_light: "浅色",
      theme_dark: "暗房",
      keyword_fallback: "搜索关键词",
    },
    en: {
      recent_title: "Recent",
      people_title: "People",
      people_empty_hint: "No people grouped yet",
      organize_title: "Organize",
      search_title: "Search",
      detail_sheet_title: "Details",
      reclaim_label: "Rejected photos",
      cleanup_note: "Only index entries are removed. Originals stay in your gallery and can reappear after a scan.",
      remove_note: "Originals stay in your gallery. Favorites and ratings are removed. Photos can reappear after a scan.",
      cancel: "Cancel",
      remove_confirm: "Remove from index",
      burst_title: "Similar Bursts",
      settings_title: "Settings",
      accel_title: "Search engine",
      update_title: "App Version & Updates",
      power_title: "Battery & Thermal Guard",
      packs_title: "Offline Packs",
      packs_caption: "Indexes stay on this device · updates and downloads need internet",
      search_placeholder: "Search scenes, places, dates, or people…",
      theme_light: "Light",
      theme_dark: "Darkroom",
      keyword_fallback: "Keywords",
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
  const errorText = (err) => String((err && err.message) || err || "请稍后重试");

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
      .replace(/"/g, "&quot;");
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2200);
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

    const lower = working.toLowerCase();
    (state.people || []).forEach((person) => {
      const names = [person.name, person.display_name]
        .map((n) => String(n || "").trim())
        .filter((n) => n.length >= 2);
      for (const nm of names) {
        const idx = lower.indexOf(nm.toLowerCase());
        if (idx !== -1) {
          peopleMap.set(String(person.id), person);
          working = working.replace(new RegExp(nm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "ig"), " ");
          break;
        }
      }
    });

    // Strip natural-language conversational filler while preserving concrete nouns/scenes/dates/colors
    const fillerPatterns = [
      /帮我(找一下|查一下|搜一下|找找|找|搜|看看|筛选)?/g,
      /请(帮我)?(找一下|搜一下|找出|找|搜|显示)/g,
      /(找出|查找|搜索|筛选出|看看|给我看)/g,
      /(里面的|里的|中的|关于|有关|包含|带有|拍到的|拍的|拍摄的)/g,
      /(所有|全部|那些|这些|一些|几张|一张)/g,
      /(的照片|的照片集|图片|照片|相片)/g,
      /(和|与|跟|还有|以及)/g,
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

    const keyword = tokens.slice(0, 3).join(" ").trim();
    const mergedPeople = Array.from(peopleMap.values());
    return {
      keyword,
      people: mergedPeople,
      searchQuery: keyword || String(rawQuery || "").trim(),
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
    p.set("limit", String(limit));
    p.set("offset", String(offset));
    return `/api/search?${p.toString()}`;
  }

  async function queryPhotosBackend(params, offset = 0, limit = 120) {
    const payload = {
      params: {
        q: params.q || "",
        favorites_only: Boolean(params.favorites_only),
        cull: params.cull || null,
        orientation: params.orientation || null,
        color: params.color || null,
        ym: params.ym || null,
        person_id: params.person_id || null,
        limit,
        offset,
      },
    };
    return bridgeCall("search_photos", "GET", buildSearchUrl(params, offset, limit), payload);
  }

  // ==================== DATA REFRESH ====================
  async function refreshStatus() {
    const revision = state.accessRevision;
    const status = await bridgeCall("get_status", "GET", "/api/status");
    if (revision !== state.accessRevision) return;
    state.status = status;
    if (state.status && state.status.scan_progress) {
      applyScanProgress(state.status.scan_progress, false);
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
    const more = document.getElementById("loadMorePhotos");
    more.disabled = append;
    if (append) more.textContent = "加载中…";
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
    const ordered = getChronologicalPhotos(state.photos);
    const months = [];
    const seen = new Set();
    ordered.forEach((p) => {
      const ym = photoMonthKey(p);
      if (ym && !seen.has(ym)) {
        seen.add(ym);
        months.push(ym);
      }
    });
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

  function renderPhotoGrid() {
    const grid = document.getElementById("photoGrid");
    const empty = document.getElementById("photoEmpty");
    const more = document.getElementById("loadMorePhotos");
    grid.className = `photo-grid zoom-${state.zoomLevel}`;
    grid.dataset.zoom = String(state.zoomLevel);
    grid.innerHTML = "";

    more.classList.toggle("hidden", !state.hasMore);
    more.textContent = `加载更多（${state.photos.length} / ${state.totalInScope}）`;

    const hasFilters = Boolean(
      state.filters.q || state.filters.favorites_only || state.filters.cull ||
      state.filters.orientation || state.filters.color || state.filters.ym || state.filters.person_id
    );
    const showPlaceholders = !state.photos.length && (state.photosLoading || !hasFilters || !canRead());

    if (showPlaceholders) {
      if (state.photosLoading || nativeGallery) {
        empty.classList.add("hidden");
      } else {
        empty.classList.remove("hidden");
        document.getElementById("photoEmptyTitle").textContent = "还没有导入手机照片";
        document.getElementById("photoEmptySub").textContent = state.photoLoadError
          ? "请检查手机相册权限，稍后重试。"
          : "从手机相册导入后，照片会显示在这里。";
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
        ? "照片暂时无法加载"
        : "没有符合条件的照片";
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
      const heights = [0, 0];
      cols.forEach((c) => {
        c.className = "photo-column";
        c.setAttribute("role", "presentation");
      });
      ordered.forEach((p, idx) => {
        const ratio = p.width && p.height ? Math.max(0.58, Math.min(1.8, p.width / p.height)) : 1;
        const side = heights[0] <= heights[1] ? 0 : 1;
        heights[side] += 1 / ratio + 0.02;
        cols[side].appendChild(buildGalleryTile(p, ordered, idx));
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

    // Built-in smart recommendations derived from actual photos (or Figma defaults when empty)
    const favs = state.photos.filter((p) => p.is_favorite);
    if (favs.length > 0) {
      items.push({
        id: "rec_favs",
        title: state.lang === "zh" ? "精选收藏" : "Favorites",
        keyword: state.lang === "zh" ? "收藏" : "Favorites",
        people: [],
        coverPhotoId: favs[0].id,
        photos: getChronologicalPhotos(favs),
      });
    }

    const albumBuckets = new Map();
    state.photos.forEach((p) => {
      const name = String(p.album_name || "").trim();
      if (!name) return;
      if (!albumBuckets.has(name)) albumBuckets.set(name, []);
      albumBuckets.get(name).push(p);
    });
    Array.from(albumBuckets.entries())
      .sort((a, b) => b[1].length - a[1].length)
      .slice(0, 4)
      .forEach(([albumName, list]) => {
        items.push({
          id: `rec_album_${albumName}`,
          title: albumName,
          keyword: albumName,
          people: [],
          coverPhotoId: list[0].id,
          photos: getChronologicalPhotos(list),
        });
      });

    if (items.length === 0) {
      [
        { id: "rec_1", title: "recommendation", keyword: "旅行", photos: [] },
        { id: "rec_2", title: "Logos", keyword: "Logo", photos: [] },
        { id: "rec_3", title: "截图与文字", keyword: "截图", photos: [] },
      ].forEach((d) => items.push(d));
    }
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
    titleEl.textContent = item.title || "Logos";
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

  function resolveArchivePhotos(item) {
    if (Array.isArray(item.photos) && item.photos.length) return item.photos;
    if (Array.isArray(item.photoIds) && item.photoIds.length) {
      const byId = new Map(state.photos.map((p) => [p.id, p]));
      const resolved = item.photoIds.map((id) => byId.get(id)).filter(Boolean);
      if (resolved.length) return resolved;
    }
    return getChronologicalPhotos(state.photos).slice(-24);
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
        let list = resolveArchivePhotos(item);
        if (!list.length && item.keyword) {
          try {
            const res = await queryPhotosBackend({ q: item.keyword }, 0, 80);
            list = res.results || [];
          } catch (_) {}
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
          renderAvatarStack(document.getElementById("searchInputAvatars"), state.searchSelectedPeople, 3);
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
  }

  function openSearchOverlay(prefill = null) {
    state.searchOpen = true;
    if (prefill) {
      document.getElementById("searchInput").value = prefill.keyword || "";
      state.searchSelectedPeople = Array.isArray(prefill.people) ? prefill.people.slice() : [];
    }
    const input = document.getElementById("searchInput");
    document.getElementById("clearSearchBtn").classList.toggle("hidden", !input.value.trim());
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
  }

  // Figma Annotation 5: Search Enter -> smooth slide-down morph into bottom "搜索交互组件"
  async function submitSearchWithMorph() {
    const input = document.getElementById("searchInput");
    const rawQuery = input.value.trim();
    if (!rawQuery && state.searchSelectedPeople.length === 0) {
      showToast(state.lang === "zh" ? "输入关键词或点选人物" : "Type keywords or pick a person");
      return;
    }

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
    state.triagePhotos = [];

    syncInteractivePill(
      document.getElementById("triageKeywordText"),
      document.getElementById("triageAvatars"),
      extracted.keyword,
      extracted.people
    );

    // Fetch matching photos (if offline/static preview, filter local state.photos gracefully)
    let matched = [];
    const primaryPersonId = extracted.people.length ? extracted.people[0].id : null;
    try {
      const res = await queryPhotosBackend(
        { q: extracted.searchQuery, person_id: primaryPersonId },
        0,
        120
      );
      matched = res.results || [];
    } catch (_) {
      // Fallback local substring match when backend is unavailable
      const kw = (extracted.searchQuery || "").toLowerCase();
      matched = state.photos.filter((p) => {
        const hay = `${p.filename || ""} ${p.album_name || ""} ${p.taken_at || ""}`.toLowerCase();
        return !kw || hay.includes(kw);
      });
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

      setTimeout(() => {
        targetPill.style.opacity = "1";
        morph.classList.add("hidden");
      }, 370);
    } else {
      document.getElementById("searchOverlay").classList.add("hidden");
    }

    renderTriageStack();
    syncBottomNavVisibility();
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
            ? `已精选 ${state.triageSelectedIds.length} 张照片`
            : "本组照片已全部浏览完";
        document.getElementById("triageEmptySub").textContent = "可以查看筛选后的照片集，或更换关键词继续搜索。";
        document.getElementById("triageRetrySearchBtn").textContent =
          state.triageSelectedIds.length > 0 ? "查看已选照片集" : "重新搜索";
      } else {
        document.getElementById("triageEmptyTitle").textContent = "没有找到匹配的照片";
        document.getElementById("triageEmptySub").textContent = "试试换个关键词，或点底部搜索框调整人物条件。";
        document.getElementById("triageRetrySearchBtn").textContent = "换个关键词";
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
    const current = state.triagePhotos[state.triageIndex];
    if (!current) return;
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

    const patch = direction === "left" ? { rejected: true } : { favorite: true, rejected: false };
    if (direction === "right" && !state.triageSelectedIds.includes(current.id)) {
      state.triageSelectedIds.push(current.id);
    }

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
        }
        refreshStatus().catch(() => {});
      })
      .catch(() => {});

    setTimeout(() => {
      state.triageIndex += 1;
      renderTriageStack();
    }, 220);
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
      sourceLabel: state.triageKeyword || state.triageQueryRaw || "搜索结果",
    });
  }

  function closeTriageOverlay() {
    state.triageOpen = false;
    document.getElementById("triageOverlay").classList.add("hidden");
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
      if (ev.button && ev.button !== 0) return;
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

    // Highlight archive button if this set is already saved in 整理
    const alreadyArchived = Boolean(state.viewerArchiveId && state.archives.some((a) => a.id === state.viewerArchiveId));
    document.getElementById("viewerArchiveBtn").classList.toggle("is-archived", alreadyArchived);

    syncFilmstripActiveClass();
    if (scrollStrip) {
      requestAnimationFrame(() => centerFilmstripOnIndex(state.viewerIndex, false));
    }

    // Sync detail info sheet fields (详细详情页)
    const favBtn = document.getElementById("viewerFavBtn");
    favBtn.textContent = p.is_favorite ? "♥ 已收藏" : "♡ 收藏";
    favBtn.classList.toggle("active", Boolean(p.is_favorite));

    document.querySelectorAll("#viewerStars .star-btn").forEach((b) => {
      b.classList.toggle("on", Number(b.dataset.star) <= Number(p.rating || 0));
    });

    const rejBtn = document.getElementById("viewerRejectBtn");
    rejBtn.classList.toggle("danger", Boolean(p.rejected));
    rejBtn.textContent = p.rejected ? "取消废片" : "废片";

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

  // Figma Annotation 12: Click top-right archive button -> save current photo set as a 整理集
  function archiveCurrentPhotoSet() {
    const photos = state.viewerPhotosList;
    if (!photos.length) return;
    const current = photos[state.viewerIndex] || photos[0];
    const titleBase =
      state.viewerKeyword ||
      state.viewerSourceLabel ||
      getPhotoLocationLabel(current) ||
      (state.lang === "zh" ? "精选归档" : "Archive");

    if (state.viewerArchiveId && state.archives.some((a) => a.id === state.viewerArchiveId)) {
      showToast(state.lang === "zh" ? "已在「整理」归档集中" : "Already archived in Organize");
      return;
    }

    const newArchive = {
      id: `arc_${Date.now()}`,
      title: titleBase,
      keyword: state.viewerKeyword || titleBase,
      people: state.viewerPeople.map((per) => ({
        id: per.id,
        name: per.name || "",
        display_name: per.display_name || per.name || "",
        cover_photo_id: per.cover_photo_id,
      })),
      photoIds: photos.map((p) => p.id),
      coverPhotoId: current.id,
      createdAt: Date.now(),
    };
    state.archives.unshift(newArchive);
    state.viewerArchiveId = newArchive.id;
    saveStoredArchives();
    renderOrganizeGrid();
    document.getElementById("viewerArchiveBtn").classList.add("is-archived");
    showToast(state.lang === "zh" ? `已归档至「整理」· ${titleBase}` : `Archived to Organize · ${titleBase}`);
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
    renderPhotoGrid();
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

  function renderPeopleOrbit() {
    const container = document.getElementById("peopleOrbitNodes");
    const emptyNote = document.getElementById("peopleEmpty");
    const sub = document.getElementById("peopleSubtitle");
    container.innerHTML = "";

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

    const cards = [];
    // 1. User-archived collections created from Screen 4 归档 button
    state.archives.forEach((arc) => {
      cards.push({
        type: "user-archive",
        id: arc.id,
        title: arc.title || arc.keyword || "整理集",
        keyword: arc.keyword || arc.title || "",
        people: arc.people || [],
        photoIds: arc.photoIds || [],
        coverPhotoId: arc.coverPhotoId,
        countText: `${(arc.photoIds || []).length} 张`,
      });
    });

    // 2. Smart built-in archive units (Favorites, Similar Bursts, Rejected Cleanup)
    const favs = state.photos.filter((p) => p.is_favorite);
    cards.push({
      type: "favorites",
      title: state.lang === "zh" ? "收藏" : "Favorites",
      keyword: state.lang === "zh" ? "收藏" : "Favorites",
      coverPhotoId: favs.length ? favs[0].id : null,
      countText: `${favs.length} 张`,
      photos: getChronologicalPhotos(favs),
    });

    const burstCover = state.similarGroups.length && state.similarGroups[0].photos && state.similarGroups[0].photos[0]
      ? state.similarGroups[0].photos[0].id
      : null;
    cards.push({
      type: "bursts",
      title: state.lang === "zh" ? "相似连拍" : "Similar Bursts",
      coverPhotoId: burstCover,
      countText: `${state.similarGroups.length} 组`,
    });

    const rejCount = (state.status && state.status.rejected_summary && state.status.rejected_summary.count) || 0;
    const rejPhoto = state.photos.find((p) => p.rejected);
    cards.push({
      type: "rejected",
      title: state.lang === "zh" ? "待清理废片" : "Rejected",
      coverPhotoId: rejPhoto ? rejPhoto.id : null,
      countText: `${rejCount} 张`,
    });

    // Ensure at least 4 cards for crisp 2x2 Figma grid symmetry
    if (cards.length < 4) {
      const recentCover = state.photos.length ? state.photos[0].id : null;
      cards.push({
        type: "recent-set",
        title: "Logos",
        keyword: "Logo",
        coverPhotoId: recentCover,
        countText: state.photos.length ? `${state.photos.length} 张` : "",
        photos: getChronologicalPhotos(state.photos).slice(-30),
      });
    }

    cards.forEach((item) => {
      const onTap = () => {
        if (item.type === "bursts" || item.type === "rejected") {
          const drawer = document.getElementById("cleanupDrawer");
          drawer.classList.remove("hidden");
          drawer.scrollIntoView({ behavior: "smooth", block: "start" });
          refreshCleanup().catch(() => {});
          return;
        }
        const list = resolveArchivePhotos(item);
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
        ? () => {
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
    document.getElementById("removeModal").classList.remove("hidden");
    document.getElementById("removeCancelBtn").focus();
  }

  function closeRemoval() {
    removalIds = [];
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
      showToast(state.lang === "zh" ? `已移除 ${result.deleted} 张照片的索引，原图已保留` : `Removed ${result.deleted} from index. Originals kept.`);
      await Promise.all([refreshStatus(), refreshCleanup(), refreshPhotos(), refreshTimeline(), refreshPeople()]);
    } catch (err) {
      showToast(errorText(err));
    }
  }

  function renderSimilarGroups() {
    const list = document.getElementById("similarList");
    const empty = document.getElementById("similarEmpty");
    document.getElementById("similarCountBadge").textContent = `${state.similarGroups.length} 组`;
    list.innerHTML = "";

    if (!state.similarGroups.length) {
      empty.querySelector("p").textContent = canRead() ? "尚未发现相似连拍" : "请先在照片页授权访问相册";
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    state.similarGroups.forEach((g) => {
      const card = document.createElement("article");
      card.className = "sim-card";
      const extras = g.photos.filter((p) => p.id !== g.best_photo_id).map((p) => p.id);

      card.innerHTML = `
        <div class="sim-card-head">
          <div>
            <div class="sim-title">${g.count} 张相似照片</div>
            <div class="muted mono" style="font-size:11.5px">${escapeHtml(g.taken_at || "")}</div>
          </div>
          <button class="btn-outline sm keep-best-btn" type="button">只保留推荐项</button>
        </div>
        <div class="sim-strip">
          ${g.photos
            .map((p) => {
              const isBest = p.id === g.best_photo_id;
              return `
                <button class="sim-thumb${isBest ? " best" : ""}" data-pid="${p.id}" type="button">
                  <img src="${thumbUrl(p.id)}" alt="${escapeHtml(p.filename)}" loading="lazy" />
                  ${isBest ? '<span class="best-tag">推荐</span>' : ""}
                </button>
              `;
            })
            .join("")}
        </div>
      `;

      card.querySelectorAll(".sim-thumb").forEach((btn, index) => {
        attachFallback(btn.querySelector("img"), Number(btn.dataset.pid), false);
        btn.onclick = () =>
          openDetailViewer({
            photos: g.photos,
            index,
            keyword: state.lang === "zh" ? "相似连拍" : "Burst",
            people: [],
            sourceLabel: state.lang === "zh" ? "相似连拍" : "Burst",
          });
      });

      card.querySelector(".keep-best-btn").onclick = () => confirmRemoval(extras);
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
      ? "未获得照片权限。可以重试，或前往设置管理权限。"
      : needAccess
        ? "选择要查看的照片，索引仅保存在这台设备上。"
        : limited
          ? "仅显示已授权的照片，可随时更改选择。"
          : "已允许访问全部照片，索引仅保存在这台设备上。";

    document.getElementById("gallerySettings").classList.remove("hidden");
    document.getElementById("gallerySettingsText").textContent = message;
    action.textContent = denied ? "重新授权" : needAccess ? "选择照片" : limited ? "管理照片" : "重新扫描";
    action.classList.toggle("hidden", running || !(empty || limited || needAccess || scanFailed));
    action.disabled = manage.disabled = state.checkingAccess || running;
    manage.textContent = limited ? "更改选择" : "选择照片";
    manage.classList.toggle("hidden", !limited && !needAccess);
    notice.textContent = needAccess
      ? message
      : scanFailed
        ? state.scanProgress.last_error || "未能完成扫描，请重试。"
        : state.photoLoadError || (limited ? message : empty && !running ? "没有找到可查看的照片。" : "");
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
    document.getElementById("renameModal").classList.add("hidden");
    document.getElementById("renameInput").value = "";
    state.renamePersonId = null;
    state.status = null;
    state.photos = [];
    state.people = [];
    state.similarGroups = [];
    state.timeline = [];
    state.scanProgress = null;
    state.totalInScope = state.lastIndexedRefreshCount = 0;
    state.hasMore = state.loadingMore = state.photosLoading = false;
    state.photoLoadError = "";
    state.filters.ym = state.filters.person_name = "";
    state.filters.person_id = null;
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
    const root = document.documentElement;
    const previous = state.access;
    if (canRead()) root.classList.add("access-checking");
    let checked = false;
    try {
      state.access = await window.__TAURI__.core.invoke("gallery_access", { ask });
      checked = true;
      if (!canRead() || previous !== state.access || state.access === "limited") {
        clearGalleryView();
      }
      if (!document.hidden) root.classList.remove("access-checking");
      if (!canRead()) {
        if (ask && state.access === "denied" && previous === "denied") {
          await window.__TAURI__.core.invoke("open_gallery_settings");
        }
        await refreshStatus();
        return;
      }
      await Promise.all([
        refreshStatus(),
        refreshPhotos(),
        refreshTimeline(),
        refreshPeople(),
        state.activeTab === "tabCleanup" && refreshCleanup(),
      ]);
      if (ask || !previous || previous !== state.access || state.access === "limited") {
        await startIndex();
      }
    } catch (err) {
      if (!checked) {
        state.access = "denied";
        clearGalleryView();
      }
      showToast(errorText(err));
    } finally {
      state.checkingAccess = false;
      if (!document.hidden) root.classList.remove("access-checking");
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
      scanBtn.textContent = !canRead() ? "选择照片" : state.lang === "zh" ? "扫描相册" : "Scan";
      return;
    }

    const total = Math.max(0, Number(p.total_files) || 0);
    const processed = Math.max(0, Number(p.processed) || 0);
    const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : (p.running ? 8 : 100);

    if (p.running) {
      banner.classList.remove("hidden");
      document.getElementById("scanBannerTitle").textContent =
        p.phase === "discovering"
          ? "正在发现相册照片…"
          : `正在整理相册 ${processed} / ${total}（新增 ${p.indexed}）`;
      document.getElementById("scanBannerFile").textContent = p.current_file || "";
      document.getElementById("scanBannerBar").style.width = `${Math.max(4, pct)}%`;
      scanBtn.textContent = state.lang === "zh" ? "暂停扫描" : "Pause";
    } else {
      banner.classList.add("hidden");
      scanBtn.textContent = state.lang === "zh" ? "扫描相册" : "Scan";
    }

    statsBox.classList.remove("hidden");
    const line = p.running
      ? `整理进度：${processed} / ${total}（新增 ${p.indexed} · 跳过 ${p.skipped}${p.failed ? ` · 异常跳过 ${p.failed}` : ""}）`
      : `${({ paused: "已暂停", stopped: "已停止", failed: "扫描失败" })[p.phase] || "扫描完成"}：共 ${total} 张 · 新增 ${p.indexed} · 跳过 ${p.skipped}${p.failed ? ` · 异常跳过 ${p.failed}` : ""}`;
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
      if (prog.indexed > state.lastIndexedRefreshCount && (prog.indexed - state.lastIndexedRefreshCount >= 100 || state.photos.length === 0)) {
        state.lastIndexedRefreshCount = prog.indexed;
        refreshPhotos();
      }
      startScanPolling();
    } else {
      stopScanPolling();
      if (prevRunning || isCompleteEvent) {
        state.lastIndexedRefreshCount = 0;
        Promise.all([refreshStatus(), refreshPhotos(), refreshTimeline(), refreshPeople(), state.activeTab === "tabCleanup" && refreshCleanup()])
          .catch((err) => showToast(errorText(err)));
        if (prog && prog.phase === "failed") {
          showToast(prog.last_error || "扫描失败，请重试");
        } else if (prog && ["done", "complete"].includes(prog.phase)) {
          if (prog.failed) showToast(`整理完成，${prog.failed} 张照片未能读取`);
          else if (prog.indexed > 0) showToast(`整理完成，新增 ${prog.indexed} 张照片`);
        } else if (prog && ["paused", "stopped"].includes(prog.phase)) {
          showToast(prog.last_error || "已暂停扫描，可随时继续");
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
          await refreshStatus();
          const nowPacks = (state.status && state.status.packs) || [];
          const newlyInstalled = nowPacks.filter((p) => p.installed && !prevInstalled.has(p.id));
          if (newlyInstalled.length > 0) {
            newlyInstalled.forEach((p) => prevInstalled.add(p.id));
            try {
              await bridgeCall("reload_models", "POST", "/api/models/reload");
              await refreshStatus();
              if (canRead() && newlyInstalled.some((p) => p.id === "mobile_core" || p.id === "mobile_face")) {
                showToast(
                  state.lang === "zh"
                    ? "离线模型已就绪，正在更新相册索引…"
                    : "Offline models ready, updating library…"
                );
                startIndex().catch(() => {});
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
        : label || "多核低功耗加速";
    document.getElementById("accelRuntimeMode").textContent = accel.fallback_reason || runtimeMode || "";
    document.getElementById("accelArchLine").textContent = accel.device_arch
      ? `${state.lang === "zh" ? "设备规格" : "Hardware"}：${accel.device_arch}`
      : "";
    document.getElementById("accelLatency").textContent =
      state.lang === "zh"
        ? `启动自检 ${accel.latency_ms.toFixed(1)} ms`
        : `Self-check ${accel.latency_ms.toFixed(1)} ms`;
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
          showToast(
            state.lang === "zh"
              ? `已切换引擎：${state.status.accel.label_zh || opt.label_zh}`
              : `Switched to ${state.status.accel.label_en || opt.label_en}`
          );
        } catch (err) {
          showToast(`切换失败：${err.message}`);
        }
      };
      segEl.appendChild(btn);
    });

    const dev = st.device;
    document.getElementById("chargingOnlyToggle").checked = Boolean(dev.charging_only_backfill);
    document.querySelectorAll("#thermalSeg .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.thermal === dev.thermal);
    });

    let policyText = "当前策略：正常全速整理";
    if (dev.thermal === "serious" || dev.thermal === "critical") {
      policyText = "当前策略：机身偏热，已自动暂停后台整理";
    } else if (dev.thermal === "fair") {
      policyText = "当前策略：机身微热，已降速护温";
    } else if (dev.charging_only_backfill && !dev.charging) {
      policyText = "当前策略：等待插电后继续后台补全";
    }
    document.getElementById("throttleSummary").textContent = policyText;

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
        statusHtml = `<span class="status-pill warn mono">${state.lang === "zh" ? "下载中" : "Downloading"} ${pk.progress_pct}%</span>`;
        actionHtml = `<button class="btn-outline sm" type="button" disabled>${pk.progress_pct}%</button>`;
      } else if (pk.installed) {
        statusHtml = `<span class="status-pill ok">${state.lang === "zh" ? "已就绪" : "Ready"}</span>`;
        actionHtml = pk.required
          ? `<span class="muted">${state.lang === "zh" ? "已安装" : "Installed"}</span>`
          : `<button class="btn-outline sm pack-del-btn" data-pack="${pk.id}" type="button">${state.lang === "zh" ? "删除" : "Remove"}</button>`;
      } else {
        statusHtml = `<span class="status-pill warn">${state.lang === "zh" ? "未下载" : "Not installed"}</span>`;
        const dlLabel = pk.error
          ? (state.lang === "zh" ? "重试下载" : "Retry")
          : (state.lang === "zh" ? "下载" : "Download");
        actionHtml = `<button class="btn-dark sm pack-dl-btn" data-pack="${pk.id}" type="button">${dlLabel}</button>`;
      }

      const card = document.createElement("article");
      card.className = "pack-card";
      card.innerHTML = `
        <div class="card-row">
          <div class="card-title">${escapeHtml(name)}</div>
          ${statusHtml}
        </div>
        <div class="card-sub">${escapeHtml(desc)}</div>
        ${pk.downloading ? `<div class="pack-progress-track"><div class="pack-progress-fill" style="width:${Math.max(4, pk.progress_pct)}%"></div></div>` : ""}
        ${pk.error ? `<div class="pack-error">${escapeHtml(pk.error)}</div>` : ""}
        <div class="pack-meta">
          <span class="mono">${pk.installed && pk.downloaded_mb > 0 ? `${pk.downloaded_mb} MB` : `约 ${pk.size_mb} MB`}</span>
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
            showToast(`下载失败：${err.message}`);
          }
        };
      }

      const delBtn = card.querySelector(".pack-del-btn");
      if (delBtn) {
        delBtn.onclick = async () => {
          try {
            await bridgeCall("delete_pack", "POST", `/api/packs/${pk.id}/delete`, {
              pack_id: pk.id,
            });
            showToast(state.lang === "zh" ? `已移除：${name}` : `Removed ${name}`);
            await refreshStatus();
          } catch (err) {
            showToast(`移除失败：${err.message}`);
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
    }
    if (tabId === "tabPhotos" && state.photos.length > 0) {
      requestAnimationFrame(() => {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
      });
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

  function applyLanguage() {
    const dict = I18N[state.lang];
    document.querySelectorAll("[data-i18n]").forEach((el) => {
      const key = el.dataset.i18n;
      if (dict[key]) el.textContent = dict[key];
    });
    document.getElementById("searchInput").placeholder = dict.search_placeholder;
    document.getElementById("langToggleBtn").textContent = state.lang === "zh" ? "EN" : "中";
    document.getElementById("themeToggleBtn").textContent =
      state.theme === "dark" ? dict.theme_light : dict.theme_dark;
    renderCleanupHeader();
    renderSettings();
    renderOrganizeGrid();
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

    // Screen 2 Search Input
    const searchInput = document.getElementById("searchInput");
    const clearBtn = document.getElementById("clearSearchBtn");
    searchInput.addEventListener("input", () => {
      clearBtn.classList.toggle("hidden", !searchInput.value.trim());
    });
    clearBtn.onclick = () => {
      searchInput.value = "";
      clearBtn.classList.add("hidden");
      searchInput.focus();
    };
    searchInput.addEventListener("keydown", (ev) => {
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
    document.getElementById("viewerArchiveBtn").onclick = archiveCurrentPhotoSet;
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

    // Gallery scan & permissions
    async function runGalleryScan() {
      if (!canRead()) return syncGallery(true);
      if (state.scanProgress && state.scanProgress.running) {
        try {
          const prog = await bridgeCall("stop_scan", "POST", "/api/scan/stop");
          applyScanProgress(prog, false);
          showToast("正在暂停扫描…");
        } catch (err) {
          showToast(`暂停失败：${err.message}`);
        }
        return;
      }
      try {
        await startIndex();
      } catch (err) {
        showToast(`启动扫描失败：${errorText(err)}`);
      }
    }

    document.getElementById("scanGalleryBtn").onclick = runGalleryScan;
    document.getElementById("resetFiltersBtn").onclick = () => {
      state.filters = { q: "", favorites_only: false, cull: "", orientation: "", color: "", ym: "", person_id: null, person_name: "" };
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
      await bridgeCall("run_self_check", "POST", "/api/self-check");
      await refreshStatus();
      showToast("硬件加速自检完成");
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
          dlLink.href = info.download_url || info.release_url;
          dlLink.textContent = state.lang === "zh" ? "下载新版安装包" : "Download APK";
          actionRow.classList.remove("hidden");
        } else {
          statusEl.textContent = state.lang === "zh" ? `已是最新版本（v${info.current_version}）` : `Up to date (v${info.current_version})`;
          actionRow.classList.add("hidden");
        }
      } catch (err) {
        statusEl.textContent = err.message || "检查更新失败，请稍后重试";
        actionRow.classList.add("hidden");
      } finally {
        btn.disabled = false;
        btn.textContent = state.lang === "zh" ? "检查更新" : "Check";
      }
    };

    async function pushDevicePatch(patch) {
      const next = { ...((state.status && state.status.device) || {}), ...patch };
      await bridgeCall("set_device_state", "POST", "/api/device", next);
      await refreshStatus();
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

    document.getElementById("renameCancelBtn").onclick = () => {
      document.getElementById("renameModal").classList.add("hidden");
    };
    document.getElementById("renameSaveBtn").onclick = async () => {
      const name = document.getElementById("renameInput").value.trim();
      if (!state.renamePersonId || !name) return;
      await bridgeCall("rename_person", "POST", `/api/people/${state.renamePersonId}/rename`, {
        person_id: state.renamePersonId,
        name,
      });
      document.getElementById("renameModal").classList.add("hidden");
      showToast("已更新人物名称");
      refreshPeople();
    };
  }

  function bindAndroidBack() {
    const app = window.__TAURI__.app;
    if (!app || !app.onBackButtonPress) return;
    const remove = document.getElementById("removeModal");
    const rename = document.getElementById("renameModal");
    const settings = document.getElementById("settingsBackdrop");
    const detailInfo = document.getElementById("viewerInfoBackdrop");
    const viewer = document.getElementById("viewerModal");
    const triage = document.getElementById("triageOverlay");
    const search = document.getElementById("searchOverlay");
    const visible = (node) => !node.classList.contains("hidden");
    let listener = null;

    function goBack() {
      if (visible(remove)) closeRemoval();
      else if (visible(rename)) document.getElementById("renameCancelBtn").click();
      else if (visible(settings)) closeSettingsSheet();
      else if (visible(detailInfo)) closeDetailInfoSheet();
      else if (visible(viewer)) closeViewer();
      else if (visible(triage)) closeTriageOverlay();
      else if (visible(search)) closeSearchOverlay();
      else switchTab("tabPhotos");
    }

    const update = () => {
      const required =
        visible(remove) || visible(rename) || visible(settings) || visible(detailInfo) ||
        visible(viewer) || visible(triage) || visible(search) || state.activeTab !== "tabPhotos";
      if (required && !listener) {
        listener = app.onBackButtonPress(goBack).catch(() => null);
      } else if (!required && listener) {
        listener.then((handle) => handle && handle.unregister()).catch(() => {});
        listener = null;
      }
    };

    const observer = new MutationObserver(update);
    [remove, rename, settings, detailInfo, viewer, triage, search, document.getElementById("tabPhotos")].forEach((node) =>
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
      document.querySelector(".engine-switch-wrap").classList.add("hidden");
      document.getElementById("chargingOnlyToggle").closest("article").classList.add("hidden");
      bindAndroidBack();
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) document.documentElement.classList.add("access-checking");
        else syncGallery();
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
