import { inArray } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, describe, expect, it } from "vitest";
import { FrontPage } from "@/app/front-page";
import { localToday } from "@/app/lib/dates";
import { frontPageOf } from "@/app/lib/front-page";
import { fallbackForm } from "@/app/lib/launch";
import { seasonForPax } from "@/app/lib/season";
import { OpeningSoon } from "@/app/opening-soon";
import { DEFAULT_COPY } from "@/app/lib/site-copy";
import { getDb } from "@/db/client";
import { season } from "@/db/schema";
import { readSeasonFile } from "@/db/season-file";

const { season: SEASON } = readSeasonFile("tests/fixtures/season.json");
const at = (iso: string, s = SEASON) => frontPageOf(s, localToday(s.timezone, new Date(iso)));
const words = (iso: string, formUrl: string | null = null) => {
  const page = at(iso);
  if (page.kind === "opening") throw new Error("expected the front page");
  return renderToStaticMarkup(createElement(FrontPage, { page, formUrl })).replace(/<!-- -->/g, "");
};

describe("frontPageOf, on Central time", () => {
  it("is the opening page until midnight on the first day", () => {
    expect(at("2027-01-01T05:59:00Z")).toEqual({ kind: "opening" });
    expect(at("2027-01-01T06:00:00Z")).toEqual({
      kind: "open",
      name: "Test Season 2027",
      startsOn: "2027-01-01",
      endsOn: "2027-03-31",
      lastDay: "2027-04-06",
    });
  });

  it.each([
    ["2027-04-01T17:00:00Z", "closing"],
    ["2027-04-06T17:00:00Z", "closing"],
    ["2027-04-07T17:00:00Z", "ended"],
  ])("at %s it is %s", (iso, kind) => {
    expect(at(iso).kind).toBe(kind);
  });

  it("is the opening page for a pilot and with no season", () => {
    expect(at("2027-01-05T17:00:00Z", { ...SEASON, isPublic: false })).toEqual({ kind: "opening" });
    expect(frontPageOf(undefined, "")).toEqual({ kind: "opening" });
  });
});

describe("a season loaded early", () => {
  // Years before every other test file's seasons, and removed again, so no other
  // file's clock finds them.
  const db = getDb();
  const rows = ["1990", "1991"].map((year) => ({
    id: `front-${year}`,
    name: `Front ${year}`,
    startsOn: `${year}-01-01`,
    endsOn: `${year}-03-31`,
    tiers: [],
  }));
  afterAll(async () => {
    await db.delete(season).where(inArray(season.id, rows.map((r) => r.id)));
  });

  it("does not hide the one that has ended", async () => {
    await db.insert(season).values(rows);
    const now = new Date("1990-04-07T17:00:00Z");
    const s = await seasonForPax(db, now);
    expect(frontPageOf(s, localToday(s!.timezone, now))).toMatchObject({ kind: "ended", name: "Front 1990" });
  });
});

describe("the words", () => {
  it("says how to get in while the season is open", () => {
    const html = words("2027-01-01T06:00:00Z");
    expect(html).toContain(">Test Season 2027</h1>");
    expect(html).toContain("January 1 to March 31");
    expect(html).toContain("PAX: open your personal link to log.");
    expect(html).toContain("Lost it? Ask an organizer for a new one.");
    expect(html).not.toContain("The season is over.");
    expect(html).not.toContain("Log here for now");
  });

  it("names the last day to log in the grace days", () => {
    expect(words("2027-04-01T17:00:00Z")).toContain("The season is over. The last day to log is April 6.");
  });

  it("says when it has ended", () => {
    const html = words("2027-04-07T17:00:00Z");
    expect(html).toContain("Test Season 2027 has ended.");
    expect(html).toContain("It ran January 1 to March 31.");
    expect(html).toContain("PAX: your personal link still opens your page.");
  });

  it("adds the backup form to both pages when there is one to use", () => {
    const link = 'href="https://example.com/form"';
    expect(words("2027-01-01T06:00:00Z", "https://example.com/form")).toContain(link);
    const opening = createElement(OpeningSoon, { copy: DEFAULT_COPY.home, formUrl: "https://example.com/form" });
    expect(renderToStaticMarkup(opening)).toContain(link);
  });
});

describe("fallbackForm", () => {
  it("gives the address only in form mode", () => {
    expect(fallbackForm("app", "https://example.com/form")).toBeNull();
    expect(fallbackForm("form", undefined)).toBeNull();
    expect(fallbackForm("form", "")).toBeNull();
    expect(fallbackForm("form", "https://example.com/form")).toBe("https://example.com/form");
  });
});
