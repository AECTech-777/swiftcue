// On-device OCR: Tesseract (WebAssembly) in a worker. Its code, the WebAssembly core and the
// English model are bundled with the app, so nothing is fetched from a CDN and no image leaves
// the device. Only the text it reads is ever sent anywhere.
import { createWorker, PSM, type Worker } from "tesseract.js";
import coreUrl from "tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url";
import workerUrl from "tesseract.js/dist/worker.min.js?url";

export type OcrImage = HTMLCanvasElement | OffscreenCanvas | Blob;

export interface OcrProgress {
  /** 0..1 while reading, null while the engine starts. */
  progress: number | null;
  detail: string;
}

/** Idle this long and the worker (and its ~40 MB of memory) is released. */
const IDLE_MS = 5 * 60_000;

let worker: Promise<Worker> | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let listener: ((progress: OcrProgress) => void) | null = null;

function absolute(url: string): string {
  return new URL(url, self.location.href).href;
}

async function start(): Promise<Worker> {
  return createWorker("eng", 1 /* LSTM only */, {
    workerPath: absolute(workerUrl),
    corePath: absolute(coreUrl),
    // The English model is served next to index.html (packages/app/vite/tesseractData.ts).
    // Passing the model's bytes in memory instead fails in tesseract.js 7: initialize() uses
    // the bytes as the language name.
    langPath: absolute("tesseract"),
    // A classic worker from our own origin: no blob: worker, no CDN.
    workerBlobURL: false,
    // The model is bundled; there is nothing to cache.
    cacheMethod: "none",
    logger: (message) => {
      if (message.status === "recognizing text") listener?.({ progress: message.progress, detail: "Reading text" });
    },
  });
}

function getWorker(): Promise<Worker> {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  if (!worker) {
    worker = start();
    worker.catch(() => {
      worker = null;
    });
  }
  return worker;
}

function scheduleIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const current = worker;
    worker = null;
    void current?.then((w) => w.terminate()).catch(() => undefined);
  }, IDLE_MS);
}

/**
 * Reads the text in an image on this device. One image at a time; later calls wait their turn.
 * layout "page": a document. "screen": a screenshot of code or a problem, where runs of spaces
 * are kept so indentation survives better.
 */
export function recognizeText(image: OcrImage, layout: "page" | "screen", onProgress?: (progress: OcrProgress) => void): Promise<string> {
  const job = queue.then(async () => {
    listener = onProgress ?? null;
    onProgress?.({ progress: null, detail: "Starting the text reader" });
    try {
      const w = await getWorker();
      await w.setParameters({
        tessedit_pageseg_mode: PSM.AUTO,
        preserve_interword_spaces: layout === "screen" ? "1" : "0",
      });
      const result = await w.recognize(image);
      return result.data.text ?? "";
    } catch (error) {
      throw new Error(`The text could not be read from the image. ${error instanceof Error ? error.message : ""}`.trim());
    } finally {
      listener = null;
      scheduleIdle();
    }
  });
  queue = job.catch(() => undefined);
  return job;
}
