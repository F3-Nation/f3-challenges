"use client";

import { useEffect, useRef, useState } from "react";
import { voidAction } from "./actions";
import { OrgForm, field, labelClass } from "./org-form";

/**
 * Void with a reason. A saved void redraws the row without this form, which
 * would drop keyboard focus to the page, so a "Saved" status takes its place
 * and takes the focus. `preview` says what award the void would take back and
 * what would pay in its place, and the status says what did.
 */
export function VoidControl({ entryId, canVoid, preview }: { entryId: string; canVoid: boolean; preview?: string }) {
  const [voided, setVoided] = useState<{ awards?: string } | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const shown = voided && !canVoid;
  useEffect(() => {
    if (shown) status.current?.focus();
  }, [shown]);

  if (shown)
    return (
      <p ref={status} role="status" tabIndex={-1} className="mt-2 font-semibold text-green-900">
        Saved. This row is voided.{voided.awards ? ` ${voided.awards}` : ""}
      </p>
    );
  if (!canVoid) return null;
  return (
    <details className="mt-2">
      <summary className="flex min-h-11 cursor-pointer items-center font-semibold underline">Void</summary>
      <OrgForm action={voidAction} label="Void this row" className="mt-2 space-y-3" onSaved={(r) => setVoided({ awards: r.awards })}>
        <input type="hidden" name="entryId" value={entryId} />
        {preview && <p className="rounded-xl border-2 border-amber-700 bg-amber-50 p-3 text-amber-950">If you void this: {preview}</p>}
        <label htmlFor={`reason-${entryId}`} className={labelClass}>
          Reason
        </label>
        <input id={`reason-${entryId}`} name="reason" className={field} />
      </OrgForm>
    </details>
  );
}
