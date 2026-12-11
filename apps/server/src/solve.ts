import type Anthropic from "@anthropic-ai/sdk";
import { buildSolveText, CLOUD_MODELS, SOLVE_LIMITS, SOLVE_RULES, type SolveRequest } from "@swiftcue/shared";
import type { Context } from "hono";
import { fallbackFor, streamMessages, type Metering } from "./answer";

/**
 * Streams a solution to the coding problem in a screenshot.
 * Correctness matters more than the first word here, so effort is "medium" and the
 * model reasons (adaptive thinking) before it writes; the app shows "Thinking" meanwhile.
 */
export function streamSolve(
  c: Context,
  client: Anthropic,
  request: SolveRequest,
  log: ((line: string) => void) | null = null,
  metering: Metering | null = null,
) {
  return streamMessages(
    c,
    client,
    {
      model: request.model,
      max_tokens: 16000,
      ...fallbackFor(request.model),
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      system: SOLVE_RULES,
      messages: [
        {
          role: "user",
          content: [
            { type: "image", source: { type: "base64", media_type: request.image.mediaType, data: request.image.data } },
            { type: "text", text: buildSolveText(request) },
          ],
        },
      ],
    },
    "solve",
    log,
    metering,
  );
}

/** Validates an untrusted request body. Returns the request, or an error message. */
export function parseSolveRequest(raw: unknown): SolveRequest | string {
  if (!raw || typeof raw !== "object") return "The request body must be JSON.";
  const body = raw as Record<string, unknown>;
  if (typeof body.model !== "string" || !CLOUD_MODELS.some((model) => model.id === body.model)) return "Unknown model.";
  const image = body.image as Record<string, unknown> | undefined;
  if (!image || typeof image !== "object") return "The screenshot is missing.";
  if (image.mediaType !== "image/png" && image.mediaType !== "image/jpeg") return "The screenshot must be PNG or JPEG.";
  if (typeof image.data !== "string" || !image.data) return "The screenshot is missing.";
  if (image.data.length > SOLVE_LIMITS.imageChars) return "The screenshot is too large.";
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) return "The screenshot is not valid base64.";
  const note = typeof body.note === "string" ? body.note : "";
  if (note.length > SOLVE_LIMITS.noteChars) return "The note is too long.";
  const language = typeof body.language === "string" && body.language.trim() ? body.language.trim().slice(0, 40) : null;
  return { model: body.model, image: { mediaType: image.mediaType, data: image.data }, language, note };
}
