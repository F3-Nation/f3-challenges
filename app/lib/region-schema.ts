import { z } from "zod";
import { DEFAULT_COPY, flatCopy } from "./site-copy";

// The three files a region supplies (docs: region/ in the repo is the example).
// Server code and scripts import this. Nothing in the browser should, so zod
// stays out of the page bundle. Every object is strict: a typo is an error, not
// a value that is quietly ignored. Raise `version` only when files already
// written would be wrong for the new code.

const REQUIRED = "is required";

/** A real calendar date written YYYY-MM-DD. */
export function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const date = z.string({ error: REQUIRED }).refine(isDate, "must be a real date written YYYY-MM-DD, such as 2027-01-01");

const line = (max: number) =>
  z
    .string({ error: REQUIRED })
    .trim()
    .min(1, "must not be empty")
    .max(max, `must be at most ${max} characters`)
    .refine((s) => !/\p{Cc}/u.test(s), "must be one line")
    .refine((s) => !/<[a-z/!]/i.test(s), "must be plain text, with no HTML");

const timezone = z.string({ error: REQUIRED }).refine((tz) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, "must be an IANA time zone, such as America/Chicago");

const slug = z
  .string({ error: REQUIRED })
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be lowercase letters, digits and single dashes, such as pre-party");

const count = (min: number, max: number) =>
  z.number({ error: "must be a whole number" }).int("must be a whole number").min(min, `must be at least ${min}`).max(max, `must be at most ${max}`);

const example = z.literal(true, "must be true, or leave the key out").optional();

// ---------------------------------------------------------------- region.json

const Copy = z
  .record(z.string(), z.record(z.string(), line(240)))
  .refine((copy) => {
    const known = flatCopy(DEFAULT_COPY);
    return [...flatCopy(copy)].every(([name]) => known.has(name));
  }, "names a string the app does not have. Use the names in app/lib/site-copy.ts, such as home.headline");

export const RegionFile = z.strictObject({
  version: z.literal(1, "must be 1"),
  example,
  region: line(60),
  challenge: line(60),
  shortName: line(30),
  title: line(80),
  appName: line(60),
  description: line(240),
  timezone,
  logging: z.strictObject({
    mode: z.enum(["app", "form"], "must be app or form"),
    formUrl: z
      .url({ protocol: /^https$/, error: "must be a link that starts with https://" })
      .max(500)
      .nullable(),
  }),
  f3: z
    .strictObject({
      regionOrgId: count(1, 99999999),
      client: z.string({ error: REQUIRED }).regex(/^[a-z0-9-]+$/, "must be lowercase letters, digits and dashes"),
      blackOpsNames: z.array(line(40)),
      outpostNames: z.array(line(40)),
    })
    .nullable(),
  slackChannel: z
    .string({ error: REQUIRED })
    .regex(/^#[a-z0-9][a-z0-9_-]{0,79}$/, "must be # and a Slack channel name, such as #winter_grind, or null")
    .nullable(),
  prize: line(80).nullable(),
  logo: z.strictObject({
    viewBox: z.string({ error: REQUIRED }).regex(/^(-?\d+(\.\d+)? ){3}-?\d+(\.\d+)?$/, "must be four numbers, such as 0 0 100 100"),
    withWing: z.strictObject({
      viewBox: z.string({ error: REQUIRED }).regex(/^(-?\d+(\.\d+)? ){3}-?\d+(\.\d+)?$/, "must be four numbers, such as 0 0 100 100"),
      x: z.number({ error: REQUIRED }),
      y: z.number({ error: REQUIRED }),
      scale: z.number({ error: REQUIRED }).positive("must be more than 0"),
    }),
  }),
  opening: z.strictObject({ width: count(1, 8000), height: count(1, 8000) }),
  copy: Copy.optional(),
});
export type RegionFile = z.infer<typeof RegionFile>;

// ---------------------------------------------------------- stack.tfvars.json

const domain = z
  .string({ error: REQUIRED })
  .regex(/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/, "must be a domain name in lowercase, such as challenges.example.com");

export const StackFile = z
  .strictObject({
    name: z.string({ error: REQUIRED }).regex(/^[a-z][a-z0-9-]{1,18}[a-z0-9]$/, "must be 3 to 20 lowercase letters, digits and dashes, starting with a letter and not ending with a dash"),
    env: z.enum(["staging", "prod"], "must be staging or prod"),
    production: z.boolean({ error: "must be true or false" }),
    account_id: z.string({ error: REQUIRED }).regex(/^\d{12}$/, "must be the 12-digit AWS account number"),
    domain,
    zone_name: domain,
    redirect_domains: z.array(domain),
    attendance_source: z.enum(["bigquery", "api", ""], 'must be "bigquery", "api" or "" (none)'),
    send_email: z.boolean({ error: "must be true or false" }),
    budget: z
      .strictObject({
        name: line(60),
        limit: z.string({ error: REQUIRED }).regex(/^\d+(\.\d+)?$/, "must be dollars as text, such as 20"),
      })
      .nullable(),
    disposable: z.boolean({ error: "must be true or false" }),
    // Here and not in region.json, which is built into the public JavaScript.
    sheet_id: z.string().regex(/^[A-Za-z0-9_-]{20,100}$/, "must be the long id in the Google Sheet's address, between /d/ and /edit").optional(),
  })
  .refine((s) => s.domain === s.zone_name || s.domain.endsWith(`.${s.zone_name}`), {
    path: ["domain"],
    error: "must be the zone name or a name under it",
  })
  .refine((s) => !s.sheet_id || (s.production && s.send_email && s.attendance_source === "bigquery"), {
    path: ["sheet_id"],
    error: 'needs production true, send_email true and attendance_source "bigquery", which loads the Google key',
  });
export type StackFile = z.infer<typeof StackFile>;

// ---------------------------------------------------------------- season.json

const Period = z.enum(["week", "month", "season"], "must be week, month or season");

const Rule = z.strictObject({
  points: count(0, 1000),
  capCount: count(1, 1000).default(1),
  capPeriod: z.enum(["day", "week", "month", "season"], "must be day, week, month or season"),
  perAo: z.boolean({ error: "must be true or false" }).default(false),
  seasonCap: count(1, 1000).nullable().default(null),
  target: count(1, 1000000).nullable().default(null),
});

/** What an automatic award looks for. See checkSeason for the rules a field alone cannot show. */
const Award = z.strictObject({
  label: line(40),
  kind: z.enum(["days", "aos", "count"], "must be days, aos or count"),
  period: Period,
  weekdays: z.array(count(0, 6)).min(1, "must name at least one day, 0 for Sunday to 6 for Saturday").optional(),
  need: count(1, 1000).optional(),
  line: slug.optional(),
  replaces: slug.optional(),
});
export type Award = z.infer<typeof Award>;

const Line = z.strictObject({
  slug,
  name: line(60),
  hint: z.string().max(240, "must be at most 240 characters").refine((s) => !/\p{Cc}/u.test(s), "must be one line").default(""),
  section: z.enum(["core", "special"], "must be core or special").default("special"),
  kind: z.enum(["claim", "counter", "award"], "must be claim, counter or award").default("claim"),
  status: z.enum(["draft", "published"], "must be draft or published").default("published"),
  aoKind: z.enum(["any_post", "outpost"], "must be any_post or outpost").nullable().default(null),
  isPost: z.boolean({ error: "must be true or false" }).default(false),
  noteRequired: z.boolean({ error: "must be true or false" }).default(false),
  unit: line(30).nullable().default(null),
  startsOn: date.nullable().default(null),
  endsOn: date.nullable().default(null),
  rule: Rule.nullable().default(null),
  award: Award.optional(),
});
export type SeasonLine = z.infer<typeof Line>;

export const SeasonFile = z.strictObject({
  version: z.literal(1, "must be 1"),
  example,
  season: z.strictObject({
    id: z.string({ error: REQUIRED }).regex(/^[a-z0-9][a-z0-9-]{0,30}$/, "must be lowercase letters, digits and dashes, such as 2027"),
    name: line(60),
    startsOn: date,
    endsOn: date,
    timezone,
    graceDays: count(0, 60),
    isPublic: z.boolean({ error: "must be true or false" }),
    tiers: z
      .array(z.strictObject({ name: line(20), points: count(1, 100000) }))
      .length(3, "must be exactly three tiers, because the logo's wing has three bars"),
  }),
  rulesFrom: date,
  lines: z.array(Line).min(1, "must hold at least one line"),
});
export type SeasonFile = z.infer<typeof SeasonFile>;

// ------------------------------------------------------------------- messages

/** One line per problem: the file, the path, and what to do. */
export function explain(file: string, error: z.ZodError): string[] {
  return error.issues.map((i) => {
    const where = i.path.length ? i.path.join(".") : "(the whole file)";
    if (i.code === "unrecognized_keys") return `${file}: ${where}: unknown key ${i.keys.map((k) => `"${k}"`).join(", ")}. Fix the spelling or remove it.`;
    if (i.code === "invalid_type" && i.message.startsWith("Invalid input")) return `${file}: ${where}: ${REQUIRED} or has the wrong type`;
    return `${file}: ${where}: ${i.message}`;
  });
}

/** Parses a file's text. Returns the value or every problem found. */
export function parseFile<T>(schema: z.ZodType<T>, file: string, text: string): { ok: true; value: T } | { ok: false; errors: string[] } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`${file}: not valid JSON (${(e as Error).message}). Fix the file and run the check again.`] };
  }
  const r = schema.safeParse(json);
  return r.success ? { ok: true, value: r.data } : { ok: false, errors: explain(file, r.error) };
}

// ---------------------------------------------------------------- checkSeason

/**
 * What one field cannot show: real dates in order, unique slugs and names, a
 * published line with a rule, a unit and target only on a counter, and the
 * award rules. Returns every problem, or an empty list.
 */
export function checkSeason(file: SeasonFile, name = "season.json"): string[] {
  const errors: string[] = [];
  const bad = (path: string, why: string) => errors.push(`${name}: ${path}: ${why}`);
  const { season } = file;

  if (season.startsOn > season.endsOn) bad("season.endsOn", "must not be before season.startsOn");
  if (file.rulesFrom < season.startsOn || file.rulesFrom > season.endsOn) bad("rulesFrom", "must be a day inside the season");
  const tiers = season.tiers;
  if (new Set(tiers.map((t) => t.name.toLowerCase())).size !== tiers.length) bad("season.tiers", "tier names must differ");
  tiers.forEach((t, i) => {
    if (i > 0 && t.points <= tiers[i - 1].points) bad(`season.tiers.${i}.points`, "must be more than the tier before it, so the bars fill in order");
  });

  const slugs = new Map<string, number>();
  const names = new Map<string, number>();
  file.lines.forEach((l, i) => {
    const at = `lines.${i}`;
    if (slugs.has(l.slug)) bad(`${at}.slug`, `"${l.slug}" is used again (also lines.${slugs.get(l.slug)}). Every line needs its own slug.`);
    slugs.set(l.slug, i);
    const key = l.name.trim().toLowerCase();
    if (names.has(key)) bad(`${at}.name`, `"${l.name}" is used again (also lines.${names.get(key)}). Every line needs its own name.`);
    names.set(key, i);

    if (l.status === "published" && !l.rule) bad(`${at}.rule`, `"${l.slug}" is published, so it needs a rule. Add one or set status to draft.`);
    if (l.kind === "counter") {
      if (!l.unit) bad(`${at}.unit`, `"${l.slug}" is a counter, so it needs a unit such as miles.`);
      if (l.rule && l.rule.target === null) bad(`${at}.rule.target`, `"${l.slug}" is a counter, so its rule needs a target.`);
    } else {
      if (l.unit !== null) bad(`${at}.unit`, `only a counter has a unit. Remove it from "${l.slug}" or make it a counter.`);
      if (l.rule && l.rule.target !== null) bad(`${at}.rule.target`, `only a counter has a target. Remove it from "${l.slug}" or make it a counter.`);
    }
    if ((l.startsOn === null) !== (l.endsOn === null)) bad(`${at}.startsOn`, "give both startsOn and endsOn, or neither");
    if (l.startsOn && l.endsOn) {
      if (l.startsOn > l.endsOn) bad(`${at}.endsOn`, "must not be before startsOn");
      if (l.startsOn < season.startsOn || l.endsOn > season.endsOn) bad(`${at}.startsOn`, "the line's own dates must sit inside the season");
    }
    if (l.award && l.kind !== "award") bad(`${at}.award`, `only a line with kind "award" has an award. Set kind to "award" on "${l.slug}" or remove award.`);
  });

  const bySlug = new Map(file.lines.map((l) => [l.slug, l]));
  const awardLines = file.lines.filter((l) => l.award);
  for (const l of awardLines) {
    const a = l.award!;
    const at = `lines.${file.lines.indexOf(l)}.award`;
    if (!l.rule) bad(`${at}`, `"${l.slug}" pays an award, so it needs a rule with the points.`);
    if (a.kind === "days") {
      const days = a.weekdays ?? [0, 1, 2, 3, 4, 5, 6];
      if (new Set(days).size !== days.length) bad(`${at}.weekdays`, "lists a day twice");
      if (a.need === undefined) bad(`${at}.need`, "a days award needs the number of different days");
      else if (a.need > days.length) bad(`${at}.need`, `is ${a.need}, but only ${days.length} day(s) count. Lower need or add days.`);
      if (a.line !== undefined) bad(`${at}.line`, "belongs to a count award. Remove it.");
    } else if (a.kind === "aos") {
      if (a.period === "week") bad(`${at}.period`, 'an AO award cannot use "week". Use month or season.');
      for (const k of ["weekdays", "need", "line"] as const) if (a[k] !== undefined) bad(`${at}.${k}`, "an AO award does not use it. Remove it.");
    } else {
      if (a.need === undefined) bad(`${at}.need`, "a count award needs how many credits");
      if (a.weekdays !== undefined) bad(`${at}.weekdays`, "belongs to a days award. Remove it.");
      const target = a.line === undefined ? undefined : bySlug.get(a.line);
      if (a.line === undefined) bad(`${at}.line`, "a count award needs the slug of the line it counts");
      else if (!target) bad(`${at}.line`, `"${a.line}" is not a line in this file`);
      else if (target.kind === "counter") bad(`${at}.line`, `"${a.line}" is a counter, which already pays at its own target. Count a claim line.`);
      else if (target.kind === "award") bad(`${at}.line`, `"${a.line}" is an award. Count a claim line.`);
    }
    if (a.replaces !== undefined) {
      const other = bySlug.get(a.replaces);
      if (a.replaces === l.slug) bad(`${at}.replaces`, "an award cannot replace itself");
      else if (!other?.award) bad(`${at}.replaces`, `"${a.replaces}" is not an award line with an award object`);
      else {
        const once = (x: SeasonLine) => x.rule?.capCount === 1 && x.rule.capPeriod === "season";
        if (!once(l) || !once(other)) bad(`${at}.replaces`, `both awards must pay once a season (capCount 1, capPeriod "season"), so "${l.slug}" and "${a.replaces}" need that rule`);
        if (other.award.replaces !== undefined) bad(`${at}.replaces`, `"${a.replaces}" replaces another award already, and an award that replaces one cannot itself be replaced`);
      }
    }
  }
  return errors;
}
