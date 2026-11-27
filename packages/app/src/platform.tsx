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
}

export type StoreKey = "stories" | "routine" | "settings" | "documents";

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
