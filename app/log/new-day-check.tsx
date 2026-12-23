"use client";

import {
  createContext,
  startTransition,
  use,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { dayHasTurned, msToNextMidnight } from "@/app/lib/dates";
import { showToday } from "./actions";

type ViewDay = {
  /** The date this view was drawn for. Every log and undo sends it. */
  viewDay: string;
  /** True from the moment the day has turned until a new view arrives. */
  locked: boolean;
  /** Checks the clock before a tap. If the day has turned, locks and refreshes. */
  turned: () => boolean;
  /** Locks and refreshes, for when the server says the day has turned. */
  newDay: () => void;
};

const Day = createContext<ViewDay | null>(null);

export function useViewDay(): ViewDay {
  const day = use(Day);
  if (!day) throw new Error("useViewDay needs a NewDayCheck around it");
  return day;
}

/** Shown near the button when a log or undo was refused because the day turned. */
export const NEW_DAY_MESSAGE = "It's a new day. Check the date and tap again.";

/** How long a refresh may take before the page offers to try again. */
const SLOW_MS = 10_000;

type Stuck = "offline" | "slow" | "failed" | null;

/**
 * An installed app left open overnight would still offer yesterday as Today,
 * and one left open before launch would still say "Opens". These checks are an
 * early warning; the server refuses a log from a stale view either way. When
 * the page comes back to the front, at the next midnight while it stays on
 * screen, and before every tap, compare the date, and on a new day lock every
 * log and undo button until today's view arrives. Offline it waits for the
 * signal instead of reloading.
 */
export function NewDayCheck({
  today,
  timezone,
  children,
}: {
  today: string;
  timezone: string;
  children: ReactNode;
}) {
  // The view day found stale. A view for any other day clears the lock.
  const [staleFor, setStaleFor] = useState<string | null>(null);
  // A view the server sent back for the same day: the device clock is ahead, so
  // the clock no longer locks this view and the server decides.
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [stuck, setStuck] = useState<Stuck>(null);
  const locked = staleFor === today;
  const refreshing = useRef(false);
  const focused = useRef<HTMLElement | null>(null);

  const refresh = useCallback(() => {
    if (!navigator.onLine) {
      setStuck("offline");
      return;
    }
    const from = today;
    setStuck(null);
    refreshing.current = true;
    startTransition(async () => {
      try {
        // The new view comes back with the answer. When the server is still on
        // the same day, the device clock is ahead: unlock and let the server judge.
        if ((await showToday()) === from)
          startTransition(() => {
            setConfirmed(from);
            setStaleFor(null);
          });
      } catch {
        setStuck(navigator.onLine ? "failed" : "offline");
      } finally {
        refreshing.current = false;
      }
    });
  }, [today]);

  const newDay = useCallback(() => {
    if (staleFor !== today) {
      const active = document.activeElement;
      focused.current = active instanceof HTMLElement && active !== document.body ? active : null;
      // flushSync commits the locked buttons before a tap queued behind this one.
      flushSync(() => setStaleFor(today));
    }
    if (!refreshing.current) refresh();
  }, [staleFor, today, refresh]);

  const turned = useCallback(() => {
    if (confirmed === today || !dayHasTurned(today, timezone)) return false;
    newDay();
    return true;
  }, [confirmed, today, timezone, newDay]);

  const check = useEffectEvent(() => {
    turned();
  });
  const retryOnline = useEffectEvent(() => {
    if (locked) refresh();
  });

  // Back to the front, back from the cache, and the next midnight on screen.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      if (document.visibilityState !== "visible") return;
      // A moment past midnight, so the date has surely turned.
      timer = setTimeout(run, msToNextMidnight(timezone) + 500);
    };
    const run = () => {
      check();
      arm();
    };
    const onVisible = () => (document.visibilityState === "visible" ? run() : clearTimeout(timer));
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) run();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onShow);
    const onOnline = () => retryOnline();
    window.addEventListener("online", onOnline);
    arm();
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("online", onOnline);
    };
  }, [today, timezone]);

  // A refresh that never answers must not lock the page for good.
  useEffect(() => {
    if (!locked || stuck) return;
    const timer = setTimeout(() => setStuck("slow"), SLOW_MS);
    return () => clearTimeout(timer);
  }, [locked, stuck]);

  // Disabled buttons drop focus. Put it back where it was, or on the main button.
  const wasLocked = useRef(false);
  useEffect(() => {
    if (locked) {
      wasLocked.current = true;
      return;
    }
    if (!wasLocked.current) return;
    wasLocked.current = false;
    const before = focused.current;
    focused.current = null;
    if (!before || (document.activeElement && document.activeElement !== document.body)) return;
    const usable = (el: HTMLElement | null) => !!el?.isConnected && !el.matches(":disabled");
    const main = document.querySelector<HTMLElement>("[data-main-action]");
    (usable(before) ? before : usable(main) ? main : null)?.focus();
  }, [locked]);

  return (
    <Day value={{ viewDay: today, locked, turned, newDay }}>
      {/* Held in view: a page scrolled down to the extras would hide why its buttons stopped. */}
      <div role="status" className="sticky top-[env(safe-area-inset-top)] z-10">
        {locked && (
          <div className="mb-4 mt-2 rounded-xl border-2 border-line-strong bg-sunken p-3">
            <p className="font-semibold">Updating to today</p>
            {stuck && (
              <>
                <p className="mt-1 text-sm text-ink">
                  {stuck === "offline"
                    ? "No signal. This page will update when you are back online."
                    : stuck === "failed"
                      ? "That did not load."
                      : "This is taking a while."}
                </p>
                <button
                  type="button"
                  onClick={refresh}
                  className="mt-2 min-h-11 rounded-xl border-2 border-line-strong bg-raised px-4 font-semibold text-ink"
                >
                  Try again
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {children}
    </Day>
  );
}
