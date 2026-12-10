const { contextBridge, ipcRenderer, webUtils } = require("electron");

const config = ipcRenderer.sendSync("zcut:host:config");
if (config) {
  contextBridge.exposeInMainWorld("__ZCUT_HOST__", config);
  contextBridge.exposeInMainWorld("__ZCUT_ELECTRON__", {
    openDialog: (options) => ipcRenderer.invoke("zcut:open-dialog", options),
    saveDialog: (options) => ipcRenderer.invoke("zcut:save-dialog", options),
    revealItemInDir: (path) => ipcRenderer.invoke("zcut:reveal-item", path),
    getPathForFile: (file) => webUtils.getPathForFile(file),
  });
}
