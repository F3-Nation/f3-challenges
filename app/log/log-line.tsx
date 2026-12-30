import type { ComponentProps, ReactNode } from "react";
import { capText, counterNote, countText, lineHint, lowerFirst, monthDay, progressText, type DayLine } from "@/app/lib/log-lines";

// The parts of one row under the main button, without what they do when
// pressed. The organizer's "PAX will see" preview draws the same parts, so the
// two cannot drift apart.

export const pointsText = (points: number) => `${points} point${points === 1 ? "" : "s"}`;

/** A row's box. Undo's message takes a line of its own, so it wraps. */
export const ROW =
  "flex min-h-15 flex-wrap items-center gap-x-3 border-b border-line py-1.5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink";

/** The one control at the right of a row. Outlined: the page's one solid button is above. */
export const ROW_BUTTON =
  "ml-auto min-h-11 min-w-14 shrink-0 rounded-lg border border-line-strong px-3 font-bold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink disabled:border-line disabled:text-ink-muted";

/** The way into the weight sheet, under the details of a line that tracks weight. */
export const TRACK_WEIGHT = "Track weight";
export const TRACK_LINK =
  "-ml-1 flex min-h-11 items-center px-1 text-sm font-semibold text-ink underline underline-offset-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink disabled:text-ink-muted";

/** A row button's words. "Saving" fits the same width, so the Undo beside it stays put. */
export function RowWords({ saving = false, children }: { saving?: boolean; children: ReactNode }) {
  return (
    <span className="inline-grid place-items-center *:[grid-area:1/1]">
      <span aria-hidden={saving || undefined} className={saving ? "invisible" : undefined}>
        {children}
      </span>
      {saving && <span className="-mx-2 text-sm font-stretch-condensed">Saving</span>}
    </span>
  );
}

/** A row's name and what there is to say about it. */
function RowText({ name, details, children }: { name: string; details: string[]; children?: ReactNode }) {
  return (
    // A long name with no spaces breaks, so a phone never scrolls sideways. With
    // large text the controls go to the next line before a plain word breaks.
    <div className="min-w-[min(100%,6.5rem)] flex-1 wrap-anywhere">
      <p className="font-semibold">{name}</p>
      {details.filter(Boolean).map((detail) => (
        <p key={detail} className="text-sm text-ink-muted">
          {detail}
        </p>
      ))}
      {children}
    </div>
  );
}

/**
 * One row under the main button: the name and its details, then the controls.
 * `below` sits under the details.
 */
export function Row({
  name,
  details,
  below,
  children,
  ...li
}: { name: string; details: string[]; below?: ReactNode } & Omit<ComponentProps<"li">, "className">) {
  return (
    <li {...li} className={ROW}>
      <RowText name={name} details={details}>
        {below}
      </RowText>
      {children}
    </li>
  );
}

/** The one detail under a line: what the organizers wrote, else how often it pays. */
export const lineDetail = (line: Parameters<typeof lineHint>[0] & Parameters<typeof countText>[0]) =>
  lineHint(line) || countText(line);

/** What a season goal that is open says: how often it counts too, when that is more than once. */
export const goalDetails = (line: Pick<DayLine, "points" | "hint"> & Parameters<typeof capText>[0]) => [
  line.capCount > 1 || line.perAo ? `${pointsText(line.points)}, ${lowerFirst(capText(line))}` : pointsText(line.points),
  line.hint,
];

/** "11 of 28 miles, 5 points. Ends Feb 28", or once it is reached, that it is. */
export function counterDetails(
  line: Pick<DayLine, "soFar" | "target" | "unit" | "awardRemoved" | "points" | "hint">,
  ends: string,
): string[] {
  const reached = line.target !== null && line.soFar >= line.target;
  return [
    reached || line.awardRemoved ? counterNote(line) : `${progressText(line)}, ${pointsText(line.points)}. Ends ${monthDay(ends)}`,
    line.hint,
  ];
}

/**
 * A counter's thin bar. The words beside it say the same. At zero only its
 * space is kept: an empty track looks like a scroll bar, and the first amount
 * must not move the rows below.
 */
export function Meter({ soFar, target }: { soFar: number; target: number | null }) {
  const share = target ? Math.min(1, soFar / target) : 0;
  return (
    <div aria-hidden className={`mt-1.5 h-1.5 overflow-hidden rounded-full bg-sunken ${share > 0 ? "" : "invisible"}`}>
      <div className="h-full bg-ink" style={{ width: `${share * 100}%` }} />
    </div>
  );
}
