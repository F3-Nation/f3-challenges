import { describe, expect, it } from "vitest";
import { aroundYou, gapOf, namesOf } from "@/app/lib/around-you";
import type { BoardRow } from "@/app/lib/board";

const NEXT = "9 to Silver";
const WHO = ["Alpha", "Bravo", "Charlie", "Delta", "Echo"];

/** A board as getBoard returns it, from totals given best first. The viewer is `id` of the one named. */
function board(...totals: number[]): BoardRow[] {
  return totals.map((points, i) => ({
    paxId: `p${i}`,
    name: `Fake ${WHO[i]}`,
    points,
    tier: null,
    rank: totals.indexOf(points) + 1,
  }));
}

const results: unknown[] = [];
function around(rows: BoardRow[], viewer: number) {
  const out = aroundYou(rows, `p${viewer}`, NEXT);
  results.push(out);
  return out;
}

describe("aroundYou", () => {
  it("says how far out front the first PAX is", () => {
    expect(around(board(60, 55, 40), 0)).toEqual({
      kind: "placed",
      above: null,
      you: { rank: 1, points: 60, line: "Out front by 5" },
      below: { rank: 2, points: 55, names: "Fake Bravo", gap: "5 back", paxId: "p1" },
    });
  });

  it("names who shares first", () => {
    expect(around(board(60, 60, 40), 0)).toMatchObject({
      above: null,
      you: { rank: 1, line: "Tied for first with Fake Bravo" },
      below: { rank: 3, names: "Fake Charlie", gap: "20 back" },
    });
  });

  it("says who you are tied with in the middle, with the PAX next up and next back", () => {
    expect(around(board(70, 65, 50, 50, 41), 2)).toEqual({
      kind: "placed",
      above: { rank: 2, points: 65, names: "Fake Bravo", gap: "15 ahead", paxId: "p1" },
      you: { rank: 3, points: 50, line: "Tied with Fake Delta" },
      below: { rank: 5, points: 41, names: "Fake Echo", gap: "9 back", paxId: "p4" },
    });
  });

  it("puts three tied above on one row with no link", () => {
    expect(around(board(60, 60, 60, 50), 3)).toMatchObject({
      above: { rank: 1, points: 60, names: "Fake Alpha and 2 others", gap: "10 ahead", paxId: null },
      you: { rank: 4, line: NEXT },
      below: null,
    });
  });

  it("gives the only PAX with points the way to the next tier and no other row", () => {
    expect(around(board(41), 0)).toEqual({
      kind: "placed",
      above: null,
      you: { rank: 1, points: 41, line: NEXT },
      below: null,
    });
  });

  it("shows the PAX above and your own line when nobody is below", () => {
    expect(around(board(60, 41), 1)).toEqual({
      kind: "placed",
      above: { rank: 1, points: 60, names: "Fake Alpha", gap: "19 ahead", paxId: "p0" },
      you: { rank: 2, points: 41, line: NEXT },
      below: null,
    });
  });

  // getBoard leaves off 0 points and totals a correction took below 0, so neither has a row.
  it("has no place for a viewer with no row, on 0 points or below", () => {
    expect(around(board(60, 41), 9)).toEqual({ kind: "none" });
    expect(around([], 9)).toEqual({ kind: "none" });
  });

  it("names one, two, or one and the rest", () => {
    const g = board(3, 3, 3, 3);
    expect(namesOf(g.slice(0, 1))).toBe("Fake Alpha");
    expect(namesOf(g.slice(0, 2))).toBe("Fake Alpha and Fake Bravo");
    expect(namesOf(g)).toBe("Fake Alpha and 3 others");
  });

  it("never calls anyone last, chased or behind you by", () => {
    expect(results.length).toBeGreaterThan(6);
    expect(JSON.stringify(results).toLowerCase()).not.toMatch(/last|behind you by|chas/);
  });
});

it("says how far another total is from yours", () => {
  expect([gapOf(7, 5), gapOf(5, 7), gapOf(5, 5)]).toEqual(["2 ahead", "2 back", "Tied with you"]);
});
