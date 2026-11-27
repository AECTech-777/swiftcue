// A stand-in for Ollama's HTTP API: GET /api/tags and streaming POST /api/chat (NDJSON).
import http from "node:http";
import type { AddressInfo } from "node:net";

export interface MockOllamaOptions {
  models?: string[];
  answer?: (body: Record<string, unknown>) => string;
  wordMs?: number;
  /** Allowed browser origin (Ollama's OLLAMA_ORIGINS). Default: any. */
  origin?: string;
  /** POST /api/show capabilities per model. A model not listed gets ["completion"]. */
  capabilities?: Record<string, string[]>;
}

export async function startMockOllama(options: MockOllamaOptions = {}) {
  const models = options.models ?? ["llama3.2:3b"];
  const chats: Array<Record<string, unknown>> = [];
  const server = http.createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", options.origin ?? "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") return void res.writeHead(204).end();
    if (req.method === "GET" && req.url === "/api/tags") {
      res.writeHead(200, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify({ models: models.map((name) => ({ name, model: name, size: 2_000_000_000 })) }));
    }
    if (req.method === "POST" && req.url === "/api/show") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const { model } = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { model: string };
      if (!models.includes(model)) return void res.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "model not found" }));
      res.writeHead(200, { "Content-Type": "application/json" });
      return void res.end(JSON.stringify({ capabilities: options.capabilities?.[model] ?? ["completion"] }));
    }
    if (req.method === "POST" && req.url === "/api/chat") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
      chats.push(body);
      if (!models.includes(String(body.model))) {
        res.writeHead(404, { "Content-Type": "application/json" });
        return void res.end(JSON.stringify({ error: `model "${body.model}" not found, try pulling it first` }));
      }
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      const text = (options.answer ?? (() => "Local answer from my resume.\n- First point\n- Second point"))(body);
      for (const word of text.split(/(?<= )/)) {
        if (res.destroyed) return;
        res.write(JSON.stringify({ model: body.model, message: { role: "assistant", content: word }, done: false }) + "\n");
        await new Promise((resolve) => setTimeout(resolve, options.wordMs ?? 5));
      }
      res.end(JSON.stringify({ model: body.model, message: { role: "assistant", content: "" }, done: true, done_reason: "stop", eval_count: 20 }) + "\n");
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    chats,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
