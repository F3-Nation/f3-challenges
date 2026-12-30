"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { passkeyCancelled } from "@/app/lib/passkey-cancelled";
import { addPasskey } from "@/app/lib/passkey-device";

/** Opens the device's own box as soon as the page shows, with a button for when it is closed or the browser wants a tap. */
export function PasskeySetup() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = useCallback(
    async (asked: boolean) => {
      const failed = "The passkey was not added. Try again, or skip it for now.";
      try {
        const problem = (await addPasskey())?.error;
        if (!problem) {
          // Someone who pressed Skip while the box was opening stays where they went.
          if (window.location.pathname === "/organizer/passkey") router.replace("/organizer");
          return;
        }
        // Nobody tapped anything yet, so a browser that refused is not their problem.
        if (asked && !passkeyCancelled(problem)) setError(failed);
      } catch {
        if (asked) setError(failed);
      }
      setBusy(false);
    },
    [router],
  );

  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void add(false);
  }, [add]);

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          setError(null);
          void add(true);
        }}
        className="mt-6 min-h-11 w-full rounded-xl bg-accent px-5 font-semibold text-on-accent disabled:opacity-60"
      >
        Set up my passkey
      </button>
      {error && (
        <p role="alert" className="mt-3 font-semibold text-danger-ink">
          {error}
        </p>
      )}
      <Link href="/organizer" replace className="mt-4 flex min-h-11 items-center justify-center text-sm text-ink-muted underline">
        Skip for now
      </Link>
    </>
  );
}
