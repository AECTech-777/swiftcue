/** Wire types between the SwiftCue server and its clients. */

export const API_VERSION = "v1";

export interface HealthResponse {
  ok: true;
  version: string;
  /** True when the server can generate AI answers (it has an OpenAI key). */
  ai: boolean;
  /** The OpenAI model the server answers with. */
  model: string;
  /** True when cloud features need a signed-in account (and are metered per plan). */
  accounts: boolean;
  /** True when the server can take payments. */
  billing: boolean;
}

export interface ApiError {
  error: string;
  code:
    | "not_configured"
    | "unauthorized"
    | "rate_limited"
    | "upstream"
    | "bad_request"
    /** The month's session time and any bought time are used up. */
    | "limit_reached"
    /** With accounts, answers and screen solves need a running live session. */
    | "no_session"
    /** The server reached its monthly OpenAI spending limit (set on its status page). */
    | "spend_limit"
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
