import { mergeRoutine, type RoutineAnswer, type Story } from "@swiftcue/engine";
import type { KeyValueStore } from "./platform";

export async function loadStories(store: KeyValueStore): Promise<Story[]> {
  const raw = await store.load("stories");
  return Array.isArray(raw) ? (raw as Story[]) : [];
}

export function saveStories(store: KeyValueStore, stories: Story[]): Promise<void> {
  return store.save("stories", stories);
}

export async function loadRoutine(store: KeyValueStore): Promise<RoutineAnswer[]> {
  return mergeRoutine(await store.load("routine"));
}

export function saveRoutine(store: KeyValueStore, routine: RoutineAnswer[]): Promise<void> {
  return store.save("routine", mergeRoutine(routine));
}
