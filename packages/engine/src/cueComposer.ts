import type { Cue, CueEmpty, CueMissing, CueReady, QuestionKind, RankedStory, RoutineAnswer, Story } from "./types";
import { firstSentence, normalize } from "./text";

const BEAT_LABELS: CueReady["beatLabels"] = ["What was true", "What you did", "What changed"];

export function composeCue(
  match: RankedStory | null,
  question: string,
  kind: QuestionKind,
  options: { early: boolean; followUp: boolean },
): Cue {
  if (!match) return emptyCue(question, kind, options.early);
  return readyCue(match, question, kind, options);
}

function readyCue(
  match: RankedStory,
  question: string,
  kind: QuestionKind,
  options: { early: boolean; followUp: boolean },
): CueReady {
  const story = match.story;
  const situation = speakable(story.situation);
  const action = speakable(story.action);
  const result = speakable(story.result);
  const claim = normalize(story.claim);
  const metric = normalize(story.metric);
  const codeNote = normalize(story.codeNote);

  assertOwned(claim, story.claim);
  assertOwned(situation, story.situation);
  assertOwned(action, story.action);
  assertOwned(result, story.result);
  if (metric) assertOwned(metric, story.metric);
  if (codeNote) assertOwned(codeNote, story.codeNote);

  const withheld = story.willNotClaim
    .map((item) => normalize(item))
    .filter((item) => item && question.toLowerCase().includes(item.toLowerCase()));

  const fields: CueReady["sources"][number]["fields"] = ["claim", "situation", "action", "result"];
  if (metric) fields.push("metric");
  if (codeNote) fields.push("codeNote");

  return {
    status: "ready",
    claim,
    beats: [situation, action, result],
    beatLabels: BEAT_LABELS,
    number: metric || null,
    sources: [
      {
        id: story.id,
        title: story.title,
        fields,
      },
    ],
    withheld,
    matchedTerms: match.terms,
    question,
    questionKind: kind,
    followUp: options.followUp,
    early: options.early,
    codeNote: codeNote || null,
    showBeats: true,
  };
}

export function composeRoutineCue(
  item: RoutineAnswer,
  story: Story | null,
  question: string,
  options: { early: boolean; followUp: boolean },
): Cue {
  const answer = normalize(item.answer);
  if (!answer) return missingCue(item, question, options.early);
  assertOwned(answer, item.answer);

  if (!story) {
    return {
      status: "ready",
      claim: answer,
      beats: ["", "", ""],
      beatLabels: BEAT_LABELS,
      number: null,
      sources: [{ id: item.id, title: item.prompt, fields: ["claim"] }],
      withheld: [],
      matchedTerms: [],
      question,
      questionKind: "general",
      followUp: options.followUp,
      early: options.early,
      codeNote: null,
      showBeats: false,
    };
  }

  const situation = speakable(story.situation);
  const action = speakable(story.action);
  const result = speakable(story.result);
  const metric = normalize(story.metric);
  assertOwned(situation, story.situation);
  assertOwned(action, story.action);
  assertOwned(result, story.result);
  if (metric) assertOwned(metric, story.metric);

  const withheld = story.willNotClaim
    .map((phrase) => normalize(phrase))
    .filter((phrase) => phrase && question.toLowerCase().includes(phrase.toLowerCase()));
  const fields: CueReady["sources"][number]["fields"] = ["situation", "action", "result"];
  if (metric) fields.push("metric");

  return {
    status: "ready",
    claim: answer,
    beats: [situation, action, result],
    beatLabels: BEAT_LABELS,
    number: metric || null,
    sources: [
      { id: item.id, title: item.prompt, fields: ["claim"] },
      { id: story.id, title: story.title, fields },
    ],
    withheld,
    matchedTerms: [],
    question,
    questionKind: "general",
    followUp: options.followUp,
    early: options.early,
    codeNote: null,
    showBeats: true,
  };
}

function missingCue(item: RoutineAnswer, question: string, early: boolean): CueMissing {
  return {
    status: "missing",
    question,
    questionKind: "general",
    prompt: item.prompt,
    followUp: false,
    early,
    notice: `Write the answer for “${item.prompt}.” A story does not replace it.`,
  };
}

function emptyCue(question: string, kind: QuestionKind, early: boolean): CueEmpty {
  return {
    status: "no_story",
    question,
    questionKind: kind,
    followUp: false,
    early,
    slots: [
      { label: "What was true", text: "" },
      { label: "What you did", text: "" },
      { label: "What changed", text: "" },
    ],
    notice: "No story on file for this question.",
  };
}

function speakable(text: string): string {
  return firstSentence(text);
}

function assertOwned(value: string, source: string): void {
  if (!value) return;
  if (!normalize(source).includes(value)) {
    throw new Error("Cue text is not taken from the confirmed story.");
  }
}

export function storyOwnsCue(story: Story, cue: Cue): boolean {
  if (cue.status !== "ready") return false;
  const blob = [story.claim, story.situation, story.action, story.result, story.metric, story.codeNote]
    .map((part) => normalize(part))
    .join("\n");
  const pieces = [cue.claim, ...cue.beats, cue.number ?? "", cue.codeNote ?? ""].filter(Boolean);
  return pieces.every((piece) => blob.includes(piece));
}
