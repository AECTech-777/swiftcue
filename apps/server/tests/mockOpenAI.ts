// A stand-in for OpenAI's streaming Responses API (POST /v1/responses), speaking the real SSE
// event format so the official SDK parses it. Records every request for assertions.
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface RecordedRequest {
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
  /** True if the client closed the connection before the answer finished. */
  aborted: boolean;
}

export interface MockOpenAIOptions {
  apiKey?: string;
  /** Answer text for a request. Default: echoes the question. */
  answer?: (body: Record<string, unknown>) => string;
  /** Delay before the first word, then between words. */
  firstTokenMs?: number;
  wordMs?: number;
  /** End with a content filter instead of an answer. */
  refuse?: boolean;
  /** Respond with this HTTP error status instead of a stream. */
  failStatus?: number;
  /** Send a reasoning item, lasting this long, before the text. */
  thinkingMs?: number;
}

export async function startMockOpenAI(options: MockOpenAIOptions = {}) {
  const apiKey = options.apiKey ?? "sk-test";
  const requests: RecordedRequest[] = [];

  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    if (req.method !== "POST" || !req.url?.startsWith("/v1/responses")) {
      res.writeHead(404).end();
      return;
    }
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
    const record: RecordedRequest = { url: req.url, headers: req.headers, body, aborted: false };
    requests.push(record);

    if (req.headers.authorization !== `Bearer ${apiKey}`) {
      return json(res, 401, { error: { message: "Incorrect API key provided.", type: "invalid_request_error", code: "invalid_api_key" } });
    }
    if (options.failStatus) {
      return json(res, options.failStatus, { error: { message: "mock failure", type: "server_error", code: null } });
    }

    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    let open = true;
    res.on("close", () => {
      if (open) record.aborted = true;
    });
    let sequence = 0;
    const send = (type: string, data: object) => {
      if (!res.destroyed) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: sequence++, ...data })}\n\n`);
    };
    const model = String(body.model);
    const response = (status: string, extra: object = {}) => ({
      id: "resp_mock",
      object: "response",
      created_at: Math.floor(Date.now() / 1000),
      status,
      model,
      output: [],
      incomplete_details: null,
      error: null,
      usage: null,
      ...extra,
    });
    const usage = (output: number) => ({
      input_tokens: 1200,
      input_tokens_details: { cached_tokens: requests.length > 1 ? 1000 : 0, cache_write_tokens: 0 },
      output_tokens: output,
      output_tokens_details: { reasoning_tokens: 0 },
      total_tokens: 1200 + output,
    });
    send("response.created", { response: response("in_progress") });
    await sleep(options.firstTokenMs ?? 30);
    if (options.refuse) {
      send("response.incomplete", { response: response("incomplete", { incomplete_details: { reason: "content_filter" }, usage: usage(0) }) });
      open = false;
      res.end();
      return;
    }
    let index = 0;
    if (options.thinkingMs !== undefined) {
      send("response.output_item.added", { output_index: index, item: { id: "rs_mock", type: "reasoning", summary: [] } });
      await sleep(options.thinkingMs);
      send("response.output_item.done", { output_index: index, item: { id: "rs_mock", type: "reasoning", summary: [] } });
      index += 1;
    }
    send("response.output_item.added", { output_index: index, item: { id: "msg_mock", type: "message", role: "assistant", status: "in_progress", content: [] } });
    const text = (options.answer ?? defaultAnswer)(body);
    const words = text.split(/(?<= )/);
    for (const word of words) {
      if (res.destroyed) return;
      send("response.output_text.delta", { item_id: "msg_mock", output_index: index, content_index: 0, delta: word, logprobs: [] });
      await sleep(options.wordMs ?? 5);
    }
    send("response.output_text.done", { item_id: "msg_mock", output_index: index, content_index: 0, text, logprobs: [] });
    send("response.completed", { response: response("completed", { usage: usage(words.length) }) });
    open = false;
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    /** What OPENAI_BASE_URL is set to. */
    baseUrl: `${url}/v1`,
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
  const input = String(body.input ?? "");
  // A screen solve: the input holds the text read from the screen.
  if (input.includes("<screen_text>")) {
    return "## Problem\nReturn the indices of two numbers that add up to target.\n\n## Code\n```python\ndef two_sum(nums, target):\n    seen = {}\n    for i, n in enumerate(nums):\n        if target - n in seen:\n            return [seen[target - n], i]\n        seen[n] = i\n```\n\n## Complexity\n- Time O(n), space O(n).";
  }
  if (input.includes("<transcript>")) return "## Summary\nA short interview about billing.\n\n## What went well\n- Clear result";
  const question = /<question[^>]*>\n([\s\S]*?)\n<\/question>/.exec(input)?.[1] ?? "?";
  return `I would answer "${question}" from my resume.\n- Held the release\n- Fixed the retry bug`;
}

function json(res: http.ServerResponse, status: number, body: object) {
  res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
