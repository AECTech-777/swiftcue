import { builtInServerUrl, localStorageStore, shareScreenCapture, type Platform } from "@swiftcue/app";

/** Set at build time from apps/web/package.json (vite.config.ts). */
declare const __SWIFTCUE_VERSION__: string;
/** The built-in SwiftCue server, from SWIFTCUE_SERVER_URL at build time (vite.config.ts). */
declare const __SWIFTCUE_SERVER_URL__: string;

/**
 * The browser host. Documents and history stay in this browser's storage.
 * System audio comes from a tab the user shares (with "Share tab audio" on).
 * Screen capture for the solver comes from a screen, window or tab the user shares.
 * There is no overlay: a web page can't stay on top or hide from screen sharing.
 */
export function webPlatform(): Platform {
  return {
    kind: "web",
    store: localStorageStore(),
    window: null,
    systemAudio: "share",
    screen: shareScreenCapture(),
    overlay: null,
    version: __SWIFTCUE_VERSION__,
    serverUrl: builtInServerUrl(__SWIFTCUE_SERVER_URL__),
    updates: null,
  };
}
