import { PLANS, SESSION_BEAT_MS, usagePeriod, type AccountInfo, type PlanId } from "@swiftcue/shared";
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt) as (password: string, salt: Buffer, length: number, options: object) => Promise<Buffer>;

/** scrypt parameters: N=2^15, r=8, p=1 (about 32 MB and 50 ms per hash). */
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 64;
/** Sign-in tokens last 30 days from their last use. */
const TOKEN_TTL_MS = 30 * 24 * 3600 * 1000;

/**
 * Session time. The app beats every SESSION_BEAT_MS while a session runs, and each beat charges
 * the time since the last one, up to MAX_GAP_MS: a laptop that slept, or an app that crashed,
 * isn't charged for the hours it was silent. A session that hasn't beaten within MAX_GAP_MS is
 * paused: AI requests need a beat first.
 */
export const MAX_GAP_MS = 3 * SESSION_BEAT_MS;
/** Credits bought before plans moved to time were worth one answer each: 12 seconds of a 60-minute, 300-credit pack. */
const LEGACY_CREDIT_SECONDS = 12;

export interface User {
  id: string;
  email: string;
  plan: PlanId;
  /** Bought session time left, in seconds. */
  extraSeconds: number;
  stripeCustomer: string | null;
  subscriptionStatus: string | null;
}

interface UserRow {
  id: string;
  email: string;
  password: string;
  plan: string;
  extra_seconds: number;
  stripe_customer: string | null;
  subscription_status: string | null;
}

export class AccountError extends Error {
  constructor(
    readonly code: "email_taken" | "invalid_credentials" | "bad_request",
    message: string,
  ) {
    super(message);
  }
}

export type SessionCheck = "live" | "none" | "paused" | "no_time";

/**
 * Users, sign-in tokens, session time and live sessions, in SQLite (node:sqlite, no extra
 * dependency). Passwords are scrypt hashes; tokens are stored only as SHA-256 hashes.
 */
export class Accounts {
  private db: DatabaseSync;

  constructor(
    file: string,
    private readonly now: () => number = Date.now,
  ) {
    if (file !== ":memory:") fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        plan TEXT NOT NULL DEFAULT 'free',
        credits INTEGER NOT NULL DEFAULT 0,
        stripe_customer TEXT,
        subscription_status TEXT
      );
      CREATE TABLE IF NOT EXISTS tokens (
        hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usage (
        user_id TEXT NOT NULL,
        period TEXT NOT NULL,
        kind TEXT NOT NULL,
        units INTEGER NOT NULL,
        PRIMARY KEY (user_id, period, kind)
      );
      CREATE TABLE IF NOT EXISTS stripe_events (id TEXT PRIMARY KEY, received_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        started_at INTEGER NOT NULL,
        last_beat INTEGER NOT NULL,
        ended_at INTEGER,
        charged_ms INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id, started_at);
    `);
    this.migrate();
  }

  /** Plans moved from answer counts to session time: credits become extra seconds once. */
  private migrate() {
    const columns = this.db.prepare("PRAGMA table_info(users)").all() as Array<{ name: string }>;
    if (columns.some((column) => column.name === "extra_seconds")) return;
    this.db.exec("BEGIN");
    try {
      this.db.exec("ALTER TABLE users ADD COLUMN extra_seconds INTEGER NOT NULL DEFAULT 0");
      this.db.prepare("UPDATE users SET extra_seconds = credits * ?, credits = 0").run(LEGACY_CREDIT_SECONDS);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  close() {
    this.db.close();
  }

  // ---------- Sign-up and sign-in ----------

  async signUp(email: string, password: string): Promise<{ token: string; user: User }> {
    const clean = normaliseEmail(email);
    checkPassword(password);
    if (this.findByEmail(clean)) throw new AccountError("email_taken", "An account with this email already exists. Sign in instead.");
    const id = randomUUID();
    const hash = await hashPassword(password);
    try {
      this.db.prepare("INSERT INTO users (id, email, password, created_at) VALUES (?, ?, ?, ?)").run(id, clean, hash, this.now());
    } catch {
      throw new AccountError("email_taken", "An account with this email already exists. Sign in instead.");
    }
    return { token: this.issueToken(id), user: this.user(id)! };
  }

  async signIn(email: string, password: string): Promise<{ token: string; user: User }> {
    const row = this.findByEmail(normaliseEmail(email, false));
    // Hash even when the email is unknown, so timing does not reveal which emails exist.
    const ok = await verifyPassword(password, row?.password ?? DUMMY_HASH);
    if (!row || !ok) throw new AccountError("invalid_credentials", "The email or password is not right.");
    return { token: this.issueToken(row.id), user: toUser(row) };
  }

  /** The user a bearer token belongs to, extending the token's life. Null if unknown or expired. */
  userForToken(token: string): User | null {
    if (!token) return null;
    const hash = sha256(token);
    const row = this.db.prepare("SELECT user_id, expires_at FROM tokens WHERE hash = ?").get(hash) as { user_id: string; expires_at: number } | undefined;
    if (!row) return null;
    if (row.expires_at < this.now()) {
      this.db.prepare("DELETE FROM tokens WHERE hash = ?").run(hash);
      return null;
    }
    this.db.prepare("UPDATE tokens SET expires_at = ? WHERE hash = ?").run(this.now() + TOKEN_TTL_MS, hash);
    return this.user(row.user_id);
  }

  signOut(token: string) {
    this.db.prepare("DELETE FROM tokens WHERE hash = ?").run(sha256(token));
  }

  user(id: string): User | null {
    const row = this.db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;
    return row ? toUser(row) : null;
  }

  userByCustomer(customer: string): User | null {
    const row = this.db.prepare("SELECT * FROM users WHERE stripe_customer = ?").get(customer) as UserRow | undefined;
    return row ? toUser(row) : null;
  }

  // ---------- Plans and credits (changed by billing) ----------

  setSubscription(userId: string, customer: string | null, status: string | null) {
    const active = status === "active" || status === "trialing" || status === "past_due";
    this.db
      .prepare("UPDATE users SET stripe_customer = COALESCE(?, stripe_customer), subscription_status = ?, plan = ? WHERE id = ?")
      .run(customer, status, active ? "pro" : "free", userId);
  }

  setCustomer(userId: string, customer: string) {
    this.db.prepare("UPDATE users SET stripe_customer = ? WHERE id = ?").run(customer, userId);
  }

  /** Adds bought session time. */
  addSeconds(userId: string, seconds: number) {
    this.db.prepare("UPDATE users SET extra_seconds = extra_seconds + ? WHERE id = ?").run(Math.max(0, Math.floor(seconds)), userId);
  }

  /** Records a Stripe event id; false if it was seen before (webhooks can repeat). */
  firstTimeEvent(id: string): boolean {
    try {
      this.db.prepare("INSERT INTO stripe_events (id, received_at) VALUES (?, ?)").run(id, this.now());
      return true;
    } catch {
      return false;
    }
  }

  // ---------- Session time ----------

  /** Session seconds used in a month (this month by default). */
  usedSeconds(userId: string, period = usagePeriod(this.now())): number {
    const row = this.db.prepare("SELECT units FROM usage WHERE user_id = ? AND period = ? AND kind = 'seconds'").get(userId, period) as { units: number } | undefined;
    return row?.units ?? 0;
  }

  /** Session time left: the rest of this month's minutes, then bought time. */
  remainingSeconds(user: User): number {
    const fresh = this.user(user.id) ?? user;
    const monthly = PLANS[fresh.plan].monthlyMinutes * 60;
    return Math.max(0, monthly - this.usedSeconds(fresh.id)) + fresh.extraSeconds;
  }

  /** Charges session time: the month's minutes first, then bought time. Never more than is left. */
  charge(userId: string, seconds: number) {
    const user = this.user(userId);
    const want = Math.floor(seconds);
    if (!user || want <= 0) return;
    const period = usagePeriod(this.now());
    const monthlyLeft = Math.max(0, PLANS[user.plan].monthlyMinutes * 60 - this.usedSeconds(userId, period));
    const fromMonth = Math.min(want, monthlyLeft);
    const fromExtra = Math.min(want - fromMonth, user.extraSeconds);
    if (fromMonth + fromExtra <= 0) return;
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("INSERT INTO usage (user_id, period, kind, units) VALUES (?, ?, 'seconds', ?) ON CONFLICT (user_id, period, kind) DO UPDATE SET units = units + excluded.units")
        .run(userId, period, fromMonth + fromExtra);
      if (fromExtra > 0) this.db.prepare("UPDATE users SET extra_seconds = MAX(0, extra_seconds - ?) WHERE id = ?").run(fromExtra, userId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  // ---------- Live sessions ----------

  /** Opens a live session. Null when no time is left. */
  startSession(user: User): string | null {
    if (this.remainingSeconds(user) <= 0) return null;
    const id = randomUUID();
    const now = this.now();
    this.db.prepare("INSERT INTO sessions (id, user_id, started_at, last_beat) VALUES (?, ?, ?, ?)").run(id, user.id, now, now);
    return id;
  }

  /**
   * Charges the time since the session's last beat (at most MAX_GAP_MS) and marks it alive.
   * `end` closes it. Returns the time left, or null for a session that isn't this user's or has ended.
   */
  beat(user: User, sessionId: string, end = false): number | null {
    const row = this.session(user.id, sessionId);
    if (!row || row.ended_at !== null) return null;
    const now = this.now();
    const gap = Math.max(0, Math.min(now - row.last_beat, MAX_GAP_MS));
    const before = this.remainingSeconds(user);
    // Whole seconds are charged; the rest carries to the next beat, so nothing is rounded away.
    const seconds = Math.floor(gap / 1000);
    this.charge(user.id, seconds);
    const charged = Math.min(seconds, before) * 1000;
    this.db
      .prepare("UPDATE sessions SET last_beat = ?, charged_ms = charged_ms + ?, ended_at = ? WHERE id = ?")
      .run(now - (gap - seconds * 1000), charged, end ? now : null, sessionId);
    return this.remainingSeconds(user);
  }

  /** Whether an AI request may run in this session now. */
  checkSession(user: User, sessionId: string): SessionCheck {
    const row = sessionId ? this.session(user.id, sessionId) : undefined;
    if (!row || row.ended_at !== null) return "none";
    if (this.now() - row.last_beat > MAX_GAP_MS) return "paused";
    return this.remainingSeconds(user) > 0 ? "live" : "no_time";
  }

  /** True when the user started a session within `withinMs` (debriefs are for recent sessions). */
  hadSessionSince(userId: string, withinMs: number): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM sessions WHERE user_id = ? AND started_at >= ? LIMIT 1").get(userId, this.now() - withinMs));
  }

  private session(userId: string, sessionId: string) {
    return this.db.prepare("SELECT last_beat, ended_at FROM sessions WHERE id = ? AND user_id = ?").get(sessionId, userId) as
      | { last_beat: number; ended_at: number | null }
      | undefined;
  }

  info(user: User, billing: boolean): AccountInfo {
    const fresh = this.user(user.id) ?? user;
    return {
      email: fresh.email,
      plan: fresh.plan,
      subscriptionStatus: fresh.subscriptionStatus,
      period: usagePeriod(this.now()),
      usedSeconds: this.usedSeconds(fresh.id),
      allowanceSeconds: PLANS[fresh.plan].monthlyMinutes * 60,
      extraSeconds: fresh.extraSeconds,
      remainingSeconds: this.remainingSeconds(fresh),
      billing,
    };
  }

  // ---------- Status page ----------

  /** Totals for the status page: users, plans, bought time, and this month's session time. */
  stats(): { users: number; pro: number; extraSeconds: number; newLast7Days: number; monthSeconds: number; sessionsToday: number } {
    const now = this.now();
    const since = now - 7 * 24 * 3600 * 1000;
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS users, SUM(plan = 'pro') AS pro, COALESCE(SUM(extra_seconds), 0) AS extra, SUM(created_at >= ?) AS fresh FROM users",
      )
      .get(since) as { users: number; pro: number | null; extra: number; fresh: number | null };
    const month = this.db.prepare("SELECT COALESCE(SUM(units), 0) AS seconds FROM usage WHERE period = ? AND kind = 'seconds'").get(usagePeriod(now)) as { seconds: number };
    const today = this.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE started_at >= ?").get(now - (now % 86_400_000)) as { n: number };
    return {
      users: row.users,
      pro: row.pro ?? 0,
      extraSeconds: row.extra,
      newLast7Days: row.fresh ?? 0,
      monthSeconds: month.seconds,
      sessionsToday: today.n,
    };
  }

  /** Email addresses for user ids (the status page's top users). */
  emails(ids: string[]): Map<string, string> {
    const out = new Map<string, string>();
    const statement = this.db.prepare("SELECT email FROM users WHERE id = ?");
    for (const id of ids) {
      const row = statement.get(id) as { email: string } | undefined;
      if (row) out.set(id, row.email);
    }
    return out;
  }

  // ---------- Internals ----------

  private findByEmail(email: string): UserRow | undefined {
    return this.db.prepare("SELECT * FROM users WHERE email = ?").get(email) as UserRow | undefined;
  }

  private issueToken(userId: string): string {
    const token = randomBytes(32).toString("base64url");
    this.db.prepare("INSERT INTO tokens (hash, user_id, expires_at) VALUES (?, ?, ?)").run(sha256(token), userId, this.now() + TOKEN_TTL_MS);
    return token;
  }
}

function toUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    plan: row.plan === "pro" ? "pro" : "free",
    extraSeconds: row.extra_seconds ?? 0,
    stripeCustomer: row.stripe_customer,
    subscriptionStatus: row.subscription_status,
  };
}

function normaliseEmail(email: string, strict = true): string {
  const clean = String(email ?? "").trim().toLowerCase();
  if (strict && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) || clean.length > 254)) {
    throw new AccountError("bad_request", "Enter a valid email address.");
  }
  return clean;
}

function checkPassword(password: string) {
  if (typeof password !== "string" || password.length < 8) throw new AccountError("bad_request", "Use a password of at least 8 characters.");
  if (password.length > 200) throw new AccountError("bad_request", "That password is too long.");
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize("NFKC"), salt, KEY_LENGTH, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64")}$${key.toString("base64")}`;
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !key || typeof password !== "string") return false;
  const expected = Buffer.from(key, "base64");
  const actual = await scryptAsync(password.normalize("NFKC"), Buffer.from(salt, "base64"), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** A real hash of a random password, used to keep sign-in timing the same for unknown emails. */
const DUMMY_HASH = `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${randomBytes(16).toString("base64")}$${randomBytes(KEY_LENGTH).toString("base64")}`;
