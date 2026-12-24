import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { pax, paxToken } from "@/db/schema";
import { hashSecret } from "@/app/lib/ids";
import { loadPaxPage } from "@/app/lib/pax-view";
import nextConfig from "@/next.config";

// next/headers only works inside a request. This stands in for the cookie jar.
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
      set: (name: string, value: string) => void jar.set(name, value),
    }),
}));

const { activePax, currentPax, findPax, issueCode, redeemCode, reissueLink, signInPhone } = await import("@/app/lib/pax-session");

const db = getDb();

async function newPax(status: "active" | "pending" | "hidden" = "active") {
  const id = `acc-${randomUUID().slice(0, 8)}`;
  await db.insert(pax).values({ id, name: `Fake ${id}`, status });
  return id;
}

const rows = (paxId: string) => db.select().from(paxToken).where(eq(paxToken.paxId, paxId));

describe("personal links", () => {
  it("stores only a hash, never the raw link, code or session", async () => {
    const id = await newPax();
    const link = await reissueLink(db, id, "org:test");
    const code = await issueCode(db, id);
    await signInPhone(db, id);
    const session = jar.get("ic_pax")!;

    const stored = await rows(id);
    expect(stored).toHaveLength(3);
    const raws = [link, code, session];
    for (const row of stored) {
      expect(raws).not.toContain(row.tokenHash);
      expect(JSON.stringify(row)).not.toMatch(new RegExp(raws.join("|")));
    }
    expect(stored.map((r) => r.tokenHash).sort()).toEqual(raws.map(hashSecret).sort());
  });

  it("finds a PAX by link and leaves the database as it was", async () => {
    const id = await newPax();
    const link = await reissueLink(db, id, "org:test");
    const before = await rows(id);
    expect((await findPax(db, link, "link"))?.id).toBe(id);
    expect((await findPax(db, link, "link"))?.id).toBe(id);
    expect(await rows(id)).toEqual(before);
    expect(await findPax(db, "not-a-real-link", "link")).toBeUndefined();
  });

  it("a new link ends the old link, any code and every signed-in phone", async () => {
    const id = await newPax();
    const oldLink = await reissueLink(db, id, "org:test");
    const code = await issueCode(db, id);
    await signInPhone(db, id);
    const session = jar.get("ic_pax")!;
    expect((await currentPax())?.id).toBe(id);

    const newLink = await reissueLink(db, id, "org:test");

    expect(await findPax(db, oldLink, "link")).toBeUndefined();
    expect(await redeemCode(db, code)).toBeUndefined();
    expect(await findPax(db, session, "session")).toBeUndefined();
    expect(await currentPax()).toBeUndefined();
    expect((await findPax(db, newLink, "link"))?.id).toBe(id);
  });

  it("another PAX's links are not touched by a reissue", async () => {
    const a = await newPax();
    const b = await newPax();
    const linkA = await reissueLink(db, a, "org:test");
    await reissueLink(db, b, "org:test");
    await reissueLink(db, b, "org:test");
    expect((await findPax(db, linkA, "link"))?.id).toBe(a);
  });
});

describe("installed-app codes", () => {
  it("works once, whatever the case or dashes", async () => {
    const id = await newPax();
    const code = await issueCode(db, id);
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    const typed = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
    expect(await redeemCode(db, typed)).toBe(id);
    expect(await redeemCode(db, code)).toBeUndefined();
  });

  it("fails once it has expired", async () => {
    const id = await newPax();
    const code = await issueCode(db, id);
    await db
      .update(paxToken)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(paxToken.tokenHash, hashSecret(code)));
    expect(await redeemCode(db, code)).toBeUndefined();
  });

  it("expires 15 minutes after it is issued", async () => {
    const id = await newPax();
    const code = await issueCode(db, id);
    const [row] = await db.select().from(paxToken).where(eq(paxToken.tokenHash, hashSecret(code)));
    const minutes = (row.expiresAt!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14.5);
    expect(minutes).toBeLessThanOrEqual(15);
  });

  it("is not accepted as a link, and a wrong code fails", async () => {
    const id = await newPax();
    const code = await issueCode(db, id);
    expect(await findPax(db, code, "link")).toBeUndefined();
    expect(await redeemCode(db, "AAAAAAAA")).toBeUndefined();
    expect(await redeemCode(db, "")).toBeUndefined();
  });
});

describe("kinds do not mix", () => {
  it("a link token is not accepted as a session, and a session is not a link", async () => {
    const id = await newPax();
    const link = await reissueLink(db, id, "org:test");
    await signInPhone(db, id);
    const session = jar.get("ic_pax")!;

    expect(await findPax(db, link, "session")).toBeUndefined();
    expect(await findPax(db, session, "link")).toBeUndefined();
    jar.set("ic_pax", link);
    expect(await currentPax()).toBeUndefined();
    jar.set("ic_pax", session);
    expect((await currentPax())?.id).toBe(id);
  });

  it("no cookie means no PAX", async () => {
    jar.clear();
    expect(await currentPax()).toBeUndefined();
  });
});

describe("hidden PAX", () => {
  it("cannot use a link, and a session from before they were hidden stops working", async () => {
    const id = await newPax();
    const link = await reissueLink(db, id, "org:test");
    await signInPhone(db, id);
    expect((await currentPax())?.id).toBe(id);

    await db.update(pax).set({ status: "hidden" }).where(eq(pax.id, id));

    expect(await findPax(db, link, "link")).toBeUndefined();
    expect(await currentPax()).toBeUndefined();
  });

  it("a hidden PAX's code is refused, stays unused and writes no session", async () => {
    const id = await newPax();
    const code = await issueCode(db, id);
    await db.update(pax).set({ status: "hidden" }).where(eq(pax.id, id));

    expect(await redeemCode(db, code)).toBeUndefined();

    const stored = await rows(id);
    expect(stored).toHaveLength(1);
    expect(stored[0].kind).toBe("code");
    expect(stored[0].usedAt).toBeNull();
    expect(stored.filter((r) => r.kind === "session")).toEqual([]);
  });

  it("a pending PAX can still sign in to see their own history", async () => {
    const id = await newPax("pending");
    const link = await reissueLink(db, id, "org:test");
    expect((await findPax(db, link, "link"))?.status).toBe("pending");
  });

  it("a pending PAX cannot open another PAX's page", async () => {
    const [me, other] = [await newPax("pending"), await newPax()];
    await signInPhone(db, me);
    expect((await currentPax())?.id).toBe(me);
    expect(await activePax()).toBeUndefined();
    expect(await loadPaxPage(db, me, other)).toBeNull();
  });
});

describe("private headers", () => {
  // With no-referrer, Chrome and Safari send `Origin: null` on a form posted
  // before JavaScript loads, and Next.js refuses the server action.
  it.each(["/p/:path*", "/connect", "/pax/:path*", "/board"])("%s keeps its Referer same-origin, not no-referrer", async (path) => {
    const rules = (await nextConfig.headers!()).filter(
      (r) => r.source === path || r.source === "/:path*",
    );
    const policies = rules.flatMap((r) =>
      r.headers.filter((h) => h.key.toLowerCase() === "referrer-policy").map((h) => h.value),
    );
    expect(policies).not.toContain("no-referrer");
    expect(policies).toEqual(["same-origin"]);
  });
});
