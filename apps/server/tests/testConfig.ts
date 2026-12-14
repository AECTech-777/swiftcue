import type { ServerConfig } from "../src/app.ts";

/** A server config for tests: an OpenAI key (for a mock), no accounts, no crash folder. */
export function testConfig(overrides: Partial<ServerConfig>): ServerConfig {
  return {
    openaiApiKey: "sk-test",
    openaiBaseUrl: null,
    openaiModel: "gpt-test",
    openaiEffort: "low",
    openaiDeepEffort: "medium",
    clientKey: null,
    allowedOrigins: ["app://swiftcue"],
    answerRateLimitPerMinute: 60,
    ...overrides,
  };
}
