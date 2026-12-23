"use client";

import { useEffect, useRef, useState } from "react";
import { Check } from "@phosphor-icons/react";
import { aosOn, lineOn, mainLineFor, shortDay, type AoChoice, type LogLine } from "@/app/lib/log-lines";
import { Sheet } from "@/app/sheet";
import { pointsText } from "./log-line";

/** Where the PAX posted on one day: the AOs that meet then, or all of them. */
export function AoSheet({
  aos,
  lines,
  day,
  today,
  current,
  opener,
  onPick,
  onClose,
}: {
  aos: AoChoice[];
  lines: LogLine[];
  day: string;
  today: string;
  current: string | undefined;
  opener: HTMLElement | null;
  onPick: (aoId: string) => void;
  onClose: () => void;
}) {
  // Starts from the short list each time it opens.
  const [all, setAll] = useState(false);
  // Outposts last: most posts are not at one. An AO no line takes is left out.
  const offered = aos
    .filter((a) => mainLineFor(a, lines))
    .sort((a, b) => Number(a.kind === "outpost") - Number(b.kind === "outpost"));
  const shown = aosOn(offered, day, all);
  // "Show all AOs" goes away on press; focus moves to the first AO it added.
  const added = all ? offered.find((a) => !aosOn(offered, day, false).includes(a))?.id : undefined;
  const addedRef = useRef<HTMLButtonElement>(null);
  useEffect(() => addedRef.current?.focus(), [added]);

  return (
    <Sheet title={`Where, ${day === today ? "today" : shortDay(day)}?`} opener={opener} onClose={onClose}>
      <ul className="mt-2">
        {shown.map((a) => {
          const line = mainLineFor(a, lines);
          const on = line && lineOn(line, day);
          return (
            <li key={a.id} className="border-b border-line">
              <button
                ref={a.id === added ? addedRef : undefined}
                type="button"
                aria-pressed={a.id === current}
                onClick={() => onPick(a.id)}
                className="flex min-h-14 w-full items-center gap-3 py-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink"
              >
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="block font-semibold">{a.name}</span>
                  {on && (
                    <span className="block text-sm text-ink-muted">
                      {pointsText(on.points)}
                      {a.kind === "black_ops" && <span className="block">Black Ops</span>}
                    </span>
                  )}
                </span>
                {a.id === current && <Check size={20} weight="bold" aria-hidden className="shrink-0" />}
              </button>
            </li>
          );
        })}
      </ul>
      {!all && shown.length < offered.length && (
        <button type="button" onClick={() => setAll(true)} className="mt-2 min-h-11 font-semibold underline underline-offset-2">
          Show all AOs
        </button>
      )}
    </Sheet>
  );
}
