import { createHash, randomUUID } from "node:crypto";
import { SESSION_HEADER, type ApiError, type AuthResponse, type HealthResponse, type SessionResponse } from "@swiftcue/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { AccountError, Accounts, type User } from "./accounts";
import { mountAdmin } from "./admin";
import { createAi, DEFAULT_OPENAI_MODEL, readEffort, type AiConfig } from "./ai";
import { parseAnswerRequest, streamAnswer } from "./answer";
import { Billing, billingPage, type BillingConfig } from "./billing";
import { CrashStore, parseErrorReport } from "./crash";
import { parseReportRequest, streamReport } from "./report";
import { parseSolveRequest, streamSolve } from "./solve";
import { DEFAULT_LIMIT_USD, SpendLedger, type Prices, type RequestKind } from "./spend";
import { SERVER_VERSION } from "./version";
import type { ReasoningEffort } from "openai/resources/shared";

export interface ServerConfig {
  openaiApiKey: string | null;
  /** Overridable for tests; null uses the SDK default. */
  openaiBaseUrl: string | null;
  /** The model every answer, solve and report uses (OPENAI_MODEL). The app cannot choose. */
  openaiModel: string;
  /** Reasoning effort for live answers (OPENAI_REASONING_EFFORT). Null: send none. */
  openaiEffort: ReasoningEffort | null;
  /** Reasoning effort for screen solves and reports (OPENAI_DEEP_EFFORT). Null: send none. */
  openaiDeepEffort: ReasoningEffort | null;
  /** Without accounts: when set, clients must send `Authorization: Bearer <key>`. */
  clientKey: string | null;
  allowedOrigins: string[];
  /** AI answers, screen solves and reports allowed per client IP per minute. */
  answerRateLimitPerMinute: number;
  /**
   * How many reverse proxies sit in front of the server (TRUST_PROXY). 0: none, use the socket's
   * address. Behind Fly.io or Render that address is the proxy's, so every user would share one limit.
   */
  trustProxyHops?: number;
  /** New accounts allowed per client address per 24 hours (SIGNUPS_PER_IP_PER_DAY). */
  signupsPerIpPerDay?: number;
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
  /**
   * SQLite file for the OpenAI usage ledger and the spending limit (USAGE_DB). Default: in memory,
   * which forgets the month's spend on restart; configFromEnv uses data/usage.db.
   */
  usageDb?: string | null;
  /** The monthly OpenAI spending limit in US dollars until one is saved on the status page (SPEND_LIMIT_USD). */
  spendLimitUsd?: number;
  /** Token prices for the configured model (OPENAI_PRICE_INPUT, _CACHED, _OUTPUT), US$ per million. */
  openaiPrices?: Prices | null;
  /** Signs in to the status page at /admin (ADMIN_TOKEN). Null: the page is off. */
  adminToken?: string | null;
  /** Clock, for tests. */
  now?: () => number;
}

export function configFromEnv(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const stripeReady = env.STRIPE_SECRET_KEY && env.STRIPE_WEBHOOK_SECRET && env.STRIPE_PRICE_PRO && env.STRIPE_PRICE_CREDITS;
  // An explicit "off" for answers turns reasoning off everywhere (a model without reasoning).
  const effort = readEffort(env.OPENAI_REASONING_EFFORT, "low");
  const reasoningOff = (env.OPENAI_REASONING_EFFORT ?? "").trim().toLowerCase() === "off";
  return {
    openaiApiKey: env.OPENAI_API_KEY || null,
    openaiBaseUrl: env.OPENAI_BASE_URL || null,
    openaiModel: (env.OPENAI_MODEL || "").trim() || DEFAULT_OPENAI_MODEL,
    openaiEffort: effort,
    openaiDeepEffort: readEffort(env.OPENAI_DEEP_EFFORT, reasoningOff ? null : "medium"),
    clientKey: env.SWIFTCUE_CLIENT_KEY || null,
    allowedOrigins: (env.ALLOWED_ORIGINS || "app://swiftcue,http://localhost:5184,http://localhost:5185")
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    answerRateLimitPerMinute: Number(env.ANSWER_RATE_LIMIT_PER_MINUTE) || 60,
    trustProxyHops: Math.max(0, Math.floor(Number(env.TRUST_PROXY) || 0)),
    signupsPerIpPerDay: Math.floor(Number(env.SIGNUPS_PER_IP_PER_DAY)) || DEFAULT_SIGNUPS_PER_DAY,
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
    usageDb: env.USAGE_DB || "data/usage.db",
    spendLimitUsd: env.SPEND_LIMIT_USD !== undefined && env.SPEND_LIMIT_USD !== "" && Number.isFinite(Number(env.SPEND_LIMIT_USD)) ? Number(env.SPEND_LIMIT_USD) : DEFAULT_LIMIT_USD,
    openaiPrices:
      env.OPENAI_PRICE_INPUT && env.OPENAI_PRICE_OUTPUT
        ? {
            input: Number(env.OPENAI_PRICE_INPUT),
            cachedInput: Number(env.OPENAI_PRICE_CACHED ?? env.OPENAI_PRICE_INPUT),
            output: Number(env.OPENAI_PRICE_OUTPUT),
          }
        : null,
    adminToken: (env.ADMIN_TOKEN || "").trim() || null,
  };
}

/** A debrief can be written for a session up to a week old. */
const DEBRIEF_WINDOW_MS = 7 * 24 * 3600 * 1000;

/** New accounts per address per day, unless SIGNUPS_PER_IP_PER_DAY says otherwise. Leaves room for a shared office or campus network. */
const DEFAULT_SIGNUPS_PER_DAY = 5;

export function createApp(config: ServerConfig, version = SERVER_VERSION) {
  const app = new Hono();
  const answerLimiter = limiter(config.answerRateLimitPerMinute);
  const authLimiter = limiter(10);
  /** Session start, beat and stop: a beat every 30 s, with room for retries and several devices. */
  const sessionLimiter = limiter(30);
  const signups = windowCounter(config.signupsPerIpPerDay ?? DEFAULT_SIGNUPS_PER_DAY, 24 * 3600 * 1000);
  const crashLimiter = limiter(10);
  const ai = createAi({
    apiKey: config.openaiApiKey,
    baseUrl: config.openaiBaseUrl,
    model: config.openaiModel,
    effort: config.openaiEffort,
    deepEffort: config.openaiDeepEffort,
  });
  const accounts = config.accountsDb ? new Accounts(config.accountsDb, config.now) : null;
  const billing = accounts && config.billing ? new Billing(config.billing, accounts) : null;
  const crashes = config.crashDir ? new CrashStore(config.crashDir) : null;
  const log = config.log ?? null;
  const ledger = new SpendLedger(config.usageDb ?? ":memory:", {
    defaultLimitUsd: config.spendLimitUsd ?? DEFAULT_LIMIT_USD,
    envPrices: config.openaiPrices ? { model: config.openaiModel, prices: config.openaiPrices } : null,
    now: config.now,
  });
  const live = {
    startedAt: Date.now(),
    inFlight: 0,
    lastSuccessAt: null as number | null,
    lastError: null as { at: number; message: string } | null,
  };

  /** The AI client for one request: its end is written to the usage ledger, with who made it. */
  function tracked(base: AiConfig, kind: RequestKind, userId: string | null): AiConfig {
    live.inFlight += 1;
    return {
      ...base,
      onFinish: ({ error, ...finished }) => {
        live.inFlight = Math.max(0, live.inFlight - 1);
        if (finished.outcome === "error") live.lastError = { at: Date.now(), message: error ?? "The request failed." };
        else if (finished.outcome !== "cancelled") live.lastSuccessAt = Date.now();
        ledger.record({ ...finished, kind, userId });
      },
    };
  }

  app.use(
    "*",
    cors({
      origin: (origin) => (config.allowedOrigins.includes(origin) ? origin : null),
      allowMethods: ["GET", "POST"],
      allowHeaders: ["Authorization", "Content-Type", SESSION_HEADER],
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

  function limitReached(c: Context) {
    return fail(c, 402, "limit_reached", "You've used this month's session time. Upgrade to Pro or buy more minutes in Settings.");
  }

  // ---------- Status ----------

  app.get("/health", (c) => {
    const body: HealthResponse = {
      ok: true,
      version,
      ai: ai !== null,
      model: config.openaiModel,
      accounts: accounts !== null,
      billing: billing !== null,
    };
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
    if (body?.product !== "pro" && body?.product !== "time") return fail(c, 400, "bad_request", "Unknown product.");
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

  // ---------- Live sessions (session time is what plans measure) ----------

  /** Start, beat and stop share their checks. Without accounts nothing is counted. */
  async function sessionRoute(c: Context, action: "start" | "beat" | "stop") {
    const who = caller(c);
    if (who instanceof Response) return who;
    if (!sessionLimiter(ipOf(c))) return fail(c, 429, "rate_limited", "Too many requests. Wait a minute and try again.");
    c.header("Cache-Control", "no-store");
    const user = who.user;
    if (!user || !accounts) {
      const body: SessionResponse = { id: action === "start" ? randomUUID() : "", metered: false, remainingSeconds: null };
      return c.json(body);
    }
    if (action === "start") {
      const id = accounts.startSession(user);
      if (!id) return limitReached(c);
      const body: SessionResponse = { id, metered: true, remainingSeconds: accounts.remainingSeconds(user) };
      return c.json(body);
    }
    const id = String(((await c.req.json().catch(() => null)) as { id?: unknown } | null)?.id ?? "");
    const remaining = accounts.beat(user, id, action === "stop");
    if (remaining === null) return fail(c, 409, "no_session", "That session has ended. Start listening again to start a new one.");
    const body: SessionResponse = { id, metered: true, remainingSeconds: remaining };
    return c.json(body);
  }

  app.post("/v1/session/start", bodyLimit({ maxSize: 1024 }), (c) => sessionRoute(c, "start"));
  app.post("/v1/session/beat", bodyLimit({ maxSize: 1024 }), (c) => sessionRoute(c, "beat"));
  app.post("/v1/session/stop", bodyLimit({ maxSize: 1024 }), (c) => sessionRoute(c, "stop"));

  // ---------- AI: answers, screen solves, reports ----------

  /**
   * Shared checks for the AI routes. Returns the request, or a response. With accounts, answers
   * and solves need a running live session with time left (its time is what the plan counts);
   * a debrief needs a session in the last week.
   */
  async function aiRoute<T>(c: Context, requestKind: RequestKind, parse: (raw: unknown) => T | string) {
    const who = caller(c);
    if (who instanceof Response) return who;
    if (!answerLimiter(ipOf(c))) return fail(c, 429, "rate_limited", "Too many requests. Wait a minute and try again.");
    if (!ai) return fail(c, 503, "not_configured", "AI answers are not configured on this server (OPENAI_API_KEY).");
    const request = parse(await c.req.json().catch(() => null));
    if (typeof request === "string") return fail(c, 400, "bad_request", request);
    if (ledger.overLimit()) {
      return fail(c, 503, "spend_limit", "This server has reached its monthly OpenAI spending limit. AI answers resume next month, or when the server's administrator raises the limit.");
    }
    const user = who.user;
    if (!user || !accounts) return { ai: tracked(ai, requestKind, null), request, cacheKey: null, metering: null };
    if (requestKind === "report") {
      if (!accounts.hadSessionSince(user.id, DEBRIEF_WINDOW_MS)) {
        return fail(c, 409, "no_session", "Debriefs are for sessions from the last 7 days. Run a live session first.");
      }
    } else {
      // Out of time is the reason that matters, whether or not a session could start.
      if (accounts.remainingSeconds(user) <= 0) return limitReached(c);
      const check = accounts.checkSession(user, c.req.header(SESSION_HEADER) ?? "");
      if (check === "no_time") return limitReached(c);
      if (check !== "live") {
        return fail(
          c,
          409,
          "no_session",
          check === "paused"
            ? "Your session lost touch with the server. It resumes on its own within 30 seconds, or stop and start listening again."
            : "Start listening to start a session. With an account, answers and screen solves work while a session runs, and its time counts toward your plan.",
        );
      }
    }
    return { ai: tracked(ai, requestKind, user.id), request, cacheKey: cacheKeyFor(user.id), metering: null };
  }

  app.post("/v1/answer", bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => fail(c, 400, "bad_request", "The request is too large.") }), async (c) => {
    const route = await aiRoute(c, "answer", parseAnswerRequest);
    if (route instanceof Response) return route;
    return streamAnswer(c, route.ai, route.request, route.cacheKey, log, route.metering);
  });

  app.post("/v1/solve", bodyLimit({ maxSize: 256 * 1024, onError: (c) => fail(c, 400, "bad_request", "The screenshot text is too large.") }), async (c) => {
    const route = await aiRoute(c, "solve", parseSolveRequest);
    if (route instanceof Response) return route;
    return streamSolve(c, route.ai, route.request, route.cacheKey, log, route.metering);
  });

  app.post("/v1/report", bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => fail(c, 400, "bad_request", "The session is too large.") }), async (c) => {
    const route = await aiRoute(c, "report", parseReportRequest);
    if (route instanceof Response) return route;
    return streamReport(c, route.ai, route.request, route.cacheKey, log, route.metering);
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

  // ---------- Status page ----------

  mountAdmin(app, {
    adminToken: config.adminToken ?? null,
    ledger,
    accounts,
    ipOf,
    status: () => ({
      version,
      startedAt: live.startedAt,
      model: config.openaiModel,
      effort: config.openaiEffort ?? "off",
      deepEffort: config.openaiDeepEffort ?? "off",
      aiConfigured: ai !== null,
      accounts: accounts !== null,
      billing: billing !== null,
      crashReports: crashes !== null,
      rateLimitPerMinute: config.answerRateLimitPerMinute,
      inFlight: live.inFlight,
      lastSuccessAt: live.lastSuccessAt,
      lastError: live.lastError,
    }),
  });

  return Object.assign(app, { services: { accounts, billing, crashes, ledger } });
}

/** A stable, non-reversible key per user, so OpenAI's prompt cache keeps one candidate's requests together. */
function cacheKeyFor(userId: string): string {
  return `swiftcue-${createHash("sha256").update(userId).digest("hex").slice(0, 24)}`;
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
