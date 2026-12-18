import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forOrganizer, importForm, parseCsv } from "@/app/lib/form-import";
import { getDb } from "@/db/client";
import { activity, activityRule, ao, ledgerEntry, pax, season } from "@/db/schema";

const run = promisify(execFile);
const db = getDb();

describe("parseCsv", () => {
  it("reads quoted commas, doubled quotes and line breaks inside a field", () => {
    const text = 'name,note\n"Fake, Alpha","said ""hi""\nand left"\nFake Bravo,plain\n';
    expect(parseCsv(text)).toEqual([
      ["name", "note"],
      ["Fake, Alpha", 'said "hi"\nand left'],
      ["Fake Bravo", "plain"],
    ]);
  });

  it("handles Windows line endings, a leading byte order mark, no final newline and blank lines", () => {
    expect(parseCsv("﻿a,b\r\n1,2\r\n\r\n3,4")).toEqual([
      ["a", "b"],
      ["1", "2"],
      ["3", "4"],
    ]);
  });

  it("keeps an empty last field and an empty quoted field", () => {
    expect(parseCsv('a,b,c\n1,"",\n')).toEqual([
      ["a", "b", "c"],
      ["1", "", ""],
    ]);
  });
});

// A season far from every other test file's, so none of them sees these rows.
const tag = randomUUID().slice(0, 8);
const SEASON = `IF${tag}`;
const DAY = "2012-02-10";
const ACT = `Post ${tag}`;
const ALPHA = `Fake Alpha ${tag}`;
const BRAVO = `Fake Bravo ${tag}`;
const NOTE_ACT = `Noted ${tag}`;

const HEADER = "Timestamp,PAX name,Activity,AO,Activity date,Note";
const csv = (...rows: string[]) => [HEADER, ...rows].join("\n") + "\n";
const countFor = async (paxId: string) => (await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, paxId))).length;

beforeAll(async () => {
  await db.insert(season).values({ id: SEASON, name: "Form test", startsOn: "2012-02-01", endsOn: "2012-02-28", tiers: [], isPublic: false });
  await db.insert(pax).values([
    { id: `a-${tag}`, name: ALPHA },
    { id: `b-${tag}`, name: BRAVO },
  ]);
  await db.insert(ao).values({ id: `ao-${tag}`, name: `Fake AO ${tag}` });
  for (const [id, name, aoKind, noteRequired] of [
    [`act-${tag}`, ACT, "any_post", false],
    [`note-${tag}`, NOTE_ACT, null, true],
  ] as const) {
    await db.insert(activity).values({ id, seasonId: SEASON, slug: id, name, section: "special", kind: "claim", aoKind, noteRequired, updatedBy: "test" });
    await db.insert(activityRule).values({ id: `r-${id}`, activityId: id, version: 1, points: 1, capPeriod: "day", effectiveFrom: "2012-02-01", createdBy: "test" });
    await db.update(activity).set({ status: "published" }).where(eq(activity.id, id));
  }
});

describe("importForm", () => {
  it("credits matched rows as form rows, and prints the rest instead of guessing", async () => {
    const file = csv(
      `2012-02-10 06:15:00,${ALPHA},${ACT},Fake AO ${tag},${DAY},`,
      // Quoted commas, a doubled quote and a line break in the note.
      `2012-02-10 07:00:00,"${BRAVO}",${NOTE_ACT},,2/10/2012,"Q'd, then ""cooled down""\nwith the group"`,
      `2012-02-10 07:30:00,Fake Nobody ${tag},${ACT},Fake AO ${tag},${DAY},`,
      // Only an exact name matches: a different letter case is not the same PAX.
      `2012-02-10 07:45:00,${ALPHA.toLowerCase()},${ACT},Fake AO ${tag},${DAY},`,
      `2012-02-10 08:00:00,${ALPHA},${ACT},Fake AO ${tag},not a date,`,
      `2012-02-10 08:10:00,${ALPHA},No such activity,Fake AO ${tag},${DAY},`,
      `2012-02-10 08:20:00,${BRAVO},${ACT},Nowhere,${DAY},`,
    );
    const result = await importForm(db, file);
    expect(result.credited).toBe(2);
    expect(result.repeated).toBe(0);
    expect(result.unmatched.map((u) => [u.line, u.reason])).toEqual([
      [4, "No PAX has exactly that name."],
      [5, "No PAX has exactly that name."],
      [6, "The date is not one this importer reads."],
      [7, "No activity with that name in that season."],
      [8, "No AO with that name."],
    ]);

    const [a] = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, `a-${tag}`));
    expect(a).toMatchObject({ source: "form", kind: "credit", activityDate: DAY, points: 1, actor: "system:import-form", aoId: `ao-${tag}` });
    const [b] = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, `b-${tag}`));
    expect(b.activityDate).toBe(DAY);
    expect(b.note).toBe("Q'd, then \"cooled down\"\nwith the group");
  });

  it("adds nothing when the same file is read again", async () => {
    const file = csv(`2012-02-11 06:00:00,${ALPHA},${ACT},Fake AO ${tag},2012-02-11,`);
    const before = await countFor(`a-${tag}`);
    const first = await importForm(db, file);
    expect(first).toMatchObject({ credited: 1, repeated: 0, unmatched: [] });
    const second = await importForm(db, file);
    expect(second).toMatchObject({ credited: 0, repeated: 1, unmatched: [] });
    expect(await countFor(`a-${tag}`)).toBe(before + 1);
  });

  it("says what is wrong with a row the ledger refuses, in words for an organizer, and writes nothing for it", async () => {
    const before = await countFor(`a-${tag}`);
    const file = csv(
      `2012-02-12 06:00:00,${ALPHA},${NOTE_ACT},,2012-02-12,`,
      // Inside the season, but after "now" below.
      `2012-02-12 06:05:00,${ALPHA},${ACT},Fake AO ${tag},2012-02-20,`,
      `2012-02-12 06:10:00,${ALPHA},${ACT},,2012-02-12,`,
      `2012-02-12 06:15:00,${ALPHA},${ACT},Fake AO ${tag},2012-02-12,`,
      // The same PAX, activity and day again, sent a minute later.
      `2012-02-12 06:16:00,${ALPHA},${ACT},Fake AO ${tag},2012-02-12,`,
    );
    const now = new Date("2012-02-15T18:00:00Z");
    const result = await importForm(db, file, now);
    expect(result).toMatchObject({ credited: 1, repeated: 0 });
    expect(result.unmatched).toEqual([
      { line: 2, name: ALPHA, reason: `${NOTE_ACT} needs a note, and the row has none.` },
      { line: 3, name: ALPHA, reason: "The date 2012-02-20 is in the future." },
      { line: 4, name: ALPHA, reason: `No AO given, and ${ACT} needs one.` },
      { line: 6, name: ALPHA, reason: `Already credited: this PAX has ${ACT} on 2012-02-12 as many times as it counts.` },
    ]);
    expect(await countFor(`a-${tag}`)).toBe(before + 1);

    const again = await importForm(db, file, now);
    expect(again).toMatchObject({ credited: 0, repeated: 1 });
    expect(again.unmatched.map((u) => u.line)).toEqual([2, 3, 4, 6]);
    expect(await countFor(`a-${tag}`)).toBe(before + 1);
  });

  it("words the ledger's other refusals for an organizer, and passes on one it does not know", () => {
    const row = { date: "2012-02-12", ao: "Fake Hill" };
    const post = { name: "Post at an AO", aoKind: "any_post" as const };
    const outpost = { name: "Outpost", aoKind: "outpost" as const };
    expect(forOrganizer("Use the Outpost button for Outpost, and only for Outpost.", row, post)).toBe(
      "Fake Hill is an Outpost, and Post at an AO is not for Outposts.",
    );
    expect(forOrganizer("Use the Outpost button for Outpost, and only for Outpost.", row, outpost)).toBe(
      "Fake Hill is not an Outpost, and Outpost is only for Outposts.",
    );
    expect(forOrganizer("Limit reached: 3 this season.", row, post)).toBe(
      "Already credited: this PAX has Post at an AO 3 times, its limit for the season.",
    );
    expect(forOrganizer("That date is outside this challenge.", row, post)).toBe(
      "The date 2012-02-12 is outside the dates of Post at an AO.",
    );
    expect(forOrganizer("Something new.", row, post)).toBe("The ledger refused it: Something new.");
  });

  it("stops on a file without the columns it needs, and writes nothing", async () => {
    const before = await countFor(`a-${tag}`);
    await expect(importForm(db, "Timestamp,Who\n1,2\n")).rejects.toThrow(/needs these columns: pax name, activity, activity date/);
    await expect(importForm(db, "")).rejects.toThrow("The file is empty.");
    expect(await countFor(`a-${tag}`)).toBe(before);
  });
});

describe("npm run import:form", () => {
  const outside = realpathSync(mkdtempSync(path.join(tmpdir(), "ironclad-form-")));
  afterAll(() => rmSync(outside, { recursive: true, force: true }));

  async function script(...args: string[]) {
    try {
      const { stdout } = await run("node_modules/.bin/tsx", ["scripts/import-form.ts", ...args], { env: process.env });
      return { code: 0, out: stdout.trim() };
    } catch (e) {
      const err = e as { code: number; stdout: string; stderr: string };
      return { code: err.code, out: `${err.stdout}${err.stderr}`.trim() };
    }
  }

  it("refuses a file inside the repo, so a roster cannot be committed by accident", async () => {
    const inside = path.join(process.cwd(), `form-${tag}.csv`);
    writeFileSync(inside, csv());
    try {
      const result = await script(inside);
      expect(result.code).toBe(1);
      expect(result.out).toMatch(/^That file is inside this repo\. Move it somewhere outside/);
    } finally {
      rmSync(inside, { force: true });
    }
  });

  it("refuses a missing file, and no path or two paths", async () => {
    expect((await script(path.join(outside, "missing.csv"))).out).toMatch(/^There is no file at /);
    expect((await script()).out).toMatch(/^Give exactly one CSV path\. Usage: npm run import:form/);
    expect((await script("a.csv", "b.csv")).out).toMatch(/^Give exactly one CSV path/);
  });

  it("reads a file outside the repo into the local database, and a second run adds nothing", async () => {
    const file = path.join(outside, "rows.csv");
    writeFileSync(file, csv(`2012-02-13 06:00:00,${BRAVO},${ACT},Fake AO ${tag},2012-02-13,`, `x,Fake Nobody ${tag},${ACT},,2012-02-13,`));
    const first = await script(file);
    expect(first.code).toBe(0);
    expect(first.out).toContain("Credited 1. Already there 0. Not imported 1.");
    expect(first.out).toContain(`line 3 (Fake Nobody ${tag}): No PAX has exactly that name.`);
    const second = await script(file);
    expect(second.out).toContain("Credited 0. Already there 1. Not imported 1.");
  });
});
