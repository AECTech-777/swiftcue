/**
 * The signed-in account's token, for every request to the SwiftCue server.
 * One module-level value: the providers and transcribers read it at request time,
 * so signing in or out takes effect on the next request without rebuilding them.
 */
let token = "";

export function setAuthToken(value: string) {
  token = value;
}

export function authHeaders(): Record<string, string> {
  return token ? { Authorization: `Bearer ${token}` } : {};
}
