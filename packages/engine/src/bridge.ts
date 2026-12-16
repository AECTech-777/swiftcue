import { isFollowUp } from "./questionDetector";
import type { QuestionKind } from "./types";

/**
 * Opening lines: a short, natural sentence the candidate can say the moment a question lands,
 * while the AI answer is still on its way. They are stored in the app, so they appear with no
 * network wait. Each one is neutral: it promises nothing about the candidate's experience, so it
 * fits whatever the real answer says next.
 */
export type BridgeCategory =
  | "greeting"
  | "small_talk"
  | "introduction"
  | "motivation"
  | "strengths"
  | "weakness"
  | "future"
  | "compensation"
  | "their_questions"
  | "behavioral"
  | "coding"
  | "system_design"
  | "follow_up"
  | "opinion"
  | "general";

export const BRIDGES: Record<BridgeCategory, readonly string[]> = {
  greeting: ["Hi, great to meet you, and thanks for having me.", "Hello, thanks for taking the time to meet with me today."],
  small_talk: ["I'm doing well, thank you. I'm glad we could connect today.", "Doing well, thanks for asking. I've been looking forward to this."],
  introduction: ["Sure, I'd be happy to walk you through my background.", "Of course. Let me give you a quick overview of where I am today and how I got here."],
  motivation: ["That's something I've thought about quite a bit.", "Good question. There are a few reasons this role stands out to me."],
  strengths: ["Let me be specific rather than general about that.", "I'd point to a couple of things, and I can give you concrete examples."],
  weakness: ["That's a fair question, and I'll be honest about it.", "Sure. There's one area I've been actively working on."],
  future: ["I've given that some real thought.", "Good question. Let me share where I'd like to grow."],
  compensation: ["I'm happy to talk about that.", "Sure. I'd like to find something that works for both of us."],
  their_questions: ["Yes, I do have a few questions.", "Yes, thank you. There are a couple of things I'd love to learn more about."],
  behavioral: ["Sure, a good example comes to mind.", "Yes, there's one situation that stands out.", "Absolutely. Let me walk you through a specific example."],
  coding: ["Let me make sure I understand the problem first.", "Okay, let me think through the approach out loud.", "Sure. Let me start with the inputs, the outputs and the edge cases."],
  system_design: ["Let me start by clarifying the requirements and the expected scale.", "Sure. I'll begin with the core use cases, then sketch the main components."],
  follow_up: ["Sure, let me expand on that.", "Good question. Let me add some detail there."],
  opinion: ["That's an interesting question. Here's how I see it.", "Good question. My view on that is fairly clear."],
  general: ["Good question. Let me think about that for a moment.", "Sure, let me take that step by step.", "That's a great question."],
};

const RULES: Array<[BridgeCategory, RegExp]> = [
  ["small_talk", /^((hi|hello|hey)( there)?|good (morning|afternoon|evening))?[\s,!.]*(how are you|how's it going|how is it going|how are things|how have you been|how was your (day|weekend|morning))\b/],
  ["greeting", /^(hi|hello|hey|good (morning|afternoon|evening)|nice to meet you|pleasure to meet you|welcome)\b[^?]{0,40}$/],
  ["greeting", /^(can|could) you hear me\b/],
  ["introduction", /tell me about yourself|about yourself|introduce yourself|walk me through your (background|resume|experience)/],
  ["motivation", /why (this|the) (role|job|position|company|team)|why do you want|why are you interested|\bwhy us\b|why here|why are you (leaving|looking)|why did you leave/],
  ["weakness", /\bweakness(es)?\b|area (of|for) improvement|what would you improve/],
  ["strengths", /\bstrengths?\b|\bstrongest\b|what are you (best|good) at/],
  ["future", /where do you see yourself|in (5|five) years|career goals?/],
  ["compensation", /\bsalary\b|\bcompensation\b|pay expectations?/],
  ["their_questions", /questions? for (us|me|the team)|questions? do you have|anything (else )?you want to ask/],
  ["opinion", /what do you think (about|of)|what('s| is) your (opinion|view|take)|how do you feel about/],
];

/** Which kind of opening fits the question. */
export function bridgeCategory(question: string, kind: QuestionKind): BridgeCategory {
  const lower = question.trim().toLowerCase();
  for (const [category, pattern] of RULES) if (pattern.test(lower)) return category;
  if (kind === "behavioral" || kind === "coding" || kind === "system_design") return kind;
  if (isFollowUp(question)) return "follow_up";
  return "general";
}

/**
 * The opening line for a question. `turn` rotates through a category's lines, so the same
 * sentence doesn't open two answers in a row.
 */
export function pickBridge(question: string, kind: QuestionKind, turn: number): { category: BridgeCategory; text: string } {
  const category = bridgeCategory(question, kind);
  const lines = BRIDGES[category];
  return { category, text: lines[Math.abs(Math.floor(turn)) % lines.length]! };
}
