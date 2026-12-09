import type { HealthResponse } from "@swiftcue/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { accountApi } from "./client";

export type ServerStatus =
  | { state: "off" }
  | { state: "checking" }
  | { state: "online"; health: HealthResponse; checkedAt: number }
  | { state: "offline"; checkedAt: number; failures: number };

/** How often to check while connected, and the slowest retry while the server can't be reached. */
export const ONLINE_CHECK_MS = 30_000;
const OFFLINE_RETRY_MS = [5_000, 10_000, 20_000, 30_000];

/**
 * Watches the SwiftCue server: whether it answers, and what it has turned on.
 * Checks when cloud mode starts, every 30 seconds, when the window gets focus and when the network
 * comes back. While the server can't be reached it retries sooner (5, 10, 20, then every 30 seconds).
 */
export function useServerStatus(serverUrl: string, enabled: boolean) {
  const [status, setStatus] = useState<ServerStatus>(enabled ? { state: "checking" } : { state: "off" });
  const failures = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Only the newest check may update state: an older one (another address) can finish later. */
  const generation = useRef(0);

  const check = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!enabled) return;
    const mine = ++generation.current;
    let next: ServerStatus;
    try {
      const health = await accountApi.health(serverUrl);
      if (health.ok !== true) throw new Error("not a SwiftCue server");
      failures.current = 0;
      next = { state: "online", health, checkedAt: Date.now() };
    } catch {
      failures.current += 1;
      next = { state: "offline", checkedAt: Date.now(), failures: failures.current };
    }
    if (mine !== generation.current) return;
    setStatus(next);
    const wait = next.state === "online" ? ONLINE_CHECK_MS : OFFLINE_RETRY_MS[Math.min(failures.current, OFFLINE_RETRY_MS.length) - 1]!;
    timer.current = setTimeout(() => void check(), wait);
  }, [enabled, serverUrl]);

  useEffect(() => {
    failures.current = 0;
    generation.current += 1;
    if (!enabled) {
      setStatus({ state: "off" });
      return;
    }
    setStatus({ state: "checking" });
    void check();
    const again = () => void check();
    window.addEventListener("focus", again);
    window.addEventListener("online", again);
    return () => {
      window.removeEventListener("focus", again);
      window.removeEventListener("online", again);
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [enabled, check]);

  return { status, recheck: check };
}
