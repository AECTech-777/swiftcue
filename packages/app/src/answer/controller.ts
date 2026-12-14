import { contentTokens, detectQuestion, isCommonQuestion, isFollowUp, type QuestionKind } from "@swiftcue/engine";
import type { AnswerRequest } from "@swiftcue/shared";
import type { AnswerProvider } from "./providers";

export interface AnswerState {
  status: "idle" | "waiting" | "streaming" | "done" | "error";
  question: string;
  text: string;
  /** Started from the question while it was still being asked. */
  early: boolean;
  /** Milliseconds from when the answer was requested to its first words. */
  ttftMs: number | null;
  model: string;
  stopReason: string;
  error: string;
}

export const IDLE_ANSWER: AnswerState = {
  status: "idle",
  question: "",
  text: "",
  early: false,
  ttftMs: null,
  model: "",
  stopReason: "",
  error: "",
};

/**
 * A partial question may start an answer early once it has this many meaningful words.
 * Counting all words would fire on boilerplate ("Tell me about a time you...").
 */
const EARLY_MIN_CONTENT = 3;
/** An early answer is kept while the question it answered covers this much of the current one. */
const SAME_QUESTION = 0.7;
/** At most this many early restarts per utterance, so a long question can't run up the bill. */
const EARLY_RESTARTS = 2;

interface Run {
  id: number;
  question: string;
  controller: AbortController;
}

/**
 * Decides when to generate, and keeps exactly one answer in flight.
 * - A partial question with enough meaningful words starts an answer early. If later words
 *   change the question, the early answer is restarted (a bounded number of times).
 * - When the question finishes, the early answer is kept if it was the same question;
 *   otherwise it is cancelled and a new one starts.
 * - A new question always cancels the previous answer.
 */
export class AnswerController {
  private state: AnswerState = IDLE_ANSWER;
  private run: Run | null = null;
  private nextId = 1;
  /** Early starts made for the utterance in progress. */
  private earlyStarts = 0;

  constructor(
    private readonly provider: () => AnswerProvider | null,
    private readonly request: (question: string, kind: QuestionKind) => AnswerRequest,
    private readonly onChange: (state: AnswerState) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** Words heard from the interviewer. */
  heard(text: string, final: boolean): void {
    const question = text.trim();
    if (!question) return;
    if (!final) {
      const common = isCommonQuestion(question);
      if (!common && (!detectQuestion(question).isQuestion || contentTokens(question).length < EARLY_MIN_CONTENT)) return;
      const inFlight = this.earlyStarts > 0 && this.state.early ? this.state.question : null;
      // Keep the early answer while the question is still the same; refresh it when new words change it.
      if (inFlight && sameQuestion(inFlight, question)) return;
      if (this.earlyStarts > EARLY_RESTARTS) return;
      this.earlyStarts += 1;
      this.start(question, true);
      return;
    }
    this.earlyStarts = 0;
    // The early answer may already be finished by the time the question is: keep it either way.
    const early = this.state.early && this.state.status !== "error" && this.state.status !== "idle" ? this.state.question : null;
    if (!isAnswerable(question)) return;
    if (early && sameQuestion(early, question)) {
      this.set({ ...this.state, question, early: true });
      return;
    }
    this.start(question, false);
  }

  /** A typed question, or "Regenerate". */
  ask(question: string): void {
    this.earlyStarts = 0;
    if (question.trim()) this.start(question.trim(), false);
  }

  regenerate(): void {
    if (this.state.question) this.ask(this.state.question);
  }

  stop(): void {
    this.cancel();
    if (this.state.status === "waiting" || this.state.status === "streaming") {
      this.set({ ...this.state, status: this.state.text ? "done" : "idle", stopReason: "stopped" });
    }
  }

  reset(): void {
    this.cancel();
    this.earlyStarts = 0;
    this.set(IDLE_ANSWER);
  }

  snapshot(): AnswerState {
    return this.state;
  }

  private start(question: string, early: boolean): void {
    const provider = this.provider();
    this.cancel();
    if (!provider) {
      this.set(IDLE_ANSWER);
      return;
    }
    const run: Run = { id: this.nextId++, question, controller: new AbortController() };
    this.run = run;
    const started = this.now();
    const live = () => this.run?.id === run.id;
    this.set({ ...IDLE_ANSWER, status: "waiting", question, early });

    const kind = detectQuestion(question).kind;
    void provider
      .stream(
        this.request(question, kind),
        {
          onDelta: (delta) => {
            if (!live()) return;
            const first = this.state.status === "waiting";
            this.set({
              ...this.state,
              status: "streaming",
              text: this.state.text + delta,
              ttftMs: first ? Math.round(this.now() - started) : this.state.ttftMs,
            });
          },
          onDone: ({ stopReason, model }) => {
            if (!live()) return;
            this.set({ ...this.state, status: "done", stopReason, model });
          },
        },
        run.controller.signal,
      )
      .then(
        () => {
          if (live() && this.state.status !== "done") this.set({ ...this.state, status: "done" });
          if (live()) this.run = null;
        },
        (error: unknown) => {
          if (!live()) return;
          this.run = null;
          this.set({ ...this.state, status: "error", error: error instanceof Error ? error.message : "The answer failed." });
        },
      );
  }

  private cancel(): void {
    this.run?.controller.abort();
    this.run = null;
  }

  private set(state: AnswerState): void {
    this.state = state;
    this.onChange(state);
  }
}

/**
 * Questions worth an answer: real questions, common prompts ("Tell me about yourself"), and
 * short follow-ups. The engine's follow-up check is loose on purpose;
 * an answer costs money, so a follow-up must also look like a question.
 */
export function isAnswerable(text: string): boolean {
  if (detectQuestion(text).isQuestion || isCommonQuestion(text)) return true;
  return isFollowUp(text) && /(\?\s*$)|^(why|how|what|which|when|where|who|can|could|would|and|so)\b/i.test(text.trim());
}

/** True when the finished question is the one the early answer was started for. */
export function sameQuestion(early: string, final: string): boolean {
  const a = new Set(contentTokens(early));
  const b = contentTokens(final);
  if (a.size === 0 || b.length === 0) return early.trim().toLowerCase() === final.trim().toLowerCase();
  const shared = b.filter((token) => a.has(token)).length;
  return shared / new Set(b).size >= SAME_QUESTION;
}
