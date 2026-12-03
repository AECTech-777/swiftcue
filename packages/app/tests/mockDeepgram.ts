// A stand-in for Deepgram's token and streaming APIs, used by unit and end-to-end tests.
// It checks the details a real client must get right: the server API key on the grant,
// the bearer subprotocol on the socket, query parameters, and 16-bit PCM audio.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";

export interface MockStats {
  grants: number;
  sockets: number;
  rejected: number;
  protocols: string[];
  params: Array<Record<string, string>>;
  audioBytes: number;
  peak: number;
  keepAlives: number;
  closeStreams: number;
}

export interface MockOptions {
  apiKey?: string;
  /** Sentences spoken back as transcripts, one per socket, after `afterMs` of audio. */
  script?: string[];
  afterMs?: number;
  wordMs?: number;
}

export async function startMockDeepgram(options: MockOptions = {}) {
  const apiKey = options.apiKey ?? "test-key";
  const token = "jwt-test-token";
  const stats: MockStats = { grants: 0, sockets: 0, rejected: 0, protocols: [], params: [], audioBytes: 0, peak: 0, keepAlives: 0, closeStreams: 0 };
  const script = [...(options.script ?? [])];

  const server = http.createServer((req, res) => {
    if (req.method === "POST" && req.url === "/v1/auth/grant") {
      if (req.headers.authorization !== `Token ${apiKey}`) {
        res.writeHead(401).end(JSON.stringify({ err_msg: "bad key" }));
        return;
      }
      stats.grants += 1;
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ access_token: token, expires_in: 30 }));
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({
    noServer: true,
    handleProtocols: (protocols) => (protocols.has("bearer") ? "bearer" : false),
  });

  server.on("upgrade", (req, socket, head) => {
    const offered = String(req.headers["sec-websocket-protocol"] ?? "")
      .split(",")
      .map((item) => item.trim());
    stats.protocols.push(offered.join(","));
    if (!req.url?.startsWith("/v1/listen") || offered[0] !== "bearer" || offered[1] !== token) {
      stats.rejected += 1;
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      stats.params.push(Object.fromEntries(new URL(req.url!, "http://x").searchParams));
      onSocket(ws, script.shift());
    });
  });

  function onSocket(ws: WebSocket, sentence: string | undefined) {
    stats.sockets += 1;
    let audioMs = 0;
    let started = false;
    ws.on("message", (data, isBinary) => {
      if (!isBinary) {
        const message = JSON.parse(String(data)) as { type?: string };
        if (message.type === "KeepAlive") stats.keepAlives += 1;
        if (message.type === "CloseStream") {
          stats.closeStreams += 1;
          ws.close(1000);
        }
        return;
      }
      const bytes = data as Buffer;
      stats.audioBytes += bytes.length;
      const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, Math.floor(bytes.length / 2));
      for (const sample of pcm) stats.peak = Math.max(stats.peak, Math.abs(sample));
      audioMs += (pcm.length / 16000) * 1000;
      if (sentence && !started && audioMs >= (options.afterMs ?? 500)) {
        started = true;
        void speak(ws, sentence, options.wordMs ?? 120);
      }
    });
  }

  /** Says one utterance, or several separated by " || " (a question, then an answer). */
  async function speak(ws: WebSocket, script: string, wordMs: number) {
    const [first, ...rest] = script.split(" || ");
    await speakOne(ws, first!, wordMs);
    for (const next of rest) {
      await new Promise((resolve) => setTimeout(resolve, 800));
      await speakOne(ws, next, wordMs);
    }
  }

  async function speakOne(ws: WebSocket, sentence: string, wordMs: number) {
    const words = sentence.split(" ");
    const send = (body: object) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(body));
    for (let i = 1; i <= words.length; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, wordMs));
      send({ type: "Results", is_final: false, speech_final: false, channel: { alternatives: [{ transcript: words.slice(0, i).join(" ") }] } });
    }
    // Like Deepgram: where the words sit in the stream, in seconds. Here, 0.4 s per word.
    send({ type: "Results", is_final: true, speech_final: true, start: 1.5, duration: words.length * 0.4, channel: { alternatives: [{ transcript: sentence }] } });
  }

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    stats,
    apiUrl: `http://127.0.0.1:${port}`,
    listenUrl: `ws://127.0.0.1:${port}/v1/listen`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate();
        wss.close();
        server.close(() => resolve());
      }),
  };
}
