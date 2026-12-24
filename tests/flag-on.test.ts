import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flagOn, flagsOn } from "@/app/lib/flags";

const seen = vi.hoisted(() => ({ cookie: "", organizer: false, pax: "", asked: 0 }));
vi.mock("next/headers", () => ({
  cookies: () => Promise.resolve({ get: () => (seen.cookie ? { value: seen.cookie } : undefined) }),
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("@/app/lib/auth", () => ({
  getAuth: () => ({ api: { getSession: () => (seen.asked++, Promise.resolve(seen.organizer ? { user: {} } : null)) } }),
}));
vi.mock("@/app/lib/pax-session", () => ({
  currentPax: () => (seen.asked++, Promise.resolve(seen.pax ? { id: seen.pax } : undefined)),
}));

beforeEach(() => Object.assign(seen, { cookie: "", organizer: false, pax: "", asked: 0 }));
afterEach(() => vi.unstubAllEnvs());

describe("flagOn", () => {
  it.each([
    ["off with no setting", "", {}, false],
    ["on for everyone", "flag-check", {}, true],
    ["organizers only, as a visitor", "flag-check:organizers", {}, false],
    ["organizers only, as a PAX", "flag-check:organizers", { pax: "p1" }, false],
    ["organizers only, as an organizer", "flag-check:organizers", { organizer: true }, true],
    ["one PAX, as that PAX", "flag-check:p1,p2", { pax: "p2" }, true],
    ["one PAX, as another", "flag-check:p1", { pax: "p2" }, false],
    ["one PAX, as an organizer", "flag-check:p1", { organizer: true }, false],
    ["this device turned it on", "", { cookie: "flag-check" }, true],
    ["this device turned it off", "flag-check", { cookie: "-flag-check" }, false],
  ])("%s", async (_what, setting, who, on) => {
    vi.stubEnv("FLAGS", setting);
    Object.assign(seen, who);
    expect(await flagOn("flag-check")).toBe(on);
    expect(await flagsOn()).toEqual(on ? ["flag-check"] : []);
  });

  it("looks nobody up unless a flag is for named people", async () => {
    vi.stubEnv("FLAGS", "flag-check");
    await flagOn("flag-check");
    expect(seen.asked).toBe(0);
  });
});
