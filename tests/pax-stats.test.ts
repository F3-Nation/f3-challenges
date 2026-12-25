import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { aosPosted, FNG_SLUG, Q_SLUG, statsOf, type StatRow } from "@/app/lib/pax-stats";
import { StatsRow } from "@/app/stats-row";

const row = (slug: string, isPost: boolean, aoName: string | null = null): StatRow => ({ slug, isPost, aoName });

describe("statsOf", () => {
  it("counts nothing for no rows", () => {
    expect(statsOf([])).toEqual({ posts: 0, qs: 0, aos: 0, fngs: 0 });
  });

  it("counts an Outpost and a DR as posts, and a DR with no AO adds no AO", () => {
    const rows = [row("outpost", true, "Fake Outpost Ridge"), row("dr", true)];
    expect(statsOf(rows)).toEqual({ posts: 2, qs: 0, aos: 1, fngs: 0 });
  });

  it("counts two posts at one AO as one AO", () => {
    const rows = [row("post", true, "Fake AO North"), row("post", true, "Fake AO North")];
    expect(statsOf(rows)).toMatchObject({ posts: 2, aos: 1 });
  });

  it("counts Qs and FNGs by their lines, and a Black Ops Q is not a Q", () => {
    const rows = [
      row(Q_SLUG, false, "Fake AO North"),
      row("black-ops-q", false, "Fake AO South"),
      row(FNG_SLUG, false),
      row(FNG_SLUG, false),
    ];
    expect(statsOf(rows)).toEqual({ posts: 0, qs: 1, aos: 0, fngs: 2 });
  });
});

describe("aosPosted", () => {
  it("lists each AO posted at once, A to Z, and leaves out rows that are not posts", () => {
    const rows = [
      row("post", true, "Fake AO South"),
      row("post", true, "Fake AO East"),
      row("post", true, "Fake AO South"),
      row(Q_SLUG, false, "Fake AO West"),
      row("dr", true),
    ];
    expect(aosPosted(rows)).toEqual(["Fake AO East", "Fake AO South"]);
  });
});

it("the stats row leaves out Qs and FNGs when the season has no such line, and shows 0 when it has", () => {
  const words = (lines: string[]) =>
    [...renderToStaticMarkup(createElement(StatsRow, { stats: statsOf([]), lines })).matchAll(/muted">(\w+)</g)].map((m) => m[1]);
  expect(words(["post"])).toEqual(["posts", "AOs"]);
  expect(words(["post", Q_SLUG, FNG_SLUG])).toEqual(["posts", "Qs", "AOs", "FNGs"]);
});
