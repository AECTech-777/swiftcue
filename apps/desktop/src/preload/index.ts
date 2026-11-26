import { contextBridge, ipcRenderer } from "electron";
import { IPC, type DesktopBridge } from "../shared/ipc";

const bridge: DesktopBridge = {
  storeLoad: (key) => ipcRenderer.invoke(IPC.storeLoad, key),
  storeSave: (key, value) => ipcRenderer.invoke(IPC.storeSave, key, value),
  setAlwaysOnTop: (on) => ipcRenderer.invoke(IPC.windowSetAlwaysOnTop, on),
};

contextBridge.exposeInMainWorld("swiftcue", bridge);
