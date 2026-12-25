import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { localToday } from "@/app/lib/dates";
import { linkMessage } from "@/app/lib/link-message";
import { region } from "@/app/lib/region";
import type { F3Api, F3Attendance } from "@/app/lib/f3-nation";
import { nameNote, readRoster, regionPax, rosterCsv } from "@/app/lib/roster-f3";
import { getDb } from "@/db/client";
import { pax, paxToken } from "@/db/schema";
import { databaseUrl } from "@/db/url";
import { fixtureState, serveFakeF3, type FakeAttendance } from "./helpers/fake-f3";

const row = (userId: number, f3Name: string | null, attendanceType = "pax", isPlanned = false) =>
  ({ userId, isPlanned, attendanceType, user: { id: userId, f3Name } }) as F3Attendance;
const event = (id: number, day: string) => ({ id, orgId: 1, aoName: "Fake AO", day, paxCount: 1, seriesException: null, isActive: true });
const api = (days: [string, F3Attendance[]][]): F3Api => ({
  events: () => Promise.resolve(days.map(([day], i) => event(i, day))),
  attendance: (id) => Promise.resolve(days[id][1]),
});
const RANGE = { from: "2033-01-01", to: "2033-03-31" };

describe("regionPax", () => {
  it("counts workouts, not rows, and uses the newest name", async () => {
    const list = await regionPax(
      api([
        ["2033-02-03", [row(1, "Fake New Name"), row(1, "Fake New Name", "q"), row(2, "Fake Once")]],
        ["2033-02-01", [row(1, "Fake Old Name"), row(3, "Fake Planner", "pax", true)]],
        ["2033-02-02", [row(3, "Fake Planner"), row(4, "Fake, Quoted")]],
        ["2033-02-04", [row(4, null)]],
      ]),
      RANGE,
      2,
    );
    expect(list).toEqual([
      { userId: 1, name: "Fake New Name", posts: 2, lastPost: "2033-02-03" },
      { userId: 4, name: "Fake, Quoted", posts: 2, lastPost: "2033-02-04" },
    ].sort((a, b) => a.name.localeCompare(b.name)));
    expect(readRoster(rosterCsv(list))).toEqual(list.map(({ userId, name }, i) => ({ row: i + 2, userId, name })));
  });
});

it.each([
  ["Fake Alpha", ""],
  ["Fake O\u2019Alpha", ""], // the apostrophe an iPhone types
  ["", "no name"],
  ["Fake (Visitor)", "unusual characters"],
  ["Fake Name That Runs Quite Long", "long"],
  ["x".repeat(61), "longer than 60 characters"],
])("notes %j as %j", (name, note) => expect(nameNote(name)).toBe(note));

describe("readRoster", () => {
  it("takes a file a spreadsheet saved, with columns moved and spaces added", () => {
    expect(readRoster("﻿Name,Posts,F3_User_ID\r\n  Fake   Alpha ,3,7\r\n")).toEqual([{ row: 2, userId: 7, name: "Fake Alpha" }]);
  });
  it.each(["=Fake Sum", "+Fake", "-Fake", "@Fake", "'=Fake", "Fake = Alpha", "Fake \u00c9cho"])(
    "keeps the name %j, and no cell can run as a formula", (name) => {
      const csv = rosterCsv([{ userId: 1, name, posts: 2, lastPost: "2033-02-01" }]);
      expect(csv.startsWith("\uFEFF")).toBe(true);
      expect(csv).not.toMatch(/"[=+@-]/);
      expect(readRoster(csv)).toEqual([{ row: 2, userId: 1, name }]);
    });
  it("skips rows that were cleared, and still names the row a person sees", () => {
    expect(readRoster("f3_user_id,name\n,\n\n4,Fake Alpha\n")).toEqual([{ row: 4, userId: 4, name: "Fake Alpha" }]);
    expect(() => readRoster("f3_user_id,name\n,\n5,Fake \uFFFDcho\n")).toThrow("Row 3: the name has a damaged character.");
  });
  it("names every bad row at once, without showing a PAX name", () => {
    let message = "";
    try {
      readRoster(["f3_user_id,name", "1,Fake Alpha", "1,Fake Bravo", "2,fake alpha", "x,Fake Echo", "3,"].join("\n"));
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message.split("\n")).toEqual([
      "Row 3: that F3 user id is in the file twice.",
      "Row 4: that name is in the file twice.",
      "Row 5: the F3 user id is not a whole number.",
      "Row 6: there is no name.",
    ]);
  });
  it("refuses a file with nobody in it, or without its columns", () => {
    expect(() => readRoster("f3_user_id,name\n")).toThrow("The file has no PAX in it.");
    expect(() => readRoster("name\nFake Alpha\n")).toThrow("f3_user_id, name");
  });
});

it("names the region's Slack channel in the message, and says nothing about one when there is none", () => {
  const link = "https://app.test/p/fake";
  expect(region.slackChannel).toMatch(/^#/);
  expect(linkMessage(link)).toBe(`${linkMessage(link, null)} Join ${region.slackChannel} in Slack for challenge news.`);
  expect(linkMessage(link, null)).toMatch(/open it again in Safari or Chrome\.$/);
});

describe("scripts/roster.ts", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "roster-"));
  const file = path.join(dir, "roster.csv");
  writeFileSync(file, "f3_user_id,name\n1,Fake Alpha\n");
  const run = (args: string[], env: Record<string, string> = {}) =>
    new Promise<string>((done) => {
      execFile("npx", ["tsx", "scripts/roster.ts", ...args], { env: { ...process.env, DATABASE_URL: databaseUrl(), ...env } }, (_, out, err) => done(out + err));
    });

  it("refuses an empty database address, a file in the repo, a plain http site and a messages file that is there", async () => {
    const messages = path.join(dir, "none.txt");
    expect(await run(["add", file, messages, "https://app.test"], { DATABASE_URL: "" })).toContain("DATABASE_URL is empty");
    expect(await run(["add", "package.json", messages, "https://app.test"])).toContain("inside this repo");
    expect(await run(["add", file, messages, "http://app.test"])).toContain("https://");
    expect(await run(["add", file, file, "https://app.test"])).toContain("already there");
  }, 30_000);

  it("never reads the real F3 Nation, or writes to another machine's database, with the example region", async () => {
    const real = { F3_NATION_API_KEY: "fake-key", F3_NATION_API_URL: "", ATTENDANCE_SOURCE: "" };
    expect(await run(["list", path.join(dir, "real.csv")], real)).toContain("needs the region's own files");
    const elsewhere = { DATABASE_URL: "postgresql://nobody@db.example.com/none" };
    expect(await run(["add", file, path.join(dir, "elsewhere.txt"), "https://app.test"], elsewhere)).toContain("needs the region's own files");
  }, 30_000);

  it("lists from F3 Nation into a private file, adds from it with a message each, and skips them the next time", async () => {
    const state = fixtureState(localToday(region.timezone));
    // Everyone at the newest workout was at the one before it too, under ids no other test uses.
    const [a, b] = state.events.filter((e) => e.isActive && e.seriesException !== "closed").slice(-2);
    const people = [881001, 881002].map((userId) => ({ userId, isPlanned: false, attendanceType: "pax", user: { id: userId, f3Name: `Fake Roster ${userId}` } }));
    state.attendance = Object.fromEntries(state.events.map((e) => [e.id, [] as FakeAttendance[]]));
    for (const e of [a, b]) state.attendance[e.id] = people.map((p, i) => ({ ...p, id: i + 1, eventInstanceId: e.id }));
    const fake = await serveFakeF3(state);
    const db = getDb();
    const ids = [881001, 881002];
    try {
      const list = path.join(dir, "list.csv");
      const listed = await run(["list", list], { F3_NATION_API_KEY: "fake-key", F3_NATION_API_URL: fake.url, ATTENDANCE_SOURCE: "" });
      expect(listed).toContain("2 PAX with 2 or more posts");
      expect(listed).not.toContain("Fake Roster");
      expect(statSync(list).mode & 0o777).toBe(0o600);

      const messages = path.join(dir, "messages.txt");
      const added = await run(["add", list, messages, "https://app.test"]);
      expect(added).toContain("Added 2. Skipped 0.");
      expect(added).toContain("Database: localhost/");
      expect(added).not.toMatch(/Fake Roster|\/p\//);
      const text = readFileSync(messages, "utf8");
      expect(text.match(/https:\/\/app\.test\/p\//g)).toHaveLength(2);
      expect(text).toContain(`Join ${region.slackChannel} in Slack for challenge news.`);
      expect(statSync(messages).mode & 0o777).toBe(0o600);
      expect(await db.$count(pax, inArray(pax.f3UserId, ids))).toBe(2);

      expect(await run(["add", list, path.join(dir, "again.txt"), "https://app.test"])).toContain("Added 0. Skipped 2.");
    } finally {
      await fake.close();
      for (const { id } of await db.select({ id: pax.id }).from(pax).where(inArray(pax.f3UserId, ids))) {
        await db.delete(paxToken).where(eq(paxToken.paxId, id));
        await db.delete(pax).where(eq(pax.id, id));
      }
    }
  }, 60_000);
});
