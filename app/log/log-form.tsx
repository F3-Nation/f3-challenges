"use client";

import { startTransition, useActionState, useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { MapPin } from "@phosphor-icons/react";
import {
  aoForDay,
  aosFor,
  isLoggedOut,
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
  type DayLine,
  type LiveCredit,
  type LogLine,
} from "@/app/lib/log-lines";
import { NEW_DAY, type SeasonPhase } from "@/app/lib/dates";
import { newRequestId } from "@/app/lib/request-id";
import { NAV_AGAIN } from "@/app/nav";
import { logActivity, logProgress } from "./actions";
import { AoSheet } from "./ao-sheet";
import { AmountRow, CounterStatus, LineHead, LOG_BUTTON, LogButton, OpenFormButton, opensForm, pointsText } from "./log-line";
import { LogNotice, type Notice, type Sent } from "./log-notice";
import { MainButton } from "./main-button";
import { useViewDay } from "./new-day-check";
import { WeekStrip } from "./week-strip";

/** What a save that got no answer says. Try again sends the same request id, so it cannot count twice. */
const NO_ANSWER = "That did not save. Check your signal.";
/** The server's refusals that mean the entry is already there, so the page is behind. */
const ALREADY_THERE = /^(Already logged|Limit reached)/;
/** A tap on Undo this soon after a save is the save's own tap, landing again. */
const UNDO_WAIT_MS = 1000;

type Props = {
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
  /** The heading over every line but the post. */
  otherLines: string;
};

/**
 * The log screen around one selected day. It is never remounted on a new day,
 * so a notice and the focus survive the refresh; only the day goes back to the
 * new Today.
 */
export function LogForm({ lines, aos, recentAoIds, days, today, phase, lastDay, live, otherLines }: Props) {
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
  const [openId, setOpenId] = useState<string | null>(null);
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
      setNotice({ kind: "newDay" });
      return false;
    }
    form.set("viewDay", view.viewDay);
    const key = ["activityId", "aoId", "day", "note", "amount"].map((k) => field(form, k)).join("|");
    // Try again sends the same form, which already carries its id.
    const id = field(form, "requestId") || (attempt.current?.key === key ? attempt.current.id : newRequestId());
    attempt.current = { key, id };
    form.set("requestId", id);
    // The main button's tap is named by its AO. Read from the form: a retry may come later.
    const isMain = [post?.id, outpost?.id].includes(field(form, "activityId"));
    const tappedAt = isMain ? aos.find((a) => a.id === form.get("aoId")) : undefined;
    const failed = (reason: string, retry?: Sent) => setNotice({ kind: "error", reason, viewDay: view.viewDay, retry });
    try {
      // A counter's form sends an amount; every other line is one tap.
      const result = form.has("amount") ? await logProgress(null, form) : await logActivity(null, form);
      if (result.ok) {
        attempt.current = null;
        holdUndo();
        setOpenId(null);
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
    if (await submit(sent)) sent.el.reset();
    return null;
  }, null);
  const dispatch = (sent: Sent) => {
    // Emptied at the tap, so the same words twice in a row are read out twice.
    setSaid("");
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

  const state = saving && sendingId === mainLine?.id ? "saving" : at;
  useEffect(() => {
    const after = focusAfter.current;
    if (!after) return;
    const moved = after.day !== day || (after.aoId && after.aoId !== place?.id);
    if (!moved && (after.gone ? live.some((c) => c.id === after.gone) : state !== "done")) return;
    focusAfter.current = null;
    if (!moved) focusMain();
  });

  const openSheet = (opener: HTMLElement) => setSheet({ opener, day });

  // The two lines the main button logs are not in the list. Nor is a line the picked AO cannot take.
  const others = lines.filter((l) => l !== post && l !== outpost && (!l.aoKind || !place || aosFor(l, [place]).length > 0));
  // A special whose dates ended before the newest day moves to a folded group.
  const earlier = others.filter((l) => l.section === "special" && l.to < to);
  const rows = (group: LogLine[]) =>
    group.map((line) => {
      const on = lineOn(line, day);
      const shown = on ?? lineNewest(line);
      if (!shown) return null;
      return (
        <LineRow
          key={line.id}
          line={shown}
          day={day}
          place={place}
          logged={on ? isLoggedOut(on, live, day, aos, place?.id ?? "") : false}
          count={live.filter((c) => c.activityId === line.id && c.day === day).length}
          outside={!on}
          busy={busy}
          locked={view.locked}
          saving={saving}
          open={openId === line.id}
          onToggle={() => setOpenId(openId === line.id ? null : line.id)}
          onPick={openSheet}
          submit={onSubmit}
        />
      );
    });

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
          className="my-3 flex min-h-13 w-full items-center gap-2.5 rounded-lg border border-line-strong px-3.5 py-1 text-left font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink"
        >
          <MapPin size={20} weight="bold" aria-hidden className="shrink-0" />
          <span className="min-w-0 flex-1 wrap-anywhere">{place?.name ?? "No AO picked"}</span>
          <span className="shrink-0 underline underline-offset-2">{place ? "Change" : "Pick"}</span>
        </button>
        <MainButton
          state={state}
          detail={place ? `${what}${mainOn ? `, ${pointsText(mainOn.points)}` : ""}` : ""}
          fields={mainLine && place ? { activityId: mainLine.id, aoId: place.id, day } : null}
          busy={busy}
          credit={mine}
          what={what}
          unlogged={live.length === 0}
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

      <div>
        <h2 className="mt-8 text-sm font-bold uppercase tracking-wide text-ink-muted min-[1200px]:mt-0">{otherLines}</h2>
        <ul className={LINE_LIST}>{rows(others.filter((l) => !earlier.includes(l)))}</ul>
        {earlier.length > 0 && (
          <details className="mt-4">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-bold uppercase tracking-wide text-ink-muted">
              Earlier specials ({earlier.length})
            </summary>
            <ul className={LINE_LIST}>{rows(earlier)}</ul>
          </details>
        )}
      </div>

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

const LINE_LIST = "mt-2 space-y-2";

function LineRow({
  line,
  day,
  place,
  logged,
  count,
  outside,
  busy,
  locked,
  saving,
  open,
  onToggle,
  onPick,
  submit,
}: {
  line: DayLine;
  day: string;
  /** The AO picked above, where a line that needs one is logged. */
  place: AoChoice | null;
  logged: boolean;
  /** How many times this PAX has logged it on the picked day. */
  count: number;
  outside: boolean;
  busy: boolean;
  locked: boolean;
  saving: boolean;
  open: boolean;
  onToggle: () => void;
  onPick: (opener: HTMLElement) => void;
  submit: (e: FormEvent<HTMLFormElement>) => void;
}) {
  const needsForm = opensForm(line);
  const needsPlace = !!line.aoKind && !place;
  const award = line.kind === "award";
  // Award lines have no control: their hint says organizers award them.
  const status = logged ? "Logged" : outside ? "Not open that day" : null;
  const fields = (
    <>
      <input type="hidden" name="activityId" value={line.id} />
      {line.aoKind && <input type="hidden" name="aoId" value={place?.id ?? ""} />}
      <input type="hidden" name="day" value={day} />
    </>
  );

  if (line.kind === "counter") {
    return (
      <li className="rounded-xl border border-line bg-raised p-3">
        <LineHead line={line}>
          {status && (
            <span className="shrink-0 rounded-lg bg-chip px-3 py-2 text-center text-sm font-semibold text-ink">
              {status}
            </span>
          )}
        </LineHead>
        <CounterStatus line={line} />
        {!status && (
          <form onSubmit={submit} autoComplete="off" className="space-y-3">
            <input type="hidden" name="activityId" value={line.id} />
            <input type="hidden" name="day" value={day} />
            {line.noteRequired && (
              <label className="mt-2 block text-sm font-semibold">
                Note
                <textarea
                  name="note"
                  required
                  maxLength={500}
                  rows={2}
                  className="mt-1 w-full rounded-xl border border-line-strong bg-raised p-3 text-base"
                />
              </label>
            )}
            <AmountRow
              unit={line.unit ?? "amount"}
              inputProps={{ required: true }}
              button={
                <button disabled={busy} aria-label={saving ? undefined : `Log ${line.name}`} className={LOG_BUTTON}>
                  {saving ? "Saving" : "Log"}
                </button>
              }
            />
          </form>
        )}
      </li>
    );
  }

  return (
    <li className="rounded-xl border border-line bg-raised p-3">
      <LineHead line={line}>
        {award ? null : status ? (
          <span className="shrink-0 rounded-lg bg-chip px-3 py-2 text-center text-sm font-semibold text-ink">
            {status}
          </span>
        ) : needsPlace ? (
          <OpenFormButton onClick={(e) => onPick(e.currentTarget)} disabled={locked} aria-label={`Log ${line.name}`} />
        ) : needsForm ? (
          <OpenFormButton
            onClick={onToggle}
            disabled={locked}
            aria-expanded={open}
            aria-label={`${open ? "Close" : "Log"} ${line.name}`}
          >
            {open ? "Close" : "Log"}
          </OpenFormButton>
        ) : (
          <form onSubmit={submit} autoComplete="off" className="shrink-0">
            {fields}
            <LogButton disabled={busy} aria-label={`Log ${line.name}`} />
          </form>
        )}
      </LineHead>
      {line.aoKind && place && !award && !status && <p className="text-sm text-ink-muted wrap-anywhere">At {place.name}</p>}
      {line.capCount > 1 && line.capPeriod === "day" && count > 0 && (
        <p className="text-sm font-semibold">
          {count} of {line.capCount} logged
        </p>
      )}
      {open && !award && !status && needsForm && !needsPlace && (
        <form onSubmit={submit} autoComplete="off" className="mt-3 space-y-3 border-t border-line pt-3">
          {fields}
          {line.noteRequired && (
            <label className="block text-sm font-semibold">
              Note
              <textarea
                name="note"
                required
                maxLength={500}
                rows={2}
                className="mt-1 w-full rounded-xl border border-line-strong bg-raised p-3 text-base"
              />
            </label>
          )}
          <button
            disabled={busy}
            aria-label={saving ? undefined : `Log for ${shortDay(day)}: ${line.name}`}
            className={`${LOG_BUTTON} w-full`}
          >
            {saving ? "Saving" : `Log for ${shortDay(day)}`}
          </button>
        </form>
      )}
    </li>
  );
}
