import type { Story } from "./types";

export function confirmBlock(story: Pick<Story, "claim" | "situation" | "action" | "result">): string | null {
  if (!story.claim.trim()) return "Write the one sentence you actually want to say.";
  const beats = [story.situation, story.action, story.result].filter((part) => part.trim());
  if (beats.length === 0) return "Add what was true, what you did, or what changed.";
  return null;
}
