import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OpeningSoon } from "@/app/opening-soon";
import { DEFAULT_COPY, readCopy } from "@/app/lib/site-copy";

const file = (over: object) => JSON.stringify({ version: 1, ...over });

describe("the text in the code", () => {
  // Written out again on purpose: a changed default must be changed here too.
  it("is what the site says when nothing is published", () => {
    expect(DEFAULT_COPY).toEqual({
      version: 1,
      home: {
        group: "F3 Muletown",
        headline: "Opens January 1",
        details: "Runs through March 31, 2027. Logging opens here on day one, with a personal link from an organizer.",
        footnote: "The 2026 challenge has ended. Watch Slack for the 2027 scorecard.",
      },
      log: {
        beforeOpening: "Come back then and tap once to log your post.",
        moreWays: "More ways to earn",
        moreWaysList: "Serve, FNG, downrange and more",
        goals: "Season goals",
      },
      me: {
        awards: "Awards on the way",
        restDays: "Rest days show here too. Tap a day you worked out to log it.",
        allPosted: "Every day this past week has a post. Nice work.",
        goal: "Your goal",
        openPoints: "Points still open",
        reminder: "Add a daily reminder to your calendar",
        history: "Your history",
        historyEmpty: "Nothing logged yet.",
      },
      scorecard: {
        intro: "Points for each line. Your own totals are on your page.",
        core: "Every day lines",
        specials: "Specials",
        podium: "Podium levels",
      },
    });
  });
});

describe("readCopy", () => {
  it("keeps the default for a string the file leaves out", () => {
    expect(readCopy(file({ home: { headline: "Open now" } }))).toEqual({
      ...DEFAULT_COPY,
      home: { ...DEFAULT_COPY.home, headline: "Open now" },
    });
  });

  it("accepts a file published before a name was removed", () => {
    expect(readCopy(file({ log: { otherLines: "Also log", goals: "Goals" } })).log).toEqual({ ...DEFAULT_COPY.log, goals: "Goals" });
  });

  it("ignores names this build does not know, so a newer file still works", () => {
    expect(readCopy(file({ id: "from-a-cms", faq: { title: "Later" }, home: { later: "x" } }))).toEqual(DEFAULT_COPY);
  });

  it.each([
    ["broken JSON", "{", "not valid JSON"],
    ["an empty file", "", "not valid JSON"],
    ["an array", "[]", "file: "],
    ["no version", "{}", "version: must be 1"],
    ["another version", '{"version":2}', "version: must be 1"],
    ["an empty string", file({ home: { headline: "  " } }), "home.headline: must not be empty"],
    ["a string that is too long", file({ home: { headline: "x".repeat(61) } }), "home.headline: must be at most 60"],
    ["HTML", file({ home: { details: "Hi <b>there</b>" } }), "home.details: must be plain text"],
    ["a line break", file({ me: { goal: "a\nb" } }), "me.goal: must be one line"],
    ["a number", file({ me: { goal: 5 } }), "me.goal: "],
  ])("refuses the whole file for %s", (_, json, message) => {
    expect(() => readCopy(json)).toThrow(message);
  });

  it("allows an ordinary less-than sign, which React escapes", () => {
    const { home } = readCopy(file({ home: { details: "Under < 5 points & rising" } }));
    expect(renderToStaticMarkup(createElement(OpeningSoon, { copy: home }))).toContain("Under &lt; 5 points &amp; rising");
  });
});
