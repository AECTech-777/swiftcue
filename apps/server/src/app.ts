import type { ApiError, HealthResponse, SttTokenResponse } from "@swiftcue/shared";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";

export interface ServerConfig {
  deepgramApiKey: string | null;
  /** REST base, e.g. https://api.deepgram.com. Overridable for tests. */
  deepgramApiUrl: string;
  /** Streaming endpoint handed to clients. */
  deepgramListenUrl: string;
  /** When set, clients must send `Authorization: Bearer <key>`. */
  clientKey: string | null;
  allowedOrigins: string[];
  /** Token requests allowed per client IP per minute. */
  rateLimitPerMinute: number;
  tokenTtlSeconds: number;
  fetch: typeof fetch;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    deepgramApiKey: env.DEEPGRAM_API_KEY || null,
    deepgramApiUrl: env.DEEPGRAM_API_URL || "https://api.deepgram.com",
    deepgramListenUrl: env.DEEPGRAM_LISTEN_URL || "wss://api.deepgram.com/v1/listen",
    clientKey: env.SWIFTCUE_CLIENT_KEY || null,
    allowedOrigins: (env.ALLOWED_ORIGINS || "app://swiftcue,http://localhost:5184,http://localhost:5185")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    rateLimitPerMinute: Number(env.RATE_LIMIT_PER_MINUTE) || 30,
    tokenTtlSeconds: 30,
    fetch: globalThis.fetch,
  };
}

export function createApp(config: ServerConfig, version = "0.2.0") {
  const app = new Hono();
  const hits = new Map<string, { count: number; resetAt: number }>();

  app.use(
    "*",
    cors({
      origin: (origin) => (config.allowedOrigins.includes(origin) ? origin : null),
      allowMethods: ["GET", "POST"],
      allowHeaders: ["Authorization", "Content-Type"],
      maxAge: 600,
    }),
  );

  app.get("/health", (c) => {
    const body: HealthResponse = { ok: true, version, stt: config.deepgramApiKey !== null };
    return c.json(body);
  });

  app.post("/v1/stt/token", async (c) => {
    if (config.clientKey && c.req.header("Authorization") !== `Bearer ${config.clientKey}`) {
      return fail(c, 401, "unauthorized", "This server needs a client key.");
    }
    if (!allow(clientIp(c))) {
      return fail(c, 429, "rate_limited", "Too many token requests. Wait a minute and try again.");
    }
    if (!config.deepgramApiKey) {
      return fail(c, 503, "not_configured", "Cloud transcription is not configured on this server.");
    }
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

  function allow(ip: string): boolean {
    const now = Date.now();
    const entry = hits.get(ip);
    if (!entry || entry.resetAt <= now) {
      hits.set(ip, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    entry.count += 1;
    return entry.count <= config.rateLimitPerMinute;
  }

  return app;
}

function clientIp(c: Context): string {
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  return incoming?.socket?.remoteAddress ?? "unknown";
}

function fail(c: Context, status: 401 | 429 | 502 | 503, code: ApiError["code"], error: string) {
  const body: ApiError = { error, code };
  return c.json(body, status);
}
