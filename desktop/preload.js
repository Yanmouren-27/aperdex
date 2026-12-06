"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aperdexDesktop", {
  isElectron: true,
  platform: process.platform,
  pickFolder: (title) => ipcRenderer.invoke("aperdex:pick-folder", title),
  pickImageFolder: () => ipcRenderer.invoke("aperdex:pick-image-folder"),
  revealPath: (targetPath) => ipcRenderer.invoke("aperdex:reveal-path", targetPath),
  getAppVersion: () => ipcRenderer.invoke("aperdex:version"),
  startFileDrag: (payload) => ipcRenderer.send("aperdex:start-drag", payload),
  relaunch: () => ipcRenderer.invoke("aperdex:relaunch"),
  openExternal: (url) => ipcRenderer.invoke("aperdex:open-external", url),
  shellUpdate: {
    download: (version) => ipcRenderer.invoke("aperdex:shell-update-download", version),
    install: () => ipcRenderer.invoke("aperdex:shell-update-install"),
    onProgress: (callback) => {
      const handler = (_event, payload) => callback(payload);
      ipcRenderer.on("aperdex:shell-update-progress", handler);
      return () => ipcRenderer.removeListener("aperdex:shell-update-progress", handler);
    },
  },
});
