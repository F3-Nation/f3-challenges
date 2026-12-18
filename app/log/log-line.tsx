import type { ComponentProps, ReactNode } from "react";
import { capText, lineHint, type LogLine } from "@/app/lib/log-lines";

// One line of the log page, without what it does when pressed. The organizer's
// "PAX will see" preview draws the same parts, so the two cannot drift apart.

export const LOG_BUTTON =
  "min-h-11 rounded-xl bg-orange-700 px-4 py-2 font-semibold text-white disabled:bg-slate-300 disabled:text-slate-700";

const TOGGLE_BUTTON =
  "min-h-11 shrink-0 rounded-xl border-2 border-orange-700 px-4 font-semibold text-orange-900 disabled:border-slate-300 disabled:text-slate-700";

type Words = Pick<LogLine, "name" | "hint" | "kind" | "points" | "capCount" | "capPeriod" | "perAo" | "seasonCap">;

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
        <p className="text-sm text-slate-700">{detail ?? `${pointsText(line.points)} · ${capText(line)}`}</p>
        {hint && <p className="text-sm text-slate-700">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

/** The one-tap Log button: filled orange. */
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
