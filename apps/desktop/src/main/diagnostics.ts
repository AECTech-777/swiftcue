import { app, crashReporter } from "electron";

/**
 * Crash reports go to the user's own SwiftCue server, and only after they turn them on.
 * Native crashes (main, renderer, GPU) are written locally by Crashpad either way; they are
 * uploaded only while uploads are allowed. Main-process JavaScript errors are posted as JSON.
 */
let reporting = { enabled: false, serverUrl: "" };
let started = false;
let sent = 0;

/** Call once, before the app is ready. The upload address is fixed until the next launch. */
export function startCrashReporter(enabled: boolean, serverUrl: string) {
  reporting = { enabled, serverUrl };
  if (!/^https?:\/\//.test(serverUrl)) return;
  crashReporter.start({
    submitURL: `${serverUrl.replace(/\/+$/, "")}/v1/crash`,
    productName: "SwiftCue",
    uploadToServer: enabled,
    compress: true,
    ignoreSystemCrashHandler: true,
    globalExtra: { _version: app.getVersion() },
  });
  started = true;
}

export function setCrashReports(enabled: boolean, serverUrl: string) {
  reporting = { enabled, serverUrl };
  if (started) crashReporter.setUploadToServer(enabled);
}

function reportMainError(error: unknown) {
  if (!reporting.enabled || sent >= 10 || !/^https?:\/\//.test(reporting.serverUrl)) return;
  sent += 1;
  const err = error instanceof Error ? error : new Error(String(error));
  void fetch(`${reporting.serverUrl.replace(/\/+$/, "")}/v1/errors`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: err.message, stack: err.stack ?? "", source: "main", version: app.getVersion(), platform: `${process.platform} ${process.getSystemVersion()}` }),
  }).catch(() => undefined);
}

/** Logs main-process errors (and reports them when allowed) instead of crashing silently. */
export function watchMainErrors() {
  process.on("uncaughtException", (error) => {
    console.error("Uncaught error in the main process:", error);
    reportMainError(error);
  });
  process.on("unhandledRejection", (reason) => {
    console.error("Unhandled rejection in the main process:", reason);
    reportMainError(reason);
  });
}
