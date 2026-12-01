"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aperdexDesktop", {
  isElectron: true,
  platform: process.platform,
  pickFolder: () => ipcRenderer.invoke("aperdex:pick-folder"),
  revealPath: (targetPath) => ipcRenderer.invoke("aperdex:reveal-path", targetPath),
  getAppVersion: () => ipcRenderer.invoke("aperdex:version"),
});
