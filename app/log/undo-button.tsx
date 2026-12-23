"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { NEW_DAY } from "@/app/lib/dates";
import { newRequestId } from "@/app/lib/request-id";
import { undoEntry } from "./actions";
import { NEW_DAY_MESSAGE, useViewDay } from "./new-day-check";

export const NOT_SAVED =
  "That did not save. Check your signal and tap again. A second tap will not count twice.";

/** A tap on Undo this soon after a save or an undo is the same tap, landing again. */
export const UNDO_WAIT_MS = 1000;

/**
 * Undo for one entry. The request id is kept until an undo succeeds, so a tap
 * repeated after a dropped connection cannot undo twice. Its parent is a
 * wrapping flex row: a message takes a line of its own under the row, so it
 * never squeezes the text beside the button.
 */
export function UndoButton({
  entryId,
  what,
  quiet = false,
  ignore,
  onDone,
}: {
  entryId: string;
  /** The entry, for a screen reader: "Post at an AO, Tue, Dec 22". */
  what: string;
  /** Words only, for a long list where a box on every row is too much. */
  quiet?: boolean;
  /** True while a tap should do nothing, such as just after a save. */
  ignore?: () => boolean;
  onDone?: (total: number, awards?: string) => void;
}) {
  // On a new day nothing may undo until the new view lands.
  const view = useViewDay();
  const router = useRouter();
  const requestId = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  // A disabled button drops focus. One that failed takes it back, for the next try.
  const failed = useRef(false);
  useEffect(() => {
    if (busy || !failed.current) return;
    failed.current = false;
    if (!document.activeElement || document.activeElement === document.body) button.current?.focus({ preventScroll: true });
  }, [busy]);
  // An error belongs to the day it happened on, and goes when the day turns.
  const [message, setMessage] = useState<{ text: string; error: boolean; viewDay: string } | null>(null);
  const shown = message && (!message.error || message.viewDay === view.viewDay) ? message : null;
  const say = (text: string, error: boolean) => setMessage({ text, error, viewDay: view.viewDay });

  async function undo() {
    if (ignore?.()) return;
    if (view.turned()) {
      say(NEW_DAY_MESSAGE, false);
      return;
    }
    requestId.current ??= newRequestId();
    const form = new FormData();
    form.set("entryId", entryId);
    form.set("requestId", requestId.current);
    form.set("viewDay", view.viewDay);
    setBusy(true);
    setMessage(null);
    try {
      const result = await undoEntry(null, form);
      if (result.ok) {
        requestId.current = null;
        onDone?.(result.total, result.awards);
      } else if (result.reason === NEW_DAY) {
        view.newDay();
        say(NEW_DAY_MESSAGE, false);
      } else {
        failed.current = true;
        say(result.reason, true);
        // Most often undone on another phone or tab, so this page is behind.
        router.refresh();
      }
    } catch {
      failed.current = true;
      say(NOT_SAVED, true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="contents">
      <button
        ref={button}
        type="button"
        onClick={() => void undo()}
        disabled={busy || view.locked}
        aria-label={busy ? undefined : `Undo ${what}`}
        className={`min-h-11 shrink-0 rounded-xl font-semibold disabled:opacity-60 ${
          quiet ? "min-w-11 px-2 text-sm text-ink-muted underline underline-offset-2" : "border-2 border-line-strong px-4 text-ink"
        }`}
      >
        {busy ? "Saving" : "Undo"}
      </button>
      {shown && (
        <span
          role={shown.error ? "alert" : "status"}
          className={`order-last basis-full pb-1 pr-3 text-sm font-semibold ${shown.error ? "text-danger-ink" : "text-ink"}`}
        >
          {shown.text}
        </span>
      )}
    </span>
  );
}
