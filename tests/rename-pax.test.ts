import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { newId } from "@/app/lib/ids";
import { NAME_MAX, parseRenames, renamePax } from "@/app/lib/roster";
import { getDb } from "@/db/client";
import { pax } from "@/db/schema";

const db = getDb();
const unique = (name: string) => `${name} ${randomUUID().slice(0, 8)}`;
async function add(name: string) {
  const id = newId();
  await db.insert(pax).values({ id, name });
  return id;
}
const names = async (...ids: string[]) => {
  const rows = await db.select({ id: pax.id, name: pax.name }).from(pax).where(inArray(pax.id, ids));
  return ids.map((id) => rows.find((r) => r.id === id)?.name);
};

describe("parseRenames", () => {
  it("reads several, with one space between words", () => {
    expect(parseRenames("Fake  Alpha -> Fake Bravo; Fake Charlie->Fake Delta")).toEqual([
      { from: "Fake Alpha", to: "Fake Bravo" },
      { from: "Fake Charlie", to: "Fake Delta" },
    ]);
  });

  it.each(["", "Fake Alpha", "Fake Alpha ->", "-> Fake Bravo", "A -> B -> C", "A -> B;"])("refuses %j", (line) => {
    expect(() => parseRenames(line)).toThrow("Old Name -> New Name");
  });

  it("refuses a name longer than the app takes", () => {
    expect(() => parseRenames(`A -> ${"x".repeat(NAME_MAX + 1)}`)).toThrow("60 characters");
  });
});

describe("renamePax", () => {
  it("renames the PAX with that name in any letter case, and keeps their id", async () => {
    const [from, to] = [unique("Fake Alpha"), unique("Fake Bravo")];
    const id = await add(from);
    await renamePax(db, [{ from: from.toUpperCase(), to }]);
    expect(await names(id)).toEqual([to]);
  });

  it("can change only the letter case", async () => {
    const from = unique("fake alpha");
    const id = await add(from);
    await renamePax(db, [{ from, to: from.toUpperCase() }]);
    expect(await names(id)).toEqual([from.toUpperCase()]);
  });

  it("renames nobody when a later one is not found", async () => {
    const from = unique("Fake Alpha");
    const id = await add(from);
    await expect(
      renamePax(db, [{ from, to: unique("Fake Bravo") }, { from: unique("Nobody"), to: unique("Fake Delta") }]),
    ).rejects.toThrow("No PAX is called Nobody");
    expect(await names(id)).toEqual([from]);
  });

  it("refuses a name another PAX has, in any letter case", async () => {
    const [from, taken] = [unique("Fake Alpha"), unique("Fake Bravo")];
    const [a, b] = [await add(from), await add(taken)];
    await expect(renamePax(db, [{ from, to: taken.toLowerCase() }])).rejects.toThrow(`already called ${taken}`);
    expect(await names(a, b)).toEqual([from, taken]);
  });
});
