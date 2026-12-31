"use client";

import { startTransition, useActionState, useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { MapPin } from "@phosphor-icons/react";
import {
  aoForDay,
  lineNewest,
  lineOn,
  longDay,
  mainLineFor,
  mainStateOf,
  outpostLineOf,
  postLineOf,
  shortDay,
  stripWeek,
  type AoChoice,
  type DayChoice,
  type LiveCredit,
  type LogLine,
  type MonthDay,
} from "@/app/lib/log-lines";
import { NEW_DAY, type SeasonPhase } from "@/app/lib/dates";
import { newRequestId } from "@/app/lib/request-id";
import type { AwardProgress } from "@/app/lib/awards";
import type { WeightLine } from "@/app/lib/weight-checks";
import { NAV_AGAIN } from "@/app/nav";
import { logActivity, logProgress, undoEntry } from "./actions";
import { AoSheet } from "./ao-sheet";
import { EntrySheet } from "./entry-sheet";
import { Extras } from "./extras";
import { pointsText } from "./log-line";
import { LogNotice, type Notice, type Sent } from "./log-notice";
import { MainButton } from "./main-button";
import { useViewDay } from "./new-day-check";
import { UNDO_WAIT_MS } from "./undo-button";
import { WeekStrip } from "./week-strip";
import { WeightSheet } from "./weight-sheet";

/** What a save that got no answer says. Try again sends the same request id, so it cannot count twice. */
const NO_ANSWER = "That did not save. Check your signal.";
/** The server's refusals that mean the entry is already there, so the page is behind. */
const ALREADY_THERE = /^(Already (logged|credited)|Limit reached)/;

type Props = {
  /** Who can see what a PAX logs. */
  seen: string;
  lines: LogLine[];
  aos: AoChoice[];
  /** The AOs the PAX last logged at, newest first. */
  recentAoIds: string[];
  /** The days the PAX may log, newest first. */
  days: DayChoice[];
  today: string;
  phase: SeasonPhase;
  lastDay: string;
  live: LiveCredit[];
  /** The season's last day that counts. */
  endsOn: string;
  /** The 6 Pack and Gauntlet lines, until the season's last day has passed. */
  awards: AwardProgress | null;
  /** This PAX's own weights, for each line that tracks them. */
  weights: WeightLine[];
  /** The headings people may change. */
  copy: { moreWays: string; moreWaysList: string; goals: string };
};

const rowOf = (lineId: string) => document.querySelector<HTMLElement>(`[data-line="${CSS.escape(lineId)}"]`);
const focusLine = (lineId: string) => rowOf(lineId)?.focus({ preventScroll: true });

/**
 * The log screen around one selected day. It is never remounted on a new day,
 * so a notice and the focus survive the refresh; only the day goes back to the
 * new Today.
 */
export function LogForm({ lines, aos, recentAoIds, days, today, phase, lastDay, live, endsOn, awards, weights, copy, seen }: Props) {
  // On a new day nothing may log until the new view lands.
  const view = useViewDay();
  const router = useRouter();
  const from = days[days.length - 1].day;
  const to = days[0].day;
  // A day picked on another view day is dropped.
  const [selected, setSelected] = useState({ day: to, viewDay: view.viewDay });
  const day = selected.viewDay === view.viewDay && selected.day >= from && selected.day <= to ? selected.day : to;
  // A failed tap's Try again goes once the page shows something else, so it never logs unseen.
  const dropFailed = () => setNotice((n) => (n?.kind === "error" ? null : n));
  const setDay = (d: string) => {
    setSelected({ day: d, viewDay: view.viewDay });
    // A sheet left from an earlier day must not open again when its day is picked.
    setSheet(null);
    setWeighing(null);
    closeEntry();
    dropFailed();
  };
  const dateRef = useRef<HTMLInputElement>(null);
  /** The AO picked by hand, for each day. */
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [sheet, setSheet] = useState<{ opener: HTMLElement; day: string } | null>(null);
  const [stored, setNotice] = useState<Notice | null>(null);
  const notice = stored?.kind === "error" && (stored.viewDay !== view.viewDay || view.locked) ? null : stored;
  // Read out by a screen reader for every save and undo; the page itself shows it.
  const [said, setSaid] = useState("");
  // The note or amount sheet. A refused save says so inside it, over the page it covers.
  const [entry, setEntry] = useState<{ lineId: string; opener: HTMLElement; day: string; viewDay: string; error?: string } | null>(null);
  const [weighing, setWeighing] = useState<{ lineId: string; opener: HTMLElement; day: string; viewDay: string } | null>(null);
  // The line that sheet is for, as a save in flight reads it when its answer lands.
  const entryLine = useRef<string | null>(null);
  const closeEntry = () => {
    entryLine.current = null;
    setEntry(null);
  };
  // A row that was just logged, or that asked for an AO. It takes the focus if its button went away.
  const focusRow = useRef<string | null>(null);
  // A retry of the same tap reuses its request id, so it can never count twice.
  const attempt = useRef<{ key: string; id: string } | null>(null);
  // True for a moment after a save or an undo, while a tap on Undo does nothing.
  const justSaved = useRef(false);
  const [sendingId, setSendingId] = useState("");
  // The main button takes the focus once the page shows the save, or no longer
  // holds the entry `gone`. Dropped when the PAX has moved to another day or AO.
  const focusAfter = useRef<{ day: string; aoId?: string; gone?: string } | null>(null);

  const post = postLineOf(lines);
  const outpost = outpostLineOf(lines);
  const place = aoForDay({ picked: picked[day], day, live, recentAoIds, aos });
  const mainLine = place ? mainLineFor(place, lines) : post;
  const mainOn = mainLine ? lineOn(mainLine, day) : null;
  const { state: at, mine } = mainStateOf(mainOn, live, day, place?.id);
  const when = day === today ? "today" : shortDay(day);
  const what = place ? `${place.name}, ${when}` : "";

  // Safari ignores autocomplete="off": after Back the date picker can hold a day
  // from before leaving. Take it when it may be logged, and put it back otherwise.
  const adoptRestored = useEffectEvent(() => {
    const picker = dateRef.current;
    if (!picker || picker.value === day) return;
    if (picker.value >= from && picker.value <= to) setDay(picker.value);
    else picker.value = day;
  });
  useEffect(() => {
    adoptRestored();
    const onShow = () => adoptRestored();
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  // The menu's Log link, tapped while already here, goes back to today.
  const backToToday = useEffectEvent(() => {
    setDay(to);
    setPicked({});
  });
  useEffect(() => {
    const onAgain = () => backToToday();
    window.addEventListener(NAV_AGAIN, onAgain);
    return () => window.removeEventListener(NAV_AGAIN, onAgain);
  }, []);

  const focusMain = () => document.querySelector<HTMLElement>("[data-main-action]")?.focus({ preventScroll: true });

  const field = (form: FormData, name: string) => {
    const value = form.get(name);
    return typeof value === "string" ? value : "";
  };

  const holdUndo = () => {
    justSaved.current = true;
    window.setTimeout(() => (justSaved.current = false), UNDO_WAIT_MS);
  };

  /** True when it saved. */
  async function submit(sent: Sent): Promise<boolean> {
    const { form } = sent;
    // The clock may have passed midnight since the last check.
    if (view.turned()) {
      closeEntry();
      setNotice({ kind: "newDay" });
      return false;
    }
    form.set("viewDay", view.viewDay);
    const key = ["activityId", "aoId", "day", "note", "amount", "entryId"].map((k) => field(form, k)).join("|");
    // Try again sends the same form, which already carries its id.
    const id = field(form, "requestId") || (attempt.current?.key === key ? attempt.current.id : newRequestId());
    attempt.current = { key, id };
    form.set("requestId", id);
    const activityId = field(form, "activityId");
    const inSheet = () => entryLine.current === activityId;
    // The main button's tap is named by its AO. Read from the form: a retry may come later.
    const isMain = [post?.id, outpost?.id].includes(field(form, "activityId"));
    const tappedAt = isMain ? aos.find((a) => a.id === form.get("aoId")) : undefined;
    const failed = (reason: string, retry?: Sent) =>
      inSheet()
        ? setEntry((e) => e && { ...e, error: reason })
        : setNotice({ kind: "error", reason, viewDay: view.viewDay, retry });
    try {
      if (form.has("entryId")) {
        const result = await undoEntry(null, form);
        if (result.ok) {
          attempt.current = null;
          holdUndo();
          setSaid(`Undone ${field(form, "what")}. ${pointsText(result.total)}.`);
          setNotice(result.awards ? { kind: "news", awards: result.awards } : null);
          return true;
        }
        if (result.reason === NEW_DAY) {
          view.newDay();
          setNotice({ kind: "newDay" });
        } else {
          // Most often undone on another phone, so this page is behind.
          router.refresh();
          failed(result.reason);
        }
        return false;
      }
      // A counter's form sends an amount; every other line is one tap.
      const result = form.has("amount") ? await logProgress(null, form) : await logActivity(null, form);
      if (result.ok) {
        attempt.current = null;
        holdUndo();
        if (inSheet()) closeEntry();
        if (!isMain) focusRow.current = activityId;
        const name = tappedAt?.name ?? result.name;
        const points = result.points ? `, ${pointsText(result.points)}` : "";
        setSaid(`Logged ${name}${points}. ${pointsText(result.total)}.`);
        const tier = result.crossed && `You reached ${result.crossed}. ${pointsText(result.total)}.`;
        setNotice(tier || result.awards ? { kind: "news", tier, awards: result.awards } : null);
        if (isMain) focusAfter.current = { day: field(form, "day"), aoId: field(form, "aoId") };
        return true;
      } else if (result.reason === NEW_DAY) {
        // Nothing was written. Today's view is on its way.
        view.newDay();
        closeEntry();
        setNotice({ kind: "newDay" });
      } else {
        if (ALREADY_THERE.test(result.reason)) {
          holdUndo();
          router.refresh();
        }
        failed(result.reason);
      }
    } catch {
      failed(NO_ANSWER, sent);
    }
    return false;
  }
  // Every form shares this action, so isPending marks all the buttons busy from
  // the tap until the answer. A flag set inside the action would not show until
  // the action ends.
  const [, act, saving] = useActionState(async (_: null, sent: Sent) => {
    // Emptied only after a save. A refused amount or note stays, to fix and send again.
    if (await submit(sent)) sent.el?.reset();
    return null;
  }, null);
  const dispatch = (sent: Sent) => {
    // Emptied at the tap, so the same words twice in a row are read out twice.
    setSaid("");
    // A row that says less once it is logged keeps its height, so the rows below stay where they were.
    const row = rowOf(field(sent.form, "activityId"));
    if (row) row.style.minHeight = `${row.getBoundingClientRect().height}px`;
    setSendingId(field(sent.form, "activityId"));
    startTransition(() => act(sent));
  };
  // Sent from onSubmit, not a form action: React empties a form after every
  // action run, which would clear a refused amount.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    dispatch({ form: new FormData(el), el });
  };
  const busy = saving || view.locked;

  /** A tap on a day of a daily counter: finish it, or undo the last amount added there. */
  const toggleDay = (line: LogLine, d: MonthDay) => {
    if (d.done && justSaved.current) return false;
    const form = new FormData();
    form.set("activityId", line.id);
    form.set("day", d.day);
    if (d.done) {
      form.set("entryId", d.undoId ?? "");
      form.set("what", `${line.name}, ${d.day === today ? "today" : shortDay(d.day)}`);
    } else form.set("amount", "rest");
    dispatch({ form });
    return true;
  };

  const state = saving && sendingId === mainLine?.id ? "saving" : at;
  useEffect(() => {
    const after = focusAfter.current;
    if (!after) return;
    const moved = after.day !== day || (after.aoId && after.aoId !== place?.id);
    if (!moved && (after.gone ? live.some((c) => c.id === after.gone) : state !== "done")) return;
    focusAfter.current = null;
    if (!moved) focusMain();
  });

  useEffect(() => {
    if (saving || !focusRow.current) return;
    const id = focusRow.current;
    focusRow.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    // At an Outpost the row that asked is gone.
    if (rowOf(id)) focusLine(id);
    else focusMain();
  });

  const openSheet = (opener: HTMLElement) => setSheet({ opener, day });
  // Hidden on a new day, whose message would sit behind it.
  const entryFor = entry && entry.day === day && entry.viewDay === view.viewDay && !view.locked ? lines.find((l) => l.id === entry.lineId) : undefined;
  // The same for the weight sheet: never a weight saved to a day the page has left.
  const weighed = weighing && weighing.day === day && weighing.viewDay === view.viewDay && !view.locked ? weighing : null;
  const weighedLine = weighed && lines.find((l) => l.id === weighed.lineId);
  const weight = weighed && weights.find((w) => w.activityId === weighed.lineId);
  const entryShown = entryFor && (lineOn(entryFor, day) ?? lineNewest(entryFor));

  return (
    <div className="min-[1200px]:grid min-[1200px]:grid-cols-[minmax(0,520px)_minmax(0,1fr)] min-[1200px]:items-start min-[1200px]:gap-x-12">
      <div>
        {phase === "closing" && <p className="mb-2 font-semibold">Last day to log is {longDay(lastDay)}</p>}
        <WeekStrip
          week={stripWeek(day, { from, to }, today, live)}
          selected={day}
          today={today}
          from={from}
          to={to}
          dateRef={dateRef}
          onPick={setDay}
        />
        <button
          type="button"
          onClick={(e) => openSheet(e.currentTarget)}
          className="my-3 flex min-h-13 w-full flex-wrap items-center gap-x-2.5 rounded-lg border border-line-strong px-3.5 py-1 text-left font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          <MapPin size={20} weight="bold" aria-hidden className="shrink-0" />
          <span className="min-w-[min(100%-2rem,6.5rem)] flex-1 wrap-anywhere">{place?.name ?? "No AO picked"}</span>
          <span className="ml-auto shrink-0 underline underline-offset-2">{place ? "Change" : "Pick"}</span>
        </button>
        <MainButton
          state={state}
          detail={place ? `${what}${mainOn ? `, ${pointsText(mainOn.points)}` : ""}` : ""}
          fields={mainLine && place ? { activityId: mainLine.id, aoId: place.id, day } : null}
          busy={busy}
          credit={mine}
          what={what}
          unlogged={live.length === 0}
          seen={seen}
          ignoreUndo={() => justSaved.current}
          onPick={openSheet}
          onSubmit={onSubmit}
          onUndone={(total, awards) => {
            setSaid(`Undone ${what}. ${pointsText(total)}.`);
            setNotice(awards ? { kind: "news", awards } : null);
            // Another post of the day may now show here, with its own Undo.
            holdUndo();
            focusAfter.current = { day, gone: mine?.id };
          }}
        />
        <p role="status" className="sr-only">
          {said}
        </p>
      </div>

      <Extras
        lines={lines}
        aos={aos}
        place={place}
        live={live}
        day={day}
        today={today}
        from={from}
        endsOn={endsOn}
        awards={awards}
        weights={weights}
        copy={copy}
        locked={view.locked}
        onDay={toggleDay}
        busy={busy}
        saving={saving ? sendingId : ""}
        onSubmit={onSubmit}
        onPickAo={openSheet}
        onOpenEntry={(lineId, opener) => {
          entryLine.current = lineId;
          setSaid("");
          setEntry({ lineId, opener, day, viewDay: view.viewDay });
        }}
        onWeigh={(lineId, opener) => setWeighing({ lineId, opener, day, viewDay: view.viewDay })}
        ignoreUndo={() => justSaved.current}
        onUndone={(lineId, what, total, awards) => {
          setSaid(`Undone ${what}. ${pointsText(total)}.`);
          setNotice(awards ? { kind: "news", awards } : null);
          holdUndo();
          focusLine(lineId);
        }}
      />

      {entry && entryShown && (
        <EntrySheet
          key={entry.lineId}
          line={entryShown}
          day={day}
          aoId={entryShown.aoKind ? place?.id : undefined}
          opener={entry.opener}
          busy={busy}
          saving={saving}
          error={entry.error}
          onError={(error) => setEntry({ ...entry, error })}
          onSubmit={onSubmit}
          onClose={closeEntry}
        />
      )}

      {weighed && weighedLine && weight && (
        <WeightSheet
          name={weighedLine.name}
          weight={weight}
          day={day}
          opener={weighed.opener}
          onNewDay={() => {
            view.newDay();
            setWeighing(null);
            setNotice({ kind: "newDay" });
          }}
          onClose={() => setWeighing(null)}
        />
      )}

      {sheet && sheet.day === day && (
        <AoSheet
          aos={aos}
          lines={lines}
          day={day}
          today={today}
          current={place?.id}
          opener={sheet.opener}
          onPick={(aoId) => {
            setPicked({ ...picked, [day]: aoId });
            focusRow.current = sheet.opener.closest<HTMLElement>("[data-line]")?.dataset.line ?? null;
            dropFailed();
            setSheet(null);
          }}
          onClose={() => setSheet(null)}
        />
      )}

      {notice && (
        <LogNotice
          notice={notice}
          busy={busy}
          onRetry={dispatch}
          onClose={() => {
            setNotice(null);
            focusMain();
          }}
        />
      )}
    </div>
  );
}
