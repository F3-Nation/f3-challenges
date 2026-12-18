"use client";

import { useRef, useState } from "react";
import { NEW_DAY } from "@/app/lib/dates";
import { newRequestId } from "@/app/lib/request-id";
import { undoEntry } from "./actions";
import { NEW_DAY_MESSAGE, useViewDay } from "./new-day-check";

export const NOT_SAVED =
  "That did not save. Check your signal and tap again. A second tap will not count twice.";

/**
 * Undo for one entry. The request id is kept until an undo succeeds, so a tap
 * repeated after a dropped connection cannot undo twice.
 */
export function UndoButton({
  entryId,
  label = "Undo",
  onDone,
}: {
  entryId: string;
  label?: string;
  onDone?: (total: number, awards?: string) => void;
}) {
  // On a new day nothing may undo until the new view lands.
  const view = useViewDay();
  const requestId = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  // An error belongs to the day it happened on, and goes when the day turns.
  const [message, setMessage] = useState<{ text: string; error: boolean; viewDay: string } | null>(null);
  const shown = message && (!message.error || message.viewDay === view.viewDay) ? message : null;
  const say = (text: string, error: boolean) => setMessage({ text, error, viewDay: view.viewDay });

  async function undo() {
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
        say(result.reason, true);
      }
    } catch {
      say(NOT_SAVED, true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex flex-col items-start">
      <button
        type="button"
        onClick={() => void undo()}
        disabled={busy || view.locked}
        className="min-h-11 rounded-xl border-2 border-slate-700 px-4 font-semibold text-slate-900 disabled:opacity-60"
      >
        {busy ? "Saving" : label}
      </button>
      {shown && (
        <span
          role={shown.error ? "alert" : "status"}
          className={`mt-1 text-sm font-semibold ${shown.error ? "text-red-800" : "text-slate-900"}`}
        >
          {shown.text}
        </span>
      )}
    </span>
  );
}
