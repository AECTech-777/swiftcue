import type { AccountInfo, ApiError, AuthResponse, CheckoutProduct, HealthResponse, SessionResponse, UrlResponse } from "@swiftcue/shared";
import { authHeaders } from "./auth";

/** A failed server call, with the server's error code when it sent one. */
export class ServerError extends Error {
  constructor(
    message: string,
    readonly code: ApiError["code"] | "network" | "unknown",
    readonly status: number,
  ) {
    super(message);
  }
}

async function call<T>(serverUrl: string, path: string, init: RequestInit = {}): Promise<T> {
  const base = serverUrl.replace(/\/+$/, "");
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...authHeaders(), ...(init.headers as Record<string, string> | undefined) },
      signal: init.signal ?? AbortSignal.timeout(15_000),
    });
  } catch {
    throw new ServerError(`The SwiftCue server at ${base} could not be reached.`, "network", 0);
  }
  const body = (await res.json().catch(() => null)) as (T & Partial<ApiError>) | null;
  if (!res.ok) throw new ServerError(body?.error ?? `The SwiftCue server answered ${res.status}.`, body?.code ?? "unknown", res.status);
  return body as T;
}

export const accountApi = {
  health: (serverUrl: string) => call<HealthResponse>(serverUrl, "/health", { signal: AbortSignal.timeout(5000) }),
  signUp: (serverUrl: string, email: string, password: string) =>
    call<AuthResponse>(serverUrl, "/v1/auth/signup", { method: "POST", body: JSON.stringify({ email, password }) }),
  signIn: (serverUrl: string, email: string, password: string) =>
    call<AuthResponse>(serverUrl, "/v1/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  signOut: (serverUrl: string) => call<{ ok: boolean }>(serverUrl, "/v1/auth/logout", { method: "POST", body: "{}" }),
  account: (serverUrl: string) => call<AccountInfo>(serverUrl, "/v1/account"),
  checkout: (serverUrl: string, product: CheckoutProduct) =>
    call<UrlResponse>(serverUrl, "/v1/billing/checkout", { method: "POST", body: JSON.stringify({ product }) }),
  portal: (serverUrl: string) => call<UrlResponse>(serverUrl, "/v1/billing/portal", { method: "POST", body: "{}" }),
  session: (serverUrl: string, action: "start" | "beat" | "stop", id = "", keepalive = false) =>
    call<SessionResponse>(serverUrl, `/v1/session/${action}`, { method: "POST", body: JSON.stringify(action === "start" ? {} : { id }), keepalive }),
};
