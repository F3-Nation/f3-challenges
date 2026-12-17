"use client";

import { useActionState, useRef, type ReactNode } from "react";
import { newRequestId } from "@/app/lib/request-id";

const NOT_SAVED = "That did not save. Check your signal and press the button again. A second press will not count twice.";

type Outcome = { ok: true } | { ok: false; reason: string };

/**
 * One organizer form. The request id is made on the first press and kept until
 * the action succeeds, so a press repeated after a dropped connection cannot
 * write twice. Pass `done` to show what came back, such as a new link.
 */
export function OrgForm<R extends Outcome>({
  action,
  label,
  children,
  done,
  className = "space-y-3",
  confirm,
}: {
  action: (prev: unknown, form: FormData) => Promise<R>;
  label: string;
  children?: ReactNode;
  done?: (result: Extract<R, { ok: true }>) => ReactNode;
  className?: string;
  /** Asked before anything is sent. */
  confirm?: string;
}) {
  const request = useRef<string | null>(null);
  const [state, run, pending] = useActionState(async (_: R | Outcome | null, form: FormData) => {
    if (confirm && !window.confirm(confirm)) return null;
    request.current ??= newRequestId();
    form.set("requestId", request.current);
    try {
      const result = await action(null, form);
      if (result.ok) request.current = null;
      return result;
    } catch {
      return { ok: false, reason: NOT_SAVED } as const;
    }
  }, null);

  return (
    <form action={run} className={className}>
      {children}
      <button
        type="submit"
        disabled={pending}
        className="min-h-11 rounded-xl bg-orange-700 px-5 font-semibold text-white disabled:opacity-60"
      >
        {pending ? "Saving" : label}
      </button>
      {state && !state.ok && (
        <p role="alert" className="font-semibold text-red-800">
          {state.reason}
        </p>
      )}
      {state?.ok && (done ? done(state as Extract<R, { ok: true }>) : <p role="status" className="font-semibold text-green-900">Saved.</p>)}
    </form>
  );
}

export const field = "min-h-11 w-full rounded-xl border-2 border-slate-500 bg-white px-3 text-base";
export const labelClass = "block text-sm font-semibold text-slate-800";
