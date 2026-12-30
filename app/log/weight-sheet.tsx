"use client";

import { useRef, useState, useTransition } from "react";
import { NEW_DAY } from "@/app/lib/dates";
import { longDay, shortDay } from "@/app/lib/log-lines";
import { WEIGHT_SEEN } from "@/app/lib/privacy";
import { lostText, POUNDS_MESSAGE, poundsOf, type WeightLine } from "@/app/lib/weight-checks";
import { Sheet } from "@/app/sheet";
import { changeWeight } from "./actions";
import { useViewDay } from "./new-day-check";
import { NOT_SAVED } from "./undo-button";

const FIELD =
  "mt-1 h-11 w-full rounded-lg border border-line-strong bg-raised px-3 text-base focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink";
const SOLID =
  "min-h-12 w-full rounded-lg border border-accent bg-accent px-4 py-2 font-bold text-on-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:border-line-strong disabled:bg-page disabled:text-ink";
const LINK =
  "min-h-11 min-w-11 shrink-0 px-2 text-sm font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ink disabled:text-ink-muted";

type Send = { what: "start" | "day"; pounds: string } | { what: "delete"; day: string };

/**
 * A PAX's own weights on one line. It stays open after a save, so the PAX sees
 * the answer and the list. Saving a day again replaces it, so a tap repeated
 * after a dropped connection changes nothing.
 */
export function WeightSheet({
  name,
  weight,
  day,
  opener,
  onNewDay,
  onClose,
}: {
  name: string;
  weight: WeightLine;
  /** The day picked on the log page, which a new weight is for. */
  day: string;
  opener: HTMLElement;
  onNewDay: () => void;
  onClose: () => void;
}) {
  const view = useViewDay();
  const [saving, start] = useTransition();
  const [said, setSaid] = useState<{ text: string; error: boolean } | null>(null);
  const [changing, setChanging] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);
  const { goal, startDay } = weight;
  const asksStart = weight.start === null || changing;
  const early = startDay !== null && day < startDay;

  function send(input: Send, onSaved?: () => void) {
    if (view.turned()) return onNewDay();
    if (input.what !== "delete" && poundsOf(input.pounds) === null) return setSaid({ text: POUNDS_MESSAGE, error: true });
    const form = new FormData();
    form.set("activityId", weight.activityId);
    form.set("viewDay", view.viewDay);
    form.set("day", day);
    for (const [k, v] of Object.entries(input)) form.set(k, v);
    setSaid(null);
    start(async () => {
      try {
        const result = await changeWeight(null, form);
        if (!result.ok && result.reason === NEW_DAY) return onNewDay();
        setSaid(result.ok ? { text: result.text, error: false } : { text: result.reason, error: true });
        if (!result.ok) return;
        onSaved?.();
        // The box or the row that was pressed may be gone.
        status.current?.focus({ preventScroll: true });
      } catch {
        setSaid({ text: NOT_SAVED, error: true });
      }
    });
  }

  return (
    <Sheet title="Your weight" opener={opener} onClose={onClose}>
      <p className="font-semibold wrap-anywhere">{name}</p>
      <p className="mt-1 text-sm text-ink-muted">{WEIGHT_SEEN}</p>

      {asksStart ? (
        weight.startOpen ? (
          <Box
            key="start"
            label="Starting weight in pounds"
            button={changing ? "Change starting weight" : "Save starting weight"}
            value={weight.start === null ? "" : String(weight.start)}
            saving={saving}
            onSave={(pounds) => send({ what: "start", pounds }, () => setChanging(false))}
            note={
              view.viewDay < weight.startLastDay
                ? `You can change it through ${longDay(weight.startLastDay)}. Then it is fixed.`
                : "You can change it until the end of today. Then it is fixed."
            }
          />
        ) : (
          <p className="mt-3">A starting weight can no longer be added here.</p>
        )
      ) : (
        <>
          <div className="mt-2 flex min-h-11 items-center gap-3 border-b border-line">
            <p className="flex-1">
              Start: <span className="font-semibold">{weight.start} lbs</span>
            </p>
            {weight.startOpen && (
              <button type="button" disabled={saving} onClick={() => setChanging(true)} className={LINK}>
                Change<span className="sr-only"> starting weight</span>
              </button>
            )}
          </div>
          {early ? (
            <p className="mt-3">
              Your starting weight is from {longDay(startDay)}. Pick that day or a later one to add a weight.
            </p>
          ) : (
            <Box
              key={day}
              label={`Weight for ${shortDay(day)}, in pounds`}
              button="Save weight"
              value=""
              saving={saving}
              onSave={(pounds, clear) => send({ what: "day", pounds }, clear)}
              note={weight.weights.some((w) => w.day === day) ? "Saving again replaces that day's weight." : undefined}
            />
          )}
        </>
      )}

      <p
        ref={status}
        tabIndex={-1}
        role={said?.error ? "alert" : "status"}
        className={`mt-3 min-h-6 text-sm font-semibold outline-none ${said?.error ? "text-danger-ink" : "text-ink"}`}
      >
        {said?.text}
      </p>

      {weight.weights.length > 0 && (
        <>
          <h3 className="mt-2 text-base font-semibold">{lostText(weight.lost, goal)}</h3>
          <ul>
            {weight.weights.map((w) => (
              <li key={w.day} className="flex min-h-11 items-center gap-3 border-b border-line">
                <span className="flex-1">{shortDay(w.day)}</span>
                <span className="font-semibold">{w.pounds} lbs</span>
                <button
                  type="button"
                  disabled={saving}
                  aria-label={`Delete the weight for ${shortDay(w.day)}`}
                  onClick={() => send({ what: "delete", day: w.day })}
                  className={LINK}
                >
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Sheet>
  );
}

function Box({
  label,
  button,
  value,
  note,
  saving,
  onSave,
}: {
  label: string;
  button: string;
  value: string;
  note?: string;
  saving: boolean;
  onSave: (pounds: string, clear: () => void) => void;
}) {
  const [text, setText] = useState(value);
  return (
    <form
      noValidate
      autoComplete="off"
      aria-busy={saving}
      onSubmit={(e) => {
        e.preventDefault();
        onSave(text, () => setText(""));
      }}
      className="mt-3 space-y-3"
    >
      <label className="block text-sm font-semibold">
        {label}
        <input name="pounds" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} className={FIELD} />
      </label>
      {note && <p className="text-sm text-ink-muted">{note}</p>}
      <button disabled={saving} className={SOLID}>
        {saving ? "Saving" : button}
      </button>
    </form>
  );
}
