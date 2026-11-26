import { isStoryPrompt } from "./questionDetector";
import type { RoutineAnswer, RoutineId } from "./types";

const ITEMS: Array<{ id: RoutineId; prompt: string; patterns: RegExp[] }> = [
  {
    id: "about",
    prompt: "Tell me about yourself",
    patterns: [/tell me about yourself/, /\babout yourself\b/, /introduce yourself/, /walk me through your (background|resume|experience)/],
  },
  {
    id: "why_role",
    prompt: "Why this role",
    patterns: [/why (this|the) (role|job|position|company|team)/, /why do you want (this|the|to)/, /why are you interested/, /\bwhy us\b/, /why here/],
  },
  {
    id: "why_leave",
    prompt: "Why are you leaving",
    patterns: [/why are you leaving/, /why did you leave/, /why are you looking/, /why do you want to leave/],
  },
  {
    id: "strength",
    prompt: "What is a strength",
    patterns: [/\bstrengths?\b/, /what are you (best|good) at/, /\bstrongest\b/],
  },
  {
    id: "weakness",
    prompt: "What is a weakness",
    patterns: [/\bweaknesses?\b/, /area (of|for) improvement/, /what would you improve/],
  },
  {
    id: "future",
    prompt: "Where do you see yourself",
    patterns: [/where do you see yourself/, /in (5|five) years/, /career goals?/],
  },
  {
    id: "salary",
    prompt: "What are your salary expectations",
    patterns: [/\bsalary\b/, /\bcompensation\b/, /pay expectations?/, /how much (do you|are you)/],
  },
  {
    id: "ask",
    prompt: "What will you ask them",
    patterns: [/questions? for (us|me|the team)/, /questions? do you have/, /anything (else )?you want to ask/],
  },
];

export function routineCatalog(): RoutineAnswer[] {
  return ITEMS.map((item) => ({ id: item.id, prompt: item.prompt, answer: "", storyId: null }));
}

export function mergeRoutine(saved: unknown): RoutineAnswer[] {
  const rows = Array.isArray(saved) ? saved : [];
  return routineCatalog().map((item) => {
    const found = rows.find((row) => row && typeof row === "object" && (row as { id?: string }).id === item.id) as
      | { answer?: unknown; storyId?: unknown }
      | undefined;
    return {
      ...item,
      answer: typeof found?.answer === "string" ? found.answer : "",
      storyId: typeof found?.storyId === "string" && found.storyId ? found.storyId : null,
    };
  });
}

export function matchRoutine(text: string): RoutineId | null {
  const lower = text.trim().toLowerCase();
  if (!lower || isStoryPrompt(lower)) return null;
  const hit = ITEMS.find((item) => item.patterns.some((pattern) => pattern.test(lower)));
  return hit?.id ?? null;
}

export function routineBlock(answer: string): string | null {
  if (!answer.trim()) return "Write this answer. It is required with or without a story.";
  return null;
}

export function missingRoutine(items: RoutineAnswer[]): RoutineAnswer[] {
  return items.filter((item) => routineBlock(item.answer));
}
