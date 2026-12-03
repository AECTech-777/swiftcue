import { CLOUD_MODELS } from "@swiftcue/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { Markdown } from "../answer/Markdown";
import { providerFor } from "../answer/useAnswers";
import type { AppSettings } from "../settings/model";
import { AlertIcon, ClockIcon, CopyIcon, DownloadIcon, ResetIcon, SparkIcon, StopIcon, TrashIcon } from "../ui/icons";
import { coachingOf, coachingText, durationText, sessionMarkdown, sessionTitle, type SessionRecord } from "./model";

type Debrief = { status: "idle" | "writing" | "error"; text: string; error: string };

export function HistoryPage({
  sessions,
  settings,
  onChange,
  onDelete,
  onOpenSettings,
}: {
  sessions: SessionRecord[];
  settings: AppSettings;
  onChange: (session: SessionRecord) => void;
  onDelete: (id: string) => void;
  onOpenSettings: () => void;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = sessions.find((s) => s.id === selectedId) ?? sessions[0] ?? null;

  return (
    <>
      <header className="page-head">
        <div className="page-title">
          <h1>History</h1>
          <p>
            {sessions.length
              ? `${sessions.length} ${sessions.length === 1 ? "session" : "sessions"}, kept on this device. Clear on Live session ends a session.`
              : "Sessions are saved here as you go."}
          </p>
        </div>
      </header>
      <div className="page-body">
        {!sessions.length ? (
          <div className="empty-drop" data-testid="history-empty">
            <ClockIcon />
            <strong>No sessions yet</strong>
            <span>Start listening or ask a question on Live session. The transcript, questions, answers and your delivery are saved here, with a report.</span>
          </div>
        ) : (
          <div className="history">
            <ol className="history-list" aria-label="Sessions" data-testid="history-list">
              {sessions.map((session) => (
                <li key={session.id}>
                  <button
                    type="button"
                    className={session.id === selected?.id ? "history-item active" : "history-item"}
                    onClick={() => setSelectedId(session.id)}
                    aria-current={session.id === selected?.id ? "true" : undefined}
                  >
                    <strong>{sessionTitle(session)}</strong>
                    <span>
                      {new Date(session.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })} · {durationText(session)}
                    </span>
                    <span className="faint">
                      {session.questions.length} {session.questions.length === 1 ? "question" : "questions"}
                      {session.solves.length ? ` · ${session.solves.length} ${session.solves.length === 1 ? "solution" : "solutions"}` : ""}
                      {session.report ? " · debrief" : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
            {selected ? (
              <SessionReport
                key={selected.id}
                session={selected}
                settings={settings}
                onChange={onChange}
                onDelete={() => {
                  onDelete(selected.id);
                  setSelectedId(null);
                }}
                onOpenSettings={onOpenSettings}
              />
            ) : null}
          </div>
        )}
      </div>
    </>
  );
}

function SessionReport({
  session,
  settings,
  onChange,
  onDelete,
  onOpenSettings,
}: {
  session: SessionRecord;
  settings: AppSettings;
  onChange: (session: SessionRecord) => void;
  onDelete: () => void;
  onOpenSettings: () => void;
}) {
  const coaching = useMemo(() => coachingOf(session), [session]);
  const [debrief, setDebrief] = useState<Debrief>({ status: "idle", text: "", error: "" });
  const [armed, setArmed] = useState(false);
  const [copied, setCopied] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const fillers = coaching.fillers.reduce((n, f) => n + f.count, 0);
  const modelLabel =
    settings.mode === "cloud" ? (CLOUD_MODELS.find((m) => m.id === settings.cloudModel)?.label ?? "Claude") : `Ollama ${settings.ollamaModel}`.trim();

  async function writeDebrief() {
    const provider = providerFor(settings);
    if (!provider) {
      setDebrief({ status: "error", text: "", error: "AI is off. Turn on AI answers in Settings to write a debrief." });
      return;
    }
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setDebrief({ status: "writing", text: "", error: "" });
    let text = "";
    let model = "";
    try {
      await provider.report(
        {
          model: settings.mode === "cloud" ? settings.cloudModel : settings.ollamaModel || "ollama",
          transcript: session.lines.map((line) => ({ speaker: line.speaker, text: line.text })),
          questions: session.questions.map((q) => ({ question: q.question, story: q.story })),
          coaching: coachingText(coaching),
        },
        {
          onDelta: (delta) => {
            text += delta;
            setDebrief({ status: "writing", text, error: "" });
          },
          onDone: (info) => {
            model = info.model;
          },
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      onChange({ ...session, report: { text, model, at: Date.now() } });
      setDebrief({ status: "idle", text: "", error: "" });
    } catch (error) {
      if (controller.signal.aborted) return;
      setDebrief({ status: "error", text, error: error instanceof Error ? error.message : "The debrief could not be written." });
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(sessionMarkdown(session));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard blocked; Download still works.
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([sessionMarkdown(session)], { type: "text/markdown" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `SwiftCue ${new Date(session.startedAt).toISOString().slice(0, 16).replace("T", " ").replace(":", "-")}.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const shownReport = debrief.status === "writing" || debrief.status === "error" ? debrief.text : (session.report?.text ?? "");

  return (
    <article className="history-detail" aria-label="Session report" data-testid="session-report">
      <header className="history-head">
        <div>
          <h2>{sessionTitle(session)}</h2>
          <p className="faint">
            {new Date(session.startedAt).toLocaleString(undefined, { dateStyle: "full", timeStyle: "short" })} · {session.mode === "cloud" ? "Cloud" : "Local"} mode
          </p>
        </div>
        <div className="row-actions" style={{ marginTop: 0 }}>
          <button type="button" className="btn sm" onClick={() => void copy()}>
            <CopyIcon />
            {copied ? "Copied" : "Copy as Markdown"}
          </button>
          <button type="button" className="btn sm" onClick={download}>
            <DownloadIcon />
            Download
          </button>
          <button
            type="button"
            className={armed ? "btn sm danger armed" : "btn sm danger"}
            onClick={() => (armed ? onDelete() : setArmed(true))}
            onBlur={() => setArmed(false)}
          >
            <TrashIcon />
            {armed ? "Delete for good" : "Delete"}
          </button>
        </div>
      </header>

      <div className="stat-row" data-testid="session-stats">
        <Stat label="Duration" value={durationText(session)} />
        <Stat label="Questions" value={String(session.questions.length)} />
        <Stat label="Your answers" value={String(coaching.answers)} />
        <Stat label="Pace" value={coaching.wordsPerMinute !== null ? `${coaching.wordsPerMinute} wpm` : "–"} />
        <Stat label="Fillers" value={String(fillers)} />
      </div>

      <section className="card" aria-label="Delivery">
        <header className="card-head">
          <AlertIcon />
          Delivery
        </header>
        <ul className="card-body coach-notes" data-testid="coaching-notes">
          {(coaching.notes.length ? coaching.notes : ["Nothing to flag."]).map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </section>

      <section className="card answer" aria-label="AI debrief">
        <header className="card-head">
          <SparkIcon />
          AI debrief
          {session.report ? <span className="tag">{CLOUD_MODELS.find((m) => m.id === session.report!.model)?.label ?? (session.report.model || modelLabel)}</span> : null}
          <span className="spacer" />
          {debrief.status === "writing" ? (
            <button type="button" className="btn sm ghost" onClick={() => {
                abort.current?.abort();
                setDebrief({ status: "idle", text: "", error: "" });
              }}>
              <StopIcon />
              Stop
            </button>
          ) : (
            <button type="button" className="btn sm" onClick={() => void writeDebrief()} disabled={!settings.aiEnabled} data-testid="write-debrief">
              {session.report ? <ResetIcon /> : <SparkIcon />}
              {session.report ? "Write again" : "Write the debrief"}
            </button>
          )}
        </header>
        <div className="card-body answer-body">
          {debrief.status === "error" ? (
            <p className="notice error">
              <AlertIcon />
              <span className="grow">{debrief.error}</span>
              <button type="button" className="btn sm" onClick={onOpenSettings}>
                Settings
              </button>
            </p>
          ) : null}
          {shownReport ? (
            <div className="answer-text report-text" data-testid="debrief-text">
              <Markdown text={shownReport} />
            </div>
          ) : debrief.status === "writing" ? (
            <div className="skeleton">
              <i style={{ width: "90%" }} />
              <i style={{ width: "76%" }} />
              <i style={{ width: "84%" }} />
            </div>
          ) : (
            <p className="muted">
              {settings.aiEnabled
                ? `${modelLabel} reads the transcript and writes what went well, what to improve, questions to prepare, and a thank-you note.`
                : "Turn on AI answers in Settings to get a written debrief."}
            </p>
          )}
        </div>
      </section>

      {session.questions.length ? (
        <section className="card" aria-label="Questions">
          <header className="card-head">Questions</header>
          <ol className="card-body history-questions" data-testid="history-questions">
            {session.questions.map((q, i) => (
              <li key={`${q.at}-${i}`}>
                <details>
                  <summary>
                    <span className="q">{q.question}</span>
                    <span className="tag">{q.kind.replace("_", " ")}</span>
                    <span className={q.story ? "tag live" : "tag warn"}>{q.story ?? "No story on file"}</span>
                  </summary>
                  {q.claim ? <p className="claim">Cue: {q.claim}</p> : null}
                  {q.answer ? (
                    <div className="answer-text">
                      <Markdown text={q.answer} />
                    </div>
                  ) : (
                    <p className="faint">No AI answer was written.</p>
                  )}
                </details>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {session.solves.length ? (
        <section className="card" aria-label="Screen solutions">
          <header className="card-head">Screen solutions</header>
          <div className="card-body">
            {session.solves.map((solve, i) => (
              <details key={`${solve.at}-${i}`} className="history-solve">
                <summary>
                  Solution {i + 1} · {new Date(solve.at).toLocaleTimeString(undefined, { timeStyle: "short" })}
                </summary>
                <div className="answer-text">
                  <Markdown text={solve.text} />
                </div>
              </details>
            ))}
          </div>
        </section>
      ) : null}

      {session.lines.length ? (
        <section className="card" aria-label="Transcript">
          <header className="card-head">Transcript</header>
          <ol className="transcript-list history-transcript" data-testid="history-transcript">
            {session.lines.map((line, i) => (
              <li key={`${line.at}-${i}`} className={`line ${line.speaker}`}>
                <span className="who">
                  {line.speaker === "interviewer" ? "Interviewer" : "You"}
                  <span className="when">{new Date(line.at).toLocaleTimeString(undefined, { timeStyle: "medium" })}</span>
                </span>
                <span className="what">{line.text}</span>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </article>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
