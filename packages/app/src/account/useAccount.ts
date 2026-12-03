import type { AccountInfo, CheckoutProduct } from "@swiftcue/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePlatform } from "../platform";
import { setAuthToken } from "./auth";
import { accountApi, ServerError } from "./client";

/** What is saved on the device: the email for display, and the sign-in token (encrypted on desktop). */
interface SavedAccount {
  serverUrl: string;
  email: string;
  token: string;
}

export interface AccountState {
  /** The server's answer: does it use accounts, and can it take payments? Null until checked. */
  server: { accounts: boolean; billing: boolean } | null;
  info: AccountInfo | null;
  signedIn: boolean;
  email: string;
  busy: boolean;
  error: string;
}

function readSaved(raw: unknown): SavedAccount | null {
  const v = raw as Partial<SavedAccount> | null;
  return v && typeof v.token === "string" && v.token && typeof v.email === "string" && typeof v.serverUrl === "string"
    ? { serverUrl: v.serverUrl, email: v.email, token: v.token }
    : null;
}

/**
 * The SwiftCue account for the configured server: sign in and out, plan and usage, payments.
 * A token belongs to the server that issued it; changing the server address signs out.
 */
export function useAccount(serverUrl: string, cloud: boolean, openUrl: (url: string) => void) {
  const { store } = usePlatform();
  const [state, setState] = useState<AccountState>({ server: null, info: null, signedIn: false, email: "", busy: false, error: "" });
  const saved = useRef<SavedAccount | null>(null);
  const [loaded, setLoaded] = useState(false);
  /** Only the newest refresh may update state: an older one (another server address) can finish later. */
  const generation = useRef(0);

  useEffect(() => {
    void store.load("account").then((raw) => {
      saved.current = readSaved(raw);
      setLoaded(true);
    });
  }, [store]);

  const refresh = useCallback(async () => {
    if (!cloud) return;
    const mine = ++generation.current;
    const stale = () => mine !== generation.current;
    try {
      const health = await accountApi.health(serverUrl);
      if (stale()) return;
      const server = { accounts: health.accounts === true, billing: health.billing === true };
      const account = saved.current?.serverUrl === serverUrl ? saved.current : null;
      setAuthToken(account?.token ?? "");
      if (!server.accounts || !account) {
        setState((s) => ({ ...s, server, info: null, signedIn: false, email: "", error: "" }));
        return;
      }
      const info = await accountApi.account(serverUrl);
      if (stale()) return;
      setState((s) => ({ ...s, server, info, signedIn: true, email: info.email, error: "" }));
    } catch (error) {
      if (stale()) return;
      if (error instanceof ServerError && error.code === "unauthorized") {
        // The token expired or was revoked: forget it.
        saved.current = null;
        setAuthToken("");
        void store.save("account", null);
        setState((s) => ({ ...s, info: null, signedIn: false, email: "", error: "You were signed out. Sign in again." }));
      } else {
        setState((s) => ({ ...s, server: s.server, error: error instanceof Error ? error.message : "The account could not be loaded." }));
      }
    }
  }, [cloud, serverUrl, store]);

  useEffect(() => {
    if (loaded) void refresh();
  }, [loaded, refresh]);

  // Back from the payment page: the plan may have changed.
  useEffect(() => {
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  const act = useCallback(async (work: () => Promise<void>) => {
    setState((s) => ({ ...s, busy: true, error: "" }));
    try {
      await work();
    } catch (error) {
      setState((s) => ({ ...s, error: error instanceof Error ? error.message : "That did not work." }));
    } finally {
      setState((s) => ({ ...s, busy: false }));
    }
  }, []);

  const signIn = useCallback(
    (mode: "signIn" | "signUp", email: string, password: string) =>
      act(async () => {
        const result = await accountApi[mode](serverUrl, email, password);
        saved.current = { serverUrl, email: result.account.email, token: result.token };
        setAuthToken(result.token);
        await store.save("account", saved.current);
        setState((s) => ({ ...s, info: result.account, signedIn: true, email: result.account.email }));
      }),
    [act, serverUrl, store],
  );

  const signOut = useCallback(
    () =>
      act(async () => {
        await accountApi.signOut(serverUrl).catch(() => undefined);
        saved.current = null;
        setAuthToken("");
        await store.save("account", null);
        setState((s) => ({ ...s, info: null, signedIn: false, email: "" }));
      }),
    [act, serverUrl, store],
  );

  const checkout = useCallback(
    (product: CheckoutProduct) =>
      act(async () => {
        openUrl((await accountApi.checkout(serverUrl, product)).url);
      }),
    [act, openUrl, serverUrl],
  );

  const portal = useCallback(
    () =>
      act(async () => {
        openUrl((await accountApi.portal(serverUrl)).url);
      }),
    [act, openUrl, serverUrl],
  );

  return { ...state, refresh, signIn, signOut, checkout, portal };
}

export type Account = ReturnType<typeof useAccount>;
