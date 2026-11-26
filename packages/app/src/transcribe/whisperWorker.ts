// Web Worker: runs Whisper with transformers.js, off the UI thread.
// Model files download from Hugging Face once and stay in the browser cache.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from "@huggingface/transformers";
// Bundled with the app (Vite emits it once), so the runtime never comes from a CDN.
import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";

export type WorkerRequest =
  | { type: "load"; model: string }
  | { type: "transcribe"; id: number; samples: Float32Array };

export type WorkerResponse =
  | { type: "progress"; progress: number | null; detail: string }
  | { type: "ready"; model: string }
  | { type: "result"; id: number; text: string; ms: number }
  | { type: "error"; id?: number; message: string };

env.allowLocalModels = false;
env.useBrowserCache = true;
// The ONNX runtime factory is already in this bundle; only the .wasm is fetched, from our own origin.
env.useWasmCache = false;

let asr: AutomaticSpeechRecognitionPipeline | null = null;
let loadedModel = "";
let loading: Promise<void> | null = null;

const post = (message: WorkerResponse) => (self as unknown as Worker).postMessage(message);

async function load(model: string): Promise<void> {
  if (asr && loadedModel === model) return;
  const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown } };
  // Replaces transformers.js's default, which points at a CDN.
  if (onnx.wasm) onnx.wasm.wasmPaths = { wasm: new URL(wasmUrl, self.location.href).href };
  const files = new Map<string, { loaded: number; total: number }>();
  asr = (await pipeline("automatic-speech-recognition", `onnx-community/whisper-${model}`, {
    device: "wasm",
    dtype: "q8",
    progress_callback: (info: { status: string; file?: string; loaded?: number; total?: number }) => {
      if (info.status !== "progress" || !info.file) return;
      files.set(info.file, { loaded: info.loaded ?? 0, total: info.total ?? 0 });
      let loaded = 0;
      let total = 0;
      for (const file of files.values()) {
        loaded += file.loaded;
        total += file.total;
      }
      post({
        type: "progress",
        progress: total > 0 ? loaded / total : null,
        detail: `${(loaded / 1e6).toFixed(0)} of ${(total / 1e6).toFixed(0)} MB`,
      });
    },
  })) as AutomaticSpeechRecognitionPipeline;
  loadedModel = model;
}

self.addEventListener("message", (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  if (request.type === "load") {
    loading = load(request.model);
    loading.then(
      () => post({ type: "ready", model: request.model }),
      (error: unknown) => post({ type: "error", message: errorText(error) }),
    );
    return;
  }
  if (request.type === "transcribe") {
    void (async () => {
      try {
        await loading;
        if (!asr) throw new Error("The speech model is not loaded.");
        const started = performance.now();
        const output = (await asr(request.samples)) as { text?: string } | Array<{ text?: string }>;
        const text = Array.isArray(output) ? output.map((item) => item.text ?? "").join(" ") : (output.text ?? "");
        post({ type: "result", id: request.id, text, ms: Math.round(performance.now() - started) });
      } catch (error) {
        post({ type: "error", id: request.id, message: errorText(error) });
      }
    })();
  }
});

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
