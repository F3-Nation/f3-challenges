"use client";

import { useEffect, type RefObject } from "react";
import { Check } from "@phosphor-icons/react";
import type { StripWeek } from "@/app/lib/log-lines";

const part = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { ...options, timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`));
const dayName = (day: string, today: string) => (day === today ? "Today" : part(day, { weekday: "short" }));
const dateOf = (day: string) => Number(day.slice(8));

const STATE_WORDS = { posted: "posted", none: "nothing logged", closed: "not open" };

const MOVE =
  "min-h-11 min-w-11 shrink-0 rounded-lg px-1 font-semibold underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-ink";

/**
 * One week, Monday to Sunday, and the ways to another: Earlier, Later, Today and
 * the week's name, which is the phone's own date picker.
 */
export function WeekStrip({
  week,
  selected,
  today,
  from,
  to,
  dateRef,
  onPick,
}: {
  week: StripWeek;
  selected: string;
  today: string;
  /** The first and last day a PAX may log. */
  from: string;
  to: string;
  dateRef: RefObject<HTMLInputElement | null>;
  onPick: (day: string) => void;
}) {
  // Not a controlled input: a date is typed one part at a time, and putting back
  // a half-typed year would stop the typing.
  useEffect(() => {
    if (dateRef.current) dateRef.current.value = selected;
  }, [dateRef, selected]);
  // Hidden buttons keep their place, so a second tap never lands on another one.
  const move = (label: string, day: string | null) => (
    <button type="button" onClick={() => day && onPick(day)} className={`${MOVE} ${day ? "" : "invisible"}`}>
      {label}
    </button>
  );

  return (
    <div>
      <div className="mb-1 flex min-h-11 flex-wrap items-center gap-x-2">
        <label className="relative mr-auto flex min-h-11 min-w-11 items-center rounded-lg font-semibold has-focus:outline-2 has-focus:outline-offset-2 has-focus:outline-ink">
          {week.title}
          <input
            ref={dateRef}
            type="date"
            autoComplete="off"
            aria-label={`${week.title}, pick a date`}
            defaultValue={selected}
            min={from}
            max={to}
            onChange={(e) => {
              const day = e.target.value;
              if (day >= from && day <= to) onPick(day);
            }}
            // A date typed out of range was ignored, so the box goes back.
            onBlur={(e) => (e.target.value = selected)}
            // A computer opens the picker only from its small icon without this.
            onClick={(e) => {
              try {
                e.currentTarget.showPicker();
              } catch {
                // An older browser: typing still works.
              }
            }}
            className="absolute inset-0 w-full cursor-pointer opacity-0"
          />
        </label>
        {move("Earlier", week.earlier)}
        {move("Later", week.later)}
        {move("Today", today <= to ? today : null)}
      </div>
      {/* With large text the days wrap onto a second line, so no name is cut. */}
      <ol className="flex flex-wrap gap-[5px] max-[359px]:gap-[3px]">
        {week.days.map(({ day, state }) => (
          // Sunday sits a little apart: the 6 Pack is Monday to Saturday.
          <li key={day} className="min-w-min flex-1 last:ml-[7px] max-[359px]:last:ml-1">
            <button
              type="button"
              disabled={state === "closed"}
              aria-pressed={day === selected}
              // Starts with the words on the button, so voice control finds it by them.
              aria-label={`${dayName(day, today)} ${dateOf(day)} ${part(day, { month: "long" })}, ${STATE_WORDS[state]}`}
              onClick={() => onPick(day)}
              className="flex min-h-16 w-full flex-col items-center justify-center rounded-lg border border-line-strong text-sm font-semibold font-stretch-condensed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink aria-pressed:border-ink aria-pressed:bg-chip aria-pressed:shadow-[inset_0_0_0_1px_var(--ink)] disabled:border-transparent disabled:text-ink-muted"
            >
              <span>{dayName(day, today)}</span>{" "}
              <span className="grid h-5 place-items-center">
                {state === "posted" ? <Check size={18} weight="bold" aria-hidden /> : dateOf(day)}
              </span>
            </button>
          </li>
        ))}
      </ol>
      {week.sixPack && (
        <p className="mr-[calc(14.28%+0.5rem)] mt-1.5 border-t-2 border-ink pt-0.5 text-center text-sm font-semibold">6 Pack</p>
      )}
    </div>
  );
}
