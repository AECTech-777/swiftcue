import Anthropic from "@anthropic-ai/sdk";
import {
  CLOUD_MODELS,
  DEFAULT_CLOUD_MODEL,
  modelForPlan,
  type ApiError,
  type AuthResponse,
  type HealthResponse,
  type ModelsResponse,
  type SttTokenResponse,
  type SttUsageResponse,
  type UsageKind,
} from "@swiftcue/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { AccountError, Accounts, type User } from "./accounts";
import { parseAnswerRequest, streamAnswer, type Metering } from "./answer";
import { Billing, billingPage, type BillingConfig } from "./billing";
import { CrashStore, parseErrorReport } from "./crash";
import { parseReportRequest, streamReport } from "./report";
import { parseSolveRequest, streamSolve } from "./solve";
import { SERVER_VERSION } from "./version";

export interface ServerConfig {
  deepgramApiKey: string | null;
  /** REST base, e.g. https://api.deepgram.com. Overridable for tests. */
  deepgramApiUrl: string;
  /** Streaming endpoint handed to clients. */
  deepgramListenUrl: string;
  anthropicApiKey: string | null;
  /** Overridable for tests; null uses the SDK default. */
  anthropicBaseUrl: string | null;
  /** Without accounts: when set, clients must send `Authorization: Bearer <key>`. */
  clientKey: string | null;
  allowedOrigins: string[];
  /** Speech token requests allowed per client IP per minute. */
  rateLimitPerMinute: number;
  /** AI answers, screen solves and reports allowed per client IP per minute. */
  answerRateLimitPerMinute: number;
  /**
   * How many reverse proxies sit in front of the server (TRUST_PROXY). 0: none, use the socket's
   * address. Behind Fly.io or Render that address is the proxy's, so every user would share one limit.
   */
  trustProxyHops?: number;
  /** New accounts allowed per client address per 24 hours (SIGNUPS_PER_IP_PER_DAY). */
  signupsPerIpPerDay?: number;
  tokenTtlSeconds: number;
  fetch: typeof fetch;
  /** One line per answer (model, first-word time, token and cache usage). Null for silence. */
  log?: ((line: string) => void) | null;
  /**
   * SQLite file for accounts. When set, cloud features need a signed-in user and are
   * metered per plan. ":memory:" for tests. Null: no accounts (a single-user or dev server).
   */
  accountsDb?: string | null;
  /** Stripe payments. Needs accounts. */
  billing?: BillingConfig | null;
  /** Folder for crash reports. Null turns the crash endpoints off. */
  crashDir?: string | null;
  /** Clock, for tests. */
  now?: () => number;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const stripeReady = env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_PRICE_PRO && env.STRIPE_PRICE_CREDITS;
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
    trustProxyHops: Math.max(0, Math.floor(Number(env.TRUST_PROXY) || 0)),
    signupsPerIpPerDay: Math.floor(Number(env.SIGNUPS_PER_IP_PER_DAY)) || DEFAULT_SIGNUPS_PER_DAY,
    tokenTtlSeconds: 30,
    fetch: globalThis.fetch,
    log: (line) => console.log(`${new Date().toISOString()} ${line}`),
    accountsDb: env.ACCOUNTS_DB || null,
    billing:
      env.ACCOUNTS_DB && stripeReady
        ? {
            secretKey: env.STRIPE_SECRET_KEY!,
            webhookSecret: env.STRIPE_WEBHOOK_SECRET!,
            pricePro: env.STRIPE_PRICE_PRO!,
            priceCredits: env.STRIPE_PRICE_CREDITS!,
            publicUrl: env.PUBLIC_URL || `http://localhost:${env.PORT || 8787}`,
          }
        : null,
    crashDir: env.CRASH_DIR === "off" ? null : env.CRASH_DIR || "data/crashes",
  };
}

/** Longest a single usage report may claim: a little over the app's one-minute interval. */
const MAX_STT_REPORT_SECONDS = 75;

/** New accounts per address per day, unless SIGNUPS_PER_IP_PER_DAY says otherwise. Leaves room for a shared office or campus network. */
const DEFAULT_SIGNUPS_PER_DAY = 5;

export function createApp(config: ServerConfig, version = SERVER_VERSION) {
  const app = new Hono();
  const tokenLimiter = limiter(config.rateLimitPerMinute);
  const answerLimiter = limiter(config.answerRateLimitPerMinute);
  const authLimiter = limiter(10);
  const signups = windowCounter(config.signupsPerIpPerDay ?? DEFAULT_SIGNUPS_PER_DAY, 24 * 3600 * 1000);
  const crashLimiter = limiter(10);
  const anthropic = config.anthropicApiKey
    ? new Anthropic({
        apiKey: config.anthropicApiKey,
        ...(config.anthropicBaseUrl ? { baseURL: config.anthropicBaseUrl } : {}),
        // One quick retry: a live answer that arrives late is worth little.
        maxRetries: 1,
        timeout: 60_000,
      })
    : null;
  const accounts = config.accountsDb ? new Accounts(config.accountsDb, config.now) : null;
  const billing = accounts && config.billing ? new Billing(config.billing, accounts) : null;
  const crashes = config.crashDir ? new CrashStore(config.crashDir) : null;
  const log = config.log ?? null;

  app.use(
    "*",
    cors({
      origin: (origin) => (config.allowedOrigins.includes(origin) ? origin : null),
      allowMethods: ["GET", "POST"],
      allowHeaders: ["Authorization", "Content-Type"],
      maxAge: 600,
    }),
  );

  const ipOf = (c: Context) => clientIp(c, config.trustProxyHops ?? 0);

  const bearer = (c: Context) => /^Bearer (.+)$/.exec(c.req.header("Authorization") ?? "")?.[1] ?? "";

  /**
   * Who is calling. With accounts: the signed-in user, or a 401 response.
   * Without: null (anyone allowed, or anyone with the client key), or a 401 response.
   */
  function caller(c: Context): { user: User | null } | Response {
    if (accounts) {
      const user = accounts.userForToken(bearer(c));
      return user ? { user } : fail(c, 401, "unauthorized", "Sign in to your SwiftCue account to use cloud features.");
    }
    if (config.clientKey && bearer(c) !== config.clientKey) return fail(c, 401, "unauthorized", "This server needs a client key.");
    return { user: null };
  }

  function limitReached(c: Context, kind: UsageKind) {
    const what = kind === "answer" ? "AI answers" : kind === "solve" ? "screen solves" : "cloud transcription";
    return fail(c, 402, "limit_reached", `You've used this month's ${what}. Upgrade to Pro or buy credits in Settings, or switch to Local mode.`);
  }

  // ---------- Status ----------

  app.get("/health", (c) => {
    const body: HealthResponse = {
      ok: true,
      version,
      stt: config.deepgramApiKey !== null,
      ai: anthropic !== null,
      accounts: accounts !== null,
      billing: billing !== null,
    };
    return c.json(body);
  });

  app.get("/v1/ai/models", (c) => {
    const body: ModelsResponse = { default: DEFAULT_CLOUD_MODEL, models: CLOUD_MODELS };
    return c.json(body);
  });

  // ---------- Accounts ----------

  async function authRoute(c: Context, action: "signUp" | "signIn") {
    if (!accounts) return fail(c, 503, "not_configured", "This server has no accounts. Cloud features work without signing in.");
    if (!authLimiter(ipOf(c))) return fail(c, 429, "rate_limited", "Too many attempts. Wait a minute and try again.");
    // Every new account gets the Free allowance, so new accounts per address are capped per day.
    if (action === "signUp" && signups.full(ipOf(c))) {
      return fail(c, 429, "rate_limited", "Too many new accounts from this network today. Sign in to an existing account, or try again tomorrow.");
    }
    const body = (await c.req.json().catch(() => null)) as { email?: unknown; password?: unknown } | null;
    try {
      const { token, user } = await accounts[action](String(body?.email ?? ""), String(body?.password ?? ""));
      if (action === "signUp") signups.add(ipOf(c));
      const response: AuthResponse = { token, account: accounts.info(user, billing !== null) };
      c.header("Cache-Control", "no-store");
      return c.json(response);
    } catch (error) {
      if (error instanceof AccountError) {
        const status = error.code === "email_taken" ? 409 : error.code === "invalid_credentials" ? 401 : 400;
        return fail(c, status, error.code, error.message);
      }
      throw error;
    }
  }

  app.post("/v1/auth/signup", bodyLimit({ maxSize: 4096 }), (c) => authRoute(c, "signUp"));
  app.post("/v1/auth/login", bodyLimit({ maxSize: 4096 }), (c) => authRoute(c, "signIn"));

  app.post("/v1/auth/logout", (c) => {
    accounts?.signOut(bearer(c));
    return c.json({ ok: true });
  });

  app.get("/v1/account", (c) => {
    if (!accounts) return fail(c, 503, "not_configured", "This server has no accounts.");
    const who = caller(c);
    if (who instanceof Response) return who;
    c.header("Cache-Control", "no-store");
    return c.json(accounts.info(who.user!, billing !== null));
  });

  // ---------- Billing ----------

  app.post("/v1/billing/checkout", async (c) => {
    if (!billing) return fail(c, 503, "not_configured", "This server does not take payments yet.");
    const who = caller(c);
    if (who instanceof Response) return who;
    const body = (await c.req.json().catch(() => null)) as { product?: unknown } | null;
    if (body?.product !== "pro" && body?.product !== "credits") return fail(c, 400, "bad_request", "Unknown product.");
    if (body.product === "pro" && who.user!.plan === "pro") return fail(c, 400, "bad_request", "You are already on Pro. Manage it from Settings.");
    try {
      return c.json({ url: await billing.checkout(who.user!, body.product) });
    } catch (error) {
      log?.(`checkout failed: ${error instanceof Error ? error.message : String(error)}`);
      return fail(c, 502, "upstream", "The payment page could not be opened. Try again in a moment.");
    }
  });

  app.post("/v1/billing/portal", async (c) => {
    if (!billing) return fail(c, 503, "not_configured", "This server does not take payments yet.");
    const who = caller(c);
    if (who instanceof Response) return who;
    try {
      return c.json({ url: await billing.portal(who.user!) });
    } catch (error) {
      return fail(c, 400, "bad_request", error instanceof Error ? error.message : "The billing page could not be opened.");
    }
  });

  app.post("/v1/billing/webhook", bodyLimit({ maxSize: 512 * 1024 }), async (c) => {
    if (!billing) return c.text("not configured", 503);
    try {
      const result = billing.handleWebhook(await c.req.text(), c.req.header("stripe-signature") ?? "");
      if (result.applied) log?.(`billing ${result.type} applied`);
      return c.json({ received: true });
    } catch {
      return c.text("bad signature", 400);
    }
  });

  app.get("/billing/done", (c) => c.html(billingPage(true)));
  app.get("/billing/cancelled", (c) => c.html(billingPage(false)));

  // ---------- Speech-to-text ----------

  app.post("/v1/stt/token", async (c) => {
    const who = caller(c);
    if (who instanceof Response) return who;
    if (!tokenLimiter(ipOf(c))) return fail(c, 429, "rate_limited", "Too many token requests. Wait a minute and try again.");
    if (!config.deepgramApiKey) return fail(c, 503, "not_configured", "Cloud transcription is not configured on this server.");
    if (who.user && accounts && !accounts.canUse(who.user, "sttSeconds", 1)) return limitReached(c, "sttSeconds");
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

  /**
   * The app reports how long it streamed, about once a minute while listening.
   * Audio goes straight from the app to Deepgram, so this is how transcription is metered.
   */
  app.post("/v1/stt/usage", async (c) => {
    const who = caller(c);
    if (who instanceof Response) return who;
    if (!who.user || !accounts) return c.json({ remainingSeconds: Number.MAX_SAFE_INTEGER } satisfies SttUsageResponse);
    const body = (await c.req.json().catch(() => null)) as { seconds?: unknown } | null;
    const seconds = Math.min(MAX_STT_REPORT_SECONDS, Math.max(0, Math.round(Number(body?.seconds) || 0)));
    accounts.record(who.user.id, "sttSeconds", seconds);
    const remainingSeconds = accounts.remaining(accounts.user(who.user.id)!, "sttSeconds");
    if (remainingSeconds <= 0) return limitReached(c, "sttSeconds");
    return c.json({ remainingSeconds } satisfies SttUsageResponse);
  });

  // ---------- AI: answers, screen solves, reports ----------

  /** Shared checks for the AI routes. Returns the request and its metering, or a response. */
  async function aiRoute<T extends { model: string }>(c: Context, kind: UsageKind, parse: (raw: unknown) => T | string) {
    const who = caller(c);
    if (who instanceof Response) return who;
    if (!answerLimiter(ipOf(c))) return fail(c, 429, "rate_limited", "Too many requests. Wait a minute and try again.");
    if (!anthropic) return fail(c, 503, "not_configured", "Cloud AI is not configured on this server.");
    const request = parse(await c.req.json().catch(() => null));
    if (typeof request === "string") return fail(c, 400, "bad_request", request);
    const user = who.user;
    if (!user || !accounts) return { client: anthropic, request, metering: null };
    // The plan decides the model: Free runs on its own model whatever the app asks for.
    // The stream's "start" event names the model that ran.
    request.model = modelForPlan(user.plan, request.model);
    // Hold a unit now, so requests started together can't all pass the check;
    // it is counted when the first words arrive, and freed if none do.
    const release = accounts.reserve(user, kind);
    if (!release) return limitReached(c, kind);
    const metering: Metering = {
      onText: () => {
        accounts.record(user.id, kind, 1);
        release();
      },
      onEnd: release,
    };
    return { client: anthropic, request, metering };
  }

  app.post("/v1/answer", bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => fail(c, 400, "bad_request", "The request is too large.") }), async (c) => {
    const route = await aiRoute(c, "answer", parseAnswerRequest);
    if (route instanceof Response) return route;
    return streamAnswer(c, route.client, route.request, log, route.metering);
  });

  app.post("/v1/solve", bodyLimit({ maxSize: 8 * 1024 * 1024, onError: (c) => fail(c, 400, "bad_request", "The screenshot is too large.") }), async (c) => {
    const route = await aiRoute(c, "solve", parseSolveRequest);
    if (route instanceof Response) return route;
    return streamSolve(c, route.client, route.request, log, route.metering);
  });

  app.post("/v1/report", bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => fail(c, 400, "bad_request", "The session is too large.") }), async (c) => {
    const route = await aiRoute(c, "answer", parseReportRequest);
    if (route instanceof Response) return route;
    return streamReport(c, route.client, route.request, log, route.metering);
  });

  // ---------- Crash reports (only from users who turned them on) ----------

  app.post("/v1/crash", bodyLimit({ maxSize: 16 * 1024 * 1024 }), async (c) => {
    if (!crashes) return c.text("off", 404);
    if (!crashLimiter(ipOf(c))) return c.text("slow down", 429);
    try {
      const id = await crashes.saveMinidump(c.req.raw);
      log?.(`crash report ${id}`);
      // Electron's crash reporter expects the report id as plain text.
      return c.text(id);
    } catch {
      return c.text("bad report", 400);
    }
  });

  app.post("/v1/errors", bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    if (!crashes) return c.json({ ok: false }, 404);
    if (!crashLimiter(ipOf(c))) return fail(c, 429, "rate_limited", "Too many reports.");
    const report = parseErrorReport(await c.req.json().catch(() => null));
    if (!report) return fail(c, 400, "bad_request", "Not an error report.");
    const id = crashes.saveError(report);
    log?.(`error report ${id}: ${report.message.slice(0, 120)}`);
    return c.json({ ok: true, id });
  });

  return Object.assign(app, { services: { accounts, billing, crashes } });
}

/** Counts events per address in a fixed window. `full` and `add` are separate, so a caller can count only successes. */
function windowCounter(max: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  let nextSweep = 0;
  const live = (ip: string, now: number) => {
    // Forget expired windows about once a minute, so addresses seen once don't pile up.
    if (now >= nextSweep) {
      for (const [key, value] of hits) if (value.resetAt <= now) hits.delete(key);
      nextSweep = now + 60_000;
    }
    const entry = hits.get(ip);
    return entry && entry.resetAt > now ? entry : null;
  };
  return {
    full: (ip: string) => (live(ip, Date.now())?.count ?? 0) >= max,
    add: (ip: string) => {
      const now = Date.now();
      const entry = live(ip, now);
      if (entry) entry.count += 1;
      else hits.set(ip, { count: 1, resetAt: now + windowMs });
    },
  };
}

/** Allows `perMinute` requests per address per minute. */
function limiter(perMinute: number) {
  const counter = windowCounter(perMinute, 60_000);
  return (ip: string): boolean => {
    if (counter.full(ip)) return false;
    counter.add(ip);
    return true;
  };
}

/**
 * The caller's address, for rate limits.
 * - No proxy (proxyHops 0): the socket's address. X-Forwarded-For is ignored, since anyone can send it.
 * - Behind proxies: each proxy appends the address it received from to X-Forwarded-For, so the
 *   entry `proxyHops` from the right was written by our own outermost proxy. Entries further left
 *   came from the client and can be forged.
 */
export function clientIp(c: Context, proxyHops = 0): string {
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming;
  const socket = incoming?.socket?.remoteAddress ?? "unknown";
  if (proxyHops <= 0) return socket;
  const forwarded = (c.req.header("X-Forwarded-For") ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  return forwarded[forwarded.length - proxyHops] ?? forwarded[0] ?? socket;
}

function fail(c: Context, status: 400 | 401 | 402 | 409 | 429 | 502 | 503, code: ApiError["code"], error: string) {
  const body: ApiError = { error, code };
  return c.json(body, status);
}
