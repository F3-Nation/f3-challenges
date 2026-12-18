import { createHash } from "node:crypto";
import { z } from "zod";
import type { Db } from "@/db/client";
import { activity, ao, pax, season } from "@/db/schema";
import { isRealDate } from "./dates";
import { credit } from "./ledger";

/**
 * Reads CSV text into rows of fields. A field may be quoted, and then it may
 * hold commas, doubled quotes ("") and line breaks. Blank lines are dropped.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const source = text.replace(/^﻿/, "");
  const endRow = () => {
    row.push(field);
    field = "";
    if (row.some((f) => f.trim() !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (quoted) {
      if (c !== '"') {
        field += c;
      } else if (source[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
      }
    } else if (c === '"' && field === "") {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && source[i + 1] === "\n") i++;
      endRow();
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length) endRow();
  return rows;
}

// A form's header can be worded a few ways. The first matching column wins.
const COLUMNS = {
  timestamp: ["timestamp"],
  name: ["pax name", "pax", "f3 name", "name"],
  activity: ["activity"],
  ao: ["ao"],
  date: ["activity date", "date"],
  note: ["note", "notes"],
} as const;
type Column = keyof typeof COLUMNS;
const REQUIRED: Column[] = ["name", "activity", "date"];

function columnIndexes(header: string[]): Record<Column, number> {
  const norm = header.map((h) => h.trim().toLowerCase().replace(/\s+/g, " "));
  const found = {} as Record<Column, number>;
  for (const key of Object.keys(COLUMNS) as Column[])
    found[key] = norm.findIndex((h) => (COLUMNS[key] as readonly string[]).includes(h));
  const missing = REQUIRED.filter((k) => found[k] < 0);
  if (missing.length) throw new Error(`The first row needs these columns: ${missing.join(", ")}.`);
  return found;
}

/** 2027-01-05, or the 1/5/2027 a Google Sheet exports. Anything else is refused. */
function normalizeDay(raw: string): string | null {
  const text = raw.trim();
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  const day = us ? `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}` : text;
  return isRealDate(day) ? day : null;
}

const Row = z.object({
  name: z.string().trim().min(1, "No name."),
  activity: z.string().trim().min(1, "No activity."),
  ao: z.string().trim(),
  date: z.string().transform((v, ctx) => {
    const day = normalizeDay(v);
    if (!day) ctx.addIssue({ code: "custom", message: "The date is not one this importer reads." });
    return day ?? "";
  }),
  note: z.string().trim().max(500, "The note is over 500 characters."),
});

export type Unmatched = { line: number; name: string; reason: string };
export type FormImportResult = { credited: number; repeated: number; unmatched: Unmatched[] };

type Activity = Pick<typeof activity.$inferSelect, "name" | "aoKind">;

/**
 * The ledger's reasons are worded for a PAX at the log button ("Pick a date.").
 * An organizer reading a terminal needs to know what is wrong with the row.
 */
export function forOrganizer(reason: string, row: { date: string; ao: string }, act: Activity): string {
  const limit = /^Limit reached: (\d+) this season\.$/.exec(reason);
  if (limit) return `Already credited: this PAX has ${act.name} ${limit[1]} times, its limit for the season.`;
  const said: Record<string, string> = {
    "Not open yet.": `${act.name} is not published.`,
    "Log an amount for this one.": `${act.name} is logged as an amount. Add it on the organizer pages.`,
    "Pick a date.": `The date ${row.date} is in the future.`,
    "That date is outside this challenge.": `The date ${row.date} is outside the dates of ${act.name}.`,
    "Add a short note.": `${act.name} needs a note, and the row has none.`,
    "Pick an AO.": `No AO given, and ${act.name} needs one.`,
    "Use the Outpost button for Outpost, and only for Outpost.":
      act.aoKind === "outpost"
        ? `${row.ao} is not an Outpost, and ${act.name} is only for Outposts.`
        : `${row.ao} is an Outpost, and ${act.name} is not for Outposts.`,
    "This one has no points yet.": `${act.name} has no points on ${row.date}.`,
    "Already logged.": `Already credited: this PAX has ${act.name} on ${row.date} as many times as it counts.`,
  };
  return said[reason] ?? `The ledger refused it: ${reason}`;
}

/** The same row always gives the same id, so a second run adds nothing. */
function requestId(fields: string[]): string {
  return `form-${createHash("sha256").update(JSON.stringify(fields)).digest("hex")}`;
}

/**
 * Credits each form row to its PAX with source "form". A PAX is matched by
 * exact name. Rows that match nothing, or that the ledger refuses, come back in
 * `unmatched` for an organizer to read. Nothing is written for them.
 */
export async function importForm(db: Db, text: string, now = new Date()): Promise<FormImportResult> {
  const [header, ...rows] = parseCsv(text);
  if (!header) throw new Error("The file is empty.");
  const at = columnIndexes(header);

  const people = new Map((await db.select({ id: pax.id, name: pax.name }).from(pax)).map((p) => [p.name, p.id]));
  const aos = new Map((await db.select({ id: ao.id, name: ao.name }).from(ao)).map((a) => [a.name.toLowerCase(), a.id]));
  const seasons = await db.select().from(season);
  const activities = await db.select().from(activity);

  const result: FormImportResult = { credited: 0, repeated: 0, unmatched: [] };
  for (const [i, cells] of rows.entries()) {
    const line = i + 2;
    const cell = (k: Column) => (at[k] >= 0 ? (cells[at[k]] ?? "") : "");
    const skip = (reason: string) => result.unmatched.push({ line, name: cell("name").trim(), reason });

    const parsed = Row.safeParse({
      name: cell("name"),
      activity: cell("activity"),
      ao: cell("ao"),
      date: cell("date"),
      note: cell("note"),
    });
    if (!parsed.success) {
      skip(parsed.error.issues[0].message);
      continue;
    }
    const row = parsed.data;

    const paxId = people.get(row.name);
    if (!paxId) {
      skip("No PAX has exactly that name.");
      continue;
    }
    const s = seasons.find((x) => x.startsOn <= row.date && row.date <= x.endsOn);
    if (!s) {
      skip("No season covers that date.");
      continue;
    }
    const want = row.activity.toLowerCase();
    const act = activities.find((a) => a.seasonId === s.id && (a.name.toLowerCase() === want || a.slug === want));
    if (!act) {
      skip("No activity with that name in that season.");
      continue;
    }
    const aoId = row.ao ? aos.get(row.ao.toLowerCase()) : undefined;
    if (row.ao && act.aoKind && !aoId) {
      skip("No AO with that name.");
      continue;
    }

    const done = await credit(db, {
      paxId,
      activityId: act.id,
      aoId: act.aoKind ? aoId : null,
      day: row.date,
      note: row.note || undefined,
      source: "form",
      actor: "system:import-form",
      requestId: requestId([cell("timestamp"), row.name, row.activity, row.ao, row.date, row.note]),
    }, now);
    if (!done.ok) skip(forOrganizer(done.reason, row, act));
    else if (done.repeated) result.repeated++;
    else result.credited++;
  }
  return result;
}
