"use strict";

const { app, BrowserWindow, Menu, dialog, ipcMain, nativeImage, shell } = require("electron");
const { spawn, execFileSync } = require("child_process");
const fs = require("fs");
const http = require("http");
const net = require("net");
const path = require("path");

let mainWindow = null;
let backendProcess = null;
let backendPort = null;
let backendStderrTail = "";
let isQuitting = false;
let currentOverlay = null;

const MIRROR_FEED = "https://dl.yanmouren.cc/shell";
const GITHUB_FEED = "https://github.com/Yanmouren-27/aperdex/releases/download";
const EXTERNAL_HOSTS = new Set(["github.com", "aperdex.yanmouren.cc", "dl.yanmouren.cc"]);

function parseSemver(text) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(text || "").trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

function shellKind() {
  if (!app.isPackaged) return "source";
  if (process.platform === "darwin") return "mac";
  if (process.platform !== "win32") return "linux";
  return process.env.PORTABLE_EXECUTABLE_DIR ? "portable" : "nsis";
}

function overlayRootDir() {
  return path.join(app.getPath("userData"), "overlay");
}

function readCodeVersion(appParentDir) {
  try {
    const text = fs.readFileSync(path.join(appParentDir, "app", "version.py"), "utf8");
    const m = /__version__\s*=\s*"(\d+\.\d+\.\d+)"/.exec(text);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// A downloaded code update is used only when it is newer than the code bundled in the
// installer and the installed shell is new enough to run it.
function loadOverlay(bundledRootDir, pointer = "active.json") {
  const root = overlayRootDir();
  try {
    const active = JSON.parse(fs.readFileSync(path.join(root, pointer), "utf8"));
    const dir = String(active.dir || "");
    const version = parseSemver(active.version);
    const minShell = parseSemver(active.min_shell || active.version);
    const bundled = parseSemver(readCodeVersion(bundledRootDir));
    const shellVer = parseSemver(app.getVersion());
    const resolvedDir = path.resolve(dir);
    if (!version || !minShell || !shellVer || !fs.existsSync(path.join(resolvedDir, "app", "server.py"))) {
      return null;
    }
    if (!resolvedDir.startsWith(path.resolve(root) + path.sep)) return null;
    if (compareSemver(minShell, shellVer) > 0) return null;
    if (bundled && compareSemver(version, bundled) <= 0) {
      fs.rmSync(root, { recursive: true, force: true });
      return null;
    }
    if (readCodeVersion(resolvedDir) !== String(active.version)) return null;
    return { ...active, dir: resolvedDir, version: String(active.version) };
  } catch {
    return null;
  }
}

function discardOverlay(reason) {
  const root = overlayRootDir();
  try {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "last_error.txt"), String(reason || "").slice(0, 2000));
    fs.rmSync(path.join(root, "active.json"), { force: true });
  } catch {
    // Best effort: the bundled code is started next either way.
  }
}

function rememberOverlay() {
  if (!currentOverlay) return;
  const root = overlayRootDir();
  try {
    const temp = path.join(root, "last-good.json.tmp");
    fs.writeFileSync(temp, JSON.stringify(currentOverlay), "utf8");
    fs.renameSync(temp, path.join(root, "last-good.json"));
    const versions = path.join(root, "versions");
    // Do not prune versions that the live backend might be staging concurrently.
    const active = JSON.parse(fs.readFileSync(path.join(root, "active.json"), "utf8"));
    if (active.version !== currentOverlay.version) return;
    for (const name of fs.readdirSync(versions)) {
      const version = parseSemver(name);
      if (version && compareSemver(version, parseSemver(currentOverlay.version)) < 0) {
        fs.rmSync(path.join(versions, name), { recursive: true, force: true });
      }
    }
  } catch { /* Best effort; updating and launching do not depend on cleanup. */ }
}

const singleLock = app.requestSingleInstanceLock();
if (!singleLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

function findFreePort(startPort = 18765) {
  return new Promise((resolve, reject) => {
    const tryNext = (port) => {
      if (port > startPort + 100) {
        reject(new Error("No available local port for Aperdex backend."));
        return;
      }
      const server = net.createServer();
      server.unref();
      server.on("error", () => tryNext(port + 1));
      server.listen(port, "127.0.0.1", () => {
        server.close(() => resolve(port));
      });
    };
    tryNext(startPort);
  });
}

function resolveBackendRuntime() {
  if (app.isPackaged) {
    const resBackend = path.join(process.resourcesPath, "backend");
    const serverPy = path.join(resBackend, "app", "server.py");
    const bundledPy =
      process.platform === "win32"
        ? path.join(resBackend, "python", "python.exe")
        : path.join(resBackend, "python", "bin", "python3");
    if (fs.existsSync(serverPy) && fs.existsSync(bundledPy)) {
      return { rootDir: resBackend, pythonBin: bundledPy };
    }
    throw new Error("内置检索运行环境不完整，请重新安装 Aperdex。");
  }

  const repoRoot = path.resolve(__dirname, "..");
  const serverPy = path.join(repoRoot, "app", "server.py");
  if (fs.existsSync(serverPy)) {
    const pyCandidates =
      process.platform === "win32"
        ? [
            path.join(repoRoot, "python", "python.exe"),
            path.join(repoRoot, ".venv", "Scripts", "python.exe"),
            "python",
          ]
        : [
            path.join(repoRoot, "python", "bin", "python3"),
            path.join(repoRoot, ".venv", "bin", "python"),
            "python3",
          ];

    for (const pyBin of pyCandidates) {
      if (pyBin === "python" || pyBin === "python3" || fs.existsSync(pyBin)) {
        return { rootDir: repoRoot, pythonBin: pyBin };
      }
    }
  }
  throw new Error("无法找到本地检索后台程序，请重新安装 Aperdex。");
}

function probeHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/status`, { timeout: 1200 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function waitForBackend(port, timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isQuitting) return false;
    if (backendProcess && backendProcess.exitCode !== null) {
      const detail = backendStderrTail.trim() ? `\n\n${backendStderrTail.trim().slice(-600)}` : "";
      throw new Error(`后台服务提前退出（状态码 ${backendProcess.exitCode}）。${detail}`);
    }
    if (await probeHealth(port)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("等待本地检索服务就绪超时。");
}

function stopBackend() {
  if (!backendProcess || backendProcess.killed) return;
  const pid = backendProcess.pid;
  backendProcess = null;
  if (!pid) return;

  try {
    if (process.platform === "win32") {
      try {
        execFileSync("taskkill", ["/PID", String(pid), "/T"], {
          windowsHide: true,
          stdio: "ignore",
          timeout: 2500,
        });
      } catch {
        // Fallback to forced kill if graceful termination timed out or was ignored.
        execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
          timeout: 3000,
        });
      }
    } else {
      process.kill(pid, "SIGTERM");
    }
  } catch {
    // Ignore errors when child already exited.
  }
}

function startBackend(port, pointer = "active.json") {
  const { rootDir, pythonBin } = resolveBackendRuntime();
  currentOverlay = app.isPackaged && pointer ? loadOverlay(rootDir, pointer) : null;
  const dataDir = process.env.APERDEX_DATA_DIR
    ? process.env.APERDEX_DATA_DIR
    : app.isPackaged
      ? app.getPath("userData")
      : path.join(rootDir, "data");

  fs.mkdirSync(dataDir, { recursive: true });
  backendStderrTail = "";

  const env = {
    ...process.env,
    APERDEX_DATA_DIR: dataDir,
    PYTHONIOENCODING: "utf-8",
    PYTHONUTF8: "1",
    PYTHONDONTWRITEBYTECODE: "1",
    APERDEX_SHELL_VERSION: app.getVersion(),
    APERDEX_SHELL_KIND: shellKind(),
    APERDEX_UPDATE_DIR: app.isPackaged ? overlayRootDir() : "",
  };
  if (currentOverlay) {
    env.APERDEX_BUNDLE_ROOT = rootDir;
  }

  backendProcess = spawn(
    pythonBin,
    [
      "-c",
      "import os, runpy, sys; sys.path.insert(0, os.getcwd()); runpy.run_module('uvicorn', run_name='__main__', alter_sys=True)",
      "app.server:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--log-level",
      "warning",
    ],
    {
      cwd: currentOverlay ? currentOverlay.dir : rootDir,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }
  );

  // Continuously drain stdout/stderr so OS pipe buffers never fill and deadlock uvicorn.
  if (backendProcess.stdout) {
    backendProcess.stdout.on("data", () => {});
  }
  if (backendProcess.stderr) {
    backendProcess.stderr.on("data", (chunk) => {
      backendStderrTail = (backendStderrTail + chunk.toString("utf8")).slice(-4096);
    });
  }

  backendProcess.on("exit", (code) => {
    if (!isQuitting && code !== 0 && code !== null) {
      console.error(`[aperdex-backend] exited with code ${code}`);
    }
  });
}

function createWindow() {
  const iconPath = path.join(
    __dirname,
    "assets",
    process.platform === "win32" ? "icon.ico" : "icon.png"
  );

  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: "Aperdex",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    backgroundColor: "#111113",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.platform === "win32") {
    Menu.setApplicationMenu(null);
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: "deny" };
  });

  mainWindow.loadFile(path.join(__dirname, "splash.html"));
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

ipcMain.handle("aperdex:pick-folder", async (_event, customTitle) => {
  const title =
    typeof customTitle === "string" && customTitle.trim()
      ? customTitle.trim().slice(0, 80)
      : "选择文件夹";
  const opts = {
    title,
    properties: ["openDirectory"],
  };
  const recent = app.getPath("pictures");
  try {
    if (fs.existsSync(recent)) opts.defaultPath = recent;
  } catch {}
  const res = mainWindow
    ? await dialog.showOpenDialog(mainWindow, opts)
    : await dialog.showOpenDialog(opts);
  if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
    return null;
  }
  return res.filePaths[0];
});

ipcMain.handle("aperdex:pick-image-folder", async () => {
  const pictures = app.getPath("pictures");
  const filters = [{ name: "Images", extensions: ["jpg", "jpeg", "png", "webp", "bmp", "heic", "heif", "arw", "cr2", "cr3", "nef", "dng", "raf", "orf", "rw2", "pef", "srw"] }];
  const opts = {
    title: "先选一张你想找的图片",
    buttonLabel: "添加图片所在文件夹",
    properties: ["openFile"],
    filters,
    ...(fs.existsSync(pictures) ? { defaultPath: pictures } : {}),
  };
  const res = mainWindow
    ? await dialog.showOpenDialog(mainWindow, opts)
    : await dialog.showOpenDialog(opts);
  if (res.canceled || !res.filePaths?.length) return null;
  return path.dirname(res.filePaths[0]);
});

ipcMain.handle("aperdex:reveal-path", async (_event, targetPath) => {
  if (typeof targetPath !== "string" || !targetPath.trim()) {
    throw new Error("文件路径为空");
  }
  if (!path.isAbsolute(targetPath)) {
    throw new Error("仅允许定位绝对路径文件");
  }
  const resolved = path.resolve(targetPath);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`找不到文件：${resolved}`);
  }
  if (!stat.isFile()) {
    throw new Error("目标不是常规文件");
  }
  shell.showItemInFolder(resolved);
  return { ok: true, path: resolved };
});

ipcMain.handle("aperdex:version", () => app.getVersion());

function resolveDragIcon(thumbDataUrl) {
  if (typeof thumbDataUrl === "string" && thumbDataUrl.startsWith("data:image/")) {
    try {
      const img = nativeImage.createFromDataURL(thumbDataUrl);
      if (!img.isEmpty()) {
        return img.resize({ width: 72 });
      }
    } catch {
      // Fall back to app icon below
    }
  }
  const fallbackPng = path.join(__dirname, "assets", "icon.png");
  if (fs.existsSync(fallbackPng)) {
    const icon = nativeImage.createFromPath(fallbackPng);
    if (!icon.isEmpty()) {
      return icon.resize({ width: 64, height: 64 });
    }
  }
  return nativeImage.createEmpty();
}

ipcMain.on("aperdex:start-drag", (event, payload) => {
  if (!payload || typeof payload !== "object") return;
  const rawPaths = Array.isArray(payload.paths)
    ? payload.paths
    : typeof payload.path === "string"
      ? [payload.path]
      : [];
  const validPaths = [];
  for (const raw of rawPaths) {
    if (typeof raw !== "string" || !raw.trim() || !path.isAbsolute(raw)) continue;
    const resolved = path.resolve(raw);
    try {
      if (fs.statSync(resolved).isFile()) {
        validPaths.push(resolved);
      }
    } catch {
      // Skip missing files
    }
  }
  if (validPaths.length === 0) return;

  const icon = resolveDragIcon(payload.thumbDataUrl);
  const dragOpts =
    validPaths.length > 1
      ? { file: validPaths[0], files: validPaths, icon }
      : { file: validPaths[0], icon };
  try {
    event.sender.startDrag(dragOpts);
  } catch (err) {
    console.error("[aperdex-drag] startDrag failed:", err);
  }
});

ipcMain.handle("aperdex:relaunch", () => {
  isQuitting = true;
  stopBackend();
  app.relaunch({ execPath: process.env.PORTABLE_EXECUTABLE_FILE || process.execPath });
  app.exit(0);
});

ipcMain.handle("aperdex:open-external", async (_event, url) => {
  let parsed;
  try {
    parsed = new URL(String(url));
  } catch {
    throw new Error("无效链接");
  }
  if (parsed.protocol !== "https:" || !EXTERNAL_HOSTS.has(parsed.hostname)) {
    throw new Error("不支持打开该链接");
  }
  await shell.openExternal(parsed.toString());
  return true;
});

// Whole-installer updates (Windows installed version only). The mirror is tried first, then GitHub.
let shellUpdater = null;
let shellDownloadRunning = false;
let shellUpdateReady = false;
function getShellUpdater() {
  if (shellUpdater || shellKind() !== "nsis") return shellUpdater;
  const { autoUpdater } = require("electron-updater");
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = false;
  autoUpdater.logger = null;
  autoUpdater.on("download-progress", (p) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("aperdex:shell-update-progress", {
        percent: Math.round(p.percent || 0),
      });
    }
  });
  shellUpdater = autoUpdater;
  return shellUpdater;
}

ipcMain.handle("aperdex:shell-update-download", async (_event, version) => {
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid update version");
  const updater = getShellUpdater();
  if (!updater) throw new Error("当前安装方式不支持自动更新");
  if (shellDownloadRunning) throw new Error("An installer download is already running");
  shellDownloadRunning = true;
  shellUpdateReady = false;
  try {
    let lastError = null;
    for (const base of [MIRROR_FEED, GITHUB_FEED]) {
      try {
        updater.previousBlockmapBaseUrlOverride = `${base}/v${app.getVersion()}/`;
        updater.setFeedURL({ provider: "generic", url: `${base}/v${version}/`, useMultipleRangeRequest: false });
        const result = await updater.checkForUpdates();
        if (!result?.isUpdateAvailable || result.updateInfo.version !== version) throw new Error("Requested installer is unavailable");
        await updater.downloadUpdate();
        shellUpdateReady = true;
        return { version };
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error("下载更新失败");
  } finally {
    shellDownloadRunning = false;
  }
});

ipcMain.handle("aperdex:shell-update-install", () => {
  const updater = getShellUpdater();
  if (!updater || !shellUpdateReady) throw new Error("Installer has not finished downloading");
  isQuitting = true;
  stopBackend();
  updater.quitAndInstall(false, true);
});

app.whenReady().then(async () => {
  createWindow();
  try {
    backendPort = await findFreePort(18765);
    startBackend(backendPort);
    try {
      await waitForBackend(backendPort);
    } catch (err) {
      if (!currentOverlay || isQuitting) throw err;
      const failedVersion = currentOverlay.version;
      stopBackend();
      discardOverlay(err?.message || err);
      const lastGood = loadOverlay(resolveBackendRuntime().rootDir, "last-good.json");
      const root = overlayRootDir();
      const restore = lastGood && lastGood.version !== failedVersion;
      if (restore) {
        try { fs.copyFileSync(path.join(root, "last-good.json"), path.join(root, "active.json")); }
        catch { /* The last-good pointer still works for this launch. */ }
      }
      backendPort = await findFreePort(backendPort + 1);
      startBackend(backendPort, restore ? "last-good.json" : null);
      try {
        await waitForBackend(backendPort);
      } catch (fallbackError) {
        if (!currentOverlay || isQuitting) throw fallbackError;
        stopBackend();
        discardOverlay(fallbackError?.message || fallbackError);
        backendPort = await findFreePort(backendPort + 1);
        startBackend(backendPort, null);
        await waitForBackend(backendPort);
      }
    }
    rememberOverlay();
    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`http://127.0.0.1:${backendPort}`);
    }
  } catch (err) {
    if (!isQuitting) {
      dialog.showErrorBox(
        "Aperdex 启动失败",
        String(err && err.message ? err.message : err)
      );
      app.quit();
    }
  }
});

app.on("before-quit", () => {
  isQuitting = true;
  stopBackend();
});

app.on("window-all-closed", () => {
  isQuitting = true;
  stopBackend();
  app.quit();
});
