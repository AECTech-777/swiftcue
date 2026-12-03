import type { ErrorReport } from "@swiftcue/shared";

interface ReporterConfig {
  enabled: boolean;
  serverUrl: string;
  source: ErrorReport["source"];
  version: string;
}

/** At most this many reports per app run, so a loop of errors can't flood the server. */
const MAX_REPORTS = 10;

/**
 * Sends uncaught JavaScript errors to the SwiftCue server, only when the user turned on
 * crash reports. The report holds the error and stack, the app version and the platform:
 * no transcript, stories, documents or answers.
 */
export function installErrorReporter(config: () => ReporterConfig): () => void {
  let sent = 0;
  const seen = new Set<string>();

  const send = (message: string, stack: string) => {
    const c = config();
    if (!c.enabled || !message || sent >= MAX_REPORTS) return;
    const key = `${message}\n${stack.split("\n")[1] ?? ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    sent += 1;
    const report: ErrorReport = {
      message: message.slice(0, 1000),
      stack: stack.slice(0, 8000),
      source: c.source,
      version: c.version,
      platform: navigator.userAgent.includes("Windows") ? "win32" : navigator.platform || "unknown",
    };
    void fetch(`${c.serverUrl.replace(/\/+$/, "")}/v1/errors`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      keepalive: true,
    }).catch(() => undefined);
  };

  const onError = (event: ErrorEvent) => send(event.message || String(event.error), event.error instanceof Error ? (event.error.stack ?? "") : "");
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason as unknown;
    if (reason instanceof DOMException && reason.name === "AbortError") return; // cancelled requests are normal
    send(reason instanceof Error ? reason.message : String(reason), reason instanceof Error ? (reason.stack ?? "") : "");
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}
