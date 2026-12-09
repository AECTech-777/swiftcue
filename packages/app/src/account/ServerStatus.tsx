import { useEffect, useRef, useState } from "react";
import { ResetIcon } from "../ui/icons";
import type { ServerStatus } from "./useServerStatus";

export type ServerTone = "ok" | "warn" | "error" | "checking";

export interface ServerSummary {
  tone: ServerTone;
  title: string;
  detail: string;
}

/** What the server status means for the user, in a few words. Null in local mode. */
export function describeServer(status: ServerStatus, options: { aiEnabled: boolean; signInNeeded: boolean }): ServerSummary | null {
  if (status.state === "off") return null;
  if (status.state === "checking") return { tone: "checking", title: "Connecting…", detail: "Checking the SwiftCue server." };
  if (status.state === "offline") {
    return { tone: "error", title: "Server offline", detail: "Can't reach the SwiftCue server. Retrying…" };
  }
  const { health } = status;
  const off = [
    health.stt ? "" : "Transcription is off on the server",
    options.aiEnabled && !health.ai ? "AI answers are off on the server" : "",
  ].filter(Boolean);
  if (off.length) return { tone: "warn", title: "Server online", detail: `${off.join(". ")}.` };
  if (options.signInNeeded) return { tone: "warn", title: "Server online", detail: "Sign in under Settings → Account." };
  return { tone: "ok", title: "Server online", detail: options.aiEnabled ? "Transcription and AI answers are ready." : "Transcription is ready." };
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
      setNotice({ id: ++id.current, tone: "error", text: "Can't reach the SwiftCue server. Cloud transcription and AI answers are paused. Retrying…" });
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
