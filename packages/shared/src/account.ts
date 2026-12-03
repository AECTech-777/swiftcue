/**
 * Accounts, plans and usage: the wire format between the SwiftCue server and the apps.
 * Prices and allowances live in one place (PLANS), so the server enforces exactly what
 * the app shows.
 */

export type PlanId = "free" | "pro";

/** What a request uses up. Transcription is metered in seconds. */
export type UsageKind = "answer" | "solve" | "sttSeconds";

export type Allowance = Record<UsageKind, number>;

export interface PlanInfo {
  id: PlanId;
  label: string;
  /** Shown in the app; the real price is the Stripe price the server is configured with. */
  price: string;
  /** Included every calendar month (UTC). */
  monthly: Allowance;
}

export const PLANS: Record<PlanId, PlanInfo> = {
  free: { id: "free", label: "Free", price: "$0", monthly: { answer: 25, solve: 5, sttSeconds: 30 * 60 } },
  pro: { id: "pro", label: "Pro", price: "$19 a month", monthly: { answer: 2000, solve: 400, sttSeconds: 30 * 3600 } },
};

/** Credits cover use beyond the monthly allowance. */
export const CREDIT_PACK = { credits: 300, price: "$10" };
/** Credits per unit once the allowance is used up: one answer, one solve, one minute of transcription. */
export const CREDIT_COST: Record<UsageKind, number> = { answer: 1, solve: 5, sttSeconds: 1 / 60 };

export interface AccountInfo {
  email: string;
  plan: PlanId;
  /** Stripe subscription status, when there is one ("active", "past_due", "canceled", ...). */
  subscriptionStatus: string | null;
  credits: number;
  /** "2026-11": the calendar month usage is counted in. */
  period: string;
  used: Allowance;
  allowance: Allowance;
  /** The server can take payments (Stripe is configured). */
  billing: boolean;
}

export interface AuthResponse {
  token: string;
  account: AccountInfo;
}

/** POST /v1/billing/checkout */
export type CheckoutProduct = "pro" | "credits";

export interface UrlResponse {
  url: string;
}

/** POST /v1/stt/usage: the app reports streamed seconds while listening. */
export interface SttUsageResponse {
  remainingSeconds: number;
}

/** POST /v1/errors: a JavaScript error, when the user allows crash reports. */
export interface ErrorReport {
  message: string;
  stack: string;
  source: "renderer" | "main" | "web";
  version: string;
  platform: string;
}

/** Credits needed to cover `units` of `kind` beyond the allowance (rounded up). */
export function creditsFor(kind: UsageKind, units: number): number {
  return Math.ceil(units * CREDIT_COST[kind] - 1e-9);
}

export function usagePeriod(at: number): string {
  return new Date(at).toISOString().slice(0, 7);
}
