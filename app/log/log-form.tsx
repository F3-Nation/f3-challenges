"use client";

import { useRef, useState, type ComponentProps } from "react";
import { CaretDown } from "@phosphor-icons/react";
import {
  aosFor,
  capText,
  isLoggedOut,
  isUsedUp,
  lineHint,
  shortDay,
  type AoChoice,
  type DayChoice,
  type LiveCredit,
  type LogLine,
} from "@/app/lib/log-lines";
import { NEW_DAY } from "@/app/lib/dates";
import { newRequestId } from "@/app/lib/request-id";
import { logActivity } from "./actions";
import { useViewDay } from "./new-day-check";
import { NOT_SAVED, UndoButton } from "./undo-button";

type Notice =
  | { kind: "logged"; entryId: string; name: string; day: string; points: number; total: number }
  | { kind: "undone"; total: number }
  | { kind: "error"; reason: string }
  | null;

type Props = {
  lines: LogLine[];
  aos: AoChoice[];
  defaultAoId: string | null;
  days: DayChoice[];
  live: LiveCredit[];
};

const BUTTON =
  "min-h-11 rounded-xl bg-orange-700 px-4 py-2 font-semibold text-white disabled:bg-slate-300 disabled:text-slate-700";

/**
 * A native select drawn by hand. WebKit ignores min-height on a native select
 * and draws it 23 px tall, so this sets the height and the arrow itself.
 * autocomplete off stops Back restoring an old choice that the button would not log.
 */
function Select({ children, ...props }: ComponentProps<"select">) {
  return (
    <span className="relative mt-1 block">
      <select
        autoComplete="off"
        {...props}
        className="h-11 w-full appearance-none rounded-xl border border-slate-500 bg-white py-2 pl-3 pr-9 text-base text-slate-900"
      >
        {children}
      </select>
      <CaretDown
        size={18}
        weight="bold"
        aria-hidden
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-700"
      />
    </span>
  );
}

/**
 * Not remounted on a new day, so the last "Logged" notice and its Undo, the
 * picked AO and the focus all survive the refresh. Only the day goes back to
 * the new Today.
 */
export function LogForm({ lines, aos, defaultAoId, days, live }: Props) {
  // On a new day nothing may log until the new view lands.
  const view = useViewDay();
  const post = lines.find((l) => l.slug === "post");
  const postAos = post ? aosFor(post, aos) : [];
  const [pickedAo, setAoId] = useState<string | null>(null);
  const [pickedDay, setPickedDay] = useState({ day: days[0].day, viewDay: view.viewDay });
  // A picked AO stays while it is still offered; otherwise the default, if offered.
  const offered = (id: string | null): id is string => id === "" || postAos.some((a) => a.id === id);
  const aoId = offered(pickedAo) ? pickedAo : offered(defaultAoId) ? defaultAoId : "";
  const day =
    pickedDay.viewDay === view.viewDay && days.some((d) => d.day === pickedDay.day) ? pickedDay.day : days[0].day;
  const setDay = (d: string) => setPickedDay({ day: d, viewDay: view.viewDay });
  const [saving, setSaving] = useState(false);
  const busy = saving || view.locked;
  const [notice, setNotice] = useState<Notice>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // A retry of the same tap reuses its request id, so it can never count twice.
  const attempt = useRef<{ key: string; id: string } | null>(null);

  async function submit(form: FormData) {
    // The clock may have passed midnight since the last check.
    if (view.turned()) return;
    form.set("viewDay", view.viewDay);
    const key = ["activityId", "aoId", "day", "note"].map((k) => {
      const v = form.get(k);
      return typeof v === "string" ? v : "";
    }).join("|");
    const id = attempt.current?.key === key ? attempt.current.id : newRequestId();
    attempt.current = { key, id };
    form.set("requestId", id);
    setSaving(true);
    try {
      const result = await logActivity(null, form);
      if (result.ok) {
        attempt.current = null;
        setOpenId(null);
        setNotice({ kind: "logged", ...result });
      } else if (result.reason === NEW_DAY) {
        // Nothing was written. Today's view is on its way.
        view.newDay();
      } else {
        setNotice({ kind: "error", reason: result.reason });
      }
    } catch {
      setNotice({ kind: "error", reason: NOT_SAVED });
    } finally {
      setSaving(false);
    }
  }

  const aoName = aos.find((a) => a.id === aoId)?.name;
  const postDone = post ? isUsedUp(post, live, day, aoId || null) : false;
  const others = lines.filter((l) => l !== post);

  return (
    <div>
      {notice && (
        <div
          role={notice.kind === "error" ? "alert" : "status"}
          className={`sticky top-2 z-10 mb-4 rounded-xl border-2 p-3 ${
            notice.kind === "error"
              ? "border-red-800 bg-red-50 text-red-900"
              : "border-green-800 bg-green-50 text-green-950"
          }`}
        >
          {notice.kind === "logged" && (
            <>
              <p className="font-semibold">
                Logged: {notice.name} for {shortDay(notice.day)}. {notice.points > 0 ? `+${notice.points}. ` : ""}
                Total {notice.total}.
              </p>
              <div className="mt-2">
                <UndoButton
                  key={notice.entryId}
                  entryId={notice.entryId}
                  onDone={(total) => setNotice({ kind: "undone", total })}
                />
              </div>
            </>
          )}
          {notice.kind === "undone" && <p className="font-semibold">Undone. Total {notice.total}.</p>}
          {notice.kind === "error" && <p className="font-semibold">{notice.reason}</p>}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <label className="block text-sm font-semibold">
          Day
          <Select value={day} onChange={(e) => setDay(e.target.value)}>
            {days.map((d) => (
              <option key={d.day} value={d.day}>
                {d.label}
              </option>
            ))}
          </Select>
        </label>
        <label className="block text-sm font-semibold">
          AO
          <Select value={aoId} onChange={(e) => setAoId(e.target.value)}>
            <option value="">Pick an AO</option>
            {postAos.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </label>
      </div>

      {post && (
        <form action={submit} autoComplete="off" className="mt-4">
          <input type="hidden" name="activityId" value={post.id} />
          <input type="hidden" name="aoId" value={aoId} />
          <input type="hidden" name="day" value={day} />
          <button
            data-main-action
            disabled={busy || postDone || !aoId}
            className="min-h-20 w-full rounded-2xl bg-orange-700 px-4 py-4 text-2xl font-black text-white disabled:bg-slate-300 disabled:text-slate-800"
          >
            {saving ? "Saving" : postDone ? "Logged" : "I was there"}
            <span className="block text-base font-semibold">
              {aoId ? `${aoName}, ${shortDay(day)}` : "Pick an AO first"}
              {post.points ? ` · ${post.points} point${post.points === 1 ? "" : "s"}` : ""}
            </span>
          </button>
        </form>
      )}

      <h2 className="mt-8 text-sm font-bold uppercase tracking-wide text-slate-700">Also log</h2>
      <ul className="mt-2 space-y-2">
        {others.map((line) => (
          <LineRow
            key={line.id}
            line={line}
            aos={aos}
            day={day}
            defaultAo={aoId}
            logged={isLoggedOut(line, live, day, aos, aoId)}
            outside={day < line.from || day > line.to}
            busy={busy}
            locked={view.locked}
            saving={saving}
            open={openId === line.id}
            onToggle={() => setOpenId(openId === line.id ? null : line.id)}
            submit={submit}
          />
        ))}
      </ul>
    </div>
  );
}

function LineRow({
  line,
  aos,
  day,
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
  line: LogLine;
  aos: AoChoice[];
  day: string;
  defaultAo: string;
  logged: boolean;
  outside: boolean;
  busy: boolean;
  locked: boolean;
  saving: boolean;
  open: boolean;
  onToggle: () => void;
  submit: (form: FormData) => Promise<void>;
}) {
  const choices = aosFor(line, aos);
  const needsForm = !!line.aoKind || line.noteRequired;
  const award = line.kind === "award";
  // Award lines have no control: their hint says organizers award them.
  const status = logged ? "Logged" : outside ? "Not open that day" : null;
  const hint = lineHint(line);
  const pts = `${line.points} point${line.points === 1 ? "" : "s"}`;

  return (
    <li className="rounded-xl border border-slate-300 bg-white p-3">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{line.name}</p>
          <p className="text-sm text-slate-700">
            {pts} · {capText(line)}
          </p>
          {hint && <p className="text-sm text-slate-700">{hint}</p>}
        </div>
        {award ? null : status ? (
          <span className="shrink-0 rounded-lg bg-slate-200 px-3 py-2 text-center text-sm font-semibold text-slate-900">
            {status}
          </span>
        ) : needsForm ? (
          <button
            type="button"
            onClick={onToggle}
            disabled={locked}
            aria-expanded={open}
            className="min-h-11 shrink-0 rounded-xl border-2 border-orange-700 px-4 font-semibold text-orange-900 disabled:border-slate-300 disabled:text-slate-700"
          >
            {open ? "Close" : "Log"}
          </button>
        ) : (
          <form action={submit} autoComplete="off" className="shrink-0">
            <input type="hidden" name="activityId" value={line.id} />
            <input type="hidden" name="day" value={day} />
            <button disabled={busy} className={BUTTON}>
              Log
            </button>
          </form>
        )}
      </div>
      {open && !award && !status && needsForm && (
        <form action={submit} autoComplete="off" className="mt-3 space-y-3 border-t border-slate-200 pt-3">
          <input type="hidden" name="activityId" value={line.id} />
          <input type="hidden" name="day" value={day} />
          {line.aoKind && (
            <label className="block text-sm font-semibold">
              {line.aoKind === "outpost" ? "Outpost AO" : "AO"}
              <Select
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
                className="mt-1 w-full rounded-xl border border-slate-500 bg-white p-3 text-base"
              />
            </label>
          )}
          <button disabled={busy} className={`${BUTTON} w-full`}>
            {saving ? "Saving" : `Log for ${shortDay(day)}`}
          </button>
        </form>
      )}
    </li>
  );
}
