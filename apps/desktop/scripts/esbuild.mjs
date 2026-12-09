// Bundles the Electron main process and preload script to CommonJS.
// Used by `npm run build` (once) and scripts/dev.mjs (watch).
import { build, context } from "esbuild";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

/** @type {import("esbuild").BuildOptions} */
const shared = {
  absWorkingDir: root,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "cjs",
  sourcemap: true,
  external: ["electron"],
  // The built-in SwiftCue server (see vite.config.ts), for crash reports before the window opens.
  define: { __SWIFTCUE_SERVER_URL__: JSON.stringify((process.env.SWIFTCUE_SERVER_URL || "http://localhost:8787").trim().replace(/\/+$/, "")) },
  logLevel: "info",
};

export const targets = [
  { ...shared, entryPoints: ["src/main/index.ts"], outfile: "out/main/index.cjs" },
  // Sandboxed preloads can only require("electron"), so it is bundled into one file.
  { ...shared, entryPoints: ["src/preload/index.ts"], outfile: "out/preload/index.cjs" },
];

export async function buildOnce() {
  await Promise.all(targets.map((options) => build(options)));
}

/** Rebuilds on change and calls onRebuilt after each successful build. */
export async function watch(onRebuilt) {
  const plugin = {
    name: "notify",
    setup(builder) {
      builder.onEnd((result) => {
        if (result.errors.length === 0) onRebuilt();
      });
    },
  };
  const contexts = await Promise.all(
    targets.map((options) => context({ ...options, plugins: [plugin] })),
  );
  await Promise.all(contexts.map((ctx) => ctx.watch()));
  return () => Promise.all(contexts.map((ctx) => ctx.dispose()));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await buildOnce();
}
