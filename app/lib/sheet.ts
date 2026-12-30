import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { activity, ao, heartbeat, ledgerEntry, pax, season, user } from "@/db/schema";
import { lastLoggableDay, localToday } from "./dates";
import { send as sendEmail } from "./email";
import { TOKEN_URL, tokenRequest } from "./google-auth";
import { region } from "./region";
import { tabId } from "./sheet-url";

// The region's Google Sheet: a read-only copy of the ledger, one tab per PAX and
// a Standings tab. The database is the truth and nothing is ever read back into
// it. PAX can comment, and new comments go to every organizer by email. Anyone
// with the link can read the Sheet, so a note never goes in it.

const SCOPE = "https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.readonly";
const WAIT_MS = 20_000;
const COLUMNS = 6;
const MIN_ROWS = 1000;
/** Heartbeat rows: what the last write held, and the newest comment already sent. */
const COPY_JOB = "sheet";
const COMMENTS_JOB = "sheet-comments";

const ENTERED_BY = { pax: "in the app", organizer: "by an organizer", f3nation: "from the backblast", form: "from the form", evaluator: "automatic" };

export type Cell = string | number;
export type Tab = { id: number; title: string; rows: Cell[][] };

const Account = z.object({ client_email: z.string(), private_key: z.string() });
const Meta = z.object({ sheets: z.array(z.object({ properties: z.object({ sheetId: z.number().default(0), title: z.string() }) })) });
export type Existing = { id: number; title: string };
const Person = z.object({ displayName: z.string().optional() }).optional();
const Comments = z.object({
  nextPageToken: z.string().optional(),
  comments: z
    .array(
      z.object({
        id: z.string(),
        createdTime: z.string(),
        content: z.string().default(""),
        author: Person,
        quotedFileContent: z.object({ value: z.string().optional() }).optional(),
        replies: z.array(z.object({ createdTime: z.string(), content: z.string().default(""), author: Person })).default([]),
      }),
    )
    .default([]),
});

export type Google = (what: string, url: string, body?: unknown) => Promise<unknown>;

/** Calls Google as the service account. One retry after a 429 or a 5xx. No message holds the key or a row. */
export function google(account: string, send: typeof fetch = fetch, retryAfterMs = 2_000): Google {
  let token: Promise<string> | undefined;
  async function call(what: string, url: string, init: RequestInit): Promise<unknown> {
    const once = () => send(url, { ...init, signal: AbortSignal.timeout(WAIT_MS), cache: "no-store" });
    let res = await once();
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, retryAfterMs));
      res = await once();
    }
    if (!res.ok) throw new Error(`${what} answered ${res.status}`);
    return res.json();
  }
  async function signIn(): Promise<string> {
    let body: URLSearchParams;
    try {
      body = tokenRequest(Account.parse(JSON.parse(account)), SCOPE);
    } catch {
      // The error's own message could echo the key.
      throw new Error("GOOGLE_SA_JSON is not a service account key");
    }
    return z.object({ access_token: z.string() }).parse(await call("Google sign-in", TOKEN_URL, { method: "POST", body })).access_token;
  }
  return async (what, url, body) => {
    token ??= signIn();
    const headers = { Authorization: `Bearer ${await token}`, "Content-Type": "application/json" };
    return call(what, url, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) });
  };
}

/** The public season the Sheet shows: the first that can still be logged, even before it opens, else the last one. Never the pilot. */
export async function sheetSeason(db: Db, now = new Date()) {
  const seasons = await db.select().from(season).where(eq(season.isPublic, true)).orderBy(asc(season.startsOn));
  return seasons.find((s) => lastLoggableDay(s) >= localToday(s.timezone, now)) ?? seasons.at(-1);
}

/** Every tab as it should be. Entries are in the order they were written, so a row never moves away from its comment. */
export async function buildTabs(db: Db, s: typeof season.$inferSelect): Promise<Tab[]> {
  const people = await db.select({ id: pax.id, name: pax.name }).from(pax).where(eq(pax.status, "active")).orderBy(asc(sql`lower(${pax.name})`));
  const entries = await db
    .select({
      paxId: ledgerEntry.paxId,
      kind: ledgerEntry.kind,
      source: ledgerEntry.source,
      day: ledgerEntry.activityDate,
      quantity: ledgerEntry.quantity,
      points: ledgerEntry.points,
      at: ledgerEntry.createdAt,
      what: activity.name,
      unit: activity.unit,
      ao: ao.name,
    })
    .from(ledgerEntry)
    .innerJoin(pax, eq(pax.id, ledgerEntry.paxId))
    .leftJoin(activity, eq(activity.id, ledgerEntry.activityId))
    .leftJoin(ao, eq(ao.id, ledgerEntry.aoId))
    .where(and(eq(ledgerEntry.seasonId, s.id), eq(pax.status, "active")))
    // An award shares its cause's time and comes just after it (ledger.ts, newestFirst).
    .orderBy(asc(ledgerEntry.createdAt), sql`${ledgerEntry.source} = 'evaluator' asc`, asc(ledgerEntry.id));

  const clock = new Intl.DateTimeFormat("en-US", { timeZone: s.timezone, dateStyle: "short", timeStyle: "short" });
  const mine = new Map<string, typeof entries>(people.map((p) => [p.id, []]));
  for (const e of entries) mine.get(e.paxId)?.push(e);
  const total = (id: string) => mine.get(id)!.reduce((n, e) => n + e.points, 0);
  const about = (first: Cell[], header: string[]): Cell[][] => [
    first,
    [`${s.name}. A copy of the app, updated about every 15 minutes.`],
    ["Something wrong? Add a comment on the row and organizers get an email. Your notes are not shown here."],
    header,
  ];

  const standings = people.map((p) => ({ name: p.name, points: total(p.id) })).sort((a, b) => b.points - a.points);
  const tier = (points: number) => s.tiers.filter((t) => points >= t.points).sort((a, b) => b.points - a.points)[0]?.name ?? "";
  return [
    { id: tabId("standings"), title: "Standings", rows: [...about(["Standings"], ["PAX", "Points", "Tier"]), ...standings.map((r) => [r.name, r.points, tier(r.points)])] },
    ...people.map((p) => ({
      id: tabId(p.id),
      title: p.name,
      rows: [
        ...about([p.name, "", "", "Total", total(p.id)], ["Date", "What", "AO", "Amount", "Points", "Entered"]),
        ...mine.get(p.id)!.map((e): Cell[] => {
          const name = e.what ?? "Correction";
          return [
            e.day,
            e.kind === "void" ? `Undone: ${name}` : name,
            e.ao ?? "",
            e.unit ? `${e.quantity} ${e.unit}` : "",
            e.points,
            `${clock.format(e.at)}, ${ENTERED_BY[e.source]}`,
          ];
        }),
      ],
    })),
  ];
}

const cell = (v: Cell) => ({ userEnteredValue: typeof v === "number" ? { numberValue: v } : { stringValue: v } });

/** Google refuses some characters in a tab's name, and two tabs with one name whatever the case. */
function titles(tabs: Tab[], foreign: string[]): Tab[] {
  const used = new Set(foreign.map((t) => t.toLowerCase()));
  return tabs.map((t) => {
    const base = t.title.replace(/[[\]*?:/\\]/g, " ").trim().slice(0, 90) || "PAX";
    let title = base;
    for (let n = 2; used.has(title.toLowerCase()); n++) title = `${base} (${n})`;
    used.add(title.toLowerCase());
    return { ...t, title };
  });
}

/**
 * The one request that makes the Sheet match `tabs`. Google applies all of it or
 * none. `gone` are tabs of PAX who are no longer active. Any other tab that is
 * not ours is left alone.
 */
export function sheetRequests(existing: Existing[], tabs: Tab[], gone: number[]): object[] {
  const have = new Map(existing.map((e) => [e.id, e.title]));
  const ours = new Set([...tabs.map((t) => t.id), ...gone]);
  const wanted = titles(tabs, existing.filter((e) => !ours.has(e.id)).map((e) => e.title));
  const renamed = wanted.filter((t) => have.has(t.id) && have.get(t.id) !== t.title);
  const rename = (sheetId: number, title: string) => ({ updateSheetProperties: { properties: { sheetId, title }, fields: "title" } });
  return [
    ...gone.filter((id) => have.has(id)).map((sheetId) => ({ deleteSheet: { sheetId } })),
    // Through a spare name first, so two PAX can trade names.
    ...renamed.map((t) => rename(t.id, `renaming ${t.id}`)),
    ...renamed.map((t) => rename(t.id, t.title)),
    ...wanted.flatMap((t) => {
      const gridProperties = { rowCount: Math.max(MIN_ROWS, t.rows.length + 100), columnCount: COLUMNS, frozenRowCount: 4 };
      return [
        have.has(t.id)
          ? { updateSheetProperties: { properties: { sheetId: t.id, gridProperties }, fields: "gridProperties(rowCount,columnCount,frozenRowCount)" } }
          : { addSheet: { properties: { sheetId: t.id, title: t.title, gridProperties } } },
        // Cells past the last row are cleared. Text stays text: a name that starts with = is never a formula.
        { updateCells: { range: { sheetId: t.id }, fields: "userEnteredValue", rows: t.rows.map((r) => ({ values: r.map(cell) })) } },
      ];
    }),
  ];
}

const marker = async (db: Db, job: string) => (await db.select().from(heartbeat).where(eq(heartbeat.job, job)))[0]?.detail ?? null;
const mark = (db: Db, job: string, detail: string) =>
  db.insert(heartbeat).values({ job, detail }).onConflictDoUpdate({ target: heartbeat.job, set: { at: sql`now()`, detail } });

/** Writes the Sheet when anything changed, and once a day regardless, which puts back an edit made by hand. */
export async function copyToSheet(db: Db, call: Google, sheetId: string, now = new Date()) {
  const s = await sheetSeason(db, now);
  if (!s) return { tabs: 0, wrote: false };
  const tabs = await buildTabs(db, s);
  const gone = (await db.select({ id: pax.id }).from(pax).where(sql`${pax.status} <> 'active'`)).map((p) => tabId(p.id));
  const print = createHash("sha256").update(JSON.stringify([sheetId, localToday(s.timezone, now), tabs, gone.sort()])).digest("hex");
  if ((await marker(db, COPY_JOB)) === print) return { tabs: tabs.length, wrote: false };

  const api = `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}`;
  const meta = Meta.parse(await call("Google Sheets", `${api}?fields=sheets.properties(sheetId,title)`));
  const existing = meta.sheets.map(({ properties: p }) => ({ id: p.sheetId, title: p.title }));
  await call("Google Sheets", `${api}:batchUpdate`, { requests: sheetRequests(existing, tabs, gone) });
  await mark(db, COPY_JOB, print);
  return { tabs: tabs.length, wrote: true };
}

/** Emails every organizer the comments and replies that came since the last one sent. Marked only after the email is accepted. */
export async function sendComments(db: Db, call: Google, sheetId: string, email: typeof sendEmail = sendEmail) {
  const since = await marker(db, COMMENTS_JOB);
  const found: { at: string; who: string; text: string; on?: string; link: string }[] = [];
  let page: string | undefined;
  do {
    const q = new URLSearchParams({
      pageSize: "100",
      fields: "nextPageToken,comments(id,createdTime,content,author(displayName),quotedFileContent(value),replies(createdTime,content,author(displayName)))",
      ...(since ? { startModifiedTime: since } : {}),
      ...(page ? { pageToken: page } : {}),
    });
    const answer = Comments.parse(await call("Google Drive", `https://www.googleapis.com/drive/v3/files/${sheetId}/comments?${q}`));
    for (const c of answer.comments) {
      const link = `https://docs.google.com/spreadsheets/d/${sheetId}/edit?disco=${encodeURIComponent(c.id)}`;
      for (const x of [c, ...c.replies])
        // Resolving a comment adds a reply with no text.
        if (x.content.trim() && (!since || Date.parse(x.createdTime) > Date.parse(since)))
          found.push({ at: x.createdTime, who: x.author?.displayName ?? "Someone", text: x.content.trim().slice(0, 2000), on: c.quotedFileContent?.value?.slice(0, 200), link });
    }
    page = answer.nextPageToken;
  } while (page);
  if (!found.length) return { comments: 0 };

  const to = (await db.select({ email: user.email }).from(user)).map((u) => u.email);
  if (!to.length) throw new Error("There is no organizer to send Sheet comments to");
  found.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  await email(
    to,
    `${region.shortName}: ${found.length} new ${found.length === 1 ? "comment" : "comments"} on the Google Sheet`,
    `${found.map((f) => `${f.who} wrote:\n${f.text}\n${f.on ? `On: ${f.on}\n` : ""}${f.link}`).join("\n\n")}\n\nReply on the Sheet. To change points, use the organizer pages: an edit on the Sheet is overwritten.`,
    AbortSignal.timeout(10_000),
  );
  await mark(db, COMMENTS_JOB, found.at(-1)!.at);
  return { comments: found.length };
}
