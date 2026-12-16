import { detectQuestion, isCommonQuestion, isFollowUp, LocalPipeline, summarizeCoaching, type Snapshot, type Speaker } from "@swiftcue/engine";
import type { AppCommand, OverlayState, OverlayStatus } from "@swiftcue/shared";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { AnswerCard } from "../answer/AnswerCard";
import type { AnswerState } from "../answer/controller";
import { useAnswers } from "../answer/useAnswers";
import type { Channel } from "../audio/channel";
import type { ContextDocument } from "../documents/model";
import type { SessionRecord } from "../history/model";
import { useSessionRecorder } from "../history/useSessionRecorder";
import { usePlatform } from "../platform";
import type { AppSettings } from "../settings/model";
import type { SolveState } from "../solve/controller";
import { ScreenCard } from "../solve/ScreenCard";
import { useSolver } from "../solve/useSolver";
import type { TranscriptEvent } from "../transcribe/types";
import { AlertIcon, ChipIcon, LayersIcon, LiveIcon, MicIcon, ResetIcon, ReturnIcon, SpeakerIcon, StopIcon } from "../ui/icons";
import { formatSessionTime } from "../account/time";
import { useAudioSession, type AudioSessionState } from "./useAudioSession";
import { secondsLeft, useSessionClock, type SessionClock } from "./useSessionClock";

interface Line {
  id: string;
  speaker: Speaker;
  text: string;
  at: number;
}

const MAX_LINES = 200;

export function LiveSession({
  hidden,
  documents,
  settings,
  serverModel = null,
  onListening,
  onOpenSettings,
  onSettings,
  onSessionSave,
}: {
  hidden: boolean;
  documents: ContextDocument[];
  settings: AppSettings;
  /** The OpenAI model the server reported. */
  serverModel?: string | null;
  onListening: (on: boolean) => void;
  onOpenSettings: () => void;
  onSettings: (partial: Partial<AppSettings>) => void;
  onSessionSave: (session: SessionRecord) => void;
}) {
  const platform = usePlatform();
  const recorder = useSessionRecorder(onSessionSave);
  const pipeline = useRef(new LocalPipeline());
  const [snap, setSnap] = useState<Snapshot>(pipeline.current.snapshot());
  const [lines, setLines] = useState<Line[]>([]);
  const [partials, setPartials] = useState<Partial<Record<Speaker, string>>>({});
  const [draft, setDraft] = useState("");
  const askRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const linesRef = useRef<Line[]>([]);
  linesRef.current = lines;

  const answers = useAnswers({
    settings,
    documents,
    // Context for follow-ups: what was said before this question. The question itself is
    // added to the transcript in the same event, so it is not in this render's lines yet.
    recent: () => linesRef.current.slice(-11).map((line) => ({ speaker: line.speaker, text: line.text })),
  });

  function onTranscript(event: TranscriptEvent) {
    const speaker = speakerFor(event.channel, pipeline.current.snapshot(), event.text);
    const now = performance.now();
    if (event.final) {
      const next = pipeline.current.pushFinal(speaker, event.text, now, event.speechMs ?? null);
      setSnap(next);
      setPartials((current) => ({ ...current, [speaker]: undefined }));
      addLine(speaker, event.text);
      if (speaker === "candidate" && next.speech) {
        recorder.delivery({ words: next.speech.words, speechMs: event.speechMs ?? null, flags: next.speech.flags });
      }
    } else {
      setSnap(pipeline.current.pushPartial(speaker, event.text, now));
      setPartials((current) => ({ ...current, [speaker]: event.text }));
    }
    if (speaker === "interviewer") answers.controller.heard(event.text, event.final);
  }

  const { state, start, stop } = useAudioSession(settings, onTranscript);
  const active = state.phase !== "idle" && state.phase !== "error";
  // Plans are measured in live-session time: the clock runs on the server while listening.
  const sessionClock = useSessionClock(active, settings.serverUrl, settings.aiEnabled);
  const solver = useSolver(settings);
  const [overlayStatus, setOverlayStatus] = useState<OverlayStatus | null>(null);

  // Which result is newest: a new question focuses the answer, a new capture the solution.
  const focus = useRef<{ value: "answer" | "solve"; question: string; run: number }>({ value: "answer", question: "", run: 0 });
  if (answers.state.question !== focus.current.question) {
    focus.current.question = answers.state.question;
    if (answers.state.question) focus.current.value = "answer";
  }
  if (solver.state.run !== focus.current.run) {
    focus.current.run = solver.state.run;
    focus.current.value = "solve";
  }

  // Global shortcuts and overlay buttons arrive here as commands.
  const onCommand = useRef<(command: AppCommand) => void>(() => undefined);
  onCommand.current = (command) => {
    if (command === "listen") void toggle();
    else if (command === "capture") void solver.captureAndSolve();
    else if (command === "clear") clear();
    else if (command === "stop") {
      answers.controller.stop();
      solver.controller.stop();
    } else if (command === "regenerate") answers.controller.regenerate();
  };
  useEffect(() => platform.overlay?.onCommand((command) => onCommand.current(command)), [platform.overlay]);
  useEffect(() => platform.overlay?.onStatus(setOverlayStatus), [platform.overlay]);

  // Publish what the overlay shows, at most every 40 ms while text streams.
  const publishTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextOverlay = useRef<OverlayState | null>(null);
  useEffect(() => {
    const host = platform.overlay;
    if (!host) return;
    nextOverlay.current = overlayStateOf(state, snap, answers.state, solver.state, settings, focus.current.value);
    if (publishTimer.current) return;
    publishTimer.current = setTimeout(() => {
      publishTimer.current = null;
      if (nextOverlay.current) host.publish(nextOverlay.current);
    }, 40);
  });
  useEffect(
    () => () => {
      if (publishTimer.current) clearTimeout(publishTimer.current);
    },
    [],
  );

  useEffect(() => {
    onListening(active);
  }, [active, onListening]);

  useEffect(() => {
    if (active && snap.state === "idle") setSnap(pipeline.current.markListening());
  }, [active, snap.state]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [lines, partials]);

  useEffect(() => {
    if (hidden) return;
    const onKey = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "l") {
        event.preventDefault();
        void toggle();
      } else if (key === "k") {
        event.preventDefault();
        askRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function addLine(speaker: Speaker, text: string) {
    setLines((current) => [...current.slice(-(MAX_LINES - 1)), { id: crypto.randomUUID(), speaker, text, at: Date.now() }]);
    recorder.line(speaker, text);
  }

  // History: each settled question, each finished AI answer, each solution.
  const { question: recordQuestion, answer: recordAnswer, solve: recordSolve } = recorder;
  const heard = snap.question;
  useEffect(() => {
    if (!heard || snap.early) return;
    recordQuestion(heard.text, heard.kind);
  }, [heard, snap.early, recordQuestion]);
  const answerState = answers.state;
  useEffect(() => {
    if (answerState.status === "done" && answerState.text) recordAnswer(answerState.question, answerState.text, answerState.model);
  }, [answerState.status, answerState.text, answerState.question, answerState.model, recordAnswer]);
  const solveState = solver.state;
  useEffect(() => {
    if (solveState.status === "done" && solveState.text) recordSolve(solveState.text);
  }, [solveState.status, solveState.text, recordSolve]);
  const coaching = useMemo(() => summarizeCoaching(recorder.deliveries), [recorder.deliveries]);

  async function toggle() {
    if (active) await stop();
    else await start();
  }

  function ask(event: FormEvent) {
    event.preventDefault();
    const question = draft.trim();
    if (!question) return;
    setSnap(pipeline.current.pushFinal("interviewer", question));
    addLine("interviewer", question);
    answers.controller.ask(question);
    setDraft("");
  }

  function clear() {
    setSnap(pipeline.current.reset());
    setLines([]);
    setPartials({});
    answers.controller.reset();
    solver.clear();
    recorder.end();
    if (active) setSnap(pipeline.current.markListening());
  }

  const enabled = documents.filter((doc) => doc.enabled);
  const readiness = [
    { ok: enabled.some((doc) => doc.kind === "resume"), text: enabled.some((doc) => doc.kind === "resume") ? "Resume added" : "No resume yet (Documents)" },
    { ok: enabled.some((doc) => doc.kind === "job"), text: enabled.some((doc) => doc.kind === "job") ? "Job description added" : "No job description yet" },
    { ok: true, text: `Whisper ${settings.localModel} on this device` },
  ];
  const liveLines = (Object.entries(partials) as Array<[Speaker, string | undefined]>).filter(([, text]) => text);

  return (
    <section className="page" hidden={hidden} aria-label="Live session">
      <header className="page-head">
        <div className="page-title">
          <h1>Live session</h1>
          <p>{sourceSummary(settings, platform.systemAudio)}</p>
        </div>
        <div className="page-actions">
          <StatusPill state={state} snap={snap} />
          <TimeLeft clock={sessionClock} />
          {active ? <AudioChips state={state} /> : null}
          <button type="button" className="btn ghost" onClick={clear} title="Clear the answer, solution and transcript">
            <ResetIcon />
            Clear
          </button>
          {platform.overlay ? (
            <button
              type="button"
              className={overlayStatus?.visible ? "btn on" : "btn"}
              aria-pressed={overlayStatus?.visible ?? false}
              onClick={() => void platform.overlay?.toggle()}
              title={`Show or hide the overlay${settings.shortcuts.toggleOverlay ? ` (${settings.shortcuts.toggleOverlay})` : ""}`}
              data-testid="overlay-toggle"
            >
              <LayersIcon />
              Overlay
            </button>
          ) : null}
          <button
            type="button"
            className={active ? "btn live lg" : "btn primary lg"}
            onClick={() => void toggle()}
            disabled={state.phase === "starting"}
            data-testid="listen"
          >
            {active ? <StopIcon /> : <LiveIcon />}
            {active ? "Stop listening" : "Start listening"}
            <kbd>Ctrl L</kbd>
          </button>
        </div>
      </header>

      <div className="page-body">
        {state.phase === "error" ? (
          <div className="notice error" role="alert" style={{ marginBottom: 16 }} data-testid="session-error">
            <AlertIcon />
            <span className="grow">{state.error}</span>
            <button type="button" className="btn sm" onClick={onOpenSettings}>
              Settings
            </button>
          </div>
        ) : null}
        {sessionClock.status === "no_time" ? (
          <div className="notice warn" role="alert" style={{ marginBottom: 16 }} data-testid="session-no-time">
            <AlertIcon />
            <span className="grow">
              This month's session time is used up. Listening and the transcript keep working; answers and screen solves are paused until
              you upgrade or buy more minutes.
            </span>
            <button type="button" className="btn sm" onClick={onOpenSettings}>
              Settings
            </button>
          </div>
        ) : null}
        {state.phase === "loading" ? (
          <div className="notice" style={{ marginBottom: 16 }} data-testid="model-loading">
            <ChipIcon />
            <span className="grow">
              {state.detail || "Loading the local speech model"}. The first time, the model downloads once.
            </span>
            {state.progress !== null ? (
              <span className="progress">
                <i style={{ width: `${Math.round(state.progress * 100)}%` }} />
              </span>
            ) : null}
          </div>
        ) : null}

        <div className="session-grid">
          <div className="session-main">
            <AnswerCard
              state={answers.state}
              settings={settings}
              onStop={() => answers.controller.stop()}
              onRegenerate={() => answers.controller.regenerate()}
              onOpenSettings={onOpenSettings}
              heard={heard ? { text: heard.text, early: snap.early, followUp: heard.followUp, kind: heard.kind } : null}
              serverModel={serverModel}
              readiness={readiness}
            />
            <ScreenCard solver={solver} settings={settings} onSettings={onSettings} onOpenSettings={onOpenSettings} serverModel={serverModel} />
          </div>
          <div className="session-side">
            <section className="card transcript" aria-label="Transcript">
              <header className="card-head">
                <LiveIcon />
                Transcript
                <span className="spacer" />
                <span className="faint" style={{ fontWeight: 400 }}>
                  {lines.length > 0 ? `${lines.length} ${lines.length === 1 ? "line" : "lines"}` : ""}
                </span>
              </header>
              <ol className="transcript-list" ref={listRef} data-testid="transcript">
                {lines.length === 0 && liveLines.length === 0 ? (
                  <li className="empty-state">
                    <MicIcon />
                    <div>
                      {active
                        ? "Listening. Words appear here as they are spoken."
                        : "Start listening, or type a question below."}
                    </div>
                  </li>
                ) : null}
                {lines.map((line) => (
                  <li key={line.id} className={`line ${line.speaker}`}>
                    <span className="who">
                      {line.speaker === "interviewer" ? "Interviewer" : "You"}
                      <span className="when">{clock(line.at)}</span>
                    </span>
                    <span className="what">{line.text}</span>
                  </li>
                ))}
                {liveLines.map(([speaker, text]) => (
                  <li key={`partial-${speaker}`} className={`line ${speaker} partial`} data-testid="partial">
                    <span className="who">{speaker === "interviewer" ? "Interviewer" : "You"}</span>
                    <span className="what">{text}</span>
                  </li>
                ))}
              </ol>
            </section>
            {(snap.speech && snap.speech.flags.length > 0) || coaching.answers > 0 ? (
              <section className="card" aria-label="Delivery">
                <header className="card-head">
                  <AlertIcon />
                  Delivery
                  <span className="spacer" />
                  {coaching.answers > 0 ? (
                    <span className="faint coach-line" data-testid="coach-line">
                      {coaching.wordsPerMinute !== null ? `${coaching.wordsPerMinute} wpm · ` : ""}
                      {coaching.fillers.reduce((n, f) => n + f.count, 0)} fillers · {coaching.answers} {coaching.answers === 1 ? "answer" : "answers"}
                    </span>
                  ) : null}
                </header>
                {snap.speech && snap.speech.flags.length > 0 ? (
                  <ul className="card-body flags" data-testid="flags">
                    {snap.speech.flags.map((flag) => (
                      <li key={`${flag.kind}-${flag.detail}`} className="flag">
                        {flag.detail}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="card-body faint" style={{ margin: 0 }}>
                    Your last answer had nothing to flag.
                  </p>
                )}
              </section>
            ) : null}
          </div>
        </div>
      </div>

      <form className="askbar" onSubmit={ask}>
        <ReturnIcon />
        <input
          ref={askRef}
          aria-label="Type a question"
          value={draft}
          placeholder="Type a question the microphone missed"
          onChange={(event) => setDraft(event.target.value)}
        />
        <kbd>Ctrl K</kbd>
        <button type="submit" className="btn primary" disabled={!draft.trim()}>
          Answer
        </button>
      </form>
    </section>
  );
}

function speakerFor(channel: Channel, snap: Snapshot, text: string): Speaker {
  if (channel === "interviewer") return "interviewer";
  if (channel === "you") return "candidate";
  // One microphone hears both people: decide from the words and the session state.
  if (snap.state !== "ready") return "interviewer";
  if (isCommonQuestion(text) || isFollowUp(text) || detectQuestion(text).isQuestion) return "interviewer";
  return "candidate";
}

/** The session's one-line status, for the pill here and in the overlay. */
function statusOf(state: AudioSessionState, snap: Snapshot): OverlayState["status"] {
  if (state.phase === "starting") return { tone: "accent", text: state.detail || "Starting" };
  if (state.phase === "loading") return { tone: "accent", text: "Loading model" };
  if (state.phase === "reconnecting") return { tone: "warn", text: "Reconnecting" };
  if (state.phase === "error") return { tone: "danger", text: "Not listening" };
  if (state.phase === "live") {
    return snap.early
      ? { tone: "accent", text: "Hearing a question" }
      : { tone: "live", text: snap.state === "ready" ? "Question heard" : "Listening" };
  }
  if (snap.question) return { tone: "live", text: "Question heard" };
  return { tone: "", text: "Ready" };
}

function overlayStateOf(
  audio: AudioSessionState,
  snap: Snapshot,
  answer: AnswerState,
  solve: SolveState,
  settings: AppSettings,
  focus: "answer" | "solve",
): OverlayState {
  return {
    listening: audio.phase !== "idle" && audio.phase !== "error",
    status: statusOf(audio, snap),
    question: answer.question || snap.question?.text || "",
    answer: { status: answer.status, text: answer.text, bridge: answer.bridge, early: answer.early, error: answer.error, model: answer.model },
    solve: { status: solve.status, text: solve.text, error: solve.error, run: solve.run },
    focus,
    aiEnabled: settings.aiEnabled,
    shortcuts: settings.shortcuts,
  };
}

function StatusPill({ state, snap }: { state: AudioSessionState; snap: Snapshot }) {
  const timer = useTimer(state.startedAt);
  const status = statusOf(state, snap);
  return <Pill tone={status.tone} text={status.text} timer={state.phase === "live" ? timer : undefined} />;
}

/** Session time left, counting down while a metered session runs. */
function TimeLeft({ clock }: { clock: SessionClock }) {
  const [now, setNow] = useState(Date.now());
  const running = clock.status === "running" && clock.metered;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  if (!clock.metered || (clock.status !== "running" && clock.status !== "no_time")) return null;
  const left = secondsLeft(clock, Math.max(now, clock.syncedAt)) ?? 0;
  const low = left <= 120;
  return (
    <span
      className={`pill ${left <= 0 ? "danger" : low ? "warn" : ""}`}
      title="Session time left this month. It counts while you listen, not per answer."
      data-testid="time-left"
    >
      {left <= 0 ? "No time left" : `${formatSessionTime(left)} left`}
    </span>
  );
}

function Pill({ tone, text, timer }: { tone: string; text: string; timer?: string }) {
  return (
    <span className={`pill ${tone}`} data-testid="status">
      <span className="dot" />
      {text}
      {timer ? <span className="timer">{timer}</span> : null}
    </span>
  );
}

function AudioChips({ state }: { state: AudioSessionState }) {
  return (
    <div className="audio-chips">
      {state.channels.map((channel) => (
        <span key={channel} className="audio-chip" data-testid={`chip-${channel}`}>
          {channel === "interviewer" ? <SpeakerIcon /> : <MicIcon />}
          {channel === "interviewer" ? "Interviewer" : channel === "you" ? "You" : "Room"}
          <Meter level={state.levels[channel] ?? 0} />
        </span>
      ))}
    </div>
  );
}

const BARS = [0.004, 0.012, 0.03, 0.07, 0.14];

function Meter({ level }: { level: number }) {
  return (
    <span className="meter" aria-hidden="true">
      {BARS.map((threshold, index) => (
        <i key={threshold} className={level >= threshold ? "on" : ""} style={{ height: `${4 + index * 2.5}px` }} />
      ))}
    </span>
  );
}

function useTimer(startedAt: number | null): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!startedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (!startedAt) return "";
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function sourceSummary(settings: AppSettings, systemAudio: "loopback" | "share"): string {
  const engine = `Whisper ${settings.localModel} on this device`;
  if (settings.interviewerSource === "microphone") return `${engine} · one microphone for the room`;
  const call = systemAudio === "loopback" ? "PC audio" : "shared tab";
  return `${engine} · ${call}${settings.captureMic ? " + your mic" : ""}`;
}
