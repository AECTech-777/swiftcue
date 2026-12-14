import type { Detection, QuestionKind } from "./types";
import { wordCount } from "./text";

const BEHAVIORAL = [
  "tell me about a time",
  "tell me about a situation",
  "describe a time",
  "give me an example",
  "walk me through a time",
  "have you ever",
  "a time when",
];

const CODING = [
  "implement",
  "algorithm",
  "complexity",
  "debug",
  "write a function",
  "data structure",
  "big o",
  "leetcode",
  "code this",
  "runtime",
  "write code",
];

const DESIGN = [
  "system design",
  "how would you design",
  "architect",
  "scale this",
  "scalability",
  "how would you build",
];

/**
 * The questions nearly every interview asks. Several are not phrased as questions
 * ("Tell me about yourself"), so the general detector would miss them.
 */
const COMMON = [
  /tell me about yourself/,
  /\babout yourself\b/,
  /introduce yourself/,
  /walk me through your (background|resume|experience)/,
  /why (this|the) (role|job|position|company|team)/,
  /why do you want (this|the|to)/,
  /why are you interested/,
  /\bwhy us\b/,
  /why here/,
  /why are you leaving/,
  /why did you leave/,
  /why are you looking/,
  /why do you want to leave/,
  /\bstrengths?\b/,
  /what are you (best|good) at/,
  /\bstrongest\b/,
  /\bweakness(es)?\b/,
  /area (of|for) improvement/,
  /what would you improve/,
  /where do you see yourself/,
  /in (5|five) years/,
  /career goals?/,
  /\bsalary\b/,
  /\bcompensation\b/,
  /pay expectations?/,
  /questions? for (us|me|the team)/,
  /questions? do you have/,
  /anything (else )?you want to ask/,
];

/** A common interview question, such as "Tell me about yourself" or "What is your biggest weakness". */
export function isCommonQuestion(text: string): boolean {
  const lower = text.trim().toLowerCase();
  if (!lower || isSpecificPrompt(lower)) return false;
  return COMMON.some((pattern) => pattern.test(lower));
}

const LEADING =
  /^(what|why|how|when|where|who|which|can|could|would|did|do|tell|describe|walk|give|have)\b/i;

export function detectQuestion(text: string): Detection {
  const raw = text.trim();
  const lower = raw.toLowerCase();
  const words = wordCount(raw);
  let confidence = 0;

  if (/[?？]\s*$/.test(raw)) confidence += 0.5;
  if (LEADING.test(raw)) confidence += 0.3;
  if (BEHAVIORAL.some((phrase) => lower.includes(phrase))) confidence += 0.35;
  if (words >= 6) confidence += 0.1;
  confidence = Math.min(1, confidence);

  const kind = kindOf(lower);
  const isQuestion = confidence >= 0.45 && words >= 1;

  return {
    text: raw,
    isQuestion,
    confidence,
    kind,
    wordCount: words,
  };
}

function kindOf(lower: string): QuestionKind {
  if (CODING.some((phrase) => lower.includes(phrase))) return "coding";
  if (DESIGN.some((phrase) => lower.includes(phrase))) return "system_design";
  if (BEHAVIORAL.some((phrase) => lower.includes(phrase))) return "behavioral";
  return "general";
}

/** Behavioral, coding or design wording: a specific question rather than a common one. */
export function isSpecificPrompt(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    BEHAVIORAL.some((phrase) => lower.includes(phrase)) ||
    CODING.some((phrase) => lower.includes(phrase)) ||
    DESIGN.some((phrase) => lower.includes(phrase))
  );
}

export function isFollowUp(text: string): boolean {
  const raw = text.trim();
  const lower = raw.toLowerCase();
  const words = wordCount(raw);
  if (words === 0 || words > 8) return false;
  if (BEHAVIORAL.some((phrase) => lower.includes(phrase))) return false;
  if (CODING.some((phrase) => lower.includes(phrase))) return false;
  if (DESIGN.some((phrase) => lower.includes(phrase))) return false;
  if (words <= 3 && /^(why|how|what|and|then|so)\b/i.test(raw)) return true;
  return /\b(that|this|same|it|there)\b/i.test(raw);
}
