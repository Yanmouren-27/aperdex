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

  const state = {
    tab: "photos",
    query: "",
    folder: "",
    mode: "latest",
    similarId: null,
    personId: null,
    personInfo: null,
    flawKind: "all",
    aspect: localStorage.getItem("photoAspect") || "natural",
    density: localStorage.getItem("photoDensity") || "comfortable",
    items: [],
    lightboxIndex: -1,
    foldersCache: [],
    totals: { photos: 0, people: 0, videos: 0, flaws: 0 },
    devices: [],
    devicePref: "auto",
    switchingDevice: false,
  };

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
    btnTheme: document.getElementById("btnTheme"),
    themeIconSun: document.getElementById("themeIconSun"),
    themeIconMoon: document.getElementById("themeIconMoon"),
    indexBanner: document.getElementById("indexBanner"),
    indexText: document.getElementById("indexText"),
    indexFill: document.getElementById("indexFill"),
    modeNav: document.getElementById("modeNav"),
    tabCountPhotos: document.getElementById("tabCountPhotos"),
    tabCountPeople: document.getElementById("tabCountPeople"),
    tabCountVideos: document.getElementById("tabCountVideos"),
    tabCountFlaws: document.getElementById("tabCountFlaws"),
    searchHero: document.getElementById("searchHero"),
    searchForm: document.getElementById("searchForm"),
    searchInput: document.getElementById("searchInput"),
    shortcutHint: document.getElementById("shortcutHint"),
    btnClearSearch: document.getElementById("btnClearSearch"),
    quickChips: document.getElementById("quickChips"),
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
    btnShuffle: document.getElementById("btnShuffle"),
    aspectGroup: document.getElementById("aspectGroup"),
    densityGroup: document.getElementById("densityGroup"),
    btnAspectNatural: document.getElementById("btnAspectNatural"),
    btnAspectSquare: document.getElementById("btnAspectSquare"),
    btnDensityComfortable: document.getElementById("btnDensityComfortable"),
    btnDensityCompact: document.getElementById("btnDensityCompact"),
    peopleGrid: document.getElementById("peopleGrid"),
    gallery: document.getElementById("gallery"),
    emptyState: document.getElementById("emptyState"),
    emptyTitle: document.getElementById("emptyTitle"),
    emptyDesc: document.getElementById("emptyDesc"),
    btnEmptyReset: document.getElementById("btnEmptyReset"),
    lightbox: document.getElementById("lightbox"),
    lightboxImg: document.getElementById("lightboxImg"),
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
    lbDimLabel: document.getElementById("lbDimLabel"),
    lbDim: document.getElementById("lbDim"),
    lbDurationRow: document.getElementById("lbDurationRow"),
    lbDuration: document.getElementById("lbDuration"),
    lbSize: document.getElementById("lbSize"),
    lbPath: document.getElementById("lbPath"),
    lbPeopleBlock: document.getElementById("lbPeopleBlock"),
    lbPeopleChips: document.getElementById("lbPeopleChips"),
    lbFlawBox: document.getElementById("lbFlawBox"),
    lbFlawText: document.getElementById("lbFlawText"),
    btnLbSimilar: document.getElementById("btnLbSimilar"),
    btnLbDismissFlaw: document.getElementById("btnLbDismissFlaw"),
    btnLbReveal: document.getElementById("btnLbReveal"),
    btnLbCopyPath: document.getElementById("btnLbCopyPath"),
    addFolderModal: document.getElementById("addFolderModal"),
    btnAddFolderClose: document.getElementById("btnAddFolderClose"),
    btnBrowseFolder: document.getElementById("btnBrowseFolder"),
    addFolderForm: document.getElementById("addFolderForm"),
    folderPathInput: document.getElementById("folderPathInput"),
    btnSubmitFolderPath: document.getElementById("btnSubmitFolderPath"),
    folderModalError: document.getElementById("folderModalError"),
    toast: document.getElementById("toast"),
  };

  let toastTimer = null;
  function showToast(msg) {
    el.toast.textContent = msg;
    el.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.toast.classList.add("hidden"), 3200);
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
    el.gallery.className = `gallery aspect-${state.aspect} density-${state.density}`;
    el.btnAspectNatural.classList.toggle("active", state.aspect === "natural");
    el.btnAspectSquare.classList.toggle("active", state.aspect === "square");
    el.btnDensityComfortable.classList.toggle("active", state.density === "comfortable");
    el.btnDensityCompact.classList.toggle("active", state.density === "compact");
  }

  function formatNumber(n) {
    return Number(n || 0).toLocaleString("zh-CN");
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
        // Keep raw fallback message.
      }
      throw new Error(msg);
    }
    return resp.json();
  }

  function renderQuickChips() {
    const list = state.tab === "videos" ? VIDEO_CHIPS : PHOTO_CHIPS;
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

  function renderAlbums() {
    const isVideoTab = state.tab === "videos";
    const totalScope = isVideoTab ? state.totals.videos : state.totals.photos;
    const allLabel = isVideoTab ? "全部视频" : "全部照片";

    const fragment = document.createDocumentFragment();
    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = `album-pill ${state.folder === "" ? "active" : ""}`;
    allBtn.innerHTML = `<span>${allLabel}</span><span class="album-count">${formatNumber(totalScope)}</span>`;
    allBtn.addEventListener("click", () => {
      state.folder = "";
      refreshView();
    });
    fragment.appendChild(allBtn);

    for (const item of state.foldersCache || []) {
      const cnt = isVideoTab ? Number(item.video_count || 0) : Number(item.count || 0);
      if (cnt === 0) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `album-pill ${state.folder === item.folder ? "active" : ""}`;
      btn.title = item.folder;
      const nameSpan = document.createElement("span");
      nameSpan.textContent = item.name;
      const countSpan = document.createElement("span");
      countSpan.className = "album-count";
      countSpan.textContent = formatNumber(cnt);
      btn.append(nameSpan, countSpan);
      btn.addEventListener("click", () => {
        state.folder = item.folder;
        refreshView();
      });
      fragment.appendChild(btn);
    }

    el.albumPills.replaceChildren(fragment);
  }

  function updateTabChrome() {
    el.modeNav.querySelectorAll(".mode-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === state.tab);
    });

    const isPeopleOverview = state.tab === "people" && !state.personId;
    const isFlaws = state.tab === "flaws";
    const showSearch = state.tab === "photos" || state.tab === "videos" || (state.tab === "people" && state.personId);

    el.searchHero.classList.toggle("hidden", !showSearch);
    el.quickChips.classList.toggle("hidden", state.tab === "people" && Boolean(state.personId));
    el.flawBar.classList.toggle("hidden", !isFlaws);
    el.controlsBar.classList.toggle("hidden", isPeopleOverview);
    el.peopleGrid.classList.toggle("hidden", !isPeopleOverview);

    if (state.tab === "videos") {
      el.searchInput.placeholder =
        "输入你想找的视频片段画面，例如：城市街景、夜晚灯光、海边日落…";
    } else if (state.tab === "people" && state.personId) {
      el.searchInput.placeholder = "在这个人物的照片里搜画面，例如：舞台、海边、合照…";
    } else {
      el.searchInput.placeholder =
        "输入你想找的画面内容，例如：城市街景、夜晚灯光、海边日落、人物合影…";
    }

    renderQuickChips();
    renderAlbums();
  }

  function renderPeopleGrid(people) {
    state.items = [];
    el.emptyState.classList.toggle("hidden", people.length > 0);
    el.peopleGrid.classList.toggle("hidden", people.length === 0);
    el.gallery.classList.add("hidden");

    if (people.length === 0) {
      el.emptyTitle.textContent = "暂未发现反复出现的人物";
      el.emptyDesc.textContent = "照片里有两位及以上合照或多人出现同框时，会自动归类到这里。";
      el.peopleGrid.replaceChildren();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const p of people) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "person-card";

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
      cnt.textContent = `共 ${formatNumber(p.photo_count)} 张照片`;

      card.append(img, nm, cnt);
      card.addEventListener("click", () => selectPerson(p.id));
      frag.appendChild(card);
    }
    el.peopleGrid.replaceChildren(frag);
  }

  function renderGallery(items, isVideos = false) {
    state.items = items.map((item) => ({ ...item, _kind: isVideos ? "video" : "photo" }));
    el.peopleGrid.classList.add("hidden");
    el.emptyState.classList.toggle("hidden", items.length > 0);
    el.gallery.classList.toggle("hidden", items.length === 0);

    if (items.length === 0) {
      el.btnEmptyReset.textContent = "返回默认浏览";
      if (state.tab === "flaws") {
        el.emptyTitle.textContent = "这一类暂时没有发现瑕疵照片";
        el.emptyDesc.textContent = "可以切换其他筛查分类，或查看全部照片。";
      } else if (isVideos) {
        el.emptyTitle.textContent = state.query ? "没有找到匹配的视频画面" : "当前筛选下没有视频";
        el.emptyDesc.textContent = "可以换个画面描述词，或切换回“全部视频”。";
      } else if (state.totals.photos === 0 && !state.query && !state.folder && state.tab === "photos") {
        el.emptyTitle.textContent = "还没有导入任何照片文件夹";
        el.emptyDesc.textContent = "点击下方按钮选择一个本地照片文件夹，程序会在本机离线完成画面与人物整理。";
        el.btnEmptyReset.textContent = "选择照片文件夹";
      } else {
        el.emptyTitle.textContent = state.query ? "没有找到相关画面" : "当前筛选下没有照片";
        el.emptyDesc.textContent = "可以换个关键词试试，或清除筛选返回全部照片。";
      }
      el.gallery.replaceChildren();
      return;
    }

    const fragment = document.createDocumentFragment();
    items.forEach((p, idx) => {
      const card = document.createElement("article");
      card.className = "photo-card";
      card.tabIndex = 0;

      const img = document.createElement("img");
      img.loading = idx < 12 ? "eager" : "lazy";
      img.decoding = "async";
      img.src = isVideos
        ? `/api/video/frame/${p.best_frame_id}`
        : `/api/photo/${p.id}?thumb=1`;
      img.alt = p.filename;
      if (state.aspect === "natural" && p.width && p.height) {
        img.width = p.width;
        img.height = p.height;
      }
      card.appendChild(img);

      if (isVideos) {
        const vbadge = document.createElement("span");
        vbadge.className = "video-badge";
        vbadge.textContent =
          typeof p.match_pct === "number"
            ? `▶ 定位 ${formatDuration(p.best_timestamp_sec)} / ${formatDuration(p.duration_sec)}`
            : `▶ ${formatDuration(p.duration_sec)}`;
        card.appendChild(vbadge);
      } else if (p.flaw && state.tab === "flaws") {
        const fbadge = document.createElement("span");
        fbadge.className = "flaw-badge";
        fbadge.textContent = p.flaw.detail_label;
        card.appendChild(fbadge);
      }

      if (typeof p.match_pct === "number") {
        const badge = document.createElement("span");
        badge.className = "match-badge";
        badge.textContent = `匹配 ${p.match_pct}%`;
        card.appendChild(badge);
      }

      const overlay = document.createElement("div");
      overlay.className = "card-overlay";

      const info = document.createElement("div");
      info.className = "card-info";
      const albumEl = document.createElement("span");
      albumEl.className = "card-album";
      albumEl.textContent = p.album_name || "相册";
      const dateEl = document.createElement("span");
      dateEl.className = "card-date";
      dateEl.textContent = (p.taken_at || "").slice(0, 10);
      info.append(albumEl, dateEl);

      const btns = document.createElement("div");
      btns.className = "card-btns";

      if (state.tab === "flaws" && !isVideos) {
        const keepBtn = document.createElement("button");
        keepBtn.type = "button";
        keepBtn.className = "card-action";
        keepBtn.textContent = "保留正常";
        keepBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          dismissFlaw(p.id);
        });
        btns.appendChild(keepBtn);
      }

      if (!isVideos) {
        const simBtn = document.createElement("button");
        simBtn.type = "button";
        simBtn.className = "card-action";
        simBtn.textContent = "找相似";
        simBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          startSimilarSearch(p);
        });
        btns.appendChild(simBtn);
      } else {
        const playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.className = "card-action";
        playBtn.textContent = "播放";
        playBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          openLightbox(idx);
        });
        btns.appendChild(playBtn);
      }

      const revBtn = document.createElement("button");
      revBtn.type = "button";
      revBtn.className = "card-action";
      revBtn.textContent = "定位";
      revBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        revealItem(p.id, isVideos);
      });
      btns.appendChild(revBtn);

      overlay.append(info, btns);
      card.appendChild(overlay);

      card.addEventListener("click", () => openLightbox(idx));
      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          openLightbox(idx);
        }
      });

      fragment.appendChild(card);
    });

    el.gallery.replaceChildren(fragment);
  }

  async function refreshView() {
    updateTabChrome();
    el.btnClearSearch.classList.toggle("hidden", !state.query && !state.similarId);
    el.shortcutHint.classList.toggle("hidden", Boolean(state.query));
    el.similarBar.classList.add("hidden");
    el.personBar.classList.add("hidden");

    if (state.tab === "people") {
      if (!state.personId) {
        const data = await apiJson("/api/people");
        renderPeopleGrid(data.people || []);
        return;
      }

      el.personBar.classList.remove("hidden");
      el.btnShuffle.classList.add("hidden");
      const params = new URLSearchParams({ limit: "100" });
      if (state.query) params.set("q", state.query);
      if (state.folder) params.set("folder", state.folder);
      const data = await apiJson(`/api/people/${state.personId}/photos?${params.toString()}`);
      const person = data.person;
      state.personInfo = person;
      el.personBarAvatar.src = `/api/face/${person.cover_face_id}`;
      el.personRenameInput.value = person.name || person.display_name;
      el.personBarSub.textContent = `共找到 ${formatNumber(data.results.length)} 张包含「${person.display_name}」的照片`;
      renderGallery(data.results || [], false);
      el.resultStats.textContent = state.query
        ? `${person.display_name} · 匹配 ${data.results.length} 张 · 用时 ${data.elapsed_ms} 毫秒`
        : `${person.display_name} · 显示 ${data.results.length} 张`;
      return;
    }

    if (state.tab === "videos") {
      el.btnShuffle.classList.add("hidden");
      const params = new URLSearchParams({ q: state.query, limit: "60" });
      if (state.folder) params.set("folder", state.folder);
      const data = await apiJson(`/api/videos/search?${params.toString()}`);
      renderGallery(data.results || [], true);
      if (state.query) {
        el.resultStats.textContent = `定位到 ${data.results.length} 段相关视频 · 用时 ${data.elapsed_ms} 毫秒`;
      } else {
        el.resultStats.textContent = `本地视频 · 显示 ${data.results.length} / ${formatNumber(data.total_in_scope)} 段`;
      }
      return;
    }

    if (state.tab === "flaws") {
      el.btnShuffle.classList.add("hidden");
      const params = new URLSearchParams({ kind: state.flawKind, limit: "80" });
      if (state.folder) params.set("folder", state.folder);
      const data = await apiJson(`/api/flaws?${params.toString()}`);
      const c = data.counts || {};
      el.flawCntAll.textContent = formatNumber(c.all || 0);
      el.flawCntBlur.textContent = formatNumber(c.blur || 0);
      el.flawCntUnder.textContent = formatNumber(c.underexposed || 0);
      el.flawCntOver.textContent = formatNumber(c.overexposed || 0);
      el.flawCntBlink.textContent = formatNumber(c.blink || 0);
      el.flawPills.querySelectorAll(".flaw-pill").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.kind === state.flawKind);
      });
      renderGallery(data.results || [], false);
      el.resultStats.textContent = `当前筛查显示 ${data.results.length} 张 · 用时 ${data.elapsed_ms} 毫秒`;
      return;
    }

    // Default: photos tab
    if (state.similarId) {
      el.similarBar.classList.remove("hidden");
      const params = new URLSearchParams({ limit: "48" });
      if (state.folder) params.set("folder", state.folder);
      const data = await apiJson(`/api/similar/${state.similarId}?${params.toString()}`);
      renderGallery(data.results || [], false);
      el.resultStats.textContent = `找到 ${data.results.length} 张相似照片 · 用时 ${data.elapsed_ms} 毫秒`;
      el.btnShuffle.classList.add("hidden");
      return;
    }

    const params = new URLSearchParams({
      q: state.query,
      mode: state.mode,
      limit: state.query ? "60" : "80",
    });
    if (state.folder) params.set("folder", state.folder);
    const data = await apiJson(`/api/search?${params.toString()}`);
    renderGallery(data.results || [], false);
    if (state.query) {
      el.resultStats.textContent = `找到 ${data.results.length} 张相关照片 · 用时 ${data.elapsed_ms} 毫秒`;
      el.btnShuffle.classList.add("hidden");
    } else {
      const modeLabel = state.mode === "random" ? "随机精选" : "按拍摄时间排序";
      el.resultStats.textContent = `${modeLabel} · 显示 ${data.results.length} / ${formatNumber(data.total_in_scope)} 张`;
      el.btnShuffle.classList.remove("hidden");
    }
  }

  function switchTab(nextTab) {
    if (nextTab === state.tab) {
      if (nextTab === "people" && state.personId) {
        state.personId = null;
        state.query = "";
        el.searchInput.value = "";
        refreshView();
      }
      return;
    }
    state.similarId = null;
    if (nextTab !== "people") state.personId = null;
    if (nextTab === "videos" && state.folder) {
      const folderRow = state.foldersCache.find((f) => f.folder === state.folder);
      if (!folderRow || Number(folderRow.video_count || 0) === 0) {
        state.folder = "";
      }
    }
    state.tab = nextTab;
    refreshView();
  }

  function selectPerson(personId) {
    state.tab = "people";
    state.personId = personId;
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
      showToast("已标为正常并移出瑕疵清单");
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

  function openLightbox(idx) {
    if (idx < 0 || idx >= state.items.length) return;
    state.lightboxIndex = idx;
    const item = state.items[idx];
    const token = ++lightboxToken;
    const isVideo = item._kind === "video";

    el.lbAlbum.textContent = item.album_name || "相册";
    el.lbFilename.textContent = item.filename;
    el.lbDate.textContent = item.taken_at || "-";
    el.lbDimLabel.textContent = isVideo ? "视频分辨率" : "图片尺寸";
    el.lbDim.textContent = item.width && item.height ? `${item.width} × ${item.height}` : "-";
    el.lbSize.textContent = formatSize(item.size_bytes);
    el.lbPath.textContent = item.path;

    // Reset media players cleanly
    el.lightboxVideo.pause();
    el.lightboxVideo.removeAttribute("src");
    el.lightboxVideo.load();

    if (isVideo) {
      el.lightboxImg.classList.add("hidden");
      el.lightboxImg.src = "";
      el.lightboxVideoWrap.classList.remove("hidden");
      el.lbDurationRow.classList.remove("hidden");
      el.lbDuration.textContent = formatDuration(item.duration_sec);
      el.btnLbSimilar.classList.add("hidden");
      el.btnLbDismissFlaw.classList.add("hidden");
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
      el.lightboxImg.classList.remove("hidden");
      el.lbDurationRow.classList.add("hidden");
      el.btnLbSimilar.classList.remove("hidden");

      el.lightboxImg.src = `/api/photo/${item.id}?thumb=1`;
      el.lightboxImg.alt = item.filename;
      const fullImg = new Image();
      fullImg.onload = () => {
        if (token === lightboxToken && !el.lightbox.classList.contains("hidden")) {
          el.lightboxImg.src = fullImg.src;
        }
      };
      fullImg.src = `/api/photo/${item.id}?thumb=0`;

      const people = item.people || [];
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

      if (item.flaw) {
        el.lbFlawText.textContent = item.flaw.detail_label;
        el.lbFlawBox.classList.remove("hidden");
        el.btnLbDismissFlaw.classList.remove("hidden");
      } else {
        el.lbFlawBox.classList.add("hidden");
        el.btnLbDismissFlaw.classList.add("hidden");
      }
    }

    el.lightbox.classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closeLightbox() {
    lightboxToken += 1;
    el.lightbox.classList.add("hidden");
    el.lightboxImg.src = "";
    el.lightboxVideo.pause();
    el.lightboxVideo.removeAttribute("src");
    el.lightboxVideo.load();
    state.lightboxIndex = -1;
    document.body.style.overflow = "";
  }

  function stepLightbox(delta) {
    if (state.items.length === 0) return;
    const next = (state.lightboxIndex + delta + state.items.length) % state.items.length;
    openLightbox(next);
  }

  async function revealItem(itemId, isVideo) {
    try {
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

  async function pollStatus() {
    if (state.switchingDevice) return;
    try {
      const s = await apiJson("/api/status");
      const active = Boolean(s.app_context_active);
      const isBusy = Boolean(s.indexing?.indexing || s.benchmark?.running);

      if (Array.isArray(s.devices)) {
        state.devices = s.devices;
      }
      if (s.device_pref) {
        state.devicePref = s.device_pref;
      }
      renderDeviceOptions();

      el.npuDot.className = `status-dot ${isBusy ? "busy" : s.npu_ready ? "ready" : ""}`;
      if (s.npu_ready) {
        const speedPart = s.avg_image_ms ? ` · 单张 ${s.avg_image_ms} 毫秒` : "";
        if (s.accel_mode === "npu") {
          const subs = formatNumber(s.app_npu_submissions || 0);
          const corePrefix = s.npu_cores ? `NPU ${s.npu_cores} 核` : "NPU ";
          const stateText = isBusy
            ? `${corePrefix}满载`
            : active
              ? `${corePrefix}就绪`
              : `${corePrefix}待命`;
          el.npuSummary.textContent = `${stateText} · 硬件执行 ${subs} 次${speedPart}`;
        } else {
          const hwPrefix = s.accel_label || "本地显卡加速";
          el.npuSummary.textContent = `${hwPrefix}${speedPart}`;
        }
      } else {
        el.npuSummary.textContent = "正在加载视觉理解模型…";
      }

      if (s.indexing && s.indexing.indexing) {
        el.indexBanner.classList.remove("hidden");
        const pct = s.indexing.total
          ? Math.min(100, Math.round((s.indexing.processed / s.indexing.total) * 100))
          : 0;
        el.indexFill.style.width = `${pct}%`;
        el.indexText.textContent = `正在整理「${s.indexing.current_album || "相册"}」· ${s.indexing.processed} / ${s.indexing.total} · ${s.indexing.speed_per_sec} /秒`;
      } else {
        el.indexBanner.classList.add("hidden");
      }

      const benchLabelIdle = s.accel_mode === "npu" ? "压测 NPU 10 秒" : "性能压测 10 秒";
      if (s.benchmark && s.benchmark.running) {
        el.btnBenchmark.disabled = true;
        const pct = Math.min(100, Math.round((s.benchmark.progress || 0) * 100));
        el.benchmarkBar.style.width = `${pct}%`;
        el.benchmarkLabel.textContent = `压测中 ${pct}% · ${s.benchmark.processed || 0} 张`;
      } else {
        el.btnBenchmark.disabled = false;
        el.benchmarkBar.style.width = "0%";
        el.benchmarkLabel.textContent = benchLabelIdle;
      }

      state.totals = {
        photos: Number(s.total_photos || 0),
        people: Number(s.total_people || 0),
        videos: Number(s.total_videos || 0),
        flaws: Number(s.total_flaws || 0),
      };
      el.tabCountPhotos.textContent = formatNumber(state.totals.photos);
      el.tabCountPeople.textContent = formatNumber(state.totals.people);
      el.tabCountVideos.textContent = formatNumber(state.totals.videos);
      el.tabCountFlaws.textContent = formatNumber(state.totals.flaws);

      state.foldersCache = s.folders || [];
      renderAlbums();
    } catch {
      el.npuSummary.textContent = "连接服务中…";
    }
  }

  async function startBenchmark() {
    if (el.btnBenchmark.disabled) return;
    el.btnBenchmark.disabled = true;
    el.benchmarkLabel.textContent = "正在压测…";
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

  function openAddFolderModal() {
    el.folderModalError.textContent = "";
    el.folderModalError.classList.add("hidden");
    el.addFolderModal.classList.remove("hidden");
    setTimeout(() => el.folderPathInput.focus(), 30);
  }

  function closeAddFolderModal() {
    el.addFolderModal.classList.add("hidden");
  }

  async function browseAndAddFolder() {
    el.btnBrowseFolder.disabled = true;
    const origText = el.btnBrowseFolder.textContent;
    el.btnBrowseFolder.textContent = "等待选择文件夹…";
    el.folderModalError.classList.add("hidden");
    try {
      const res = await apiJson("/api/folders/pick", { method: "POST" });
      if (res.cancelled) return;
      closeAddFolderModal();
      showToast(`已添加文件夹「${res.name}」，正在后台整理照片、人物与视频`);
      pollStatus();
      setTimeout(refreshView, 1200);
    } catch (err) {
      el.folderModalError.textContent = err.message || "打开系统窗口失败，请改用下方粘贴路径";
      el.folderModalError.classList.remove("hidden");
    } finally {
      el.btnBrowseFolder.disabled = false;
      el.btnBrowseFolder.textContent = origText;
    }
  }

  async function submitFolderPath(ev) {
    ev.preventDefault();
    const raw = (el.folderPathInput.value || "").trim().replace(/^["']|["']$/g, "");
    if (!raw) {
      el.folderModalError.textContent = "请先输入或粘贴文件夹路径";
      el.folderModalError.classList.remove("hidden");
      el.folderPathInput.focus();
      return;
    }
    el.btnSubmitFolderPath.disabled = true;
    el.folderModalError.classList.add("hidden");
    try {
      const res = await apiJson("/api/folders/add", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folder: raw }),
      });
      el.folderPathInput.value = "";
      closeAddFolderModal();
      showToast(`已添加文件夹「${res.name}」，正在后台整理照片、人物与视频`);
      pollStatus();
      setTimeout(refreshView, 1200);
    } catch (err) {
      el.folderModalError.textContent = err.message || "添加文件夹失败";
      el.folderModalError.classList.remove("hidden");
    } finally {
      el.btnSubmitFolderPath.disabled = false;
    }
  }

  async function triggerReindex() {
    el.btnReindex.disabled = true;
    try {
      await apiJson("/api/reindex", { method: "POST" });
      showToast("已开始扫描照片与视频更新");
      pollStatus();
    } catch (err) {
      showToast(err.message || "启动更新索引失败");
    } finally {
      el.btnReindex.disabled = false;
    }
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
      refreshView();
    });

    el.searchInput.addEventListener("input", () => {
      const val = el.searchInput.value.trim();
      el.btnClearSearch.classList.toggle("hidden", !val && !state.similarId);
      el.shortcutHint.classList.toggle("hidden", Boolean(el.searchInput.value));
    });

    el.btnClearSearch.addEventListener("click", clearSearchOnly);
    el.btnExitSimilar.addEventListener("click", clearSearchOnly);
    el.btnExitPerson.addEventListener("click", () => {
      state.personId = null;
      state.query = "";
      el.searchInput.value = "";
      refreshView();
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
      state.flawKind = pill.dataset.kind || "all";
      refreshView();
    });

    el.btnEmptyReset.addEventListener("click", () => {
      if (state.totals.photos === 0 && !state.query && !state.folder && state.tab === "photos") {
        openAddFolderModal();
        return;
      }
      state.folder = "";
      state.flawKind = "all";
      state.personId = null;
      clearSearchOnly();
    });

    el.quickChips.addEventListener("click", (ev) => {
      const chip = ev.target.closest(".chip");
      if (!chip) return;
      state.similarId = null;
      state.query = chip.dataset.q || "";
      el.searchInput.value = state.query;
      refreshView();
    });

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
    el.btnAddFolder.addEventListener("click", openAddFolderModal);
    el.btnAddFolderClose.addEventListener("click", closeAddFolderModal);
    el.addFolderModal.addEventListener("click", (ev) => {
      if (ev.target === el.addFolderModal) closeAddFolderModal();
    });
    el.btnBrowseFolder.addEventListener("click", browseAndAddFolder);
    el.addFolderForm.addEventListener("submit", submitFolderPath);
    el.btnReindex.addEventListener("click", triggerReindex);

    el.btnLightboxClose.addEventListener("click", closeLightbox);
    el.btnLightboxPrev.addEventListener("click", () => stepLightbox(-1));
    el.btnLightboxNext.addEventListener("click", () => stepLightbox(1));
    el.lightbox.addEventListener("click", (ev) => {
      if (ev.target === el.lightbox) closeLightbox();
    });

    el.btnLbSimilar.addEventListener("click", () => {
      if (state.lightboxIndex >= 0 && state.items[state.lightboxIndex]._kind === "photo") {
        startSimilarSearch(state.items[state.lightboxIndex]);
      }
    });
    el.btnLbDismissFlaw.addEventListener("click", () => {
      if (state.lightboxIndex >= 0 && state.items[state.lightboxIndex]._kind === "photo") {
        dismissFlaw(state.items[state.lightboxIndex].id);
      }
    });
    el.btnLbReveal.addEventListener("click", () => {
      if (state.lightboxIndex >= 0) {
        const cur = state.items[state.lightboxIndex];
        revealItem(cur.id, cur._kind === "video");
      }
    });
    el.btnLbCopyPath.addEventListener("click", async () => {
      if (state.lightboxIndex < 0) return;
      const p = state.items[state.lightboxIndex];
      try {
        await navigator.clipboard.writeText(p.path);
        showToast("已复制完整文件路径");
      } catch {
        showToast(p.path);
      }
    });

    document.addEventListener("keydown", (ev) => {
      if (!el.addFolderModal.classList.contains("hidden") && ev.key === "Escape") {
        closeAddFolderModal();
        return;
      }
      if (!el.deviceDropdown.classList.contains("hidden") && ev.key === "Escape") {
        closeDeviceDropdown();
        return;
      }
      if (!el.lightbox.classList.contains("hidden")) {
        if (ev.key === "Escape") closeLightbox();
        else if (ev.key === "ArrowLeft") stepLightbox(-1);
        else if (ev.key === "ArrowRight") stepLightbox(1);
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

  async function init() {
    applyTheme();
    applyViewPreferences();
    bindEvents();
    await pollStatus();
    await refreshView();
    setInterval(pollStatus, 2000);
  }

  init();
})();
