import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { audienceOf, choices, choose } from "@/app/lib/flag-rules";
import { proxy } from "@/proxy";

const F = "flag-check";

describe("audienceOf", () => {
  it.each([
    [undefined, null],
    ["none", null],
    ["other flag-checker", null],
    [F, "everyone"],
    [` other:organizers  ${F} `, "everyone"],
    [`${F}:organizers`, ["organizers"]],
    [`${F}:organizers,pax-1`, ["organizers", "pax-1"]],
    [`${F}:`, []], // a slip of the hand reaches nobody
  ])("reads %j as %j", (setting, who) => expect(audienceOf(F, setting)).toEqual(who));
});

describe("choose", () => {
  it("turns a flag on, off and back to the setting", () => {
    expect(choose(undefined, [F])).toBe(F);
    expect(choose(F, [`-${F}`])).toBe(`-${F}`);
    expect(choose(F, ["none"])).toBe("");
  });
  it("keeps nothing it does not know", () => {
    expect(choose("made-up.toString", ["made-up", "constructor", "<b>"])).toBe("");
    expect(choices("-constructor.__proto__").size).toBe(0);
  });
});

describe("?flag= in an address", () => {
  const open = (path: string, init?: { method: string }) => proxy(new NextRequest(new URL(path, "https://app.test"), init));

  it("sets the cookie and opens the same page, keeping other parameters", () => {
    const res = open(`/board?a=1&flag=${F}`);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://app.test/board?a=1");
    expect(res.cookies.get("ic_flags")).toMatchObject({ value: F, httpOnly: true, sameSite: "lax", path: "/" });
  });
  it("never sends anyone to another site", () => {
    const req = new NextRequest(`https://app.test//evil.test/x?flag=${F}`);
    expect(proxy(req).headers.get("location")).toBe("https://app.test/evil.test/x");
  });
  it("leaves a form post alone", () => {
    const res = open(`/log?flag=${F}`, { method: "POST" });
    expect(res.headers.get("location")).toBeNull();
    expect(res.cookies.get("ic_flags")).toBeUndefined();
  });
});
