import { CLOUD_MODELS } from "@swiftcue/shared";
import type { AppSettings } from "../settings/model";
import { AlertIcon, ResetIcon, SparkIcon, StopIcon } from "../ui/icons";
import type { AnswerState } from "./controller";
import { Markdown } from "./Markdown";

export function AnswerCard({
  state,
  settings,
  onStop,
  onRegenerate,
  onOpenSettings,
}: {
  state: AnswerState;
  settings: AppSettings;
  onStop: () => void;
  onRegenerate: () => void;
  onOpenSettings: () => void;
}) {
  const busy = state.status === "waiting" || state.status === "streaming";
  const modelLabel =
    settings.mode === "cloud"
      ? (CLOUD_MODELS.find((model) => model.id === settings.cloudModel)?.label ?? settings.cloudModel)
      : `Ollama ${settings.ollamaModel || ""}`.trim();

  return (
    <section className={`card answer ${state.status}`} aria-label="AI answer" data-testid="answer-card">
      <header className="card-head">
        <SparkIcon />
        AI answer
        <span className="tag">{modelLabel}</span>
        {state.early && state.status !== "idle" ? <span className="tag accent">Started early</span> : null}
        <span className="spacer" />
        <span className="faint answer-meta" data-testid="answer-status">
          {state.status === "waiting" ? "Thinking…" : null}
          {state.status === "streaming" || state.status === "done" ? (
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
      <div className="card-body answer-body">
        {!settings.aiEnabled ? (
          <p className="muted">
            AI answers are off.{" "}
            <button type="button" className="link" onClick={onOpenSettings}>
              Turn them on in Settings
            </button>
            .
          </p>
        ) : state.status === "idle" ? (
          <p className="muted">
            When the interviewer asks a question, an answer built from your documents and confirmed stories streams here.
          </p>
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
            The model declined this question. Use your story card, or rephrase and ask again.
          </p>
        ) : null}
      </div>
    </section>
  );
}
