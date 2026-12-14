import { serve } from "@hono/node-server";
import { configFromEnv, createApp } from "./app";
import { SERVER_VERSION } from "./version";

const config = configFromEnv();
// Bound to this machine by default. Set HOST=0.0.0.0 only with accounts or SWIFTCUE_CLIENT_KEY.
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 8787;

if (host !== "127.0.0.1" && host !== "localhost" && !config.clientKey && !config.accountsDb) {
  console.error("Refusing to listen beyond localhost without accounts (ACCOUNTS_DB) or SWIFTCUE_CLIENT_KEY. Anyone could spend your API credits.");
  process.exit(1);
}

const app = createApp(config);
const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
  console.log(`SwiftCue server ${SERVER_VERSION} on http://${host}:${info.port}`);
  console.log(
    config.openaiApiKey
      ? `AI answers: ready (OpenAI ${config.openaiModel}, effort ${config.openaiEffort ?? "off"}; solves and reports ${config.openaiDeepEffort ?? "off"})`
      : "AI answers: off (set OPENAI_API_KEY)",
  );
  console.log("Speech-to-text: on each user's device (Whisper); no audio reaches this server");
  console.log(config.accountsDb ? `Accounts: on (${config.accountsDb})` : "Accounts: off (set ACCOUNTS_DB to require sign-in and plans)");
  console.log(config.billing ? "Payments: Stripe" : "Payments: off (set the STRIPE_* variables, with accounts on)");
  console.log(config.crashDir ? `Crash reports: saved to ${config.crashDir}` : "Crash reports: off");
  const ledger = app.services.ledger;
  console.log(`OpenAI spending limit: $${ledger.limitUsd()} a month, $${ledger.monthSpend().toFixed(2)} spent so far (${config.usageDb})`);
  console.log(
    config.adminToken
      ? `Status page: http://${host === "0.0.0.0" ? "<this server's address>" : host}:${info.port}/admin (sign in with ADMIN_TOKEN)`
      : "Status page: off (set ADMIN_TOKEN to turn on /admin)",
  );
});

// Hosts stop a container with SIGTERM (Ctrl+C sends SIGINT). Stop taking requests, let answers
// in progress finish for a few seconds, then close the accounts database cleanly.
// In a container Node is process 1, which ignores these signals unless they are handled.
const GRACE_MS = 8_000;
let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal}: shutting down`);
  const finish = () => {
    app.services.accounts?.close();
    app.services.ledger.close();
    process.exit(0);
  };
  server.close(finish);
  // Streams still open after the grace period are cut off.
  setTimeout(finish, GRACE_MS).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
