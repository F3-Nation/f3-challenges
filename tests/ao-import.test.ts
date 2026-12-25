import { randomUUID } from "node:crypto";
import { like } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { region } from "@/app/lib/region";
import { f3Nation } from "@/app/lib/f3-nation";
import { findAos, saveAos } from "@/db/ao-import";
import { getDb } from "@/db/client";
import { ao } from "@/db/schema";
import { fakeF3, fixtureState } from "./helpers/fake-f3";

const FROM = "2033-02-01";
const TO = "2033-02-12";
const PUBLIC = [910001, 910002, 910003];
const PRIVATE = 910050;

/** The fixtures plus a workout at a private AO, which F3 Nation lists only with a key. */
function withPrivate() {
  const state = fixtureState();
  state.events.push({ ...state.events[0], id: 820050, orgId: PRIVATE, aoName: "Fake AO Private", isPrivate: true });
  return state;
}

describe("findAos", () => {
  it("finds private AOs with a key", async () => {
    const fake = fakeF3(withPrivate());
    const noPublicCall = () => Promise.reject(new Error("the public list was read"));
    const found = await findAos(f3Nation({ key: "fake", f3: region.f3!, fetch: fake.fetch }), FROM, TO, noPublicCall);
    expect([...found.keys()].sort()).toEqual([...PUBLIC, PRIVATE]);
    expect(found.get(PRIVATE)).toBe("Fake AO Private");
  });

  it("finds only public AOs without a key, and sends none", async () => {
    const fake = fakeF3(withPrivate());
    const found = await findAos(null, FROM, TO, fake.fetch);
    expect([...found.keys()].sort()).toEqual(PUBLIC);
    expect(fake.calls.every((c) => c.method === "GET" && !c.headers.has("authorization"))).toBe(true);
  });

  it("reads every page of the public list", async () => {
    const state = fixtureState();
    const [first] = state.events;
    state.events = Array.from({ length: 101 }, (_, i) => ({ ...first, id: 830000 + i, orgId: 920000 + i }));
    expect((await findAos(null, FROM, TO, fakeF3(state).fetch)).size).toBe(101);
  });

  it("stops when F3 Nation refuses", async () => {
    const fake = fakeF3(fixtureState(), () => new Response(null, { status: 503 }));
    await expect(findAos(null, FROM, TO, fake.fetch)).rejects.toThrow("F3 Nation answered 503");
  });
});

describe("saveAos", () => {
  const db = getDb();
  const tag = randomUUID().slice(0, 8);
  const mine = like(ao.name, `%${tag}`);
  const rows = async () =>
    (await db.select().from(ao).where(mine).orderBy(ao.f3OrgId)).map(({ id, name, f3OrgId }) => ({ id, name, f3OrgId }));
  afterEach(() => db.delete(ao).where(mine));

  it("links an AO added by hand, in any letter case, and adds the rest", async () => {
    await db.insert(ao).values({ id: `hand-${tag}`, name: `Import Hand ${tag}`, meetsOn: [2] });
    const found = new Map([
      [940001, `IMPORT HAND ${tag}`],
      [940002, `Import Outpost ${tag}`],
    ]);
    expect(await saveAos(db, found)).toEqual({ added: [`Import Outpost ${tag}`], linked: [`Import Hand ${tag}`], conflicts: [] });
    const after = [
      { id: `hand-${tag}`, name: `Import Hand ${tag}`, f3OrgId: 940001 },
      { id: "f3-940002", name: `Import Outpost ${tag}`, f3OrgId: 940002 },
    ];
    expect(await rows()).toEqual(after);
    expect(await saveAos(db, found)).toEqual({ added: [], linked: [], conflicts: [] });
    expect(await rows()).toEqual(after);
  });

  it.each([
    ["old id listed first, with a key", false, true],
    ["new id listed first, with a key", true, true],
    ["old id listed first, no key", false, false],
    ["new id listed first, no key", true, false],
  ])("links the id with the newest workout when a name has two: %s", async (_what, newFirst, keyed) => {
    const name = `Import Again ${tag}`;
    await db.insert(ao).values({ id: `hand-${tag}`, name });
    const state = fixtureState();
    const [first] = state.events;
    const old = { ...first, id: 840001, orgId: 940021, aoName: name, startDate: "2033-02-02" };
    const current = { ...first, id: 840002, orgId: 940022, aoName: name, startDate: "2033-02-10" };
    state.events = newFirst ? [current, old] : [old, current];
    const { fetch } = fakeF3(state);
    const found = await findAos(keyed ? f3Nation({ key: "fake", f3: region.f3!, fetch }) : null, FROM, TO, fetch);
    expect(await saveAos(db, found)).toEqual({ added: [], linked: [name], conflicts: [{ orgId: 940021, name }] });
    expect(await rows()).toEqual([{ id: `hand-${tag}`, name, f3OrgId: 940022 }]);
  });

  it("never changes an F3 id already stored", async () => {
    await db.insert(ao).values([
      { id: `a-${tag}`, name: `Import Taken ${tag}`, f3OrgId: 940011 },
      { id: `b-${tag}`, name: `Import Renamed ${tag}`, f3OrgId: 940012 },
      { id: `c-${tag}`, name: `Import New Name ${tag}` },
    ]);
    const before = await rows();
    // One name under a second org id, and an AO F3 Nation renamed to a name used here.
    const found = new Map([
      [940013, `Import Taken ${tag}`],
      [940012, `Import New Name ${tag}`],
    ]);
    expect(await saveAos(db, found)).toEqual({
      added: [],
      linked: [],
      conflicts: [{ orgId: 940013, name: `Import Taken ${tag}` }],
    });
    expect(await rows()).toEqual(before);
  });
});
