"use client";

import { createContext, use, useEffect, useTransition, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import { dayHasTurned } from "@/app/lib/dates";

const Updating = createContext(false);

/** True from the moment the day has turned until the new view arrives. */
export function useUpdating() {
  return use(Updating);
}

/**
 * An installed app left open overnight would still offer yesterday as Today,
 * and one left open before launch would still say "Opens". When the page comes
 * back to the front on a new day, ask the server again, and lock every log and
 * undo button until the new view lands.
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
  const router = useRouter();
  const [updating, startTransition] = useTransition();

  useEffect(() => {
    const check = () => {
      if (!dayHasTurned(today, timezone)) return;
      // flushSync commits the locked buttons before a tap queued behind this event.
      flushSync(() => startTransition(() => router.refresh()));
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) check();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onShow);
    };
  }, [today, timezone, router]);

  return (
    <Updating value={updating}>
      <div role="status">
        {updating && (
          <p className="mb-4 mt-2 rounded-xl border-2 border-slate-700 bg-slate-100 p-3 font-semibold">
            Updating to today
          </p>
        )}
      </div>
      {children}
    </Updating>
  );
}
