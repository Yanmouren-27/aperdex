(() => {
  const QUERIES = {
    zh: [
      { q: "去年报销的高铁发票", badge: "OCR 命中 · 12MS" },
      { q: "航拍海浪拍打礁石", badge: "视频直达 01:42 · 24MS" },
      { q: "代码报错黑底终端截图", badge: "文字+语义 · 18MS" },
      { q: "去年夏天 大理 洱海日落", badge: "离线GPS+语义 · 31MS" },
    ],
    en: [
      { q: "invoice INV2026 receipt", badge: "OCR HIT · 12MS" },
      { q: "aerial ocean waves crashing", badge: "VIDEO 01:42 · 24MS" },
      { q: "dark terminal stacktrace screenshot", badge: "OCR + SCENE · 18MS" },
      { q: "last summer Kyoto sunset", badge: "OFFLINE GPS · 31MS" },
    ],
  };
  const KEY = "aperdex.site.lang";
  const stored = localStorage.getItem(KEY);
  let lang = stored === "en" || stored === "zh"
    ? stored
    : (navigator.language || "zh").toLowerCase().startsWith("zh") ? "zh" : "en";

  const textNodes = [...document.querySelectorAll("[data-en]")];
  const htmlNodes = [...document.querySelectorAll("[data-en-html]")];
  textNodes.forEach((n) => (n.dataset.zh = n.textContent));
  htmlNodes.forEach((n) => (n.dataset.zhHtml = n.innerHTML));
  const zhTitle = document.title;

  const langBtn = document.getElementById("langBtn");
  function applyLang() {
    const en = lang === "en";
    document.documentElement.lang = en ? "en" : "zh-CN";
    textNodes.forEach((n) => (n.textContent = en ? n.dataset.en : n.dataset.zh));
    htmlNodes.forEach((n) => (n.innerHTML = en ? n.dataset.enHtml : n.dataset.zhHtml));
    document.title = en ? "Aperdex · Say the scene. It finds the shot." : zhTitle;
    if (langBtn) langBtn.textContent = en ? "中文" : "EN";
  }
  langBtn?.addEventListener("click", () => {
    lang = lang === "en" ? "zh" : "en";
    localStorage.setItem(KEY, lang);
    applyLang();
    restartTyping();
  });
  applyLang();

  // Typing search demo synced with the autofocus lock animation (5s loop).
  const typed = document.getElementById("typed");
  const res = document.getElementById("typedRes");
  const af = document.querySelector(".af");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let timer = null;
  let qi = 0;
  function restartTyping() {
    clearTimeout(timer);
    qi = 0;
    runQuery();
  }
  function runQuery() {
    if (!typed) return;
    const list = QUERIES[lang];
    const entry = list[qi % list.length];
    const q = typeof entry === "string" ? entry : entry.q;
    const badgeText = typeof entry === "string" ? "18 HITS · 41MS" : entry.badge;
    if (res) res.textContent = badgeText;
    qi += 1;
    res.classList.remove("on");
    if (reduce) {
      typed.textContent = q;
      res.classList.add("on");
      af?.classList.add("locked");
      return;
    }
    let i = 0;
    typed.textContent = "";
    const step = Math.max(55, Math.min(140, 1500 / q.length));
    const typingMs = 300 + step * q.length + 260;
    if (af) {
      af.classList.remove("go", "locked");
      af.style.setProperty("--d", `${typingMs}ms`);
      void af.offsetWidth;
      af.classList.add("go");
    }
    const tick = () => {
      i += 1;
      typed.textContent = q.slice(0, i);
      if (i < q.length) {
        timer = setTimeout(tick, step);
      } else {
        timer = setTimeout(() => {
          res.classList.add("on");
          af?.classList.add("locked");
          timer = setTimeout(runQuery, 3200);
        }, 260);
      }
    };
    timer = setTimeout(tick, 300);
  }
  runQuery();

  // Scroll reveal (also immediately reveal any element above/within viewport on fast scroll or hash jump)
  const reveals = [...document.querySelectorAll(".reveal")];
  const revealVisible = () => {
    const vh = window.innerHeight || 900;
    for (const el of reveals) {
      if (el.classList.contains("in")) continue;
      const r = el.getBoundingClientRect();
      if (r.top < vh * 1.1) el.classList.add("in");
    }
  };
  const io = "IntersectionObserver" in window
    ? new IntersectionObserver((entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add("in");
            io.unobserve(e.target);
          }
        });
      }, { threshold: 0.08 })
    : null;
  reveals.forEach((el, idx) => {
    el.style.transitionDelay = `${(idx % 3) * 80}ms`;
    if (io) io.observe(el);
    else el.classList.add("in");
  });
  window.addEventListener("scroll", revealVisible, { passive: true });
  window.addEventListener("hashchange", () => setTimeout(revealVisible, 60));
  revealVisible();
})();
