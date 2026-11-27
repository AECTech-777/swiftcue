import {
  acceleratorFromKey,
  acceleratorParts,
  DEFAULT_SHORTCUTS,
  isValidAccelerator,
  SHORTCUT_ACTIONS,
  type ShortcutAction,
  type ShortcutReport,
  type ShortcutResult,
} from "@swiftcue/shared";
import { useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { usePlatform } from "../platform";
import { AlertIcon, KeyboardIcon, LayersIcon, ResetIcon, ShieldIcon } from "../ui/icons";
import { Switch } from "../ui/Switch";
import type { AppSettings } from "./model";

const RESULT_TEXT: Record<ShortcutResult, string> = {
  ok: "Active",
  off: "Off",
  invalid: "Not valid",
  taken: "Used by another app",
  duplicate: "Used twice",
};

/** Overlay, capture protection and global shortcuts. Desktop only; the web app explains why. */
export function OverlaySettings({
  settings,
  onChange,
  report,
}: {
  settings: AppSettings;
  onChange: (partial: Partial<AppSettings>) => void;
  report: ShortcutReport | null;
}) {
  const platform = usePlatform();

  if (!platform.overlay) {
    return (
      <section className="card" aria-label="Overlay">
        <header className="card-head">
          <LayersIcon />
          Overlay
        </header>
        <div className="setting-row">
          <div className="label">
            <strong>Not available in a browser</strong>
            <span>
              The always-on-top overlay, global shortcuts and hiding from screen sharing are part of the Windows app. A web page can't hide
              from screen sharing: in a call, share only the meeting tab or one window, never this tab or the whole screen.
            </span>
          </div>
        </div>
      </section>
    );
  }

  const setShortcut = (action: ShortcutAction, value: string) => onChange({ shortcuts: { ...settings.shortcuts, [action]: value } });

  return (
    <>
      <section className="card" aria-label="Overlay">
        <header className="card-head">
          <LayersIcon />
          Overlay
        </header>
        <div className="setting-row">
          <div className="label">
            <strong>Overlay window</strong>
            <span>
              A small window that stays on top of your meeting or editor, with the cue, the AI answer and the screen solver. It opens without
              taking focus. Drag its top bar to move it.
            </span>
          </div>
          <div className="control">
            <button type="button" className="btn" onClick={() => void platform.overlay?.toggle()} data-testid="settings-overlay-toggle">
              <LayersIcon />
              Show or hide
            </button>
          </div>
        </div>
        <div className="setting-row">
          <div className="label">
            <strong>Opacity</strong>
            <span>{Math.round(settings.overlayOpacity * 100)}%. The overlay has the same slider.</span>
          </div>
          <div className="control">
            <input
              type="range"
              className="range"
              min={35}
              max={100}
              step={5}
              aria-label="Overlay opacity"
              value={Math.round(settings.overlayOpacity * 100)}
              onChange={(event) => onChange({ overlayOpacity: Number(event.target.value) / 100 })}
            />
          </div>
        </div>
        <div className="setting-row">
          <div className="label">
            <strong>
              <ShieldIcon width={14} height={14} style={{ verticalAlign: "-2px", marginRight: 6 }} />
              Hide SwiftCue from screen sharing
            </strong>
            <span>
              Windows leaves SwiftCue's windows out of screen sharing, recordings and screenshots, so a shared screen does not show your notes.
              Works on Windows 10 version 2004 and later. Capture tools that bypass Windows' capture rules can still see it.
            </span>
          </div>
          <div className="control">
            <Switch
              label="Hide SwiftCue from screen sharing"
              checked={settings.hideFromCapture}
              onChange={(hideFromCapture) => onChange({ hideFromCapture })}
            />
          </div>
        </div>
      </section>

      <section className="card" aria-label="Shortcuts">
        <header className="card-head">
          <KeyboardIcon />
          Global shortcuts
          <span className="spacer" />
          <button type="button" className="btn sm ghost" onClick={() => onChange({ shortcuts: DEFAULT_SHORTCUTS })}>
            <ResetIcon />
            Defaults
          </button>
        </header>
        {SHORTCUT_ACTIONS.map(({ action, label, hint }) => {
          const result = report?.[action] ?? null;
          return (
            <div className="setting-row" key={action} data-testid={`shortcut-${action}`}>
              <div className="label">
                <strong>{label}</strong>
                <span>{hint}</span>
              </div>
              <div className="control">
                {result ? (
                  <span className={`shortcut-state ${result}`} data-testid={`shortcut-state-${action}`}>
                    {result === "taken" || result === "invalid" || result === "duplicate" ? <AlertIcon /> : null}
                    {RESULT_TEXT[result]}
                  </span>
                ) : null}
                <ShortcutInput label={label} value={settings.shortcuts[action]} onChange={(value) => setShortcut(action, value)} />
              </div>
            </div>
          );
        })}
        <div className="setting-note">
          <p className="faint">Click a shortcut, then press the new keys. Backspace turns it off; Esc cancels. Each needs Ctrl, Alt or the Windows key.</p>
        </div>
      </section>
    </>
  );
}

function ShortcutInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [recording, setRecording] = useState(false);
  const [hint, setHint] = useState("");

  function onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (!recording) return;
    event.preventDefault();
    // Keep the app's own Ctrl shortcuts (Ctrl 1-4, Ctrl L) from firing while recording.
    event.stopPropagation();
    const plain = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
    if (event.key === "Escape") {
      setRecording(false);
      setHint("");
      return;
    }
    if (plain && (event.key === "Backspace" || event.key === "Delete")) {
      onChange("");
      setRecording(false);
      setHint("");
      return;
    }
    const accelerator = acceleratorFromKey(event);
    if (!accelerator) return; // only modifiers so far
    if (!isValidAccelerator(accelerator)) {
      setHint("Add Ctrl, Alt or the Windows key");
      return;
    }
    onChange(accelerator);
    setRecording(false);
    setHint("");
  }

  return (
    <button
      type="button"
      className={recording ? "shortcut-input recording" : "shortcut-input"}
      aria-label={`Shortcut: ${label}`}
      onClick={() => {
        setRecording(true);
        setHint("");
      }}
      onBlur={() => setRecording(false)}
      onKeyDown={onKeyDown}
    >
      {recording ? (
        <span className="faint">{hint || "Press keys…"}</span>
      ) : value ? (
        acceleratorParts(value).map((part) => <kbd key={part}>{part}</kbd>)
      ) : (
        <span className="faint">Off</span>
      )}
    </button>
  );
}
