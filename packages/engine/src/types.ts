export type QuestionKind = "behavioral" | "coding" | "system_design" | "general";

export type Speaker = "interviewer" | "candidate";

export interface Detection {
  text: string;
  isQuestion: boolean;
  confidence: number;
  kind: QuestionKind;
  wordCount: number;
}

/** The interviewer's question, as the engine heard it. */
export interface AskedQuestion {
  text: string;
  kind: QuestionKind;
  /** A short follow-up to the previous question, such as "Why?" or "What would you change about that?". */
  followUp: boolean;
}

export interface SpeechFlag {
  kind: "filler" | "pace" | "vague";
  detail: string;
  evidence: string;
}

export interface SpeechReport {
  flags: SpeechFlag[];
  words: number;
  wordsPerMinute: number | null;
}

export type SessionState = "idle" | "listening" | "hearing" | "ready";

export interface Snapshot {
  state: SessionState;
  partial: string;
  /** The current question: while it is being asked (early) or once it is finished. */
  question: AskedQuestion | null;
  early: boolean;
  speech: SpeechReport | null;
}
