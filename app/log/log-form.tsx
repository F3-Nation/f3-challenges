"use client";

import {
  startTransition,
  useActionState,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";
import { CaretDown, Medal } from "@phosphor-icons/react";
import {
  aosFor,
  aosOn,
  dayGroups,
  defaultAoFor,
  isLoggedOut,
  isUsedUp,
  lineNewest,
  lineOn,
  postLineOf,
  shortDay,
  type AoChoice,
  type DayChoice,
  type DayLine,
  type LiveCredit,
  type LogLine,
} from "@/app/lib/log-lines";
import { NEW_DAY } from "@/app/lib/dates";
import { newRequestId } from "@/app/lib/request-id";
import { logActivity, logProgress } from "./actions";
import { AmountRow, CounterStatus, LineHead, LOG_BUTTON, LogButton, OpenFormButton, opensForm } from "./log-line";
import { NEW_DAY_MESSAGE, useViewDay } from "./new-day-check";
import { NOT_SAVED, UndoButton } from "./undo-button";

type Notice =
  | {
      kind: "logged";
      entryId: string;
      name: string;
      day: string;
      points: number;
      total: number;
      progress?: { text: string };
      awards?: string;
      crossed?: string;
    }
  | { kind: "undone"; total: number; awards?: string }
  | { kind: "newDay" }
  // An error belongs to the day it happened on, and goes when the day turns.
  | { kind: "error"; reason: string; viewDay: string }
  | null;

type Props = {
  lines: LogLine[];
  aos: AoChoice[];
  /** The AOs the PAX last logged at, newest first. The default is the newest that meets on the picked day. */
  recentAoIds: string[];
  days: DayChoice[];
  /** The day a link asked for, when it is one of `days`. Otherwise the form opens on the newest. */
  initialDay?: string;
  /** The date this page was drawn for. It names the weeks in the Day picker. */
  today: string;
  live: LiveCredit[];
  /** The total and tier card, drawn first; on wide screens it sits in the sticky left column. */
  total?: ReactNode;
  /** The heading over every line but the post. */
  otherLines: string;
};

/**
 * A native select drawn by hand. WebKit ignores min-height on a native select
 * and draws it 23 px tall, so this sets the height and the arrow itself.
 * autocomplete off stops Chromium restoring an old choice on Back; WebKit
 * ignores it, so LogForm also checks what the pickers show.
 */
function Select({ children, ...props }: ComponentProps<"select">) {
  return (
    <span className="relative mt-1 block">
      <select
        autoComplete="off"
        {...props}
        className="h-11 w-full appearance-none rounded-xl border border-line-strong bg-raised py-2 pl-3 pr-9 text-base text-ink"
      >
        {children}
      </select>
      <CaretDown
        size={18}
        weight="bold"
        aria-hidden
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-ink-muted"
      />
    </span>
  );
}

/**
 * Remounted only when the link's ?day changes, never on a new day, so the last "Logged" notice and its Undo, the
 * picked AO and the focus all survive the refresh. Only the day goes back to
 * the new Today.
 */
export function LogForm({ lines, aos, recentAoIds, days, initialDay, today, live, total, otherLines }: Props) {
  // On a new day nothing may log until the new view lands.
  const view = useViewDay();
  // By data, never by slug: see postLineOf.
  const post = postLineOf(lines);
  const [pickedAo, setAoId] = useState<string | null>(null);
  const [pickedDay, setPickedDay] = useState({ day: initialDay ?? days[0].day, viewDay: view.viewDay });
  const dayRef = useRef<HTMLSelectElement>(null);
  const aoRef = useRef<HTMLSelectElement>(null);
  const day =
    pickedDay.viewDay === view.viewDay && days.some((d) => d.day === pickedDay.day) ? pickedDay.day : days[0].day;
  const setDay = (d: string) => {
    setPickedDay({ day: d, viewDay: view.viewDay });
    // A pick the new day hides is dropped, so Show all AOs cannot bring it back unasked.
    if (pickedAo && !(post && aosOn(aosFor(post, aos), d, false).some((a) => a.id === pickedAo))) setAoId(null);
  };
  // "Show all AOs" holds for the day it was pressed on, and lets go when the Day changes.
  const [allFor, setAllFor] = useState<string | null>(null);
  const showAll = allFor === day;
  const postAos = post ? aosOn(aosFor(post, aos), day, showAll) : [];
  // Only AOs some picker on the page could offer count, so the button always widens one.
  const someHidden =
    !showAll && lines.some((l) => l.aoKind && aosOn(aosFor(l, aos), day, false).length < aosFor(l, aos).length);
  // A picked AO stays while it is still offered; otherwise the newest recent one that is offered.
  const offered = (id: string | null): id is string => id === "" || postAos.some((a) => a.id === id);
  const aoId = offered(pickedAo) ? pickedAo : (defaultAoFor(recentAoIds, postAos) ?? "");
  const [stored, setNotice] = useState<Notice>(null);
  const notice = stored?.kind === "error" && stored.viewDay !== view.viewDay ? null : stored;
  const [openId, setOpenId] = useState<string | null>(null);
  // A retry of the same tap reuses its request id, so it can never count twice.
  const attempt = useRef<{ key: string; id: string } | null>(null);

  // Safari ignores autocomplete="off": after Back it shows the choices made
  // before leaving, while the button still logs the defaults. Take what the
  // pickers show when it is still offered, and put the pickers back otherwise.
  const adoptRestored = useEffectEvent(() => {
    const dayPicker = dayRef.current;
    if (dayPicker && dayPicker.value !== day) {
      if (days.some((d) => d.day === dayPicker.value)) setDay(dayPicker.value);
      else dayPicker.value = day;
    }
    const aoPicker = aoRef.current;
    if (aoPicker && aoPicker.value !== aoId) {
      if (offered(aoPicker.value)) setAoId(aoPicker.value);
      else aoPicker.value = aoId;
    }
  });
  useEffect(() => {
    adoptRestored();
    const onShow = () => adoptRestored();
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  /** True when it saved. */
  async function submit(form: FormData): Promise<boolean> {
    // The clock may have passed midnight since the last check.
    if (view.turned()) {
      setNotice({ kind: "newDay" });
      return false;
    }
    form.set("viewDay", view.viewDay);
    const key = ["activityId", "aoId", "day", "note", "amount"].map((k) => {
        const v = form.get(k);
        return typeof v === "string" ? v : "";
    }).join("|");
    const id = attempt.current?.key === key ? attempt.current.id : newRequestId();
    attempt.current = { key, id };
    form.set("requestId", id);
    try {
      // A counter's form sends an amount; every other line is one tap.
      const result = form.has("amount") ? await logProgress(null, form) : await logActivity(null, form);
      if (result.ok) {
        attempt.current = null;
        setOpenId(null);
        setNotice({ kind: "logged", ...result });
        return true;
      } else if (result.reason === NEW_DAY) {
        // Nothing was written. Today's view is on its way.
        view.newDay();
        setNotice({ kind: "newDay" });
      } else {
        setNotice({ kind: "error", reason: result.reason, viewDay: view.viewDay });
      }
    } catch {
      setNotice({ kind: "error", reason: NOT_SAVED, viewDay: view.viewDay });
    }
    return false;
  }
  // Every form shares this action, so isPending marks all the buttons busy from
  // the tap until the answer. A flag set inside the action would not show until
  // the action ends.
  const [, act, saving] = useActionState(async (_: null, sent: { form: FormData; el: HTMLFormElement }) => {
    // Emptied only after a save. A refused amount or note stays, to fix and send again.
    if (await submit(sent.form)) sent.el.reset();
    return null;
  }, null);
  // Sent from onSubmit, not a form action: React empties a form after every
  // action run, which would clear a refused amount.
  const send = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    const form = new FormData(el);
    startTransition(() => act({ form, el }));
  };
  const busy = saving || view.locked;

  const aoName = aos.find((a) => a.id === aoId)?.name;
  // Each line is read for the picked day: its price, caps and dates then.
  const postOn = post ? lineOn(post, day) : null;
  const postDone = postOn ? isUsedUp(postOn, live, day, aoId || null) : false;
  const others = lines.filter((l) => l !== post);
  // A special whose dates ended before the newest day moves to a folded group.
  const earlier = others.filter((l) => l.section === "special" && l.to < days[0].day);
  const rows = (group: LogLine[]) =>
    group.map((line) => {
      const on = lineOn(line, day);
      const shown = on ?? lineNewest(line);
      if (!shown) return null;
      return (
        <LineRow
          key={line.id}
          line={shown}
          aos={aos}
          day={day}
          showAll={showAll}
          defaultAo={aoId}
          logged={on ? isLoggedOut(on, live, day, aos, aoId) : false}
          outside={!on}
          busy={busy}
          locked={view.locked}
          saving={saving}
          open={openId === line.id}
          onToggle={() => setOpenId(openId === line.id ? null : line.id)}
          submit={send}
        />
      );
    });

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:items-start lg:gap-10">
      {/* No box below lg, so the notice sticks over the whole form. From lg the column
          scrolls by itself when the window is too short for it, so its button is always in reach. */}
      <div className="contents lg:sticky lg:top-4 lg:-mx-1 lg:block lg:max-h-[calc(100dvh-2rem)] lg:overflow-y-auto lg:px-1">
        {total}
        {notice && (
          <div
            role={notice.kind === "error" ? "alert" : "status"}
            className={`sticky top-2 z-10 mb-4 rounded-xl border-2 p-3 ${
              notice.kind === "error"
                ? "border-danger-line bg-danger-surface text-danger-ink"
                : notice.kind === "newDay"
                  ? "border-line-strong bg-sunken text-ink"
                  : "border-ok-line bg-ok-surface text-ok-ink"
            }`}
          >
            {notice.kind === "logged" && (
              <>
                <p className="font-semibold">
                  Logged: {notice.name} for {shortDay(notice.day)}. {notice.points > 0 ? `+${notice.points}. ` : ""}
                  Total {notice.total}.
                </p>
                {notice.progress && (
                  <p>
                    {notice.progress.text}
                  </p>
                )}
                {notice.awards && <p className="font-semibold">{notice.awards}</p>}
                {notice.crossed && (
                  <p className="flex items-center gap-2 font-bold">
                    <Medal weight="fill" aria-hidden className="size-6 shrink-0" />
                    You reached {notice.crossed}.
                  </p>
                )}
                <div className="mt-2">
                  <UndoButton
                    key={notice.entryId}
                    entryId={notice.entryId}
                    what={`${notice.name}, ${shortDay(notice.day)}`}
                    onDone={(total, awards) => setNotice({ kind: "undone", total, awards })}
                  />
                </div>
              </>
            )}
            {notice.kind === "undone" && (
              <p className="font-semibold">
                Undone. {notice.awards ? `${notice.awards} ` : ""}Total {notice.total}.
              </p>
            )}
            {notice.kind === "newDay" && <p className="font-semibold">{NEW_DAY_MESSAGE}</p>}
            {notice.kind === "error" && <p className="font-semibold">{notice.reason}</p>}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <label className="block text-sm font-semibold">
            Day
            <Select ref={dayRef} value={day} onChange={(e) => setDay(e.target.value)}>
              {dayGroups(days, today).map((g) => (
                <optgroup key={g.label} label={g.label}>
                  {g.days.map((d) => (
                    <option key={d.day} value={d.day}>
                      {d.label}
                    </option>
                  ))}
                </optgroup>
              ))}
            </Select>
          </label>
          <label className="block text-sm font-semibold">
            AO
            <Select id="ao-picker" ref={aoRef} value={aoId} onChange={(e) => setAoId(e.target.value)}>
              <option value="">Pick an AO</option>
              {postAos.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </label>
        </div>
        {someHidden && (
          <button
            type="button"
            aria-controls="ao-picker"
            onClick={() => {
              // The button goes away on press; focus moves to the picker it widened.
              setAllFor(day);
              aoRef.current?.focus();
            }}
            className="mt-1 min-h-11 text-sm font-semibold text-ink underline"
          >
            Show all AOs
          </button>
        )}

        {post && (
          <form onSubmit={send} autoComplete="off" className="mt-4">
            <input type="hidden" name="activityId" value={post.id} />
            <input type="hidden" name="aoId" value={aoId} />
            <input type="hidden" name="day" value={day} />
            <button
              data-main-action
              disabled={busy || postDone || !aoId || !postOn}
              className="min-h-20 w-full rounded-2xl bg-accent px-4 py-4 text-2xl font-black text-on-accent disabled:bg-idle disabled:text-on-idle"
            >
              {saving ? "Saving" : postDone ? "Logged" : postOn ? "I was there" : "Not open that day"}
              <span className="block text-base font-semibold">
                {aoId ? `${aoName}, ${shortDay(day)}` : "Pick an AO first"}
                {postOn?.points ? ` · ${postOn.points} point${postOn.points === 1 ? "" : "s"}` : ""}
              </span>
            </button>
          </form>
        )}
      </div>

      <div>
        <h2 className="mt-8 text-sm font-bold uppercase tracking-wide text-ink-muted lg:mt-2">{otherLines}</h2>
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
    </div>
  );
}

// One column on a phone; two side by side on a wide screen.
const LINE_LIST = "mt-2 space-y-2 xl:grid xl:grid-cols-2 xl:items-start xl:gap-3 xl:space-y-0";

function LineRow({
  line,
  aos,
  day,
  showAll,
  defaultAo,
  logged,
  outside,
  busy,
  locked,
  saving,
  open,
  onToggle,
  submit,
}: {
  line: DayLine;
  aos: AoChoice[];
  day: string;
  showAll: boolean;
  defaultAo: string;
  logged: boolean;
  outside: boolean;
  busy: boolean;
  locked: boolean;
  saving: boolean;
  open: boolean;
  onToggle: () => void;
  submit: (e: FormEvent<HTMLFormElement>) => void;
}) {
  const choices = aosOn(aosFor(line, aos), day, showAll);
  const needsForm = opensForm(line);
  const award = line.kind === "award";
  // Award lines have no control: their hint says organizers award them.
  const status = logged ? "Logged" : outside ? "Not open that day" : null;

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
            <input type="hidden" name="activityId" value={line.id} />
            <input type="hidden" name="day" value={day} />
            <LogButton disabled={busy} aria-label={`Log ${line.name}`} />
          </form>
        )}
      </LineHead>
      {open && !award && !status && needsForm && (
        <form onSubmit={submit} autoComplete="off" className="mt-3 space-y-3 border-t border-line pt-3">
          <input type="hidden" name="activityId" value={line.id} />
          <input type="hidden" name="day" value={day} />
          {line.aoKind && (
            <label className="block text-sm font-semibold">
              {line.aoKind === "outpost" ? "Outpost AO" : "AO"}
              <Select
                key={`${day}-${showAll}`}
                name="aoId"
                required
                defaultValue={choices.some((a) => a.id === defaultAo) ? defaultAo : ""}
              >
                <option value="">Pick an AO</option>
                {choices.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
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
