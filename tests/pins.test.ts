import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
      set: (name: string, value: string) => void jar.set(name, value),
    }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

const { reissueLink, signInPhone } = await import("@/app/lib/pax-session");
const { isPinned, loadPins, setPin } = await import("@/app/lib/pins");
const { pinAction } = await import("@/app/pax/actions");
const { getDb } = await import("@/db/client");
const { pax, paxPin } = await import("@/db/schema");

const db = getDb();
const tag = randomUUID().slice(0, 8);
let n = 0;
type Status = "active" | "pending" | "hidden";
async function newPax(status: Status = "active") {
  const id = `pins-${tag}-${n++}`;
  await db.insert(pax).values({ id, name: `Fake Pin ${tag} ${n}`, status });
  return id;
}
const setStatus = (id: string, status: Status) => db.update(pax).set({ status }).where(eq(pax.id, id));
const ids = async (viewer: string) => (await loadPins(db, viewer)).map((p) => p.id);
const rowsOf = (viewer: string) => db.select().from(paxPin).where(eq(paxPin.paxId, viewer));
const press = (fields: Record<string, string>) => {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  return pinAction(form);
};

let me: string;
let other: string;
beforeEach(async () => {
  jar.clear();
  [me, other] = [await newPax(), await newPax()];
});

describe("pins", () => {
  it("pins once and unpins once, however often it is pressed", async () => {
    await signInPhone(db, me);
    for (let i = 0; i < 2; i++) expect(await press({ paxId: other, on: "true" })).toEqual({ ok: true, pinned: true });
    expect(await ids(me)).toEqual([other]);
    expect(await isPinned(db, me, other)).toBe(true);
    expect(await rowsOf(me)).toHaveLength(1);
    for (let i = 0; i < 2; i++) expect(await press({ paxId: other, on: "false" })).toEqual({ ok: true, pinned: false });
    expect(await ids(me)).toEqual([]);
    expect(await isPinned(db, me, other)).toBe(false);
  });

  it("lists the oldest pin first", async () => {
    const later = await newPax();
    await setPin(db, me, later, true);
    await setPin(db, me, other, true);
    expect(await ids(me)).toEqual([later, other]);
  });

  it("refuses yourself, in the action and in the database", async () => {
    await signInPhone(db, me);
    expect((await press({ paxId: me, on: "true" })).ok).toBe(false);
    await expect(db.insert(paxPin).values({ paxId: me, pinnedPaxId: me })).rejects.toSatisfy((e: unknown) =>
      /pax_pin_self_ck/.test(String((e as { cause?: unknown }).cause ?? e)),
    );
    expect(await rowsOf(me)).toEqual([]);
  });

  it("answers the same for a waiting, hidden or unknown PAX", async () => {
    await signInPhone(db, me);
    for (const paxId of [await newPax("pending"), await newPax("hidden"), "nobody"]) {
      expect(await press({ paxId, on: "true" })).toEqual({ ok: false, reason: "That PAX cannot be pinned." });
      // What unpinning an active PAX answers too.
      expect(await press({ paxId, on: "false" })).toEqual({ ok: true, pinned: false });
    }
    expect(await rowsOf(me)).toEqual([]);
  });

  it("unpins a PAX who was hidden after being pinned, for good", async () => {
    await signInPhone(db, me);
    await press({ paxId: other, on: "true" });
    await setStatus(other, "hidden");
    expect(await press({ paxId: other, on: "false" })).toEqual({ ok: true, pinned: false });
    await setStatus(other, "active");
    expect(await ids(me)).toEqual([]);
  });

  it("asks for the personal link once the phone is signed out", async () => {
    const SIGN_IN = { ok: false, reason: "Open your personal link first." };
    expect(await press({ paxId: other, on: "true" })).toEqual(SIGN_IN);
    await signInPhone(db, me);
    await reissueLink(db, me, "org:test");
    expect(await press({ paxId: other, on: "true" })).toEqual(SIGN_IN);
  });

  it.each(["pending", "hidden"] as const)("refuses a %s viewer", async (status) => {
    await signInPhone(db, me);
    const kept = await newPax();
    await setPin(db, me, kept, true);
    await setStatus(me, status);
    expect((await press({ paxId: other, on: "true" })).ok).toBe(false);
    expect(await setPin(db, me, other, true)).toBe(false);
    expect(await setPin(db, me, kept, false)).toBe(false);
    expect((await rowsOf(me)).map((r) => r.pinnedPaxId)).toEqual([kept]);
  });

  it("refuses a signed-out caller and input that does not parse", async () => {
    expect((await press({ paxId: other, on: "true" })).ok).toBe(false);
    await signInPhone(db, me);
    expect((await press({ paxId: other, on: "yes" })).ok).toBe(false);
    expect((await press({ on: "true" })).ok).toBe(false);
    expect(await rowsOf(me)).toEqual([]);
  });

  it("takes the viewer from the cookie, whatever the form says", async () => {
    const someoneElse = await newPax();
    await signInPhone(db, me);
    await press({ paxId: other, on: "true", viewerId: someoneElse });
    expect(await ids(me)).toEqual([other]);
    expect(await rowsOf(someoneElse)).toEqual([]);
  });

  it("drops a pinned PAX while they are hidden, and brings them back", async () => {
    await setPin(db, me, other, true);
    await setStatus(other, "hidden");
    expect(await ids(me)).toEqual([]);
    await setStatus(other, "active");
    expect(await ids(me)).toEqual([other]);
  });

  it("keeps one PAX's pins out of another's list", async () => {
    await setPin(db, me, other, true);
    expect(await ids(other)).toEqual([]);
    expect(await isPinned(db, other, me)).toBe(false);
    const third = await newPax();
    expect(await ids(third)).toEqual([]);
    await setPin(db, third, other, false);
    expect(await ids(me)).toEqual([other]);
  });
});
