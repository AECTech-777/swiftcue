import { SESSION_HEADER } from "@swiftcue/shared";

/**
 * The signed-in account's token, for every request to the SwiftCue server.
 * One module-level value: the providers and transcribers read it at request time,
 * so signing in or out takes effect on the next request without rebuilding them.
 */
let token = "";

export function setAuthToken(value: string) {
  token = value;
}

/** The running live session, which answers and screen solves are part of. "" when none. */
let session = "";

export function setSessionId(value: string) {
  session = value;
}

export function authHeaders(): Record<string, string> {
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(session ? { [SESSION_HEADER]: session } : {}) };
}
