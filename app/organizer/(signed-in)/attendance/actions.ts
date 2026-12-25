"use server";

import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { acceptRemovals, keyTest, keyTestRange, syncRange, unlinkedUsers } from "@/app/lib/attendance";
import { runAttendanceSync } from "@/app/lib/attendance-run";
import type { Candidate, KeyTest } from "@/app/lib/attendance-checks";
import { requireOrganizer } from "@/app/lib/auth";
import { localToday } from "@/app/lib/dates";
import { attendanceSource, missingKeyText } from "@/app/lib/f3-bigquery";
import { region } from "@/app/lib/region";
import { addFromF3, NAME_MAX } from "@/app/lib/roster";
import { currentSeason } from "@/app/lib/season";
import { getDb } from "@/db/client";
import { eventAttendance, pax, season } from "@/db/schema";

// Every action here parses its input first, then asks who is calling, then
// touches the database or F3 Nation. The schemas are not exported: a "use
// server" file may export only async functions.
const id = (message: string) => z.string(message).regex(/^[\w-]{1,64}$/, message);
const requestId = id("Reload the page and try again.");
const paxId = id("Pick a PAX.");
// F3 user ids are positive whole numbers that fit a Postgres integer.
const f3UserId = z
  .string("That F3 user is not here.")
  .regex(/^[1-9]\d{0,9}$/, "That F3 user is not here.")
  .transform(Number)
  .refine((n) => n <= 2_147_483_647, "That F3 user is not here.");
const f3Name = z
  .string("Enter a name.")
  .transform((n) => n.trim().replace(/\s+/g, " "))
  .pipe(z.string().min(1, "Enter a name.").max(NAME_MAX, `Keep the name to ${NAME_MAX} characters or fewer.`));
const fingerprint = z.string("Reload the page and try again.").regex(/^[0-9a-f]{64}$/, "Reload the page and try again.");
// Phase 11 adds "on". Until then only these two can be picked.
const mode = z.enum(["off", "shadow"], "Pick Off or Shadow.");

type Failed = { ok: false; reason: string };
export type Done<T = object> = ({ ok: true } & T) | Failed;
const fail = (e: z.ZodError): Failed => ({ ok: false, reason: e.issues[0].message });
const noKey = (name: Parameters<typeof missingKeyText>[0]): Failed => ({
  ok: false,
  reason: name === "f3" ? missingKeyText(name) : `${missingKeyText(name)} It goes in the server's settings (SSM) as ${name}.`,
});

/** Today in the season's time zone. */
const today = async () => localToday((await currentSeason(getDb()))?.timezone ?? region.timezone);

/** Postgres error 23505 is a unique index refusing a repeat. */
function isRepeat(e: unknown) {
  return (e as { cause?: { code?: string } })?.cause?.code === "23505" || (e as { code?: string })?.code === "23505";
}

export async function setModeAction(_: unknown, form: FormData): Promise<Done> {
  const input = z.object({ seasonId: id("That season is not here."), mode, requestId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const rows = await getDb()
    .update(season)
    // The banner counts a missing run from a real switch, not from a save that changed nothing.
    .set({
      autopilot: input.data.mode,
      autopilotSince: sql`case when ${season.autopilot} = ${input.data.mode} then ${season.autopilotSince} else now() end`,
    })
    // A season already crediting is changed only by the Phase 11 switch.
    .where(and(eq(season.id, input.data.seasonId), ne(season.autopilot, "on")))
    .returning({ id: season.id });
  if (!rows.length) return { ok: false, reason: "That season is not here." };
  revalidatePath("/organizer", "layout");
  return { ok: true };
}

export type RunDone = Done<{ workouts: number; added: number; removed: number }>;

/**
 * The nightly sync, run now. It does not run the awards, and writes no ledger
 * row. Two runs at once are safe: the sync takes a database lock.
 */
export async function runSyncAction(_: unknown, form: FormData): Promise<RunDone> {
  const input = z.object({ requestId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const db = getDb();
  const { body } = await runAttendanceSync(db, await currentSeason(db));
  // A failed run is recorded too, and the page shows it.
  revalidatePath("/organizer", "layout");
  if (!body.ran) return { ok: false, reason: String(body.reason ?? body.error) };
  return { ok: true, workouts: Number(body.workouts), added: Number(body.added), removed: Number(body.removed) };
}

export type KeyTestDone = Done<KeyTest & { from: string; to: string }>;

/** Reads the last 30 days from F3 Nation on the server and returns totals only. */
export async function keyTestAction(_: unknown, form: FormData): Promise<KeyTestDone> {
  const input = z.object({ requestId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const source = attendanceSource();
  if (!source.api) return noKey(source.missing);
  const range = keyTestRange(await today());
  const result = await keyTest(source.api, range);
  return result.ok ? { ...result, ...range } : result;
}

export type FindDone = Done<{ candidates: Candidate[] }>;

/** F3 names at the last 14 days of workouts that no PAX is linked to. Nothing is stored. */
export async function findF3NamesAction(_: unknown, form: FormData): Promise<FindDone> {
  const input = z.object({ requestId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const source = attendanceSource();
  if (!source.api) return noKey(source.missing);
  return unlinkedUsers(getDb(), source.api, syncRange(await today()));
}

/** Links one PAX to one F3 user, as an organizer confirmed. A PAX already linked is unlinked first. */
export async function linkPaxAction(_: unknown, form: FormData): Promise<Done> {
  const input = z.object({ paxId, f3UserId, requestId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const db = getDb();
  try {
    const rows = await db
      .update(pax)
      .set({ f3UserId: input.data.f3UserId })
      .where(and(eq(pax.id, input.data.paxId), isNull(pax.f3UserId)))
      .returning({ id: pax.id });
    if (rows.length) {
      revalidatePath("/organizer", "layout");
      return { ok: true };
    }
  } catch (e) {
    if (isRepeat(e)) return { ok: false, reason: "That F3 user is already linked to another PAX." };
    throw e;
  }
  const [who] = await db.select({ f3UserId: pax.f3UserId }).from(pax).where(eq(pax.id, input.data.paxId));
  if (!who) return { ok: false, reason: "That PAX is not here." };
  // A second press of the same link finds it done.
  if (who.f3UserId === input.data.f3UserId) return { ok: true };
  return { ok: false, reason: "That PAX is already linked to another F3 user. Unlink them first." };
}

export type AddDone = Done<{ name: string; token: string }>;

/** Adds someone from F3 Nation who is not on the roster, linked, with a personal link shown once. */
export async function addF3PaxAction(_: unknown, form: FormData): Promise<AddDone> {
  const input = z.object({ f3UserId, name: f3Name, requestId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const result = await addFromF3(getDb(), { userId: input.data.f3UserId, name: input.data.name }, actor);
  if (result.ok) revalidatePath("/organizer", "layout");
  return result;
}

/** Ends a link made by mistake. Their attendance rows are marked removed, so none is credited. */
export async function unlinkPaxAction(_: unknown, form: FormData): Promise<Done> {
  const input = z.object({ paxId, requestId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const found = await getDb().transaction(async (tx) => {
    const rows = await tx.update(pax).set({ f3UserId: null }).where(eq(pax.id, input.data.paxId)).returning({ id: pax.id });
    if (!rows.length) return false;
    await tx
      .update(eventAttendance)
      .set({ removedAt: sql`now()` })
      .where(and(eq(eventAttendance.paxId, input.data.paxId), isNull(eventAttendance.removedAt)));
    return true;
  });
  if (!found) return { ok: false, reason: "That PAX is not here." };
  revalidatePath("/organizer", "layout");
  return { ok: true };
}

/**
 * Accepts the held removals an organizer was shown, once. The next run
 * removes exactly that set. If the set has changed by then, it holds the new one.
 */
export async function acceptRemovalsAction(_: unknown, form: FormData): Promise<Done> {
  const input = z.object({ fingerprint, requestId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  if (!(await acceptRemovals(getDb(), input.data.fingerprint, actor)))
    return { ok: false, reason: "That list has changed since this page loaded. Reload the page to see the new one." };
  revalidatePath("/organizer", "layout");
  return { ok: true };
}
