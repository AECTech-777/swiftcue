import type { TranscriptTurn } from "@swiftcue/shared";
import { useEffect, useRef, useState } from "react";
import type { ContextDocument } from "../documents/model";
import type { AppSettings } from "../settings/model";
import { AnswerController, IDLE_ANSWER, type AnswerState } from "./controller";
import { buildProfile } from "./profile";
import { ServerAnswers, type AnswerProvider } from "./providers";

interface Inputs {
  settings: AppSettings;
  documents: ContextDocument[];
  /** Recent transcript, oldest first. */
  recent: () => TranscriptTurn[];
}

/** One AnswerController for the session, always reading the latest settings and documents. */
export function useAnswers(inputs: Inputs) {
  const latest = useRef(inputs);
  latest.current = inputs;
  const [state, setState] = useState<AnswerState>(IDLE_ANSWER);
  const controller = useRef<AnswerController | null>(null);

  if (!controller.current) {
    controller.current = new AnswerController(
      () => providerFor(latest.current.settings),
      (question, kind, opener) => {
        const { documents, recent } = latest.current;
        return { profile: buildProfile(documents), question, questionKind: kind, recent: recent(), ...(opener ? { opener } : {}) };
      },
      setState,
      undefined,
      () => latest.current.settings.openingLines,
    );
  }

  // Turning answers off, or moving to another server, cancels whatever is in flight.
  const { aiEnabled, serverUrl } = inputs.settings;
  useEffect(() => {
    controller.current?.reset();
  }, [aiEnabled, serverUrl]);

  useEffect(() => () => controller.current?.reset(), []);

  return { state, controller: controller.current };
}

/** The SwiftCue server, when answers are on. */
export function providerFor(settings: AppSettings): AnswerProvider | null {
  return settings.aiEnabled ? new ServerAnswers(settings.serverUrl) : null;
}
