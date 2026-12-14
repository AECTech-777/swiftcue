import { SOLVE_LIMITS, type SolveRequest } from "@swiftcue/shared";
import type { AnswerProvider } from "../answer/providers";
import type { PreparedImage } from "./image";

export interface SolveState {
  status: "idle" | "capturing" | "reading" | "waiting" | "thinking" | "streaming" | "done" | "error";
  text: string;
  /** Preview of what was read. The image stays on this device. */
  image: { url: string; width: number; height: number } | null;
  /** The text read from the image on this device: exactly what was sent. */
  screenText: string;
  /** Milliseconds from the request to the first words of the solution. */
  ttftMs: number | null;
  model: string;
  stopReason: string;
  error: string;
  /** Counts captures, so views can tell a new solution from an update to the current one. */
  run: number;
}

export const IDLE_SOLVE: SolveState = {
  status: "idle",
  text: "",
  image: null,
  screenText: "",
  ttftMs: null,
  model: "",
  stopReason: "",
  error: "",
  run: 0,
};

/** Fewer characters than this: the capture held no readable problem. */
const MIN_SCREEN_TEXT = 12;

/**
 * Keeps exactly one screen solve in flight. A new capture cancels the one before it.
 * Each solve reads the image's text on this device first; only that text is sent.
 */
export class SolveController {
  private state: SolveState = IDLE_SOLVE;
  private run: { id: number; controller: AbortController } | null = null;
  private nextId = 1;

  constructor(
    private readonly provider: () => AnswerProvider | null,
    /** Reads the text in the image, on this device. */
    private readonly read: (image: PreparedImage) => Promise<string>,
    private readonly request: (screenText: string, note: string) => SolveRequest,
    private readonly onChange: (state: SolveState) => void,
    private readonly now: () => number = () => performance.now(),
  ) {}

  snapshot(): SolveState {
    return this.state;
  }

  /** A capture started: cancel the previous solve and show progress. */
  capturing() {
    this.cancel();
    this.set({ ...IDLE_SOLVE, status: "capturing", run: this.state.run + 1 });
  }

  /** The capture failed before anything was sent. */
  fail(message: string) {
    this.cancel();
    this.set({ ...this.state, status: "error", error: message, text: "" });
  }

  async solve(image: PreparedImage, note = ""): Promise<void> {
    this.cancel();
    const run = this.state.status === "capturing" ? this.state.run : this.state.run + 1;
    const preview = { url: image.url, width: image.width, height: image.height };
    const provider = this.provider();
    if (!provider) {
      this.set({ ...IDLE_SOLVE, run, image: preview, status: "error", error: "AI is off. Turn on AI answers in Settings to solve screenshots." });
      return;
    }
    const id = this.nextId++;
    const controller = new AbortController();
    this.run = { id, controller };
    const started = this.now();
    const current = () => this.run?.id === id;
    this.set({ ...IDLE_SOLVE, run, image: preview, status: "reading" });

    try {
      const screenText = tidyScreenText(await this.read(image));
      if (!current()) return;
      if (screenText.replace(/\s+/g, "").length < MIN_SCREEN_TEXT) {
        this.set({ ...this.state, status: "error", error: "No text could be read from the capture. Select the problem more tightly, or zoom in and capture again." });
        return;
      }
      this.set({ ...this.state, status: "waiting", screenText });
      await provider.solve(
        this.request(screenText, note),
        {
          onThinking: () => {
            if (current() && this.state.status === "waiting") this.set({ ...this.state, status: "thinking" });
          },
          onDelta: (text) => {
            if (!current()) return;
            this.set({
              ...this.state,
              status: "streaming",
              text: this.state.text + text,
              ttftMs: this.state.ttftMs ?? Math.round(this.now() - started),
            });
          },
          onDone: ({ stopReason, model }) => {
            if (current()) this.set({ ...this.state, status: "done", stopReason, model });
          },
        },
        controller.signal,
      );
      if (current() && this.state.status !== "done") this.set({ ...this.state, status: "done" });
    } catch (error) {
      if (!current() || controller.signal.aborted) return;
      this.set({ ...this.state, status: "error", error: error instanceof Error ? error.message : "The screenshot could not be solved." });
    } finally {
      if (current()) this.run = null;
    }
  }

  /** Stops the solve in progress and keeps what has arrived. */
  stop() {
    if (!this.run) return;
    this.cancel();
    const busy = ["capturing", "reading", "waiting", "thinking", "streaming"].includes(this.state.status);
    if (busy) this.set({ ...this.state, status: this.state.text ? "done" : "idle", stopReason: "stopped" });
  }

  reset() {
    this.cancel();
    this.set({ ...IDLE_SOLVE, run: this.state.run });
  }

  private cancel() {
    this.run?.controller.abort();
    this.run = null;
  }

  private set(state: SolveState) {
    this.state = state;
    this.onChange(state);
  }
}

/** Trims OCR output: no trailing spaces or runs of blank lines, and within the server's limit. */
export function tidyScreenText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, SOLVE_LIMITS.textChars);
}
