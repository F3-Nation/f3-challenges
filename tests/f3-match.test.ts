import { describe, expect, it } from "vitest";
import { likelyLinks, nameKeys, sureLinks, typedPax } from "@/app/lib/f3-match";
import type { F3Attendance } from "@/app/lib/f3-nation";

const REGION = "F3 Trailhead";
const p = (id: string, name = id) => ({ id, name });
const a = (userId: number, f3Name: string) => ({ userId, f3Name });
const there = (f3Name: string): F3Attendance => ({ userId: 1, isPlanned: false, attendanceType: "pax", user: { id: 1, f3Name } });

describe("names as they are compared", () => {
  it.each([
    ["Rocket - Trailhead F3", "rocket"],
    ["Rocket (F3Trailhead)", "rocket"],
    ["Fake Name (Rocket)", "rocket"],
    ["Yo-Yo", "yoyo"],
    ["Peña", "peña"],
  ])("%s is known as %s", (name, key) => expect([...nameKeys(name, REGION)]).toContain(key));

  it("gives FNG no key, and never the region's own name", () => {
    expect([...nameKeys("FNG", REGION), ...nameKeys("(Trailhead)", REGION)]).toEqual([]);
  });
});

describe("links nobody has to confirm", () => {
  const sure = (roster: { id: string; name: string }[], people: { userId: number; f3Name: string }[], linked: number[] = [], open = roster.map((r) => r.id)) =>
    sureLinks(roster, new Set(open), people, new Set(linked), REGION);

  it("links the one PAX and the one account that share a name", () => {
    expect(sure([p("rocket", "Rocket"), p("dune", "Dune")], [a(1, "ROCKET (Trailhead)"), a(2, "Harbor")])).toEqual([{ paxId: "rocket", userId: 1 }]);
  });

  it("links nobody when a second account has the name, even one already linked", () => {
    const two = [a(1, "Rocket"), a(2, "Rocket")];
    expect(sure([p("rocket")], two)).toEqual([]);
    expect(sure([p("rocket")], two, [2])).toEqual([]);
  });

  it("links nobody when two PAX could be the account", () => {
    expect(sure([p("a", "Yo-Yo"), p("b", "YoYo")], [a(1, "Yo Yo")])).toEqual([]);
    expect(sure([p("rocket"), p("dune")], [a(1, "Rocket (Dune)")])).toEqual([]);
  });

  it("leaves alone a PAX who is not open to linking, and an account already linked", () => {
    expect(sure([p("rocket")], [a(1, "Rocket")], [], [])).toEqual([]);
    expect(sure([p("rocket")], [a(1, "Rocket")], [1])).toEqual([]);
  });
});

describe("names typed on a backblast", () => {
  const typed = (names: string[], rows: F3Attendance[] = []) => typedPax([p("rocket"), p("dune")], { typedPax: names }, rows, REGION).map((x) => x.id);

  it("finds a PAX by their whole name only", () => {
    expect(typed(["Harbor", " rocket "])).toEqual(["rocket"]);
    expect(typed(["Rocket Man", "Rockt"])).toEqual([]);
  });

  it("leaves out a name that someone recorded there has: that is who was there", () => {
    expect(typed(["Rocket", "Dune"], [there("Rocket (F3 Elsewhere)")])).toEqual(["dune"]);
  });
});

describe("a likely link", () => {
  const at = (...w: number[]) => new Set(w);
  it("suggests the PAX typed wherever an account was", () => {
    expect(likelyLinks(new Map([[9, at(1, 2, 3)]]), new Map([["dune", at(1, 2, 3)], ["rocket", at(1, 7, 8)]]))).toEqual(new Map([[9, { paxId: "dune", shared: 3 }]]));
  });
  it.each([
    ["too few workouts", [[9, at(1, 2)]], [["dune", at(1, 2)]]],
    ["the PAX was often there without the account", [[9, at(1, 2, 3)]], [["dune", at(1, 2, 3, 4)]]],
    ["two PAX fit", [[9, at(1, 2, 3)]], [["dune", at(1, 2, 3)], ["rocket", at(1, 2, 3)]]],
    ["two accounts fit", [[8, at(1, 2, 3)], [9, at(1, 2, 3)]], [["dune", at(1, 2, 3)]]],
  ] as [string, [number, Set<number>][], [string, Set<number>][]][])("suggests nobody when %s", (_, accounts, names) => {
    expect(likelyLinks(new Map(accounts), new Map(names)).size).toBe(0);
  });
});
