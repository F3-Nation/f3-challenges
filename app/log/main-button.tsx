"use client";

import type { FormEvent } from "react";
import { Check } from "@phosphor-icons/react";
import type { LiveCredit, MainState } from "@/app/lib/log-lines";
import { SEEN } from "@/app/lib/privacy";
import { UndoButton } from "./undo-button";

/** Who logged a post the PAX did not tap themselves. Only their own taps can be undone. */
export const LOGGED_BY: Partial<Record<LiveCredit["source"], string>> = {
  organizer: "Logged by an organizer",
  f3nation: "From the backblast",
  form: "From the form",
};

const WORDS = {
  "no-ao": "Pick your AO",
  ready: "I was there",
  saving: "Saving",
  limit: "Limit reached",
  closed: "Not open that day",
};

const BIG = "block text-2xl font-black font-stretch-condensed";

/**
 * The one button of the log page, and the line under it. The line is always
 * there, so nothing moves when a tap lands, and Undo is never where the finger
 * just was.
 */
export function MainButton({
  state,
  detail,
  fields,
  busy,
  credit,
  what,
  unlogged,
  ignoreUndo,
  onPick,
  onSubmit,
  onUndone,
}: {
  state: MainState | "saving";
  /** "Fake AO North, today, 1 point". */
  detail: string;
  fields: { activityId: string; aoId: string; day: string } | null;
  busy: boolean;
  /** The entry that made it done, when there is one. */
  credit: LiveCredit | undefined;
  /** For Undo's name: "Fake AO North, today". */
  what: string;
  /** Nothing is logged this season, so the privacy sentence shows. */
  unlogged: boolean;
  ignoreUndo: () => boolean;
  onPick: (opener: HTMLElement) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onUndone: (total: number, awards?: string) => void;
}) {
  const by = credit && LOGGED_BY[credit.source];
  return (
    <>
      {state === "done" ? (
        <div
          data-main-action
          tabIndex={-1}
          className="flex min-h-20 w-full flex-col items-center justify-center rounded-lg border border-chip bg-chip px-4 py-4 text-center text-on-chip focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          <p className={`${BIG} flex items-center gap-2`}>
            <Check size={24} weight="bold" aria-hidden />
            Logged
          </p>
          <p className="font-semibold wrap-anywhere">{detail}</p>
        </div>
      ) : (
        <form onSubmit={onSubmit} autoComplete="off">
          {fields && Object.entries(fields).map(([name, value]) => <input key={name} type="hidden" name={name} value={value} />)}
          <button
            data-main-action
            type={state === "no-ao" ? "button" : "submit"}
            onClick={state === "no-ao" ? (e) => (e.preventDefault(), onPick(e.currentTarget)) : undefined}
            disabled={busy || state === "closed" || state === "limit"}
            className="min-h-20 w-full rounded-lg border border-accent bg-accent px-4 py-4 text-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:border-line-strong disabled:bg-page disabled:text-ink"
          >
            <span className={BIG}>{WORDS[state]}</span>
            <span className="block font-semibold wrap-anywhere">{state === "no-ao" ? "Then one tap logs your post" : detail}</span>
          </button>
        </form>
      )}
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 text-sm text-ink-muted">
        {state === "done" ? (
          <>
            <p className="min-w-0 flex-1">{by ?? "Second AO? Change it above."}</p>
            {credit?.source === "pax" && (
              <UndoButton key={credit.id} quiet entryId={credit.id} what={what} ignore={ignoreUndo} onDone={onUndone} />
            )}
          </>
        ) : (
          unlogged && <p className="py-1">{SEEN}</p>
        )}
      </div>
    </>
  );
}
