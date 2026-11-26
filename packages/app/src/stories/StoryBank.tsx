import {
  confirmBlock,
  routineBlock,
  type QuestionKind,
  type RoutineAnswer,
  type RoutineId,
  type Story,
} from "@swiftcue/engine";
import { useEffect, useState } from "react";
import { AlertIcon, BookIcon, CheckIcon, PlusIcon, SearchIcon, SparkIcon } from "../ui/icons";
import { Switch } from "../ui/Switch";
import { blankStory, sampleStory } from "./sample";

const KINDS: QuestionKind[] = ["behavioral", "coding", "system_design", "general"];

type Pick = { kind: "routine"; id: RoutineId } | { kind: "story"; id: string };

export function StoryBank({
  stories,
  routine,
  onChange,
  onRoutine,
}: {
  stories: Story[];
  routine: RoutineAnswer[];
  onChange: (stories: Story[]) => void;
  onRoutine: (routine: RoutineAnswer[]) => void;
}) {
  const [pick, setPick] = useState<Pick | null>(null);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [query, setQuery] = useState("");
  const selected = pick?.kind === "story" ? (stories.find((story) => story.id === pick.id) ?? null) : null;
  const routineItem = pick?.kind === "routine" ? (routine.find((item) => item.id === pick.id) ?? null) : null;

  useEffect(() => {
    if (pick?.kind === "routine" && routine.some((item) => item.id === pick.id)) return;
    if (pick?.kind === "story" && stories.some((story) => story.id === pick.id)) return;
    const missing = routine.find((item) => routineBlock(item.answer));
    if (missing) {
      setPick({ kind: "routine", id: missing.id });
      return;
    }
    if (routine[0]) setPick({ kind: "routine", id: routine[0].id });
    else setPick(stories[0] ? { kind: "story", id: stories[0].id } : null);
  }, [stories, routine, pick]);

  useEffect(() => {
    setPendingDelete(false);
  }, [pick]);

  function update(next: Story[], id = next[0]?.id ?? null) {
    onChange(next);
    if (id) setPick({ kind: "story", id });
  }

  function patch(partial: Partial<Story>, options: { keepConfirm?: boolean } = {}) {
    if (!selected) return;
    const nextStory: Story = {
      ...selected,
      ...partial,
      updatedAt: Date.now(),
      confirmed: options.keepConfirm ? Boolean(partial.confirmed) : false,
    };
    onChange(stories.map((story) => (story.id === selected.id ? nextStory : story)));
  }

  const block = selected ? confirmBlock(selected) : null;
  const q = query.trim().toLowerCase();
  const shownRoutine = q ? routine.filter((item) => `${item.prompt} ${item.answer}`.toLowerCase().includes(q)) : routine;
  const shownStories = q
    ? stories.filter((story) => [story.title, story.claim, story.competencies.join(" ")].join(" ").toLowerCase().includes(q))
    : stories;
  const ready = routine.filter((item) => !routineBlock(item.answer)).length;

  return (
    <>
      <header className="page-head">
        <div className="page-title">
          <h1>Stories</h1>
          <p>Only confirmed stories and written answers ever reach the cue.</p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              const sample = sampleStory();
              if (stories.some((story) => story.id === sample.id)) {
                setPick({ kind: "story", id: sample.id });
                return;
              }
              update([sample, ...stories], sample.id);
            }}
          >
            <SparkIcon />
            Load sample
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={() => {
              const created = blankStory();
              update([created, ...stories], created.id);
            }}
          >
            <PlusIcon />
            New story
          </button>
        </div>
      </header>

      <div className="stories">
        <aside className="stories-list" aria-label="Answers and stories">
          <div style={{ height: 14 }} />
          <label className="search">
            <SearchIcon />
            <input value={query} placeholder="Search" aria-label="Search stories" onChange={(event) => setQuery(event.target.value)} />
          </label>
          <div className="list-scroll">
            <p className="list-section">
              <span>Required answers</span>
              <span>
                {ready}/{routine.length}
              </span>
            </p>
            <ul>
              {shownRoutine.map((item) => {
                const done = Boolean(item.answer.trim());
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={routineItem?.id === item.id ? "row active" : "row"}
                      onClick={() => setPick({ kind: "routine", id: item.id })}
                    >
                      <span className={done ? "status-dot ok" : "status-dot todo"} />
                      <span className="row-title">{item.prompt}</span>
                      <small className={done ? "" : "missing"}>{done ? "Ready" : "Blank"}</small>
                    </button>
                  </li>
                );
              })}
            </ul>
            <p className="list-section">
              <span>Stories</span>
              <span>
                {stories.filter((story) => story.confirmed).length} confirmed
              </span>
            </p>
            {stories.length === 0 ? (
              <p className="list-empty">No stories yet. A story can accompany an answer; the answer still has to be written.</p>
            ) : (
              <ul>
                {shownStories.map((story) => (
                  <li key={story.id}>
                    <button
                      type="button"
                      className={story.id === selected?.id ? "row active" : "row"}
                      onClick={() => setPick({ kind: "story", id: story.id })}
                    >
                      <span className={story.confirmed ? "status-dot ok" : "status-dot"} />
                      <span className="row-title">{story.title || "Untitled story"}</span>
                      <small>{story.confirmed ? "Confirmed" : "Draft"}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </aside>

        <section className="editor">
          {routineItem ? (
            <form className="editor-inner" onSubmit={(event) => event.preventDefault()}>
              <div className="editor-head">
                <span className="tag accent">Required answer</span>
              </div>
              <h2 className="title-input" style={{ cursor: "default" }}>
                {routineItem.prompt}
              </h2>
              <label className="field">
                <span>
                  What you will say<em>Required, with or without a story</em>
                </span>
                <textarea
                  rows={5}
                  required
                  aria-label={routineItem.prompt}
                  aria-invalid={routineBlock(routineItem.answer) ? true : undefined}
                  value={routineItem.answer}
                  onChange={(event) =>
                    onRoutine(routine.map((item) => (item.id === routineItem.id ? { ...item, answer: event.target.value } : item)))
                  }
                />
                {routineBlock(routineItem.answer) ? <span className="hint warn">{routineBlock(routineItem.answer)}</span> : null}
              </label>
              <label className="field">
                <span>
                  Accompanying story<em>Optional</em>
                </span>
                <select
                  value={routineItem.storyId ?? ""}
                  onChange={(event) =>
                    onRoutine(
                      routine.map((item) => (item.id === routineItem.id ? { ...item, storyId: event.target.value || null } : item)),
                    )
                  }
                >
                  <option value="">No story</option>
                  {stories.map((story) => (
                    <option key={story.id} value={story.id}>
                      {story.title || "Untitled story"}
                      {story.confirmed ? "" : " (draft)"}
                    </option>
                  ))}
                </select>
              </label>
            </form>
          ) : selected ? (
            <form className="editor-inner" onSubmit={(event) => event.preventDefault()}>
              {selected.id === "sample-billing" ? (
                <p className="notice warn">
                  <AlertIcon />
                  Sample story. It is not your experience — delete it before a real interview.
                </p>
              ) : null}
              <div className="editor-head">
                <input
                  className="title-input"
                  aria-label="Title"
                  value={selected.title}
                  placeholder="Untitled story"
                  onChange={(event) => patch({ title: event.target.value })}
                />
                <span className={selected.confirmed ? "tag live" : "tag"}>{selected.confirmed ? "Confirmed" : "Draft"}</span>
              </div>
              <label className="field">
                <span>The sentence you will say</span>
                <textarea
                  className="claim"
                  aria-label="The sentence you will say"
                  value={selected.claim}
                  rows={2}
                  onChange={(event) => patch({ claim: event.target.value })}
                />
              </label>
              <div className="field-grid">
                <label className="field">
                  <span>What was true</span>
                  <textarea aria-label="What was true" value={selected.situation} rows={4} onChange={(event) => patch({ situation: event.target.value })} />
                </label>
                <label className="field">
                  <span>What you did</span>
                  <textarea aria-label="What you did" value={selected.action} rows={4} onChange={(event) => patch({ action: event.target.value })} />
                </label>
                <label className="field">
                  <span>What changed</span>
                  <textarea aria-label="What changed" value={selected.result} rows={4} onChange={(event) => patch({ result: event.target.value })} />
                </label>
              </div>
              <div className="field-grid two">
                <label className="field">
                  <span>
                    The number to land<em>Leave empty if you have none</em>
                  </span>
                  <input aria-label="The number to land" value={selected.metric} onChange={(event) => patch({ metric: event.target.value })} />
                </label>
                <label className="field">
                  <span>
                    Competencies<em>Comma separated</em>
                  </span>
                  <input
                    aria-label="Competencies"
                    value={selected.competencies.join(", ")}
                    placeholder="disagreement, billing"
                    onChange={(event) => patch({ competencies: splitList(event.target.value) })}
                  />
                </label>
              </div>
              <label className="field">
                <span>
                  Do not claim<em>Shown as a warning, never written into the answer</em>
                </span>
                <input
                  aria-label="Do not claim"
                  value={selected.willNotClaim.join(", ")}
                  placeholder="missed deadline"
                  onChange={(event) => patch({ willNotClaim: splitList(event.target.value) })}
                />
              </label>
              <label className="field">
                <span>
                  Code note<em>Only code you already know. Nothing is generated.</em>
                </span>
                <textarea
                  aria-label="Code note"
                  className="mono"
                  value={selected.codeNote}
                  rows={3}
                  onChange={(event) => patch({ codeNote: event.target.value })}
                />
              </label>
              <div className="field">
                <span>Used for</span>
                <div className="chips" role="group" aria-label="Used for">
                  {KINDS.map((kind) => (
                    <button
                      key={kind}
                      type="button"
                      className="chip"
                      aria-pressed={selected.kinds.includes(kind)}
                      onClick={() => {
                        const on = selected.kinds.includes(kind);
                        const kinds = on ? selected.kinds.filter((item) => item !== kind) : [...selected.kinds, kind];
                        patch({ kinds: kinds.length ? kinds : ["general"] });
                      }}
                    >
                      {labelKind(kind)}
                    </button>
                  ))}
                </div>
              </div>
              <div className={selected.confirmed ? "confirm-bar on" : "confirm-bar"}>
                {selected.confirmed ? <CheckIcon width={18} height={18} color="var(--live)" /> : <BookIcon width={18} height={18} />}
                <div className="grow">
                  <strong>Confirmed</strong>
                  <span>{block ?? "The live cue may use this story. Editing it makes it a draft again."}</span>
                </div>
                <Switch
                  label="Confirmed"
                  checked={selected.confirmed}
                  disabled={!selected.confirmed && Boolean(block)}
                  onChange={(on) => {
                    if (on && block) return;
                    patch({ confirmed: on }, { keepConfirm: true });
                  }}
                />
              </div>
              <div>
                <button
                  type="button"
                  className={pendingDelete ? "btn danger armed" : "btn danger"}
                  onClick={() => {
                    if (!pendingDelete) {
                      setPendingDelete(true);
                      window.setTimeout(() => setPendingDelete(false), 2500);
                      return;
                    }
                    const next = stories.filter((story) => story.id !== selected.id);
                    setPendingDelete(false);
                    update(next, next[0]?.id ?? null);
                  }}
                >
                  {pendingDelete ? "Delete this story" : "Delete"}
                </button>
              </div>
            </form>
          ) : (
            <p className="editor-inner muted">Write the required answers. A story does not replace one.</p>
          )}
        </section>
      </div>
    </>
  );
}

function splitList(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function labelKind(kind: QuestionKind): string {
  if (kind === "system_design") return "System design";
  if (kind === "coding") return "Coding";
  if (kind === "behavioral") return "Behavioral";
  return "General";
}
