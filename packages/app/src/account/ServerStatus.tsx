import { useEffect, useRef, useState } from "react";
import { ResetIcon } from "../ui/icons";
import type { ServerStatus } from "./useServerStatus";

export type ServerTone = "ok" | "warn" | "error" | "checking";

export interface ServerSummary {
  tone: ServerTone;
  title: string;
  detail: string;
}

/** What the server status means for the user, in a few words. Null before the first check. */
export function describeServer(status: ServerStatus, options: { aiEnabled: boolean; signInNeeded: boolean }): ServerSummary | null {
  if (status.state === "off") return null;
  if (status.state === "checking") return { tone: "checking", title: "Connecting…", detail: "Checking the SwiftCue server." };
  if (status.state === "offline") {
    return { tone: "error", title: "Server offline", detail: "Can't reach the SwiftCue server. Retrying…" };
  }
  const { health } = status;
  if (options.aiEnabled && !health.ai) return { tone: "warn", title: "Server online", detail: "AI answers are off on the server (no OpenAI key)." };
  if (options.signInNeeded) return { tone: "warn", title: "Server online", detail: "Sign in under Settings → Account." };
  return { tone: "ok", title: "Server online", detail: options.aiEnabled ? "AI answers are ready." : "AI answers are off in Settings." };
}

/** The sidebar line: a coloured dot, the state, and Retry while the server can't be reached. */
export function ServerIndicator({ summary, onRetry }: { summary: ServerSummary | null; onRetry: () => void }) {
  if (!summary) return null;
  return (
    <div className="server-status" data-tone={summary.tone} role="status" data-testid="server-status" title={summary.detail}>
      <span className="server-dot" aria-hidden="true" />
      <span className="grow">
        <strong>{summary.title}</strong>
        <span>{summary.detail}</span>
      </span>
      {summary.tone === "error" ? (
        <button type="button" className="btn ghost small" onClick={onRetry}>
          <ResetIcon width={14} height={14} />
          Retry
        </button>
      ) : null}
    </div>
  );
}

export interface Notice {
  id: number;
  tone: "ok" | "error";
  text: string;
}

/**
 * Short in-app notices when the connection changes: lost, or back again. A quiet start (the server
 * answers the first time) shows nothing. These stay inside SwiftCue's window, which is hidden from
 * screen sharing; Windows notifications would not be, so none are used.
 */
export function useServerNotices(status: ServerStatus): [Notice | null, () => void] {
  const [notice, setNotice] = useState<Notice | null>(null);
  const previous = useRef<ServerStatus["state"]>("off");
  const id = useRef(0);

  useEffect(() => {
    const before = previous.current;
    const now = status.state;
    if (now === "checking") return; // keep the last settled state
    previous.current = now;
    if (now === "offline" && before !== "offline") {
      setNotice({ id: ++id.current, tone: "error", text: "Can't reach the SwiftCue server. AI answers are paused; transcription continues on this device. Retrying…" });
    } else if (now === "online" && before === "offline") {
      setNotice({ id: ++id.current, tone: "ok", text: "Connected to the SwiftCue server again." });
    } else if (now === "off") {
      setNotice(null);
    }
  }, [status]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice((current) => (current?.id === notice.id ? null : current)), notice.tone === "ok" ? 5000 : 10000);
    return () => clearTimeout(timer);
  }, [notice]);

  return [notice, () => setNotice(null)];
}

export function NoticeToast({ notice, onClose }: { notice: Notice | null; onClose: () => void }) {
  if (!notice) return null;
  return (
    <div className="toast" data-tone={notice.tone} role="status" aria-live="polite" data-testid="server-notice">
      <span className="server-dot" aria-hidden="true" />
      <span className="grow">{notice.text}</span>
      <button type="button" className="toast-close" aria-label="Dismiss" onClick={onClose}>
        ×
      </button>
    </div>
  );
}
