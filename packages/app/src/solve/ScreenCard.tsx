import { CODE_LANGUAGES } from "@swiftcue/shared";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Markdown } from "../answer/Markdown";
import { usePlatform } from "../platform";
import type { AppSettings } from "../settings/model";
import { AlertIcon, CloseIcon, ResetIcon, ScanIcon, StopIcon } from "../ui/icons";
import type { Region } from "./image";
import type { Solver } from "./useSolver";

/** The screen solver: capture a coding problem, get a solution with complexity and edge cases. */
export function ScreenCard({
  solver,
  settings,
  onSettings,
  onOpenSettings,
  serverModel = null,
}: {
  solver: Solver;
  settings: AppSettings;
  onSettings: (partial: Partial<AppSettings>) => void;
  onOpenSettings: () => void;
  serverModel?: string | null;
}) {
  const platform = usePlatform();
  const { state, shot } = solver;
  const [selecting, setSelecting] = useState(false);
  const [, rerender] = useState(0);
  const direct = platform.screen.mode === "direct";
  const busy = ["capturing", "reading", "waiting", "thinking", "streaming"].includes(state.status);
  const shortcut = platform.overlay ? settings.shortcuts.capture : "";
  const modelLabel = state.model || serverModel || "OpenAI";

  return (
    <section className={`card solve ${state.status}`} aria-label="Screen solver" data-testid="solve-card">
      <header className="card-head">
        <ScanIcon />
        Screen solver
        <span className="tag">{modelLabel}</span>
        <span className="spacer" />
        <span className="faint answer-meta" data-testid="solve-status">
          {state.status === "capturing" ? "Capturing…" : null}
          {state.status === "reading" ? "Reading the screen on this device…" : null}
          {state.status === "waiting" ? "Solving…" : null}
          {state.status === "thinking" ? "Thinking…" : null}
          {(state.status === "streaming" || state.status === "done") && state.ttftMs !== null ? (
            <span>First words in {(state.ttftMs / 1000).toFixed(1)} s</span>
          ) : null}
        </span>
        {busy ? (
          <button type="button" className="btn sm ghost" onClick={() => solver.controller.stop()} title="Stop this solution">
            <StopIcon />
            Stop
          </button>
        ) : state.status !== "idle" ? (
          <button type="button" className="btn sm ghost" onClick={solver.clear} title="Clear the solution">
            <ResetIcon />
            Clear
          </button>
        ) : null}
      </header>

      <div className="solve-controls">
        {direct ? (
          <select
            className="input"
            aria-label="Capture source"
            value={solver.sourceId ?? ""}
            onFocus={() => void solver.refreshSources()}
            onPointerDown={() => void solver.refreshSources()}
            onChange={(event) => solver.setSourceId(event.target.value || null)}
          >
            <option value="">Screen under the mouse</option>
            {solver.sources.map((source) => (
              <option key={source.id} value={source.id}>
                {source.kind === "window" ? `Window: ${source.name}` : source.name}
              </option>
            ))}
          </select>
        ) : platform.screen.sharing() ? (
          <button
            type="button"
            className="btn sm"
            onClick={() => {
              platform.screen.stopSharing();
              rerender((n) => n + 1);
            }}
          >
            Stop sharing
          </button>
        ) : null}
        <select
          className="input lang"
          aria-label="Code language"
          value={settings.codeLanguage}
          onChange={(event) => onSettings({ codeLanguage: event.target.value })}
        >
          <option value="auto">Language: match the problem</option>
          {CODE_LANGUAGES.map((language) => (
            <option key={language} value={language}>
              {language}
            </option>
          ))}
        </select>
        <input
          className="input note"
          aria-label="Note for the solver"
          placeholder="Optional note, such as “only part 2”"
          maxLength={500}
          value={solver.note}
          onChange={(event) => solver.setNote(event.target.value)}
        />
        <button
          type="button"
          className="btn primary"
          onClick={() => void solver.captureAndSolve()}
          disabled={state.status === "capturing"}
          data-testid="capture-solve"
        >
          <ScanIcon />
          Capture and solve
          {shortcut ? <kbd>{shortcut.replace(/\+/g, " ")}</kbd> : null}
        </button>
      </div>

      <div className="card-body answer-body">
        {state.status === "idle" ? (
          <p className="muted">
            {direct
              ? `Show the coding problem on screen, then press ${shortcut ? shortcut.replace(/\+/g, " ") : "Capture and solve"} from any app. SwiftCue's own windows are left out of the capture, and the text is read on this device: only the text is sent.`
              : "Share the screen, window or tab that shows the problem once; each capture takes a fresh picture. A browser can't hide this page from screen sharing, so in a call share only the meeting tab, not this one."}
          </p>
        ) : null}

        {shot && (state.image || selecting) ? (
          <div className="solve-preview">
            {selecting ? (
              <RegionPicker
                url={shot.dataUrl}
                onPick={(region) => {
                  setSelecting(false);
                  void solver.solveRegion(region);
                }}
                onCancel={() => setSelecting(false)}
              />
            ) : (
              <>
                <img src={state.image!.url} alt="What was read" data-testid="solve-image" />
                <div className="solve-preview-meta">
                  <span className="faint">
                    {state.image!.width} × {state.image!.height}
                  </span>
                  <button type="button" className="btn sm ghost" onClick={() => setSelecting(true)} disabled={busy}>
                    Solve a region
                  </button>
                </div>
              </>
            )}
          </div>
        ) : null}

        {state.status === "error" ? (
          <p className="notice error" data-testid="solve-error">
            <AlertIcon />
            <span className="grow">{state.error}</span>
            <button type="button" className="btn sm" onClick={onOpenSettings}>
              Settings
            </button>
          </p>
        ) : null}
        {state.screenText ? (
          <details className="solve-read" data-testid="solve-screen-text">
            <summary className="faint">Text read from the screen ({state.screenText.length.toLocaleString()} characters, sent to the server)</summary>
            <pre>{state.screenText}</pre>
          </details>
        ) : null}
        {state.status === "reading" || state.status === "waiting" || state.status === "thinking" ? (
          <div className="skeleton" aria-label="Solving">
            <i style={{ width: "88%" }} />
            <i style={{ width: "72%" }} />
            <i style={{ width: "80%" }} />
          </div>
        ) : null}
        {state.text ? (
          <div className="answer-text" data-testid="solve-text">
            <Markdown text={state.text} />
          </div>
        ) : null}
        {state.status === "done" && state.stopReason === "refusal" ? (
          <p className="notice warn">
            <AlertIcon />
            The model declined this screen. Try a tighter region, or add a note.
          </p>
        ) : null}
      </div>
    </section>
  );
}

/** Drag a rectangle over the capture to solve only that part. */
function RegionPicker({ url, onPick, onCancel }: { url: string; onPick: (region: Region) => void; onCancel: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [start, setStart] = useState<{ x: number; y: number } | null>(null);
  const [rect, setRect] = useState<Region | null>(null);

  const point = (event: ReactPointerEvent) => {
    const bounds = box.current!.getBoundingClientRect();
    return {
      x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
      y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
    };
  };

  return (
    <div className="region">
      <div
        ref={box}
        className="region-box"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          const p = point(event);
          setStart(p);
          setRect({ x: p.x, y: p.y, width: 0, height: 0 });
        }}
        onPointerMove={(event) => {
          if (!start) return;
          const p = point(event);
          setRect({ x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), width: Math.abs(p.x - start.x), height: Math.abs(p.y - start.y) });
        }}
        onPointerUp={() => setStart(null)}
      >
        <img src={url} alt="Drag over the part to solve" draggable={false} />
        {rect ? (
          <span
            className="region-rect"
            style={{ left: `${rect.x * 100}%`, top: `${rect.y * 100}%`, width: `${rect.width * 100}%`, height: `${rect.height * 100}%` }}
          />
        ) : null}
      </div>
      <div className="solve-preview-meta">
        <span className="faint">Drag over the part with the problem.</span>
        <button type="button" className="btn sm ghost" onClick={onCancel}>
          <CloseIcon />
          Cancel
        </button>
        <button
          type="button"
          className="btn sm primary"
          disabled={!rect || rect.width < 0.02 || rect.height < 0.02}
          onClick={() => rect && onPick(rect)}
        >
          <ScanIcon />
          Solve selection
        </button>
      </div>
    </div>
  );
}
