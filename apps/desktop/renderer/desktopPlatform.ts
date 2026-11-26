import type { Platform } from "@swiftcue/app";
import type { DesktopBridge } from "../src/shared/ipc";

declare global {
  interface Window {
    swiftcue?: DesktopBridge;
  }
}

export function desktopPlatform(): Platform {
  const bridge = window.swiftcue;
  if (!bridge) {
    throw new Error("The SwiftCue preload bridge is missing. Open this page through the desktop app.");
  }
  return {
    kind: "desktop",
    store: {
      load: (key) => bridge.storeLoad(key),
      save: async (key, value) => {
        await bridge.storeSave(key, value);
      },
    },
    window: {
      setAlwaysOnTop: async (on) => {
        await bridge.setAlwaysOnTop(on);
      },
    },
    // The main process answers getDisplayMedia() with WASAPI loopback: no picker.
    systemAudio: "loopback",
  };
}
