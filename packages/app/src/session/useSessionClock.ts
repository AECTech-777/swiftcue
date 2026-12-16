import { SESSION_BEAT_MS } from "@swiftcue/shared";
import { useEffect, useState } from "react";
import { setSessionId } from "../account/auth";
import { accountApi, ServerError } from "../account/client";

export interface SessionClock {
  /** "running": time is counting (or the server doesn't count it); "no_time": the plan's time is used up. */
  status: "off" | "starting" | "running" | "no_time" | "error";
  /** False on a server without accounts. */
  metered: boolean;
  /** Seconds left when the server last answered; null when not metered. */
  remainingSeconds: number | null;
  /** When remainingSeconds was true (Date.now()), to count down between beats. */
  syncedAt: number;
  error: string;
}

const OFF: SessionClock = { status: "off", metered: false, remainingSeconds: null, syncedAt: 0, error: "" };

/**
 * The server-side live session that plans are measured in. It opens when listening starts, beats
 * every 30 seconds, and closes when listening stops (or the window closes). Answers and screen
 * solves carry its id. If the server can't be reached, it keeps trying on each beat.
 */
export function useSessionClock(active: boolean, serverUrl: string, enabled: boolean): SessionClock {
  const [clock, setClock] = useState<SessionClock>(OFF);

  useEffect(() => {
    if (!active || !enabled) {
      setClock(OFF);
      return;
    }
    let id = "";
    let metered = false;
    let closed = false;
    const update = (remaining: number | null) =>
      setClock({
        status: remaining !== null && remaining <= 0 ? "no_time" : "running",
        metered,
        remainingSeconds: remaining,
        syncedAt: Date.now(),
        error: "",
      });
    const failed = (error: unknown) => {
      if (closed) return;
      if (error instanceof ServerError && error.code === "limit_reached") {
        setClock({ status: "no_time", metered: true, remainingSeconds: 0, syncedAt: Date.now(), error: error.message });
      } else {
        setClock((current) => ({ ...current, status: id ? current.status : "error", error: error instanceof Error ? error.message : String(error) }));
      }
    };
    const start = async () => {
      try {
        const started = await accountApi.session(serverUrl, "start");
        if (closed) {
          void accountApi.session(serverUrl, "stop", started.id).catch(() => undefined);
          return;
        }
        id = started.id;
        metered = started.metered;
        setSessionId(id);
        update(started.remainingSeconds);
      } catch (error) {
        failed(error);
      }
    };
    const beat = async () => {
      if (!id) return start();
      if (!metered) return;
      try {
        update((await accountApi.session(serverUrl, "beat", id)).remainingSeconds);
      } catch (error) {
        if (error instanceof ServerError && error.code === "no_session") {
          id = "";
          setSessionId("");
          return start();
        }
        failed(error);
      }
    };
    const stop = (keepalive: boolean) => {
      if (id && metered) void accountApi.session(serverUrl, "stop", id, keepalive).catch(() => undefined);
      id = "";
      setSessionId("");
    };
    const onHide = () => stop(true);

    setClock({ ...OFF, status: "starting" });
    void start();
    const timer = setInterval(() => void beat(), SESSION_BEAT_MS);
    window.addEventListener("pagehide", onHide);
    return () => {
      closed = true;
      clearInterval(timer);
      window.removeEventListener("pagehide", onHide);
      stop(false);
    };
  }, [active, serverUrl, enabled]);

  return clock;
}

/** Seconds left now, counting down between beats. */
export function secondsLeft(clock: SessionClock, now = Date.now()): number | null {
  if (clock.remainingSeconds === null) return null;
  return Math.max(0, clock.remainingSeconds - Math.floor((now - clock.syncedAt) / 1000));
}
