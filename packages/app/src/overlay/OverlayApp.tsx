import type { OverlayMessage, OverlayState, OverlayStatus } from "@swiftcue/shared";
import { useEffect, useState } from "react";
import { Markdown } from "../answer/Markdown";
import { AlertIcon, CloseIcon, CursorIcon, ExpandIcon, LiveIcon, LogoMark, ScanIcon, ShieldIcon, StopIcon } from "../ui/icons";

/** What the overlay window needs from its host. */
export interface OverlayBridge {
  ready(): Promise<{ state: OverlayState | null; status: OverlayStatus } | null>;
  onState(handler: (state: OverlayState) => void): () => void;
  onStatus(handler: (status: OverlayStatus) => void): () => void;
  send(message: OverlayMessage): void;
}

const keys = (accelerator: string) => accelerator.replace(/\+/g, " ");

/**
 * The overlay: a compact, always-on-top view of the live session.
 * It holds no session of its own. The dashboard window publishes what to show,
 * and every button here sends a command back to it.
 */
export function OverlayApp({ bridge }: { bridge: OverlayBridge }) {
  const [state, setState] = useState<OverlayState | null>(null);
  const [status, setStatus] = useState<OverlayStatus | null>(null);
  const [tab, setTab] = useState<"answer" | "solve">("answer");

  useEffect(() => {
    document.title = "SwiftCue overlay";
    document.body.classList.add("overlay-body");
    const offState = bridge.onState(setState);
    const offStatus = bridge.onStatus(setStatus);
    void bridge.ready().then((initial) => {
      if (!initial) return;
      if (initial.state) setState(initial.state);
      setStatus(initial.status);
    });
    return () => {
      offState();
      offStatus();
    };
  }, [bridge]);

  // Follow whichever result is newest: a new question shows the answer, a new capture the solution.
  const focus = state?.focus;
  const solveRun = state?.solve.run;
  useEffect(() => {
    if (focus) setTab(focus);
  }, [focus, solveRun]);

  const command = (c: Extract<OverlayMessage, { type: "command" }>["command"]) => bridge.send({ type: "command", command: c });
  const clickThrough = status?.clickThrough ?? false;

  if (!state) {
    return (
      <div className="overlay" data-testid="overlay">
        <header className="ov-head">
          <span className="ov-brand">
            <LogoMark />
          </span>
          <span className="faint">Waiting for SwiftCue…</span>
        </header>
      </div>
    );
  }

  const answerBusy = state.answer.status === "waiting" || state.answer.status === "streaming";
  const solveBusy = ["capturing", "waiting", "thinking", "streaming"].includes(state.solve.status);
  const showSolve = tab === "solve" && state.solve.run > 0;

  return (
    <div className={clickThrough ? "overlay click-through" : "overlay"} data-testid="overlay">
      <header className="ov-head">
        <span className="ov-brand" title="SwiftCue">
          <LogoMark />
        </span>
        <span className={`pill ${state.status.tone}`} data-testid="ov-status">
          <span className="dot" />
          {state.status.text}
        </span>
        <span className="spacer" />
        <div className="ov-actions">
          <button
            type="button"
            className={state.listening ? "ov-btn live" : "ov-btn"}
            onClick={() => command("listen")}
            title={`${state.listening ? "Stop" : "Start"} listening (${keys(state.shortcuts.listen) || "no shortcut"})`}
            aria-label={state.listening ? "Stop listening" : "Start listening"}
            data-testid="ov-listen"
          >
            {state.listening ? <StopIcon /> : <LiveIcon />}
          </button>
          <button
            type="button"
            className="ov-btn"
            onClick={() => command("capture")}
            title={`Capture the screen and solve (${keys(state.shortcuts.capture) || "no shortcut"})`}
            aria-label="Capture and solve"
            data-testid="ov-capture"
          >
            <ScanIcon />
          </button>
          <button
            type="button"
            className={clickThrough ? "ov-btn on" : "ov-btn"}
            onClick={() => bridge.send({ type: "clickThrough", on: !clickThrough })}
            title={`Click-through (${keys(state.shortcuts.clickThrough) || "no shortcut"})`}
            aria-label="Click-through"
            aria-pressed={clickThrough}
            data-testid="ov-click-through"
          >
            <CursorIcon />
          </button>
          <button type="button" className="ov-btn" onClick={() => bridge.send({ type: "dashboard" })} title="Open the SwiftCue window" aria-label="Open SwiftCue">
            <ExpandIcon />
          </button>
          <button
            type="button"
            className="ov-btn"
            onClick={() => bridge.send({ type: "hide" })}
            title={`Hide the overlay (${keys(state.shortcuts.toggleOverlay) || "no shortcut"})`}
            aria-label="Hide the overlay"
          >
            <CloseIcon />
          </button>
        </div>
      </header>

      {clickThrough ? (
        <div className="ov-banner" data-testid="ov-click-through-on">
          <CursorIcon />
          Clicks pass through. {state.shortcuts.clickThrough ? `Press ${keys(state.shortcuts.clickThrough)} to use the overlay again.` : "Set a shortcut in Settings to turn this off."}
        </div>
      ) : null}

      {state.question ? (
        <div className="ov-question" data-testid="ov-question">
          {state.question}
        </div>
      ) : null}

      {state.cue && !showSolve ? (
        <div className="ov-cue" data-testid="ov-cue">
          <span className="ov-label">{state.cue.label}</span>
          <span className="ov-claim">{state.cue.claim}</span>
          {state.cue.number ? <span className="ov-number">{state.cue.number}</span> : null}
          {state.cue.warning ? (
            <span className="ov-warning">
              <AlertIcon />
              {state.cue.warning}
            </span>
          ) : null}
        </div>
      ) : null}

      <nav className="ov-tabs" aria-label="Result">
        <button type="button" className={tab === "answer" ? "on" : ""} onClick={() => setTab("answer")}>
          AI answer
          {answerBusy ? <span className="ov-dot" /> : null}
        </button>
        <button type="button" className={tab === "solve" ? "on" : ""} onClick={() => setTab("solve")} data-testid="ov-tab-solve">
          Screen solver
          {solveBusy ? <span className="ov-dot" /> : null}
        </button>
      </nav>

      <div className="ov-body" data-testid="ov-body">
        {tab === "answer" ? (
          state.answer.error ? (
            <p className="ov-error">{state.answer.error}</p>
          ) : state.answer.text ? (
            <div className="answer-text" data-testid="ov-answer">
              <Markdown text={state.answer.text} />
            </div>
          ) : (
            <p className="faint">
              {!state.aiEnabled
                ? "AI answers are off. Turn them on in SwiftCue's Settings."
                : answerBusy
                  ? "Writing the answer…"
                  : state.listening
                    ? "Listening. The answer appears here when the interviewer asks a question."
                    : `Not listening. Press ${keys(state.shortcuts.listen) || "the play button"} to start.`}
            </p>
          )
        ) : state.solve.error ? (
          <p className="ov-error" data-testid="ov-solve-error">
            {state.solve.error}
          </p>
        ) : state.solve.text ? (
          <div className="answer-text" data-testid="ov-solve">
            <Markdown text={state.solve.text} />
          </div>
        ) : (
          <p className="faint">
            {state.solve.status === "capturing"
              ? "Capturing the screen…"
              : state.solve.status === "waiting"
                ? "Reading the screen…"
                : state.solve.status === "thinking"
                  ? "Thinking…"
                  : `Show a coding problem on screen and press ${keys(state.shortcuts.capture) || "the capture button"}.`}
          </p>
        )}
      </div>

      <footer className="ov-foot">
        <span className={status?.protected ? "ov-protect on" : "ov-protect"} title="Whether screen sharing and recording can see SwiftCue" data-testid="ov-protected">
          <ShieldIcon />
          {status?.protected ? "Hidden from screen capture" : "Visible to screen capture"}
        </span>
        <label className="ov-opacity" title="Overlay opacity">
          <input
            type="range"
            min={35}
            max={100}
            step={5}
            aria-label="Overlay opacity"
            value={Math.round((status?.opacity ?? 0.95) * 100)}
            onChange={(event) => bridge.send({ type: "opacity", value: Number(event.target.value) / 100 })}
          />
        </label>
        {solveBusy || answerBusy ? (
          <button type="button" className="ov-btn" onClick={() => command("stop")} title="Stop" aria-label="Stop">
            <StopIcon />
          </button>
        ) : null}
      </footer>
    </div>
  );
}
