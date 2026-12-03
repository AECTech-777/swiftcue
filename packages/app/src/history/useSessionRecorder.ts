import type { AnswerDelivery, QuestionKind, Speaker } from "@swiftcue/engine";
import { useCallback, useEffect, useRef, useState } from "react";
import { isEmpty, newSession, type SessionRecord } from "./model";

/** After this long without activity, the next activity starts a new session. */
const IDLE_SPLIT_MS = 30 * 60_000;
const SAVE_DELAY_MS = 500;

/**
 * Records the live session as it happens: transcript, questions with the cue and AI answer,
 * screen solutions, and how each of your answers was delivered.
 * Saved as you go (so a crash loses at most half a second); a session ends with Clear,
 * after 30 idle minutes, or when SwiftCue closes.
 */
export function useSessionRecorder(mode: "cloud" | "local", onSave: (session: SessionRecord) => void) {
  const current = useRef<SessionRecord | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [deliveries, setDeliveries] = useState<AnswerDelivery[]>([]);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const session = current.current;
    if (session && !isEmpty(session)) saveRef.current(structuredClone(session));
  }, []);

  /** The open session, starting one if needed, marked active now. */
  const touch = useCallback(() => {
    const now = Date.now();
    if (current.current && now - current.current.endedAt > IDLE_SPLIT_MS) {
      flush();
      current.current = null;
      setDeliveries([]);
    }
    current.current ??= newSession(modeRef.current, now);
    current.current.endedAt = now;
    if (!timer.current) timer.current = setTimeout(flush, SAVE_DELAY_MS);
    return current.current;
  }, [flush]);

  useEffect(() => {
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
      flush();
    };
  }, [flush]);

  return {
    deliveries,
    line: useCallback(
      (speaker: Speaker, text: string) => {
        touch().lines.push({ speaker, text, at: Date.now() });
      },
      [touch],
    ),
    delivery: useCallback(
      (delivery: AnswerDelivery) => {
        touch().deliveries.push(delivery);
        setDeliveries((list) => [...list, delivery]);
      },
      [touch],
    ),
    question: useCallback(
      (question: string, kind: QuestionKind, story: string | null, claim: string | null) => {
        const session = touch();
        const last = session.questions.at(-1);
        // The same question settling again (a follow-up edit) updates it instead of adding one.
        if (last && last.question === question) Object.assign(last, { kind, story, claim });
        else session.questions.push({ at: Date.now(), question, kind, story, claim, answer: "", answerModel: "" });
      },
      [touch],
    ),
    answer: useCallback(
      (question: string, text: string, model: string) => {
        const session = touch();
        const target = [...session.questions].reverse().find((q) => q.question === question) ?? session.questions.at(-1);
        if (target) Object.assign(target, { answer: text, answerModel: model });
        else session.questions.push({ at: Date.now(), question, kind: "general", story: null, claim: null, answer: text, answerModel: model });
      },
      [touch],
    ),
    solve: useCallback(
      (text: string) => {
        touch().solves.push({ at: Date.now(), text });
      },
      [touch],
    ),
    /** Closes the session (Clear). The next activity starts a new one. */
    end: useCallback(() => {
      flush();
      current.current = null;
      setDeliveries([]);
    }, [flush]),
  };
}
