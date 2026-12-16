// The server's status page (/admin): what is running, what OpenAI has cost, how it is being used,
// and the monthly spending limit. Signed in with ADMIN_TOKEN; without it the page is off.
// Server-rendered HTML with inline SVG charts: no build step, nothing loaded from elsewhere.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { Accounts } from "./accounts";
import { modelFamily, type Prices, type SpendLedger, type SpendSummary } from "./spend";

const COOKIE = "swiftcue_admin";
const SESSION_MS = 12 * 3600 * 1000;

export interface AdminDeps {
  adminToken: string | null;
  ledger: SpendLedger;
  accounts: Accounts | null;
  status: () => ServerStatus;
  ipOf: (c: Context) => string;
}

export interface ServerStatus {
  version: string;
  startedAt: number;
  model: string;
  effort: string;
  deepEffort: string;
  aiConfigured: boolean;
  accounts: boolean;
  billing: boolean;
  crashReports: boolean;
  rateLimitPerMinute: number;
  inFlight: number;
  lastSuccessAt: number | null;
  lastError: { at: number; message: string } | null;
}

export function mountAdmin(app: Hono, deps: AdminDeps) {
  const sessions = new Map<string, number>();
  const attempts = new Map<string, { count: number; resetAt: number }>();

  const tokenOk = (given: string) => {
    if (!deps.adminToken) return false;
    const a = createHash("sha256").update(given).digest();
    const b = createHash("sha256").update(deps.adminToken).digest();
    return timingSafeEqual(a, b);
  };
  const signedIn = (c: Context) => {
    const id = getCookie(c, COOKIE);
    const expires = id ? sessions.get(id) : undefined;
    if (!id || !expires || expires < Date.now()) return false;
    sessions.set(id, Date.now() + SESSION_MS);
    return true;
  };
  /**
   * Forms must come from this page (the cookie is also SameSite=Strict). Browsers say where a
   * request came from in Sec-Fetch-Site; older ones only in Origin, which must match the host.
   * Tools such as curl send neither and are allowed: they can't carry a victim's cookie.
   */
  const sameOrigin = (c: Context) => {
    const site = c.req.header("Sec-Fetch-Site");
    if (site) return site === "same-origin";
    const origin = c.req.header("Origin");
    if (!origin) return true;
    try {
      return new URL(origin).host === (c.req.header("Host") ?? new URL(c.req.url).host);
    } catch {
      return false;
    }
  };
  const secure = (c: Context) => new URL(c.req.url).protocol === "https:" || c.req.header("X-Forwarded-Proto") === "https";
  const page = (c: Context, html: string, status: 200 | 401 | 404 | 429 = 200) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Frame-Options", "DENY");
    // Not no-referrer: under it, browsers send "Origin: null" with this page's own forms.
    c.header("Referrer-Policy", "same-origin");
    return c.html(html, status);
  };

  app.get("/admin", (c) => {
    if (!deps.adminToken) return page(c, offPage(), 404);
    if (!signedIn(c)) return page(c, loginPage(null), 401);
    const nonce = randomBytes(16).toString("base64");
    c.header("Content-Security-Policy", `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`);
    const notice = c.req.query("saved") === "1" ? "Saved." : c.req.query("error") ?? null;
    return page(c, statusPage(deps.ledger.summary(30), deps.status(), deps.accounts, deps.ledger, nonce, notice));
  });

  app.post("/admin/login", bodyLimit({ maxSize: 4096 }), async (c) => {
    if (!deps.adminToken) return page(c, offPage(), 404);
    const ip = deps.ipOf(c);
    const now = Date.now();
    const entry = attempts.get(ip);
    if (entry && entry.resetAt > now && entry.count >= 5) return page(c, loginPage("Too many attempts. Wait a minute and try again."), 429);
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    if (!sameOrigin(c) || !tokenOk(String(form.token ?? ""))) {
      if (entry && entry.resetAt > now) entry.count += 1;
      else attempts.set(ip, { count: 1, resetAt: now + 60_000 });
      return page(c, loginPage("That admin token is not right."), 401);
    }
    attempts.delete(ip);
    for (const [id, expires] of sessions) if (expires < now) sessions.delete(id);
    const id = randomBytes(32).toString("base64url");
    sessions.set(id, now + SESSION_MS);
    setCookie(c, COOKIE, id, { httpOnly: true, sameSite: "Strict", path: "/admin", secure: secure(c), maxAge: SESSION_MS / 1000 });
    return c.redirect("/admin", 303);
  });

  app.post("/admin/logout", (c) => {
    const id = getCookie(c, COOKIE);
    if (id && sameOrigin(c)) sessions.delete(id);
    deleteCookie(c, COOKIE, { path: "/admin" });
    return c.redirect("/admin", 303);
  });

  app.post("/admin/settings", bodyLimit({ maxSize: 4096 }), async (c) => {
    if (!deps.adminToken) return page(c, offPage(), 404);
    if (!signedIn(c) || !sameOrigin(c)) return page(c, loginPage(null), 401);
    const form = (await c.req.parseBody().catch(() => ({}))) as Record<string, string>;
    try {
      if (form.limit !== undefined) deps.ledger.setLimitUsd(parseMoney(form.limit));
      if (form.model) {
        if (form.reset === "1") deps.ledger.setPrices(form.model, null);
        else
          deps.ledger.setPrices(form.model, {
            input: parseMoney(form.priceInput),
            cachedInput: parseMoney(form.priceCached),
            output: parseMoney(form.priceOutput),
          });
      }
    } catch (error) {
      return c.redirect(`/admin?error=${encodeURIComponent(error instanceof Error ? error.message : "Not saved.")}`, 303);
    }
    return c.redirect("/admin?saved=1", 303);
  });

  app.get("/admin/status.json", (c) => {
    if (!deps.adminToken) return c.json({ error: "off" }, 404);
    if (!signedIn(c)) return c.json({ error: "unauthorized" }, 401);
    c.header("Cache-Control", "no-store");
    return c.json({ server: deps.status(), spend: deps.ledger.summary(30), accounts: deps.accounts?.stats() ?? null });
  });
}

function parseMoney(value: unknown): number {
  const n = Number(String(value ?? "").replace(/[$,\s]/g, ""));
  if (String(value ?? "").trim() === "" || !Number.isFinite(n)) throw new RangeError("Enter a number.");
  return n;
}

// ---------- HTML ----------

const esc = (value: unknown) =>
  String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

/** Dollars with enough decimals to show a cent-sized request. */
export function usd(value: number): string {
  if (value === 0) return "$0.00";
  if (Math.abs(value) < 0.01) return `$${value.toFixed(4)}`;
  if (Math.abs(value) < 100) return `$${value.toFixed(2)}`;
  return `$${Math.round(value).toLocaleString("en-US")}`;
}
const int = (n: number) => Math.round(n).toLocaleString("en-US");
/** Seconds as "3 h 05 min" or "12 min". */
const minutes = (seconds: number) => {
  const total = Math.round(seconds / 60);
  return total >= 60 ? `${Math.floor(total / 60)} h ${String(total % 60).padStart(2, "0")} min` : `${total} min`;
};
const ms = (n: number | null) => (n === null || n === undefined ? "–" : n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`);
const when = (t: number) => new Date(t).toISOString().replace("T", " ").slice(0, 16) + " UTC";
const ago = (t: number | null, now: number) => {
  if (t === null) return "never";
  const s = Math.max(0, Math.round((now - t) / 1000));
  return s < 60 ? `${s} s ago` : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
};
const duration = (msValue: number) => {
  const m = Math.floor(msValue / 60000);
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 1440)} days ${Math.floor((m % 1440) / 60)} h`;
};

const KINDS = [
  { key: "answer", label: "Answers", slot: 1 },
  { key: "solve", label: "Screen solves", slot: 2 },
  { key: "report", label: "Debriefs", slot: 3 },
] as const;

const STYLE = `
:root { color-scheme: light; --surface: #ffffff; --page: #f6f7f9; --text: #191919; --text-2: #666666; --grid: #e7e7e7; --axis: #c2c2c2;
  --border: rgba(11,11,11,0.10); --s1: #257de0; --s2: #f47230; --s3: #00b894; --good: #0aac23; --warning: #fbb315; --critical: #dc3c3d; --wash: rgba(11,11,11,0.05); }
@media (prefers-color-scheme: dark) { :root { color-scheme: dark; --surface: #191919; --page: #111111; --text: #efefef; --text-2: #9c9c9c; --grid: #303030; --axis: #474747;
  --border: rgba(255,255,255,0.10); --s1: #338ced; --s2: #e76624; --s3: #00a888; --wash: rgba(255,255,255,0.06); } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--page); color: var(--text); font: 14px/1.45 "Segoe UI", system-ui, sans-serif; }
main { max-width: 1120px; margin: 0 auto; padding: 24px 20px 48px; }
header.top { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; flex-wrap: wrap; }
h1 { font-size: 20px; margin: 0; } h2 { font-size: 15px; margin: 0 0 12px; }
.muted { color: var(--text-2); } .small { font-size: 12px; }
.grid { display: grid; gap: 16px; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); margin-bottom: 16px; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 16px; }
.wide { margin-bottom: 16px; }
.tile .label { color: var(--text-2); font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
.tile .value { font-size: 28px; font-weight: 600; margin: 4px 0 2px; font-variant-numeric: tabular-nums; }
.meter { height: 10px; border-radius: 5px; background: var(--wash); overflow: hidden; margin: 10px 0 6px; }
.meter > span { display: block; height: 100%; border-radius: 5px; }
.status { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; }
.dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--grid); white-space: nowrap; }
th { color: var(--text-2); font-weight: 600; font-size: 12px; }
td.num, th.num { text-align: right; }
.scroll { overflow-x: auto; }
dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; margin: 0; }
dt { color: var(--text-2); } dd { margin: 0; }
form.inline { display: flex; gap: 8px; align-items: end; flex-wrap: wrap; }
label { display: grid; gap: 4px; font-size: 12px; color: var(--text-2); }
input { font: inherit; padding: 6px 8px; border: 1px solid var(--axis); border-radius: 6px; background: var(--surface); color: var(--text); width: 120px; }
button { font: inherit; padding: 6px 14px; border-radius: 6px; border: 1px solid var(--axis); background: var(--surface); color: var(--text); cursor: pointer; }
button.primary { background: var(--s1); border-color: var(--s1); color: #fff; }
.notice { padding: 8px 12px; border-radius: 8px; margin-bottom: 16px; border: 1px solid var(--border); background: var(--surface); }
.legend { display: flex; gap: 16px; font-size: 12px; color: var(--text-2); margin-bottom: 6px; }
.legend i { display: inline-block; width: 10px; height: 10px; border-radius: 2px; margin-right: 6px; vertical-align: -1px; }
svg text { fill: var(--text-2); font-size: 11px; }
.hit { fill: transparent; } .hit:hover { fill: var(--wash); }
#tip { position: fixed; pointer-events: none; background: var(--surface); color: var(--text); border: 1px solid var(--border); border-radius: 6px;
  padding: 6px 9px; font-size: 12px; box-shadow: 0 4px 14px rgba(0,0,0,.15); display: none; white-space: pre; z-index: 9; }
details summary { cursor: pointer; color: var(--text-2); font-size: 12px; margin-top: 8px; }
`;

function shell(title: string, body: string, nonce?: string, script?: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>${esc(title)}</title><style>${STYLE}</style></head><body>${body}${
    nonce && script ? `<script nonce="${nonce}">${script}</script>` : ""
  }</body></html>`;
}

function offPage() {
  return shell(
    "SwiftCue server status",
    `<main><div class="card"><h1>The status page is off</h1><p class="muted">Set <code>ADMIN_TOKEN</code> on the server (a long random value) and restart it, then sign in here with that token.</p></div></main>`,
  );
}

function loginPage(error: string | null) {
  return shell(
    "Sign in · SwiftCue server status",
    `<main style="max-width:420px"><div class="card"><h1>SwiftCue server status</h1>
<p class="muted">Sign in with the server's admin token (<code>ADMIN_TOKEN</code>).</p>
${error ? `<p class="notice" role="alert">${esc(error)}</p>` : ""}
<form method="post" action="/admin/login" class="inline"><label>Admin token<input type="password" name="token" autocomplete="current-password" required autofocus style="width:260px"></label>
<button class="primary" type="submit">Sign in</button></form></div></main>`,
  );
}

function statusPage(s: SpendSummary, server: ServerStatus, accounts: Accounts | null, ledger: SpendLedger, nonce: string, notice: string | null) {
  const share = s.limitUsd > 0 ? s.month.cost / s.limitUsd : 1;
  const tone = share >= 1 ? "critical" : share >= 0.8 ? "warning" : "good";
  const toneText = share >= 1 ? "Limit reached: AI requests are paused" : share >= 0.8 ? "Close to the limit" : "Within the limit";
  const remaining = Math.max(0, s.limitUsd - s.month.cost);
  const monthName = new Date(s.monthStart).toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  const cacheShare = s.month.input > 0 ? s.month.cached / s.month.input : 0;
  const priced = ledger.pricesFor(server.model);
  const stats = accounts?.stats() ?? null;
  const emails = accounts ? accounts.emails(s.topUsers.map((u) => u.userId)) : new Map<string, string>();
  const okTone = server.aiConfigured && !server.lastError ? "good" : server.aiConfigured ? "warning" : "critical";
  const aiState = !server.aiConfigured
    ? "OpenAI key missing"
    : server.lastError && (!server.lastSuccessAt || server.lastError.at > server.lastSuccessAt)
      ? "Last request failed"
      : "Ready";

  const body = `<main>
<header class="top"><h1>SwiftCue server status</h1><span class="muted">Version ${esc(server.version)} · up ${duration(s.now - server.startedAt)} · ${when(s.now)}</span>
<span style="flex:1"></span><span class="muted small" id="refresh">Refreshes every 30 s</span>
<form method="post" action="/admin/logout"><button type="submit">Sign out</button></form></header>
${notice ? `<p class="notice" role="status">${esc(notice)}</p>` : ""}

<section class="grid">
  <div class="card tile"><div class="label">Spent in ${esc(monthName)}</div><div class="value">${usd(s.month.cost)}</div>
    <div class="meter" role="img" aria-label="${Math.round(share * 100)}% of the ${usd(s.limitUsd)} limit"><span style="width:${Math.min(100, share * 100).toFixed(1)}%;background:var(--${tone === "good" ? "s1" : tone})"></span></div>
    <div class="small"><span class="status"><span class="dot" style="background:var(--${tone})"></span>${toneText}</span></div>
    <div class="small muted">${Math.round(share * 100)}% of the ${usd(s.limitUsd)} monthly limit · ${usd(remaining)} left</div></div>
  <div class="card tile"><div class="label">Projected for the month</div><div class="value">${usd(s.projectedMonthUsd)}</div>
    <div class="small muted">At this month's daily average. ${s.projectedMonthUsd > s.limitUsd ? "On this pace the limit is reached before the month ends." : "On this pace the month stays under the limit."}</div></div>
  <div class="card tile"><div class="label">Today (UTC)</div><div class="value">${usd(s.today.cost)}</div>
    <div class="small muted">${int(s.today.requests)} requests · ${int(s.today.errors ?? 0)} failed</div></div>
  <div class="card tile"><div class="label">This month</div><div class="value">${int(s.month.requests)}</div>
    <div class="small muted">requests · first words in ${ms(s.month.ttft)} on average · ${Math.round(cacheShare * 100)}% of input from OpenAI's cache</div></div>
</section>

<section class="card wide"><h2>Spending limit</h2>
<p class="muted small" style="margin-top:-6px">When this month's estimated OpenAI spend reaches the limit, the server stops sending new requests to OpenAI until the next month (UTC) or until you raise it. Requests already running finish, so the total can pass the limit by a few cents. Set it to match the budget or the hard limit on your OpenAI account.</p>
<form method="post" action="/admin/settings" class="inline"><label>Monthly limit (US$)<input name="limit" inputmode="decimal" value="${s.limitUsd}" required></label><button class="primary" type="submit">Save limit</button></form>
</section>

<section class="card wide"><h2>Daily spend, last 30 days</h2>
<div class="legend">${KINDS.map((k) => `<span><i style="background:var(--s${k.slot})"></i>${k.label}</span>`).join("")}</div>
${dailyChart(s)}
<details><summary>Show as a table</summary><div class="scroll"><table><thead><tr><th>Day (UTC)</th>${KINDS.map((k) => `<th class="num">${k.label}</th>`).join("")}<th class="num">Total</th><th class="num">Requests</th></tr></thead><tbody>
${[...s.daily].reverse().map((d) => `<tr><td>${new Date(d.start).toISOString().slice(0, 10)}</td><td class="num">${usd(d.answer)}</td><td class="num">${usd(d.solve)}</td><td class="num">${usd(d.report)}</td><td class="num">${usd(d.answer + d.solve + d.report)}</td><td class="num">${int(d.requests)}</td></tr>`).join("")}
</tbody></table></div></details>
</section>

<section class="grid">
<div class="card"><h2>Requests by hour of day (UTC), last 30 days</h2>${hourlyChart(s)}
<details><summary>Show as a table</summary><table><thead><tr><th>Hour</th><th class="num">Requests</th><th class="num">Cost</th></tr></thead><tbody>
${s.hourly.map((h) => `<tr><td>${String(h.hour).padStart(2, "0")}:00</td><td class="num">${int(h.requests)}</td><td class="num">${usd(h.cost)}</td></tr>`).join("")}</tbody></table></details></div>
<div class="card"><h2>This month by request type</h2>
<table><thead><tr><th>Type</th><th class="num">Requests</th><th class="num">Cost</th><th class="num">Per request</th><th class="num">First words</th></tr></thead><tbody>
${KINDS.map((k) => {
  const row = s.byKind.find((r) => r.name === k.key);
  return `<tr><td><i class="dot" style="background:var(--s${k.slot});border-radius:2px;margin-right:6px"></i>${k.label}</td><td class="num">${int(row?.requests ?? 0)}</td><td class="num">${usd(row?.cost ?? 0)}</td><td class="num">${row && row.requests ? usd(row.cost / row.requests) : "–"}</td><td class="num">${ms(row?.ttft ?? null)}</td></tr>`;
}).join("")}
</tbody></table>
<h2 style="margin-top:18px">Tokens this month</h2>
<dl><dt>Input</dt><dd>${int(s.month.input)} (${int(s.month.cached)} from cache)</dd><dt>Output</dt><dd>${int(s.month.output)} (includes reasoning)</dd>
<dt>Failed</dt><dd>${int(s.month.errors ?? 0)}</dd><dt>Cancelled</dt><dd>${int(s.month.cancelled ?? 0)} <span class="muted small">(the app moved on; OpenAI doesn't report their partial cost)</span></dd>
${s.month.unpriced ? `<dt>Without a price</dt><dd>${int(s.month.unpriced)} <span class="muted small">(set the model's prices below)</span></dd>` : ""}</dl></div>
</section>

<section class="grid">
<div class="card"><h2>Server</h2><dl>
<dt>OpenAI</dt><dd><span class="status"><span class="dot" style="background:var(--${okTone})"></span>${aiState}</span></dd>
<dt>Model</dt><dd>${esc(server.model)} · effort ${esc(server.effort)} (solves and debriefs ${esc(server.deepEffort)})</dd>
<dt>Last success</dt><dd>${ago(server.lastSuccessAt, s.now)}</dd>
${server.lastError ? `<dt>Last error</dt><dd>${ago(server.lastError.at, s.now)}: ${esc(server.lastError.message)}</dd>` : ""}
<dt>Running now</dt><dd>${int(server.inFlight)} request(s)</dd>
<dt>Rate limit</dt><dd>${server.rateLimitPerMinute} AI requests per client per minute</dd>
<dt>Accounts</dt><dd>${server.accounts ? "On" : "Off (single user)"}</dd>
<dt>Payments</dt><dd>${server.billing ? "Stripe" : "Off"}</dd>
<dt>Crash reports</dt><dd>${server.crashReports ? "On" : "Off"}</dd>
<dt>Speech to text</dt><dd>On each user's device (Whisper)</dd></dl></div>
<div class="card"><h2>Users</h2>${
    stats
      ? `<dl><dt>Accounts</dt><dd>${int(stats.users)} (${int(stats.newLast7Days)} new in 7 days)</dd><dt>Pro</dt><dd>${int(stats.pro)}</dd><dt>Free</dt><dd>${int(stats.users - stats.pro)}</dd><dt>Session time this month</dt><dd>${minutes(stats.monthSeconds)}</dd><dt>Sessions today (UTC)</dt><dd>${int(stats.sessionsToday)}</dd><dt>Unused bought time</dt><dd>${minutes(stats.extraSeconds)}</dd></dl>
<h2 style="margin-top:18px">Top users this month</h2>${
          s.topUsers.length
            ? `<table><thead><tr><th>User</th><th class="num">Requests</th><th class="num">Cost</th></tr></thead><tbody>${s.topUsers
                .map((u) => `<tr><td>${esc(emails.get(u.userId) ?? u.userId.slice(0, 8))}</td><td class="num">${int(u.requests)}</td><td class="num">${usd(u.cost)}</td></tr>`)
                .join("")}</tbody></table>`
            : `<p class="muted">No requests from signed-in users yet this month.</p>`
        }`
      : `<p class="muted">Accounts are off, so requests aren't tied to users. Set <code>ACCOUNTS_DB</code> to see usage per user.</p>`
  }</div>
</section>

<section class="card wide"><h2>Token prices</h2>
<p class="muted small" style="margin-top:-6px">Costs here are estimates from the tokens OpenAI reports and these prices (US$ per million tokens). OpenAI's billing page is the final word. ${
    priced ? `Prices for ${esc(modelFamily(server.model))}: ${priced.source === "built-in" ? "OpenAI's published prices, built in" : priced.source === "environment" ? "from OPENAI_PRICE_*" : "saved here"}.` : `<strong>${esc(server.model)} has no known price: its cost counts as $0 until you set one, so the limit can't protect you.</strong>`
  }</p>
<form method="post" action="/admin/settings" class="inline"><input type="hidden" name="model" value="${esc(modelFamily(server.model))}">
<label>Input<input name="priceInput" inputmode="decimal" value="${priced?.prices.input ?? ""}" required></label>
<label>Cached input<input name="priceCached" inputmode="decimal" value="${priced?.prices.cachedInput ?? ""}" required></label>
<label>Output<input name="priceOutput" inputmode="decimal" value="${priced?.prices.output ?? ""}" required></label>
<button class="primary" type="submit">Save prices</button></form>
${priced?.source === "saved" ? `<form method="post" action="/admin/settings" class="inline" style="margin-top:8px"><input type="hidden" name="model" value="${esc(modelFamily(server.model))}"><input type="hidden" name="reset" value="1"><button type="submit">Use the built-in prices</button></form>` : ""}
${s.byModel.length ? `<table style="margin-top:14px"><thead><tr><th>Model this month</th><th class="num">Requests</th><th class="num">Input</th><th class="num">Output</th><th class="num">Cost</th></tr></thead><tbody>${s.byModel
    .map((m) => `<tr><td>${esc(m.name)}</td><td class="num">${int(m.requests)}</td><td class="num">${int(m.input)}</td><td class="num">${int(m.output)}</td><td class="num">${usd(m.cost)}</td></tr>`)
    .join("")}</tbody></table>` : ""}
</section>

<section class="card wide"><h2>Latest requests</h2><p class="muted small" style="margin-top:-6px">Only counts and timings are kept. Questions, documents and answers are never stored.</p>
${s.recent.length ? `<div class="scroll"><table><thead><tr><th>Time (UTC)</th><th>Type</th><th>Outcome</th><th>User</th><th>Model</th><th class="num">Input</th><th class="num">Cached</th><th class="num">Output</th><th class="num">First words</th><th class="num">Total</th><th class="num">Cost</th></tr></thead><tbody>${s.recent
    .map(
      (r) => `<tr><td>${when(r.at).slice(5, 16)}</td><td>${esc(KINDS.find((k) => k.key === r.kind)?.label ?? r.kind)}</td><td>${esc(r.outcome)}</td><td>${esc(r.userId ? (emails.get(r.userId) ?? accounts?.emails([r.userId]).get(r.userId) ?? r.userId.slice(0, 8)) : "–")}</td><td>${esc(r.model)}</td>
<td class="num">${int(r.input)}</td><td class="num">${int(r.cached)}</td><td class="num">${int(r.output)}</td><td class="num">${ms(r.ttftMs)}</td><td class="num">${ms(r.durationMs)}</td><td class="num">${r.cost === null ? "–" : usd(r.cost)}</td></tr>`,
    )
    .join("")}</tbody></table></div>` : `<p class="muted">No AI requests yet.</p>`}
</section>
<div id="tip" role="tooltip"></div>
</main>`;

  const script = `
const tip = document.getElementById("tip");
document.querySelectorAll("[data-tip]").forEach((el) => {
  el.addEventListener("mousemove", (e) => { tip.textContent = el.dataset.tip; tip.style.display = "block";
    const x = Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8); tip.style.left = x + "px"; tip.style.top = (e.clientY + 14) + "px"; });
  el.addEventListener("mouseleave", () => { tip.style.display = "none"; });
});
// Reload every 30 s to stay current, but never while a field is being edited.
setInterval(() => { const a = document.activeElement; if (!a || a.tagName !== "INPUT") location.replace("/admin"); }, 30000);
`;
  return shell("SwiftCue server status", body, nonce, script);
}

/** Rounds a maximum up to a tidy axis top (1, 2, 2.5 or 5 times a power of ten). */
function niceMax(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 2, 2.5, 5, 10]) if (step * power >= value) return step * power;
  return 10 * power;
}

function dailyChart(s: SpendSummary) {
  const W = 1040, H = 200, left = 52, right = 8, top = 8, bottom = 24;
  const plotW = W - left - right, plotH = H - top - bottom;
  const totals = s.daily.map((d) => d.answer + d.solve + d.report);
  const max = niceMax(Math.max(...totals, s.limitUsd > 0 ? 0 : 0));
  const slot = plotW / s.daily.length;
  const barW = Math.max(4, Math.min(22, slot - 6));
  const y = (v: number) => top + plotH - (v / max) * plotH;
  const ticks = [0, max / 2, max];
  let out = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Daily OpenAI spend by request type, last 30 days">`;
  for (const t of ticks) {
    out += `<line x1="${left}" x2="${W - right}" y1="${y(t)}" y2="${y(t)}" stroke="var(--${t === 0 ? "axis" : "grid"})" stroke-width="1"/>`;
    out += `<text x="${left - 6}" y="${y(t) + 4}" text-anchor="end">${usd(t)}</text>`;
  }
  s.daily.forEach((d, i) => {
    const x = left + i * slot + (slot - barW) / 2;
    let base = 0;
    const parts = KINDS.map((k) => ({ ...k, value: d[k.key] })).filter((p) => p.value > 0);
    parts.forEach((p, j) => {
      const y0 = y(base), y1 = y(base + p.value);
      const h = Math.max(1, y0 - y1 - (j > 0 ? 2 : 0));
      const isTop = j === parts.length - 1;
      out += isTop && h > 4
        ? `<path d="M${x},${y0 - (j > 0 ? 2 : 0)} V${y0 - (j > 0 ? 2 : 0) - h + 4} Q${x},${y0 - (j > 0 ? 2 : 0) - h} ${x + 4},${y0 - (j > 0 ? 2 : 0) - h} H${x + barW - 4} Q${x + barW},${y0 - (j > 0 ? 2 : 0) - h} ${x + barW},${y0 - (j > 0 ? 2 : 0) - h + 4} V${y0 - (j > 0 ? 2 : 0)} Z" fill="var(--s${p.slot})"/>`
        : `<rect x="${x}" y="${y0 - (j > 0 ? 2 : 0) - h}" width="${barW}" height="${h}" fill="var(--s${p.slot})"/>`;
      base += p.value;
    });
    const date = new Date(d.start).toISOString().slice(0, 10);
    const tip = `${date}\nTotal ${usd(totals[i]!)} · ${d.requests} requests\n${KINDS.map((k) => `${k.label}: ${usd(d[k.key])}`).join("\n")}`;
    out += `<rect class="hit" x="${left + i * slot}" y="${top}" width="${slot}" height="${plotH}" data-tip="${esc(tip)}"/>`;
    // Every 7th day, and the last one, unless it would crowd the label before it.
    if ((i % 7 === 0 && s.daily.length - 1 - i >= 3) || i === s.daily.length - 1) out += `<text x="${x + barW / 2}" y="${H - 6}" text-anchor="middle">${date.slice(5)}</text>`;
  });
  return out + "</svg>";
}

function hourlyChart(s: SpendSummary) {
  const W = 520, H = 170, left = 40, right = 6, top = 8, bottom = 22;
  const plotW = W - left - right, plotH = H - top - bottom;
  const max = niceMax(Math.max(...s.hourly.map((h) => h.requests)));
  const slot = plotW / 24;
  const barW = slot - 4;
  const y = (v: number) => top + plotH - (v / max) * plotH;
  let out = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Requests by hour of day, last 30 days">`;
  for (const t of [0, max / 2, max]) {
    out += `<line x1="${left}" x2="${W - right}" y1="${y(t)}" y2="${y(t)}" stroke="var(--${t === 0 ? "axis" : "grid"})"/>`;
    out += `<text x="${left - 6}" y="${y(t) + 4}" text-anchor="end">${Number.isInteger(t) ? t : t.toFixed(1)}</text>`;
  }
  s.hourly.forEach((h, i) => {
    const x = left + i * slot + 2;
    const hgt = (h.requests / max) * plotH;
    if (h.requests > 0) {
      out += hgt > 4
        ? `<path d="M${x},${y(0)} V${y(h.requests) + 4} Q${x},${y(h.requests)} ${x + 4},${y(h.requests)} H${x + barW - 4} Q${x + barW},${y(h.requests)} ${x + barW},${y(h.requests) + 4} V${y(0)} Z" fill="var(--s1)"/>`
        : `<rect x="${x}" y="${y(h.requests)}" width="${barW}" height="${Math.max(1, hgt)}" fill="var(--s1)"/>`;
    }
    out += `<rect class="hit" x="${left + i * slot}" y="${top}" width="${slot}" height="${plotH}" data-tip="${esc(`${String(h.hour).padStart(2, "0")}:00–${String(h.hour).padStart(2, "0")}:59 UTC\n${h.requests} requests · ${usd(h.cost)}`)}"/>`;
    if (i % 3 === 0) out += `<text x="${x + barW / 2}" y="${H - 6}" text-anchor="middle">${String(h.hour).padStart(2, "0")}</text>`;
  });
  return out + "</svg>";
}

export type { Prices };
