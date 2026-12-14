import { SOLVE_LIMITS, type CapturedImage } from "@swiftcue/shared";

/** Part of a captured image, as fractions of its width and height. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the text reader reads, plus a preview URL. The image itself never leaves the device. */
export interface PreparedImage {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  url: string;
}

/**
 * Crops (optional) and scales a capture for OCR. Screen text is small, so it is enlarged up to
 * twice; the longest side stays at most maxEdge so reading stays quick.
 */
export async function prepareImage(captured: CapturedImage, region: Region | null = null, maxEdge = SOLVE_LIMITS.maxImageEdge): Promise<PreparedImage> {
  const image = await loadImage(captured.dataUrl);
  const fullW = image.naturalWidth;
  const fullH = image.naturalHeight;
  const r = region ? clampRegion(region) : { x: 0, y: 0, width: 1, height: 1 };
  const sx = Math.round(r.x * fullW);
  const sy = Math.round(r.y * fullH);
  const sw = Math.max(1, Math.round(r.width * fullW));
  const sh = Math.max(1, Math.round(r.height * fullH));
  const scale = Math.min(2, maxEdge / Math.max(sw, sh));
  const width = Math.max(1, Math.round(sw * scale));
  const height = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);

  return { canvas, width, height, url: canvas.toDataURL("image/jpeg", 0.85) };
}

export function clampRegion(region: Region): Region {
  const x = clamp01(region.x);
  const y = clamp01(region.y);
  return { x, y, width: Math.max(0.01, Math.min(1 - x, region.width)), height: Math.max(0.01, Math.min(1 - y, region.height)) };
}

const clamp01 = (n: number) => Math.min(0.99, Math.max(0, Number.isFinite(n) ? n : 0));

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The captured picture could not be read."));
    image.src = url;
  });
}
