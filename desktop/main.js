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

function startBackend(port) {
  const { rootDir, pythonBin } = resolveBackendRuntime();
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
  };

  backendProcess = spawn(
    pythonBin,
    [
      "-m",
      "uvicorn",
      "app.server:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--log-level",
      "warning",
    ],
    {
      cwd: rootDir,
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
  const res = mainWindow
    ? await dialog.showOpenDialog(mainWindow, opts)
    : await dialog.showOpenDialog(opts);
  if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
    return null;
  }
  return res.filePaths[0];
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

app.whenReady().then(async () => {
  createWindow();
  try {
    backendPort = await findFreePort(18765);
    startBackend(backendPort);
    await waitForBackend(backendPort);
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
