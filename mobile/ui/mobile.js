(() => {
  const isTauri = Boolean(window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke);

  const state = {
    lang: "zh",
    theme: "dark",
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
    totalInScope: 0,
    people: [],
    similarGroups: [],
    timeline: [],
    status: null,
    scanProgress: null,
    lastIndexedRefreshCount: 0,
    viewerIndex: -1,
    renamePersonId: null,
  };

  const I18N = {
    zh: {
      people_title: "人物",
      cleanup_title: "清理",
      cleanup_sub: "连拍择优与废片整理",
      reclaim_label: "预计可释放空间",
      burst_title: "相似连拍",
      settings_title: "设置",
      accel_title: "当前加速引擎",
      update_title: "应用版本与更新",
      power_title: "省电与温控整理",
      packs_title: "离线能力包",
      nav_photos: "照片",
      nav_people: "人物",
      nav_cleanup: "清理",
      nav_settings: "设置",
      search_placeholder: "搜场景、物品、相机或日期…",
      theme_light: "浅色",
      theme_dark: "暗房",
    },
    en: {
      people_title: "People",
      cleanup_title: "Cleanup",
      cleanup_sub: "Burst picks & rejected shots",
      reclaim_label: "Reclaimable space",
      burst_title: "Similar Bursts",
      settings_title: "Settings",
      accel_title: "Active Accelerator",
      update_title: "App Version & Updates",
      power_title: "Battery & Thermal Guard",
      packs_title: "Offline Packs",
      nav_photos: "Photos",
      nav_people: "People",
      nav_cleanup: "Cleanup",
      nav_settings: "Settings",
      search_placeholder: "Search scenes, gear, or dates…",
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
    imgEl.onerror = async () => {
      if (imgEl.dataset.fallbackDone) return;
      imgEl.dataset.fallbackDone = "1";
      try {
        const dataUrl = await window.__TAURI__.core.invoke("read_image_data_url", {
          photo_id: photoId,
          full: Boolean(full),
        });
        if (dataUrl) imgEl.src = dataUrl;
      } catch (_) {}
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

  function buildSearchUrl() {
    const p = new URLSearchParams();
    if (state.filters.q) p.set("q", state.filters.q);
    if (state.filters.favorites_only) p.set("favorites", "1");
    if (state.filters.cull) p.set("cull", state.filters.cull);
    if (state.filters.orientation) p.set("orientation", state.filters.orientation);
    if (state.filters.color) p.set("color", state.filters.color);
    if (state.filters.ym) p.set("ym", state.filters.ym);
    if (state.filters.person_id) p.set("person_id", String(state.filters.person_id));
    p.set("limit", "120");
    return `/api/search?${p.toString()}`;
  }

  async function refreshStatus() {
    state.status = await bridgeCall("get_status", "GET", "/api/status");
    if (state.status && state.status.scan_progress) {
      applyScanProgress(state.status.scan_progress, false);
    }
    renderSettings();
    renderCleanupHeader();
  }

  async function refreshPhotos() {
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
        offset: 0,
      },
    };
    const res = await bridgeCall("search_photos", "GET", buildSearchUrl(), payload);
    state.photos = res.results || [];
    state.totalInScope = res.total_in_scope || state.photos.length;
    document.getElementById("photoCountText").textContent =
      state.lang === "zh" ? `共 ${state.totalInScope} 张照片` : `${state.totalInScope} photos`;
    document.getElementById("searchLatencyText").textContent =
      res.elapsed_ms !== undefined ? `${res.elapsed_ms.toFixed(1)} ms` : "";
    renderQuickStrip();
    renderPhotoGrid();
  }

  async function refreshPeople() {
    state.people = await bridgeCall("list_people", "GET", "/api/people");
    renderPeople();
  }

  async function refreshCleanup() {
    state.similarGroups = await bridgeCall("get_similar_groups", "GET", "/api/similar?threshold=0.93", {
      threshold: 0.93,
    });
    renderCleanupHeader();
    renderSimilarGroups();
  }

  async function refreshTimeline() {
    state.timeline = await bridgeCall("get_timeline", "GET", "/api/timeline");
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

  function renderPhotoGrid() {
    const grid = document.getElementById("photoGrid");
    const empty = document.getElementById("photoEmpty");
    grid.innerHTML = "";
    if (!state.photos.length) {
      const hasFilters = Boolean(
        state.filters.q || state.filters.favorites_only || state.filters.cull ||
        state.filters.orientation || state.filters.color || state.filters.ym || state.filters.person_id
      );
      const emptySub = document.getElementById("photoEmptySub");
      if (state.filters.q) {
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

    const frag = document.createDocumentFragment();
    state.photos.forEach((p, idx) => {
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = `photo-tile${p.rejected ? " rejected" : ""}`;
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
      frag.appendChild(tile);
    });
    grid.appendChild(frag);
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
    const st = state.status;
    const rejCount = st ? st.rejected_summary.count : 0;
    const rejBytes = st ? st.rejected_summary.total_bytes : 0;
    const dupBytes = state.similarGroups.reduce((acc, g) => acc + (g.reclaimable_bytes || 0), 0);
    const totalBytes = rejBytes + dupBytes;

    document.getElementById("reclaimTotalVal").textContent = fmtBytes(totalBytes);
    const purgeBtn = document.getElementById("purgeRejectedBtn");
    purgeBtn.textContent =
      state.lang === "zh" ? `清空废片 (${rejCount})` : `Clear Rejected (${rejCount})`;
    purgeBtn.disabled = rejCount === 0;
  }

  function renderSimilarGroups() {
    const list = document.getElementById("similarList");
    const empty = document.getElementById("similarEmpty");
    document.getElementById("similarCountBadge").textContent = `${state.similarGroups.length} 组`;
    list.innerHTML = "";

    if (!state.similarGroups.length) {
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
            <div class="sim-title">${g.count} 张连拍 · 省 ${fmtBytes(g.reclaimable_bytes)}</div>
            <div class="muted mono" style="font-size:11.5px">${escapeHtml(g.taken_at || "")}</div>
          </div>
          <button class="btn-outline sm keep-best-btn" type="button">只留最清晰</button>
        </div>
        <div class="sim-strip">
          ${g.photos
            .map((p) => {
              const isBest = p.id === g.best_photo_id;
              return `
                <button class="sim-thumb${isBest ? " best" : ""}" data-pid="${p.id}" type="button">
                  <img src="${thumbUrl(p.id)}" alt="${escapeHtml(p.filename)}" loading="lazy" />
                  ${isBest ? '<span class="best-tag">最清晰</span>' : ""}
                </button>
              `;
            })
            .join("")}
        </div>
      `;

      card.querySelectorAll(".sim-thumb").forEach((btn) => {
        attachFallback(btn.querySelector("img"), Number(btn.dataset.pid), false);
      });

      card.querySelector(".keep-best-btn").onclick = async () => {
        if (!extras.length) return;
        await bridgeCall("delete_photos", "POST", "/api/photos/delete", {
          ids: extras,
          remove_files: false,
        });
        showToast(`已清理 ${extras.length} 张多余连拍`);
        await Promise.all([refreshStatus(), refreshCleanup(), refreshPhotos()]);
      };

      list.appendChild(card);
    });
  }

  let scanPollTimer = null;

  function renderScanProgressUI() {
    const p = state.scanProgress;
    const banner = document.getElementById("scanBanner");
    const statsBox = document.getElementById("settingsScanStats");
    const scanBtn = document.getElementById("settingsScanBtn");

    if (!p || (p.phase === "idle" && !p.running && p.total_files === 0)) {
      banner.classList.add("hidden");
      statsBox.classList.add("hidden");
      scanBtn.textContent = state.lang === "zh" ? "扫描相册" : "Scan";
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
      : `${p.phase === "paused" ? "已暂停" : "扫描完成"}：共 ${total} 张 · 新增 ${p.indexed} · 跳过 ${p.skipped}${p.failed ? ` · 异常跳过 ${p.failed}` : ""}`;
    document.getElementById("settingsScanLine").textContent = line;
    document.getElementById("settingsScanFile").textContent = p.running
      ? (p.current_file || "")
      : (p.last_error || "");
    const barWrap = document.getElementById("settingsScanBarWrap");
    barWrap.classList.toggle("hidden", !p.running);
    document.getElementById("settingsScanBar").style.width = `${Math.max(4, pct)}%`;
  }

  function applyScanProgress(prog, isCompleteEvent) {
    const prevRunning = Boolean(state.scanProgress && state.scanProgress.running);
    state.scanProgress = prog;
    renderScanProgressUI();

    if (prog && prog.running) {
      if (prog.indexed > state.lastIndexedRefreshCount && (prog.indexed - state.lastIndexedRefreshCount >= 20 || state.photos.length === 0)) {
        state.lastIndexedRefreshCount = prog.indexed;
        refreshPhotos();
      }
      startScanPolling();
    } else {
      stopScanPolling();
      if (prevRunning || isCompleteEvent) {
        state.lastIndexedRefreshCount = 0;
        Promise.all([refreshStatus(), refreshPhotos(), refreshTimeline(), refreshCleanup()]).catch(() => {});
        if (prog && prog.phase === "done") {
          showToast(prog.indexed > 0 ? `整理完成，新增 ${prog.indexed} 张照片` : "相册已是最新");
        } else if (prog && prog.phase === "paused") {
          showToast(prog.last_error || "已暂停扫描，可随时继续");
        }
      }
    }
  }

  function startScanPolling() {
    if (scanPollTimer) return;
    scanPollTimer = setInterval(async () => {
      try {
        const prog = await bridgeCall("get_scan_progress", "GET", "/api/scan/progress");
        applyScanProgress(prog, false);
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
    const anyDownloading = (state.status?.packs || []).some((p) => p.downloading);
    if (anyDownloading && !packPollTimer) {
      packPollTimer = setInterval(async () => {
        try {
          await refreshStatus();
          if (!(state.status?.packs || []).some((p) => p.downloading)) {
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
    document.getElementById("accelEngineName").textContent = label || "多核低功耗加速";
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
              ? `已切换引擎：${state.status?.accel?.label_zh || opt.label_zh}`
              : `Switched to ${state.status?.accel?.label_en || opt.label_en}`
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
    (st.packs || []).forEach((pk) => {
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

  function openViewer(index) {
    if (index < 0 || index >= state.photos.length) return;
    state.viewerIndex = index;
    document.getElementById("viewerModal").classList.remove("hidden");
    renderViewer();
  }

  function closeViewer() {
    document.getElementById("viewerModal").classList.add("hidden");
    state.viewerIndex = -1;
  }

  function renderViewer() {
    const p = state.photos[state.viewerIndex];
    if (!p) return;

    document.getElementById("viewerCounter").textContent = `${state.viewerIndex + 1} / ${state.photos.length}`;
    const viewerImg = document.getElementById("viewerImg");
    delete viewerImg.dataset.fallbackDone;
    viewerImg.src = fullUrl(p.id);
    attachFallback(viewerImg, p.id, true);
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
    const p = state.photos[state.viewerIndex];
    if (!p) return;
    await bridgeCall("update_cull", "POST", `/api/cull/${p.id}`, {
      photo_id: p.id,
      ...patch,
    });
    if (patch.rating !== undefined) p.rating = patch.rating;
    if (patch.rejected !== undefined) p.rejected = patch.rejected;
    if (patch.favorite !== undefined) p.is_favorite = patch.favorite;
    renderViewer();
    renderPhotoGrid();
    refreshStatus();
  }

  function switchTab(tabId) {
    state.activeTab = tabId;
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
    searchInput.addEventListener("input", () => {
      const val = searchInput.value.trim();
      clearBtn.classList.toggle("hidden", !val);
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        state.filters.q = val;
        refreshPhotos();
      }, 180);
    });
    clearBtn.onclick = () => {
      searchInput.value = "";
      clearBtn.classList.add("hidden");
      state.filters.q = "";
      refreshPhotos();
    };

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
      searchInput.value = "";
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
    document.getElementById("viewerPrevBtn").onclick = () => {
      if (state.viewerIndex > 0) {
        state.viewerIndex -= 1;
        renderViewer();
      }
    };
    document.getElementById("viewerNextBtn").onclick = () => {
      if (state.viewerIndex < state.photos.length - 1) {
        state.viewerIndex += 1;
        renderViewer();
      }
    };
    document.getElementById("viewerFavBtn").onclick = () => {
      const p = state.photos[state.viewerIndex];
      if (p) mutateCurrentPhoto({ favorite: !p.is_favorite });
    };
    document.querySelectorAll("#viewerStars .star-btn").forEach((b) => {
      b.onclick = () => {
        const s = Number(b.dataset.star);
        const p = state.photos[state.viewerIndex];
        if (!p) return;
        mutateCurrentPhoto({ rating: p.rating === s ? 0 : s });
      };
    });
    document.getElementById("viewerRejectBtn").onclick = () => {
      const p = state.photos[state.viewerIndex];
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
      if (dx < -45 && state.viewerIndex < state.photos.length - 1) {
        state.viewerIndex += 1;
        renderViewer();
      } else if (dx > 45 && state.viewerIndex > 0) {
        state.viewerIndex -= 1;
        renderViewer();
      }
    }, { passive: true });

    document.getElementById("purgeRejectedBtn").onclick = async () => {
      const ids = state.status?.rejected_summary?.photo_ids || [];
      if (!ids.length) return;
      await bridgeCall("delete_photos", "POST", "/api/photos/delete", {
        ids,
        remove_files: false,
      });
      showToast(`已移除 ${ids.length} 张废片`);
      await Promise.all([refreshStatus(), refreshCleanup(), refreshPhotos()]);
    };

    async function runGalleryScan() {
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
        state.lastIndexedRefreshCount = 0;
        const prog = await bridgeCall("scan_device_gallery", "POST", "/api/scan/start");
        applyScanProgress(prog, false);
        showToast("已开始后台整理相册");
      } catch (err) {
        showToast(`启动扫描失败：${err.message}`);
      }
    }

    document.getElementById("scanGalleryBtn").onclick = runGalleryScan;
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
      const next = { ...(state.status?.device || {}), ...patch };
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

  async function init() {
    bindEvents();
    applyLanguage();
    if (isTauri && window.__TAURI__.event && window.__TAURI__.event.listen) {
      window.__TAURI__.event.listen("aperdex://scan-progress", (ev) => {
        if (ev && ev.payload) applyScanProgress(ev.payload, false);
      });
      window.__TAURI__.event.listen("aperdex://scan-complete", (ev) => {
        if (ev && ev.payload) applyScanProgress(ev.payload, true);
      });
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
    showToast(`初始化失败：${err.message}`);
  });
})();
