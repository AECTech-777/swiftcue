import {
  creditsFor,
  PLANS,
  usagePeriod,
  type AccountInfo,
  type Allowance,
  type PlanId,
  type UsageKind,
} from "@swiftcue/shared";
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

export interface User {
  id: string;
  email: string;
  plan: PlanId;
  credits: number;
  stripeCustomer: string | null;
  subscriptionStatus: string | null;
}

interface UserRow {
  id: string;
  email: string;
  password: string;
  plan: string;
  credits: number;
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

/**
 * Users, sign-in tokens and monthly usage, in SQLite (node:sqlite, no extra dependency).
 * Passwords are scrypt hashes; tokens are stored only as SHA-256 hashes.
 */
export class Accounts {
  private db: DatabaseSync;
  /** Units held by requests in flight, by "userId:kind". In memory: this server is one process. */
  private pending = new Map<string, number>();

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
    `);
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

  addCredits(userId: string, credits: number) {
    this.db.prepare("UPDATE users SET credits = credits + ? WHERE id = ?").run(Math.max(0, Math.floor(credits)), userId);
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

  // ---------- Usage ----------

  used(userId: string, period = usagePeriod(this.now())): Allowance {
    const rows = this.db.prepare("SELECT kind, units FROM usage WHERE user_id = ? AND period = ?").all(userId, period) as Array<{ kind: UsageKind; units: number }>;
    const used: Allowance = { answer: 0, solve: 0 };
    for (const row of rows) if (row.kind in used) used[row.kind] = row.units;
    return used;
  }

  /** How much of `kind` the user can still use this month, counting credits. */
  remaining(user: User, kind: UsageKind): number {
    const allowance = PLANS[user.plan].monthly[kind];
    const left = Math.max(0, allowance - this.used(user.id)[kind]);
    return left + Math.floor(user.credits / creditsFor(kind, 1));
  }

  canUse(user: User, kind: UsageKind, units = 1): boolean {
    return this.remaining(user, kind) >= units;
  }

  /**
   * Holds one unit of `kind` for a request that has started but not yet counted (it counts at its
   * first words). Without this, several requests started together would all pass the check and
   * then all count, past the limit. Returns a release function (safe to call twice), or null when
   * nothing is left once other in-flight requests are counted.
   */
  reserve(user: User, kind: UsageKind): (() => void) | null {
    const key = `${user.id}:${kind}`;
    const held = this.pending.get(key) ?? 0;
    if (this.remaining(this.user(user.id) ?? user, kind) < held + 1) return null;
    this.pending.set(key, held + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.pending.get(key) ?? 1) - 1;
      if (left > 0) this.pending.set(key, left);
      else this.pending.delete(key);
    };
  }

  /**
   * Counts use: from the monthly allowance first, then from credits.
   * Returns false (and records what it could) when both run out mid-way.
   */
  record(userId: string, kind: UsageKind, units: number): boolean {
    const user = this.user(userId);
    if (!user || units <= 0) return Boolean(user);
    const period = usagePeriod(this.now());
    const before = this.used(userId, period)[kind];
    const allowance = PLANS[user.plan].monthly[kind];
    const fromAllowance = Math.max(0, Math.min(units, allowance - before));
    const overflow = units - fromAllowance;
    const cost = overflow > 0 ? creditsFor(kind, overflow) : 0;
    const paid = Math.min(cost, user.credits);
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("INSERT INTO usage (user_id, period, kind, units) VALUES (?, ?, ?, ?) ON CONFLICT (user_id, period, kind) DO UPDATE SET units = units + excluded.units")
        .run(userId, period, kind, Math.round(units));
      if (paid > 0) this.db.prepare("UPDATE users SET credits = MAX(0, credits - ?) WHERE id = ?").run(paid, userId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return paid >= cost;
  }

  info(user: User, billing: boolean): AccountInfo {
    const fresh = this.user(user.id) ?? user;
    return {
      email: fresh.email,
      plan: fresh.plan,
      subscriptionStatus: fresh.subscriptionStatus,
      credits: fresh.credits,
      period: usagePeriod(this.now()),
      used: this.used(fresh.id),
      allowance: PLANS[fresh.plan].monthly,
      billing,
    };
  }

  // ---------- Status page ----------

  /** Totals for the status page: how many users, on which plan, with how many credits. */
  stats(): { users: number; pro: number; credits: number; newLast7Days: number } {
    const since = this.now() - 7 * 24 * 3600 * 1000;
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS users, SUM(plan = 'pro') AS pro, COALESCE(SUM(credits), 0) AS credits, SUM(created_at >= ?) AS fresh FROM users",
      )
      .get(since) as { users: number; pro: number | null; credits: number; fresh: number | null };
    return { users: row.users, pro: row.pro ?? 0, credits: row.credits, newLast7Days: row.fresh ?? 0 };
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
    credits: row.credits,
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
