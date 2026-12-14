// Ships Tesseract's English model with the app at a fixed path, tesseract/eng.traineddata.gz,
// next to index.html. Tesseract's worker loads it from there (langPath), so OCR never reaches a CDN.
// A fixed name is needed: the worker builds the file name itself, so a hashed asset URL can't be used.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Plugin } from "vite";

export const TESSERACT_DATA_PATH = "tesseract/eng.traineddata.gz";

export function tesseractData(): Plugin {
  const file = createRequire(import.meta.url).resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz");
  return {
    name: "swiftcue-tesseract-data",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.split("?")[0]?.endsWith(`/${TESSERACT_DATA_PATH}`)) return next();
        res.setHeader("Content-Type", "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: TESSERACT_DATA_PATH, source: readFileSync(file) });
    },
  };
}
