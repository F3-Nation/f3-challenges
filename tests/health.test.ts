import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { banner, bannerText, entriesFrom, statusOf } from "@/app/lib/backup-status";
import { GET as health } from "@/app/api/health/route";
import { POST as heartbeatPost } from "@/app/api/ops/heartbeat/route";
import { getDb } from "@/db/client";
import { heartbeat } from "@/db/schema";

const db = getDb();
const SECRET = "test-ops-secret-0123456789";
const post = (body: unknown, auth?: string) =>
  heartbeatPost(
    new Request("http://localhost/api/ops/heartbeat", {
      method: "POST",
      headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
const row = async () => (await db.select().from(heartbeat).where(eq(heartbeat.job, "backup")))[0];
const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000);

let kept: string | undefined;
beforeEach(() => {
  kept = process.env.OPS_SECRET;
  process.env.OPS_SECRET = SECRET;
});
afterEach(() => {
  if (kept === undefined) delete process.env.OPS_SECRET;
  else process.env.OPS_SECRET = kept;
});

describe("POST /api/ops/heartbeat", () => {
  it("refuses everything when OPS_SECRET is unset, even an empty bearer", async () => {
    delete process.env.OPS_SECRET;
    expect((await post({ job: "backup" }, "Bearer ")).status).toBe(401);
    expect((await post({ job: "backup" }, `Bearer ${SECRET}`)).status).toBe(401);
    expect((await post({ job: "backup" })).status).toBe(401);
  });

  it("refuses a missing or wrong bearer token and writes nothing", async () => {
    await db.delete(heartbeat).where(eq(heartbeat.job, "wrongauth"));
    const statuses: number[] = [];
    for (const auth of [undefined, "Bearer nope", SECRET, `Basic ${SECRET}`, `Bearer ${SECRET}x`]) {
      statuses.push((await post({ job: "wrongauth" }, auth)).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401]);
    expect(await db.$count(heartbeat, eq(heartbeat.job, "wrongauth"))).toBe(0);
  });

  it("parses the body before writing: a bad job name, an oversized detail and bad JSON are 400", async () => {
    const statuses: number[] = [];
    for (const body of [{ job: "Bad Name" }, { job: "" }, { job: "backup", detail: "x".repeat(301) }, {}, "not json"]) {
      statuses.push((await post(body, `Bearer ${SECRET}`)).status);
    }
    expect(statuses).toEqual([400, 400, 400, 400, 400]);
  });

  it("upserts the one row for a job and answers 204", async () => {
    const first = await post({ job: "backup", detail: "live: 5|41|39|abc" }, `Bearer ${SECRET}`);
    expect(first.status).toBe(204);
    const a = await row();
    expect(a.detail).toBe("live: 5|41|39|abc");
    await new Promise((r) => setTimeout(r, 20));
    expect((await post({ job: "backup", detail: "live: 5|50|44|def" }, `Bearer ${SECRET}`)).status).toBe(204);
    const b = await row();
    expect(b.detail).toBe("live: 5|50|44|def");
    expect(b.at.getTime()).toBeGreaterThan(a.at.getTime());
    expect(await db.$count(heartbeat, eq(heartbeat.job, "backup"))).toBe(1);
  });
});

describe("GET /api/health", () => {
  it("is ok with a recent backup, and says nothing about PAX", async () => {
    await post({ job: "backup", detail: "live: 5|41|39|abc" }, `Bearer ${SECRET}`);
    const res = await health();
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["backupAgeHours", "database", "ok"]);
    expect(body).toMatchObject({ ok: true, database: true, backupAgeHours: 0 });
  });

  it("is not ok when the last backup is more than 26 hours old", async () => {
    await db.update(heartbeat).set({ at: hoursAgo(27) }).where(eq(heartbeat.job, "backup"));
    const res = await health();
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, database: true, backupAgeHours: 27 });
    await db.update(heartbeat).set({ at: hoursAgo(25) }).where(eq(heartbeat.job, "backup"));
    expect(await (await health()).json()).toMatchObject({ ok: true, backupAgeHours: 25 });
  });

  it("is not ok when no backup has ever reported in", async () => {
    await db.delete(heartbeat).where(eq(heartbeat.job, "backup"));
    expect(await (await health()).json()).toMatchObject({ ok: false, database: true, backupAgeHours: null });
  });
});

describe("the organizer banner text", () => {
  const now = new Date("2027-01-10T12:00:00Z");
  const at = (h: number) => new Date(now.getTime() - h * 3_600_000);

  it("reads the entry count from the job's report", () => {
    expect(entriesFrom("live: 5|214|190|abc")).toBe(214);
    expect(entriesFrom("something else")).toBeNull();
    expect(entriesFrom(null)).toBeNull();
  });

  it("says how long ago and how many entries, and goes red after 26 hours", () => {
    expect(bannerText(statusOf({ at: at(5.9), detail: "live: 5|214|190|abc" }, now))).toBe("Last tested backup: 5 hours ago, 214 entries.");
    expect(statusOf({ at: at(26), detail: null }, now).stale).toBe(false);
    expect(statusOf({ at: at(26.1), detail: null }, now).stale).toBe(true);
    expect(bannerText(statusOf({ at: at(1.5), detail: null }, now))).toBe("Last tested backup: 1 hour ago.");
    expect(bannerText(statusOf(undefined, now))).toBe("No tested backup has reported in yet.");
    expect(statusOf(undefined, now).stale).toBe(true);
  });

  it("says 1 entry, not 1 entries", () => {
    expect(bannerText(statusOf({ at: at(3), detail: "live: 1|1|1|abc" }, now))).toBe("Last tested backup: 3 hours ago, 1 entry.");
    expect(bannerText(statusOf({ at: at(0.5), detail: "live: 1|0|0|abc" }, now))).toBe("Last tested backup: under an hour ago, 0 entries.");
  });

  it("ends each sentence before the red warning starts the next", () => {
    expect(banner(statusOf({ at: at(27), detail: "live: 12|214|300|abc" }, now))).toEqual({
      red: true,
      text: "Last tested backup: 27 hours ago, 214 entries. Check the nightly backup before anything else.",
    });
    expect(banner(statusOf({ at: at(27), detail: null }, now)).text).toBe(
      "Last tested backup: 27 hours ago. Check the nightly backup before anything else.",
    );
    expect(banner(statusOf(undefined, now)).text).toBe(
      "No tested backup has reported in yet. Check the nightly backup before anything else.",
    );
    expect(banner("unreadable")).toEqual({
      red: true,
      text: "The backup status could not be read. Check the nightly backup before anything else.",
    });
    expect(banner(statusOf({ at: at(5), detail: "live: 5|214|190|abc" }, now))).toEqual({
      red: false,
      text: "Last tested backup: 5 hours ago, 214 entries.",
    });
  });
});
