import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { fillMeetingDays } from "@/db/ao-schedule";
import { activity, activityRule, ao, ledgerEntry, pax, paxToken, season, user } from "@/db/schema";
import { hashSecret, newId } from "@/app/lib/ids";

// Both stand in for things that only exist inside a request: the cookie jars,
// and `after`, which runs its callback at once here.
const organizerJar = new Map<string, string>();
const paxJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  headers: () =>
    Promise.resolve(
      new Headers(organizerJar.size ? { cookie: [...organizerJar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
    ),
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (paxJar.has(name) ? { name, value: paxJar.get(name) } : undefined),
      set: (name: string, value: string) => void paxJar.set(name, value),
    }),
}));
vi.mock("next/server", () => ({ after: (run: () => unknown) => void run() }));
vi.mock("next/cache", () => ({ refresh: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("@/app/lib/email", () => ({ sendCode: vi.fn(() => Promise.resolve()) }));

const { sendCode } = await import("@/app/lib/email");
const { GET, POST } = await import("@/app/api/auth/[...all]/route");
const { requireOrganizer } = await import("@/app/lib/auth");
const actions = await import("@/app/organizer/(signed-in)/actions");
const { adjust } = await import("@/app/lib/adjust");
const { importRoster } = await import("@/app/lib/roster");
const { findPax, issueCode, redeemCode, reissueLink, signInPhone, currentPax } = await import("@/app/lib/pax-session");
const { totals, voidEntry } = await import("@/app/lib/ledger");

const POINTS = "Enter a whole number from 1 to 50. To take points away, pick Take points away.";
const AO_TAKEN = "An AO with that name is already here. Letter case does not make it a new name.";

const FIRST_SAVED = {
  ok: false,
  reason: "Your first press saved, so this change did not. Close this and check History. To add another entry, open this form again.",
  savedBefore: true,
};

const VOIDED_SINCE = {
  ok: false,
  reason: "Your first press saved, but that entry was voided since, so nothing was added. To add it again, close this and open this form again.",
  savedBefore: true,
};

const db = getDb();
const tag = randomUUID().slice(0, 8);
const SEASON = "ORG";
const ACT = "ORG-post";
const AO1 = "org-ao-1";
const AO2 = "org-ao-2";
// Far from every other test file's season, so none of them sees this one.
const NOW = new Date("2031-01-20T18:00:00Z");
const TODAY = "2031-01-20";
const OLD_DAY = "2031-01-02"; // An old day: an organizer logs any date, and a PAX could too while logging is open

const ORIGIN = "http://localhost:3000";
// The rate limit counts per address, so each call is from a new one unless a
// test says otherwise.
const someAddress = () => `203.0.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
const send = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": someAddress(), ...headers },
      body: JSON.stringify(body),
    }),
  );
const lastCode = () => vi.mocked(sendCode).mock.calls.at(-1)![1];

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  Object.entries(fields).forEach(([k, v]) => f.set(k, v));
  return f;
};
const rid = () => ({ requestId: randomUUID() });

async function addOrganizer(name: string) {
  const email = `org-${randomUUID().slice(0, 8)}@example.com`;
  const id = newId();
  await db.insert(user).values({ id, name, email, emailVerified: true });
  return { id, email };
}

/** The whole sign-in, as the browser does it. Fills the cookie jar. */
async function signIn(email: string) {
  organizerJar.clear();
  expect((await send("/email-otp/send-verification-otp", { email, type: "sign-in" })).status).toBe(200);
  const res = await send("/sign-in/email-otp", { email, otp: lastCode() });
  expect(res.status).toBe(200);
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(";");
    const at = pair.indexOf("=");
    organizerJar.set(pair.slice(0, at), pair.slice(at + 1));
  }
  expect(organizerJar.size).toBeGreaterThan(0);
}

async function newPax(label: string) {
  const id = `org-${randomUUID().slice(0, 8)}`;
  await db.insert(pax).values({ id, name: `Fake ${label} ${tag}${id.slice(4)}` });
  return id;
}

const counts = async () => ({
  pax: await db.$count(pax),
  ledger: await db.$count(ledgerEntry),
  ao: await db.$count(ao),
  tokens: await db.$count(paxToken),
});

let me: { id: string; email: string };

beforeAll(async () => {
  vi.stubEnv("SIGN_IN_FLOOR_MS", "0"); // Only the timing tests wait out the floor
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await db.insert(season).values({
    id: SEASON, name: "Organizer test", startsOn: "2031-01-01", endsOn: "2031-03-31",
    tiers: [{ name: "Bronze", points: 50 }],
  });
  await db.insert(ao).values([
    { id: AO1, name: `Org AO ${tag}` },
    { id: AO2, name: `Org AO Two ${tag}` },
  ]);
  await db.insert(activity).values({
    id: ACT, seasonId: SEASON, slug: "post", name: "Post at an AO", section: "core", kind: "claim",
    aoKind: "any_post", isPost: true, updatedBy: "test",
  });
  await db.insert(activityRule).values({
    id: `${ACT}-v1`, activityId: ACT, version: 1, points: 1, capPeriod: "day", perAo: true,
    effectiveFrom: "2031-01-01", createdBy: "test",
  });
  await db.update(activity).set({ status: "published" }).where(eq(activity.id, ACT));
  me = await addOrganizer("Fake Organizer");
});

describe("organizer sign-in", () => {
  it("answers an unknown address the same as a listed one and sends nothing", async () => {
    vi.mocked(sendCode).mockClear();
    const res = await send("/email-otp/send-verification-otp", { email: `nobody-${tag}@example.com`, type: "sign-in" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(sendCode).not.toHaveBeenCalled();
  });

  it("signs a listed address in with the emailed code, and requireOrganizer sees them", async () => {
    vi.mocked(sendCode).mockClear();
    await signIn(me.email);
    expect(sendCode).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendCode).mock.calls[0][0]).toBe(me.email);
    expect(await requireOrganizer()).toEqual({ actor: `org:${me.id}`, name: "Fake Organizer" });
  });

  it("offers a passkey only to a session from the last day, and always asks for the device's lock", async () => {
    const options = (kind: string) =>
      GET(
        new Request(`${ORIGIN}/api/auth/passkey/generate-${kind}-options`, {
          headers: { "x-forwarded-for": someAddress(), cookie: [...organizerJar].map(([k, v]) => `${k}=${v}`).join("; ") },
        }),
      );
    organizerJar.clear();
    expect((await options("register")).status).toBe(401);
    expect(await (await options("authenticate")).json()).toMatchObject({ userVerification: "required" });

    await signIn(me.email);
    expect(await (await options("register")).json()).toMatchObject({
      authenticatorSelection: { userVerification: "required", residentKey: "required" },
    });
    vi.setSystemTime(new Date(NOW.getTime() + 25 * 60 * 60 * 1000));
    try {
      const stale = await options("register");
      expect(stale.status).toBe(403);
      expect(await stale.json()).toMatchObject({ code: "SESSION_NOT_FRESH" });
    } finally {
      vi.setSystemTime(NOW);
    }
  });

  it("lets one address ask for passkey sign-in options 10 times a minute", async () => {
    const from = someAddress();
    const ask = () =>
      GET(new Request(`${ORIGIN}/api/auth/passkey/generate-authenticate-options`, { headers: { "x-forwarded-for": from } }));
    for (let i = 0; i < 10; i++) expect((await ask()).status).toBe(200);
    expect((await ask()).status).toBe(429);
  });

  it("refuses a wrong code and sets no cookie", async () => {
    organizerJar.clear();
    await send("/email-otp/send-verification-otp", { email: me.email, type: "sign-in" });
    const res = await send("/sign-in/email-otp", { email: me.email, otp: "000000" === lastCode() ? "111111" : "000000" });
    expect(res.ok).toBe(false);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("does not create an organizer from an unknown address", async () => {
    const email = `nobody-${tag}@example.com`;
    const res = await send("/sign-in/email-otp", { email, otp: "123456" });
    expect(res.ok).toBe(false);
    expect(await db.select().from(user).where(eq(user.email, email))).toEqual([]);
  });

  it("allows 3 code requests a minute from one address, then slows down", async () => {
    const headers = { "x-forwarded-for": someAddress() };
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++)
      statuses.push((await send("/email-otp/send-verification-otp", { email: me.email, type: "sign-in" }, headers)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it("a signed-out caller is sent to the sign-in page", async () => {
    organizerJar.clear();
    await expect(requireOrganizer()).rejects.toMatchObject({ digest: expect.stringContaining("/organizer/sign-in") as string });
  });
});

describe("sign-in timing", () => {
  beforeAll(() => {
    vi.stubEnv("SIGN_IN_FLOOR_MS", "400");
    vi.stubEnv("SENDGRID_TIMEOUT_MS", "200");
    return () => {
      vi.stubEnv("SIGN_IN_FLOOR_MS", "0");
      vi.stubEnv("SENDGRID_TIMEOUT_MS", undefined);
    };
  });

  const timed = async (email: string, path = "/email-otp/send-verification-otp") => {
    const started = performance.now();
    const res = await send(path, { email, type: "sign-in" });
    const ms = performance.now() - started;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    return ms;
  };

  it.each<[string, (to: string, code: string, signal?: AbortSignal) => Promise<void>]>([
    ["delivery below the floor", () => new Promise((done) => setTimeout(done, 100))],
    [
      "delivery slower than the floor",
      (_to, _code, signal) =>
        new Promise((_done, fail) => signal?.addEventListener("abort", () => fail(signal.reason as Error))),
    ],
    ["failing delivery", () => Promise.reject(new Error("SendGrid answered 500"))],
  ])("answers a listed address like an unknown one: %s", async (_what, deliver) => {
    const unknown = await timed(`nobody-${tag}@example.com`);
    vi.mocked(sendCode).mockClear();
    vi.mocked(sendCode).mockImplementationOnce(deliver);
    const listed = await timed(me.email);
    expect(sendCode).toHaveBeenCalledTimes(1);
    expect(vi.mocked(sendCode).mock.calls[0][2]).toBeInstanceOf(AbortSignal);
    expect(listed).toBeGreaterThanOrEqual(390);
    expect(unknown).toBeGreaterThanOrEqual(390);
    expect(Math.abs(listed - unknown)).toBeLessThan(150);
  });

  it.each(["/email-otp/request-password-reset", "/forget-password/email-otp"])("holds %s to the floor too", async (path) => {
    const unknown = await timed(`nobody-${tag}@example.com`, path);
    vi.mocked(sendCode).mockClear();
    vi.mocked(sendCode).mockImplementationOnce(() => new Promise((done) => setTimeout(done, 100)));
    const listed = await timed(me.email, path);
    expect(sendCode).toHaveBeenCalledTimes(1);
    expect(listed).toBeGreaterThanOrEqual(390);
    expect(unknown).toBeGreaterThanOrEqual(390);
    expect(Math.abs(listed - unknown)).toBeLessThan(150);
  });
});

describe("every organizer action", () => {
  const valid = async () => {
    const id = await newPax("Valid");
    const [entry] = await db
      .insert(ledgerEntry)
      .values({
        id: newId(), seasonId: SEASON, paxId: id, kind: "adjust", source: "organizer", activityDate: OLD_DAY,
        points: 1, note: "seed", actor: "org:test", requestId: randomUUID(),
      })
      .returning();
    const [place] = await db.select().from(ao).where(eq(ao.id, AO1));
    return {
      importRosterAction: { names: `Fake Import ${tag}` },
      voidAction: { entryId: entry.id, reason: "typo" },
      adjustAction: { paxId: id, direction: "add", points: "5", day: TODAY, note: "recount" },
      logForPaxAction: { paxId: id, activityId: ACT, aoId: place.id, day: OLD_DAY },
      renameAction: { paxId: id, name: `Fake Renamed ${tag}` },
      setStatusAction: { paxId: id, status: "hidden" },
      newLinkAction: { paxId: id },
      addAoAction: { name: `Fake New AO ${tag}`, kind: "regular" },
      updateAoAction: { aoId: AO1, name: `Fake Renamed AO ${tag}`, kind: "regular" },
    } satisfies Record<keyof typeof actions, Record<string, string>>;
  };

  it("has a case here for every action, so a new one cannot skip this file", async () => {
    expect(Object.keys(await valid()).sort()).toEqual(Object.keys(actions).sort());
  });

  it("rejects a signed-out caller who sends valid input, and writes nothing", async () => {
    const cases = await valid();
    organizerJar.clear();
    const before = await counts();
    for (const [name, fields] of Object.entries(cases)) {
      const run = actions[name as keyof typeof actions];
      // The name goes in a failing message through the check on `run`'s own result.
      const outcome = await run(null, form({ ...fields, ...rid() })).then(
        () => `${name} answered a signed-out caller`,
        (e: { digest?: string }) => (e.digest?.includes("/organizer/sign-in") ? "sent to sign in" : `${name} failed another way`),
      );
      expect(outcome).toBe("sent to sign in");
    }
    expect(await counts()).toEqual(before);
    const [unchanged] = await db.select().from(ao).where(eq(ao.id, AO1));
    expect(unchanged.name).toBe(`Org AO ${tag}`);
  });

  describe("signed in", () => {
    beforeAll(() => signIn(me.email));

    it.each([
      ["a date that does not exist", "adjustAction", { day: "2031-02-30" }, "Pick a date."],
      ["a date that is not a date", "adjustAction", { day: "yesterday" }, "Pick a date."],
      ["0 points", "adjustAction", { points: "0" }, POINTS],
      ["51 points", "adjustAction", { points: "51" }, POINTS],
      ["51 points taken away", "adjustAction", { direction: "take", points: "51" }, POINTS],
      ["a minus sign in the box", "adjustAction", { points: "-5" }, POINTS],
      ["1.5 points", "adjustAction", { points: "1.5" }, POINTS],
      ["an empty points box", "adjustAction", { points: "" }, POINTS],
      ["no Add or Take away", "adjustAction", { direction: "" }, "Pick Add points or Take points away."],
      ["no reason for points", "adjustAction", { note: "  " }, "Add a reason."],
      ["a bad PAX id", "adjustAction", { paxId: "x'; --" }, "That PAX is not here."],
      ["a bad request id", "adjustAction", { requestId: "" }, "Reload the page and try again."],
      ["no reason for a void", "voidAction", { reason: "" }, "Add a reason."],
      ["a bad entry id", "voidAction", { entryId: "x'; --" }, "That entry is not here."],
      ["a bad date to log", "logForPaxAction", { day: "2031-13-01" }, "Pick a date."],
      ["a bad challenge id", "logForPaxAction", { activityId: "x'; --" }, "Pick a challenge."],
      ["a bad AO id", "logForPaxAction", { aoId: "x'; --" }, "Pick an AO."],
      ["a bad amount to log", "logForPaxAction", { amount: "2,5" }, "Enter an amount above 0, like 3 or 2.5."],
      ["an amount for a one-tap line", "logForPaxAction", { amount: "5" }, "This one takes no amount. Leave the amount empty."],
      ["an empty name", "renameAction", { name: "   " }, "Enter a name."],
      ["a name that is too long", "renameAction", { name: "x".repeat(61) }, "Keep the name to 60 characters or fewer."],
      ["a status that does not exist", "setStatusAction", { status: "banned" }, "Pick a status."],
      ["a bad PAX id for a new link", "newLinkAction", { paxId: "" }, "That PAX is not here."],
      ["an empty roster box", "importRosterAction", { names: " \n  \n" }, "Paste at least one name."],
      [
        "a name that is too long to import",
        "importRosterAction",
        { names: `Fake Short ${tag}\n\n${"y".repeat(61)}\n` },
        "The name on line 3 is too long. Keep each name to 60 characters or fewer.",
      ],
      ["an empty AO name", "addAoAction", { name: "" }, "Enter a name."],
      ["an AO kind that does not exist", "addAoAction", { kind: "rooftop" }, "Pick a kind."],
      ["a bad AO id to change", "updateAoAction", { aoId: "x'; --" }, "That AO is not here."],
    ] as const)("returns a message and writes nothing for %s", async (_what, name, change, reason) => {
      const fields = { ...(await valid())[name], ...rid(), ...change };
      const before = await counts();
      const result = await actions[name](null, form(fields));
      expect(result).toEqual({ ok: false, reason });
      expect(await counts()).toEqual(before);
    });

    it("refuses a new name that another PAX already has, in any letter case", async () => {
      const a = await newPax("Taken");
      const b = await newPax("Other");
      const [named] = await db.select().from(pax).where(eq(pax.id, a));
      expect(
        await actions.renameAction(null, form({ paxId: b, name: named.name.toUpperCase() })),
      ).toEqual({ ok: false, reason: "Another PAX already has that name." });
    });

    it("saves one space between words, so a second space does not make a new name", async () => {
      const a = await newPax("Spaced Twin");
      const b = await newPax("Spaced Other");
      const [twin] = await db.select().from(pax).where(eq(pax.id, a));
      const spaced = twin.name.replaceAll(" ", " \t ");
      expect(await actions.renameAction(null, form({ paxId: b, name: spaced }))).toEqual({
        ok: false,
        reason: "Another PAX already has that name.",
      });
      expect(await actions.renameAction(null, form({ paxId: a, name: ` ${spaced} ` }))).toEqual({ ok: true });
      expect((await db.select().from(pax).where(eq(pax.id, a)))[0].name).toBe(twin.name);

      const other = `org-ao-spaced-${tag}`;
      await db.insert(ao).values({ id: other, name: `Org Spaced AO ${tag}` });
      const fields = { name: `Org  AO   ${tag}`, kind: "regular" };
      expect(await actions.addAoAction(null, form(fields))).toEqual({ ok: false, reason: AO_TAKEN });
      expect(await actions.updateAoAction(null, form({ aoId: other, ...fields }))).toEqual({ ok: false, reason: AO_TAKEN });
    });

    describe("an AO's meeting days", () => {
      const withDays = (fields: Record<string, string>, days: string[]) => {
        const f = form({ ...rid(), ...fields });
        for (const d of days) f.append("meetsOn", d);
        return f;
      };
      const saved = async (id: string) => (await db.select().from(ao).where(eq(ao.id, id)))[0].meetsOn;
      const AO_DAYS = `org-ao-days-${tag}`;
      const update = (days: string[]) =>
        actions.updateAoAction(null, withDays({ aoId: AO_DAYS, name: `Org Days AO ${tag}`, kind: "regular" }, days));
      beforeAll(async () => {
        await db.insert(ao).values({ id: AO_DAYS, name: `Org Days AO ${tag}` });
      });

      it("saves the ticked days, sorted and without repeats", async () => {
        expect(await update(["5", "1", "3", "1"])).toEqual({ ok: true });
        expect(await saved(AO_DAYS)).toEqual([1, 3, 5]);
      });

      it("saves all seven days when none is ticked, never null", async () => {
        expect(await update(["2"])).toEqual({ ok: true });
        expect(await update([])).toEqual({ ok: true });
        expect(await saved(AO_DAYS)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      });

      it("leaves days that are not set yet alone, so the AO import can still fill them", async () => {
        const id = `org-ao-unset-${tag}`;
        const f3OrgId = 990_417;
        await db.insert(ao).values({ id, name: `Org Unset AO ${tag}`, f3OrgId });
        const change = (days: string[]) =>
          actions.updateAoAction(null, withDays({ aoId: id, name: `Org Unset Renamed ${tag}`, kind: "regular", active: "on", daysUnset: "1" }, days));
        expect(await change([])).toEqual({ ok: true });
        expect((await db.select().from(ao).where(eq(ao.id, id)))[0]).toMatchObject({ name: `Org Unset Renamed ${tag}`, meetsOn: null });
        expect(await fillMeetingDays(db, new Map([[f3OrgId, [2, 4]]]))).toEqual({ filled: 1, kept: 0, notFound: 0 });
        expect(await saved(id)).toEqual([2, 4]);
        // A sheet opened before the import still says not set. Saving it keeps the filled days.
        expect(await change([])).toEqual({ ok: true });
        expect(await saved(id)).toEqual([2, 4]);

        // All seven ticked is "any day", and the import leaves that alone.
        await db.update(ao).set({ meetsOn: null }).where(eq(ao.id, id));
        expect(await change(["0", "1", "2", "3", "4", "5", "6"])).toEqual({ ok: true });
        expect(await fillMeetingDays(db, new Map([[f3OrgId, [2, 4]]]))).toEqual({ filled: 0, kept: 1, notFound: 0 });
        expect(await saved(id)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      });

      it("adds an AO with its days, or with all seven when none is ticked", async () => {
        expect(await actions.addAoAction(null, withDays({ name: `Org Added ${tag}`, kind: "regular" }, ["6", "0"]))).toEqual({ ok: true });
        expect(await actions.addAoAction(null, withDays({ name: `Org Added Any ${tag}`, kind: "regular" }, []))).toEqual({ ok: true });
        const rows = await db.select().from(ao).where(inArray(ao.name, [`Org Added ${tag}`, `Org Added Any ${tag}`]));
        expect(new Map(rows.map((r) => [r.name, r.meetsOn]))).toEqual(
          new Map([[`Org Added ${tag}`, [0, 6]], [`Org Added Any ${tag}`, [0, 1, 2, 3, 4, 5, 6]]]),
        );
      });

      it.each([
        ["a day past Saturday", ["7"]],
        ["a negative day", ["-1"]],
        ["a day that is not a number", ["monday"]],
        ["an empty day", [""]],
        ["a half day", ["1.5"]],
        ["more than seven days", ["0", "1", "2", "3", "4", "5", "6", "6"]],
      ])("refuses %s, and keeps what was saved", async (_what, days) => {
        expect(await update(["4"])).toEqual({ ok: true });
        expect(await update(days)).toEqual({ ok: false, reason: "Pick a weekday." });
        expect(await saved(AO_DAYS)).toEqual([4]);
      });
    });

    it("accepts a name of exactly 60 characters", async () => {
      const id = await newPax("Sixty");
      const sixty = `Fake ${tag} `.padEnd(60, "z");
      expect(await actions.renameAction(null, form({ paxId: id, name: sixty }))).toEqual({ ok: true });
    });

    it("refuses an AO name that is already here, in any letter case, when adding or renaming", async () => {
      const before = await counts();
      for (const name of [`Org AO ${tag}`, `ORG ao ${tag.toUpperCase()}`])
        expect(await actions.addAoAction(null, form({ name, kind: "regular" }))).toEqual({ ok: false, reason: AO_TAKEN });
      expect(await counts()).toEqual(before);

      const other = `org-ao-other-${tag}`;
      await db.insert(ao).values({ id: other, name: `Org Other AO ${tag}` });
      expect(
        await actions.updateAoAction(null, form({ aoId: other, name: `org ao ${tag}`, kind: "regular" })),
      ).toEqual({ ok: false, reason: AO_TAKEN });
      // Changing only the letter case of its own name is fine.
      expect(
        await actions.updateAoAction(null, form({ aoId: other, name: `ORG OTHER AO ${tag}`, kind: "regular", active: "on" })),
      ).toEqual({ ok: true });
    });
  });
});

describe("corrections", () => {
  beforeAll(() => signIn(me.email));

  it("logs for a PAX on a day outside their window, voids it with a reason, and adds points with a reason", async () => {
    const id = await newPax("Fix");
    const total = async () => (await totals(db, SEASON, [id])).at(0)?.points ?? 0;

    expect(await actions.logForPaxAction(null, form({ paxId: id, activityId: ACT, aoId: AO1, day: OLD_DAY, ...rid() })))
      .toEqual({ ok: true });
    const [logged] = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, id));
    expect(logged).toMatchObject({ source: "organizer", actor: `org:${me.id}`, activityDate: OLD_DAY, points: 1 });
    expect(await total()).toBe(1);

    expect(await actions.voidAction(null, form({ entryId: logged.id, reason: "wrong man", ...rid() }))).toEqual({ ok: true });
    const rows = await db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, id));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.kind === "void")).toMatchObject({ voidsId: logged.id, note: "wrong man", actor: `org:${me.id}`, points: -1 });
    expect(await total()).toBe(0);

    expect(await actions.adjustAction(null, form({ paxId: id, direction: "add", points: "3", day: TODAY, note: "recount", ...rid() })))
      .toEqual({ ok: true });
    expect(await total()).toBe(3);
    const [fix] = await db.select().from(ledgerEntry).where(eq(ledgerEntry.kind, "adjust")).orderBy(ledgerEntry.createdAt).limit(1);
    expect(fix.source).toBe("organizer");
  });

  it.each([
    ["add", " 5 ", 5],
    ["add", "+5", 5],
    ["take", "5", -5],
    ["take", "50", -50],
    ["add", "50", 50],
  ])("%s with %j in the box saves %i", async (direction, box, saved) => {
    const id = await newPax("Box");
    // Something to take from: a total cannot go below 0.
    if (direction === "take") await actions.adjustAction(null, form({ paxId: id, direction: "add", points: "50", day: TODAY, note: "start", ...rid() }));
    const before = (await totals(db, SEASON, [id])).at(0)?.points ?? 0;
    expect(await actions.adjustAction(null, form({ paxId: id, direction, points: box, day: TODAY, note: "box", ...rid() })))
      .toEqual({ ok: true });
    expect((await totals(db, SEASON, [id])).at(0)?.points).toBe(before + saved);
  });

  it("gives a PAX one post credit a day at an AO, because a second AO differing only in case cannot exist", async () => {
    const id = await newPax("Twice");
    const twin = `ORG AO ${tag.toUpperCase()}`;
    // The database refuses the twin whoever writes it, not only the actions.
    const refused = await db
      .insert(ao)
      .values({ id: `org-ao-twin-${tag}`, name: twin })
      .then(
        () => "saved",
        (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code,
      );
    expect(refused).toBe("23505");
    expect(await actions.addAoAction(null, form({ name: twin, kind: "regular" }))).toEqual({ ok: false, reason: AO_TAKEN });
    const named = await db.select({ id: ao.id }).from(ao).where(sql`lower(${ao.name}) = lower(${twin})`);
    expect(named).toEqual([{ id: AO1 }]);

    // Every AO with that name, logged twice on one day, still counts once.
    for (const place of [...named, ...named])
      await actions.logForPaxAction(null, form({ paxId: id, activityId: ACT, aoId: place.id, day: OLD_DAY, ...rid() }));
    expect((await totals(db, SEASON, [id])).at(0)?.points).toBe(1);
  });

  it("counts a retried correction once", async () => {
    const id = await newPax("Retry");
    const fields = { paxId: id, direction: "add", points: "4", day: TODAY, note: "same press twice", ...rid() };
    await actions.adjustAction(null, form(fields));
    await actions.adjustAction(null, form(fields));
    expect((await totals(db, SEASON, [id])).at(0)?.points).toBe(4);
  });

  // The form keeps the first press's request id until an answer comes back.
  it.each([
    ["points", { points: "7" }],
    ["direction", { direction: "take" }],
    ["day", { day: OLD_DAY }],
    ["reason", { note: "Fake other reason" }],
  ])("does not call a repeated correction saved when it was changed first: %s", async (_, change) => {
    const id = await newPax("Edited");
    const fields = { paxId: id, direction: "add", points: "5", day: TODAY, note: "Fake recount", ...rid() };
    const rows = () => db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, id));
    expect(await actions.adjustAction(null, form(fields))).toEqual({ ok: true });
    const before = await rows();
    expect(before).toHaveLength(1);
    expect(await actions.adjustAction(null, form({ ...fields, ...change }))).toEqual(FIRST_SAVED);
    // The first one sent again still saved, and the changed one is a new entry under a new id.
    expect(await actions.adjustAction(null, form(fields))).toEqual({ ok: true });
    expect(await rows()).toEqual(before);
    expect(await actions.adjustAction(null, form({ ...fields, ...change, ...rid() }))).toEqual({ ok: true });
    expect(await rows()).toHaveLength(2);
  });

  it.each([
    ["AO", { aoId: AO2 }],
    ["day", { day: TODAY }],
    ["note", { note: "Fake note" }],
  ])("does not call a repeated log saved when it was changed first: %s", async (_, change) => {
    const id = await newPax("Edited");
    const fields = { paxId: id, activityId: ACT, aoId: AO1, day: OLD_DAY, note: "", ...rid() };
    const rows = () => db.select().from(ledgerEntry).where(eq(ledgerEntry.paxId, id));
    expect(await actions.logForPaxAction(null, form(fields))).toEqual({ ok: true });
    const before = await rows();
    expect(before).toHaveLength(1);
    expect(await actions.logForPaxAction(null, form({ ...fields, ...change }))).toEqual(FIRST_SAVED);
    expect(await actions.logForPaxAction(null, form(fields))).toEqual({ ok: true });
    expect(await rows()).toEqual(before);
  });

  it.each([
    ["correction", actions.adjustAction, { direction: "add", points: "5", note: "Fake recount" }],
    ["log", actions.logForPaxAction, { activityId: ACT, aoId: AO1, note: "" }],
  ])("does not call a repeated %s saved when the first was voided since", async (_, action, entry) => {
    const id = await newPax("Voided");
    const fields = { paxId: id, day: OLD_DAY, ...entry, ...rid() };
    const points = async () => (await totals(db, SEASON, [id])).at(0)?.points ?? 0;
    expect(await action(null, form(fields))).toEqual({ ok: true });
    const paid = await points();
    const [first] = await db.select().from(ledgerEntry).where(eq(ledgerEntry.requestId, fields.requestId));
    expect(await actions.voidAction(null, form({ entryId: first.id, reason: "Fake mistake", ...rid() }))).toMatchObject({ ok: true });
    expect(await action(null, form(fields))).toEqual(VOIDED_SINCE);
    expect(await points()).toBe(0);
    // Sent under a new id, as the reopened form does, it counts again.
    expect(await action(null, form({ ...fields, ...rid() }))).toEqual({ ok: true });
    expect(await points()).toBe(paid);
  });

  it("a new link ends the old link, its code and the phone signed in with it", async () => {
    const id = await newPax("Lost");
    const oldLink = await reissueLink(db, id, "org:test");
    const code = await issueCode(db, id);
    await signInPhone(db, id);
    const phone = paxJar.get("ic_pax")!;
    expect((await currentPax())?.id).toBe(id);

    const result = await actions.newLinkAction(null, form({ paxId: id }));
    if (!result.ok) throw new Error(result.reason);

    expect(await findPax(db, oldLink, "link")).toBeUndefined();
    expect(await redeemCode(db, code)).toBeUndefined();
    expect(await findPax(db, phone, "session")).toBeUndefined();
    expect(await currentPax()).toBeUndefined();
    expect((await findPax(db, result.token, "link"))?.id).toBe(id);
    const [made] = await db.select().from(paxToken).where(eq(paxToken.tokenHash, hashSecret(result.token)));
    expect(made.createdBy).toBe(`org:${me.id}`);
  });

  it("hiding a PAX stops their link and their phone", async () => {
    const id = await newPax("Hidden");
    const link = await reissueLink(db, id, "org:test");
    expect(await actions.setStatusAction(null, form({ paxId: id, status: "hidden" }))).toEqual({ ok: true });
    expect(await findPax(db, link, "link")).toBeUndefined();
  });
});

describe("adjust", () => {
  const base = async () => ({ paxId: await newPax("Adj"), points: 2, day: TODAY, note: "recount", actor: "org:test", requestId: randomUUID() });

  it("needs a reason", async () => {
    const input = await base();
    for (const note of ["", "   "])
      expect(await adjust(db, { ...input, note }, NOW)).toEqual({ ok: false, reason: "Add a reason." });
    expect(await db.$count(ledgerEntry, eq(ledgerEntry.paxId, input.paxId))).toBe(0);
  });

  it.each([0, 51, -51, 1.5, Number.NaN])("refuses %s points", async (points) => {
    const input = await base();
    expect(await adjust(db, { ...input, points }, NOW)).toMatchObject({ ok: false });
    expect(await db.$count(ledgerEntry, eq(ledgerEntry.paxId, input.paxId))).toBe(0);
  });

  it.each([50, -50, 1, -1])("accepts %s points", async (points) => {
    const input = await base();
    if (points < 0) await adjust(db, { ...input, points: 50, requestId: randomUUID() }, NOW);
    expect(await adjust(db, { ...input, points }, NOW)).toMatchObject({ ok: true, repeated: false });
  });

  it("takes a total down to 0 and no further, and answers a retry of the last one as saved", async () => {
    const input = await base();
    const take = (points: number, requestId = randomUUID()) => adjust(db, { ...input, points, requestId }, NOW);
    const total = async () => (await totals(db, SEASON, [input.paxId])).at(0)?.points ?? 0;
    expect(await take(-1)).toEqual({ ok: false, reason: "There are no points to take away." });
    await take(6);
    expect(await take(-7)).toEqual({ ok: false, reason: "That would take the total below 0. Take away 6 or fewer." });
    expect(await total()).toBe(6);
    const last = randomUUID();
    expect(await take(-6, last)).toMatchObject({ ok: true, repeated: false });
    expect(await take(-6, last)).toMatchObject({ ok: true, repeated: true });
    expect(await total()).toBe(0);
  });

  it("adds points to a PAX an undo left below 0", async () => {
    const input = await base();
    const fix = (points: number) => adjust(db, { ...input, points, requestId: randomUUID() }, NOW);
    const added = await fix(3);
    if (!added.ok) throw new Error(added.reason);
    await fix(-3);
    await voidEntry(db, { entryId: added.entry.id, source: "organizer", actor: "org:test", note: "wrong man", requestId: randomUUID() });
    expect(await fix(2)).toMatchObject({ ok: true, repeated: false });
    expect((await totals(db, SEASON, [input.paxId])).at(0)?.points).toBe(-1);
  });

  it("two corrections at once cannot take a total below 0 together", async () => {
    const input = await base();
    await adjust(db, { ...input, points: 6 }, NOW);
    const both = await Promise.all([-4, -4].map((points) => adjust(db, { ...input, points, requestId: randomUUID() }, NOW)));
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect((await totals(db, SEASON, [input.paxId])).at(0)?.points).toBe(2);
  });

  it("refuses a day outside every season, a day to come, and a PAX who is not there", async () => {
    const input = await base();
    expect(await adjust(db, { ...input, day: "2019-01-01" }, NOW)).toEqual({ ok: false, reason: "That date is outside every challenge." });
    expect(await adjust(db, { ...input, day: "2031-02-01" }, NOW)).toEqual({ ok: false, reason: "Pick a date." });
    expect(await adjust(db, { ...input, paxId: "nobody" }, NOW)).toEqual({ ok: false, reason: "That PAX is not here." });
    expect(await db.$count(ledgerEntry, eq(ledgerEntry.paxId, input.paxId))).toBe(0);
  });

  it("will not let one request id be used for another PAX", async () => {
    const input = await base();
    await adjust(db, input, NOW);
    expect(await adjust(db, { ...input, paxId: await newPax("Else") }, NOW)).toEqual({ ok: false, reason: "That request was already used." });
  });
});

describe("roster import", () => {
  beforeAll(() => signIn(me.email));

  it("skips blanks, repeats and names already there, in any letter case, and gives each new PAX a working link", async () => {
    const [exists] = [`Fake Gamma ${tag}`];
    await db.insert(pax).values({ id: `org-g-${tag}`, name: exists });

    const result = await importRoster(
      db,
      [` Fake Alpha ${tag} `, "", "  ", `FAKE ALPHA ${tag}`, `Fake  Beta ${tag}`, `fake beta ${tag}`, exists.toLowerCase()],
      "org:test",
    );

    expect(result.added.map((a) => a.name)).toEqual([`Fake Alpha ${tag}`, `Fake Beta ${tag}`]);
    expect(result.skipped).toEqual([exists.toLowerCase()]);
    for (const a of result.added) {
      expect((await findPax(db, a.token, "link"))?.id).toBe(a.id);
      const stored = await db.select().from(paxToken).where(eq(paxToken.paxId, a.id));
      expect(stored).toHaveLength(1);
      expect(JSON.stringify(stored)).not.toContain(a.token);
      expect(stored[0]).toMatchObject({ kind: "link", createdBy: "org:test" });
    }
    const [row] = await db.select().from(pax).where(eq(pax.id, result.added[0].id));
    expect(row.status).toBe("active");

    // Pasting the same box again adds nobody.
    const again = await importRoster(db, [`Fake Alpha ${tag}`, `fake beta ${tag}`], "org:test");
    expect(again.added).toEqual([]);
    expect(again.skipped).toHaveLength(2);
  });

  it("the action returns the links once, and the roster box reaches the same code", async () => {
    const result = await actions.importRosterAction(null, form({ names: `Fake Delta ${tag}\r\n\r\nfake delta ${tag}\nFake Echo ${tag}\n` }));
    if (!result.ok) throw new Error(result.reason);
    expect(result.added.map((a) => a.name)).toEqual([`Fake Delta ${tag}`, `Fake Echo ${tag}`]);
    expect(result.skipped).toEqual([]);
  });
});
