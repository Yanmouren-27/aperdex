"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aperdexDesktop", {
  isElectron: true,
  platform: process.platform,
  pickFolder: (title) => ipcRenderer.invoke("aperdex:pick-folder", title),
  revealPath: (targetPath) => ipcRenderer.invoke("aperdex:reveal-path", targetPath),
  getAppVersion: () => ipcRenderer.invoke("aperdex:version"),
  startFileDrag: (payload) => ipcRenderer.send("aperdex:start-drag", payload),
});
