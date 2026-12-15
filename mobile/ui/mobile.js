(() => {
  const isTauri = Boolean(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke);

  const state = {
    lang: "zh",
    theme: "light",
    activeTab: "tabPhotos",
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
    draftFilters: null,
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
    viewerIndex: -1,
    viewerGroup: null,
    refreshAfterViewer: false,
    renamePersonId: null,
  };

  const I18N = {
    zh: {
      people_title: "人物",
      cleanup_title: "清理",
      cleanup_sub: "连拍择优与废片整理",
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
      nav_photos: "照片",
      nav_people: "人物",
      nav_cleanup: "清理",
      nav_settings: "设置",
      search_placeholder: "搜文件名、相册、色调或日期…",
      theme_light: "浅色",
      theme_dark: "暗房",
    },
    en: {
      people_title: "People",
      cleanup_title: "Cleanup",
      cleanup_sub: "Burst picks & rejected shots",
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
      nav_photos: "Photos",
      nav_people: "People",
      nav_cleanup: "Cleanup",
      nav_settings: "Settings",
      search_placeholder: "Search filenames, albums, colors, or dates…",
      theme_light: "Light",
      theme_dark: "Darkroom",
    },
  };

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

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2200);
  }

  function buildSearchUrl(offset) {
    const p = new URLSearchParams();
    if (state.filters.q) p.set("q", state.filters.q);
    if (state.filters.favorites_only) p.set("favorites", "1");
    if (state.filters.cull) p.set("cull", state.filters.cull);
    if (state.filters.orientation) p.set("orientation", state.filters.orientation);
    if (state.filters.color) p.set("color", state.filters.color);
    if (state.filters.ym) p.set("ym", state.filters.ym);
    if (state.filters.person_id) p.set("person_id", String(state.filters.person_id));
    p.set("limit", "120");
    p.set("offset", String(offset));
    return `/api/search?${p.toString()}`;
  }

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
  }

  async function refreshPhotos(append = false) {
    if (append && (!state.hasMore || state.loadingMore || state.photosLoading)) return;
    const requestId = ++state.photoRequest;
    const offset = append ? state.photos.length : 0;
    let appendedFrom = 0;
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
    const payload = {
      params: {
        q: state.filters.q,
        favorites_only: state.filters.favorites_only,
        cull: state.filters.cull || null,
        orientation: state.filters.orientation || null,
        color: state.filters.color || null,
        ym: state.filters.ym || null,
        person_id: state.filters.person_id,
        limit: 120,
        offset,
      },
    };
    try {
      const res = await bridgeCall("search_photos", "GET", buildSearchUrl(offset), payload);
      if (requestId !== state.photoRequest || !canRead()) return;
      const currentId = !state.viewerGroup && (state.photos[state.viewerIndex] || {}).id;
      const page = res.results || [];
      state.photos = append ? state.photos.concat(page) : page;
      if (append) appendedFrom = offset;
      state.hasMore = Boolean(res.has_more && page.length);
      state.totalInScope = res.total_in_scope == null ? state.photos.length : res.total_in_scope;
      if (currentId) {
        const idx = state.photos.findIndex(photo => photo.id === currentId);
        if (idx === -1) closeViewer();
        else {
          state.viewerIndex = idx;
          renderViewer();
        }
      }
      document.getElementById("photoCountText").textContent =
        state.lang === "zh" ? `共 ${state.totalInScope} 张照片` : `${state.totalInScope} photos`;
      document.getElementById("searchLatencyText").textContent =
        res.elapsed_ms !== undefined ? `${res.elapsed_ms.toFixed(1)} ms` : "";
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
      document.getElementById("photoCountText").textContent =
        state.lang === "zh" ? "照片暂时无法加载" : "Photos are unavailable";
      document.getElementById("searchLatencyText").textContent = "";
    } finally {
      if (requestId === state.photoRequest) {
        state.photosLoading = state.loadingMore = false;
        more.disabled = false;
        renderQuickStrip();
        renderPhotoGrid(appendedFrom);
        renderGalleryAccess();
      }
    }
  }

  async function refreshPeople() {
    const revision = state.accessRevision;
    const people = canRead() ? await bridgeCall("list_people", "GET", "/api/people") : [];
    if (revision !== state.accessRevision) return;
    state.people = people;
    renderPeople();
  }

  async function refreshCleanup() {
    const revision = state.accessRevision;
    const groups = canRead() ? await bridgeCall("get_similar_groups", "GET", "/api/similar?threshold=0.93", {
      threshold: 0.93,
    }) : [];
    if (revision !== state.accessRevision) return;
    state.similarGroups = groups;
    renderCleanupHeader();
    renderSimilarGroups();
  }

  async function refreshTimeline() {
    const revision = state.accessRevision;
    const timeline = canRead() ? await bridgeCall("get_timeline", "GET", "/api/timeline") : [];
    if (revision !== state.accessRevision) return;
    state.timeline = timeline;
    renderTimelinePills();
  }

  function hasActiveSheetFilter() {
    const f = state.filters;
    return Boolean(f.color || f.orientation || f.cull || f.ym);
  }

  function renderQuickStrip() {
    const f = state.filters;
    document.getElementById("filterDot").classList.toggle("hidden", !hasActiveSheetFilter());

    document.querySelectorAll("#quickStrip .chip[data-quick]").forEach((btn) => {
      const k = btn.dataset.quick;
      const on =
        (k === "all" && !f.favorites_only && !f.cull && !f.orientation && !f.color && !f.person_id && !f.ym) ||
        (k === "fav" && f.favorites_only) ||
        (k === "rated" && f.cull === "rated") ||
        (k === "landscape" && f.orientation === "landscape") ||
        (k === "portrait" && f.orientation === "portrait");
      btn.classList.toggle("active", on);
    });

    const slot = document.getElementById("activeTagsSlot");
    slot.innerHTML = "";
    if (f.color) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip active";
      b.innerHTML = `<span class="swatch-chip-dot" style="background:${f.color}"></span>×`;
      b.onclick = () => {
        state.filters.color = "";
        refreshPhotos();
      };
      slot.appendChild(b);
    }
    if (f.person_id) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip active";
      b.textContent = `${state.filters.person_name || `人物 ${f.person_id}`} ×`;
      b.onclick = () => {
        state.filters.person_id = null;
        state.filters.person_name = "";
        refreshPhotos();
      };
      slot.appendChild(b);
    }
    if (f.ym) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "chip active mono";
      b.textContent = `${f.ym} ×`;
      b.onclick = () => {
        state.filters.ym = "";
        refreshPhotos();
      };
      slot.appendChild(b);
    }
  }

  function renderPhotoGrid(appendedFrom = 0) {
    const grid = document.getElementById("photoGrid");
    const empty = document.getElementById("photoEmpty");
    if (grid.querySelectorAll(".photo-column").length !== 2) appendedFrom = 0;
    if (!appendedFrom) grid.innerHTML = "";
    const more = document.getElementById("loadMorePhotos");
    more.classList.toggle("hidden", !state.hasMore);
    more.textContent = `加载更多（${state.photos.length} / ${state.totalInScope}）`;
    const hasFilters = Boolean(
      state.filters.q || state.filters.favorites_only || state.filters.cull ||
      state.filters.orientation || state.filters.color || state.filters.ym || state.filters.person_id
    );
    const showPlaceholders = !state.photos.length && (state.photosLoading || !hasFilters || !canRead());
    document.getElementById("app").classList.toggle("is-empty-gallery", showPlaceholders);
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
      [76, 148, 126, 208, 144, 174, 124, 194, 112, 162].forEach((height) => {
        const tile = document.createElement("div");
        tile.className = "photo-tile photo-skeleton";
        tile.style.setProperty("--skeleton-height", `${height}px`);
        tile.setAttribute("aria-hidden", "true");
        grid.appendChild(tile);
      });
      return;
    }
    document.getElementById("app").classList.remove("is-empty-gallery");
    if (!state.photos.length) {
      const emptySub = document.getElementById("photoEmptySub");
      if (state.photoLoadError) {
        document.getElementById("photoEmptyTitle").textContent = "照片暂时无法加载";
        emptySub.textContent = "请检查手机相册权限，稍后重试。";
      } else if (state.filters.q) {
        document.getElementById("photoEmptyTitle").textContent = `没有找到匹配「${state.filters.q}」的照片`;
        emptySub.textContent = "当前可按文件名、拍摄日期、相机镜头、色调（如蓝/日落/夜景）或构图搜索";
      } else if (hasFilters) {
        document.getElementById("photoEmptyTitle").textContent = "没有符合筛选条件的照片";
        emptySub.textContent = "";
      } else {
        document.getElementById("photoEmptyTitle").textContent = "还没有导入手机照片";
        emptySub.textContent = "点击下方按钮从手机相册离线导入，最新拍摄的照片会优先显示";
      }
      document.getElementById("resetFiltersBtn").classList.toggle("hidden", !hasFilters);
      document.getElementById("scanGalleryBtn").classList.toggle("hidden", hasFilters);
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    const columns = appendedFrom ? Array.from(grid.children)
      : [document.createElement("div"), document.createElement("div")];
    const heights = columns.map(column => Number(column.dataset.height) || 0);
    columns.forEach(column => {
      column.className = "photo-column";
      column.setAttribute("role", "presentation");
    });
    state.photos.slice(appendedFrom).forEach((p, pageIndex) => {
      const idx = appendedFrom + pageIndex;
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = `photo-tile${p.rejected ? " rejected" : ""}`;
      const ratio = p.width && p.height ? Math.max(0.58, Math.min(1.8, p.width / p.height)) : 1;
      tile.style.aspectRatio = String(ratio);
      tile.style.setProperty("--photo-height", (100 / ratio) + "%");
      tile.setAttribute("aria-posinset", String(idx + 1));
      tile.setAttribute("aria-setsize", String(state.totalInScope));
      tile.setAttribute("role", "listitem");

      const badges = [];
      if (p.rating > 0) badges.push(`<span class="tile-pill amber">★${p.rating}</span>`);
      if (p.match_pct) badges.push(`<span class="tile-pill mono">${p.match_pct}%</span>`);

      tile.innerHTML = `
        <img src="${thumbUrl(p.id)}" alt="${escapeHtml(p.filename)}" loading="lazy" />
        ${p.is_favorite ? '<span class="tile-fav">♥</span>' : ""}
        ${badges.length ? `<div class="tile-badges">${badges.join("")}</div>` : ""}
      `;
      attachFallback(tile.querySelector("img"), p.id, false);
      tile.onclick = () => openViewer(idx);
      const side = heights[0] <= heights[1] ? 0 : 1;
      heights[side] += 1 / ratio + 0.055;
      columns[side].appendChild(tile);
    });
    columns.forEach((column, i) => { column.dataset.height = String(heights[i]); });
    if (!appendedFrom) grid.append(...columns);
  }

  function renderPeople() {
    const grid = document.getElementById("peopleGrid");
    const empty = document.getElementById("peopleEmpty");
    const sub = document.getElementById("peopleSubtitle");
    sub.textContent =
      state.lang === "zh"
        ? `共识别 ${state.people.length} 位人物 · 仅本地保存`
        : `${state.people.length} people · stored on device`;

    grid.innerHTML = "";
    if (!state.people.length) {
      empty.classList.remove("hidden");
      return;
    }
    empty.classList.add("hidden");

    const maxCount = Math.max(...state.people.map((x) => x.photo_count), 1);
    state.people.forEach((person) => {
      const scale = 0.88 + 0.22 * (person.photo_count / maxCount);
      const size = Math.round(78 * scale);

      const card = document.createElement("div");
      card.className = "person-card";
      card.innerHTML = `
        <div class="person-avatar-wrap" style="width:${size}px;height:${size}px">
          <img src="${thumbUrl(person.cover_photo_id)}" alt="${escapeHtml(person.display_name)}" />
        </div>
        <div class="person-name-row">
          <span class="person-name">${escapeHtml(person.display_name)}</span>
          <button class="person-edit" type="button" aria-label="重命名">✎</button>
        </div>
        <span class="person-count mono">${person.photo_count} 张</span>
      `;
      attachFallback(card.querySelector("img"), person.cover_photo_id, false);
      card.querySelector(".person-avatar-wrap").onclick = () => {
        state.filters.person_id = person.id;
        state.filters.person_name = person.display_name;
        switchTab("tabPhotos");
        refreshPhotos();
      };
      card.querySelector(".person-edit").onclick = (ev) => {
        ev.stopPropagation();
        openRenameModal(person);
      };
      grid.appendChild(card);
    });
  }

  function renderCleanupHeader() {
    const st = canRead() ? state.status : null;
    const rejCount = st ? st.rejected_summary.count : 0;
    document.getElementById("reclaimTotalVal").textContent = state.lang === "zh" ? `${rejCount} 张` : String(rejCount);
    const purgeBtn = document.getElementById("purgeRejectedBtn");
    purgeBtn.textContent =
      state.lang === "zh" ? "从索引移除废片" : "Remove rejected photos from index";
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
        ids, remove_files: false,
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
                  ${isBest ? '<span class="best-tag">推荐保留</span>' : ""}
                </button>
              `;
            })
            .join("")}
        </div>
      `;

      card.querySelectorAll(".sim-thumb").forEach((btn, index) => {
        attachFallback(btn.querySelector("img"), Number(btn.dataset.pid), false);
        btn.onclick = () => openViewer(index, g.photos);
      });

      card.querySelector(".keep-best-btn").onclick = () => confirmRemoval(extras);

      list.appendChild(card);
    });
  }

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
    const message = denied ? "未获得照片权限。可以重试，或前往设置管理权限。"
      : needAccess ? "选择要查看的照片，索引仅保存在这台设备上。"
      : limited ? "仅显示已授权的照片，可随时更改选择。"
      : "已允许访问全部照片，索引仅保存在这台设备上。";
    document.getElementById("gallerySettings").classList.remove("hidden");
    document.getElementById("gallerySettingsText").textContent = message;
    action.textContent = denied ? "重新授权" : needAccess ? "选择照片" : limited ? "管理照片" : "重新扫描";
    action.classList.toggle("hidden", running || !(empty || limited || needAccess || scanFailed));
    action.disabled = manage.disabled = state.checkingAccess || running;
    manage.textContent = limited ? "更改选择" : "选择照片";
    manage.classList.toggle("hidden", !limited && !needAccess);
    notice.textContent = needAccess ? message
      : scanFailed ? state.scanProgress.last_error || "未能完成扫描，请重试。"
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
    closeRemoval();
    closeFilterSheet();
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
    state.draftFilters = null;
    state.filters.ym = state.filters.person_name = "";
    state.filters.person_id = null;
    if (!canRead()) document.getElementById("closeSearchBtn").click();
    for (const id of ["photoCountText", "searchLatencyText", "scanBannerFile", "settingsScanFile",
      "settingsScanLine", "viewerFileName", "viewerGear", "viewerExposure", "viewerPalette"]) {
      document.getElementById(id).textContent = "";
    }
    renderPhotoGrid();
    renderQuickStrip();
    renderPeople();
    renderCleanupHeader();
    renderSimilarGroups();
    renderTimelinePills();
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
      await Promise.all([refreshStatus(), refreshPhotos(), refreshTimeline(), refreshPeople(),
        state.activeTab === "tabCleanup" && refreshCleanup()]);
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
      : `${({paused: "已暂停", stopped: "已停止", failed: "扫描失败"})[p.phase] || "扫描完成"}：共 ${total} 张 · 新增 ${p.indexed} · 跳过 ${p.skipped}${p.failed ? ` · 异常跳过 ${p.failed}` : ""}`;
    document.getElementById("settingsScanLine").textContent = line;
    document.getElementById("settingsScanFile").textContent = p.running
      ? (p.current_file || "")
      : (p.last_error || "");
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
        Promise.all([refreshStatus(), refreshPhotos(), refreshTimeline(), state.activeTab === "tabCleanup" && refreshCleanup()])
          .catch(err => showToast(errorText(err)));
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
    const anyDownloading = ((state.status && state.status.packs) || []).some((p) => p.downloading);
    if (anyDownloading && !packPollTimer) {
      packPollTimer = setInterval(async () => {
        try {
          await refreshStatus();
          if (!((state.status && state.status.packs) || []).some((p) => p.downloading)) {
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

  function renderSettings() {
    const st = state.status;
    if (!st) return;

    document.getElementById("versionLine").textContent = `Aperdex Mobile v${st.version}`;

    const accel = st.accel;
    const label = state.lang === "zh" ? accel.label_zh : accel.label_en;
    const runtimeMode = state.lang === "zh" ? accel.runtime_mode_zh : accel.runtime_mode_en;
    document.getElementById("accelEngineName").textContent = nativeGallery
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
    (st.packs || []).filter(pk => !nativeGallery || pk.id === "mobile_core" || pk.installed).forEach((pk) => {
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
        actionHtml = `<button class="btn-amber sm pack-dl-btn" data-pack="${pk.id}" type="button">${dlLabel}</button>`;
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

  function renderTimelinePills() {
    const wrap = document.getElementById("monthPills");
    wrap.innerHTML = "";
    const activeYm = (state.draftFilters || state.filters).ym;

    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = `pill-opt${!activeYm ? " active" : ""}`;
    allBtn.textContent = "全部";
    allBtn.onclick = () => {
      state.draftFilters.ym = "";
      renderTimelinePills();
    };
    wrap.appendChild(allBtn);

    state.timeline.slice(0, 10).forEach((m) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `pill-opt mono${activeYm === m.ym ? " active" : ""}`;
      btn.textContent = `${m.ym} (${m.count})`;
      btn.onclick = () => {
        state.draftFilters.ym = m.ym;
        renderTimelinePills();
      };
      wrap.appendChild(btn);
    });
  }

  function openFilterSheet() {
    state.draftFilters = { ...state.filters };
    syncFilterSheetUI();
    renderTimelinePills();
    document.getElementById("filterBackdrop").classList.remove("hidden");
  }

  function closeFilterSheet() {
    document.getElementById("filterBackdrop").classList.add("hidden");
  }

  function syncFilterSheetUI() {
    const df = state.draftFilters;
    document.querySelectorAll("#swatchRow .swatch-dot").forEach((b) => {
      b.classList.toggle("active", df.color.toLowerCase() === b.dataset.color.toLowerCase());
    });
    document.querySelectorAll("#orientPills .pill-opt").forEach((b) => {
      b.classList.toggle("active", df.orientation === b.dataset.orient);
    });
    document.querySelectorAll("#cullPills .pill-opt").forEach((b) => {
      b.classList.toggle("active", df.cull === b.dataset.cull);
    });
  }

  function viewerPhotos() {
    return state.viewerGroup || state.photos;
  }

  function openViewer(index, group = null) {
    if (index < 0 || index >= (group || state.photos).length) return;
    state.viewerGroup = group;
    state.viewerIndex = index;
    document.getElementById("viewerModal").classList.remove("hidden");
    renderViewer();
  }

  function closeViewer() {
    document.getElementById("viewerModal").classList.add("hidden");
    const img = document.getElementById("viewerImg");
    img.onerror = null;
    delete img.dataset.photoId;
    img.removeAttribute("src");
    document.getElementById("viewerInfoDrawer").classList.add("hidden");
    state.viewerIndex = -1;
    state.viewerGroup = null;
    if (state.refreshAfterViewer) {
      state.refreshAfterViewer = false;
      refreshPhotos();
    }
  }

  async function moveViewer(direction) {
    const index = state.viewerIndex;
    const photos = viewerPhotos();
    if (index < 0 || !photos[index]) return;
    if (direction > 0 && index === photos.length - 1 && !state.viewerGroup && state.hasMore) {
      if (state.loadingMore) return;
      await refreshPhotos(true);
      if (state.viewerIndex !== index || viewerPhotos()[index] !== photos[index]) return;
    }
    const next = index + direction;
    if (next < 0 || next >= viewerPhotos().length) return;
    state.viewerIndex = next;
    renderViewer();
  }

  function renderViewer() {
    const photos = viewerPhotos();
    const p = photos[state.viewerIndex];
    if (!p) return;

    const total = state.viewerGroup ? photos.length : state.totalInScope;
    document.getElementById("viewerCounter").textContent = `${state.viewerIndex + 1} / ${total}`;
    document.getElementById("viewerPrevBtn").classList.toggle("hidden", state.viewerIndex === 0);
    document.getElementById("viewerNextBtn").classList.toggle("hidden", state.viewerIndex + 1 >= total);
    const viewerImg = document.getElementById("viewerImg");
    if (viewerImg.dataset.photoId !== String(p.id)) {
      delete viewerImg.dataset.fallbackDone;
      viewerImg.dataset.photoId = String(p.id);
      attachFallback(viewerImg, p.id, true);
      viewerImg.src = fullUrl(p.id);
    }
    const favBtn = document.getElementById("viewerFavBtn");
    favBtn.textContent = p.is_favorite ? "♥" : "♡";
    favBtn.classList.toggle("active", p.is_favorite);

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
        if (state.activeTab !== "tabPhotos") switchTab("tabPhotos");
        state.filters.color = hex;
        refreshPhotos();
      };
      pal.appendChild(btn);
    });

    document.querySelectorAll("#viewerStars .star-btn").forEach((b) => {
      const s = Number(b.dataset.star);
      b.classList.toggle("on", s <= p.rating);
    });

    const rejBtn = document.getElementById("viewerRejectBtn");
    rejBtn.classList.toggle("danger", p.rejected);
    rejBtn.textContent = p.rejected ? "取消废片" : "废片";

    document.getElementById("viewerFileName").textContent = `${p.filename} · ${p.width}×${p.height} · ${fmtBytes(p.size_bytes)}`;
    const gear = [p.camera, p.lens].filter(Boolean).join(" · ");
    document.getElementById("viewerGear").textContent = gear || p.album_name;
    document.getElementById("viewerExposure").textContent = [p.exposure, p.taken_at].filter(Boolean).join(" · ");
  }

  async function mutateCurrentPhoto(patch) {
    const p = viewerPhotos()[state.viewerIndex];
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
    const tile = state.photos.find(photo => photo.id === p.id);
    for (const photo of new Set([p, tile])) {
      if (!photo) continue;
      if (patch.rating !== undefined) photo.rating = patch.rating;
      if (patch.rejected !== undefined) photo.rejected = patch.rejected;
      if (patch.favorite !== undefined) photo.is_favorite = patch.favorite;
    }
    renderViewer();
    renderPhotoGrid();
    if (state.filters.favorites_only || state.filters.cull) {
      if (state.viewerIndex < 0) refreshPhotos();
      else state.refreshAfterViewer = true;
    }
    refreshStatus().catch(err => showToast(errorText(err)));
    if (state.activeTab === "tabCleanup") refreshCleanup().catch(err => showToast(errorText(err)));
  }

  function switchTab(tabId) {
    if (tabId !== "tabPhotos") {
      document.getElementById("app").classList.remove("search-mode", "has-search-query");
    }
    state.activeTab = tabId;
    window.scrollTo(0, 0);
    document.querySelectorAll(".tab-panel").forEach((el) => {
      el.classList.toggle("active", el.id === tabId);
    });
    document.querySelectorAll(".bottom-nav .nav-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tabId);
    });
    if (tabId === "tabPeople") refreshPeople();
    if (tabId === "tabCleanup") refreshCleanup();
    if (tabId === "tabSettings") refreshStatus();
  }

  function openRenameModal(person) {
    state.renamePersonId = person.id;
    const input = document.getElementById("renameInput");
    input.value = person.name || person.display_name;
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
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function bindEvents() {
    document.querySelectorAll(".bottom-nav .nav-btn").forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });

    let searchTimer = null;
    const searchInput = document.getElementById("searchInput");
    const clearBtn = document.getElementById("clearSearchBtn");
    const appShell = document.getElementById("app");
    const syncSearchMode = () => {
      appShell.classList.toggle("has-search-query", Boolean(searchInput.value.trim()));
    };
    document.getElementById("openSearchBtn").onclick = () => {
      switchTab("tabPhotos");
      appShell.classList.add("search-mode");
      syncSearchMode();
      window.setTimeout(() => searchInput.focus(), 0);
    };
    document.getElementById("closeSearchBtn").onclick = () => {
      clearTimeout(searchTimer);
      appShell.classList.remove("search-mode", "has-search-query");
      searchInput.blur();
      searchInput.value = "";
      clearBtn.classList.add("hidden");
      if (state.filters.q) {
        state.filters.q = "";
        refreshPhotos();
      }
      window.scrollTo(0, 0);
    };

    document.querySelectorAll("#searchDiscover [data-query]").forEach((button) => {
      button.onclick = () => {
        searchInput.value = button.dataset.query || "";
        clearBtn.classList.toggle("hidden", !searchInput.value);
        syncSearchMode();
        state.filters.q = searchInput.value.trim();
        refreshPhotos();
      };
    });

    searchInput.addEventListener("input", () => {
      const val = searchInput.value.trim();
      clearBtn.classList.toggle("hidden", !val);
      syncSearchMode();
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.filters.q = val;
        refreshPhotos();
      }, 180);
    });
    clearBtn.onclick = () => {
      clearTimeout(searchTimer);
      searchInput.value = "";
      clearBtn.classList.add("hidden");
      syncSearchMode();
      state.filters.q = "";
      refreshPhotos();
    };
    searchInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        clearTimeout(searchTimer);
        state.filters.q = searchInput.value.trim();
        refreshPhotos();
        searchInput.blur();
      } else if (event.key === "Escape") {
        if (searchInput.value) clearBtn.click();
        else document.getElementById("closeSearchBtn").click();
      }
    });

    document.querySelectorAll("#quickStrip .chip[data-quick]").forEach((btn) => {
      btn.onclick = () => {
        const k = btn.dataset.quick;
        if (k === "all") {
          state.filters.favorites_only = false;
          state.filters.cull = "";
          state.filters.orientation = "";
          state.filters.color = "";
          state.filters.ym = "";
          state.filters.person_id = null;
          state.filters.person_name = "";
        } else if (k === "fav") {
          state.filters.favorites_only = !state.filters.favorites_only;
        } else if (k === "rated") {
          state.filters.cull = state.filters.cull === "rated" ? "" : "rated";
        } else if (k === "landscape" || k === "portrait") {
          state.filters.orientation = state.filters.orientation === k ? "" : k;
        }
        refreshPhotos();
      };
    });

    document.getElementById("resetFiltersBtn").onclick = () => {
      clearTimeout(searchTimer);
      searchInput.value = "";
      syncSearchMode();
      clearBtn.classList.add("hidden");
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
      refreshPhotos();
    };

    document.getElementById("openFilterBtn").onclick = openFilterSheet;
    document.getElementById("filterBackdrop").onclick = (ev) => {
      if (ev.target.id === "filterBackdrop") closeFilterSheet();
    };

    document.querySelectorAll("#swatchRow .swatch-dot").forEach((dot) => {
      dot.onclick = () => {
        const c = dot.dataset.color;
        state.draftFilters.color = state.draftFilters.color === c ? "" : c;
        syncFilterSheetUI();
      };
    });
    document.getElementById("customColorInput").addEventListener("input", (ev) => {
      state.draftFilters.color = ev.target.value;
      syncFilterSheetUI();
    });
    document.querySelectorAll("#orientPills .pill-opt").forEach((b) => {
      b.onclick = () => {
        state.draftFilters.orientation = b.dataset.orient;
        syncFilterSheetUI();
      };
    });
    document.querySelectorAll("#cullPills .pill-opt").forEach((b) => {
      b.onclick = () => {
        state.draftFilters.cull = b.dataset.cull;
        syncFilterSheetUI();
      };
    });
    document.getElementById("sheetResetBtn").onclick = () => {
      state.draftFilters.color = "";
      state.draftFilters.orientation = "";
      state.draftFilters.cull = "";
      state.draftFilters.ym = "";
      syncFilterSheetUI();
      renderTimelinePills();
    };
    document.getElementById("applyFilterBtn").onclick = () => {
      state.filters = { ...state.draftFilters };
      closeFilterSheet();
      refreshPhotos();
    };

    document.getElementById("viewerCloseBtn").onclick = closeViewer;
    document.getElementById("viewerPrevBtn").onclick = () => moveViewer(-1);
    document.getElementById("viewerNextBtn").onclick = () => moveViewer(1);
    document.getElementById("viewerFavBtn").onclick = () => {
      const p = viewerPhotos()[state.viewerIndex];
      if (p) mutateCurrentPhoto({ favorite: !p.is_favorite });
    };
    document.querySelectorAll("#viewerStars .star-btn").forEach((b) => {
      b.onclick = () => {
        const s = Number(b.dataset.star);
        const p = viewerPhotos()[state.viewerIndex];
        if (!p) return;
        mutateCurrentPhoto({ rating: p.rating === s ? 0 : s });
      };
    });
    document.getElementById("viewerRejectBtn").onclick = () => {
      const p = viewerPhotos()[state.viewerIndex];
      if (p) mutateCurrentPhoto({ rejected: !p.rejected });
    };
    document.getElementById("viewerInfoBtn").onclick = () => {
      document.getElementById("viewerInfoDrawer").classList.toggle("hidden");
    };

    let touchX = 0;
    const stage = document.getElementById("viewerStage");
    stage.addEventListener("touchstart", (e) => {
      touchX = e.changedTouches[0].clientX;
    }, { passive: true });
    stage.addEventListener("touchend", (e) => {
      const dx = e.changedTouches[0].clientX - touchX;
      if (Math.abs(dx) > 45) moveViewer(dx < 0 ? 1 : -1);
    }, { passive: true });

    document.getElementById("purgeRejectedBtn").onclick = () => {
      const ids = (state.status && state.status.rejected_summary && state.status.rejected_summary.photo_ids) || [];
      confirmRemoval(ids);
    };
    document.getElementById("removeCancelBtn").onclick = closeRemoval;
    document.getElementById("removeConfirmBtn").onclick = removeFromIndex;
    document.getElementById("removeModal").onclick = ev => {
      if (ev.target.id === "removeModal") closeRemoval();
    };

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
    document.getElementById("galleryAccessBtn").onclick = () =>
      state.access === "authorized" ? runGalleryScan() : syncGallery(true);
    document.getElementById("manageGalleryBtn").onclick = () => syncGallery(true);
    document.getElementById("systemSettingsBtn").onclick = () =>
      window.__TAURI__.core.invoke("open_gallery_settings").catch(err => showToast(errorText(err)));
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
          statusEl.textContent =
            state.lang === "zh"
              ? `发现新版本 v${info.latest_version}`
              : `New version v${info.latest_version} available`;
          metaEl.textContent =
            info.apk_size_mb > 0
              ? `${info.latest_tag} · ${info.apk_size_mb} MB`
              : info.latest_tag;
          dlLink.href = info.download_url || info.release_url;
          dlLink.textContent = state.lang === "zh" ? "下载新版安装包" : "Download APK";
          actionRow.classList.remove("hidden");
        } else {
          statusEl.textContent =
            state.lang === "zh"
              ? `已是最新版本（v${info.current_version}）`
              : `Up to date (v${info.current_version})`;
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
    const shell = document.getElementById("app");
    const viewer = document.getElementById("viewerModal");
    const filter = document.getElementById("filterBackdrop");
    const rename = document.getElementById("renameModal");
    const remove = document.getElementById("removeModal");
    const visible = node => !node.classList.contains("hidden");
    let listener = null;
    function goBack() {
      if (visible(remove)) closeRemoval();
      else if (visible(rename)) document.getElementById("renameCancelBtn").click();
      else if (visible(viewer)) closeViewer();
      else if (visible(filter)) closeFilterSheet();
      else if (shell.classList.contains("search-mode")) document.getElementById("closeSearchBtn").click();
      else switchTab("tabPhotos");
    }
    const update = () => {
      const required = visible(viewer) || visible(filter) || visible(rename) || visible(remove) ||
        shell.classList.contains("search-mode") || state.activeTab !== "tabPhotos";
      if (required && !listener) {
        listener = app.onBackButtonPress(goBack).catch(() => null);
      } else if (!required && listener) {
        listener.then(handle => handle && handle.unregister()).catch(() => {});
        listener = null;
      }
    };
    const observer = new MutationObserver(update);
    [shell, viewer, filter, rename, remove, document.getElementById("tabPhotos")].forEach(node =>
      observer.observe(node, { attributes: true, attributeFilter: ["class"] }));
  }

  async function init() {
    bindEvents();
    applyLanguage();
    if (isTauri && window.__TAURI__.event && window.__TAURI__.event.listen) {
      await window.__TAURI__.event.listen("aperdex://scan-progress", (ev) => {
        if (ev && ev.payload) applyScanProgress(ev.payload, false);
      });
      await window.__TAURI__.event.listen("aperdex://scan-complete", (ev) => {
        if (ev && ev.payload) applyScanProgress(ev.payload, true);
      });
    }
    if (nativeGallery) {
      // The Android preview uses the built-in CPU runner and foreground scans.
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
    await Promise.all([refreshStatus(), refreshPhotos(), refreshTimeline(), refreshPeople(), refreshCleanup()]);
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
