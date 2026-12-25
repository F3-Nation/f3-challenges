"use client";

import { startTransition, useActionState, useEffect, useEffectEvent, useRef, useState, type FormEvent, type ReactNode } from "react";
import { newRequestId } from "@/app/lib/request-id";

const NOT_SAVED = "That did not save. Check your signal and press the button again. A second press will not count twice.";

/**
 * Request ids of presses with no answer yet, by what was sent. A form in a sheet
 * is gone once the sheet is closed; the same entry typed again must still carry
 * the id of the press that may have saved.
 */
const unanswered = new Map<string, string>();

type Outcome = { ok: true } | { ok: false; reason: string; revert?: string[]; savedBefore?: true };

function forgetPress(id: string | null) {
  for (const [sent, kept] of unanswered) if (kept === id) unanswered.delete(sent);
}

/** Puts the named fields back to the value the page was drawn with: the saved one. */
function revertFields(form: HTMLFormElement | null, names: string[] = []) {
  for (const name of names)
    for (const el of form?.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`) ?? []) {
      if (el.type === "checkbox" || el.type === "radio") el.checked = el.defaultChecked;
      else el.value = el.defaultValue;
    }
}

/**
 * One organizer form. The request id is made on the first press and kept until
 * the action succeeds, so a press repeated after a dropped connection, or two
 * presses that land at once, cannot write twice. Pass `done` to show what came
 * back, such as a new link.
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
  outline = false,
  ariaLabel,
  onSaved,
  check,
  disabled = false,
  buttonClass,
  describedBy,
}: {
  action: (prev: unknown, form: FormData) => Promise<R>;
  label: ReactNode;
  children?: ReactNode;
  done?: (result: Extract<R, { ok: true }>) => ReactNode;
  className?: string;
  /** Asked before anything is sent. Cancel leaves the form as it was. */
  confirm?: string;
  /**
   * Runs after the browser's own checks and before `confirm`. A message stops
   * the press and is shown, so the question is asked only of a save that can work.
   */
  check?: (form: FormData) => string | null;
  clearOnSave?: boolean;
  /** A button that is not the screen's one solid action. */
  outline?: boolean;
  /** The button's full name, when `label` alone does not say what it acts on. */
  ariaLabel?: string;
  disabled?: boolean;
  /** Replaces the button's look, such as a whole row. */
  buttonClass?: string;
  /** The id of text that says more about the button, such as why it is off. */
  describedBy?: string;
  /** Runs after a save, with what came back. */
  onSaved?: (result: Extract<R, { ok: true }>) => void;
}) {
  const request = useRef<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const messageRef = useRef<HTMLDivElement>(null);
  // An error or "Saved." stops showing once the form is changed, or when the
  // browser itself refuses a press, so it never sits beside something it does
  // not describe. What `done` shows stays: a new link shows only once.
  const [hidden, setHidden] = useState<unknown>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [state, run, pending] = useActionState(async (_: R | Outcome | null, form: FormData) => {
    try {
      const result = await action(null, form);
      if (result.ok) {
        forgetPress(request.current);
        request.current = null;
        if (clearOnSave) formRef.current?.reset();
        onSaved?.(result as Extract<R, { ok: true }>);
      } else {
        // The first press is answered now, so this entry typed in a new sheet is
        // a new one. This form keeps its id: pressing again must not add a row.
        if (result.savedBefore) forgetPress(request.current);
        // A refusal that saved nothing, such as a Gauntlet box changed on the
        // wrong day, puts that box back, so it never shows an unsaved state.
        revertFields(formRef.current, result.revert);
      }
      return result;
    } catch {
      return { ok: false, reason: NOT_SAVED } as const;
    }
  }, null);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const bad = check?.(form) ?? null;
    setRefused(bad);
    if (bad) return;
    if (confirm && !window.confirm(confirm)) return;
    // Set here, not when the save starts: a second press that lands before the
    // first one returns carries the same id, so the server answers it with the first result.
    const sent = JSON.stringify([typeof label === "string" ? label : "", ...form]);
    request.current ??= unanswered.get(sent) ?? newRequestId();
    unanswered.set(sent, request.current);
    form.set("requestId", request.current);
    startTransition(() => run(form));
  }

  function forget() {
    setHidden(state);
    setRefused(null);
  }

  // "invalid" does not bubble, so it is caught on its way down to the box.
  const onInvalid = useEffectEvent(forget);
  useEffect(() => {
    const form = formRef.current;
    const listener = () => onInvalid();
    form?.addEventListener("invalid", listener, true);
    return () => form?.removeEventListener("invalid", listener, true);
  }, []);

  const shown: Outcome | null = refused
    ? { ok: false, reason: refused }
    : state && ((state.ok && done) || state !== hidden)
      ? state
      : null;

  // The button is disabled while saving, which drops keyboard focus to the page.
  // Bring it to the message, so a keyboard or screen reader user hears the result.
  // Never from another box: what is being typed there would be lost.
  useEffect(() => {
    if (state && (!document.activeElement || document.activeElement === document.body)) messageRef.current?.focus();
  }, [state]);

  return (
    <form ref={formRef} onSubmit={submit} onChange={forget} aria-busy={pending} className={className}>
      {children}
      <button
        type="submit"
        disabled={pending || disabled}
        aria-label={pending ? undefined : ariaLabel}
        aria-describedby={describedBy}
        className={
          buttonClass ??
          `min-h-11 max-w-full rounded-xl px-5 font-semibold wrap-anywhere disabled:opacity-60 ${
            outline ? "border-2 border-line-strong" : "bg-accent text-on-accent"
          }`
        }
      >
        {pending ? "Saving" : label}
      </button>
      {shown && (
        <div ref={messageRef} tabIndex={-1}>
          {shown.ok ? (
            done ? (
              done(shown as Extract<R, { ok: true }>)
            ) : (
              <p role="status" className="font-semibold text-ok-ink">
                Saved.
              </p>
            )
          ) : (
            <p role="alert" className="font-semibold text-danger-ink">
              {shown.reason}
            </p>
          )}
        </div>
      )}
    </form>
  );
}
