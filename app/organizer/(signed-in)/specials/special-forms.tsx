"use client";

import { useRouter } from "next/navigation";
import { startTransition, useState, useTransition } from "react";
import type { CapPeriod } from "@/app/lib/claim-key";
import { countText, longDay, lowerFirst, rulesOn } from "@/app/lib/log-lines";
import {
  CAP_COUNT_MAX,
  POINTS_MAX,
  POINTS_MESSAGE,
  SET_POINTS_FIRST,
  TARGET_MAX,
  TYPE_LOCKED,
} from "@/app/lib/special-checks";
import type { SpecialRow } from "@/app/lib/specials-view";
import { counterDetails, goalDetails, lineDetail, Meter, pointsText, Row, ROW_BUTTON, RowWords, TRACK_LINK, TRACK_WEIGHT } from "@/app/log/log-line";
import { OrgForm } from "../org-form";
import { Select } from "../select";
import { choice, field, focusRing, labelClass } from "../styles";
import { publishAction, retireAction, saveSpecialAction } from "./actions";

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
const targetOf = (text: string) => whole(text, 6, 1, TARGET_MAX);

type Kind = "claim" | "counter";

/**
 * The line as the log page draws it, from what is typed so far, with the same
 * parts the log page uses: a season goal when it counts per season or adds up,
 * else a plain line. With no valid points it has no button, as the log page
 * shows no line at all for it.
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
  /** For a counter: what it is counted in, and the target as typed. */
  unit?: string;
  target?: string;
  from: string;
  to: string;
  /** The season's last day, when the line has none of its own. */
  seasonEnd: string;
  live: boolean;
  /** Whether PAX can track their weight on it. */
  weight: boolean;
}) {
  const pts = pointsOf(p.points);
  const count = capCountOf(p.capCount);
  const counter = p.kind === "counter";
  const target = counter ? targetOf(p.target ?? "") : null;
  const unit = counter ? (p.unit ?? "").trim() || "units" : null;
  const line = {
    name: p.name.trim() || "Name",
    hint: p.hint.trim(),
    kind: p.kind ?? ("claim" as const),
    points: pts ?? 0,
    capCount: count ?? 1,
    capPeriod: p.capPeriod,
    perAo: p.perAo ?? false,
    seasonCap: p.seasonCap ?? null,
    unit,
    target,
    soFar: 0,
    awardRemoved: false,
  };
  const incomplete = pts === null || (counter ? target === null : count === null);
  const goal = counter || p.capPeriod === "season";
  const details =
    pts === null
      ? ["No points yet", line.hint]
      : incomplete
        ? [pointsText(pts), line.hint]
        : counter
          ? counterDetails(line, p.to || p.seasonEnd)
          : goal
            ? goalDetails(line)
            : [lineDetail(line)];
  return (
    <section aria-label="PAX will see" className="rounded-2xl bg-sunken p-3">
      <h2 className="text-xl">PAX will see</h2>
      <ul className="mt-2 rounded-lg bg-page px-3">
        <Row
          data-testid="preview-line"
          name={line.name}
          details={details}
          below={
            !incomplete &&
            (counter ? (
              <Meter soFar={0} target={target} />
            ) : (
              p.weight && (
                <span aria-hidden className={TRACK_LINK}>
                  {TRACK_WEIGHT}
                </span>
              )
            ))
          }
        >
          {!incomplete && line.kind !== "award" && (
            // Only a picture: hidden from screen readers and out of the tab order.
            <button type="button" aria-hidden tabIndex={-1} className={ROW_BUTTON}>
              <RowWords>{counter ? "Add" : goal ? "Mark done" : `+${line.points}`}</RowWords>
            </button>
          )}
        </Row>
      </ul>
      <p className="mt-2 text-sm text-ink-muted">
        {p.from || p.to
          ? `Open ${p.from ? `from ${longDay(p.from)}` : "from the first day"}${p.to ? ` to ${longDay(p.to)}` : ""}.`
          : "Open all season."}{" "}
        {p.live ? "Live." : "Hidden from PAX."}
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
          <label htmlFor={`${id}-count`} className={labelClass}>
            Times
          </label>
          <input
            id={`${id}-count`}
            name="capCount"
            inputMode="numeric"
            value={capCount}
            onChange={(e) => setCapCount(e.target.value)}
            className={`mt-1 ${field}`}
          />
        </div>
        <div className="min-w-0 flex-1">
          <Select id={`${id}-period`} label="Per" name="capPeriod" value={capPeriod} onChange={(e) => setCapPeriod(e.target.value as CapPeriod)}>
            {PERIODS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </div>
      </div>
    </fieldset>
  );
}

const STATUS_TEXT = {
  published: "Live. PAX can log it.",
  draft: "Hidden. PAX cannot see it yet.",
  retired: "Retired. Hidden from the log page. Points already earned stay.",
} as const;

const AO_TEXT = {
  any_post: "PAX pick the AO they were at. Outposts do not count.",
  outpost: "PAX pick an Outpost.",
  none: "No AO is asked for.",
} as const;

const NOT_SAVED = "That did not save. Check your signal and press the button again.";

/**
 * Retire, or Publish again. It sits inside the one form, so it is a plain
 * button and not a form of its own.
 */
function StatusButton({ id, retired }: { id: string; retired: boolean }) {
  const [pending, start] = useTransition();
  const [reason, setReason] = useState("");
  function press() {
    if (!retired && !window.confirm("Hide this from the log page? Points already earned stay the same.")) return;
    start(async () => {
      const form = new FormData();
      form.set("activityId", id);
      try {
        const result = await (retired ? publishAction : retireAction)(null, form);
        setReason(result.ok ? "" : result.reason);
      } catch {
        setReason(NOT_SAVED);
      }
    });
  }
  return (
    <>
      <button
        type="button"
        onClick={press}
        disabled={pending}
        className={`min-h-11 rounded-xl border-2 border-line-strong px-5 font-semibold disabled:opacity-60 ${focusRing}`}
      >
        {pending ? "Saving" : retired ? "Publish again" : "Retire"}
      </button>
      {reason && (
        <p role="alert" className="font-semibold text-danger-ink">
          {reason}
        </p>
      )}
    </>
  );
}

type Typed = {
  name?: string;
  hint?: string;
  noteRequired?: boolean;
  startsOn?: string;
  endsOn?: string;
  points?: string;
  capCount?: string;
  capPeriod?: CapPeriod;
  target?: string;
  kind?: Kind;
  unit?: string;
  from?: string;
  live?: boolean;
  weightLoss?: string;
  dailyLimit?: string;
};

/**
 * The one form for a new special and for any line there is, with the PAX view
 * beside it. Save sends only the parts that changed, so a new hint never writes
 * a new price.
 */
export function SpecialForm({
  special,
  season,
  logged = false,
  today,
  tomorrow,
}: {
  /** Left out for a new one. */
  special?: SpecialRow;
  season: SeasonInfo;
  /** Whether any PAX was ever credited for it. */
  logged?: boolean;
  today: string;
  tomorrow: string;
}) {
  const router = useRouter();
  // What the organizer typed since the last save. A box nobody typed in shows
  // what is saved, so an old value on the page can never be sent as a change.
  const [typed, setTyped] = useState<Typed>({});
  const set =
    <K extends keyof Typed>(key: K) =>
    (value: Typed[K]) =>
      setTyped((t) => ({ ...t, [key]: value }));

  const name = typed.name ?? special?.name ?? "";
  const hint = typed.hint ?? special?.hint ?? "";
  const noteRequired = typed.noteRequired ?? special?.noteRequired ?? false;
  const startsOn = typed.startsOn ?? special?.startsOn ?? "";
  const endsOn = typed.endsOn ?? special?.endsOn ?? "";
  const unit = typed.unit ?? special?.unit ?? "";
  const live = typed.live ?? false;
  const savedLoss = String(special?.weightLoss ?? "");
  const weightLoss = typed.weightLoss ?? savedLoss;
  const savedLimit = String(special?.dailyLimit ?? "");
  const dailyLimit = typed.dailyLimit ?? savedLimit;

  const rules = (special?.rules ?? []).map((r) => ({ ...r, activityId: "" }));
  const ruleFrom = (day: string) => rulesOn(rules, day).get("");
  const newest = special?.rules.at(-1) ?? null;
  const later = (a: string, b: string) => (a > b ? a : b);
  const earlier = (a: string, b: string) => (a < b ? a : b);
  // A used price changes from tomorrow. An unused one starts with its window.
  // Priced before, so the saved dates still say where the price begins.
  const autoFrom = earlier(
    logged
      ? tomorrow
      : later((newest ? special?.startsOn : startsOn) || season.startsOn, newest?.effectiveFrom ?? ""),
    season.endsOn,
  );
  const from = typed.from ?? autoFrom;
  const paid = ruleFrom(from);
  // The price boxes begin from what that day already pays.
  const shown = paid ?? special?.inForce ?? newest;
  const points = typed.points ?? (shown ? String(shown.points) : "");
  const capCount = typed.capCount ?? String(shown?.capCount ?? 1);
  const capPeriod = typed.capPeriod ?? shown?.capPeriod ?? "season";
  const target = typed.target ?? String(shown?.target ?? "");

  const award = special?.kind === "award";
  const savedKind: Kind = special?.kind === "counter" ? "counter" : "claim";
  // Once it has points, its type is fixed.
  const fixed = !!newest;
  const kind = fixed ? savedKind : (typed.kind ?? savedKind);
  const counter = kind === "counter";

  const detailsChanged =
    !special ||
    name.trim() !== special.name ||
    hint.trim() !== special.hint ||
    startsOn !== (special.startsOn ?? "") ||
    endsOn !== (special.endsOn ?? "") ||
    noteRequired !== special.noteRequired;
  // Offered on a saved one-tap special with no AO that pays once a season.
  const canWeigh = !!special && !award && !counter && !special.aoKind && (savedLoss !== "" || (capCount.trim() === "1" && capPeriod === "season"));
  const typeChanged = !award && !fixed && (kind !== savedKind || (counter && unit.trim() !== (special?.unit ?? "")));
  const samePrice =
    !!paid &&
    pointsOf(points) === paid.points &&
    (counter
      ? targetOf(target) === paid.target
      : capCountOf(capCount) === paid.capCount && capPeriod === paid.capPeriod);
  const priceChanged = newest ? !samePrice : points.trim() !== "";

  // The first day that pays, once this is saved, and the day it opens.
  const firstPaid = [...rules.map((r) => r.effectiveFrom), ...(priceChanged && from ? [from] : [])].sort().at(0);
  const opens = startsOn || season.startsOn;
  const opensUnpaid = firstPaid !== undefined && opens < firstPaid;
  // Moved to open before its first price, it pays from the day it opens. A start
  // the organizer picked, or a price PAX have used, is left as it is.
  const fromOpening =
    opensUnpaid && !!newest && !logged && typed.from === undefined && startsOn !== (special?.startsOn ?? "");
  const gap = opensUnpaid && !fromOpening ? firstPaid : null;

  const now = ruleFrom(today);
  const next = pointsOf(points);
  const fromText = !from ? "the day you pick" : from === tomorrow ? "tomorrow" : longDay(from);
  const change = (then: number, when: string) =>
    `${pointsText(now?.points ?? 0)} today, ${then} from ${when}. Points already earned stay.`;
  // The next price already saved, which the boxes may not show.
  const nextDay = rules.map((r) => r.effectiveFrom).filter((d) => d > today).sort().at(0);
  const saved = nextDay ? ruleFrom(nextDay) : undefined;
  const pointsNote =
    priceChanged && newest
      ? logged && now && next !== null && next !== now.points
        ? change(next, fromText)
        : `This changes points from ${fromText} on. Points already earned stay the same.`
      : now && saved && saved.points !== now.points
        ? change(saved.points, nextDay === tomorrow ? "tomorrow" : longDay(saved.effectiveFrom))
        : logged
          ? "PAX have logged this. A new number starts tomorrow."
          : "A whole number from 0 to 100.";

  const status = special?.status ?? "draft";
  // Only a hidden one has the choice. A pick made before it was retired must not bring it back.
  const goingLive = status === "draft" && live;

  // What the browser can say before anything is sent. The server checks all of it again.
  const check = () => {
    if (points.trim()) return null;
    if (goingLive) return SET_POINTS_FIRST;
    if (newest) return null;
    // A limit, a target or a start date is saved with the points, so without
    // points it would be lost.
    const limited = counter ? target.trim() !== "" : capCount.trim() !== "1" || capPeriod !== "season";
    return limited || from !== autoFrom ? POINTS_MESSAGE : null;
  };

  async function save(_: unknown, form: FormData) {
    const out = new FormData();
    const send = (...names: string[]) => {
      for (const n of names) {
        const value = form.get(n);
        if (value !== null) out.set(n, value);
      }
    };
    send("requestId");
    if (special) out.set("activityId", special.id);
    else out.set("seasonId", season.id);
    if (!award) out.set("kind", kind);
    if (detailsChanged) {
      out.set("details", "1");
      send("name", "hint", "startsOn", "endsOn", "noteRequired");
    }
    if (typeChanged) {
      out.set("setType", "1");
      send("unit");
    }
    if (priceChanged) {
      send("points", "capCount", "capPeriod", "effectiveFrom");
      if (counter) send("target");
    }
    if (fromOpening) out.set("fromOpening", "1");
    if (canWeigh && weightLoss.trim() !== savedLoss) send("weightLoss");
    if (special && counter && dailyLimit.trim() !== savedLimit) send("dailyLimit");
    if (goingLive) out.set("live", "1");
    return saveSpecialAction(null, out);
  }

  return (
    <div className="flex flex-col gap-4 min-[1200px]:grid min-[1200px]:grid-cols-[minmax(0,560px)_minmax(0,1fr)] min-[1200px]:items-start min-[1200px]:gap-x-12">
      <div className="min-[1200px]:sticky min-[1200px]:top-6 min-[1200px]:order-2">
        <Preview
          name={name}
          hint={hint}
          points={points}
          capCount={capCount}
          capPeriod={capPeriod}
          perAo={shown?.perAo}
          seasonCap={shown?.seasonCap}
          kind={award ? "award" : kind}
          unit={unit}
          target={target}
          from={gap ?? startsOn}
          to={endsOn}
          seasonEnd={season.endsOn}
          live={status === "published" || goingLive}
          weight={canWeigh && weightLoss.trim() !== ""}
        />
      </div>

      <OrgForm
        action={save}
        label="Save"
        className="space-y-3"
        check={check}
        onSaved={() => {
          if (!special) return router.push("/organizer/specials");
          // With the page's new data, so the boxes never flash the old values.
          startTransition(() => setTyped({}));
        }}
      >
        <label htmlFor="name" className={labelClass}>
          Name
        </label>
        <input id="name" name="name" value={name} onChange={(e) => set("name")(e.target.value)} className={field} />

        {!award &&
          (fixed ? (
            <p data-kind={savedKind} className="text-sm text-ink-muted">
              {counter ? `PAX add up to a target, counted in ${special?.unit}.` : "PAX log it with one tap."}{" "}
              {logged ? "This cannot change now that it has been logged." : TYPE_LOCKED}
            </p>
          ) : (
            <>
              <KindField id="special" value={kind} set={set("kind")} />
              {counter && <UnitField id="special" value={unit} set={set("unit")} />}
            </>
          ))}
        {counter && <TargetField id="special" value={target} set={set("target")} unit={unit} />}
        {counter && special && (
          <>
            <label htmlFor="daily-limit" className={labelClass}>
              Most that counts each day (optional)
            </label>
            <input
              id="daily-limit"
              name="dailyLimit"
              inputMode="numeric"
              aria-describedby="daily-limit-note"
              value={dailyLimit}
              onChange={(e) => set("dailyLimit")(e.target.value)}
              className={field}
            />
            <p id="daily-limit-note" className="text-sm text-ink-muted">
              For a challenge done day by day. PAX get a calendar to check off, and nothing over this carries to another day.
            </p>
          </>
        )}

        <label htmlFor="points" className={labelClass}>
          {counter ? "Points when the target is reached" : "Points"}
        </label>
        <input
          id="points"
          name="points"
          inputMode="numeric"
          aria-describedby="points-note"
          value={points}
          onChange={(e) => set("points")(e.target.value)}
          className={field}
        />
        <p id="points-note" className="text-sm text-ink-muted">
          {pointsNote}
        </p>
        {gap && (
          <p className="text-sm text-ink-muted">
            Points start {longDay(gap)}, so PAX cannot log a day before that. See Points count from, under More options.
          </p>
        )}

        <label htmlFor="hint" className={labelClass}>
          What PAX read
        </label>
        <textarea
          id="hint"
          name="hint"
          rows={3}
          value={hint}
          onChange={(e) => set("hint")(e.target.value)}
          className="w-full rounded-xl border-2 border-line-strong bg-raised p-3 text-base"
        />

        <DayFields startsOn={startsOn} setStartsOn={set("startsOn")} endsOn={endsOn} setEndsOn={set("endsOn")} season={season} />

        {special && status !== "draft" ? (
          <p data-status={status} className="font-semibold">
            {STATUS_TEXT[status]}
          </p>
        ) : (
          <fieldset data-status={status}>
            <legend className={labelClass}>Who can see it</legend>
            {[
              { value: false, label: "Hidden" },
              { value: true, label: "Live" },
            ].map((o) => (
              <label key={o.label} className={choice}>
                <input type="radio" name="live" checked={live === o.value} onChange={() => set("live")(o.value)} className="size-6" />
                {o.label}
              </label>
            ))}
          </fieldset>
        )}

        <details>
          <summary className={`flex min-h-11 cursor-pointer items-center rounded-lg font-semibold underline ${focusRing}`}>
            More options
          </summary>
          <div className="mt-2 space-y-3">
            {counter ? (
              // A counter pays once, so how often it counts is not asked.
              <>
                <input type="hidden" name="capCount" value="1" />
                <input type="hidden" name="capPeriod" value="season" />
              </>
            ) : (
              <CapFields
                id="special"
                capCount={capCount}
                setCapCount={set("capCount")}
                capPeriod={capPeriod}
                setCapPeriod={set("capPeriod")}
              />
            )}
            {canWeigh && (
              <div>
                <label htmlFor="weight-loss" className={labelClass}>
                  Pounds to lose, if PAX can track their weight
                </label>
                <input
                  id="weight-loss"
                  name="weightLoss"
                  inputMode="numeric"
                  aria-describedby="weight-loss-note"
                  value={weightLoss}
                  onChange={(e) => set("weightLoss")(e.target.value)}
                  className={`mt-1 ${field}`}
                />
                <p id="weight-loss-note" className="mt-1 text-sm text-ink-muted">
                  Leave empty for no weight tracking. A PAX who loses this much gets the points without tapping, once. Mark done
                  still works. Organizer pages never show the weights. This cannot change once a PAX has entered one.
                </p>
              </div>
            )}
            <label htmlFor="rule-from" className={labelClass}>
              Points count from
            </label>
            <input
              id="rule-from"
              name="effectiveFrom"
              type="date"
              value={from}
              onChange={(e) => set("from")(e.target.value)}
              className={field}
            />
            <p className="text-sm text-ink-muted">
              {logged
                ? `PAX have logged this one, so the earliest start is tomorrow, ${longDay(tomorrow)}.`
                : "No one has logged this one, so it can start on any day of the season, even a day that has passed."}{" "}
              A day logged late earns the price in force on that day.
            </p>
            <label className={choice}>
              <input
                type="checkbox"
                name="noteRequired"
                checked={noteRequired}
                onChange={(e) => set("noteRequired")(e.target.checked)}
                className="size-6"
              />
              PAX must add a short note
            </label>
            {special && (
              <>
                <p className="text-sm">
                  <span className="font-semibold">Which AOs: </span>
                  {AO_TEXT[special.aoKind ?? "none"]}
                </p>
                <div>
                  <h2 className="text-base">Points history</h2>
                  {special.rules.length > 0 ? (
                    <ul className="text-sm text-ink-muted">
                      {special.rules.map((r) => (
                        <li key={r.version}>
                          {pointsText(r.points)}, {lowerFirst(countText({ ...r, kind: special.kind, unit: special.unit }))}, from{" "}
                          {longDay(r.effectiveFrom)}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-ink-muted">No points set yet.</p>
                  )}
                </div>
                <StatusButton id={special.id} retired={status === "retired"} />
              </>
            )}
          </div>
        </details>
      </OrgForm>
    </div>
  );
}

function TargetField({ id, value, set, unit }: { id: string; value: string; set: (v: string) => void; unit: string }) {
  return (
    <>
      <label htmlFor={`${id}-target`} className={labelClass}>
        Target{unit.trim() ? ` in ${unit.trim()}` : ""}, a whole number
      </label>
      <input
        id={`${id}-target`}
        name="target"
        inputMode="numeric"
        value={value}
        onChange={(e) => set(e.target.value)}
        className={field}
      />
    </>
  );
}

function UnitField({ id, value, set }: { id: string; value: string; set: (v: string) => void }) {
  return (
    <>
      <label htmlFor={`${id}-unit`} className={labelClass}>
        Counted in (a word like miles or merkins)
      </label>
      <input id={`${id}-unit`} name="unit" value={value} onChange={(e) => set(e.target.value)} className={field} />
    </>
  );
}

/** One tap, or add up to a target. Two radio buttons, each a full 44 px row. */
function KindField({ id, value, set }: { id: string; value: Kind; set: (v: Kind) => void }) {
  const options: { value: Kind; label: string }[] = [
    { value: "claim", label: "One tap" },
    { value: "counter", label: "Add up to a target" },
  ];
  return (
    <fieldset>
      <legend className={labelClass}>How PAX log it</legend>
      {options.map((o) => (
        <label key={o.value} className={choice}>
          <input
            type="radio"
            id={`${id}-kind-${o.value}`}
            name="kind"
            value={o.value}
            checked={value === o.value}
            onChange={() => set(o.value)}
            className="size-6"
          />
          {o.label}
        </label>
      ))}
    </fieldset>
  );
}

/** Empty means the whole season. */
function DayFields({
  startsOn,
  setStartsOn,
  endsOn,
  setEndsOn,
  season,
}: {
  startsOn: string;
  setStartsOn: (v: string) => void;
  endsOn: string;
  setEndsOn: (v: string) => void;
  season: SeasonInfo;
}) {
  const boxes = [
    { name: "startsOn", label: "Opens", value: startsOn, set: setStartsOn },
    { name: "endsOn", label: "Closes", value: endsOn, set: setEndsOn },
  ];
  return (
    <div>
      <div className="flex flex-wrap gap-3">
        {boxes.map((b) => (
          <div key={b.name} className="min-w-36 flex-1">
            <label htmlFor={b.name} className={labelClass}>
              {b.label}
            </label>
            <input
              id={b.name}
              name={b.name}
              type="date"
              min={season.startsOn}
              max={season.endsOn}
              aria-describedby="days-note"
              value={b.value}
              onChange={(e) => b.set(e.target.value)}
              className={`mt-1 ${field}`}
            />
          </div>
        ))}
      </div>
      <p id="days-note" className="mt-1 text-sm text-ink-muted">
        Leave empty for the whole season, {longDay(season.startsOn)} to {longDay(season.endsOn)}.
      </p>
    </div>
  );
}
