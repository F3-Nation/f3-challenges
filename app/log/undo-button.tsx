"use client";

import { useRef, useState } from "react";
import { NEW_DAY } from "@/app/lib/dates";
import { newRequestId } from "@/app/lib/request-id";
import { undoEntry } from "./actions";
import { useViewDay } from "./new-day-check";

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
  onDone?: (total: number) => void;
}) {
  // On a new day nothing may undo until the new view lands.
  const view = useViewDay();
  const requestId = useRef<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function undo() {
    if (view.turned()) return;
    requestId.current ??= newRequestId();
    const form = new FormData();
    form.set("entryId", entryId);
    form.set("requestId", requestId.current);
    form.set("viewDay", view.viewDay);
    setBusy(true);
    setError(null);
    try {
      const result = await undoEntry(null, form);
      if (result.ok) {
        requestId.current = null;
        onDone?.(result.total);
      } else if (result.reason === NEW_DAY) {
        view.newDay();
      } else {
        setError(result.reason);
      }
    } catch {
      setError(NOT_SAVED);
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
        {busy ? "Undoing" : label}
      </button>
      {error && (
        <span role="alert" className="mt-1 text-sm font-semibold text-red-800">
          {error}
        </span>
      )}
    </span>
  );
}
