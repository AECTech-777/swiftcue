import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { readFileSync } from "node:fs";
import { tesseractData } from "../../packages/app/vite/tesseractData";

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

/**
 * The SwiftCue server this build ships with. Set SWIFTCUE_SERVER_URL when building the installer,
 * e.g. https://swiftcue.example.com; without it, builds use a server on this computer.
 */
const serverUrl = (process.env.SWIFTCUE_SERVER_URL || "http://localhost:8787").trim().replace(/\/+$/, "");
if (!/^https?:\/\/[^/\s]+$/.test(serverUrl)) throw new Error(`SWIFTCUE_SERVER_URL must be an http(s) address with no path, got "${serverUrl}".`);
/** Plain http is only allowed for this computer, and for the built-in server when it uses http. */
const builtInHttp = serverUrl.startsWith("http://") ? ` ${serverUrl}` : "";

/**
 * Production only: dev needs Vite's inline hot-reload script, which this policy would block.
 * - wasm-unsafe-eval: Whisper (speech-to-text) and Tesseract (OCR) run on WebAssembly, on this device.
 * - connect-src https:: the user's SwiftCue server, and the one-time Whisper model download from Hugging Face.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  `connect-src 'self' https: http://localhost:* http://127.0.0.1:*${builtInHttp}`,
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
  define: { __SWIFTCUE_VERSION__: JSON.stringify(version), __SWIFTCUE_SERVER_URL__: JSON.stringify(serverUrl) },
  root: here("./renderer"),
  base: "./",
  plugins: [react(), contentSecurityPolicy(), tesseractData()],
  server: { port: Number(process.env.SWIFTCUE_DEV_PORT) || 5184, strictPort: true },
  worker: { format: "es" },
  // Loaded lazily (Whisper worker, document parsers). Declaring them stops the dev server
  // from discovering them mid-session and reloading the page.
  optimizeDeps: { include: ["@huggingface/transformers", "pdfjs-dist", "mammoth/mammoth.browser.js", "tesseract.js"] },
  build: {
    outDir: here("./out/renderer"),
    emptyOutDir: true,
    target: "chrome130",
  },
});
