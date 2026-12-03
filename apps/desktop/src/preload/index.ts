import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { IPC, type DesktopBridge } from "../shared/ipc";

/** Subscribes to a main-process event; returns the unsubscribe function. */
function listen<T>(channel: string, handler: (value: T) => void): () => void {
  const wrapped = (_event: IpcRendererEvent, value: T) => handler(value);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

const bridge: DesktopBridge = {
  storeLoad: (key) => ipcRenderer.invoke(IPC.storeLoad, key),
  storeSave: (key, value) => ipcRenderer.invoke(IPC.storeSave, key, value),
  setAlwaysOnTop: (on) => ipcRenderer.invoke(IPC.windowSetAlwaysOnTop, on),
  configure: (config) => ipcRenderer.invoke(IPC.configure, config),
  toggleOverlay: () => ipcRenderer.invoke(IPC.overlayToggle),
  publishOverlay: (state) => ipcRenderer.send(IPC.overlayPublish, state),
  onCommand: (handler) => listen(IPC.appCommand, handler),
  onOverlayStatus: (handler) => listen(IPC.overlayStatus, handler),
  listSources: () => ipcRenderer.invoke(IPC.screenSources),
  captureScreen: (sourceId) => ipcRenderer.invoke(IPC.screenCapture, sourceId),
  captureDone: () => ipcRenderer.send(IPC.screenCaptureDone),
  onUpdateStatus: (handler) => listen(IPC.updatesStatus, handler),
  checkForUpdates: () => ipcRenderer.invoke(IPC.updatesCheck),
  installUpdate: () => ipcRenderer.send(IPC.updatesInstall),
  overlayReady: () => ipcRenderer.invoke(IPC.overlayReady),
  onOverlayState: (handler) => listen(IPC.overlayState, handler),
  sendOverlay: (message) => ipcRenderer.send(IPC.overlayMessage, message),
};

contextBridge.exposeInMainWorld("swiftcue", bridge);
