// A stand-in for Anthropic's streaming Messages API (POST /v1/messages), speaking the real
// SSE event format so the official SDK parses it. Records every request for assertions.
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
  /** True if the client closed the connection before the answer finished. */
  aborted: boolean;
}

export interface MockAnthropicOptions {
  apiKey?: string;
  /** Answer text for a request. Default: echoes the question. */
  answer?: (body: Record<string, unknown>) => string;
  /** Delay before the first word, then between words. */
  firstTokenMs?: number;
  wordMs?: number;
  /** Respond with a refusal instead of an answer. */
  refuse?: boolean;
  /** Respond with this HTTP error status instead of a stream. */
  failStatus?: number;
  /** Send a thinking block, lasting this long, before the text. */
  thinkingMs?: number;
}

export async function startMockAnthropic(options: MockAnthropicOptions = {}) {
  const apiKey = options.apiKey ?? "sk-test";
  const requests: RecordedRequest[] = [];

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.method !== "POST" || !req.url?.startsWith("/v1/messages")) {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    const record: RecordedRequest = { url: req.url, headers: req.headers, body, aborted: false };
    requests.push(record);

    // API version 2026-10-21 (SDK 1.x) sends the key as a bearer token; older clients use x-api-key.
    if (req.headers["x-api-key"] !== apiKey && req.headers.authorization !== `Bearer ${apiKey}`) {
      return json(res, 401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } });
    }
    if (options.failStatus) {
      return json(res, options.failStatus, { type: "error", error: { type: "api_error", message: "mock failure" } });
    }

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    let open = true;
    res.on("close", () => {
      if (open) record.aborted = true;
    });
    const send = (event: string, data: object) => {
      if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    };
    const model = String(body.model);
    send("message_start", {
      message: {
        id: "msg_mock",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 1200, output_tokens: 1, cache_read_input_tokens: requests.length > 1 ? 1000 : 0, cache_creation_input_tokens: requests.length > 1 ? 0 : 1000 },
      },
    });
    await sleep(options.firstTokenMs ?? 30);
    if (options.refuse) {
      send("message_delta", { delta: { stop_reason: "refusal", stop_sequence: null }, usage: { output_tokens: 0 } });
      send("message_stop", {});
      open = false;
      res.end();
      return;
    }
    let index = 0;
    if (options.thinkingMs !== undefined) {
      send("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
      await sleep(options.thinkingMs);
      send("content_block_delta", { index, delta: { type: "signature_delta", signature: "sig-mock" } });
      send("content_block_stop", { index });
      index += 1;
    }
    send("content_block_start", { index, content_block: { type: "text", text: "" } });
    const text = (options.answer ?? defaultAnswer)(body);
    const words = text.split(/(?<= )/);
    for (const word of words) {
      if (res.destroyed) return;
      send("content_block_delta", { index, delta: { type: "text_delta", text: word } });
      await sleep(options.wordMs ?? 5);
    }
    send("content_block_stop", { index });
    send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: words.length } });
    send("message_stop", {});
    open = false;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    apiKey,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

function defaultAnswer(body: Record<string, unknown>): string {
  const messages = body.messages as Array<{ content: unknown }>;
  const content = messages[0]?.content;
  // A screen solve: the content is an image block plus text.
  if (typeof content !== "string") return "## Problem\nReturn the indices of two numbers that add up to target.\n\n## Code\n```python\ndef two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n            return [seen[target - n], i]\n        seen[n] = i\n```\n\n## Complexity\n- Time O(n), space O(n).";
  const question = /<question[^>]*>\n([\s\S]*?)\n<\/question>/.exec(content ?? "")?.[1] ?? "?";
  return `I would answer "${question}" with my billing story.\n- Held the release\n- Fixed the retry bug`;
}

function json(res: http.ServerResponse, status: number, body: object) {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
