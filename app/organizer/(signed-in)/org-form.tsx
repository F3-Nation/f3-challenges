"use client";

import { startTransition, useActionState, useEffect, useRef, type FormEvent, type ReactNode } from "react";
import { newRequestId } from "@/app/lib/request-id";

const NOT_SAVED = "That did not save. Check your signal and press the button again. A second press will not count twice.";

type Outcome = { ok: true } | { ok: false; reason: string };

/**
 * One organizer form. The request id is made on the first press and kept until
 * the action succeeds, so a press repeated after a dropped connection cannot
 * write twice. Pass `done` to show what came back, such as a new link.
 *
 * It submits from `onSubmit`, not `action`, because React clears a form after
 * every `action` run, and a refused save must keep what was typed. Pass
 * `clearOnSave` to empty the form after a save instead.
 */
export function OrgForm<R extends Outcome>({
  action,
  label,
  children,
  done,
  className = "space-y-3",
  confirm,
  clearOnSave = false,
  onSaved,
}: {
  action: (prev: unknown, form: FormData) => Promise<R>;
  label: string;
  children?: ReactNode;
  done?: (result: Extract<R, { ok: true }>) => ReactNode;
  className?: string;
  /** Asked before anything is sent. Cancel leaves the form as it was. */
  confirm?: string;
  clearOnSave?: boolean;
  onSaved?: () => void;
}) {
  const request = useRef<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  const [state, run, pending] = useActionState(async (_: R | Outcome | null, form: FormData) => {
    request.current ??= newRequestId();
    form.set("requestId", request.current);
    try {
      const result = await action(null, form);
      if (result.ok) {
        request.current = null;
        if (clearOnSave) formRef.current?.reset();
        onSaved?.();
      }
      return result;
    } catch {
      return { ok: false, reason: NOT_SAVED } as const;
    }
  }, null);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (confirm && !window.confirm(confirm)) return;
    const form = new FormData(e.currentTarget);
    startTransition(() => run(form));
  }

  // The button is disabled while saving, which drops keyboard focus to the page.
  // Bring it to the message, so a keyboard or screen reader user hears the result.
  useEffect(() => {
    if (state && !formRef.current?.contains(document.activeElement)) messageRef.current?.focus();
  }, [state]);

  return (
    <form ref={formRef} onSubmit={submit} className={className}>
      {children}
      <button
        type="submit"
        disabled={pending}
        className="min-h-11 rounded-xl bg-orange-700 px-5 font-semibold text-white disabled:opacity-60"
      >
        {pending ? "Saving" : label}
      </button>
      {state && (
        <div ref={messageRef} tabIndex={-1}>
          {state.ok ? (
            done ? (
              done(state as Extract<R, { ok: true }>)
            ) : (
              <p role="status" className="font-semibold text-green-900">
                Saved.
              </p>
            )
          ) : (
            <p role="alert" className="font-semibold text-red-800">
              {state.reason}
            </p>
          )}
        </div>
      )}
    </form>
  );
}

export const field = "min-h-11 w-full rounded-xl border-2 border-slate-500 bg-white px-3 text-base";
export const labelClass = "block text-sm font-semibold text-slate-800";
