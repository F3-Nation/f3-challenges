import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { F3Api, F3Attendance } from "@/app/lib/f3-nation";
import { nameNote, readRoster, regionPax, rosterCsv } from "@/app/lib/roster-f3";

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
    expect(readRoster(rosterCsv(list))).toEqual(list.map(({ userId, name }) => ({ userId, name })));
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
    expect(readRoster("﻿Name,Posts,F3_User_ID\r\n  Fake   Alpha ,3,7\r\n")).toEqual([{ userId: 7, name: "Fake Alpha" }]);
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

describe("scripts/roster.ts", () => {
  const run = (...args: string[]) => {
    try {
      return execFileSync("npx", ["tsx", "scripts/roster.ts", ...args], { encoding: "utf8", stdio: "pipe" });
    } catch (e) {
      return (e as { stderr: string }).stderr;
    }
  };
  const dir = mkdtempSync(path.join(tmpdir(), "roster-"));
  const file = path.join(dir, "roster.csv");
  writeFileSync(file, "f3_user_id,name\n1,Fake Alpha\n");

  it("refuses a file inside the repo, a plain http site and a messages file that is there", () => {
    expect(run("add", "package.json", path.join(dir, "m.txt"), "https://app.test")).toContain("inside this repo");
    expect(run("add", file, path.join(dir, "m.txt"), "http://app.test")).toContain("https://");
    expect(run("add", file, file, "https://app.test")).toContain("already there");
  });
});
