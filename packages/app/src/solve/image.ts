import { SOLVE_LIMITS, type CapturedImage, type ImageMediaType } from "@swiftcue/shared";

/** Part of a captured image, as fractions of its width and height. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What is sent to the model, plus a preview URL. */
export interface PreparedImage {
  mediaType: ImageMediaType;
  /** Base64, without the data: prefix. */
  data: string;
  width: number;
  height: number;
  url: string;
}

/**
 * Crops (optional) and scales a capture so its longest side is at most maxEdge.
 * PNG keeps code sharp; JPEG is the fallback when a PNG would be too large to send.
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
  const scale = Math.min(1, maxEdge / Math.max(sw, sh));
  const width = Math.max(1, Math.round(sw * scale));
  const height = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d")!;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);

  let mediaType: ImageMediaType = "image/png";
  let url = canvas.toDataURL(mediaType);
  if (url.length - url.indexOf(",") - 1 > SOLVE_LIMITS.imageChars) {
    mediaType = "image/jpeg";
    url = canvas.toDataURL(mediaType, 0.88);
  }
  return { mediaType, data: url.slice(url.indexOf(",") + 1), width, height, url };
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
