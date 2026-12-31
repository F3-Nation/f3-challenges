"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { CaretDown, CaretRight, Check } from "@phosphor-icons/react";
import type { AwardProgress } from "@/app/lib/awards";
import { periodKey } from "@/app/lib/claim-key";
import { lostText, WEIGHT_POINTS_REMOVED, type WeightLine } from "@/app/lib/weight-checks";
import {
  aosFor,
  goalState,
  isDaily,
  isLoggedOut,
  LOGGED_BY,
  lineNewest,
  lineOn,
  monthDay,
  placeLines,
  shortDay,
  type AoChoice,
  type DayLine,
  type LiveCredit,
  type LogLine,
  type MonthDay,
} from "@/app/lib/log-lines";
import { DailyCounter } from "./daily-counter";
import { counterDetails, goalDetails, lineDetail, Meter, pointsText, Row, ROW, ROW_BUTTON, RowWords, TRACK_LINK, TRACK_WEIGHT } from "./log-line";
import { UndoButton } from "./undo-button";

type RowActions = {
  day: string;
  today: string;
  /** The AO picked above, where a line that needs one is logged. */
  place: AoChoice | null;
  busy: boolean;
  /** The line whose save is on its way, or "". */
  saving: string;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onPickAo: (opener: HTMLElement) => void;
  onOpenEntry: (lineId: string, opener: HTMLElement) => void;
  onWeigh: (lineId: string, opener: HTMLElement) => void;
  ignoreUndo: () => boolean;
  onUndone: (lineId: string, what: string, total: number, awards?: string) => void;
};

type Props = RowActions & {
  lines: LogLine[];
  aos: AoChoice[];
  live: LiveCredit[];
  /** The first day a PAX may log. */
  from: string;
  endsOn: string;
  awards: AwardProgress | null;
  weights: WeightLine[];
  copy: { moreWays: string; moreWaysList: string; goals: string };
  /** A new day has begun, so nothing may log until the page is drawn again. */
  locked: boolean;
  /** A tap on a day of a daily counter. True when it is on its way. */
  onDay: (line: LogLine, day: MonthDay) => boolean;
};

/** Everything under the main button: the common lines, then the rest and the season goals, both folded. */
export function Extras({ lines, aos, live, from, endsOn, awards, weights, copy, locked, onDay, ...actions }: Props) {
  const { day, today, place } = actions;
  // Kept here, so a fold stays open after a log.
  const [open, setOpen] = useState({ more: false, goals: false });
  const placed = placeLines(lines);
  // A line the picked AO cannot take is not drawn, and neither is one with no price on the day.
  const fits = (l: LogLine) => !l.aoKind || !place || aosFor(l, [place]).length > 0;
  const drawn = (group: LogLine[]) =>
    group.filter(fits).flatMap((l) => {
      const on = lineOn(l, day);
      return on ? [on] : [];
    });
  const common = drawn(placed.common);
  const more = drawn(placed.more);
  const rows = (group: DayLine[]) =>
    group.map((line) => <ExtraRow key={line.id} line={line} live={live} aos={aos} {...actions} />);

  const daily = placed.goals.filter((l) => isDaily(l, today));
  const goals = placed.goals.filter((l) => fits(l) && !daily.includes(l)).map((line) => ({ line, state: goalState(line, live, day) }));
  const done = goals.filter((g) => g.state.kind === "done").length;
  const [next] = goals
    .filter((g) => g.state.kind === "open" && g.line.to < endsOn)
    .sort((a, b) => a.line.to.localeCompare(b.line.to));
  const summary = goals.length
    ? `${done} of ${goals.length} done${next ? `. ${next.line.name} ends ${monthDay(next.line.to)}` : ""}`
    : "";
  const awardLines = [awards?.sixPack, awards?.gauntlet].filter((text) => typeof text === "string");

  return (
    <div>
      {daily.map((line) => (
        <DailyCounter
          key={line.id}
          line={line}
          day={day}
          today={today}
          busy={actions.busy}
          locked={locked}
          saving={actions.saving === line.id}
          onSubmit={actions.onSubmit}
          onOpenEntry={actions.onOpenEntry}
          onDay={(d) => onDay(line, d)}
          ignoreUndo={actions.ignoreUndo}
          onUndone={actions.onUndone}
        />
      ))}
      {common.length > 0 && (
        <>
          <h2 className={`mt-8 text-xl ${daily.length > 0 ? "" : "min-[1200px]:mt-0"}`}>{day === today ? "Also today" : `Also on ${shortDay(day)}`}</h2>
          <ul className="mt-1">{rows(common)}</ul>
        </>
      )}
      {more.length > 0 && (
        <Fold
          name={copy.moreWays}
          detail={copy.moreWaysList}
          open={open.more}
          onToggle={() => setOpen({ ...open, more: !open.more })}
        >
          <ul>{rows(more)}</ul>
        </Fold>
      )}
      {(goals.length > 0 || awardLines.length > 0) && (
        <Fold
          name={copy.goals}
          detail={summary}
          open={open.goals}
          onToggle={() => setOpen({ ...open, goals: !open.goals })}
        >
          <ul>
            {goals.map(({ line, state }) => (
              <GoalRow
                key={line.id}
                line={line}
                state={state}
                live={live}
                from={from}
                weight={weights.find((w) => w.activityId === line.id)}
                {...actions}
              />
            ))}
            {awardLines.map((text) => (
              <li key={text} className={ROW}>
                <p className="min-w-0 flex-1 text-sm font-semibold wrap-anywhere">{text}</p>
              </li>
            ))}
          </ul>
          {awardLines.length > 0 && (
            <p className="mt-2 text-sm text-ink-muted">The Gauntlet and 6 Pack are worked out from your posts.</p>
          )}
        </Fold>
      )}
    </div>
  );
}

/** A closed part of the page that names what is inside. */
function Fold({
  name,
  detail,
  open,
  onToggle,
  children,
}: {
  name: string;
  detail: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const Caret = open ? CaretDown : CaretRight;
  return (
    <section className="mt-3">
      <h2 className="border-b border-line">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex min-h-14 w-full items-center gap-3 py-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ink"
        >
          <span className="min-w-0 flex-1 wrap-anywhere">
            <span className="block text-xl">{name}</span>
            {detail && <span className="block text-sm font-normal font-stretch-normal text-ink-muted">{detail}</span>}
          </span>
          <Caret size={20} weight="bold" aria-hidden className="shrink-0" />
        </button>
      </h2>
      {open && children}
    </section>
  );
}

/** The fields one tap sends. */
function Fields({ line, day, place }: { line: DayLine; day: string; place: AoChoice | null }) {
  return (
    <>
      <input type="hidden" name="activityId" value={line.id} />
      {line.aoKind && <input type="hidden" name="aoId" value={place?.id ?? ""} />}
      <input type="hidden" name="day" value={day} />
    </>
  );
}

/**
 * The control that logs a line once: it asks for an AO first when the line
 * needs one, then for a note, and otherwise logs in one tap.
 */
function LogControl({
  line,
  label,
  children,
  day,
  place,
  busy,
  saving,
  onSubmit,
  onPickAo,
  onOpenEntry,
}: RowActions & { line: DayLine; label: string; children: ReactNode }) {
  const needsPlace = !!line.aoKind && !place;
  const words = <RowWords saving={saving === line.id}>{children}</RowWords>;
  if (needsPlace || line.noteRequired)
    return (
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={label}
        disabled={busy}
        onClick={(e) => (needsPlace ? onPickAo(e.currentTarget) : onOpenEntry(line.id, e.currentTarget))}
        className={ROW_BUTTON}
      >
        {words}
      </button>
    );
  return (
    <form onSubmit={onSubmit} autoComplete="off" className="ml-auto shrink-0">
      <Fields line={line} day={day} place={place} />
      <button disabled={busy} aria-label={saving === line.id ? undefined : label} className={ROW_BUTTON}>
        {words}
      </button>
    </form>
  );
}

/** Undo for the PAX's own entry on a row. It sits left of where the control was. */
function RowUndo({
  line,
  credit,
  today,
  ignoreUndo,
  onUndone,
}: RowActions & { line: LogLine; credit: LiveCredit | { id: string; day: string } }) {
  const what = `${line.name}, ${credit.day === today ? "today" : shortDay(credit.day)}`;
  return (
    <UndoButton
      key={credit.id}
      quiet
      entryId={credit.id}
      what={what}
      ignore={ignoreUndo}
      onDone={(total, awards) => onUndone(line.id, what, total, awards)}
    />
  );
}

/** As wide as Undo, so a name wraps the same before a log as after it, and the rows below stay put. */
const UndoSpace = () => (
  <span aria-hidden className="invisible min-w-11 shrink-0 px-2 text-sm font-semibold">
    Undo
  </span>
);

/** The check that takes a button's place, as wide as its words made it, so Undo is never where the finger was. */
const Done = ({ words }: { words: string }) => (
  <span
    aria-hidden
    className="ml-auto grid min-h-11 min-w-14 shrink-0 place-items-center border border-transparent px-3 font-bold *:[grid-area:1/1]"
  >
    <span className="invisible">{words}</span>
    <Check size={22} weight="bold" />
  </span>
);

/** One line that can be logged again and again, on the picked day. */
function ExtraRow({ line, live, aos, ...actions }: RowActions & { line: DayLine; live: LiveCredit[]; aos: AoChoice[] }) {
  const { day, place } = actions;
  const all = live.filter((c) => c.activityId === line.id);
  // Where a limit is per AO, only the picked one counts.
  const here = all.filter((c) => !line.perAo || !line.aoKind || !place || c.aoId === place.id);
  const onDay = here.filter((c) => c.day === day);
  const own = onDay.find((c) => c.source === "pax");
  const used = isLoggedOut(line, live, day, aos, place?.id ?? "");
  // Used up with nothing on this day: earlier in its week or month, or by the
  // season's cap, which counts every AO.
  const last = here.find((c) => periodKey(line.capPeriod, c.day) === periodKey(line.capPeriod, day)) ?? all[0];
  const detail =
    line.capCount > 1 && line.capPeriod === "day" && onDay.length > 0
      ? `${onDay.length} of ${line.capCount} logged`
      : used
        ? onDay.length > 0
          ? (LOGGED_BY[onDay[0].source] ?? "Logged")
          : `Logged ${last ? shortDay(last.day) : "already"}`
        : line.aoKind === "any_post" && place
          ? `At ${place.name}`
          : lineDetail(line);

  return (
    <Row data-line={line.id} tabIndex={-1} name={line.name} details={[detail]}>
      {own ? <RowUndo line={line} credit={own} {...actions} /> : !used && <UndoSpace />}
      {used ? (
        <Done words={`+${line.points}`} />
      ) : (
        <LogControl line={line} label={`Log ${line.name}, ${pointsText(line.points)}`} {...actions}>
          +{line.points}
        </LogControl>
      )}
    </Row>
  );
}

const MARK = "Mark done";

/** One season goal, as it stands with the picked day. */
export function GoalRow({
  line,
  state,
  live,
  from,
  weight,
  ...actions
}: RowActions & {
  line: LogLine;
  state: ReturnType<typeof goalState>;
  live: LiveCredit[];
  from: string;
  /** Set when the PAX can track their weight here. */
  weight?: WeightLine;
}) {
  const { day, saving, busy, onOpenEntry, onWeigh } = actions;
  const counter = line.kind === "counter";
  const on = lineOn(line, day);
  const shown = on ?? lineNewest(line);
  if (!shown) return null;
  const done = state.kind === "done" ? state : null;
  const own = done
    ? done.entryId && done.day >= from
      ? { id: done.entryId, day: done.day }
      : undefined
    : live.find((c) => c.activityId === line.id && c.source === "pax");
  const details = [
    ...(counter ? counterDetails(shown, line.to) : []),
    ...(done
      ? [`Done ${monthDay(done.day)}, +${done.points}`]
      : state.kind === "other-day"
        ? [state.dates, state.pick]
        : counter
          ? []
          : [state.kind === "open" ? (state.logged ?? "") : "", ...goalDetails(shown)]),
    ...(weight && !done && weight.weights.length > 0 ? [`${lostText(weight.lost, weight.goal)}.`] : []),
    ...(weight?.removed && !done ? [WEIGHT_POINTS_REMOVED] : []),
  ];

  return (
    <Row
      data-line={line.id}
      tabIndex={-1}
      name={line.name}
      details={details}
      below={
        counter ? (
          <Meter soFar={line.soFar} target={shown.target} />
        ) : (
          weight &&
          on && (
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={`${TRACK_WEIGHT} for ${line.name}`}
              disabled={busy}
              onClick={(e) => onWeigh(line.id, e.currentTarget)}
              className={TRACK_LINK}
            >
              {TRACK_WEIGHT}
            </button>
          )
        )
      }
    >
      {own ? <RowUndo line={line} credit={own} {...actions} /> : !done && state.kind === "open" && <UndoSpace />}
      {counter && on ? (
        // A counter always takes more. Its one award is not a limit on adding.
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={saving === line.id ? undefined : `Add ${line.unit ?? "amount"} to ${line.name}`}
          disabled={busy}
          onClick={(e) => onOpenEntry(line.id, e.currentTarget)}
          className={ROW_BUTTON}
        >
          <RowWords saving={saving === line.id}>Add</RowWords>
        </button>
      ) : done ? (
        <Done words={MARK} />
      ) : (
        state.kind === "open" && (
          <LogControl line={state.line} label={`Mark ${line.name} done, ${pointsText(state.line.points)}`} {...actions}>
            {MARK}
          </LogControl>
        )
      )}
    </Row>
  );
}
