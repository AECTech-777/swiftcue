import type { Cue } from "@swiftcue/engine";
import { AlertIcon, BlockIcon, CheckIcon, CodeIcon, HashIcon } from "../ui/icons";

export function CueCard({
  cue,
  early,
  readiness,
}: {
  cue: Cue | null;
  early: boolean;
  readiness: Array<{ ok: boolean; text: string }>;
}) {
  if (!cue) {
    return (
      <article className="card cue waiting" data-testid="cue-card">
        <div className="cue-top">
          <span className="tag">Cue</span>
        </div>
        <h2 className="cue-claim">Listening for a question.</h2>
        <p className="cue-lede">
          The answer you confirmed appears here while the question is still being asked. A required answer, or a
          confirmed story, is all it will ever show.
        </p>
        <div className="readiness">
          {readiness.map((item) => (
            <span key={item.text} className={item.ok ? "item ok" : "item todo"}>
              {item.ok ? <CheckIcon /> : <AlertIcon />}
              {item.text}
            </span>
          ))}
        </div>
      </article>
    );
  }

  if (cue.status === "missing") {
    return (
      <article className="card cue missing" data-testid="cue-card">
        <div className="cue-top">
          <span className="tag warn">Required answer</span>
          <span className="cue-question" title={cue.question}>
            {cue.question}
          </span>
        </div>
        <h2 className="cue-claim">{cue.prompt}</h2>
        <p className="cue-lede" data-testid="missing-answer">
          {cue.notice}
        </p>
      </article>
    );
  }

  if (cue.status === "no_story") {
    return (
      <article className="card cue empty" data-testid="cue-card">
        <div className="cue-top">
          <span className="tag warn">No match</span>
          <span className="cue-question" title={cue.question}>
            {cue.question}
          </span>
        </div>
        <h2 className="cue-claim" data-testid="no-story">
          {cue.notice}
        </h2>
        <ol className="beats">
          {cue.slots.map((slot, index) => (
            <li key={slot.label} className="beat blank">
              <span className="beat-label">
                <b>{index + 1}</b>
                {slot.label}
              </span>
              <p>Leave this blank.</p>
            </li>
          ))}
        </ol>
      </article>
    );
  }

  const label = early ? "Still being asked" : cue.followUp ? "Follow-up" : "Say this";
  return (
    <article className={early ? "card cue ready early" : "card cue ready"} data-testid="cue-card">
      <div className="cue-top">
        <span className={early ? "tag accent" : "tag live"} data-testid="cue-label">
          {label}
        </span>
        {cue.questionKind !== "general" ? <span className="tag">{kindLabel(cue.questionKind)}</span> : null}
        <span className="cue-question" title={cue.question}>
          {cue.question}
        </span>
      </div>
      <h2 className="cue-claim" data-testid="cue-claim">
        {cue.claim}
      </h2>
      {cue.showBeats ? (
        <ol className="beats">
          {cue.beats.map((beat, index) => (
            <li key={cue.beatLabels[index]} className={beat ? "beat" : "beat blank"}>
              <span className="beat-label">
                <b>{index + 1}</b>
                {cue.beatLabels[index]}
              </span>
              <p>{beat || "Empty — you left this out of the story."}</p>
            </li>
          ))}
        </ol>
      ) : null}
      <div className="cue-foot">
        {cue.showBeats ? (
          <span className={cue.number ? "metric" : "metric none"} data-testid="cue-number">
            <HashIcon />
            {cue.number ?? "No number on this story"}
          </span>
        ) : null}
        {cue.withheld.length > 0 ? (
          <span className="withheld" data-testid="withheld">
            <BlockIcon />
            Do not claim: {cue.withheld.join("; ")}
          </span>
        ) : null}
        <span className="source" data-testid="cue-source">
          From {cue.sources.map((source) => source.title || "Untitled story").join(" · ")}
        </span>
      </div>
    </article>
  );
}

export function CodePane({ cue }: { cue: Cue | null }) {
  if (!cue || (cue.questionKind !== "coding" && cue.questionKind !== "system_design")) return null;
  const note = cue.status === "ready" ? cue.codeNote : null;
  return (
    <section className="card code-pane" data-testid="code-pane">
      <header className="card-head">
        <CodeIcon />
        Code note
        <span className="spacer" />
        <span className="tag">{kindLabel(cue.questionKind)}</span>
      </header>
      {note ? (
        <pre>{note}</pre>
      ) : (
        <p className="card-body muted">No code note on file. SwiftCue will not draft an algorithm.</p>
      )}
    </section>
  );
}

function kindLabel(kind: Cue["questionKind"]): string {
  if (kind === "system_design") return "System design";
  if (kind === "coding") return "Coding";
  if (kind === "behavioral") return "Behavioral";
  return "General";
}
