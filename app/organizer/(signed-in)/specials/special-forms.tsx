"use client";

import Link from "next/link";
import { useState } from "react";
import type { CapPeriod } from "@/app/lib/claim-key";
import { capText, longDay } from "@/app/lib/log-lines";
import type { SpecialRow } from "@/app/lib/specials-view";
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

/** A box that holds a whole number, or nothing yet. */
const whole = (text: string) => (/^\d{1,3}$/.test(text.trim()) ? Number(text) : null);

/** The line as the log page draws it, built from what is typed so far. */
function Preview(p: {
  name: string;
  hint: string;
  points: string;
  capCount: string;
  capPeriod: CapPeriod;
  perAo?: boolean;
  seasonCap?: number | null;
  noteRequired: boolean;
  from: string;
  to: string;
}) {
  const pts = whole(p.points);
  const count = whole(p.capCount);
  const how =
    count === null || count < 1
      ? ""
      : capText({ capCount: count, capPeriod: p.capPeriod, perAo: p.perAo ?? false, seasonCap: p.seasonCap ?? null });
  return (
    <section aria-label="PAX will see" className="rounded-2xl bg-slate-100 p-3">
      <h2 className="text-sm font-bold uppercase tracking-wide text-slate-700">PAX will see</h2>
      <div className="mt-2 rounded-xl border border-slate-300 bg-white p-3">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-semibold">{p.name.trim() || "Name"}</p>
            <p className="text-sm text-slate-700">
              {pts === null ? "No points yet" : `${pts} point${pts === 1 ? "" : "s"}`}
              {how ? ` · ${how}` : ""}
            </p>
            {p.hint.trim() && <p className="text-sm text-slate-700">{p.hint.trim()}</p>}
            {p.noteRequired && <p className="text-sm text-slate-700">Asks for a short note.</p>}
          </div>
          <span
            aria-hidden="true"
            className="flex min-h-11 shrink-0 items-center rounded-xl border-2 border-orange-700 px-4 font-semibold text-orange-900"
          >
            Log
          </span>
        </div>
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
        <div className="min-w-0 flex-1">
          <label htmlFor={`${id}-period`} className="sr-only">
            Per
          </label>
          <select
            id={`${id}-period`}
            name="capPeriod"
            value={capPeriod}
            onChange={(e) => setCapPeriod(e.target.value as CapPeriod)}
            className={field}
          >
            {PERIODS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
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
            <Link href={`/organizer/specials/${r.id}`} className="underline">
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
  const shown = special.inForce ?? newest;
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
