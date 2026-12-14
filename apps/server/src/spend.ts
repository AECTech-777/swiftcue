// What the server spends on OpenAI: one row per AI request (tokens, estimated cost, timing,
// outcome; never the text), the monthly spending limit, and the token prices used to estimate cost.
// Kept in SQLite (USAGE_DB) so the totals survive restarts. Shown on the status page (/admin).
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export type RequestKind = "answer" | "solve" | "report";
/** How a request ended. "cancelled": the app stopped reading (OpenAI doesn't report its partial usage). */
export type Outcome = "ok" | "truncated" | "refused" | "error" | "cancelled";

/** US dollars per 1 million tokens. Reasoning tokens are billed as output. */
export interface Prices {
  input: number;
  cachedInput: number;
  output: number;
}

/**
 * OpenAI's standard prices for the models SwiftCue suggests (developers.openai.com, December 2026).
 * Other models need prices set on the status page or with OPENAI_PRICE_*; until then their cost shows as unknown.
 * Dated snapshots (gpt-5.4-mini-2026-03-17) use their family's price.
 */
export const KNOWN_PRICES: Record<string, Prices> = {
  "gpt-5.4-mini": { input: 0.75, cachedInput: 0.075, output: 4.5 },
  "gpt-5.4-nano": { input: 0.2, cachedInput: 0.02, output: 1.25 },
};

export const DEFAULT_LIMIT_USD = 10;
/** Requests older than this are deleted at start-up (about 13 months, so a year-on-year month stays visible). */
const RETENTION_MS = 400 * 24 * 3600 * 1000;

export interface FinishedRequest {
  kind: RequestKind;
  userId: string | null;
  /** The model OpenAI reports (often a dated snapshot), or the configured one if it never answered. */
  model: string;
  outcome: Outcome;
  input: number;
  cached: number;
  output: number;
  ttftMs: number | null;
  durationMs: number;
}

export interface RequestRow extends FinishedRequest {
  at: number;
  /** Null when the model has no known price. */
  cost: number | null;
}

/** Strips a dated snapshot suffix: gpt-5.4-mini-2026-03-17 -> gpt-5.4-mini. */
export function modelFamily(model: string): string {
  return model.replace(/-\d{4}-\d{2}-\d{2}$/, "");
}

export function costOf(prices: Prices, usage: { input: number; cached: number; output: number }): number {
  const fresh = Math.max(0, usage.input - usage.cached);
  return (fresh * prices.input + usage.cached * prices.cachedInput + usage.output * prices.output) / 1_000_000;
}

/** Start of the calendar month (UTC) that contains `now`. */
export function monthStart(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export class SpendLedger {
  private db: DatabaseSync;
  /** Spend so far this month, kept in memory so the per-request limit check is free. */
  private month = { start: 0, total: 0 };

  constructor(
    file: string,
    private readonly options: {
      /** Starting limit when none has been saved (SPEND_LIMIT_USD). */
      defaultLimitUsd?: number;
      /** Prices from the environment (OPENAI_PRICE_*), for the configured model. */
      envPrices?: { model: string; prices: Prices } | null;
      now?: () => number;
    } = {},
  ) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS requests (
        id INTEGER PRIMARY KEY,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,
        model TEXT NOT NULL,
        user_id TEXT,
        outcome TEXT NOT NULL,
        input INTEGER NOT NULL,
        cached INTEGER NOT NULL,
        output INTEGER NOT NULL,
        cost REAL,
        ttft_ms INTEGER,
        duration_ms INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS requests_at ON requests(at);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    this.db.prepare("DELETE FROM requests WHERE at < ?").run(this.now() - RETENTION_MS);
  }

  close() {
    this.db.close();
  }

  now(): number {
    return (this.options.now ?? Date.now)();
  }

  // ---------- Settings ----------

  private setting(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  private save(key: string, value: string | null) {
    if (value === null) this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
    else this.db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  /** The monthly spending limit in US dollars. */
  limitUsd(): number {
    const saved = Number(this.setting("limit_usd"));
    if (this.setting("limit_usd") !== null && Number.isFinite(saved)) return saved;
    return this.options.defaultLimitUsd ?? DEFAULT_LIMIT_USD;
  }

  setLimitUsd(value: number) {
    if (!Number.isFinite(value) || value < 0 || value > 1_000_000) throw new RangeError("The limit must be between $0 and $1,000,000.");
    this.save("limit_usd", String(Math.round(value * 100) / 100));
  }

  /** Prices for a model: saved on the status page, else from the environment, else OpenAI's known prices. */
  pricesFor(model: string): { prices: Prices; source: "saved" | "environment" | "built-in" } | null {
    const family = modelFamily(model);
    const saved = this.setting(`prices:${family}`);
    if (saved) {
      try {
        return { prices: JSON.parse(saved) as Prices, source: "saved" };
      } catch {
        // fall through
      }
    }
    const env = this.options.envPrices;
    if (env && modelFamily(env.model) === family) return { prices: env.prices, source: "environment" };
    const known = KNOWN_PRICES[family];
    return known ? { prices: known, source: "built-in" } : null;
  }

  setPrices(model: string, prices: Prices | null) {
    if (prices) {
      for (const value of [prices.input, prices.cachedInput, prices.output]) {
        if (!Number.isFinite(value) || value < 0 || value > 10_000) throw new RangeError("Prices must be between $0 and $10,000 per million tokens.");
      }
    }
    this.save(`prices:${modelFamily(model)}`, prices ? JSON.stringify(prices) : null);
  }

  // ---------- Requests ----------

  record(request: FinishedRequest) {
    // Load this month's total first, so the row inserted below is added exactly once.
    this.monthSpend();
    const at = this.now();
    const priced = this.pricesFor(request.model);
    const cost = priced ? costOf(priced.prices, request) : null;
    this.db
      .prepare(
        "INSERT INTO requests (at, kind, model, user_id, outcome, input, cached, output, cost, ttft_ms, duration_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(at, request.kind, request.model, request.userId, request.outcome, request.input, request.cached, request.output, cost, request.ttftMs, Math.round(request.durationMs));
    this.month.total += cost ?? 0;
  }

  /** Estimated spend this calendar month (UTC), in US dollars. */
  monthSpend(): number {
    const start = monthStart(this.now());
    if (this.month.start !== start) {
      const row = this.db.prepare("SELECT COALESCE(SUM(cost), 0) AS total FROM requests WHERE at >= ?").get(start) as { total: number };
      this.month = { start, total: row.total };
    }
    return this.month.total;
  }

  /** True once this month's estimated spend has reached the limit: new AI requests are refused. */
  overLimit(): boolean {
    return this.monthSpend() >= this.limitUsd();
  }

  // ---------- The status page ----------

  summary(days = 30) {
    const now = this.now();
    const start = monthStart(now);
    const since = now - days * 24 * 3600 * 1000;
    const totals = (from: number) =>
      this.db
        .prepare(
          `SELECT COUNT(*) AS requests, COALESCE(SUM(cost), 0) AS cost, COALESCE(SUM(input), 0) AS input,
                  COALESCE(SUM(cached), 0) AS cached, COALESCE(SUM(output), 0) AS output,
                  SUM(outcome = 'error') AS errors, SUM(outcome = 'cancelled') AS cancelled,
                  SUM(cost IS NULL AND outcome != 'cancelled' AND outcome != 'error') AS unpriced,
                  AVG(CASE WHEN outcome = 'ok' THEN ttft_ms END) AS ttft
           FROM requests WHERE at >= ?`,
        )
        .get(from) as {
        requests: number;
        cost: number;
        input: number;
        cached: number;
        output: number;
        errors: number | null;
        cancelled: number | null;
        unpriced: number | null;
        ttft: number | null;
      };
    const dayStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
    const byGroup = (column: "kind" | "model") =>
      this.db
        .prepare(
          `SELECT ${column} AS name, COUNT(*) AS requests, COALESCE(SUM(cost), 0) AS cost, COALESCE(SUM(input), 0) AS input,
                  COALESCE(SUM(output), 0) AS output, AVG(CASE WHEN outcome = 'ok' THEN ttft_ms END) AS ttft
           FROM requests WHERE at >= ? GROUP BY ${column} ORDER BY cost DESC`,
        )
        .all(start) as Array<{ name: string; requests: number; cost: number; input: number; output: number; ttft: number | null }>;
    // Day buckets (UTC) for the last `days` days, split by kind.
    const daily = this.db
      .prepare(
        `SELECT CAST((at - ?) / 86400000 AS INTEGER) AS day, kind, COALESCE(SUM(cost), 0) AS cost, COUNT(*) AS requests
         FROM requests WHERE at >= ? GROUP BY day, kind`,
      )
      .all(dayStart - (days - 1) * 86400000, dayStart - (days - 1) * 86400000) as Array<{ day: number; kind: RequestKind; cost: number; requests: number }>;
    const hourly = this.db
      .prepare(`SELECT CAST(at / 3600000 AS INTEGER) % 24 AS hour, COUNT(*) AS requests, COALESCE(SUM(cost), 0) AS cost FROM requests WHERE at >= ? GROUP BY hour`)
      .all(since) as Array<{ hour: number; requests: number; cost: number }>;
    const users = this.db
      .prepare(
        `SELECT user_id AS userId, COUNT(*) AS requests, COALESCE(SUM(cost), 0) AS cost FROM requests
         WHERE at >= ? AND user_id IS NOT NULL GROUP BY user_id ORDER BY cost DESC LIMIT 10`,
      )
      .all(start) as Array<{ userId: string; requests: number; cost: number }>;
    const recent = (
      this.db
        .prepare("SELECT at, kind, model, user_id, outcome, input, cached, output, cost, ttft_ms, duration_ms FROM requests ORDER BY at DESC, id DESC LIMIT 25")
        .all() as Array<{
        at: number;
        kind: RequestKind;
        model: string;
        user_id: string | null;
        outcome: Outcome;
        input: number;
        cached: number;
        output: number;
        cost: number | null;
        ttft_ms: number | null;
        duration_ms: number;
      }>
    ).map((r) => ({ ...r, userId: r.user_id, ttftMs: r.ttft_ms, durationMs: r.duration_ms }));

    const dayCount = days;
    const days_ = Array.from({ length: dayCount }, (_, i) => ({
      start: dayStart - (dayCount - 1 - i) * 86400000,
      answer: 0,
      solve: 0,
      report: 0,
      requests: 0,
    }));
    for (const row of daily) {
      const bucket = days_[row.day];
      if (!bucket) continue;
      bucket[row.kind] += row.cost;
      bucket.requests += row.requests;
    }
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, requests: 0, cost: 0 }));
    for (const row of hourly) hours[row.hour] = { hour: row.hour, requests: row.requests, cost: row.cost };

    const month = totals(start);
    const elapsedDays = Math.max((now - start) / 86400000, 1 / 24);
    const next = new Date(start);
    const daysInMonth = (Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 1) - start) / 86400000;
    return {
      now,
      monthStart: start,
      limitUsd: this.limitUsd(),
      month,
      today: totals(dayStart),
      projectedMonthUsd: (month.cost / elapsedDays) * daysInMonth,
      byKind: byGroup("kind"),
      byModel: byGroup("model"),
      daily: days_,
      hourly: hours,
      topUsers: users,
      recent,
    };
  }
}

export type SpendSummary = ReturnType<SpendLedger["summary"]>;
