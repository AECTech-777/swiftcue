import type { SolveRequest } from "@swiftcue/shared";
import type { AnswerProvider } from "../answer/providers";
import type { PreparedImage } from "./image";

export interface SolveState {
  status: "idle" | "capturing" | "waiting" | "thinking" | "streaming" | "done" | "error";
  text: string;
  /** Preview of what was sent. */
  image: { url: string; width: number; height: number } | null;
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
  ttftMs: null,
  model: "",
  stopReason: "",
  error: "",
  run: 0,
};

/** Keeps exactly one screen solve in flight. A new capture cancels the one before it. */
export class SolveController {
  private state: SolveState = IDLE_SOLVE;
  private run: { id: number; controller: AbortController } | null = null;
  private nextId = 1;

  constructor(
    private readonly provider: () => AnswerProvider | null,
    private readonly request: (image: PreparedImage, note: string) => SolveRequest,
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
    this.set({ ...IDLE_SOLVE, run, image: preview, status: "waiting" });

    try {
      await provider.solve(
        this.request(image, note),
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
    const busy = this.state.status === "waiting" || this.state.status === "thinking" || this.state.status === "streaming" || this.state.status === "capturing";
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
