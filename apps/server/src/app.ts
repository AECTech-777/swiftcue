import Anthropic from "@anthropic-ai/sdk";
import { CLOUD_MODELS, DEFAULT_CLOUD_MODEL, type ApiError, type HealthResponse, type ModelsResponse, type SttTokenResponse } from "@swiftcue/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { parseAnswerRequest, streamAnswer } from "./answer";
import { parseSolveRequest, streamSolve } from "./solve";

export interface ServerConfig {
  deepgramApiKey: string | null;
  /** REST base, e.g. https://api.deepgram.com. Overridable for tests. */
  deepgramApiUrl: string;
  /** Streaming endpoint handed to clients. */
  deepgramListenUrl: string;
  anthropicApiKey: string | null;
  /** Overridable for tests; null uses the SDK default. */
  anthropicBaseUrl: string | null;
  /** When set, clients must send `Authorization: Bearer <key>`. */
  clientKey: string | null;
  allowedOrigins: string[];
  /** Speech token requests allowed per client IP per minute. */
  rateLimitPerMinute: number;
  /** AI answers and screen solves allowed per client IP per minute. */
  answerRateLimitPerMinute: number;
  tokenTtlSeconds: number;
  fetch: typeof fetch;
  /** One line per answer (model, first-word time, token and cache usage). Null for silence. */
  log?: ((line: string) => void) | null;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    deepgramApiKey: env.DEEPGRAM_API_KEY || null,
    deepgramApiUrl: env.DEEPGRAM_API_URL || "https://api.deepgram.com",
    deepgramListenUrl: env.DEEPGRAM_LISTEN_URL || "wss://api.deepgram.com/v1/listen",
    anthropicApiKey: env.ANTHROPIC_API_KEY || null,
    anthropicBaseUrl: env.ANTHROPIC_BASE_URL || null,
    clientKey: env.SWIFTCUE_CLIENT_KEY || null,
    allowedOrigins: (env.ALLOWED_ORIGINS || "app://swiftcue,http://localhost:5184,http://localhost:5185")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    rateLimitPerMinute: Number(env.RATE_LIMIT_PER_MINUTE) || 30,
    answerRateLimitPerMinute: Number(env.ANSWER_RATE_LIMIT_PER_MINUTE) || 60,
    tokenTtlSeconds: 30,
    fetch: globalThis.fetch,
    log: (line) => console.log(`${new Date().toISOString()} ${line}`),
  };
}

export function createApp(config: ServerConfig, version = "0.4.0") {
  const app = new Hono();
  const tokenLimiter = limiter(config.rateLimitPerMinute);
  const answerLimiter = limiter(config.answerRateLimitPerMinute);
  const anthropic = config.anthropicApiKey
    ? new Anthropic({
        apiKey: config.anthropicApiKey,
        ...(config.anthropicBaseUrl ? { baseURL: config.anthropicBaseUrl } : {}),
        // One quick retry: a live answer that arrives late is worth little.
        maxRetries: 1,
        timeout: 60_000,
      })
    : null;

  app.use(
    "*",
    cors({
      origin: (origin) => (config.allowedOrigins.includes(origin) ? origin : null),
      allowMethods: ["GET", "POST"],
      allowHeaders: ["Authorization", "Content-Type"],
      maxAge: 600,
    }),
  );

  const authorized = (c: Context) => !config.clientKey || c.req.header("Authorization") === `Bearer ${config.clientKey}`;

  app.get("/health", (c) => {
    const body: HealthResponse = { ok: true, version, stt: config.deepgramApiKey !== null, ai: anthropic !== null };
    return c.json(body);
  });

  app.get("/v1/ai/models", (c) => {
    const body: ModelsResponse = { default: DEFAULT_CLOUD_MODEL, models: CLOUD_MODELS };
    return c.json(body);
  });

  app.post("/v1/stt/token", async (c) => {
    if (!authorized(c)) return fail(c, 401, "unauthorized", "This server needs a client key.");
    if (!tokenLimiter(clientIp(c))) return fail(c, 429, "rate_limited", "Too many token requests. Wait a minute and try again.");
    if (!config.deepgramApiKey) return fail(c, 503, "not_configured", "Cloud transcription is not configured on this server.");
    let upstream: Response;
    try {
      upstream = await config.fetch(`${config.deepgramApiUrl}/v1/auth/grant`, {
        method: "POST",
        headers: { Authorization: `Token ${config.deepgramApiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ ttl_seconds: config.tokenTtlSeconds }),
      });
    } catch {
      return fail(c, 502, "upstream", "The speech provider could not be reached.");
    }
    if (!upstream.ok) {
      return fail(c, 502, "upstream", `The speech provider refused the token request (${upstream.status}).`);
    }
    const grant = (await upstream.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (!grant || typeof grant.access_token !== "string") {
      return fail(c, 502, "upstream", "The speech provider returned no token.");
    }
    const body: SttTokenResponse = {
      token: grant.access_token,
      expiresIn: typeof grant.expires_in === "number" ? grant.expires_in : config.tokenTtlSeconds,
      listenUrl: config.deepgramListenUrl,
    };
    c.header("Cache-Control", "no-store");
    return c.json(body);
  });

  app.post(
    "/v1/answer",
    bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => fail(c, 400, "bad_request", "The request is too large.") }),
    async (c) => {
      if (!authorized(c)) return fail(c, 401, "unauthorized", "This server needs a client key.");
      if (!answerLimiter(clientIp(c))) return fail(c, 429, "rate_limited", "Too many answers. Wait a minute and try again.");
      if (!anthropic) return fail(c, 503, "not_configured", "Cloud AI answers are not configured on this server.");
      const request = parseAnswerRequest(await c.req.json().catch(() => null));
      if (typeof request === "string") return fail(c, 400, "bad_request", request);
      return streamAnswer(c, anthropic, request, config.log ?? null);
    },
  );

  app.post(
    "/v1/solve",
    bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => fail(c, 400, "bad_request", "The screenshot is too large.") }),
    async (c) => {
      if (!authorized(c)) return fail(c, 401, "unauthorized", "This server needs a client key.");
      if (!answerLimiter(clientIp(c))) return fail(c, 429, "rate_limited", "Too many requests. Wait a minute and try again.");
      if (!anthropic) return fail(c, 503, "not_configured", "Cloud AI is not configured on this server.");
      const request = parseSolveRequest(await c.req.json().catch(() => null));
      if (typeof request === "string") return fail(c, 400, "bad_request", request);
      return streamSolve(c, anthropic, request, config.log ?? null);
    },
  );

  return app;
}

function limiter(perMinute: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  return (ip: string): boolean => {
    const now = Date.now();
    const entry = hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      hits.set(ip, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    entry.count += 1;
    return entry.count <= perMinute;
  };
}

function clientIp(c: Context): string {
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? "unknown";
}

function fail(c: Context, status: 400 | 401 | 429 | 502 | 503, code: ApiError["code"], error: string) {
  const body: ApiError = { error, code };
  return c.json(body, status);
}
