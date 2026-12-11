/** Wire types between the SwiftCue server and its clients. */

export const API_VERSION = "v1";

export interface HealthResponse {
  ok: true;
  version: string;
  /** True when the server can issue cloud speech-to-text tokens. */
  stt: boolean;
  /** True when the server can generate cloud AI answers. */
  ai: boolean;
  /** True when cloud features need a signed-in account (and are metered per plan). */
  accounts: boolean;
  /** True when the server can take payments. */
  billing: boolean;
}

/** POST /v1/stt/token */
export interface SttTokenResponse {
  /** Short-lived JWT. Only needs to be valid when the WebSocket opens. */
  token: string;
  /** Seconds until the token stops opening new connections. */
  expiresIn: number;
  /** Streaming endpoint, without query string. Clients add their own parameters. */
  listenUrl: string;
}

export interface ApiError {
  error: string;
  code:
    | "not_configured"
    | "unauthorized"
    | "rate_limited"
    | "upstream"
    | "bad_request"
    /** The plan's monthly allowance and the credits are used up. */
    | "limit_reached"
    | "email_taken"
    | "invalid_credentials";
}

export * from "./answer";
export * from "./solve";
export * from "./overlay";
export * from "./account";
export * from "./report";
export * from "./server";
export * from "./prompt";
