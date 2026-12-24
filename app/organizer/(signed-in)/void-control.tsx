"use client";

import { useEffect, useRef, useState } from "react";
import { Sheet } from "@/app/sheet";
import { voidAction } from "./actions";
import { OrgForm } from "./org-form";
import { field, focusRing, labelClass } from "./styles";

/**
 * Void with a reason, in a sheet. A saved void redraws the row without its Void
 * button, which would drop keyboard focus to the page, so a "Saved" status takes
 * its place and takes the focus. `preview` says what award the void would take
 * back and what would pay in its place, and the status says what did.
 */
export function VoidControl({
  entryId,
  what,
  canVoid,
  preview,
}: {
  entryId: string;
  /** The row in words, such as "Tue, Feb 8: Post, 1 point". */
  what: string;
  canVoid: boolean;
  preview?: string;
}) {
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [voided, setVoided] = useState<{ awards?: string } | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const shown = voided && !canVoid;
  useEffect(() => {
    if (shown) status.current?.focus();
  }, [shown]);

  if (shown)
    return (
      <p ref={status} role="status" tabIndex={-1} className="mt-2 font-semibold text-ok-ink">
        Saved. This row is voided.{voided.awards ? ` ${voided.awards}` : ""}
      </p>
    );
  if (!canVoid) return null;
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={`Void ${what}`}
        onClick={(e) => setOpener(e.currentTarget)}
        className={`flex min-h-11 min-w-11 items-center rounded-lg font-semibold underline ${focusRing}`}
      >
        Void
      </button>
      {opener && (
        <Sheet title="Void this row" opener={opener} onClose={() => setOpener(null)}>
          <p className="mb-3 text-ink-muted wrap-anywhere">{what}</p>
          <OrgForm action={voidAction} label="Void this row" onSaved={(r) => setVoided({ awards: r.awards })}>
            <input type="hidden" name="entryId" value={entryId} />
            {preview && (
              <p className="rounded-xl border-2 border-warn-line bg-warn-surface p-3 text-warn-ink">If you void this: {preview}</p>
            )}
            <label htmlFor={`reason-${entryId}`} className={labelClass}>
              Reason
            </label>
            <input id={`reason-${entryId}`} name="reason" className={field} />
          </OrgForm>
        </Sheet>
      )}
    </>
  );
}
