// Runs the bundled server (dist/server.mjs) the way production does, and checks it works:
// health and version, accounts on SQLite, sign-up and sign-in, and a clean stop on SIGTERM.
// Usage: npm run build -w @swiftcue/server && node apps/server/scripts/smoke.mjs
// The bundle is copied into an empty folder first, so it can't lean on node_modules.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const work = fs.mkdtempSync(path.join(os.tmpdir(), "swiftcue-smoke-"));
fs.mkdirSync(path.join(work, "dist"));
for (const file of ["server.mjs", "server.mjs.map"]) fs.copyFileSync(path.join(root, "dist", file), path.join(work, "dist", file));
fs.copyFileSync(path.join(root, "package.json"), path.join(work, "package.json"));

const port = 18000 + Math.floor(Math.random() * 1000);
const url = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ["--enable-source-maps", "dist/server.mjs"], {
  cwd: work,
  env: {
    PATH: process.env.PATH,
    HOST: "127.0.0.1",
    PORT: String(port),
    ACCOUNTS_DB: path.join(work, "data", "swiftcue.db"),
    CRASH_DIR: path.join(work, "data", "crashes"),
    USAGE_DB: path.join(work, "data", "usage.db"),
    ADMIN_TOKEN: "smoke-admin-token-0123456789abcdef",
    // Fake keys: the clients are built (so their bundled code loads) but never called.
    OPENAI_API_KEY: "sk-smoke",
    STRIPE_SECRET_KEY: "sk_test_smoke",
    STRIPE_WEBHOOK_SECRET: "whsec_smoke",
    STRIPE_PRICE_PRO: "price_pro",
    STRIPE_PRICE_CREDITS: "price_credits",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
child.stdout.on("data", (d) => (log += d));
child.stderr.on("data", (d) => (log += d));
const exited = new Promise((resolve) => child.once("exit", (code, signal) => resolve({ code, signal })));

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
  if (!ok) failures.push(name);
};
const post = (route, body, token) =>
  fetch(`${url}${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

try {
  let health = null;
  for (let i = 0; i < 100 && !health; i += 1) {
    health = await fetch(`${url}/health`).then((r) => r.json()).catch(() => null);
    if (!health) await new Promise((r) => setTimeout(r, 100));
  }
  check("the bundle starts and answers /health", health?.ok === true, log.trim().split("\n")[0] ?? "");
  check("health reports the package version", health?.version === pkg.version, String(health?.version));
  check("accounts, AI and payments are on", health?.accounts && health?.ai && health?.billing, JSON.stringify(health));
  check("health names the OpenAI model", typeof health?.model === "string" && health.model.length > 0, String(health?.model));

  const signup = await post("/v1/auth/signup", { email: "smoke@example.com", password: "smoke test password" });
  const auth = await signup.json();
  check("sign-up works (SQLite and scrypt in the bundle)", signup.status === 200 && typeof auth.token === "string", String(signup.status));
  const login = await post("/v1/auth/login", { email: "smoke@example.com", password: "smoke test password" });
  check("sign-in works", login.status === 200, String(login.status));
  const account = await fetch(`${url}/v1/account`, { headers: { Authorization: `Bearer ${auth.token}` } }).then((r) => r.json());
  check("a new account is on the Free plan", account.plan === "free", account.plan);
  check("the database is on disk", fs.existsSync(path.join(work, "data", "swiftcue.db")));

  const gate = await fetch(`${url}/admin`);
  check("the status page asks for its token", gate.status === 401, String(gate.status));
  const signIn = await fetch(`${url}/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token: "smoke-admin-token-0123456789abcdef" }),
    redirect: "manual",
  });
  const cookie = (signIn.headers.get("set-cookie") ?? "").split(";")[0];
  check("the status page signs in", cookie.startsWith("swiftcue_admin="), `${signIn.status}`);
  const page = await fetch(`${url}/admin`, { headers: { Cookie: cookie } });
  const html = await page.text();
  check("the status page shows the $10 spending limit", page.status === 200 && html.includes("$10.00"), String(page.status));
  check("the usage ledger is on disk", fs.existsSync(path.join(work, "data", "usage.db")));
} catch (error) {
  check("smoke test ran", false, String(error));
}

if (process.platform === "win32") {
  // Windows has no SIGTERM to send: kill() ends the process at once. CI checks the clean stop on Linux.
  child.kill();
  await exited;
  console.log("SKIP  clean stop on SIGTERM (not testable on Windows)");
} else {
  child.kill("SIGTERM");
  const result = await Promise.race([exited, new Promise((r) => setTimeout(() => r(null), 12_000))]);
  check("SIGTERM stops it cleanly with exit code 0", result?.code === 0, JSON.stringify(result));
  check("it says it is shutting down", /SIGTERM: shutting down/.test(log));
  if (!result) child.kill("SIGKILL");
}

fs.rmSync(work, { recursive: true, force: true });
if (failures.length) {
  console.log(`\n${failures.length} check(s) failed. Server output:\n${log}`);
  process.exit(1);
}
console.log("\nSmoke test passed.");
