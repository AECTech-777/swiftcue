import { app, BrowserWindow, desktopCapturer, ipcMain, net, protocol, session, shell, type IpcMainEvent, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  APP_COMMANDS,
  builtInServerUrl,
  clampOpacity,
  readShortcuts,
  resolveServerUrl,
  type AppCommand,
  type DesktopConfig,
  type OverlayMessage,
  type OverlayState,
  type OverlayStatus,
  type ShortcutAction,
} from "@swiftcue/shared";
import { IPC, isStoreKey, type CaptureResult } from "../shared/ipc";
import { captureSource, listSources } from "./capture";
import { setCrashReports, startCrashReporter, watchMainErrors } from "./diagnostics";
import { Overlay } from "./overlay";
import { registerShortcuts, unregisterShortcuts } from "./shortcuts";
import { loadValue, saveValue } from "./store";
import { Updates } from "./updates";

/** The SwiftCue server this build ships with (SWIFTCUE_SERVER_URL at build time, scripts/esbuild.mjs). */
declare const __SWIFTCUE_SERVER_URL__: string;
const BUILT_IN_SERVER_URL = builtInServerUrl(__SWIFTCUE_SERVER_URL__);

/** Set by scripts/dev.mjs. Unset in a packaged build. */
const DEV_URL = process.env.SWIFTCUE_DEV_URL;
/** The packaged UI is served from app://swiftcue/: a secure, standard origin (Cache API, CORS, CSP 'self'). */
const APP_ORIGIN = "app://swiftcue";
const RENDERER_DIR = path.join(__dirname, "../renderer");
const PRELOAD = path.join(__dirname, "../preload/index.cjs");
const PAGE_URL = DEV_URL ?? `${APP_ORIGIN}/index.html`;

// Keep the 0.1 data folder (%APPDATA%\SwiftCue) whatever the package is named.
// SWIFTCUE_USER_DATA points automated runs at a throwaway folder instead.
app.setPath("userData", process.env.SWIFTCUE_USER_DATA || path.join(app.getPath("appData"), "SwiftCue"));

// One SwiftCue per data folder (the lock follows userData, so it must come after setPath).
// Two would fight over the global shortcuts and overwrite each other's files.
// Starting SwiftCue again brings the running one to the front instead (see "second-instance").
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.quit();

// Test hook, unpackaged builds only: play a WAV file as the microphone.
if (!app.isPackaged && process.env.SWIFTCUE_FAKE_MIC) {
  app.commandLine.appendSwitch("use-fake-device-for-media-stream");
  app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
  app.commandLine.appendSwitch("use-file-for-fake-audio-capture", process.env.SWIFTCUE_FAKE_MIC);
}

// Crash reports: collected locally by Crashpad; uploaded to the user's SwiftCue server only if they opted in.
if (firstInstance) {
  const saved = loadValue("settings") as { crashReports?: unknown; serverUrl?: unknown; serverUrlCustom?: unknown } | null;
  startCrashReporter(saved?.crashReports === true, resolveServerUrl(saved, BUILT_IN_SERVER_URL).serverUrl);
  watchMainErrors();
}

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

let mainWindow: BrowserWindow | null = null;
let hideFromCapture = true;

const updates = new Updates((status) => mainWindow?.webContents.send(IPC.updatesStatus, status));

const overlay = new Overlay({
  url: `${PAGE_URL}#overlay`,
  preload: PRELOAD,
  isOwnUrl,
  onStatus: (status) => broadcastStatus(status),
});

function serveRenderer(): void {
  protocol.handle("app", (request) => {
    const url = new URL(request.url);
    if (url.host !== "swiftcue") return new Response("Not found", { status: 404 });
    const relative = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
    const file = path.normalize(path.join(RENDERER_DIR, relative));
    if (!file.startsWith(RENDERER_DIR + path.sep)) return new Response("Forbidden", { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
}

function createMainWindow(): BrowserWindow {
  const settings = loadValue("settings") as { alwaysOnTop?: unknown; hideFromCapture?: unknown } | null;
  hideFromCapture = settings?.hideFromCapture !== false;
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#0c0d10",
    title: "SwiftCue",
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The session keeps listening and answering while this window is minimized
      // and the user works from the overlay.
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(settings?.alwaysOnTop === true);
  win.setContentProtection(hideFromCapture);

  // The window only ever shows SwiftCue. Links open in the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!isOwnUrl(url)) event.preventDefault();
  });

  void win.loadURL(PAGE_URL);

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
    // The overlay is a view of this window's session: it goes too.
    overlay.destroy();
    app.quit();
  });
  return win;
}

function isOwnUrl(url: string): boolean {
  if (DEV_URL) return url.startsWith(DEV_URL);
  return url.startsWith(`${APP_ORIGIN}/`);
}

/** Calls from the dashboard window only. */
function fromDashboard(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const url = event.senderFrame?.url ?? "";
  return mainWindow !== null && event.sender === mainWindow.webContents && isOwnUrl(url) && !url.includes("#overlay");
}

/** Calls from the overlay window only. */
function fromOverlay(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  const url = event.senderFrame?.url ?? "";
  return overlay.webContents !== null && event.sender === overlay.webContents && isOwnUrl(url);
}

function sendCommand(command: AppCommand) {
  mainWindow?.webContents.send(IPC.appCommand, command);
}

function broadcastStatus(status: OverlayStatus) {
  mainWindow?.webContents.send(IPC.overlayStatus, status);
  overlay.webContents?.send(IPC.overlayStatus, status);
}

const shortcutHandlers: Record<ShortcutAction, () => void> = {
  toggleOverlay: () => overlay.toggle(),
  capture: () => {
    overlay.show();
    sendCommand("capture");
  },
  listen: () => sendCommand("listen"),
  clear: () => sendCommand("clear"),
  clickThrough: () => {
    overlay.show();
    overlay.setClickThrough(!overlay.current().status.clickThrough);
  },
};

function applyConfig(config: DesktopConfig) {
  hideFromCapture = config.hideFromCapture === true;
  mainWindow?.setContentProtection(hideFromCapture);
  overlay.setProtection(hideFromCapture);
  overlay.setOpacity(clampOpacity(config.overlayOpacity));
  setCrashReports(config.crashReports === true, typeof config.serverUrl === "string" ? config.serverUrl : "");
  return registerShortcuts(readShortcuts(config.shortcuts), shortcutHandlers);
}

/**
 * Captures with SwiftCue's own windows left out, even when "hide from screen sharing" is off:
 * the solver should see the problem, not SwiftCue.
 */
let restoreProtection: (() => void) | null = null;

async function captureWithoutSwiftCue(sourceId: string | null): Promise<CaptureResult> {
  restoreProtection?.();
  const ours = [mainWindow, overlay.window].filter((win): win is BrowserWindow => win !== null && !win.isDestroyed());
  const unprotected = ours.filter((win) => !win.isContentProtected());
  let timer: NodeJS.Timeout | null = null;
  const restore = () => {
    if (timer) clearTimeout(timer);
    for (const win of unprotected) if (!win.isDestroyed()) win.setContentProtection(false);
    if (restoreProtection === restore) restoreProtection = null;
  };
  try {
    if (unprotected.length) {
      for (const win of unprotected) win.setContentProtection(true);
      // Protection applies at the next desktop composition.
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const result = await captureSource(sourceId);
    if ("streamId" in result) {
      // The renderer takes the frame from a video stream: stay protected until it says done.
      restoreProtection = restore;
      timer = setTimeout(restore, 5000);
      return result;
    }
    restore();
    return result;
  } catch (error) {
    restore();
    return { error: error instanceof Error ? error.message : "The screen could not be captured." };
  }
}

function registerIpc(): void {
  ipcMain.handle(IPC.storeLoad, (event, key: unknown) => {
    if (!fromDashboard(event) || !isStoreKey(key)) return null;
    return loadValue(key);
  });

  ipcMain.handle(IPC.storeSave, (event, key: unknown, value: unknown) => {
    if (!fromDashboard(event) || !isStoreKey(key)) return false;
    // settings: an object. account: an object, or null to sign out. The rest: arrays.
    if (key === "settings" && (!value || typeof value !== "object" || Array.isArray(value))) return false;
    if (key === "account" && value !== null && (typeof value !== "object" || Array.isArray(value))) return false;
    if (key !== "settings" && key !== "account" && !Array.isArray(value)) return false;
    saveValue(key, value);
    return true;
  });

  ipcMain.handle(IPC.windowSetAlwaysOnTop, (event, on: unknown) => {
    if (!fromDashboard(event) || !mainWindow) return false;
    mainWindow.setAlwaysOnTop(on === true);
    return true;
  });

  ipcMain.handle(IPC.configure, (event, config: unknown) => {
    if (!fromDashboard(event) || !config || typeof config !== "object") return null;
    return applyConfig(config as DesktopConfig);
  });

  ipcMain.handle(IPC.overlayToggle, (event) => {
    if (!fromDashboard(event)) return null;
    overlay.toggle();
    return overlay.current().status;
  });

  ipcMain.on(IPC.overlayPublish, (event, state: unknown) => {
    if (!fromDashboard(event) || !state || typeof state !== "object") return;
    overlay.publish(state as OverlayState);
  });

  ipcMain.handle(IPC.screenSources, async (event) => {
    if (!fromDashboard(event)) return [];
    const ours = [mainWindow, overlay.window].filter((win): win is BrowserWindow => win !== null);
    return listSources(ours).catch(() => []);
  });

  ipcMain.handle(IPC.screenCapture, async (event, sourceId: unknown) => {
    if (!fromDashboard(event)) return { error: "Not allowed." };
    if (sourceId !== null && (typeof sourceId !== "string" || !/^(screen|window):[\w:-]+$/.test(sourceId))) {
      return { error: "Unknown capture source." };
    }
    return captureWithoutSwiftCue(sourceId);
  });

  ipcMain.handle(IPC.updatesCheck, async (event) => {
    if (!fromDashboard(event)) return null;
    await updates.check();
    return updates.current();
  });

  ipcMain.on(IPC.updatesInstall, (event) => {
    if (fromDashboard(event)) updates.install();
  });

  ipcMain.on(IPC.screenCaptureDone, (event) => {
    if (fromDashboard(event)) restoreProtection?.();
  });

  ipcMain.handle(IPC.overlayReady, (event) => {
    if (!fromOverlay(event)) return null;
    return overlay.current();
  });

  ipcMain.on(IPC.overlayMessage, (event, message: unknown) => {
    if (!fromOverlay(event) || !message || typeof message !== "object") return;
    const m = message as OverlayMessage;
    if (m.type === "command" && APP_COMMANDS.includes(m.command)) sendCommand(m.command);
    else if (m.type === "hide") overlay.hide();
    else if (m.type === "clickThrough") overlay.setClickThrough(m.on === true);
    else if (m.type === "opacity") overlay.setOpacity(clampOpacity(m.value));
    else if (m.type === "dashboard" && mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function configureMedia(): void {
  const ses = session.defaultSession;
  const fromApp = (contents: Electron.WebContents | null, url: string) =>
    contents !== null && contents === mainWindow?.webContents && isOwnUrl(url);

  // Microphone and screen capture: SwiftCue's own dashboard window only.
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    const allowed = permission === "media" || permission === "display-capture";
    callback(allowed && fromApp(contents, details.requestingUrl));
  });
  ses.setPermissionCheckHandler((contents, permission, origin) => {
    return (permission === "media" || permission === "display-capture") && contents !== null && isOwnUrl(`${origin}/`);
  });

  // getDisplayMedia() from the app: answer with system audio (WASAPI loopback) and no picker.
  // The renderer stops the video track immediately; only the audio is used.
  ses.setDisplayMediaRequestHandler(
    (request, callback) => {
      if (!mainWindow || !isOwnUrl(`${request.securityOrigin}/`)) {
        callback({});
        return;
      }
      void desktopCapturer
        .getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } })
        .then((sources) => {
          const screen = sources[0];
          if (!screen) callback({});
          else callback({ video: screen, audio: "loopback" });
        })
        .catch(() => callback({}));
    },
    { useSystemPicker: false },
  );
}

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

if (firstInstance) app.whenReady().then(() => {
  serveRenderer();
  configureMedia();
  registerIpc();
  mainWindow = createMainWindow();
  // Shortcuts work before the dashboard finishes loading; it re-applies its settings once loaded.
  const settings = loadValue("settings") as { shortcuts?: unknown; overlayOpacity?: unknown } | null;
  overlay.setProtection(hideFromCapture);
  overlay.setOpacity(clampOpacity(settings?.overlayOpacity));
  registerShortcuts(readShortcuts(settings?.shortcuts), shortcutHandlers);
  // Tell the dashboard the update status once it has loaded, then keep it posted.
  mainWindow.webContents.on("did-finish-load", () => mainWindow?.webContents.send(IPC.updatesStatus, updates.current()));
  updates.start();
});

app.on("will-quit", () => unregisterShortcuts());

app.on("window-all-closed", () => {
  app.quit();
});
