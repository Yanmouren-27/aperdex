(() => {
  const OPEN_PHOTOS = [
    {
      file: "forest_lake.jpg",
      zh: "湖面与森林",
      en: "Forest & Lake",
      fmt: "RAW",
      cat: "nature",
      colors: ["blue", "green"],
      tags: "湖 森林 山 自然 蓝 绿 lake forest mountain nature water",
    },
    {
      file: "cafe_table.jpg",
      zh: "木桌与咖啡",
      en: "Cafe Table",
      fmt: "JPG",
      cat: "pets",
      colors: ["warm"],
      tags: "咖啡 桌面 木头 室内 暖色 日常 cafe coffee table wood warm",
    },
    {
      file: "city_night.jpg",
      zh: "城市夜晚街景",
      en: "City Night",
      fmt: "HEIC",
      cat: "city",
      colors: ["dark", "warm"],
      tags: "城市 夜景 灯光 建筑 街道 夜晚 city night street lights dark",
    },
    {
      file: "desk_book.jpg",
      zh: "书桌与文字",
      en: "Reading Desk",
      fmt: "文字",
      cat: "text",
      colors: ["dark", "warm"],
      tags: "书 桌面 笔记 阅读 文字 截图 book desk reading notes text",
    },
    {
      file: "snowy_mountain.jpg",
      zh: "雪山峰顶",
      en: "Snowy Peak",
      fmt: "ARW",
      cat: "nature",
      colors: ["blue"],
      tags: "雪山 山峰 自然 风景 蓝 海 snow mountain peak blue winter",
    },
    {
      file: "coast_beach.jpg",
      zh: "海边礁石",
      en: "Coastline",
      fmt: "CR3",
      cat: "nature",
      colors: ["blue", "warm"],
      tags: "海 海边 沙滩 海岸 风景 蓝 sea coast beach ocean blue",
    },
    {
      file: "canal_city.jpg",
      zh: "运河街屋",
      en: "Canal Street",
      fmt: "NEF",
      cat: "city",
      colors: ["warm", "blue"],
      tags: "城市 建筑 运河 街道 暖色 风景 city canal architecture street",
    },
    {
      file: "dog_nature.jpg",
      zh: "草地上的狗",
      en: "Dog Outdoors",
      fmt: "JPG",
      cat: "pets",
      colors: ["green", "warm"],
      tags: "狗 小狗 宠物 草地 户外 绿 日常 dog pet grass nature",
    },
    {
      file: "black_puppy.jpg",
      zh: "黑色幼犬",
      en: "Black Puppy",
      fmt: "JPG",
      cat: "pets",
      colors: ["dark"],
      tags: "狗 小狗 黑色 宠物 深色 日常 dog puppy black pet dark",
    },
    {
      file: "forest_path.jpg",
      zh: "林间小路",
      en: "Forest Path",
      fmt: "RAF",
      cat: "nature",
      colors: ["green"],
      tags: "森林 小路 树林 绿 自然 林 forest path trees green nature",
    },
    {
      file: "waterfall.jpg",
      zh: "山谷瀑布",
      en: "Waterfall",
      fmt: "MP4",
      cat: "nature",
      colors: ["green", "blue"],
      tags: "瀑布 水 山谷 视频 自然 绿 waterfall stream valley video",
    },
    {
      file: "lotus_flower.jpg",
      zh: "池塘荷花",
      en: "Lotus Pond",
      fmt: "JPG",
      cat: "nature",
      colors: ["green", "warm"],
      tags: "花 荷花 植物 夏天 绿 flower lotus nature plant green",
    },
  ];

  const STRIP_IDS = [0, 1, 2, 3, 4];

  const LANG_KEY = "aperdex.site.lang";
  const savedLang = localStorage.getItem(LANG_KEY);
  let lang =
    savedLang === "en" || savedLang === "zh"
      ? savedLang
      : (navigator.language || "zh").toLowerCase().startsWith("zh")
        ? "zh"
        : "en";

  const textNodes = [...document.querySelectorAll("[data-en]")];
  const htmlNodes = [...document.querySelectorAll("[data-en-html]")];
  textNodes.forEach((n) => (n.dataset.zh = n.textContent));
  htmlNodes.forEach((n) => (n.dataset.zhHtml = n.innerHTML));
  const zhTitle = document.title;

  let heroFilter = "all";
  let heroColor = "";
  let demoQuery = "";
  let demoColor = "";

  const heroStripEl = document.getElementById("heroGalleryStrip");
  const heroTabsEl = document.getElementById("heroFilterTabs");
  const heroSwatchesEl = document.getElementById("heroSwatches");
  const heroStatusEl = document.getElementById("heroRailStatus");
  const demoWindow = document.getElementById("demoAppWindow");
  const demoThemeSwitch = document.getElementById("demoThemeSwitch");
  const demoTabsEl = document.getElementById("demoTabs");
  const demoSearchInput = document.getElementById("demoSearchInput");
  const demoSearchClear = document.getElementById("demoSearchClear");
  const demoQuickTags = document.getElementById("demoQuickTags");
  const demoSwatchesEl = document.getElementById("demoSwatches");
  const demoGridEl = document.getElementById("demoPhotoGrid");
  const demoCopyOcrBtn = document.getElementById("demoCopyOcrBtn");
  const demoOcrText = document.getElementById("demoOcrText");
  const langBtn = document.getElementById("langBtn");

  function getStripPhotos() {
    const base = STRIP_IDS.map((i) => OPEN_PHOTOS[i]);
    if (heroFilter === "all" && !heroColor) {
      return base.map((p) => ({ photo: p, match: true }));
    }
    const matching = OPEN_PHOTOS.filter((p) => {
      const catOk = heroFilter === "all" || p.cat === heroFilter;
      const colOk = !heroColor || p.colors.includes(heroColor);
      return catOk && colOk;
    });
    const picked = [];
    const seen = new Set();
    for (const p of matching) {
      if (picked.length < 5) {
        picked.push({ photo: p, match: true });
        seen.add(p.file);
      }
    }
    for (const p of OPEN_PHOTOS) {
      if (picked.length >= 5) break;
      if (!seen.has(p.file)) {
        picked.push({ photo: p, match: false });
        seen.add(p.file);
      }
    }
    return picked;
  }

  function renderHeroStrip() {
    if (!heroStripEl) return;
    const list = getStripPhotos();
    const matchCount = list.filter((x) => x.match).length;
    const frag = document.createDocumentFragment();
    list.forEach(({ photo, match }, slot) => {
      const card = document.createElement("figure");
      card.className = `strip-card${match ? "" : " is-dimmed"}`;
      card.dataset.slot = String(slot);

      const box = document.createElement("div");
      box.className = "strip-photo";
      const img = document.createElement("img");
      img.src = `assets/photos/${photo.file}`;
      img.alt = lang === "en" ? photo.en : photo.zh;
      img.loading = slot < 3 ? "eager" : "lazy";
      box.appendChild(img);

      const meta = document.createElement("figcaption");
      meta.className = "strip-meta mono";
      const left = document.createElement("span");
      left.textContent = `0${slot + 1} / ${lang === "en" ? photo.en : photo.zh}`;
      const right = document.createElement("span");
      right.textContent = photo.fmt === "文字" && lang === "en" ? "TEXT" : photo.fmt;
      meta.append(left, right);

      card.append(box, meta);
      frag.appendChild(card);
    });
    heroStripEl.replaceChildren(frag);
    if (heroStatusEl) {
      if (heroFilter === "all" && !heroColor) {
        heroStatusEl.textContent =
          lang === "en" ? "OPEN-LICENSE SAMPLES · CLICK TO FILTER" : "开放版权样图 · 点击可筛选";
      } else {
        heroStatusEl.textContent =
          lang === "en" ? `${matchCount} MATCHING SAMPLE(S)` : `命中 ${matchCount} 张样图`;
      }
    }
  }

  function renderDemoGrid() {
    if (!demoGridEl) return;
    const q = demoQuery.trim().toLowerCase();
    const filtered = OPEN_PHOTOS.filter((p) => {
      const qOk =
        !q ||
        p.zh.toLowerCase().includes(q) ||
        p.en.toLowerCase().includes(q) ||
        p.tags.toLowerCase().includes(q) ||
        p.fmt.toLowerCase().includes(q);
      const cOk = !demoColor || p.colors.includes(demoColor);
      return qOk && cOk;
    });

    const frag = document.createDocumentFragment();
    if (filtered.length === 0) {
      const empty = document.createElement("div");
      empty.className = "app-empty";
      empty.textContent =
        lang === "en" ? "No matching sample photos. Try another word or clear filters." : "没有匹配的样图，换个词或清掉色卡试试。";
      frag.appendChild(empty);
    } else {
      for (const p of filtered.slice(0, 8)) {
        const card = document.createElement("div");
        card.className = "app-card";
        const img = document.createElement("img");
        img.src = `assets/photos/${p.file}`;
        img.alt = lang === "en" ? p.en : p.zh;
        img.loading = "lazy";
        const cap = document.createElement("div");
        cap.className = "app-card-cap";
        const nm = document.createElement("span");
        nm.textContent = lang === "en" ? p.en : p.zh;
        const fmt = document.createElement("span");
        fmt.className = "mono";
        fmt.textContent = p.fmt === "文字" && lang === "en" ? "TEXT" : p.fmt;
        cap.append(nm, fmt);
        card.append(img, cap);
        frag.appendChild(card);
      }
    }
    demoGridEl.replaceChildren(frag);
  }

  function applyLang() {
    const en = lang === "en";
    document.documentElement.lang = en ? "en" : "zh-CN";
    textNodes.forEach((n) => (n.textContent = en ? n.dataset.en : n.dataset.zh));
    htmlNodes.forEach((n) => (n.innerHTML = en ? n.dataset.enHtml : n.dataset.zhHtml));
    document.title = en ? "Aperdex — Offline Local Photo Search" : zhTitle;
    if (langBtn) langBtn.textContent = en ? "中文" : "EN";
    if (demoSearchInput) {
      demoSearchInput.placeholder = en
        ? "Try: night, mountain, dog, cafe, forest…"
        : "试试搜：夜景、雪山、狗、咖啡、湖…";
    }
    renderHeroStrip();
    renderDemoGrid();
  }

  langBtn?.addEventListener("click", () => {
    lang = lang === "en" ? "zh" : "en";
    localStorage.setItem(LANG_KEY, lang);
    applyLang();
  });

  heroTabsEl?.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".rail-tab[data-filter]");
    if (!btn) return;
    heroFilter = btn.dataset.filter || "all";
    heroTabsEl.querySelectorAll(".rail-tab").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    renderHeroStrip();
  });

  heroSwatchesEl?.addEventListener("click", (ev) => {
    const dot = ev.target.closest(".swatch-dot[data-color]");
    if (!dot) return;
    const c = dot.dataset.color || "";
    heroColor = heroColor === c ? "" : c;
    heroSwatchesEl.querySelectorAll(".swatch-dot").forEach((d) => {
      d.classList.toggle("active", d.dataset.color === heroColor);
    });
    renderHeroStrip();
  });

  demoThemeSwitch?.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".theme-btn[data-demo-theme]");
    if (!btn || !demoWindow) return;
    const theme = btn.dataset.demoTheme || "light";
    demoWindow.dataset.demoTheme = theme;
    demoThemeSwitch.querySelectorAll(".theme-btn").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
  });

  demoTabsEl?.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".app-tab[data-tab]");
    if (!btn) return;
    const tab = btn.dataset.tab || "library";
    demoTabsEl.querySelectorAll(".app-tab").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    document.getElementById("demoPaneLibrary")?.classList.toggle("hidden", tab !== "library");
    document.getElementById("demoPaneText")?.classList.toggle("hidden", tab !== "text");
    document.getElementById("demoPaneCollections")?.classList.toggle("hidden", tab !== "collections");
  });

  demoSearchInput?.addEventListener("input", () => {
    demoQuery = demoSearchInput.value;
    demoSearchClear?.classList.toggle("hidden", !demoQuery);
    demoQuickTags?.querySelectorAll(".app-tag").forEach((b) => {
      b.classList.toggle("active", (b.dataset.q || "") === demoQuery.trim());
    });
    renderDemoGrid();
  });

  demoSearchClear?.addEventListener("click", () => {
    demoQuery = "";
    if (demoSearchInput) demoSearchInput.value = "";
    demoSearchClear.classList.add("hidden");
    demoQuickTags?.querySelectorAll(".app-tag").forEach((b) => {
      b.classList.toggle("active", (b.dataset.q || "") === "");
    });
    renderDemoGrid();
  });

  demoQuickTags?.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".app-tag");
    if (!btn) return;
    demoQuery = btn.dataset.q || "";
    if (demoSearchInput) demoSearchInput.value = demoQuery;
    demoSearchClear?.classList.toggle("hidden", !demoQuery);
    demoQuickTags.querySelectorAll(".app-tag").forEach((b) => {
      b.classList.toggle("active", b === btn);
    });
    renderDemoGrid();
  });

  demoSwatchesEl?.addEventListener("click", (ev) => {
    const dot = ev.target.closest(".swatch-dot[data-color]");
    if (!dot) return;
    const c = dot.dataset.color || "";
    demoColor = demoColor === c ? "" : c;
    demoSwatchesEl.querySelectorAll(".swatch-dot").forEach((d) => {
      d.classList.toggle("active", d.dataset.color === demoColor);
    });
    renderDemoGrid();
  });

  demoCopyOcrBtn?.addEventListener("click", async () => {
    const raw = (demoOcrText?.textContent || "").trim();
    if (!raw) return;
    try {
      await navigator.clipboard.writeText(raw);
    } catch {
      // Ignore clipboard permission fallback.
    }
    const prev = demoCopyOcrBtn.textContent;
    demoCopyOcrBtn.textContent = lang === "en" ? "Copied" : "已复制";
    setTimeout(() => {
      demoCopyOcrBtn.textContent = lang === "en" ? "Copy" : prev || "复制文字";
    }, 1400);
  });

  applyLang();
})();
