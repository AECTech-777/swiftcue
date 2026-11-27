/**
 * The one contract between the Electron main process, the preload script,
 * and the renderer. Add a channel here first, then implement it on both sides.
 */
export const IPC = {
  storeLoad: "store:load",
  storeSave: "store:save",
  windowSetAlwaysOnTop: "window:set-always-on-top",
} as const;

export const STORE_KEYS = ["stories", "routine", "settings", "documents"] as const;
export type DesktopStoreKey = (typeof STORE_KEYS)[number];

export function isStoreKey(value: unknown): value is DesktopStoreKey {
  return typeof value === "string" && (STORE_KEYS as readonly string[]).includes(value);
}

/** What the preload script exposes as `window.swiftcue`. */
export interface DesktopBridge {
  storeLoad(key: DesktopStoreKey): Promise<unknown>;
  storeSave(key: DesktopStoreKey, value: unknown): Promise<boolean>;
  setAlwaysOnTop(on: boolean): Promise<boolean>;
}
