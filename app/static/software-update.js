(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const desktop = window.aperdexDesktop;
  const lang = () => window.AperdexI18n.getLang();
  const words = (zh, en) => lang() === "en" ? en : zh;
  const labels = {
    title: ["软件更新", "Software updates"], check: ["检查更新", "Check for updates"],
    auto: ["自动检查更新（需要联网）", "Check automatically (uses the internet)"],
    notes: ["更新说明", "Release notes"], details: ["查看更新", "View update"], later: ["稍后", "Later"],
    update: ["立即更新", "Update now"], restart: ["重启并更新", "Restart and update"],
    release: ["打开下载页", "Open download page"], checking: ["正在检查更新…", "Checking for updates…"],
    ready: ["更新已下载，重启后生效。", "Update downloaded. Restart to apply it."],
    downloading: ["正在下载更新…", "Downloading update…"], current: ["当前已是最新版本。", "You’re up to date."],
    failed: ["更新操作失败，可以重试。", "Update failed. You can try again."],
    notChecked: ["尚未检查更新。", "Not checked yet."], unavailable: ["暂时无法读取更新状态。", "Update status is temporarily unavailable."],
    checkFailed: ["检查更新失败，请确认网络后重试。", "Couldn’t check for updates. Check your connection and retry."],
    manual: ["当前运行方式需要从发布页手动安装。", "This build needs to be updated from the release page."],
    installer: ["将下载 Windows 安装程序。", "Downloads the Windows installer."],
  };
  const t = (key) => words(...labels[key]);
  const set = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
  const show = (id, visible) => $(id).classList.toggle("hidden", !visible);
  let state = null;
  let busy = "";
  let failure = "";
  let shellReady = "";
  let shellProgress = null;
  let dismissed = "";
  let refreshing = false;
  let revision = 0;
  let loaded = false;

  async function request(path, method = "GET", body) {
    const opts = { method };
    if (body) {
      opts.headers = { "Content-Type": "application/json" };
      opts.body = JSON.stringify(body);
    }
    const response = await fetch(`/api/update/${path}`, opts);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  function releaseLink(value) {
    return /^https:\/\/github\.com\/Yanmouren-27\/aperdex\/releases\/tag\/v\d+\.\d+\.\d+$/.test(value || "") ? value : "";
  }

  function render() {
    const s = state || {};
    const latest = s.latest || {};
    const waiting = shellReady || s.pending_version || "";
    const version = waiting || latest.version;
    const download = s.download || {};
    const downloading = busy === "download" || download.state === "downloading";
    const checking = busy === "check" || s.checking;
    const mode = desktop?.isElectron ? s.mode : "manual";
    const url = releaseLink(latest.release_url);
    const actionable = waiting ? Boolean(desktop) : s.available && (mode !== "manual" || Boolean(url));
    const notes = (lang() === "en" ? latest.notes_en || latest.notes_zh : latest.notes_zh || latest.notes_en) || "";
    const summary = waiting ? t("ready") : mode === "overlay" && latest.size_mb
      ? words(`程序更新 · ${latest.size_mb} MB`, `App update · ${latest.size_mb} MB`)
      : t(mode === "shell" ? "installer" : "manual");
    const bannerVisible = Boolean(version && (s.available || waiting) && dismissed !== version);
    const status = failure || (busy === "restart" || waiting ? "ready" : downloading ? "downloading" : checking ? "checking"
      : download.state === "error" ? "failed" : s.check_error ? "checkFailed" : "");
    set("softwareUpdateTitle", t("title"));
    set("updateCheck", t("check"));
    set("updateAutoLabel", t("auto"));
    set("updateNotesLabel", t("notes"));
    set("updateNotesText", notes);
    set("updateDetails", t("details"));
    set("updateLater", t("later"));
    set("updateVersions", s.current_version ? words(`当前版本 ${s.current_version}`, `Current version ${s.current_version}`)
      + (s.shell_version && s.shell_version !== s.current_version ? words(` · 外壳 ${s.shell_version}`, ` · Shell ${s.shell_version}`) : "") : "");
    set("updateBannerTitle", waiting ? words(`Aperdex ${version} 已就绪`, `Aperdex ${version} is ready`)
      : words(`发现新版本 ${version || ""}`, `Aperdex ${version || ""} is available`));
    set("updateBannerSummary", notes && !waiting ? notes.split("\n").filter(line => !/^\s*#/.test(line)).map(line => line.replace(/^[*\-\s]+/, "").replace(/\*\*/g, "").trim()).find(Boolean)?.slice(0, 130) || summary : summary);
    show("updateBanner", bannerVisible);
    set("updateStatus", status ? t(status) : s.available ? summary : t(s.last_checked_at ? "current" : "notChecked"));
    show("updateNotes", Boolean(notes));
    show("updateProgress", Boolean(downloading));
    const pct = mode === "shell" ? shellProgress : download.progress_pct;
    if (Number.isFinite(pct)) $("updateProgress").value = pct;
    else $("updateProgress").removeAttribute("value");
    $("updateProgress").setAttribute("aria-label", t("downloading"));
    $("updateAuto").disabled = !loaded || Boolean(busy);
    if (busy !== "settings") $("updateAuto").checked = s.auto_check === true;
    $("updateCheck").disabled = Boolean(busy || downloading || checking);
    $("updateAction").disabled = Boolean(busy || downloading || checking);
    show("updateAction", Boolean(actionable));
    set("updateAction", t(waiting ? "restart" : mode === "manual" ? "release" : "update"));
  }

  async function refresh() {
    if (refreshing || busy) return;
    refreshing = true;
    const started = revision;
    try {
      const next = await request("status");
      if (started !== revision) return;
      state = next;
      loaded = true;
      if (failure === "unavailable") failure = "";
    } catch {
      if (started === revision && !loaded) failure = "unavailable";
    } finally {
      refreshing = false;
      if (started === revision) render();
    }
  }

  async function perform(kind, work) {
    if (busy) return;
    revision += 1;
    busy = kind;
    failure = "";
    render();
    try { await work(); }
    catch { failure = kind === "check" ? "checkFailed" : "failed"; }
    finally { busy = ""; render(); void refresh(); }
  }

  $("updateDetails").addEventListener("click", () => {
    $("btnPacks").click();
    if (!$("updateNotes").classList.contains("hidden")) $("updateNotes").open = true;
    $("softwareUpdateTitle").scrollIntoView({ block: "nearest" });
    ($("updateAction").classList.contains("hidden") ? $("updateCheck") : $("updateAction")).focus();
  });
  $("updateLater").addEventListener("click", () => { dismissed = shellReady || state?.pending_version || state?.latest?.version; render(); });
  $("updateCheck").addEventListener("click", () => perform("check", async () => { state = await request("check", "POST"); loaded = true; }));
  $("updateAuto").addEventListener("change", (event) => {
    const auto_check = event.target.checked;
    void perform("settings", async () => { Object.assign(state, await request("settings", "POST", { auto_check })); });
  });
  $("updateAction").addEventListener("click", () => {
    if (shellReady) return perform("restart", () => desktop.shellUpdate.install());
    if (state?.pending_restart && desktop) return perform("restart", () => desktop.relaunch());
    if (state?.mode === "overlay" && desktop) return perform("download", async () => {
      dismissed = "";
      state = { ...state, ...await request("download", "POST") };
    });
    if (state?.mode === "shell" && desktop?.shellUpdate) return perform("download", async () => {
      dismissed = "";
      shellProgress = null;
      const result = await desktop.shellUpdate.download(state.latest.version);
      shellReady = result.version;
    });
    const url = releaseLink(state?.latest?.release_url);
    if (url && desktop?.openExternal) return perform("open", () => desktop.openExternal(url));
    if (url) window.open(url, "_blank", "noopener,noreferrer");
  });
  desktop?.shellUpdate?.onProgress(({ percent }) => { shellProgress = percent; render(); });
  document.addEventListener("aperdex:packs-opened", refresh);
  document.addEventListener("aperdex:language-changed", render);
  render();
  void refresh();
  function poll() {
    void refresh().finally(() => setTimeout(poll, state?.download?.state === "downloading" ? 700 : 4000));
  }
  setTimeout(poll, 4000);
})();
