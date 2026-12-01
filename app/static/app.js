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

  const state = {
    tab: "photos",
    query: "",
    folder: "",
    mode: "latest",
    similarId: null,
    personId: null,
    personInfo: null,
    peopleSubView: "list",
    personMergeMode: false,
    selectedMergeIds: [],
    peopleCache: [],
    coPair: null,
    flawKind: "all",
    aspect: localStorage.getItem("photoAspect") || "natural",
    density: localStorage.getItem("photoDensity") || "comfortable",
    items: [],
    similarGroups: [],
    lightboxIndex: -1,
    foldersCache: [],
    totals: { photos: 0, people: 0, videos: 0, similarGroups: 0, flaws: 0 },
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

  let activeLoadToken = 0;
  let confirmCallback = null;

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
    tabCountSimilar: document.getElementById("tabCountSimilar"),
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
    coPhotoBar: document.getElementById("coPhotoBar"),
    coAvatarA: document.getElementById("coAvatarA"),
    coAvatarB: document.getElementById("coAvatarB"),
    coPhotoTitle: document.getElementById("coPhotoTitle"),
    coPhotoSub: document.getElementById("coPhotoSub"),
    btnExitCoPhotos: document.getElementById("btnExitCoPhotos"),
    peopleToolbar: document.getElementById("peopleToolbar"),
    btnPeopleListView: document.getElementById("btnPeopleListView"),
    btnPeopleGraphView: document.getElementById("btnPeopleGraphView"),
    peopleViewHint: document.getElementById("peopleViewHint"),
    btnToggleMergeMode: document.getElementById("btnToggleMergeMode"),
    personMergeBar: document.getElementById("personMergeBar"),
    mergeCountLabel: document.getElementById("mergeCountLabel"),
    mergeAvatars: document.getElementById("mergeAvatars"),
    mergeNameInput: document.getElementById("mergeNameInput"),
    btnConfirmMerge: document.getElementById("btnConfirmMerge"),
    btnCancelMerge: document.getElementById("btnCancelMerge"),
    similarPeopleWrap: document.getElementById("similarPeopleWrap"),
    similarPeopleList: document.getElementById("similarPeopleList"),
    peopleGraphWrap: document.getElementById("peopleGraphWrap"),
    graphCanvasBox: document.getElementById("graphCanvasBox"),
    peopleGraphSvg: document.getElementById("peopleGraphSvg"),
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
    toast: document.getElementById("toast"),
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
        // Keep fallback message.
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

  function confirmRemoveFolder(folderObj) {
    openConfirmDialog(
      `确认从索引移除「${folderObj.name}」？`,
      "只会清理该文件夹在本地的检索记录与缩略图缓存，绝不会删除或修改硬盘里的原始照片与视频。",
      "移除索引",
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
          showToast(`已从索引移除「${folderObj.name}」，本地原文件保留未动`);
          await Promise.all([pollStatus(), refreshView()]);
        } catch (err) {
          showToast(err.message || "移除文件夹失败");
        }
      }
    );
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
        refreshView();
      });

      const rmBtn = document.createElement("button");
      rmBtn.type = "button";
      rmBtn.className = "album-remove-btn";
      rmBtn.setAttribute("aria-label", `移除文件夹 ${item.name}`);
      rmBtn.title = `从索引移除「${item.name}」（不删原图）`;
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
    const isSimilarGroups = state.tab === "similar";
    const isFlaws = state.tab === "flaws";
    const showSearch =
      state.tab === "photos" ||
      state.tab === "videos" ||
      (state.tab === "people" && (Boolean(state.personId) || Boolean(state.coPair)));

    el.searchHero.classList.toggle("hidden", !showSearch);
    el.quickChips.classList.toggle(
      "hidden",
      state.tab === "people" && (Boolean(state.personId) || Boolean(state.coPair))
    );
    el.searchForm.classList.toggle("hidden", Boolean(state.coPair));
    el.flawBar.classList.toggle("hidden", !isFlaws);
    el.peopleToolbar.classList.toggle("hidden", !isPeopleOverview);
    el.controlsBar.classList.toggle("hidden", isPeopleOverview);
    el.aspectGroup.classList.toggle("hidden", isSimilarGroups);
    el.densityGroup.classList.toggle("hidden", isSimilarGroups);
    el.btnShuffle.classList.toggle("hidden", state.tab !== "photos" || Boolean(state.query) || Boolean(state.similarId));

    if (!isPeopleOverview) {
      el.personMergeBar.classList.add("hidden");
      el.similarPeopleWrap.classList.add("hidden");
      el.peopleGraphWrap.classList.add("hidden");
      el.peopleGrid.classList.add("hidden");
    } else {
      el.btnPeopleListView.classList.toggle("active", !isPeopleGraph);
      el.btnPeopleGraphView.classList.toggle("active", isPeopleGraph);
      el.btnToggleMergeMode.classList.toggle("hidden", isPeopleGraph);
      el.btnToggleMergeMode.classList.toggle("active", state.personMergeMode);
      el.btnToggleMergeMode.textContent = state.personMergeMode ? "退出合并" : "批量合并";
      el.peopleGraphWrap.classList.toggle("hidden", !isPeopleGraph);
      el.peopleGrid.classList.toggle("hidden", isPeopleGraph);
      el.personMergeBar.classList.toggle("hidden", isPeopleGraph || !state.personMergeMode);
    }

    if (!isSimilarGroups) {
      el.similarGroupsList.classList.add("hidden");
    }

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

  function updateMergeBarUI() {
    const selectedSet = new Set(state.selectedMergeIds);
    const chosen = (state.peopleCache || []).filter((p) => selectedSet.has(p.id));
    el.mergeCountLabel.textContent = `已选 ${chosen.length} 位人物`;
    el.btnConfirmMerge.disabled = chosen.length < 2;

    const frag = document.createDocumentFragment();
    for (const per of chosen) {
      const av = document.createElement("img");
      av.src = `/api/face/${per.cover_face_id}`;
      av.alt = per.display_name;
      av.title = per.display_name;
      frag.appendChild(av);
    }
    el.mergeAvatars.replaceChildren(frag);

    if (!el.mergeNameInput.value.trim()) {
      const firstNamed = chosen.find((p) => p.name);
      if (firstNamed) el.mergeNameInput.placeholder = `留空则沿用「${firstNamed.name}」`;
      else el.mergeNameInput.placeholder = "合并后名称（可留空沿用）…";
    }

    el.peopleGrid.querySelectorAll(".person-card").forEach((card) => {
      const pid = Number(card.dataset.pid || 0);
      const isSel = selectedSet.has(pid);
      card.classList.toggle("selected", state.personMergeMode && isSel);
      const badge = card.querySelector(".person-check-badge");
      if (badge) {
        badge.classList.toggle("hidden", !state.personMergeMode);
        badge.textContent = isSel ? "✓" : "";
      }
    });
  }

  function renderSimilarPeopleSuggestions(suggestions) {
    if (!suggestions || suggestions.length === 0 || state.peopleSubView === "graph") {
      el.similarPeopleWrap.classList.add("hidden");
      el.similarPeopleList.replaceChildren();
      return;
    }

    const frag = document.createDocumentFragment();
    for (const sug of suggestions) {
      const pa = sug.person_a;
      const pb = sug.person_b;
      const row = document.createElement("div");
      row.className = "sim-person-pair";

      const pairLeft = document.createElement("div");
      pairLeft.className = "sim-pair-people";

      const mkMini = (per) => {
        const box = document.createElement("div");
        box.className = "sim-pair-mini";
        const img = document.createElement("img");
        img.src = `/api/face/${per.cover_face_id}`;
        img.alt = per.display_name;
        const sp = document.createElement("span");
        sp.textContent = per.display_name;
        sp.title = `${per.display_name} (${per.photo_count} 张)`;
        box.append(img, sp);
        return box;
      };

      const pct = document.createElement("span");
      pct.className = "sim-pair-pct";
      pct.textContent = `${sug.similarity_pct}%`;

      pairLeft.append(mkMini(pa), pct, mkMini(pb));

      const actions = document.createElement("div");
      actions.className = "sim-pair-actions";
      const btnMerge = document.createElement("button");
      btnMerge.type = "button";
      btnMerge.className = "btn btn-primary btn-sm";
      btnMerge.textContent = "合并";
      btnMerge.addEventListener("click", async () => {
        try {
          const target = pa.photo_count >= pb.photo_count ? pa : pb;
          const src = target.id === pa.id ? pb : pa;
          await apiJson("/api/people/merge", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              source_ids: [src.id],
              target_id: target.id,
              name: pa.name || pb.name || "",
            }),
          });
          showToast(`已将「${src.display_name}」与「${target.display_name}」合并`);
          await Promise.all([pollStatus(), refreshView()]);
        } catch (err) {
          showToast(err.message || "合并失败");
        }
      });

      const btnSkip = document.createElement("button");
      btnSkip.type = "button";
      btnSkip.className = "btn btn-secondary btn-sm";
      btnSkip.textContent = "不同";
      btnSkip.title = "标记为不同人，不再提示";
      btnSkip.addEventListener("click", async () => {
        try {
          await apiJson("/api/people/reject-merge", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ person_a_id: pa.id, person_b_id: pb.id }),
          });
          row.remove();
          if (el.similarPeopleList.children.length === 0) {
            el.similarPeopleWrap.classList.add("hidden");
          }
        } catch (err) {
          showToast(err.message || "操作失败");
        }
      });

      actions.append(btnMerge, btnSkip);
      row.append(pairLeft, actions);
      frag.appendChild(row);
    }

    el.similarPeopleList.replaceChildren(frag);
    el.similarPeopleWrap.classList.remove("hidden");
  }

  function renderPeopleGrid(people) {
    state.items = [];
    state.peopleCache = people || [];
    el.emptyState.classList.toggle("hidden", people.length > 0);
    el.peopleGrid.classList.toggle("hidden", people.length === 0);
    el.gallery.classList.add("hidden");
    el.similarGroupsList.classList.add("hidden");
    el.loadMoreSentinel.classList.add("hidden");

    if (people.length === 0) {
      el.emptyTitle.textContent = "暂未发现反复出现的人物";
      el.emptyDesc.textContent = "照片里有两位及以上合照或多人出现同框时，会自动归类到这里。";
      el.peopleGrid.replaceChildren();
      return;
    }

    const selectedSet = new Set(state.selectedMergeIds);
    const frag = document.createDocumentFragment();
    for (const p of people) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "person-card";
      card.dataset.pid = String(p.id);
      if (state.personMergeMode && selectedSet.has(p.id)) {
        card.classList.add("selected");
      }

      const chk = document.createElement("span");
      chk.className = `person-check-badge ${state.personMergeMode ? "" : "hidden"}`;
      chk.textContent = selectedSet.has(p.id) ? "✓" : "";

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

      card.append(chk, img, nm, cnt);
      card.addEventListener("click", () => {
        if (state.personMergeMode) {
          const idx = state.selectedMergeIds.indexOf(p.id);
          if (idx >= 0) state.selectedMergeIds.splice(idx, 1);
          else state.selectedMergeIds.push(p.id);
          updateMergeBarUI();
          return;
        }
        selectPerson(p.id);
      });
      frag.appendChild(card);
    }
    el.peopleGrid.replaceChildren(frag);
    updateMergeBarUI();
  }

  function renderPeopleGraph(graphData) {
    const svg = el.peopleGraphSvg;
    svg.replaceChildren();
    el.emptyState.classList.add("hidden");
    el.gallery.classList.add("hidden");
    el.similarGroupsList.classList.add("hidden");
    el.loadMoreSentinel.classList.add("hidden");

    const allNodes = graphData.nodes || [];
    const edges = graphData.edges || [];
    if (allNodes.length === 0 || edges.length === 0) {
      el.peopleGraphWrap.classList.add("hidden");
      el.emptyState.classList.remove("hidden");
      el.emptyTitle.textContent = "暂时没有检测到多人合照关系";
      el.emptyDesc.textContent = "当两位已归类的人物在同一张合照中出现时，这里会自动生成他们的合影连线。";
      return;
    }

    el.peopleGraphWrap.classList.remove("hidden");
    const connectedIds = new Set();
    for (const e of edges) {
      connectedIds.add(e.source);
      connectedIds.add(e.target);
    }
    const visNodes = allNodes.filter((n) => connectedIds.has(n.id)).slice(0, 42);
    const visIdSet = new Set(visNodes.map((n) => n.id));
    const visEdges = edges.filter((e) => visIdSet.has(e.source) && visIdSet.has(e.target));

    const rect = el.graphCanvasBox.getBoundingClientRect();
    const W = Math.max(640, Math.round(rect.width || 960));
    const H = Math.max(420, Math.round(rect.height || 520));
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);

    const cx = W / 2;
    const cy = H / 2;
    const baseR = Math.min(W, H) * 0.34;
    const nodes = visNodes.map((n, i) => {
      const ang = (2 * Math.PI * i) / Math.max(1, visNodes.length);
      return {
        ...n,
        x: cx + Math.cos(ang) * baseR,
        y: cy + Math.sin(ang) * baseR,
        r: Math.max(24, Math.min(36, 22 + Math.sqrt(n.photo_count || 1) * 1.6)),
      };
    });
    const nodeById = new Map(nodes.map((n) => [n.id, n]));

    // Quick deterministic force relaxation
    for (let iter = 0; iter < 140; iter++) {
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          const dx = b.x - a.x || 0.5;
          const dy = b.y - a.y || 0.5;
          const d2 = Math.max(220, dx * dx + dy * dy);
          const dist = Math.sqrt(d2);
          const push = 3800 / d2;
          const fx = (dx / dist) * push;
          const fy = (dy / dist) * push;
          a.x -= fx;
          a.y -= fy;
          b.x += fx;
          b.y += fy;
        }
      }
      for (const e of visEdges) {
        const a = nodeById.get(e.source);
        const b = nodeById.get(e.target);
        if (!a || !b) continue;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy));
        const desired = Math.max(120, 190 - Math.min(60, e.shared_photos * 5));
        const pull = (dist - desired) * 0.045;
        a.x += (dx / dist) * pull;
        a.y += (dy / dist) * pull;
        b.x -= (dx / dist) * pull;
        b.y -= (dy / dist) * pull;
      }
      for (const n of nodes) {
        n.x += (cx - n.x) * 0.018;
        n.y += (cy - n.y) * 0.018;
        n.x = Math.max(n.r + 28, Math.min(W - n.r - 28, n.x));
        n.y = Math.max(n.r + 24, Math.min(H - n.r - 36, n.y));
      }
    }

    const ns = "http://www.w3.org/2000/svg";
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

    const edgesLayer = document.createElementNS(ns, "g");
    const nodesLayer = document.createElementNS(ns, "g");
    svg.append(edgesLayer, nodesLayer);

    const edgeEls = [];
    for (const e of visEdges) {
      const a = nodeById.get(e.source);
      const b = nodeById.get(e.target);
      if (!a || !b) continue;

      const g = document.createElementNS(ns, "g");
      g.classList.add("graph-edge-group");
      const line = document.createElementNS(ns, "line");
      line.classList.add("graph-edge-line");
      line.setAttribute("stroke-width", String(Math.min(6, 1.5 + Math.sqrt(e.shared_photos))));
      line.setAttribute("stroke-opacity", "0.68");

      const pill = document.createElementNS(ns, "g");
      pill.classList.add("graph-edge-pill");
      const rectBg = document.createElementNS(ns, "rect");
      rectBg.setAttribute("width", "54");
      rectBg.setAttribute("height", "20");
      rectBg.setAttribute("x", "-27");
      rectBg.setAttribute("y", "-10");
      rectBg.setAttribute("rx", "10");
      const txt = document.createElementNS(ns, "text");
      txt.textContent = `${e.shared_photos} 合照`;
      pill.append(rectBg, txt);

      g.append(line, pill);
      g.addEventListener("click", () => openCoPhotos(a, b));
      edgesLayer.appendChild(g);
      edgeEls.push({ e, a, b, g, line, pill });
    }

    function syncEdges() {
      for (const item of edgeEls) {
        item.line.setAttribute("x1", String(item.a.x));
        item.line.setAttribute("y1", String(item.a.y));
        item.line.setAttribute("x2", String(item.b.x));
        item.line.setAttribute("y2", String(item.b.y));
        const mx = (item.a.x + item.b.x) / 2;
        const my = (item.a.y + item.b.y) / 2;
        item.pill.setAttribute("transform", `translate(${mx},${my})`);
      }
    }
    syncEdges();

    for (const n of nodes) {
      const g = document.createElementNS(ns, "g");
      g.classList.add("graph-node");
      g.setAttribute("transform", `translate(${n.x},${n.y})`);

      const ring = document.createElementNS(ns, "circle");
      ring.classList.add("graph-node-ring");
      ring.setAttribute("r", String(n.r));

      const img = document.createElementNS(ns, "image");
      img.setAttribute("href", `/api/face/${n.cover_face_id}`);
      img.setAttribute("x", String(-(n.r - 2)));
      img.setAttribute("y", String(-(n.r - 2)));
      img.setAttribute("width", String((n.r - 2) * 2));
      img.setAttribute("height", String((n.r - 2) * 2));
      img.setAttribute("preserveAspectRatio", "xMidYMid slice");
      img.setAttribute("clip-path", `url(#gclip-${n.id})`);

      const label = document.createElementNS(ns, "text");
      label.classList.add("graph-node-label");
      label.setAttribute("y", String(n.r + 16));
      label.textContent = n.display_name;

      g.append(ring, img, label);
      nodesLayer.appendChild(g);

      let dragging = false;
      let moved = false;
      let startX = 0;
      let startY = 0;

      g.addEventListener("pointerdown", (ev) => {
        dragging = true;
        moved = false;
        startX = ev.clientX;
        startY = ev.clientY;
        g.setPointerCapture(ev.pointerId);
      });
      g.addEventListener("pointermove", (ev) => {
        if (!dragging) return;
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (Math.abs(dx) + Math.abs(dy) > 4) moved = true;
        const box = svg.getBoundingClientRect();
        const scaleX = W / Math.max(1, box.width);
        const scaleY = H / Math.max(1, box.height);
        n.x = Math.max(n.r + 16, Math.min(W - n.r - 16, n.x + dx * scaleX));
        n.y = Math.max(n.r + 16, Math.min(H - n.r - 28, n.y + dy * scaleY));
        startX = ev.clientX;
        startY = ev.clientY;
        g.setAttribute("transform", `translate(${n.x},${n.y})`);
        syncEdges();
      });
      g.addEventListener("pointerup", () => {
        if (!dragging) return;
        dragging = false;
        if (!moved) {
          selectPerson(n.id);
        }
      });
    }
  }

  function buildPhotoCard(p, idx, { isVideos = false, isGroupCard = false } = {}) {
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
    if (!isGroupCard && state.aspect === "natural" && p.width && p.height) {
      img.width = p.width;
      img.height = p.height;
    }
    card.appendChild(img);

    if (isGroupCard && p.recommended) {
      const rec = document.createElement("span");
      rec.className = "rec-badge";
      rec.textContent = "推荐保留";
      card.appendChild(rec);
    } else if (isVideos) {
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
    albumEl.textContent = isGroupCard ? p.filename : p.album_name || "相册";
    const dateEl = document.createElement("span");
    dateEl.className = "card-date";
    dateEl.textContent = isGroupCard
      ? `${p.width || "-"}×${p.height || "-"} · ${formatSize(p.size_bytes)}`
      : (p.taken_at || "").slice(0, 10);
    info.append(albumEl, dateEl);

    const btns = document.createElement("div");
    btns.className = "card-btns";

    if (state.tab === "flaws" && !isVideos) {
      const keepBtn = document.createElement("button");
      keepBtn.type = "button";
      keepBtn.className = "card-action";
      keepBtn.textContent = "忽略";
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
      simBtn.textContent = "找相似";
      simBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        startSimilarSearch(p);
      });
      btns.appendChild(simBtn);
    } else if (isVideos) {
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
      revealItem(p.id, isVideos, p.path || "");
    });
    btns.appendChild(revBtn);

    overlay.append(info, btns);
    card.appendChild(overlay);

    if (!isGroupCard) {
      card.addEventListener("click", () => openLightbox(idx));
      card.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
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
    el.peopleGraphWrap.classList.add("hidden");
    el.similarGroupsList.classList.add("hidden");
    el.emptyState.classList.toggle("hidden", state.items.length > 0);
    el.gallery.classList.toggle("hidden", state.items.length === 0);

    if (state.items.length === 0) {
      el.btnEmptyReset.textContent = "返回默认浏览";
      if (state.tab === "flaws") {
        el.emptyTitle.textContent = "这一类暂时没有发现异常照片";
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
    tagged.forEach((p, localIdx) => {
      fragment.appendChild(buildPhotoCard(p, baseIdx + localIdx, { isVideos }));
    });
    if (append) {
      el.gallery.appendChild(fragment);
    } else {
      el.gallery.replaceChildren(fragment);
    }
  }

  function renderSimilarGroups(groups, append = false) {
    if (append) {
      state.similarGroups.push(...groups);
    } else {
      state.similarGroups = [...groups];
    }
    el.gallery.classList.add("hidden");
    el.peopleGrid.classList.add("hidden");
    el.peopleGraphWrap.classList.add("hidden");
    el.emptyState.classList.toggle("hidden", state.similarGroups.length > 0);
    el.similarGroupsList.classList.toggle("hidden", state.similarGroups.length === 0);

    if (state.similarGroups.length === 0) {
      el.btnEmptyReset.textContent = "返回全部照片";
      el.emptyTitle.textContent = "暂未发现高度相似或连拍组";
      el.emptyDesc.textContent = "当相册里有连拍或画面几乎重复的多张照片时，会自动分组并标出推荐保留张。";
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
      title.textContent = `${grp.count} 张相似画面 · 相似度 ${grp.similarity_pct}%`;
      const meta = document.createElement("span");
      meta.className = "sim-group-meta";
      meta.textContent = ` · ${(grp.taken_at || "").slice(0, 10)}`;
      titleWrap.append(title, meta);

      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "btn btn-secondary btn-sm";
      dismissBtn.textContent = "忽略此组";
      dismissBtn.addEventListener("click", async () => {
        try {
          await apiJson("/api/similar-groups/dismiss", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ group_key: grp.group_key }),
          });
          box.remove();
          state.similarGroups = state.similarGroups.filter((g) => g.group_key !== grp.group_key);
          showToast("已忽略该相似照片组");
          await pollStatus();
          if (state.similarGroups.length === 0) refreshView();
        } catch (err) {
          showToast(err.message || "忽略分组失败");
        }
      });

      head.append(titleWrap, dismissBtn);

      const grid = document.createElement("div");
      grid.className = "sim-group-grid";
      const taggedPhotos = (grp.photos || []).map((ph) => ({ ...ph, _kind: "photo" }));
      taggedPhotos.forEach((ph, idx) => {
        const card = buildPhotoCard(ph, idx, { isGroupCard: true });
        card.addEventListener("click", () => {
          state.items = taggedPhotos;
          openLightbox(idx);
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

  function updateSentinelUI() {
    const supportsScroll =
      (state.tab === "photos" && !state.similarId && state.mode !== "random") ||
      (state.tab === "people" && (Boolean(state.personId) || Boolean(state.coPair))) ||
      state.tab === "videos" ||
      state.tab === "flaws" ||
      state.tab === "similar";

    if (!supportsScroll) {
      el.loadMoreSentinel.classList.add("hidden");
      return;
    }

    const curCount = state.tab === "similar" ? state.similarGroups.length : state.items.length;
    if (curCount === 0) {
      el.loadMoreSentinel.classList.add("hidden");
      return;
    }

    el.loadMoreSentinel.classList.remove("hidden");
    if (state.pagination.loading) {
      el.loadMoreText.textContent = "正在加载更多…";
    } else if (state.pagination.hasMore) {
      el.loadMoreText.textContent = "向下滚动加载更多…";
    } else {
      el.loadMoreText.textContent = "已加载全部内容";
    }
  }

  function updateResultStatsText(elapsedMs = null) {
    if (state.tab === "similar") {
      el.resultStats.textContent = `相似分组 · 显示 ${state.similarGroups.length} / ${formatNumber(state.pagination.totalInScope)} 组`;
      return;
    }
    if (state.tab === "videos") {
      el.resultStats.textContent = state.query
        ? `定位到 ${state.items.length} 段相关视频${elapsedMs != null ? ` · 用时 ${elapsedMs} 毫秒` : ""}`
        : `本地视频 · 显示 ${state.items.length} / ${formatNumber(state.pagination.totalInScope)} 段`;
      return;
    }
    if (state.tab === "flaws") {
      el.resultStats.textContent = `当前筛查 · 显示 ${state.items.length} / ${formatNumber(state.pagination.totalInScope)} 张`;
      return;
    }
    if (state.tab === "people" && state.coPair) {
      el.resultStats.textContent = `共同合照 · 显示 ${state.items.length} / ${formatNumber(state.pagination.totalInScope)} 张`;
      return;
    }
    if (state.tab === "people" && state.personId && state.personInfo) {
      el.resultStats.textContent = state.query
        ? `${state.personInfo.display_name} · 匹配 ${state.items.length} 张`
        : `${state.personInfo.display_name} · 显示 ${state.items.length} / ${formatNumber(state.pagination.totalInScope)} 张`;
      return;
    }
    if (state.similarId) {
      el.resultStats.textContent = `找到 ${state.items.length} 张相似照片${elapsedMs != null ? ` · 用时 ${elapsedMs} 毫秒` : ""}`;
      return;
    }
    if (state.query) {
      const moreTxt = state.pagination.hasMore ? "+" : "";
      el.resultStats.textContent = `找到 ${state.items.length}${moreTxt} 张相关照片${elapsedMs != null ? ` · 用时 ${elapsedMs} 毫秒` : ""}`;
      return;
    }
    const modeLabel = state.mode === "random" ? "随机精选" : "按拍摄时间排序";
    el.resultStats.textContent = `${modeLabel} · 显示 ${state.items.length} / ${formatNumber(state.pagination.totalInScope)} 张`;
  }

  async function refreshView(append = false) {
    const token = append ? activeLoadToken : ++activeLoadToken;
    if (!append) {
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

    const offset = append ? state.pagination.offset : 0;
    state.pagination.loading = true;
    updateSentinelUI();

    try {
      if (state.tab === "people") {
        if (!state.personId && !state.coPair) {
          if (state.peopleSubView === "graph") {
            const gData = await apiJson("/api/people/graph");
            if (token !== activeLoadToken) return;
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
          el.coPhotoSub.textContent = `共同出现在 ${formatNumber(data.total_in_scope)} 张合照中`;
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
        if (state.query) params.set("q", state.query);
        if (state.folder) params.set("folder", state.folder);
        const data = await apiJson(`/api/people/${state.personId}/photos?${params.toString()}`);
        if (token !== activeLoadToken) return;
        const person = data.person;
        state.personInfo = person;
        el.personBarAvatar.src = `/api/face/${person.cover_face_id}`;
        if (!append) {
          el.personRenameInput.value = person.name || person.display_name;
        }
        el.personBarSub.textContent = `共找到 ${formatNumber(data.total_in_scope)} 张包含「${person.display_name}」的照片`;
        renderGallery(data.results || [], false, append);
        state.pagination.offset = offset + (data.results || []).length;
        state.pagination.hasMore = Boolean(data.has_more);
        state.pagination.totalInScope = Number(data.total_in_scope || 0);
        updateResultStatsText(data.elapsed_ms);
        return;
      }

      if (state.tab === "videos") {
        const limit = 40;
        const params = new URLSearchParams({
          q: state.query,
          limit: String(limit),
          offset: String(offset),
        });
        if (state.folder) params.set("folder", state.folder);
        const data = await apiJson(`/api/videos/search?${params.toString()}`);
        if (token !== activeLoadToken) return;
        renderGallery(data.results || [], true, append);
        state.pagination.offset = offset + (data.results || []).length;
        state.pagination.hasMore = Boolean(data.has_more);
        state.pagination.totalInScope = Number(data.total_in_scope || 0);
        updateResultStatsText(data.elapsed_ms);
        return;
      }

      if (state.tab === "similar") {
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

      if (state.tab === "flaws") {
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

      // Default: photos tab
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

      const limit = 60;
      const params = new URLSearchParams({
        q: state.query,
        mode: state.mode,
        limit: String(limit),
        offset: String(offset),
      });
      if (state.folder) params.set("folder", state.folder);
      const data = await apiJson(`/api/search?${params.toString()}`);
      if (token !== activeLoadToken) return;
      renderGallery(data.results || [], false, append);
      state.pagination.offset = offset + (data.results || []).length;
      state.pagination.hasMore = Boolean(data.has_more);
      state.pagination.totalInScope = Number(data.total_in_scope || 0);
      updateResultStatsText(data.elapsed_ms);
    } finally {
      if (token === activeLoadToken) {
        state.pagination.loading = false;
        updateSentinelUI();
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
        refreshView();
      }
      return;
    }
    state.similarId = null;
    if (nextTab !== "people") {
      state.personId = null;
      state.coPair = null;
      state.personMergeMode = false;
      state.selectedMergeIds = [];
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

  async function mergeSelectedPeople() {
    if (state.selectedMergeIds.length < 2) return;
    const chosen = (state.peopleCache || []).filter((p) =>
      state.selectedMergeIds.includes(p.id)
    );
    if (chosen.length < 2) return;
    chosen.sort((a, b) => (b.photo_count || 0) - (a.photo_count || 0));
    const target = chosen[0];
    const sources = chosen.slice(1).map((p) => p.id);
    const customName = el.mergeNameInput.value.trim();
    try {
      const res = await apiJson("/api/people/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source_ids: sources,
          target_id: target.id,
          name: customName || null,
        }),
      });
      state.personMergeMode = false;
      state.selectedMergeIds = [];
      el.mergeNameInput.value = "";
      showToast(`已合并为「${res.person.display_name}」`);
      await Promise.all([pollStatus(), refreshView()]);
    } catch (err) {
      showToast(err.message || "合并人物失败");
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
        similarGroups: Number(s.total_similar_groups || 0),
        flaws: Number(s.total_flaws || 0),
      };
      el.tabCountPhotos.textContent = formatNumber(state.totals.photos);
      el.tabCountPeople.textContent = formatNumber(state.totals.people);
      el.tabCountVideos.textContent = formatNumber(state.totals.videos);
      el.tabCountSimilar.textContent = formatNumber(state.totals.similarGroups);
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

  async function pickAndAddFolder() {
    el.btnAddFolder.disabled = true;
    const origHtml = el.btnAddFolder.innerHTML;
    el.btnAddFolder.textContent = "选择文件夹中…";
    try {
      let res;
      if (desktopBridge && typeof desktopBridge.pickFolder === "function") {
        const chosen = await desktopBridge.pickFolder();
        if (!chosen) return;
        res = await apiJson("/api/folders/add", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ folder: chosen }),
        });
      } else {
        res = await apiJson("/api/folders/pick", { method: "POST" });
        if (res.cancelled) return;
      }
      showToast(`已添加文件夹「${res.name}」，正在后台整理照片、人物与视频`);
      pollStatus();
      setTimeout(refreshView, 1200);
    } catch (err) {
      showToast(err.message || "添加文件夹失败");
    } finally {
      el.btnAddFolder.disabled = false;
      el.btnAddFolder.innerHTML = origHtml;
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

  function setupInfiniteScroll() {
    if (!("IntersectionObserver" in window)) return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          if (state.pagination.hasMore && !state.pagination.loading) {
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
      state.personMergeMode = false;
      state.selectedMergeIds = [];
      refreshView();
    });
    el.btnToggleMergeMode.addEventListener("click", () => {
      state.personMergeMode = !state.personMergeMode;
      state.selectedMergeIds = [];
      updateTabChrome();
      updateMergeBarUI();
    });
    el.btnCancelMerge.addEventListener("click", () => {
      state.personMergeMode = false;
      state.selectedMergeIds = [];
      updateTabChrome();
      updateMergeBarUI();
    });
    el.btnConfirmMerge.addEventListener("click", mergeSelectedPeople);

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

    el.btnEmptyReset.addEventListener("click", () => {
      if (state.totals.photos === 0 && !state.query && !state.folder && state.tab === "photos") {
        pickAndAddFolder();
        return;
      }
      state.folder = "";
      state.flawKind = "all";
      state.personId = null;
      state.coPair = null;
      if (state.tab === "similar") {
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
    el.btnAddFolder.addEventListener("click", pickAndAddFolder);
    el.btnReindex.addEventListener("click", triggerReindex);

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
        revealItem(cur.id, cur._kind === "video", cur.path || "");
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
      if (!el.confirmModal.classList.contains("hidden") && ev.key === "Escape") {
        closeConfirmDialog();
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
    setupInfiniteScroll();
    await pollStatus();
    await refreshView();
    setInterval(pollStatus, 2000);
  }

  init();
})();
