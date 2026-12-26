import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { region } from "@/app/lib/region";
import * as f3 from "@/app/lib/f3-nation";
import { apiBase, F3Error, f3FromEnv, f3Nation } from "@/app/lib/f3-nation";
import { fakeF3, fixtureState, type FakeState } from "./helpers/fake-f3";

// Never the real API: every call here goes to the fake built from tests/fixtures.
const KEY = "fake-test-key-not-a-real-one";
const FROM = "2033-02-01";
const TO = "2033-02-14";

const api = (fake: ReturnType<typeof fakeF3>, retryAfterMs = 1) =>
  f3Nation({ key: KEY, f3: region.f3!, fetch: fake.fetch, retryAfterMs });

describe("the F3 Nation client", () => {
  it("has no write method: it exports no way to send anything but GET, and sends only GET", async () => {
    const source = readFileSync("app/lib/f3-nation.ts", "utf8");
    expect(source).not.toMatch(/\b(POST|PUT|PATCH|DELETE)\b/);
    expect(source.match(/method:/g)).toEqual(["method:"]);
    expect(source).toMatch(/method: "GET"/);
    // The client offers two reads and nothing else.
    const client = f3Nation({ key: KEY, f3: region.f3!, fetch: fakeF3(fixtureState()).fetch });
    expect(Object.keys(client).sort()).toEqual(["attendance", "events"]);
    expect(Object.keys(f3).sort()).toEqual(["F3Error", "apiBase", "f3FromEnv", "f3Nation"]);

    const fake = fakeF3(fixtureState());
    await api(fake).events(FROM, TO);
    await api(fake).attendance(820001);
    expect(fake.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
  });

  it("asks only for the two allowed paths, with the key, the client name and isPlanned=false", async () => {
    const fake = fakeF3(fixtureState());
    const events = await api(fake).events(FROM, TO);
    expect(events.map((e) => e.id)).toEqual([820001, 820002, 820003, 820004, 820005]);
    await api(fake).attendance(820001);
    const [list, rows] = fake.calls;
    expect(list.url.origin + list.url.pathname).toBe("https://api.f3nation.com/v1/event-instance");
    expect(Object.fromEntries(list.url.searchParams)).toEqual({
      regionOrgId: String(region.f3!.regionOrgId), startDate: FROM, startDateTo: TO, pageSize: "100", pageIndex: "0",
    });
    expect(rows.url.pathname).toBe("/v1/attendance/event-instance/820001");
    expect(rows.url.searchParams.get("isPlanned")).toBe("false");
    for (const c of fake.calls) {
      expect(c.headers.get("authorization")).toBe(`Bearer ${KEY}`);
      expect(c.headers.get("client")).toBe(region.f3!.client);
    }
  });

  it("pages through a long workout list", async () => {
    const state = fixtureState();
    const base = state.events[0];
    state.events = Array.from({ length: 230 }, (_, i) => ({ ...base, id: 900000 + i }));
    const fake = fakeF3(state);
    expect(await api(fake).events(FROM, TO)).toHaveLength(230);
    expect(fake.calls.map((c) => c.url.searchParams.get("pageIndex"))).toEqual(["0", "1", "2"]);
  });

  it("keeps at most five requests open at once", async () => {
    let open = 0;
    let most = 0;
    const fake = fakeF3(fixtureState());
    const slow: typeof fetch = async (input, init) => {
      open++;
      most = Math.max(most, open);
      await new Promise((r) => setTimeout(r, 5));
      open--;
      return fake.fetch(input, init);
    };
    const client = f3Nation({ key: KEY, f3: region.f3!, fetch: slow });
    await Promise.all(Array.from({ length: 17 }, () => client.attendance(820001)));
    expect(most).toBe(5);
    expect(fake.calls).toHaveLength(17);
  });

  it.each([429, 500, 503])("tries once more after a %i, and stops after a second", async (status) => {
    const once = fakeF3(fixtureState(), (_url, n) => (n === 1 ? new Response(null, { status }) : undefined));
    expect(await api(once).attendance(820001)).toHaveLength(3);
    expect(once.calls).toHaveLength(2);

    const twice = fakeF3(fixtureState(), () => new Response(null, { status }));
    await expect(api(twice).attendance(820001)).rejects.toMatchObject({
      message: "F3 Nation is busy or down.",
      next: null,
      detail: `F3 Nation answered ${status} for /v1/attendance/event-instance/820001`,
    });
    expect(twice.calls).toHaveLength(2);
  });

  it("does not retry a refusal, and never puts the key in a message", async () => {
    const fake = fakeF3(fixtureState(), () => Response.json({ message: "Unauthorized" }, { status: 401 }));
    const error = await api(fake).attendance(820001).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(F3Error);
    expect(error).toMatchObject({ message: "F3 Nation did not accept the key.", detail: "F3 Nation answered 401 for /v1/attendance/event-instance/820001" });
    expect(String(error)).not.toContain(KEY);
    expect(fake.calls).toHaveLength(1);

    const down = f3Nation({ key: KEY, f3: region.f3!, fetch: () => Promise.reject(new Error(`boom ${KEY}`)), retryAfterMs: 1 });
    const failed = (await down.events(FROM, TO).catch((e: unknown) => e)) as F3Error;
    expect(failed).toMatchObject({ message: "F3 Nation did not answer.", next: null });
    expect(failed.detail).toMatch(/^F3 Nation did not answer \/v1\/event-instance/);
    expect(`${String(failed)} ${failed.detail}`).not.toContain(KEY);
  });

  it("tells an organizer what happened in plain words, never a path or a status", async () => {
    for (const status of [400, 401, 403, 404, 429, 500, 503]) {
      const error = (await api(fakeF3(fixtureState(), () => new Response(null, { status }))).events(FROM, TO).catch((e: unknown) => e)) as F3Error;
      expect(error.message).toMatch(/^F3 Nation [a-z ]+\.$/);
      expect(`${error.message} ${error.next ?? ""}`).not.toMatch(/\/v1|\d{3}/);
    }
  });

  it("accepts a field it does not know", async () => {
    const fake = fakeF3(fixtureState());
    const events = await api(fake).events(FROM, TO);
    expect(events.find((e) => e.id === 820005)).not.toHaveProperty("someFieldF3AddsLater");
  });

  const change = {
    noOrgId: (s: FakeState) => void Reflect.deleteProperty(s.events[0], "orgId"),
    textCount: (s: FakeState) => void (s.events[1].paxCount = "3"),
    noType: (s: FakeState) => void Reflect.deleteProperty(s.attendance[820001][0], "attendanceType"),
    newType: (s: FakeState) => void (s.attendance[820001][0].attendanceType = "fng"),
  };
  it.each([
    ["a workout with no orgId", change.noOrgId, "events"],
    ["a paxCount that is text", change.textCount, "events"],
    ["an attendance row with no type", change.noType, "attendance"],
    ["an attendance type it does not know", change.newType, "attendance"],
  ] as const)("stops on a missing or changed field: %s", async (_what, change, call) => {
    const state = fixtureState();
    change(state);
    const client = api(fakeF3(state));
    const run = call === "events" ? client.events(FROM, TO) : client.attendance(820001);
    await expect(run).rejects.toMatchObject({ name: "F3Error", next: "Ask the app's maintainer to check the server log.", message: "F3 Nation sent an answer this app cannot read." });
  });

  it("refuses a path that is not one of the two, before sending anything", async () => {
    const fake = fakeF3(fixtureState());
    // An id that is not a whole number cannot make another path.
    await expect(api(fake).attendance(Number.NaN)).rejects.toMatchObject({ detail: expect.stringContaining("Not an allowed F3 Nation path") as string });
    await expect(api(fake).attendance(-1)).rejects.toMatchObject({ detail: expect.stringContaining("Not an allowed F3 Nation path") as string });
    expect(fake.calls).toHaveLength(0);
  });

  it("sends the key only to F3 Nation, or to this machine off Lambda", () => {
    expect(apiBase({})).toBe("https://api.f3nation.com");
    expect(apiBase({ F3_NATION_API_URL: "http://localhost:4010/x" })).toBe("http://localhost:4010");
    expect(apiBase({ F3_NATION_API_URL: "http://127.0.0.1:4010" })).toBe("http://127.0.0.1:4010");
    expect(apiBase({ F3_NATION_API_URL: "http://localhost:4010", AWS_LAMBDA_FUNCTION_NAME: "trailhead-prod" })).toBe("https://api.f3nation.com");
    expect(apiBase({ F3_NATION_API_URL: "https://evil.example.com" })).toBe("https://api.f3nation.com");
    expect(apiBase({ F3_NATION_API_URL: "http://localhost.example.com" })).toBe("https://api.f3nation.com");
    expect(apiBase({ F3_NATION_API_URL: "not a url" })).toBe("https://api.f3nation.com");
    expect(f3FromEnv({})).toBeNull();
    expect(f3FromEnv({ F3_NATION_API_KEY: "  " })).toBeNull();
    expect(f3FromEnv({ F3_NATION_API_KEY: KEY })).not.toBeNull();
    // A region with no F3 settings reads nothing, even with a key.
    expect(f3FromEnv({ F3_NATION_API_KEY: KEY }, null)).toBeNull();
  });
});
