import type { AppSettings } from "../settings/model";
import { AlertIcon, CheckIcon, ResetIcon, SparkIcon, StopIcon } from "../ui/icons";
import type { AnswerState } from "./controller";
import { Markdown } from "./Markdown";

export function AnswerCard({
  state,
  settings,
  onStop,
  onRegenerate,
  onOpenSettings,
  heard = null,
  serverModel = null,
  readiness = [],
}: {
  state: AnswerState;
  settings: AppSettings;
  onStop: () => void;
  onRegenerate: () => void;
  onOpenSettings: () => void;
  /** The question the engine is hearing right now, before an answer starts. */
  heard?: { text: string; early: boolean; followUp: boolean; kind: string } | null;
  /** The OpenAI model the server reported. */
  serverModel?: string | null;
  /** What the session has to work with, shown while waiting for a question. */
  readiness?: Array<{ ok: boolean; text: string }>;
}) {
  const busy = state.status === "waiting" || state.status === "streaming";
  const modelLabel = state.model || serverModel || "OpenAI";
  const question = state.question || heard?.text || "";
  const label = heard?.early && !state.question ? "Still being asked" : heard?.followUp ? "Follow-up" : "Question";

  return (
    <section className={`card answer ${state.status}`} aria-label="AI answer" data-testid="answer-card">
      <header className="card-head">
        <SparkIcon />
        AI answer
        <span className="tag" data-testid="answer-model">{modelLabel}</span>
        {state.early && state.status !== "idle" ? <span className="tag accent">Started early</span> : null}
        <span className="spacer" />
        <span className="faint answer-meta" data-testid="answer-status">
          {state.status === "waiting" ? "Thinking…" : null}
          {state.stopReason === "opening_line" ? "Instant reply" : null}
          {(state.status === "streaming" || state.status === "done") && state.stopReason !== "opening_line" ? (
            state.ttftMs !== null ? (
              <span data-testid="answer-ttft">First words in {(state.ttftMs / 1000).toFixed(1)} s</span>
            ) : null
          ) : null}
        </span>
        {busy ? (
          <button type="button" className="btn sm ghost" onClick={onStop} title="Stop this answer">
            <StopIcon />
            Stop
          </button>
        ) : state.question ? (
          <button type="button" className="btn sm ghost" onClick={onRegenerate} title="Generate this answer again">
            <ResetIcon />
            Regenerate
          </button>
        ) : null}
      </header>
      {question ? (
        <p className="answer-question" data-testid="answer-question">
          <span className={heard?.early && !state.question ? "tag accent" : "tag"}>{label}</span>
          {kindLabel(heard?.kind) ? <span className="tag">{kindLabel(heard?.kind)}</span> : null}
          <span className="grow">{question}</span>
        </p>
      ) : null}
      <div className="card-body answer-body">
        {!settings.aiEnabled ? (
          <p className="muted">
            AI answers are off.{" "}
            <button type="button" className="link" onClick={onOpenSettings}>
              Turn them on in Settings
            </button>
            .
          </p>
        ) : state.status === "idle" && !question ? (
          <>
            <p className="muted" data-testid="answer-waiting">
              Listening for a question. When the interviewer asks one, an answer built from your resume, the job description and
              your notes streams here.
            </p>
            {readiness.length ? (
              <div className="readiness">
                {readiness.map((item) => (
                  <span key={item.text} className={item.ok ? "item ok" : "item todo"}>
                    {item.ok ? <CheckIcon /> : <AlertIcon />}
                    {item.text}
                  </span>
                ))}
              </div>
            ) : null}
          </>
        ) : null}
        {state.status === "error" ? (
          <p className="notice error" data-testid="answer-error">
            <AlertIcon />
            <span className="grow">{state.error}</span>
            <button type="button" className="btn sm" onClick={onOpenSettings}>
              Settings
            </button>
          </p>
        ) : null}
        {state.bridge && state.status !== "idle" && state.status !== "error" ? (
          <p className="answer-bridge" data-testid="answer-bridge" title="An opening line to say while the answer loads">
            <span className="tag accent">{state.stopReason === "opening_line" ? "Say" : "Start with"}</span>
            <span className="grow">{state.bridge}</span>
          </p>
        ) : null}
        {state.status === "waiting" ? (
          <div className="skeleton" aria-label="Writing the answer">
            <i style={{ width: "92%" }} />
            <i style={{ width: "78%" }} />
            <i style={{ width: "64%" }} />
          </div>
        ) : null}
        {state.text ? (
          <div className="answer-text" data-testid="answer-text">
            <Markdown text={state.text} />
          </div>
        ) : null}
        {state.status === "done" && state.stopReason === "refusal" ? (
          <p className="notice warn">
            <AlertIcon />
            The model declined this question. Rephrase it and ask again.
          </p>
        ) : null}
      </div>
    </section>
  );
}

function kindLabel(kind: string | undefined): string | null {
  if (kind === "system_design") return "System design";
  if (kind === "coding") return "Coding";
  if (kind === "behavioral") return "Behavioral";
  return null;
}
