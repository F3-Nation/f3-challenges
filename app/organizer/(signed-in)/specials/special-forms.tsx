"use client";

import Link from "next/link";
import { useState } from "react";
import { CaretDown } from "@phosphor-icons/react";
import type { CapPeriod } from "@/app/lib/claim-key";
import { capText, longDay, rulesOn } from "@/app/lib/log-lines";
import { ALREADY_LOGGED, CAP_COUNT_MAX, POINTS_MAX, ruleProblem } from "@/app/lib/special-checks";
import type { SpecialRow } from "@/app/lib/specials-view";
import { LineHead, LogButton, OpenFormButton, opensForm, pointsText } from "@/app/log/log-line";
import { OrgForm, field, labelClass } from "../org-form";
import {
  addRuleAction,
  createSpecialAction,
  publishAction,
  retireAction,
  updateDetailsAction,
} from "./actions";

type SeasonInfo = { id: string; name: string; startsOn: string; endsOn: string };

const PERIODS: { value: CapPeriod; label: string }[] = [
  { value: "season", label: "per season" },
  { value: "month", label: "per month" },
  { value: "week", label: "per week" },
  { value: "day", label: "per day" },
];

/** A box that holds a whole number from `min` to `max`, or null. Read as the server reads it. */
const whole = (text: string, digits: number, min: number, max: number) => {
  const n = new RegExp(`^\\d{1,${digits}}$`).test(text.trim()) ? Number(text) : null;
  return n !== null && n >= min && n <= max ? n : null;
};
const pointsOf = (text: string) => whole(text, 3, 0, POINTS_MAX);
const capCountOf = (text: string) => whole(text, 2, 1, CAP_COUNT_MAX);

/**
 * The line as the log page draws it, from what is typed so far, with the same
 * parts the log page uses. With no valid points it has no Log button, as the
 * log page shows no line at all for it.
 */
function Preview(p: {
  name: string;
  hint: string;
  points: string;
  capCount: string;
  capPeriod: CapPeriod;
  perAo?: boolean;
  seasonCap?: number | null;
  kind?: SpecialRow["kind"];
  aoKind?: SpecialRow["aoKind"];
  noteRequired: boolean;
  from: string;
  to: string;
}) {
  const pts = pointsOf(p.points);
  const count = capCountOf(p.capCount);
  const line = {
    name: p.name.trim() || "Name",
    hint: p.hint.trim(),
    kind: p.kind === "award" ? ("award" as const) : ("claim" as const),
    points: pts ?? 0,
    capCount: count ?? 1,
    capPeriod: p.capPeriod,
    perAo: p.perAo ?? false,
    seasonCap: p.seasonCap ?? null,
  };
  const detail = pts === null ? "No points yet" : count === null ? pointsText(pts) : undefined;
  // Only a picture: hidden from screen readers and out of the tab order.
  const picture = { "aria-hidden": true, tabIndex: -1 } as const;
  return (
    <section aria-label="PAX will see" className="rounded-2xl bg-slate-100 p-3">
      <h2 className="text-sm font-bold uppercase tracking-wide text-slate-700">PAX will see</h2>
      <div data-testid="preview-line" className="mt-2 rounded-xl border border-slate-300 bg-white p-3">
        <LineHead line={line} detail={detail}>
          {line.kind === "award" || detail !== undefined ? null : opensForm({ aoKind: p.aoKind ?? null, noteRequired: p.noteRequired }) ? (
            <OpenFormButton {...picture} />
          ) : (
            <span className="shrink-0">
              <LogButton type="button" {...picture} />
            </span>
          )}
        </LineHead>
      </div>
      <p className="mt-2 text-sm text-slate-700">
        {p.from || p.to
          ? `Open ${p.from ? `from ${longDay(p.from)}` : "from the first day"}${p.to ? ` to ${longDay(p.to)}` : ""}.`
          : "Open all season."}
      </p>
    </section>
  );
}

function CapFields({
  id,
  capCount,
  setCapCount,
  capPeriod,
  setCapPeriod,
}: {
  id: string;
  capCount: string;
  setCapCount: (v: string) => void;
  capPeriod: CapPeriod;
  setCapPeriod: (v: CapPeriod) => void;
}) {
  return (
    <fieldset className="space-y-1">
      <legend className={labelClass}>How often it counts</legend>
      <div className="flex gap-2">
        <div className="w-24">
          <label htmlFor={`${id}-count`} className="sr-only">
            Times it counts, from 1 to 20
          </label>
          <input
            id={`${id}-count`}
            name="capCount"
            inputMode="numeric"
            value={capCount}
            onChange={(e) => setCapCount(e.target.value)}
            className={field}
          />
        </div>
        <div className="relative min-w-0 flex-1">
          <label htmlFor={`${id}-period`} className="sr-only">
            Per
          </label>
          {/* WebKit ignores min-height on a native select, so it is drawn by hand, as on the log page. */}
          <select
            id={`${id}-period`}
            name="capPeriod"
            value={capPeriod}
            onChange={(e) => setCapPeriod(e.target.value as CapPeriod)}
            className="h-11 w-full appearance-none rounded-xl border-2 border-slate-500 bg-white pl-3 pr-9 text-base"
          >
            {PERIODS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
          <CaretDown
            size={18}
            weight="bold"
            aria-hidden
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-slate-700"
          />
        </div>
      </div>
    </fieldset>
  );
}

function PointsField({ id, value, set }: { id: string; value: string; set: (v: string) => void }) {
  return (
    <>
      <label htmlFor={`${id}-points`} className={labelClass}>
        Points, from 0 to 100
      </label>
      <input
        id={`${id}-points`}
        name="points"
        inputMode="numeric"
        value={value}
        onChange={(e) => set(e.target.value)}
        className={field}
      />
    </>
  );
}

function DayFields({
  id,
  startsOn,
  setStartsOn,
  endsOn,
  setEndsOn,
  season,
}: {
  id: string;
  startsOn: string;
  setStartsOn: (v: string) => void;
  endsOn: string;
  setEndsOn: (v: string) => void;
  season: SeasonInfo;
}) {
  return (
    <>
      <label htmlFor={`${id}-starts`} className={labelClass}>
        First day (leave empty for {longDay(season.startsOn)})
      </label>
      <input
        id={`${id}-starts`}
        name="startsOn"
        type="date"
        min={season.startsOn}
        max={season.endsOn}
        value={startsOn}
        onChange={(e) => setStartsOn(e.target.value)}
        className={field}
      />
      <label htmlFor={`${id}-ends`} className={labelClass}>
        Last day (leave empty for {longDay(season.endsOn)})
      </label>
      <input
        id={`${id}-ends`}
        name="endsOn"
        type="date"
        min={season.startsOn}
        max={season.endsOn}
        value={endsOn}
        onChange={(e) => setEndsOn(e.target.value)}
        className={field}
      />
    </>
  );
}

function WordFields({
  id,
  name,
  setName,
  hint,
  setHint,
  noteRequired,
  setNoteRequired,
}: {
  id: string;
  name: string;
  setName: (v: string) => void;
  hint: string;
  setHint: (v: string) => void;
  noteRequired: boolean;
  setNoteRequired: (v: boolean) => void;
}) {
  return (
    <>
      <label htmlFor={`${id}-name`} className={labelClass}>
        Name
      </label>
      <input id={`${id}-name`} name="name" value={name} onChange={(e) => setName(e.target.value)} className={field} />
      <label htmlFor={`${id}-hint`} className={labelClass}>
        The rule, in one or two sentences
      </label>
      <textarea
        id={`${id}-hint`}
        name="hint"
        rows={3}
        value={hint}
        onChange={(e) => setHint(e.target.value)}
        className="w-full rounded-xl border-2 border-slate-500 bg-white p-3 text-base"
      />
      <label className="flex min-h-11 items-center gap-2 font-semibold">
        <input
          type="checkbox"
          name="noteRequired"
          checked={noteRequired}
          onChange={(e) => setNoteRequired(e.target.checked)}
          className="size-6"
        />
        PAX must add a short note
      </label>
    </>
  );
}

/** Makes a new special. It starts hidden, so nothing shows until it is published. */
export function NewSpecial({ season }: { season: SeasonInfo }) {
  const blank = { name: "", hint: "", points: "", capCount: "1", startsOn: "", endsOn: "" };
  const [name, setName] = useState(blank.name);
  const [hint, setHint] = useState(blank.hint);
  const [noteRequired, setNoteRequired] = useState(false);
  const [points, setPoints] = useState(blank.points);
  const [capCount, setCapCount] = useState(blank.capCount);
  const [capPeriod, setCapPeriod] = useState<CapPeriod>("season");
  const [startsOn, setStartsOn] = useState(blank.startsOn);
  const [endsOn, setEndsOn] = useState(blank.endsOn);

  return (
    <div className="mt-2 space-y-4">
      <Preview
        name={name}
        hint={hint}
        points={points}
        capCount={capCount}
        capPeriod={capPeriod}
        noteRequired={noteRequired}
        from={startsOn}
        to={endsOn}
      />
      <OrgForm
        action={createSpecialAction}
        label="Create hidden special"
        className="space-y-3"
        onSaved={() => {
          setName(blank.name);
          setHint(blank.hint);
          setNoteRequired(false);
          setPoints(blank.points);
          setCapCount(blank.capCount);
          setCapPeriod("season");
          setStartsOn(blank.startsOn);
          setEndsOn(blank.endsOn);
        }}
        done={(r) => (
          <p role="status" className="font-semibold text-green-900">
            Saved, and hidden for now.{" "}
            <Link href={`/organizer/specials/${r.id}`} className="inline-flex min-h-11 items-center underline">
              Open it to publish
            </Link>
          </p>
        )}
      >
        <input type="hidden" name="seasonId" value={season.id} />
        <WordFields
          id="new"
          name={name}
          setName={setName}
          hint={hint}
          setHint={setHint}
          noteRequired={noteRequired}
          setNoteRequired={setNoteRequired}
        />
        <PointsField id="new" value={points} set={setPoints} />
        <CapFields id="new" capCount={capCount} setCapCount={setCapCount} capPeriod={capPeriod} setCapPeriod={setCapPeriod} />
        <DayFields id="new" startsOn={startsOn} setStartsOn={setStartsOn} endsOn={endsOn} setEndsOn={setEndsOn} season={season} />
      </OrgForm>
    </div>
  );
}

const STATUS_TEXT = {
  published: "Live. PAX can log it.",
  draft: "Hidden. PAX cannot see it yet.",
  retired: "Retired. Hidden from the log page. Points already earned stay.",
} as const;

/** Everything an organizer can change about one challenge, with the PAX view beside it. */
export function SpecialEditor({
  special,
  season,
  logged,
  defaultFrom,
  tomorrow,
}: {
  special: SpecialRow;
  season: SeasonInfo;
  /** Whether any PAX was ever credited for it. */
  logged: boolean;
  defaultFrom: string;
  tomorrow: string;
}) {
  const newest = special.rules.at(-1) ?? null;
  // The price in force on the day new points would start, so the boxes begin
  // from what that day already pays.
  const shown =
    rulesOn(special.rules.map((r) => ({ ...r, activityId: special.id })), defaultFrom).get(special.id) ??
    special.inForce ??
    newest;
  const [name, setName] = useState(special.name);
  const [hint, setHint] = useState(special.hint);
  const [noteRequired, setNoteRequired] = useState(special.noteRequired);
  const [startsOn, setStartsOn] = useState(special.startsOn ?? "");
  const [endsOn, setEndsOn] = useState(special.endsOn ?? "");
  const [points, setPoints] = useState(shown ? String(shown.points) : "");
  const [capCount, setCapCount] = useState(String(shown?.capCount ?? 1));
  const [capPeriod, setCapPeriod] = useState<CapPeriod>(shown?.capPeriod ?? "season");
  const [from, setFrom] = useState(defaultFrom);
  const isReal = /^\d{4}-\d{2}-\d{2}$/.test(from);
  const notice = isReal ? `This changes points from ${longDay(from)} on. Points already earned stay the same.` : "";

  // The server's own checks, run first, so the notice is asked only of a price it can save.
  const ruleCheck = (form: FormData) => {
    const text = (k: string) => {
      const v = form.get(k);
      return typeof v === "string" ? v : "";
    };
    const effectiveFrom = text("effectiveFrom");
    const bad = ruleProblem(
      {
        points: pointsOf(text("points")) ?? Number.NaN,
        capCount: capCountOf(text("capCount")) ?? Number.NaN,
        capPeriod: text("capPeriod") as CapPeriod,
        effectiveFrom,
      },
      season,
    );
    return bad ?? (logged && effectiveFrom < tomorrow ? ALREADY_LOGGED : null);
  };

  return (
    <div className="space-y-6">
      <Preview
        name={name}
        hint={hint}
        points={points}
        capCount={capCount}
        capPeriod={capPeriod}
        perAo={shown?.perAo}
        seasonCap={shown?.seasonCap}
        kind={special.kind}
        aoKind={special.aoKind}
        noteRequired={noteRequired}
        from={startsOn}
        to={endsOn}
      />

      <section aria-labelledby="status">
        <h2 id="status" className="text-lg font-bold">
          Status
        </h2>
        <p className="mb-2" data-status={special.status}>
          {STATUS_TEXT[special.status]}
        </p>
        {special.status !== "published" &&
          (newest ? (
            <OrgForm action={publishAction} label={special.status === "draft" ? "Publish" : "Publish again"} className="mb-3 space-y-3">
              <input type="hidden" name="activityId" value={special.id} />
            </OrgForm>
          ) : (
            <p className="mb-3 text-slate-700">Set points below first. A challenge with no points cannot be published.</p>
          ))}
        {special.status !== "retired" && (
          <OrgForm
            action={retireAction}
            label="Retire"
            className="space-y-3"
            confirm="Hide this from the log page? Points already earned stay the same."
          >
            <input type="hidden" name="activityId" value={special.id} />
          </OrgForm>
        )}
      </section>

      <section aria-labelledby="points-form">
        <h2 id="points-form" className="text-lg font-bold">
          Points
        </h2>
        {special.rules.length > 0 ? (
          <ul className="mb-2 text-sm text-slate-700">
            {special.rules.map((r) => (
              <li key={r.version}>
                {r.points} point{r.points === 1 ? "" : "s"}, {capText({ ...r })}, from {longDay(r.effectiveFrom)}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mb-2 text-slate-700">No points set yet.</p>
        )}
        <OrgForm
          action={addRuleAction}
          label={newest ? "Save new points" : "Set points"}
          className="space-y-3"
          check={ruleCheck}
          confirm={notice || undefined}
        >
          <input type="hidden" name="activityId" value={special.id} />
          <PointsField id="rule" value={points} set={setPoints} />
          <CapFields id="rule" capCount={capCount} setCapCount={setCapCount} capPeriod={capPeriod} setCapPeriod={setCapPeriod} />
          <label htmlFor="rule-from" className={labelClass}>
            Points count from
          </label>
          <input
            id="rule-from"
            name="effectiveFrom"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className={field}
          />
          <p className="text-sm text-slate-700">
            {logged
              ? `PAX have logged this one, so the earliest start is tomorrow, ${longDay(tomorrow)}.`
              : `No one has logged this one, so it can start on any day of the season, even a day that has passed.`}
          </p>
          {notice && <p className="font-semibold">{notice}</p>}
        </OrgForm>
      </section>

      <section aria-labelledby="details-form">
        <h2 id="details-form" className="text-lg font-bold">
          Words and dates
        </h2>
        <p className="mb-2 text-sm text-slate-700">Changing these never changes anyone&apos;s points.</p>
        <OrgForm action={updateDetailsAction} label="Save words and dates" className="space-y-3">
          <input type="hidden" name="activityId" value={special.id} />
          <WordFields
            id="details"
            name={name}
            setName={setName}
            hint={hint}
            setHint={setHint}
            noteRequired={noteRequired}
            setNoteRequired={setNoteRequired}
          />
          <DayFields id="details" startsOn={startsOn} setStartsOn={setStartsOn} endsOn={endsOn} setEndsOn={setEndsOn} season={season} />
        </OrgForm>
      </section>
    </div>
  );
}
