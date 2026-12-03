import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { readFileSync } from "node:fs";

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/**
 * Production only: dev needs Vite's inline hot-reload script, which this policy would block.
 * - wasm-unsafe-eval: local Whisper runs on WebAssembly.
 * - connect-src https:/wss:: the user's SwiftCue server, Deepgram, and Hugging Face model downloads.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self' https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*",
].join("; ");

function contentSecurityPolicy(): Plugin {
  return {
    name: "swiftcue-csp",
    apply: "build",
    transformIndexHtml: () => [
      { tag: "meta", attrs: { "http-equiv": "Content-Security-Policy", content: CSP }, injectTo: "head-prepend" },
    ],
  };
}

// Renderer only. Main and preload are bundled by esbuild (scripts/esbuild.mjs).
const version = (JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string }).version;

export default defineConfig({
  define: { __SWIFTCUE_VERSION__: JSON.stringify(version) },
  root: here("./renderer"),
  base: "./",
  plugins: [react(), contentSecurityPolicy()],
  server: { port: Number(process.env.SWIFTCUE_DEV_PORT) || 5184, strictPort: true },
  worker: { format: "es" },
  // Loaded lazily (Whisper worker, document parsers). Declaring them stops the dev server
  // from discovering them mid-session and reloading the page.
  optimizeDeps: { include: ["@huggingface/transformers", "pdfjs-dist", "mammoth/mammoth.browser.js"] },
  build: {
    outDir: here("./out/renderer"),
    emptyOutDir: true,
    target: "chrome130",
  },
});
