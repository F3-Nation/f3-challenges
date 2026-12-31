import { generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { region } from "@/app/lib/region";
import { attendanceSource, f3BigQuery, missingKeyText } from "@/app/lib/f3-bigquery";
import { F3Error, f3Nation } from "@/app/lib/f3-nation";
import { fakeF3, fixtureState } from "./helpers/fake-f3";

// Never the real BigQuery: every call here is answered by a fake below.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const ACCOUNT = JSON.stringify({ client_email: "fake@fake.example", private_key: PEM, project_id: "fake-project" });
const NOW = Date.parse("2033-02-14T02:00:00Z");
const FROM = "2033-02-01";
const TO = "2033-02-14";

type Cell = string | null;
type Query = { query: string; queryParameters: { name: string; parameterValue: { value: string } }[]; maximumBytesBilled: string };
const failure = async (run: Promise<unknown>) => {
  const e: unknown = await run.catch((x: unknown) => x);
  if (!(e instanceof F3Error)) throw new Error("expected an F3Error");
  return e;
};
type Row = { f: { v: Cell }[] };
const row = (...v: Cell[]): Row => ({ f: v.map((x) => ({ v: x })) });
const fresh = String(NOW - 60_000);
const ok = (rows: unknown[] | undefined) => Response.json({ jobComplete: true, rows });

/** Signs anyone in, then gives the query `answer`. */
function fake(answer: (call: number) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  let queries = 0;
  const send = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(url.includes("oauth2") ? Response.json({ access_token: "fake-token" }) : answer(++queries));
  }) as unknown as typeof fetch;
  return { calls, client: f3BigQuery({ account: ACCOUNT, f3: region.f3!, fetch: send, retryAfterMs: 1, now: () => NOW }) };
}

describe("F3 Nation's BigQuery", () => {
  it("gives the same workouts and attendance as the API does", async () => {
    const state = fixtureState();
    const api = f3Nation({ key: "fake", f3: region.f3!, fetch: fakeF3(state).fetch });
    // As event_info does: only active workouts that have a PAX count.
    const expected = (await api.events(FROM, TO)).filter((e) => e.isActive && e.seriesException !== "closed" && e.paxCount !== null);
    expect(expected.length).toBeGreaterThan(1);
    const rows: Row[] = [];
    for (const e of expected) {
      const head = [String(e.id), String(e.orgId), e.aoName, e.day, String(e.paxCount)];
      const who = await api.attendance(e.id);
      if (!who.length) rows.push(row(...head, null, null, null, null, fresh, null));
      for (const r of who)
        rows.push(row(...head, String(r.userId), r.user.f3Name, r.attendanceType === "q" ? "1" : "0", r.attendanceType === "co_q" ? "1" : "0", fresh, null));
    }
    const { client } = fake(() => ok(rows));
    const events = await client.events(FROM, TO);
    expect(events.map((e) => [e.id, e.orgId, e.aoName, e.day, e.paxCount])).toEqual(expected.map((e) => [e.id, e.orgId, e.aoName, e.day, e.paxCount]));
    for (const e of events) expect(await client.attendance(e.id)).toEqual(await api.attendance(e.id));
  });

  it("reads each role, and a workout with no attendance", async () => {
    const { client } = fake(() =>
      ok([
        row("1", "9", "Fake AO", "2033-02-02", "3", "11", "Fake Q", "1", "0", fresh, null),
        row("1", "9", "Fake AO", "2033-02-02", "3", "12", null, "0", "1", fresh, null),
        row("1", "9", "Fake AO", "2033-02-02", "3", "13", "Fake PAX", "0", "0", fresh, null),
        row("2", "9", "Fake AO", "2033-02-03", "0", null, null, null, null, fresh, null),
      ]),
    );
    expect(await client.events(FROM, TO)).toHaveLength(2);
    expect((await client.attendance(1)).map((r) => [r.userId, r.attendanceType])).toEqual([[11, "q"], [12, "co_q"], [13, "pax"]]);
    expect(await client.attendance(2)).toEqual([]);
    await expect(client.attendance(3)).rejects.toMatchObject({ name: "F3Error" });
  });

  it("reads the names typed on the backblast's PAX line, and lists the region's accounts", async () => {
    const line = (l: Cell) => fake(() => ok([row("1", "9", "Fake AO", "2033-02-02", "3", null, null, null, null, fresh, l)])).client.events(FROM, TO);
    expect((await line(" Rocket, Fake Kid ,, Dune"))[0].typedPax).toEqual(["Rocket", "Fake Kid", "Dune"]);
    expect((await line(null))[0].typedPax).toEqual([]);
    const { client, calls } = fake(() => ok([row("11", "Rocket")]));
    expect(await client.people!()).toEqual([{ userId: 11, f3Name: "Rocket" }]);
    const body = JSON.parse(calls[1].init.body as string) as Query;
    expect(body.queryParameters.map((p) => p.name)).toEqual(["region"]);
  });

  it("asks for this region and the given days only, with a spending limit and a read-only sign-in", async () => {
    const { client, calls } = fake(() => ok(undefined));
    expect(await client.events(FROM, TO)).toEqual([]);
    const [head, claims, signature] = (calls[0].init.body as URLSearchParams).get("assertion")!.split(".");
    expect(verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(signature, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toHaveProperty("scope", "https://www.googleapis.com/auth/bigquery.readonly");

    expect(calls[1].url).toBe("https://bigquery.googleapis.com/bigquery/v2/projects/fake-project/queries");
    const body = JSON.parse(calls[1].init.body as string) as Query;
    expect(body.query).toContain("e.region_org_id = @region and e.start_date between @from and @to");
    expect(body.query.trim()).toMatch(/^select /);
    expect(body.queryParameters.map((p) => [p.name, p.parameterValue.value])).toEqual([
      ["region", String(region.f3!.regionOrgId)], ["from", FROM], ["to", TO],
    ]);
    expect(Number(body.maximumBytesBilled)).toBeLessThanOrEqual(5e9);
  });

  it("stops when F3 Nation's copy is more than a day old", async () => {
    const at = (ms: number) => fake(() => ok([row("1", "9", "Fake AO", "2033-02-02", "0", null, null, null, null, String(NOW - ms), null)])).client;
    await expect(at(25 * 3_600_000).events(FROM, TO)).rejects.toThrow("has not been updated for more than a day");
    expect(await at(23 * 3_600_000).events(FROM, TO)).toHaveLength(1);
  });

  it("tries once more after a 503, and stops after a second", async () => {
    const once = fake((n) => (n === 1 ? new Response(null, { status: 503 }) : ok([])));
    expect(await once.client.events(FROM, TO)).toEqual([]);
    const down = fake(() => new Response(null, { status: 503 }));
    await expect(down.client.events(FROM, TO)).rejects.toMatchObject({ message: "F3 Nation's BigQuery is busy or down.", next: null });
    expect(down.calls).toHaveLength(3); // the sign-in, then two queries
  });

  it.each([
    ["an unfinished query", () => Response.json({ jobComplete: false })],
    ["more rows than one page", () => Response.json({ jobComplete: true, rows: [], pageToken: "more" })],
    ["a missing column", () => ok([row("1", "9")])],
    ["something that is not JSON", () => new Response("<html>")],
  ])("refuses %s instead of using part of it", async (_, answer) => {
    await expect(fake(answer).client.events(FROM, TO)).rejects.toThrow("sent an answer this app cannot read");
  });

  it("says what to check when access is refused, and never shows the key or Google's words", async () => {
    const { client } = fake(() => Response.json({ error: { message: "secret words" } }, { status: 403 }));
    const refused = await failure(client.events(FROM, TO));
    expect(refused).toMatchObject({ message: "F3 Nation's BigQuery refused the request.", detail: "BigQuery answered 403" });
    expect(refused.next).toContain("GOOGLE_SA_JSON");

    const broken = await failure(f3BigQuery({ account: '{"private_key":"fake-secret"', f3: region.f3! }).events(FROM, TO));
    expect(JSON.stringify([broken.message, broken.detail, broken.next])).not.toContain("fake-secret");
  });
});

describe("where attendance is read from", () => {
  it("uses BigQuery only when told to, and never falls back", () => {
    const keys = { F3_NATION_API_KEY: "fake", GOOGLE_SA_JSON: ACCOUNT };
    expect(attendanceSource(keys).api).not.toBeNull();
    expect(attendanceSource({ F3_NATION_API_KEY: "fake", ATTENDANCE_SOURCE: "bigquery" })).toEqual({ api: null, missing: "GOOGLE_SA_JSON" });
    expect(attendanceSource({ GOOGLE_SA_JSON: ACCOUNT })).toEqual({ api: null, missing: "F3_NATION_API_KEY" });
    // No F3 settings in the region file: whatever keys there are, it is not set up.
    for (const env of [{}, { F3_NATION_API_KEY: "fake" }, { GOOGLE_SA_JSON: ACCOUNT, ATTENDANCE_SOURCE: "bigquery" }])
      expect(attendanceSource(env, null)).toEqual({ api: null, missing: "f3" });
    expect(missingKeyText("f3")).toBe("Attendance from F3 Nation is not set up for this region.");
  });
});
