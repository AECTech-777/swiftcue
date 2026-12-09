import { isLocalServer, normalizeServerUrl } from "@swiftcue/shared";
import { useEffect, useState } from "react";
import type { ServerSummary } from "../account/ServerStatus";
import { usePlatform } from "../platform";
import { AlertIcon, ChevronIcon, ResetIcon, ServerIcon } from "../ui/icons";
import type { AppSettings } from "./model";

/**
 * Settings most people never need, collapsed by default. Today: the SwiftCue server address.
 * SwiftCue uses the server built into this version; only people who run their own server change it.
 */
export function AdvancedSettings({
  settings,
  onChange,
  serverSummary,
  onServerCheck,
}: {
  settings: AppSettings;
  onChange: (partial: Partial<AppSettings>) => void;
  serverSummary: ServerSummary | null;
  onServerCheck?: () => void;
}) {
  const platform = usePlatform();
  const builtIn = platform.serverUrl;
  const [open, setOpen] = useState(settings.serverUrlCustom);
  const [draft, setDraft] = useState(settings.serverUrl);
  const [error, setError] = useState("");

  useEffect(() => setDraft(settings.serverUrl), [settings.serverUrl]);

  function save() {
    const url = normalizeServerUrl(draft);
    if (!url) {
      setError("Enter an address that starts with https:// (or http:// for a server on this computer).");
      return;
    }
    // The desktop app only talks plain http to this computer and to the built-in server.
    if (url.startsWith("http://") && !isLocalServer(url) && url !== builtIn) {
      setError("A server on another computer needs an https:// address.");
      return;
    }
    setError("");
    onChange({ serverUrl: url, serverUrlCustom: url !== builtIn });
  }

  function useBuiltIn() {
    setError("");
    setDraft(builtIn);
    onChange({ serverUrl: builtIn, serverUrlCustom: false });
  }

  const dirty = normalizeServerUrl(draft) !== settings.serverUrl;

  return (
    <section className="card" aria-label="Advanced">
      <header className="card-head">
        <button type="button" className="advanced-toggle card-head-button" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="advanced-toggle">
          <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ServerIcon />
            Advanced
          </span>
          <ChevronIcon className="chev" />
        </button>
      </header>
      {open ? (
        <>
          <div className="setting-row">
            <div className="label">
              <strong>SwiftCue server</strong>
              <span>
                {settings.serverUrlCustom
                  ? "You're using your own server. Sign-in and usage belong to that server."
                  : "Built into this version of SwiftCue. Change it only if you run your own SwiftCue server."}
              </span>
            </div>
            <div className="control">
              <input
                className="input"
                aria-label="Server address"
                value={draft}
                spellCheck={false}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") save();
                }}
              />
              <button type="button" className="btn" onClick={save} disabled={!dirty}>
                Save
              </button>
            </div>
          </div>
          <div className="setting-note">
            {error ? (
              <p className="notice error" data-testid="server-address-error">
                <AlertIcon />
                {error}
              </p>
            ) : null}
            <p className="faint" data-testid="server-address-note">
              {serverSummary ? `${serverSummary.title}: ${serverSummary.detail} ` : "The server is used in Cloud mode. "}
              {settings.serverUrlCustom ? `Built-in server: ${builtIn}.` : null}
            </p>
            <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
              {settings.serverUrlCustom ? (
                <button type="button" className="btn" onClick={useBuiltIn} data-testid="use-built-in-server">
                  <ResetIcon />
                  Use the built-in server
                </button>
              ) : null}
              {serverSummary && onServerCheck ? (
                <button type="button" className="btn ghost" onClick={onServerCheck}>
                  Check now
                </button>
              ) : null}
            </div>
          </div>
        </>
      ) : null}
    </section>
  );
}
