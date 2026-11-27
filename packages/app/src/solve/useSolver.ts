import type { CapturedImage, CaptureSource } from "@swiftcue/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { providerFor } from "../answer/useAnswers";
import { usePlatform } from "../platform";
import type { AppSettings } from "../settings/model";
import { IDLE_SOLVE, SolveController, type SolveState } from "./controller";
import { prepareImage, type Region } from "./image";

/**
 * The screen solver for the session: capture -> prepare -> solve, one at a time.
 * Keeps the last full capture so a region of it can be solved again.
 */
export function useSolver(settings: AppSettings) {
  const platform = usePlatform();
  const latest = useRef(settings);
  latest.current = settings;
  const [state, setState] = useState<SolveState>(IDLE_SOLVE);
  const [shot, setShot] = useState<CapturedImage | null>(null);
  const [sources, setSources] = useState<CaptureSource[]>([]);
  /** null: the screen under the mouse (desktop) or the current share (browser). */
  const [sourceId, setSourceId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const noteRef = useRef(note);
  noteRef.current = note;
  const sourceRef = useRef(sourceId);
  sourceRef.current = sourceId;
  const controller = useRef<SolveController | null>(null);

  if (!controller.current) {
    controller.current = new SolveController(
      () => providerFor(latest.current),
      (image, text) => {
        const s = latest.current;
        return {
          model: s.mode === "cloud" ? s.cloudModel : s.ollamaVisionModel || s.ollamaModel || "ollama",
          image: { mediaType: image.mediaType, data: image.data },
          language: s.codeLanguage === "auto" ? null : s.codeLanguage,
          note: text,
        };
      },
      setState,
    );
  }
  const solver = controller.current;

  const { aiEnabled, mode } = settings;
  useEffect(() => {
    solver.reset();
  }, [aiEnabled, mode, solver]);
  useEffect(() => () => solver.reset(), [solver]);

  const refreshSources = useCallback(async () => {
    if (platform.screen.mode !== "direct") return;
    const list = await platform.screen.listSources().catch(() => []);
    setSources(list);
    if (sourceRef.current && !list.some((s) => s.id === sourceRef.current)) setSourceId(null);
  }, [platform.screen]);

  /** Captures the chosen source and solves the whole frame. */
  const captureAndSolve = useCallback(async () => {
    solver.capturing();
    let captured: CapturedImage;
    try {
      captured = await platform.screen.capture(sourceRef.current);
    } catch (error) {
      solver.fail(error instanceof Error ? error.message : "The screen could not be captured.");
      return;
    }
    setShot(captured);
    try {
      await solver.solve(await prepareImage(captured), noteRef.current);
    } catch (error) {
      solver.fail(error instanceof Error ? error.message : "The capture could not be prepared.");
    }
  }, [platform.screen, solver]);

  /** Solves part of the last capture. */
  const solveRegion = useCallback(
    async (region: Region) => {
      if (!shot) return;
      try {
        await solver.solve(await prepareImage(shot, region), noteRef.current);
      } catch (error) {
        solver.fail(error instanceof Error ? error.message : "The selection could not be prepared.");
      }
    },
    [shot, solver],
  );

  const clear = useCallback(() => {
    solver.reset();
    setShot(null);
  }, [solver]);

  return { state, shot, sources, sourceId, setSourceId, refreshSources, note, setNote, captureAndSolve, solveRegion, clear, controller: solver };
}

export type Solver = ReturnType<typeof useSolver>;
