import { desktopCapturer, screen, type BrowserWindow } from "electron";
import type { CapturedImage, CaptureSource } from "@swiftcue/shared";

/** Screens and windows the user can capture. SwiftCue's own windows are left out. */
export async function listSources(own: BrowserWindow[]): Promise<CaptureSource[]> {
  const ownIds = new Set(own.map((win) => win.getMediaSourceId()));
  const sources = await desktopCapturer.getSources({ types: ["screen", "window"], thumbnailSize: { width: 0, height: 0 } });
  const screens = sources.filter((s) => s.id.startsWith("screen:"));
  return sources
    .filter((s) => !ownIds.has(s.id) && s.name.trim())
    .map((s) => ({
      id: s.id,
      kind: s.id.startsWith("screen:") ? ("screen" as const) : ("window" as const),
      name: s.id.startsWith("screen:") && screens.length > 1 ? `Screen ${screens.indexOf(s) + 1}` : s.id.startsWith("screen:") ? "Entire screen" : s.name,
    }));
}

/**
 * Captures one frame at full resolution.
 * - null: the screen under the mouse pointer (what the global shortcut uses).
 * - "screen:…": that screen. "window:…": that window, even when it is behind others.
 *
 * Some machines (remote desktop sessions, virtual displays) return empty thumbnails while the
 * video capture path still works. Then the source id is returned, and the renderer takes one
 * frame from a short-lived video stream of it instead.
 */
export async function captureSource(sourceId: string | null): Promise<CapturedImage | { streamId: string }> {
  const displays = screen.getAllDisplays();
  const largest = displays.reduce((best, d) => (d.size.width * d.scaleFactor > best.width ? { width: d.size.width * d.scaleFactor, height: d.size.height * d.scaleFactor } : best), { width: 0, height: 0 });

  if (sourceId === null || sourceId.startsWith("screen:")) {
    const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: largest });
    let source = sourceId ? sources.find((s) => s.id === sourceId) : undefined;
    if (!source) {
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      source = sources.find((s) => s.display_id === String(display.id)) ?? sources[0];
    }
    if (!source) throw new Error("No screen is available to capture. The screen may be locked, or a remote desktop session disconnected.");
    return source.thumbnail.isEmpty() ? { streamId: source.id } : toImage(source.thumbnail);
  }

  const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: largest });
  const source = sources.find((s) => s.id === sourceId);
  if (!source) throw new Error("That window is no longer open. Choose another one.");
  return source.thumbnail.isEmpty() ? { streamId: source.id } : toImage(source.thumbnail);
}

function toImage(image: Electron.NativeImage): CapturedImage {
  const { width, height } = image.getSize();
  return { dataUrl: image.toDataURL(), width, height };
}
