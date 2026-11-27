import type { RoutineAnswer, Story } from "@swiftcue/engine";
import type { TranscriptTurn } from "@swiftcue/shared";
import { useEffect, useRef, useState } from "react";
import type { ContextDocument } from "../documents/model";
import type { AppSettings } from "../settings/model";
import { AnswerController, IDLE_ANSWER, type AnswerState } from "./controller";
import { buildProfile } from "./profile";
import { CloudAnswers, OllamaAnswers, type AnswerProvider } from "./providers";

interface Inputs {
  settings: AppSettings;
  stories: Story[];
  routine: RoutineAnswer[];
  documents: ContextDocument[];
  /** Recent transcript, oldest first. */
  recent: () => TranscriptTurn[];
  /** Title of the story the on-device cue matched, if any. */
  matchedStory: () => string | null;
}

/** One AnswerController for the session, always reading the latest settings and profile. */
export function useAnswers(inputs: Inputs) {
  const latest = useRef(inputs);
  latest.current = inputs;
  const [state, setState] = useState<AnswerState>(IDLE_ANSWER);
  const controller = useRef<AnswerController | null>(null);

  if (!controller.current) {
    controller.current = new AnswerController(
      () => providerFor(latest.current.settings),
      (question, kind) => {
        const { settings, stories, routine, documents, recent, matchedStory } = latest.current;
        return {
          model: settings.mode === "cloud" ? settings.cloudModel : settings.ollamaModel || "ollama",
          profile: buildProfile(stories, routine, documents),
          question,
          questionKind: kind,
          recent: recent(),
          matchedStory: matchedStory(),
        };
      },
      setState,
    );
  }

  // Turning answers off, or switching mode, cancels whatever is in flight.
  const { aiEnabled, mode } = inputs.settings;
  useEffect(() => {
    controller.current?.reset();
  }, [aiEnabled, mode]);

  useEffect(() => () => controller.current?.reset(), []);

  return { state, controller: controller.current };
}

export function providerFor(settings: AppSettings): AnswerProvider | null {
  if (!settings.aiEnabled) return null;
  return settings.mode === "cloud"
    ? new CloudAnswers(settings.serverUrl)
    : new OllamaAnswers(settings.ollamaUrl, settings.ollamaModel, undefined, settings.ollamaVisionModel);
}
