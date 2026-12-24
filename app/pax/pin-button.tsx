"use client";

import { useActionState } from "react";
import { PushPin } from "@phosphor-icons/react";
import { NOT_SAVED } from "@/app/log/undo-button";
import { pinAction, type PinResult } from "./actions";

/** Pins or unpins the PAX whose page this is, and reads out which happened. */
export function PinButton({ paxId, name, pinned }: { paxId: string; name: string; pinned: boolean }) {
  const [result, action, pending] = useActionState(async (_: PinResult | null, form: FormData): Promise<PinResult> => {
    try {
      return await pinAction(form);
    } catch {
      return { ok: false, reason: NOT_SAVED };
    }
  }, null);
  return (
    <form action={action} className="mb-4 max-w-[560px] min-[1200px]:max-w-[520px]">
      <input type="hidden" name="paxId" value={paxId} />
      <input type="hidden" name="on" value={String(!pinned)} />
      {/* Not `disabled`, which would drop a keyboard user's focus. */}
      <button
        type="submit"
        aria-disabled={pending}
        onClick={(e) => pending && e.preventDefault()}
        aria-label={pinned ? `Unpin ${name}` : `Pin to track ${name}`}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border-2 border-line-strong px-4 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink aria-disabled:opacity-60"
      >
        <PushPin size={20} weight="bold" aria-hidden />
        {pinned ? "Unpin" : "Pin to track"}
      </button>
      <p role="status" className="sr-only">
        {!pending && result?.ok ? (result.pinned ? "Pinned" : "Unpinned") : ""}
      </p>
      {!pending && result && !result.ok && (
        <p role="alert" className="mt-2 text-sm font-semibold text-danger-ink">
          {result.reason}
        </p>
      )}
    </form>
  );
}
