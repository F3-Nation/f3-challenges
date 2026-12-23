"use client";

import type { FormEvent } from "react";
import { lineHint, shortDay, type DayLine } from "@/app/lib/log-lines";
import { NOTE_SEEN } from "@/app/lib/privacy";
import { Sheet } from "@/app/sheet";
import { pointsText } from "./log-line";

const FIELD =
  "mt-1 w-full rounded-lg border border-line-strong bg-raised px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";

/** The sheet for a line that needs more than a tap: an amount for a counter, a note, or both. */
export function EntrySheet({
  line,
  day,
  aoId,
  opener,
  busy,
  saving,
  error,
  onError,
  onSubmit,
  onClose,
}: {
  line: DayLine;
  day: string;
  aoId: string | undefined;
  opener: HTMLElement;
  busy: boolean;
  saving: boolean;
  /** Why the last try did not save. What was typed stays. */
  error: string | undefined;
  onError: (error: string) => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onClose: () => void;
}) {
  const counter = line.kind === "counter";
  const unit = line.unit ?? "amount";
  const hint = lineHint(line);

  function send(e: FormEvent<HTMLFormElement>) {
    const note = new FormData(e.currentTarget).get("note");
    if (line.noteRequired && !(typeof note === "string" && note.trim())) {
      e.preventDefault();
      onError("Add a short note first.");
      return;
    }
    onError("");
    onSubmit(e);
  }

  return (
    <Sheet title={line.name} opener={opener} onClose={onClose}>
      <form onSubmit={send} autoComplete="off" noValidate className="mt-1 space-y-3">
        <input type="hidden" name="activityId" value={line.id} />
        {aoId && <input type="hidden" name="aoId" value={aoId} />}
        <input type="hidden" name="day" value={day} />
        {hint && <p className="text-ink-muted wrap-anywhere">{hint}</p>}
        {counter && (
          <label className="block text-sm font-semibold">
            {unit.charAt(0).toUpperCase() + unit.slice(1)} to add
            <input name="amount" inputMode="decimal" className={`${FIELD} h-11`} />
          </label>
        )}
        {line.noteRequired && (
          <>
            <label className="block text-sm font-semibold">
              Note
              <textarea name="note" maxLength={500} rows={2} className={`${FIELD} py-2`} />
            </label>
            <p className="text-sm text-ink-muted">{NOTE_SEEN}</p>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm font-semibold text-danger-ink">
            {error}
          </p>
        )}
        <button
          disabled={busy}
          className="min-h-12 w-full rounded-lg border border-accent bg-accent px-4 py-2 font-bold text-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:border-line-strong disabled:bg-page disabled:text-ink"
        >
          {saving ? "Saving" : counter ? `Add ${unit} for ${shortDay(day)}` : `Log it, ${pointsText(line.points)}`}
        </button>
      </form>
    </Sheet>
  );
}
