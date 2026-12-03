import { serve } from "@hono/node-server";
import { configFromEnv, createApp } from "./app";

const config = configFromEnv();
// Bound to this machine by default. Set HOST=0.0.0.0 only with accounts or SWIFTCUE_CLIENT_KEY.
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT) || 8787;

if (host !== "127.0.0.1" && host !== "localhost" && !config.clientKey && !config.accountsDb) {
  console.error("Refusing to listen beyond localhost without accounts (ACCOUNTS_DB) or SWIFTCUE_CLIENT_KEY. Anyone could spend your API credits.");
  process.exit(1);
}

serve({ fetch: createApp(config).fetch, hostname: host, port }, (info) => {
  console.log(`SwiftCue server on http://${host}:${info.port}`);
  console.log(config.deepgramApiKey ? "Cloud transcription: ready" : "Cloud transcription: off (set DEEPGRAM_API_KEY)");
  console.log(config.anthropicApiKey ? "Cloud AI answers: ready" : "Cloud AI answers: off (set ANTHROPIC_API_KEY)");
  console.log(config.accountsDb ? `Accounts: on (${config.accountsDb})` : "Accounts: off (set ACCOUNTS_DB to require sign-in and plans)");
  console.log(config.billing ? "Payments: Stripe" : "Payments: off (set the STRIPE_* variables, with accounts on)");
  console.log(config.crashDir ? `Crash reports: saved to ${config.crashDir}` : "Crash reports: off");
});
