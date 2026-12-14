import { detectQuestion, isCommonQuestion, isFollowUp } from "./questionDetector";
import { reflect } from "./speechReflection";
import type { AskedQuestion, Snapshot, Speaker, SpeechReport } from "./types";

/**
 * On-device session: hears the interviewer's questions and checks the candidate's delivery.
 * Synchronous, and makes no network calls. The answer itself comes from the server.
 */
export class LocalPipeline {
  private partial = "";
  private question: AskedQuestion | null = null;
  private early = false;
  private speech: SpeechReport | null = null;
  private state: Snapshot["state"] = "idle";
  private candidateStartedAt: number | null = null;

  reset(): Snapshot {
    this.partial = "";
    this.question = null;
    this.early = false;
    this.speech = null;
    this.state = "idle";
    this.candidateStartedAt = null;
    return this.snapshot();
  }

  markListening(): Snapshot {
    if (this.state === "idle") this.state = "listening";
    return this.snapshot();
  }

  pushPartial(speaker: Speaker, text: string, atMs = 0): Snapshot {
    if (speaker === "candidate") return this.noteCandidate(text, atMs, false);
    this.partial = text;
    if (this.state === "ready" && this.question && isFollowUp(text)) {
      this.question = { text, kind: this.question.kind, followUp: true };
      this.early = true;
      this.state = "hearing";
      return this.snapshot();
    }
    if (this.state === "ready") this.beginNextQuestion();
    const detection = detectQuestion(text);
    if (isCommonQuestion(text) || (detection.isQuestion && detection.wordCount >= 4)) {
      this.question = { text, kind: detection.kind, followUp: false };
      this.early = true;
      this.state = "hearing";
    } else {
      this.question = null;
      this.early = false;
      this.state = "listening";
    }
    return this.snapshot();
  }

  /**
   * A settled utterance. speechMs: how long it took to say, from the transcriber's timestamps.
   * Without it, pace is estimated from when the first partial words arrived.
   */
  pushFinal(speaker: Speaker, text: string, atMs = 0, speechMs: number | null = null): Snapshot {
    if (speaker === "candidate") return this.noteCandidate(text, atMs, true, speechMs);
    this.partial = text;
    // A follow-up refers to a settled question: the last one, or one already heard as a follow-up.
    const settled = this.state === "ready" || (this.early && this.question?.followUp) ? this.question : null;
    const detection = detectQuestion(text);
    if (settled && isFollowUp(text)) {
      const kind = detection.kind === "general" && settled.kind !== "general" ? settled.kind : detection.kind;
      this.question = { text, kind, followUp: true };
    } else {
      this.question = { text, kind: detection.kind, followUp: false };
    }
    this.early = false;
    this.state = "ready";
    this.speech = null;
    return this.snapshot();
  }

  snapshot(): Snapshot {
    return {
      state: this.state,
      partial: this.partial,
      question: this.question,
      early: this.early,
      speech: this.speech,
    };
  }

  private beginNextQuestion(): void {
    this.question = null;
    this.early = false;
    this.speech = null;
  }

  private noteCandidate(text: string, atMs: number, final: boolean, speechMs: number | null = null): Snapshot {
    if (this.candidateStartedAt === null) this.candidateStartedAt = atMs;
    const duration = final ? (speechMs ?? Math.max(0, atMs - this.candidateStartedAt)) : null;
    if (final) this.candidateStartedAt = null;
    this.speech = reflect(text, duration);
    if (this.state === "idle") this.state = "listening";
    return this.snapshot();
  }
}
