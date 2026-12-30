import { generateKeyPairSync, randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { credit, voidEntry } from "@/app/lib/ledger";
import { listSeenText, SEEN, seenText } from "@/app/lib/privacy";
import { addProgress } from "@/app/lib/progress";
import { StackFile } from "@/app/lib/region-schema";
import { buildTabs, cellRequest, copyToSheet, google, sendComments, tabRequests, type Google, type Tab } from "@/app/lib/sheet";
import { sheetUrl, tabId } from "@/app/lib/sheet-url";
import { getDb } from "@/db/client";
import { activity, activityRule, heartbeat, pax, season, user } from "@/db/schema";
import { GET } from "@/app/api/cron/sheet/route";
import example from "../region/stack.tfvars.json";

// Never the real Google: every call here is answered by a fake.
const db = getDb();
const tag = randomUUID().slice(0, 8);
const SHEET = "fake-sheet-id-0123456789";
const S = `sheet-${tag}`;
const A = `sheet-a-${tag}`;
const B = `sheet-b-${tag}`;
const NOW = new Date("2041-03-05T18:00:00Z");
const row = async () => (await db.select().from(season).where(eq(season.id, S)))[0];
const mine = async () => (await buildTabs(db, await row())).filter((t) => [tabId(A), tabId(B)].includes(t.id));

beforeAll(async () => {
  await db.insert(season).values({
    id: S, name: "Fake Season", startsOn: "2041-03-01", endsOn: "2041-03-31", timezone: "America/Chicago", graceDays: 0, isPublic: true,
    tiers: [{ name: "Bronze", points: 5 }, { name: "Silver", points: 50 }, { name: "Gold", points: 100 }],
  });
  await db.insert(pax).values([{ id: A, name: `=Fake/A ${tag}` }, { id: B, name: `Fake B ${tag}`, status: "hidden" }]);
  await db.insert(activity).values({ id: `act-${tag}`, seasonId: S, slug: "fake-line", name: "Fake Line", section: "core", kind: "claim", status: "draft", updatedBy: "test" });
  await db.insert(activityRule).values({ id: `rule-${tag}`, activityId: `act-${tag}`, version: 1, points: 7, capCount: 1, capPeriod: "day", effectiveFrom: "2041-03-01", createdBy: "test" });
  // The database refuses to publish a line before it has points.
  await db.update(activity).set({ status: "published" }).where(eq(activity.id, `act-${tag}`));
});
beforeEach(async () => {
  await db.delete(heartbeat).where(inArray(heartbeat.job, ["sheet", "sheet-comments"]));
});

describe("the tabs", () => {
  it("copy each entry in the order written, blank an undone one in place, and leave out notes and hidden PAX", async () => {
    const base = { paxId: A, activityId: `act-${tag}`, source: "pax" as const, actor: `pax:${A}`, note: "PRIVATE NOTE" };
    const later = await credit(db, { ...base, day: "2041-03-04", requestId: randomUUID() }, NOW);
    await credit(db, { ...base, day: "2041-03-02", requestId: randomUUID() }, NOW);
    if (!later.ok) throw new Error(later.reason);
    await voidEntry(db, { entryId: later.entry.id, actor: `pax:${A}`, source: "pax", requestId: randomUUID() }, NOW);
    const tabs = await mine();
    expect(tabs).toHaveLength(1);
    expect(tabs[0].rows[0]).toEqual([`=Fake/A ${tag}`, "", "", "Total", 7]);
    expect(tabs[0].rows.slice(4).map((r) => [r[0], r[1], r[4]])).toEqual([
      ["", "Undone entry", 0],
      ["2041-03-02", "Fake Line", 7],
    ]);
    expect(tabs[0].rows[5][5]).toMatch(/, in the app$/);
    const all = await buildTabs(db, await row());
    expect(JSON.stringify(all)).not.toContain("PRIVATE NOTE");
    expect(all[0].rows).toContainEqual([`=Fake/A ${tag}`, 7, "Bronze"]);
  });

  it("show an amount as an amount, and the award it earns with none", async () => {
    const id = `count-${tag}`;
    await db.insert(activity).values({ id, seasonId: S, slug: "fake-count", name: "Fake Miles", section: "special", kind: "counter", unit: "miles", status: "draft", updatedBy: "test" });
    await db.insert(activityRule).values({ id: `rule-${id}`, activityId: id, version: 1, points: 10, target: 5, capCount: 1, capPeriod: "season", effectiveFrom: "2041-03-01", createdBy: "test" });
    await db.update(activity).set({ status: "published" }).where(eq(activity.id, id));
    const r = await addProgress(db, { paxId: A, activityId: id, day: "2041-03-03", amount: 5, source: "pax", actor: `pax:${A}`, requestId: randomUUID() }, NOW);
    expect(r.ok).toBe(true);
    const rows = (await mine())[0].rows.filter((x) => x[1] === "Fake Miles");
    expect(rows.map((x) => [x[3], x[4]])).toEqual([["5 miles", 0], ["", 10]]);
  });
});

describe("the request", () => {
  const tab = (id: number, title: string): Tab => ({ id, title, rows: [["=1+1", 2]] });
  const of = (requests: object[], kind: string) => requests.filter((r) => kind in r).map((r) => (r as Record<string, unknown>)[kind]);

  it("adds missing tabs, keeps names Google accepts, and leaves other tabs alone", () => {
    const r = tabRequests([{ id: 5, title: "Form" }], [tab(1, "a/b"), tab(2, "FORM")], [9]);
    expect(of(r, "addSheet")).toMatchObject([{ properties: { sheetId: 1, title: "a b" } }, { properties: { sheetId: 2, title: "FORM (2)" } }]);
    expect(of(r, "deleteSheet")).toEqual([]);
    expect(JSON.stringify(r)).not.toContain('"sheetId":5');
  });
  it("writes text as text, never as a formula, and clears the rest of the tab", () => {
    const [w] = of([cellRequest(tab(1, "a"))], "updateCells");
    expect(w).toEqual({
      range: { sheetId: 1 }, fields: "userEnteredValue",
      rows: [{ values: [{ userEnteredValue: { stringValue: "=1+1" } }, { userEnteredValue: { numberValue: 2 } }] }],
    });
  });
  it("lets two PAX trade names, and deletes the tab of one who left", () => {
    const r = tabRequests([{ id: 1, title: "A" }, { id: 2, title: "B" }, { id: 9, title: "Gone" }], [tab(1, "B"), tab(2, "A")], [9]);
    const taken = new Map([[1, "A"], [2, "B"], [9, "Gone"]]);
    for (const x of r as { deleteSheet?: { sheetId: number }; updateSheetProperties?: { properties: { sheetId: number; title?: string } } }[]) {
      if (x.deleteSheet) taken.delete(x.deleteSheet.sheetId);
      const p = x.updateSheetProperties?.properties;
      if (!p?.title) continue;
      expect([...taken.values()]).not.toContain(p.title);
      taken.set(p.sheetId, p.title);
    }
    expect([...taken]).toEqual([[1, "B"], [2, "A"]]);
  });
});

describe("the copy", () => {
  it("writes once, then not again until something changes or the day does", async () => {
    const posts: unknown[] = [];
    const call: Google = (_w, _u, body) => {
      if (body) posts.push(body);
      return Promise.resolve({ sheets: [{ properties: { title: "Form" } }] });
    };
    const late = new Date("2099-01-01T18:00:00Z");
    expect((await copyToSheet(db, call, SHEET, late)).wrote).toBeGreaterThan(0);
    expect((await copyToSheet(db, call, SHEET, late)).wrote).toBe(0);
    expect((await copyToSheet(db, call, SHEET, new Date("2099-01-02T18:00:00Z"))).wrote).toBeGreaterThan(0);
    // The next day, every tab again.
    expect(posts.length).toBeGreaterThan(2);
  });
  it("is tried again after Google refuses it", async () => {
    const bad: Google = (_w, _u, body) => (body ? Promise.reject(new Error("no")) : Promise.resolve({ sheets: [] }));
    await expect(copyToSheet(db, bad, SHEET, NOW)).rejects.toThrow("no");
    expect((await copyToSheet(db, () => Promise.resolve({ sheets: [] }), SHEET, NOW)).wrote).toBeGreaterThan(0);
  });
});

describe("a small change", () => {
  it("writes that PAX's tab and Standings, not the rest", async () => {
    // Remembers its tabs, as the Sheet does.
    const there = new Map<number, object>();
    const written: number[] = [];
    const call: Google = (_w, _u, body) => {
      for (const r of (body as { requests: { addSheet?: { properties: { sheetId: number } }; updateCells?: { range: { sheetId: number } } }[] } | undefined)?.requests ?? []) {
        if (r.addSheet) there.set(r.addSheet.properties.sheetId, r.addSheet);
        if (r.updateCells) written.push(r.updateCells.range.sheetId);
      }
      return Promise.resolve({ sheets: [...there.values()] });
    };
    const extra = `sheet-c-${tag}`;
    await db.insert(pax).values({ id: extra, name: `Fake C ${tag}` });
    await copyToSheet(db, call, SHEET, NOW);
    await credit(db, { paxId: extra, activityId: `act-${tag}`, source: "pax", actor: `pax:${extra}`, day: "2041-03-04", requestId: randomUUID() }, NOW);
    expect((await copyToSheet(db, call, SHEET, NOW)).wrote).toBe(2);

    // Someone deletes another PAX's tab: the next copy fills it again.
    there.delete(tabId(A));
    await credit(db, { paxId: extra, activityId: `act-${tag}`, source: "pax", actor: `pax:${extra}`, day: "2041-03-03", requestId: randomUUID() }, NOW);
    written.length = 0;
    // The first try adds the empty tab and then fails. The next one still fills it.
    const failing: Google = (w, u, body) => (JSON.stringify(body ?? "").includes("updateCells") ? Promise.reject(new Error("no")) : call(w, u, body));
    await expect(copyToSheet(db, failing, SHEET, NOW)).rejects.toThrow("no");
    expect(there.has(tabId(A))).toBe(true);
    expect((await copyToSheet(db, call, SHEET, NOW)).wrote).toBe(3);
    expect(written).toContain(tabId(A));
  });
});

describe("comments", () => {
  const comment = {
    id: "c1", createdTime: "2041-03-01T10:00:00.000Z", content: "I posted Tuesday", author: { displayName: "Fake Alpha" },
    quotedFileContent: { value: "Fake Line" }, replies: [] as object[],
  };
  const answer = (...comments: object[]): Google => () => Promise.resolve({ comments });

  it("go to every organizer once, and a reply to an old comment goes by itself", async () => {
    await db.insert(user).values({ id: `u-${tag}`, name: "Fake Organizer", email: `${tag}@example.com` });
    const email = vi.fn(() => Promise.resolve());
    expect(await sendComments(db, answer(comment), SHEET, email)).toEqual({ comments: 1 });
    const [to, , text] = email.mock.calls[0] as unknown as [string[], string, string];
    expect(to).toContain(`${tag}@example.com`);
    expect(text).toContain("Fake Alpha wrote:\nI posted Tuesday\nOn: Fake Line");
    const hour = new Date(Date.now() + 61 * 60_000);
    expect(await sendComments(db, answer(comment), SHEET, email, hour)).toEqual({ comments: 0 });

    const replies = [{ createdTime: "2041-03-02T10:00:00.000Z", content: "Still wrong" }, { createdTime: "2041-03-02T11:00:00.000Z" }];
    // Inside the hour it waits. After it, it goes.
    expect(await sendComments(db, answer({ ...comment, replies }), SHEET, email)).toEqual({ comments: 0 });
    expect(await sendComments(db, answer({ ...comment, replies }), SHEET, email, hour)).toEqual({ comments: 1 });
    expect((email.mock.calls[1] as unknown as string[])[2]).not.toContain("I posted Tuesday");
  });
  it("past the limit wait for the next email, and another Sheet starts over", async () => {
    const other = `${SHEET}-other`;
    const many = Array.from({ length: 25 }, (_, i) => ({ id: `m${i}`, createdTime: `2041-03-05T10:00:${String(i).padStart(2, "0")}.000Z`, content: `Fake ${i}` }));
    const email = vi.fn(() => Promise.resolve());
    const at = (hours: number) => new Date(Date.now() + hours * 61 * 60_000);
    expect(await sendComments(db, answer(...many), other, email, at(2))).toEqual({ comments: 20 });
    expect(await sendComments(db, answer(...many), other, email, at(4))).toEqual({ comments: 5 });
    expect((email.mock.calls[1] as unknown as string[])[2]).toContain("Fake 24");
    expect(await sendComments(db, answer(comment), SHEET, email, at(6))).toEqual({ comments: 1 });
    await db.delete(heartbeat).where(eq(heartbeat.job, "sheet-comments"));
  });
  it("are sent again after an email that failed", async () => {
    await expect(sendComments(db, answer(comment), SHEET, () => Promise.reject(new Error("down")))).rejects.toThrow("down");
    const email = vi.fn(() => Promise.resolve());
    expect(await sendComments(db, answer(comment), SHEET, email)).toEqual({ comments: 1 });
  });
});

describe("Google", () => {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const account = JSON.stringify({ client_email: "fake@fake.example", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
  it("signs in once and tries a busy answer again", async () => {
    const urls: string[] = [];
    const send = ((url: string) => {
      urls.push(url);
      return Promise.resolve(url.includes("oauth2") ? Response.json({ access_token: "t" }) : urls.length === 2 ? new Response("", { status: 503 }) : Response.json({ ok: 1 }));
    }) as unknown as typeof fetch;
    const call = google(account, send, 1);
    expect(await call("X", "https://x.example")).toEqual({ ok: 1 });
    await call("X", "https://x.example");
    expect(urls.filter((u) => u.includes("oauth2"))).toHaveLength(1);
  });
  it("stops when the run is out of time", async () => {
    await expect(google(account, fetch, 1, 0)("X", "https://x.example")).rejects.toThrow("out of time");
  });
  it("never repeats a bad key in its error", async () => {
    await expect(google("SECRET-KEY-TEXT")("X", "https://x.example")).rejects.toThrow(/^GOOGLE_SA_JSON is not a service account key$/);
  });
});

describe("around it", () => {
  it("the route refuses a call without the secret, and does nothing for a region with no Sheet", async () => {
    vi.stubEnv("CRON_SECRET", "test-secret");
    const get = (auth?: string) => GET(new Request("http://localhost/api/cron/sheet", { headers: auth ? { authorization: auth } : {} }));
    expect((await get()).status).toBe(401);
    expect((await get("Bearer nope")).status).toBe(401);
    expect(await (await get("Bearer test-secret")).json()).toMatchObject({ ran: false });
    vi.unstubAllEnvs();
  });
  it("the stack file takes a Sheet id only where the Sheet can work", () => {
    const ready = { ...example, send_email: true, attendance_source: "bigquery", sheet_id: SHEET };
    expect(StackFile.safeParse(ready).success).toBe(true);
    expect(StackFile.safeParse({ ...ready, sheet_id: "https://docs.google.com/x" }).success).toBe(false);
    expect(StackFile.safeParse({ ...ready, attendance_source: "" }).success).toBe(false);
  });
  it("the privacy sentence says so when a Sheet shows the entries, and a link opens the PAX's own tab", () => {
    expect(seenText(true)).toContain("Google Sheet");
    expect(listSeenText(true)).toContain("Google Sheet");
    expect(seenText(false)).toBe(SEEN);
    expect(sheetUrl(SHEET, A)).toContain(`#gid=${tabId(A)}`);
  });
});
