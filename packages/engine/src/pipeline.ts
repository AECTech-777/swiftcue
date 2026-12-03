import { composeCue, composeRoutineCue } from "./cueComposer";
import { detectQuestion, isFollowUp } from "./questionDetector";
import { confidentLead, retrieve } from "./retriever";
import { matchRoutine, mergeRoutine } from "./routine";
import { reflect } from "./speechReflection";
import type { Cue, RoutineAnswer, RoutineId, Snapshot, Speaker, SpeechReport, Story } from "./types";

/**
 * On-device session. Question detection, retrieval, cue composition, and
 * speech checks are synchronous and make no network calls.
 */
export class LocalPipeline {
  private stories: Story[] = [];
  private partial = "";
  private cue: Cue | null = null;
  private early = false;
  private speech: SpeechReport | null = null;
  private state: Snapshot["state"] = "idle";
  private lockedStoryId: string | null = null;
  private lockedRoutineId: RoutineId | null = null;
  private routine: RoutineAnswer[] = mergeRoutine([]);
  private candidateStartedAt: number | null = null;

  constructor(stories: Story[] = [], routine: RoutineAnswer[] = []) {
    this.stories = stories;
    this.routine = mergeRoutine(routine);
  }

  setStories(stories: Story[]): Snapshot {
    this.stories = stories;
    if (this.lockedRoutineId && this.cue) return this.reapplyRoutine();
    const live = this.lockedStoryId
      ? stories.find((story) => story.id === this.lockedStoryId && story.confirmed)
      : undefined;
    if (this.lockedStoryId && !live) {
      this.lockedStoryId = null;
      this.cue = null;
      this.early = false;
      this.state = "idle";
      return this.snapshot();
    }
    if (live && this.state === "ready" && this.cue?.status === "ready") {
      const question = this.cue.question;
      const kind = this.cue.questionKind;
      if (this.cue.followUp) return this.lockFollowUp(question, kind, false);
      return this.pushFinal("interviewer", question);
    }
    return this.snapshot();
  }

  setRoutine(routine: RoutineAnswer[]): Snapshot {
    this.routine = mergeRoutine(routine);
    if (this.lockedRoutineId && this.cue) return this.reapplyRoutine();
    return this.snapshot();
  }

  reset(): Snapshot {
    this.partial = "";
    this.cue = null;
    this.early = false;
    this.speech = null;
    this.state = "idle";
    this.lockedStoryId = null;
    this.lockedRoutineId = null;
    this.candidateStartedAt = null;
    return this.snapshot();
  }

  markListening(): Snapshot {
    if (this.state === "idle") this.state = "listening";
    return this.snapshot();
  }

  pushPartial(speaker: Speaker, text: string, atMs = 0): Snapshot {
    if (speaker === "candidate") return this.noteCandidate(text, atMs, false);
    if (this.state === "ready" && isFollowUp(text) && (this.lockedRoutineId || this.lockedStoryId)) {
      this.partial = text;
      if (this.lockedRoutineId) return this.applyRoutine(this.lockedRoutineId, text, false, true);
      return this.lockFollowUp(text, this.cue?.questionKind ?? "general", false);
    }
    if (this.state === "ready") this.beginNextQuestion();
    this.partial = text;
    const routineId = matchRoutine(text);
    if (routineId) return this.applyRoutine(routineId, text, true, false);
    this.state = "listening";
    const detection = detectQuestion(text);
    if (!detection.isQuestion || detection.wordCount < 4) {
      this.early = false;
      return this.snapshot();
    }

    this.state = "hearing";
    if (this.lockedStoryId && isFollowUp(text)) {
      return this.lockFollowUp(text, detection.kind, true);
    }

    const ranked = retrieve(this.stories, detection);
    const lead = confidentLead(ranked);
    if (!lead) {
      this.early = false;
      this.cue = null;
      this.lockedStoryId = null;
      this.lockedRoutineId = null;
      return this.snapshot();
    }

    this.cue = composeCue(lead, text, detection.kind, { early: true, followUp: false });
    this.early = true;
    this.lockedStoryId = lead.story.id;
    this.lockedRoutineId = null;
    return this.snapshot();
  }

  /**
   * A settled utterance. speechMs: how long it took to say, from the transcriber's timestamps.
   * Without it, pace is estimated from when the first partial words arrived.
   */
  pushFinal(speaker: Speaker, text: string, atMs = 0, speechMs: number | null = null): Snapshot {
    if (speaker === "candidate") return this.noteCandidate(text, atMs, true, speechMs);
    this.partial = text;
    if (this.state === "ready" && isFollowUp(text) && (this.lockedRoutineId || this.lockedStoryId)) {
      if (this.lockedRoutineId) return this.applyRoutine(this.lockedRoutineId, text, false, true);
      const detection = detectQuestion(text);
      const kind =
        detection.kind === "general" && this.cue && this.cue.questionKind !== "general"
          ? this.cue.questionKind
          : detection.kind;
      this.early = false;
      return this.lockFollowUp(text, kind, false);
    }
    if (this.state === "ready") this.beginNextQuestion();
    const routineId = matchRoutine(text);
    if (routineId) return this.applyRoutine(routineId, text, false, false);
    const detection = detectQuestion(text);
    const ranked = retrieve(this.stories, detection);
    const top = ranked[0] ?? null;
    const passes = top !== undefined && top !== null && (detection.isQuestion || top.terms.length >= 2);
    this.cue = composeCue(passes ? top : null, text, detection.kind, { early: false, followUp: false });
    this.lockedStoryId = this.cue.status === "ready" ? this.cue.sources[0]?.id ?? null : null;
    this.lockedRoutineId = null;
    this.early = false;
    this.state = "ready";
    this.speech = null;
    return this.snapshot();
  }

  snapshot(): Snapshot {
    return {
      state: this.state,
      partial: this.partial,
      cue: this.cue,
      early: this.early,
      speech: this.speech,
    };
  }

  private beginNextQuestion(): void {
    this.cue = null;
    this.lockedStoryId = null;
    this.lockedRoutineId = null;
    this.early = false;
    this.speech = null;
  }

  private reapplyRoutine(): Snapshot {
    if (!this.lockedRoutineId || !this.cue) return this.snapshot();
    const followUp = this.cue.status === "ready" && this.cue.followUp;
    return this.applyRoutine(this.lockedRoutineId, this.cue.question, this.early, followUp);
  }

  private applyRoutine(id: RoutineId, text: string, early: boolean, followUp: boolean): Snapshot {
    const item = this.routine.find((answer) => answer.id === id);
    const story = item?.storyId
      ? this.stories.find((candidate) => candidate.id === item.storyId && candidate.confirmed) ?? null
      : null;
    this.cue = item
      ? composeRoutineCue(item, story, text, { early, followUp })
      : composeRoutineCue(
          { id, prompt: id, answer: "", storyId: null },
          null,
          text,
          { early, followUp },
        );
    this.lockedRoutineId = id;
    this.lockedStoryId = story?.id ?? null;
    this.early = early;
    this.state = early ? "hearing" : "ready";
    if (!early) this.speech = null;
    return this.snapshot();
  }

  private lockFollowUp(text: string, kind: Cue["questionKind"], early: boolean): Snapshot {
    const story = this.stories.find((item) => item.id === this.lockedStoryId && item.confirmed);
    if (!story) {
      this.lockedStoryId = null;
      return this.pushFinal("interviewer", text);
    }
    const detection = detectQuestion(text);
    const ranked = retrieve([story], { ...detection, kind, isQuestion: true });
    const match = ranked[0] ?? { story, score: 1, terms: [] };
    this.cue = composeCue(match, text, kind, { early, followUp: true });
    this.early = early;
    this.state = early ? "hearing" : "ready";
    return this.snapshot();
  }

  private noteCandidate(text: string, atMs: number, final: boolean, speechMs: number | null = null): Snapshot {
    if (this.candidateStartedAt === null) this.candidateStartedAt = atMs;
    const duration = final ? (speechMs ?? Math.max(0, atMs - this.candidateStartedAt)) : null;
    if (final) this.candidateStartedAt = null;
    this.speech = reflect(text, this.cue, duration);
    if (this.state === "idle") this.state = "listening";
    return this.snapshot();
  }
}
