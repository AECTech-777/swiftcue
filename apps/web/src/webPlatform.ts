import { localStorageStore, type Platform } from "@swiftcue/app";

/**
 * The browser host. Stories stay in this browser's storage.
 * System audio comes from a tab the user shares (with "Share tab audio" on).
 */
export function webPlatform(): Platform {
  return {
    kind: "web",
    store: localStorageStore(),
    window: null,
    systemAudio: "share",
  };
}
