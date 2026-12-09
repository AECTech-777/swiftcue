import type {
  AppCommand,
  CapturedImage,
  CaptureSource,
  DesktopConfig,
  OverlayState,
  OverlayStatus,
  ShortcutReport,
} from "@swiftcue/shared";
import { createContext, useContext, type ReactNode } from "react";

/**
 * Everything the shared app needs from the host it runs in.
 *
 * The desktop app (Electron) and the web app each provide one implementation.
 * UI code asks for a capability and renders a fallback when it is null.
 * It never checks which host it is in.
 */
export interface Platform {
  kind: "desktop" | "web";
  store: KeyValueStore;
  /** Window controls. Null when the host has no native window (the web app). */
  window: WindowControls | null;
  /**
   * How system audio (the interviewer in a call) is captured.
   * "loopback": the host captures all system audio without a picker (desktop).
   * "share": the user picks a tab or screen and ticks "share audio" (browser).
   */
  systemAudio: "loopback" | "share";
  /** Screen capture for the screen solver. */
  screen: ScreenCapture;
  /** The always-on-top overlay and global shortcuts. Null when the host has none (the web app). */
  overlay: OverlayHost | null;
  /** The app's version, e.g. "0.5.0". */
  version: string;
  /** The SwiftCue server this build ships with (SWIFTCUE_SERVER_URL at build time). */
  serverUrl: string;
  /** Self-updating. Null when the host updates some other way (the web app deploys new builds). */
  updates: UpdateHost | null;
}

export interface UpdateStatus {
  state: "idle" | "checking" | "none" | "available" | "downloading" | "ready" | "error" | "unsupported";
  /** The new version, once one is found. */
  version: string | null;
  /** Download progress, 0..1. */
  progress: number | null;
  /** Error text, or why this build can't update itself. */
  detail: string;
}

export interface UpdateHost {
  onStatus(handler: (status: UpdateStatus) => void): () => void;
  check(): Promise<void>;
  /** Restarts into the downloaded update. */
  install(): void;
}

export interface ScreenCapture {
  /**
   * "direct": the host captures any screen or window without asking (desktop).
   * "share": the user shares a screen, window or tab once; frames come from that share (browser).
   */
  mode: "direct" | "share";
  /** Direct mode: screens and windows to choose from. */
  listSources(): Promise<CaptureSource[]>;
  /** One frame. sourceId null: the screen under the mouse (direct) or the current share (share). */
  capture(sourceId: string | null): Promise<CapturedImage>;
  /** Share mode: whether a share is open, and closing it. */
  sharing(): boolean;
  stopSharing(): void;
}

export interface OverlayHost {
  /** Sends what the overlay shows. Called whenever the session changes. */
  publish(state: OverlayState): void;
  /** Commands from the overlay and the global shortcuts. Returns the unsubscribe function. */
  onCommand(handler: (command: AppCommand) => void): () => void;
  onStatus(handler: (status: OverlayStatus) => void): () => void;
  /** Applies shortcuts, capture protection and opacity. Reports each shortcut. */
  configure(config: DesktopConfig): Promise<ShortcutReport | null>;
  toggle(): Promise<OverlayStatus | null>;
}

export type StoreKey = "stories" | "routine" | "settings" | "documents" | "sessions" | "account";

export interface KeyValueStore {
  /** Returns the saved value, or null when nothing is saved. Callers validate the shape. */
  load(key: StoreKey): Promise<unknown>;
  save(key: StoreKey, value: unknown): Promise<void>;
}

export interface WindowControls {
  setAlwaysOnTop(on: boolean): Promise<void>;
}

const PlatformContext = createContext<Platform | null>(null);

export function PlatformProvider({ platform, children }: { platform: Platform; children: ReactNode }) {
  return <PlatformContext.Provider value={platform}>{children}</PlatformContext.Provider>;
}

export function usePlatform(): Platform {
  const platform = useContext(PlatformContext);
  if (!platform) throw new Error("usePlatform() needs a <PlatformProvider> above it.");
  return platform;
}

/** A browser store. The web app uses it, and so do tests. */
export function localStorageStore(prefix = "swiftcue"): KeyValueStore {
  const keyFor = (key: StoreKey) => `${prefix}.${key}.v1`;
  return {
    async load(key) {
      try {
        const raw = localStorage.getItem(keyFor(key));
        return raw === null ? null : (JSON.parse(raw) as unknown);
      } catch {
        return null;
      }
    },
    async save(key, value) {
      try {
        localStorage.setItem(keyFor(key), JSON.stringify(value));
      } catch {
        // Storage can be full or blocked. The session keeps working in memory.
      }
    },
  };
}
