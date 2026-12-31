"use server";

import { and, eq, isNull, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { acceptRemovals, findRange, keyTest, keyTestRange, unlinkedUsers } from "@/app/lib/attendance";
import { creditBack, creditPieces, creditSummary, onProblem, previewCredits, type CreditPreview, type CreditReport } from "@/app/lib/attendance-credit";
import { runAttendanceSync } from "@/app/lib/attendance-run";
import type { Candidate, KeyTest } from "@/app/lib/attendance-checks";
import { requireOrganizer } from "@/app/lib/auth";
import { isRealDate, localToday } from "@/app/lib/dates";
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
const mode = z.enum(["off", "shadow", "on"], "Pick Off, Shadow or On.");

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
  const result = await getDb().transaction(async (tx): Promise<Done> => {
    // Held to the end, so On is judged on the mode it replaces.
    const [s] = await tx.select().from(season).where(eq(season.id, input.data.seasonId)).for("no key update");
    if (!s) return { ok: false, reason: "That season is not here." };
    // The banner counts a missing run from a real switch, not from a save that changed nothing.
    if (s.autopilot === input.data.mode) return { ok: true };
    const problem = input.data.mode === "on" ? await onProblem(tx, s) : null;
    if (problem) return { ok: false, reason: problem };
    await tx.update(season).set({ autopilot: input.data.mode, autopilotSince: sql`now()` }).where(eq(season.id, s.id));
    return { ok: true };
  });
  if (result.ok) revalidatePath("/organizer", "layout");
  return result;
}

export type RunDone = Done<{ workouts: number; added: number; removed: number; credits?: string }>;

/**
 * The nightly sync, run now, without the nightly check of everyone's awards. It
 * writes ledger rows in on mode only. Two runs at once are safe: the sync takes
 * a database lock, and each PAX is credited under their own.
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
  const done = { ok: true, workouts: Number(body.workouts), added: Number(body.added), removed: Number(body.removed) } as const;
  if (body.mode !== "on") return done;
  const [credited, voided, failed] = [Number(body.credited), Number(body.voided), Number(body.failed)];
  return { ...done, credits: creditSummary({ credited, voided, failed }) };
}

/** One piece of the season done, and the first day of the next piece, or null after the last. */
export type PieceDone<T> = ({ next: string | null } & T) | Failed;

const pieceInput = z.object({
  seasonId: id("That season is not here."),
  from: z.string("Reload the page and try again.").refine(isRealDate, "Reload the page and try again."),
});

/** The F3 source and the piece of the running season that starts on `from`, or why not. */
async function pieceOf(input: z.infer<typeof pieceInput>, modes: readonly string[]) {
  const s = await currentSeason(getDb());
  if (s?.id !== input.seasonId) return { ok: false, reason: "That season is not running." } as const;
  if (!modes.includes(s.autopilot)) return { ok: false, reason: `The mode is not ${modes.includes("shadow") ? "Shadow or On" : "On"}. Reload the page.` } as const;
  const source = attendanceSource();
  if (!source.api) return noKey(source.missing);
  const pieces = creditPieces(s, localToday(s.timezone));
  const i = pieces.findIndex((p) => p.from === input.from);
  if (i < 0) return { ok: false, reason: "Reload the page and try again." } as const;
  return { ok: true, api: source.api, piece: pieces[i], next: pieces[i + 1]?.from ?? null } as const;
}

/** What Credit back would add for one piece of the season. It changes no points; too many removals are held for the page to show. */
export async function previewCreditsAction(_: unknown, form: FormData): Promise<PieceDone<CreditPreview>> {
  const input = pieceInput.safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const p = await pieceOf(input.data, ["shadow", "on"]);
  if (!p.ok) return p;
  const result = await previewCredits(getDb(), p.api, input.data.seasonId, p.piece);
  if (!result.ok) revalidatePath("/organizer", "layout");
  return result.ok ? { ...result, next: p.next } : result;
}

/** Credits one piece of the season from its backblasts, in on mode only. A second press adds nothing. */
export async function creditBackAction(_: unknown, form: FormData): Promise<PieceDone<{ ok: true } & CreditReport>> {
  const input = pieceInput.safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const p = await pieceOf(input.data, ["on"]);
  if (!p.ok) return p;
  const result = await creditBack(getDb(), p.api, input.data.seasonId, p.piece);
  // Held removals show on the page too.
  revalidatePath("/organizer", "layout");
  return result.ok ? { ...result, next: p.next } : result;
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
  return unlinkedUsers(getDb(), source.api, findRange(source.api, await today()));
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
      .set({ f3UserId: input.data.f3UserId, f3LinkOff: false })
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

/** Ends a link made by mistake, and keeps the nightly run from making it again. Their attendance rows are marked removed, so none is credited. */
export async function unlinkPaxAction(_: unknown, form: FormData): Promise<Done> {
  const input = z.object({ paxId, requestId }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const found = await getDb().transaction(async (tx) => {
    const rows = await tx.update(pax).set({ f3UserId: null, f3LinkOff: true }).where(eq(pax.id, input.data.paxId)).returning({ id: pax.id });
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
