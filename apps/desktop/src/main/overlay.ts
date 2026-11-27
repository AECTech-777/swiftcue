import { app, BrowserWindow, screen, type Rectangle } from "electron";
import fs from "node:fs";
import path from "node:path";
import { clampOpacity, type OverlayState, type OverlayStatus } from "@swiftcue/shared";

const DEFAULT_SIZE = { width: 420, height: 560 };
const MARGIN = 24;

/**
 * The overlay: a small frameless window that stays on top of the interview app.
 * It shows the session the dashboard runs, and sends commands back.
 * - Shown without taking focus, so typing stays in the meeting or the editor.
 * - Click-through lets clicks pass to the app underneath.
 * - Content protection keeps it out of screen capture and screen sharing.
 */
export class Overlay {
  private win: BrowserWindow | null = null;
  private lastState: OverlayState | null = null;
  private status: OverlayStatus = { visible: false, clickThrough: false, opacity: 0.95, protected: false };
  private hideFromCapture = true;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly options: {
      url: string;
      preload: string;
      isOwnUrl: (url: string) => boolean;
      onStatus: (status: OverlayStatus) => void;
    },
  ) {}

  get webContents() {
    return this.win && !this.win.isDestroyed() ? this.win.webContents : null;
  }

  get window() {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  current() {
    return { state: this.lastState, status: { ...this.status } };
  }

  publish(state: OverlayState) {
    this.lastState = state;
    this.webContents?.send("overlay:state", state);
  }

  toggle() {
    if (this.window?.isVisible()) this.hide();
    else this.show();
  }

  show() {
    const win = this.ensure();
    if (!win.isVisible()) win.showInactive();
    this.report();
  }

  hide() {
    this.window?.hide();
    this.report();
  }

  setClickThrough(on: boolean) {
    this.status.clickThrough = on;
    // forward: the page still sees the mouse move, so hover styles keep working.
    this.window?.setIgnoreMouseEvents(on, { forward: true });
    this.report();
  }

  setOpacity(value: number) {
    this.status.opacity = clampOpacity(value);
    this.window?.setOpacity(this.status.opacity);
    this.report();
  }

  setProtection(on: boolean) {
    this.hideFromCapture = on;
    this.window?.setContentProtection(on);
    this.report();
  }

  destroy() {
    this.saveBounds();
    this.window?.destroy();
    this.win = null;
  }

  private ensure(): BrowserWindow {
    if (this.window) return this.window;
    const bounds = this.loadBounds();
    const win = new BrowserWindow({
      ...bounds,
      minWidth: 320,
      minHeight: 220,
      frame: false,
      show: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      backgroundColor: "#0c0d10",
      title: "SwiftCue overlay",
      webPreferences: {
        preload: this.options.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    // Above full-screen apps and the taskbar.
    win.setAlwaysOnTop(true, "screen-saver");
    win.setContentProtection(this.hideFromCapture);
    win.setOpacity(this.status.opacity);
    if (this.status.clickThrough) win.setIgnoreMouseEvents(true, { forward: true });

    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event, url) => {
      if (!this.options.isOwnUrl(url)) event.preventDefault();
    });
    win.on("show", () => this.report());
    win.on("hide", () => this.report());
    win.on("moved", () => this.queueSave());
    win.on("resized", () => this.queueSave());
    win.on("closed", () => {
      if (this.win === win) this.win = null;
      this.report();
    });
    void win.loadURL(this.options.url);
    this.win = win;
    return win;
  }

  private report() {
    const win = this.window;
    this.status = {
      ...this.status,
      visible: Boolean(win?.isVisible()),
      protected: win ? win.isContentProtected() : this.hideFromCapture,
    };
    this.options.onStatus({ ...this.status });
  }

  // ----- Remember where the user put it -----

  private file() {
    return path.join(app.getPath("userData"), "overlay-window.json");
  }

  private loadBounds(): Rectangle {
    try {
      const saved = JSON.parse(fs.readFileSync(this.file(), "utf8")) as Rectangle;
      const onScreen = screen.getAllDisplays().some(({ workArea: a }) =>
        saved.x < a.x + a.width - 80 && saved.x + saved.width > a.x + 80 && saved.y >= a.y - 10 && saved.y < a.y + a.height - 60,
      );
      if (onScreen && saved.width >= 320 && saved.height >= 220) return saved;
    } catch {
      // first run, or a damaged file
    }
    const area = screen.getPrimaryDisplay().workArea;
    return {
      ...DEFAULT_SIZE,
      x: area.x + area.width - DEFAULT_SIZE.width - MARGIN,
      y: area.y + MARGIN,
    };
  }

  private queueSave() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveBounds(), 500);
  }

  private saveBounds() {
    const win = this.window;
    if (!win) return;
    try {
      fs.writeFileSync(this.file(), JSON.stringify(win.getBounds()));
    } catch {
      // not worth failing over
    }
  }
}
