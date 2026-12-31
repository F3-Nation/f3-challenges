"use client";

import { startTransition, useOptimistic, useState, type FormEvent } from "react";
import { Check } from "@phosphor-icons/react";
import {
  amountText,
  amountWithUnit,
  dailyMonth,
  lineNewest,
  lineOn,
  progressText,
  quickAmounts,
  shortDay,
  type LogLine,
  type MonthDay,
} from "@/app/lib/log-lines";
import { Meter, pointsText, ROW_BUTTON, RowWords } from "./log-line";
import { UndoButton } from "./undo-button";

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const MOVE =
  "min-h-11 min-w-11 px-1 font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ink";

/**
 * A counter with a daily limit: the picked day with its quick amounts, then a
 * month of days to check off. A tap on a day adds what it still needs. A tap on
 * a finished one undoes the last amount the PAX added there.
 */
export function DailyCounter({
  line,
  day,
  today,
  busy,
  locked,
  saving,
  onSubmit,
  onOpenEntry,
  onDay,
  ignoreUndo,
  onUndone,
}: {
  line: LogLine;
  /** The day picked on the log page, which the quick amounts are for. */
  day: string;
  today: string;
  busy: boolean;
  /** A new day has begun, so nothing may log until the page is drawn again. */
  locked: boolean;
  saving: boolean;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onOpenEntry: (lineId: string, opener: HTMLElement) => void;
  onDay: (day: MonthDay) => boolean;
  ignoreUndo: () => boolean;
  onUndone: (lineId: string, what: string, total: number, awards?: string) => void;
}) {
  // The days tapped and not yet answered, so a PAX can check off a week without waiting for each one.
  const [tapped, tap] = useOptimistic<Record<string, boolean>, MonthDay>({}, (all, d) => ({ ...all, [d.day]: !d.done }));
  const newest = lineNewest(line);
  const last = today < line.to ? today : line.to;
  const [shown, setShown] = useState<string | null>(null);
  if (!newest || line.dailyLimit === null) return null;

  const limit = line.dailyLimit;
  const month = dailyMonth(line, shown ?? (day > line.to ? line.to : day < line.from ? line.from : day), last);
  const picked = lineOn(line, day);
  const mine = line.amounts.find((a) => a.day === day);
  const amount = mine?.amount ?? 0;
  const done = tapped[day] ?? amount >= limit;
  const when = day === today ? "today" : shortDay(day);
  const move = (label: string, to: string | null) => (
    <button type="button" aria-label={`${label} month of ${line.name}`} onClick={() => setShown(to)} disabled={!to} className={`${MOVE} ${to ? "" : "invisible"}`}>
      {label}
    </button>
  );
  const add = (value: string, words: string, label: string) => (
    <form key={value} onSubmit={onSubmit} autoComplete="off">
      <input type="hidden" name="activityId" value={line.id} />
      <input type="hidden" name="day" value={day} />
      <input type="hidden" name="amount" value={value} />
      <button disabled={busy} aria-label={label} className={ROW_BUTTON}>
        <RowWords saving={value === "rest" && saving && Object.keys(tapped).length === 0}>{words}</RowWords>
      </button>
    </form>
  );

  return (
    <section
      data-line={line.id}
      tabIndex={-1}
      aria-label={line.name}
      className="mt-8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink min-[1200px]:mt-0"
    >
      <h2 className="text-xl wrap-anywhere">{line.name}</h2>
      {line.hint && <p className="text-sm text-ink-muted wrap-anywhere">{line.hint}</p>}
      {picked && (
        <div className="mt-2">
          <div className="flex min-h-11 flex-wrap items-center gap-x-3">
            <p className="mr-auto font-semibold">
              {day === today ? "Today" : shortDay(day)}: {amountText(done ? limit : Math.min(amount, limit))} of{" "}
              {amountWithUnit(limit, line.unit)}
            </p>
            {mine?.undoId && (
              <UndoButton
                key={mine.undoId}
                quiet
                entryId={mine.undoId}
                what={`the last amount for ${line.name}, ${when}`}
                ignore={ignoreUndo}
                onDone={(total, awards) => onUndone(line.id, `${line.name}, ${when}`, total, awards)}
              />
            )}
          </div>
          <Meter soFar={done ? limit : amount} target={limit} />
          {/* As tall when the day is done, so nothing below moves. */}
          <div className="mt-2 flex min-h-11 flex-wrap items-center gap-2 *:ml-0">
            {done ? (
              <p className="flex items-center gap-2 font-semibold">
                <Check size={22} weight="bold" aria-hidden />
                Done {day === today ? "for today" : `for ${shortDay(day)}`}
              </p>
            ) : (
              <>
                {quickAmounts(limit).map((n) =>
                  add(String(n), `+${amountText(n)}`, `+${amountText(n)}, add ${amountWithUnit(n, line.unit)} to ${line.name}, ${when}`),
                )}
                <button
                  type="button"
                  aria-haspopup="dialog"
                  aria-label={`Other amount for ${line.name}, ${when}`}
                  disabled={busy}
                  onClick={(e) => onOpenEntry(line.id, e.currentTarget)}
                  className={ROW_BUTTON}
                >
                  Other
                </button>
                {add("rest", "Finish day", `Finish day for ${line.name}, ${when}`)}
              </>
            )}
          </div>
        </div>
      )}

      <div className="mt-4 flex min-h-11 flex-wrap items-center gap-x-2">
        <h3 className="mr-auto text-base font-semibold">
          {month.name}: {month.done} of {month.of} days done
        </h3>
        {(month.earlier || month.later) && (
          <>
            {move("Earlier", month.earlier)}
            {move("Later", month.later && month.later <= last ? month.later : null)}
          </>
        )}
      </div>
      <p className="text-sm text-ink-muted">Tap a day you finished. Tap it again to undo.</p>
      <div aria-hidden className="mt-2 grid grid-cols-7 gap-1 text-center text-sm font-semibold text-ink-muted">
        {WEEKDAYS.map((name) => (
          <span key={name}>{name.slice(0, 1)}</span>
        ))}
      </div>
      <ol className="mt-1 grid grid-cols-7 gap-1">
        {month.days.map((d, i) => {
          const full = tapped[d.day] ?? d.done;
          const part = !full && !d.done && d.amount > 0 && d.state === "open";
          const state = full ? "done" : part ? `${amountText(d.amount)} of ${amountWithUnit(limit, line.unit)}` : "not done";
          return (
            <li key={d.day} style={i === 0 ? { gridColumnStart: month.blanks + 1 } : undefined}>
              <button
                type="button"
                aria-pressed={full}
                aria-current={d.day === today ? "date" : undefined}
                // Starts with the number on the button, so voice control finds it.
                aria-label={`${Number(d.day.slice(8))} ${month.name}, ${d.state === "open" ? state : "not open"}`}
                // One an organizer logged has nothing of the PAX's own to undo.
                disabled={locked || d.state !== "open" || (d.done && !d.undoId)}
                onClick={() => {
                  if (d.day in tapped) return;
                  startTransition(() => {
                    if (onDay(d)) tap(d);
                  });
                }}
                className="flex min-h-12 w-full flex-col items-center justify-center rounded-lg border border-line-strong text-sm font-semibold font-stretch-condensed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink aria-[current=date]:border-2 aria-[current=date]:border-ink aria-pressed:bg-chip aria-pressed:text-on-chip disabled:not-aria-pressed:border-transparent disabled:not-aria-pressed:text-ink-muted"
              >
                <span className={`leading-tight ${part ? "font-normal text-ink-muted" : ""}`}>{Number(d.day.slice(8))}</span>{" "}
                <span className="grid h-5 place-items-center font-bold leading-tight">
                  {full ? <Check size={16} weight="bold" aria-hidden /> : part ? amountText(d.amount) : ""}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
      <p className="mt-2 text-sm text-ink-muted">
        {line.awardRemoved || newest.target === null || line.soFar >= newest.target
          ? `${progressText(newest)}.`
          : `${progressText(newest)} for ${pointsText(newest.points)}.`}
      </p>
    </section>
  );
}
