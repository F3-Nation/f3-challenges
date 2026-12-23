import type { ComponentProps, ReactNode } from "react";
import { counterNote, countText, lineHint, type DayLine, type LogLine } from "@/app/lib/log-lines";

// One line of the log page, without what it does when pressed. The organizer's
// "PAX will see" preview draws the same parts, so the two cannot drift apart.

export const LOG_BUTTON =
  "min-h-11 rounded-xl border border-accent bg-accent px-4 py-2 font-semibold text-on-accent disabled:border-line-strong disabled:bg-page disabled:text-ink";

const TOGGLE_BUTTON =
  "min-h-11 shrink-0 rounded-xl border-2 border-accent px-4 font-semibold text-ink underline underline-offset-2 disabled:border-line disabled:text-ink-muted";

type Words = Pick<
  DayLine,
  "name" | "hint" | "kind" | "points" | "capCount" | "capPeriod" | "perAo" | "seasonCap" | "unit" | "target"
>;

export const pointsText = (points: number) => `${points} point${points === 1 ? "" : "s"}`;

/** A line that asks for an AO or a note opens a small form first. The rest log in one tap. */
export const opensForm = (line: Pick<LogLine, "aoKind" | "noteRequired">) => !!line.aoKind || line.noteRequired;

/**
 * The name, points, cap and hint, with the control beside them. `detail`
 * replaces the points and cap, for a preview that has no valid price yet.
 */
export function LineHead({ line, detail, children }: { line: Words; detail?: string; children?: ReactNode }) {
  const hint = lineHint(line);
  return (
    <div className="flex items-center gap-3">
      {/* A long name with no spaces breaks, so a phone never scrolls sideways. */}
      <div className="min-w-0 flex-1 wrap-anywhere">
        <p className="font-semibold">{line.name}</p>
        <p className="text-sm text-ink-muted">{detail ?? `${pointsText(line.points)} · ${countText(line)}`}</p>
        {hint && <p className="text-sm text-ink-muted">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

/** The one-tap Log button: filled. */
export function LogButton(props: Omit<ComponentProps<"button">, "className" | "children">) {
  return (
    <button {...props} className={LOG_BUTTON}>
      Log
    </button>
  );
}

/** The Log button of a line that opens a form first: outlined. */
export function OpenFormButton({ children = "Log", ...props }: Omit<ComponentProps<"button">, "className">) {
  return (
    <button type="button" {...props} className={TOGGLE_BUTTON}>
      {children}
    </button>
  );
}

/** "37 of 100 miles." under a counter, and "Target reached." once it is. */
export function CounterStatus({ line }: { line: Pick<DayLine, "soFar" | "target" | "unit" | "awardRemoved"> }) {
  return <p className="mt-2 text-sm font-semibold text-ink">{counterNote(line)}</p>;
}

/**
 * A counter's amount box with its button beside it. The box is plain text with
 * a decimal keypad, read on the server as the PAX typed it.
 */
export function AmountRow({
  unit,
  button,
  inputProps,
}: {
  unit: string;
  button: ReactNode;
  inputProps?: Omit<ComponentProps<"input">, "className">;
}) {
  return (
    <div className="mt-2 flex items-end gap-2">
      <label className="block min-w-0 flex-1 text-sm font-semibold">
        {unit.charAt(0).toUpperCase() + unit.slice(1)} to add
        <input
          name="amount"
          inputMode="decimal"
          autoComplete="off"
          {...inputProps}
          className="mt-1 h-11 w-full rounded-xl border border-line-strong bg-raised px-3 text-base"
        />
      </label>
      <span className="shrink-0">{button}</span>
    </div>
  );
}
