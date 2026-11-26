import { app, BrowserWindow, desktopCapturer, ipcMain, net, protocol, session, shell, type IpcMainInvokeEvent } from "electron";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { IPC, isStoreKey } from "../shared/ipc";
import { loadValue, saveValue } from "./store";

/** Set by scripts/dev.mjs. Unset in a packaged build. */
const DEV_URL = process.env.SWIFTCUE_DEV_URL;
/** The packaged UI is served from app://swiftcue/: a secure, standard origin (Cache API, CORS, CSP 'self'). */
const APP_ORIGIN = "app://swiftcue";
const RENDERER_DIR = path.join(__dirname, "../renderer");

// Keep the 0.1 data folder (%APPDATA%\SwiftCue) whatever the package is named.
// SWIFTCUE_USER_DATA points automated runs at a throwaway folder instead.
app.setPath("userData", process.env.SWIFTCUE_USER_DATA || path.join(app.getPath("appData"), "SwiftCue"));

// Test hook, unpackaged builds only: play a WAV file as the microphone.
if (!app.isPackaged && process.env.SWIFTCUE_FAKE_MIC) {
  app.commandLine.appendSwitch("use-fake-device-for-media-stream");
  app.commandLine.appendSwitch("use-fake-ui-for-media-stream");
  app.commandLine.appendSwitch("use-file-for-fake-audio-capture", process.env.SWIFTCUE_FAKE_MIC);
}

protocol.registerSchemesAsPrivileged([
  { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

let mainWindow: BrowserWindow | null = null;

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
  const settings = loadValue("settings") as { alwaysOnTop?: unknown } | null;
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 980,
    minHeight: 640,
    backgroundColor: "#0c0d10",
    title: "SwiftCue",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.setAlwaysOnTop(settings?.alwaysOnTop === true);

  // The window only ever shows SwiftCue. Links open in the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (!isOwnUrl(url)) event.preventDefault();
  });

  void win.loadURL(DEV_URL ?? `${APP_ORIGIN}/index.html`);

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null;
  });
  return win;
}

function isOwnUrl(url: string): boolean {
  if (DEV_URL) return url.startsWith(DEV_URL);
  return url.startsWith(`${APP_ORIGIN}/`);
}

/** Only the SwiftCue window may call into the main process. */
function trusted(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url ?? "";
  return mainWindow !== null && event.sender === mainWindow.webContents && isOwnUrl(url);
}

function registerIpc(): void {
  ipcMain.handle(IPC.storeLoad, (event, key: unknown) => {
    if (!trusted(event) || !isStoreKey(key)) return null;
    return loadValue(key);
  });

  ipcMain.handle(IPC.storeSave, (event, key: unknown, value: unknown) => {
    if (!trusted(event) || !isStoreKey(key)) return false;
    if (key !== "settings" && !Array.isArray(value)) return false;
    if (key === "settings" && (!value || typeof value !== "object")) return false;
    saveValue(key, value);
    return true;
  });

  ipcMain.handle(IPC.windowSetAlwaysOnTop, (event, on: unknown) => {
    if (!trusted(event) || !mainWindow) return false;
    mainWindow.setAlwaysOnTop(on === true);
    return true;
  });
}

function configureMedia(): void {
  const ses = session.defaultSession;
  const fromApp = (contents: Electron.WebContents | null, url: string) =>
    contents !== null && contents === mainWindow?.webContents && isOwnUrl(url);

  // Microphone and screen capture: SwiftCue's own window only.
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

app.whenReady().then(() => {
  serveRenderer();
  configureMedia();
  registerIpc();
  mainWindow = createMainWindow();
});

app.on("window-all-closed", () => {
  app.quit();
});
