import { app } from "electron";
import fs from "node:fs";
import path from "node:path";
import electronUpdater, { type AppUpdater } from "electron-updater";
import type { UpdateStatus } from "../shared/ipc";

const CHECK_EVERY_MS = 6 * 3600 * 1000;

/**
 * Self-updating through electron-updater. The installed (NSIS) build checks GitHub Releases
 * at start-up and every six hours, downloads in the background, and installs on restart.
 * The portable build can't replace itself, so it says so instead.
 * Test hook (unpackaged only): SWIFTCUE_UPDATE_URL points at a local "generic" update feed.
 */
export class Updates {
  private status: UpdateStatus = { state: "idle", version: null, progress: null, detail: "" };
  private updater: AppUpdater | null = null;

  constructor(private readonly onStatus: (status: UpdateStatus) => void) {}

  start() {
    const testFeed = !app.isPackaged ? process.env.SWIFTCUE_UPDATE_URL : undefined;
    if (process.env.PORTABLE_EXECUTABLE_DIR) {
      return this.set({ state: "unsupported", detail: "The portable SwiftCue can't update itself. Install SwiftCue with the installer to get automatic updates." });
    }
    if (!app.isPackaged && !testFeed) {
      return this.set({ state: "unsupported", detail: "Development builds don't update themselves." });
    }
    const updater = electronUpdater.autoUpdater;
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = true;
    updater.logger = null;
    if (testFeed) {
      // Unpackaged runs read the feed from a dev-app-update.yml; write one for the test feed.
      const config = path.join(app.getPath("userData"), "dev-app-update.yml");
      fs.writeFileSync(config, `provider: generic\nurl: ${testFeed}\nupdaterCacheDirName: swiftcue-updater-test\n`);
      updater.updateConfigPath = config;
      updater.forceDevUpdateConfig = true;
    }
    updater.on("checking-for-update", () => this.set({ state: "checking", detail: "" }));
    updater.on("update-not-available", () => this.set({ state: "none", version: null, progress: null, detail: "" }));
    updater.on("update-available", (info) => this.set({ state: "available", version: info.version, progress: 0, detail: "" }));
    updater.on("download-progress", (progress) => this.set({ state: "downloading", progress: progress.percent / 100 }));
    updater.on("update-downloaded", (info) => this.set({ state: "ready", version: info.version, progress: 1, detail: "" }));
    updater.on("error", (error) => {
      console.error("Update check failed:", error);
      // Offline, or no release published yet: not something the user needs to act on.
      this.set({ state: "error", detail: "Couldn't check for updates right now. SwiftCue will try again later." });
    });
    this.updater = updater;
    setTimeout(() => void this.check(), testFeed ? 500 : 15_000);
    setInterval(() => void this.check(), CHECK_EVERY_MS).unref();
  }

  current(): UpdateStatus {
    return { ...this.status };
  }

  async check() {
    if (!this.updater || this.status.state === "downloading" || this.status.state === "ready") return;
    try {
      await this.updater.checkForUpdates();
    } catch {
      // Reported through the "error" event.
    }
  }

  install() {
    if (this.status.state === "ready") this.updater?.quitAndInstall(false, true);
  }

  private set(partial: Partial<UpdateStatus>) {
    this.status = { ...this.status, ...partial };
    this.onStatus({ ...this.status });
  }
}
