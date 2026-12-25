"use client";

import { region } from "@/app/lib/region";

// Shown when a page cannot load, most often because the database is down.
// The form link comes from the region file, so a new one shows after a deploy.
const FORM = region.logging.formUrl;

// `retry` asks the server for the page again. `reset` would only redraw what
// the browser already has, which is this error, so it never recovers.
export default function ErrorPage({ retry }: { error: unknown; retry: () => void }) {
  return (
    <main className="mx-auto max-w-md px-4.5 pt-12 pb-[max(2rem,env(safe-area-inset-bottom))] max-[359px]:px-3.5">
      <h1 className="text-2xl font-black">Logging is down. Nothing you already logged is lost.</h1>
      <p className="mt-2 text-ink-muted">
        {FORM ? "Use the form for now. An organizer adds your points when the app is back." : "Try again in a few minutes."}
      </p>
      {FORM && (
        <a
          href={FORM}
          className="mt-4 flex min-h-11 items-center justify-center rounded-xl bg-accent px-4 font-bold text-on-accent"
        >
          Log on the form
        </a>
      )}
      <button
        type="button"
        onClick={retry}
        className="mt-3 flex min-h-11 w-full items-center justify-center rounded-xl border border-line-strong px-4 font-semibold"
      >
        Try again
      </button>
    </main>
  );
}
