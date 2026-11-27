import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  server: { port: Number(process.env.SWIFTCUE_WEB_PORT) || 5185, strictPort: true },
  worker: { format: "es" },
  // Loaded lazily (Whisper worker, document parsers). Declaring them stops the dev server
  // from discovering them mid-session and reloading the page.
  optimizeDeps: { include: ["@huggingface/transformers", "pdfjs-dist", "mammoth/mammoth.browser.js"] },
  build: { outDir: "dist", emptyOutDir: true, target: "es2022" },
});
