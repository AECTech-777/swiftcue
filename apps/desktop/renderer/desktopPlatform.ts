import { builtInServerUrl, grabFrame, type OverlayBridge, type Platform } from "@swiftcue/app";
import type { DesktopBridge } from "../src/shared/ipc";

declare global {
  interface Window {
    swiftcue?: DesktopBridge;
  }
}

/** Set at build time from apps/desktop/package.json (vite.config.ts). */
declare const __SWIFTCUE_VERSION__: string;
/** The built-in SwiftCue server, from SWIFTCUE_SERVER_URL at build time (vite.config.ts). */
declare const __SWIFTCUE_SERVER_URL__: string;

function bridge(): DesktopBridge {
  const value = window.swiftcue;
  if (!value) throw new Error("The SwiftCue preload bridge is missing. Open this page through the desktop app.");
  return value;
}

export function desktopPlatform(): Platform {
  const b = bridge();
  return {
    kind: "desktop",
    store: {
      load: (key) => b.storeLoad(key),
      save: async (key, value) => {
        await b.storeSave(key, value);
      },
    },
    window: {
      setAlwaysOnTop: async (on) => {
        await b.setAlwaysOnTop(on);
      },
    },
    // The main process answers getDisplayMedia() with WASAPI loopback: no picker.
    systemAudio: "loopback",
    // The main process captures any screen or window directly, leaving SwiftCue's windows out.
    screen: {
      mode: "direct",
      listSources: () => b.listSources(),
      capture: async (sourceId) => {
        const result = await b.captureScreen(sourceId);
        if ("error" in result) throw new Error(result.error);
        if ("dataUrl" in result) return result;
        // No thumbnail on this machine (remote desktop, virtual display): one frame from a video stream.
        let stream: MediaStream | null = null;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { mandatory: { chromeMediaSource: "desktop", chromeMediaSourceId: result.streamId, maxWidth: 7680, maxHeight: 4320 } },
          } as unknown as MediaStreamConstraints);
          return await grabFrame(stream);
        } catch (error) {
          throw new Error(error instanceof Error && error.message ? `The screen could not be captured: ${error.message}` : "The screen could not be captured.");
        } finally {
          stream?.getTracks().forEach((track) => track.stop());
          b.captureDone();
        }
      },
      sharing: () => false,
      stopSharing: () => undefined,
    },
    version: __SWIFTCUE_VERSION__,
    serverUrl: builtInServerUrl(__SWIFTCUE_SERVER_URL__),
    updates: {
      onStatus: (handler) => b.onUpdateStatus(handler),
      check: async () => {
        await b.checkForUpdates();
      },
      install: () => b.installUpdate(),
    },
    overlay: {
      publish: (state) => b.publishOverlay(state),
      onCommand: (handler) => b.onCommand(handler),
      onStatus: (handler) => b.onOverlayStatus(handler),
      configure: (config) => b.configure(config),
      toggle: () => b.toggleOverlay(),
    },
  };
}

export function overlayBridge(): OverlayBridge {
  const b = bridge();
  return {
    ready: () => b.overlayReady(),
    onState: (handler) => b.onOverlayState(handler),
    onStatus: (handler) => b.onOverlayStatus(handler),
    send: (message) => b.sendOverlay(message),
  };
}
