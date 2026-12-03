import type {
  AppCommand,
  CapturedImage,
  CaptureSource,
  DesktopConfig,
  OverlayMessage,
  OverlayState,
  OverlayStatus,
  ShortcutReport,
} from "@swiftcue/shared";

/**
 * The one contract between the Electron main process, the preload script,
 * and the renderers. Add a channel here first, then implement it on both sides.
 *
 * Two windows use it:
 * - the dashboard (the main window), which runs the session;
 * - the overlay, a thin view of the session that sends commands back.
 * The main process checks which window each call comes from.
 */
export const IPC = {
  // Dashboard -> main
  storeLoad: "store:load",
  storeSave: "store:save",
  windowSetAlwaysOnTop: "window:set-always-on-top",
  configure: "desktop:configure",
  overlayToggle: "overlay:toggle",
  overlayPublish: "overlay:publish",
  screenSources: "screen:sources",
  screenCapture: "screen:capture",
  screenCaptureDone: "screen:capture-done",
  updatesCheck: "updates:check",
  updatesInstall: "updates:install",
  // Main -> dashboard
  appCommand: "app:command",
  updatesStatus: "updates:status",
  // Main -> both windows
  overlayStatus: "overlay:status",
  // Overlay <-> main
  overlayReady: "overlay:ready",
  overlayMessage: "overlay:message",
  overlayState: "overlay:state",
} as const;

export const STORE_KEYS = ["stories", "routine", "settings", "documents", "sessions", "account"] as const;
export type DesktopStoreKey = (typeof STORE_KEYS)[number];

export function isStoreKey(value: unknown): value is DesktopStoreKey {
  return typeof value === "string" && (STORE_KEYS as readonly string[]).includes(value);
}

/** Mirrors the app's UpdateStatus (packages/app/src/platform.tsx). */
export interface UpdateStatus {
  state: "idle" | "checking" | "none" | "available" | "downloading" | "ready" | "error" | "unsupported";
  version: string | null;
  progress: number | null;
  detail: string;
}

/** A frame; or a source to take one frame from by video stream (then call captureDone); or an error. */
export type CaptureResult = CapturedImage | { streamId: string } | { error: string };

/** What the preload script exposes as `window.swiftcue`. Each window uses its own part. */
export interface DesktopBridge {
  // Dashboard
  storeLoad(key: DesktopStoreKey): Promise<unknown>;
  storeSave(key: DesktopStoreKey, value: unknown): Promise<boolean>;
  setAlwaysOnTop(on: boolean): Promise<boolean>;
  configure(config: DesktopConfig): Promise<ShortcutReport | null>;
  toggleOverlay(): Promise<OverlayStatus | null>;
  publishOverlay(state: OverlayState): void;
  onCommand(handler: (command: AppCommand) => void): () => void;
  onOverlayStatus(handler: (status: OverlayStatus) => void): () => void;
  listSources(): Promise<CaptureSource[]>;
  captureScreen(sourceId: string | null): Promise<CaptureResult>;
  /** After a stream capture: SwiftCue's windows may show in captures again. */
  captureDone(): void;
  onUpdateStatus(handler: (status: UpdateStatus) => void): () => void;
  checkForUpdates(): Promise<UpdateStatus | null>;
  installUpdate(): void;
  // Overlay
  overlayReady(): Promise<{ state: OverlayState | null; status: OverlayStatus } | null>;
  onOverlayState(handler: (state: OverlayState) => void): () => void;
  sendOverlay(message: OverlayMessage): void;
}
