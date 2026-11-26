export type QuestionKind = "behavioral" | "coding" | "system_design" | "general";

export type RoutineId =
  | "about"
  | "why_role"
  | "why_leave"
  | "strength"
  | "weakness"
  | "future"
  | "salary"
  | "ask";

export interface RoutineAnswer {
  id: RoutineId;
  prompt: string;
  answer: string;
  storyId: string | null;
}

export type Speaker = "interviewer" | "candidate";

export interface Story {
  id: string;
  title: string;
  claim: string;
  situation: string;
  action: string;
  result: string;
  metric: string;
  competencies: string[];
  willNotClaim: string[];
  codeNote: string;
  kinds: QuestionKind[];
  confirmed: boolean;
  updatedAt: number;
}

export interface Detection {
  text: string;
  isQuestion: boolean;
  confidence: number;
  kind: QuestionKind;
  wordCount: number;
}

export interface RankedStory {
  story: Story;
  score: number;
  terms: string[];
}

export interface CueSource {
  id: string;
  title: string;
  fields: Array<"claim" | "situation" | "action" | "result" | "metric" | "codeNote">;
}

export interface CueReady {
  status: "ready";
  claim: string;
  beats: [string, string, string];
  beatLabels: ["What was true", "What you did", "What changed"];
  number: string | null;
  sources: CueSource[];
  withheld: string[];
  matchedTerms: string[];
  question: string;
  questionKind: QuestionKind;
  followUp: boolean;
  early: boolean;
  codeNote: string | null;
  showBeats: boolean;
}

export interface CueEmpty {
  status: "no_story";
  question: string;
  questionKind: QuestionKind;
  followUp: false;
  early: boolean;
  slots: [
    { label: "What was true"; text: "" },
    { label: "What you did"; text: "" },
    { label: "What changed"; text: "" },
  ];
  notice: "No story on file for this question.";
}

export interface CueMissing {
  status: "missing";
  question: string;
  questionKind: QuestionKind;
  prompt: string;
  followUp: false;
  early: boolean;
  notice: string;
}

export type Cue = CueReady | CueEmpty | CueMissing;

export interface SpeechFlag {
  kind: "filler" | "pace" | "missing_number" | "vague";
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
  cue: Cue | null;
  early: boolean;
  speech: SpeechReport | null;
}
