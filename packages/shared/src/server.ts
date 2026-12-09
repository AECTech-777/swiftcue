/**
 * Which SwiftCue server the app talks to.
 *
 * Every build carries a built-in server address (set with SWIFTCUE_SERVER_URL when building),
 * so a fresh install works without setup. People who run their own server can override it in
 * Settings → Advanced. Older builds always saved the default address, even when nobody chose
 * it, so that value is not treated as a choice.
 */

/** The address builds used before the built-in server existed, and the fallback for development. */
export const LEGACY_SERVER_URL = "http://localhost:8787";

/** An http(s) address without a trailing slash, or null when the value isn't one. */
export function normalizeServerUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\/+$/, "");
  return SERVER_URL.test(trimmed) ? trimmed : null;
}

/** http(s)://host[:port][/path], with no spaces, query or fragment. */
const SERVER_URL = /^https?:\/\/(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?(\/[^\s?#]*)?$/i;

/** The built-in address from the build, or the development default. */
export function builtInServerUrl(value: unknown): string {
  return normalizeServerUrl(value) ?? LEGACY_SERVER_URL;
}

/** Decides the address from saved settings: the user's own choice, or the built-in server. */
export function resolveServerUrl(
  saved: { serverUrl?: unknown; serverUrlCustom?: unknown } | null | undefined,
  builtIn: string,
): { serverUrl: string; custom: boolean } {
  const url = normalizeServerUrl(saved?.serverUrl);
  const chosen =
    url !== null &&
    (saved?.serverUrlCustom === true || (saved?.serverUrlCustom === undefined && url !== LEGACY_SERVER_URL && url !== builtIn));
  return chosen ? { serverUrl: url, custom: true } : { serverUrl: builtIn, custom: false };
}

/** True for an address on this computer, where plain http is fine. */
export function isLocalServer(url: string): boolean {
  const host = /^https?:\/\/(\[[^\]]+\]|[^/:]+)/i.exec(url)?.[1]?.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}
