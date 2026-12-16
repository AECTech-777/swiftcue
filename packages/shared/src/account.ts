/**
 * Accounts, plans and usage: the wire format between the SwiftCue server and the apps.
 * Prices and allowances live in one place (PLANS), so the server enforces exactly what
 * the app shows.
 */

export type PlanId = "free" | "pro";

export interface PlanInfo {
  id: PlanId;
  label: string;
  /** Shown in the app; the real price is the Stripe price the server is configured with. */
  price: string;
  /** Live-session minutes included every calendar month (UTC). */
  monthlyMinutes: number;
}

/**
 * Plans are measured in live-session time, not in answers: a session's clock runs from Start
 * listening to Stop, and every answer and screen solve inside it is included. A greeting costs no
 * more than a hard question. The server runs one OpenAI model for everyone (OPENAI_MODEL); check
 * the hours against that model's price before charging for Pro.
 */
export const PLANS: Record<PlanId, PlanInfo> = {
  free: { id: "free", label: "Free", price: "$0", monthlyMinutes: 15 },
  pro: { id: "pro", label: "Pro", price: "$19 a month", monthlyMinutes: 180 },
};

/** Extra session time, for use beyond the monthly minutes. It doesn't expire. */
export const TIME_PACK = { minutes: 60, price: "$10" };

export interface AccountInfo {
  email: string;
  plan: PlanId;
  /** Stripe subscription status, when there is one ("active", "past_due", "canceled", ...). */
  subscriptionStatus: string | null;
  /** "2026-11": the calendar month time is counted in. */
  period: string;
  /** Session time used this month, in seconds. */
  usedSeconds: number;
  /** The plan's monthly session time, in seconds. */
  allowanceSeconds: number;
  /** Bought time left, in seconds, used after the monthly time. */
  extraSeconds: number;
  /** Everything left: the rest of this month's time plus bought time. */
  remainingSeconds: number;
  /** The server can take payments (Stripe is configured). */
  billing: boolean;
}

/**
 * Live sessions: POST /v1/session/start, then /v1/session/beat every SESSION_BEAT_MS while the
 * session runs, and /v1/session/stop. The server charges the time between beats. With accounts,
 * answers and screen solves need a running session, named in the SESSION_HEADER header.
 */
export interface SessionResponse {
  id: string;
  /** False on a server without accounts: time isn't counted. */
  metered: boolean;
  /** Session time left, in seconds; null when not metered. */
  remainingSeconds: number | null;
}

export const SESSION_HEADER = "X-SwiftCue-Session";
export const SESSION_BEAT_MS = 30_000;

export interface AuthResponse {
  token: string;
  account: AccountInfo;
}

/** POST /v1/billing/checkout: the Pro subscription, or a pack of extra minutes. */
export type CheckoutProduct = "pro" | "time";

export interface UrlResponse {
  url: string;
}

/** POST /v1/errors: a JavaScript error, when the user allows crash reports. */
export interface ErrorReport {
  message: string;
  stack: string;
  source: "renderer" | "main" | "web";
  version: string;
  platform: string;
}

export function usagePeriod(at: number): string {
  return new Date(at).toISOString().slice(0, 7);
}
