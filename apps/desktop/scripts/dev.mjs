// Development: Vite serves the renderer with hot reload, esbuild watches main and
// preload, and Electron restarts whenever main or preload is rebuilt.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { watch } from "./esbuild.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const electronBinary = createRequire(import.meta.url)("electron");

const server = await createServer({ configFile: fileURLToPath(new URL("../vite.config.ts", import.meta.url)) });
await server.listen();
const devUrl = server.resolvedUrls?.local[0];
if (!devUrl) throw new Error("Vite did not report a local URL.");

let electron = null;
let restarting = false;
let debounce = null;

function launch() {
  electron = spawn(electronBinary, ["."], {
    cwd: root,
    stdio: "inherit",
    env: { ...process.env, SWIFTCUE_DEV_URL: devUrl },
  });
  electron.on("exit", () => {
    if (restarting) return;
    void shutdown();
  });
}

function restart() {
  if (!electron) return launch();
  restarting = true;
  electron.once("exit", () => {
    restarting = false;
    launch();
  });
  electron.kill();
}

let started = false;
const dispose = await watch(() => {
  // Main and preload finish separately. Wait for both before (re)starting.
  clearTimeout(debounce);
  debounce = setTimeout(() => {
    if (!started) {
      started = true;
      launch();
    } else {
      console.log("[dev] main or preload changed, restarting Electron");
      restart();
    }
  }, 150);
});

async function shutdown() {
  await dispose();
  await server.close();
  process.exit(0);
}

process.on("SIGINT", () => {
  electron?.kill();
  void shutdown();
});
