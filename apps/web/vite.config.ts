import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { readFileSync } from "node:fs";

const version = (JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string }).version;

export default defineConfig({
  define: { __SWIFTCUE_VERSION__: JSON.stringify(version) },
  plugins: [react()],
  server: { port: Number(process.env.SWIFTCUE_WEB_PORT) || 5185, strictPort: true },
  worker: { format: "es" },
  // Loaded lazily (Whisper worker, document parsers). Declaring them stops the dev server
  // from discovering them mid-session and reloading the page.
  optimizeDeps: { include: ["@huggingface/transformers", "pdfjs-dist", "mammoth/mammoth.browser.js"] },
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
});
