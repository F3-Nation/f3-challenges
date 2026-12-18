"use server";

import { refresh, revalidatePath } from "next/cache";
import { z } from "zod";
import { NEW_DAY } from "@/app/lib/dates";
import { credit, totals, voidEntry } from "@/app/lib/ledger";
import { amountText, progressText } from "@/app/lib/log-lines";
import { seasonToday } from "@/app/lib/log-view";
import { currentPax } from "@/app/lib/pax-session";
import { addProgress, settleProgress } from "@/app/lib/progress";
import { getDb } from "@/db/client";
import { activity } from "@/db/schema";
import { eq } from "drizzle-orm";

// Not exported: a "use server" file may export only async functions.
const id = (message: string) => z.string(message).regex(/^[\w-]{1,64}$/, message);
// The date the page was drawn for. A page from a day that has passed is refused.
const viewDay = z.iso.date("Reload the page and try again.");
const LogInput = z.object({
  activityId: id("Pick a challenge."),
  aoId: id("Pick an AO.").optional(), // the form leaves it out when not asked
  day: z.iso.date("Pick a date."),
  note: z.string().max(500, "Keep the note under 500 characters.").optional(),
  requestId: id("Reload the page and try again."),
  viewDay,
});
// The box is read as text: z.coerce.number() turns an empty box into 0. Up to
// two decimals, for 2.5 miles. The most at a time is the target, checked later.
const AMOUNT = "Enter an amount above 0, like 3 or 2.5.";
const amount = z
  .string(AMOUNT)
  .trim()
  .regex(/^\d{1,6}(\.\d{1,2})?$/, AMOUNT)
  .transform(Number)
  .refine((n) => n > 0, AMOUNT);
const ProgressInput = z.object({
  activityId: id("Pick a challenge."),
  amount,
  day: z.iso.date("Pick a date."),
  note: z.string().max(500, "Keep the note under 500 characters.").optional(),
  requestId: id("Reload the page and try again."),
  viewDay,
});
const UndoInput = z.object({
  entryId: id("That entry is not here."),
  requestId: id("Reload the page and try again."),
  viewDay,
});

export type LogResult =
  | {
      ok: true;
      entryId: string;
      name: string;
      day: string;
      points: number;
      total: number;
      repeated: boolean;
      /** For a counter: "72 of 100 miles", and whether this amount reached the target. */
      progress?: { text: string; reached: boolean };
    }
  | { ok: false; reason: string };
export type UndoResult = { ok: true; total: number } | { ok: false; reason: string };

const SIGN_IN = "Open your personal link first.";

/**
 * The guard against crediting a day that has passed. A page restored by Back, a
 * tap in flight at midnight, or a missed event all arrive here with the old
 * view's date. The refusal also sends today's view back with the answer.
 */
async function isNewDay(day: string) {
  if (day === (await seasonToday(getDb()))) return false;
  refresh();
  return true;
}

async function totalFor(paxId: string, seasonId: string) {
  return (await totals(getDb(), seasonId, [paxId])).at(0)?.points ?? 0;
}

/** The PAX comes from the cookie. A paxId in the form is ignored. */
export async function logActivity(_: unknown, form: FormData): Promise<LogResult> {
  const input = LogInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { ok: false, reason: input.error.issues[0].message };

  const pax = await currentPax();
  if (!pax) return { ok: false, reason: SIGN_IN };
  const { viewDay, ...entry } = input.data;
  if (await isNewDay(viewDay)) return { ok: false, reason: NEW_DAY };
  const db = getDb();
  const result = await credit(db, {
    ...entry,
    paxId: pax.id,
    source: "pax",
    actor: `pax:${pax.id}`,
  });
  if (!result.ok) return result;

  const [named] = await db
    .select({ name: activity.name })
    .from(activity)
    .where(eq(activity.id, result.entry.activityId ?? input.data.activityId));
  revalidatePath("/");
  revalidatePath("/log");
  revalidatePath("/me");
  return {
    ok: true,
    entryId: result.entry.id,
    name: named?.name ?? "Entry",
    day: result.entry.activityDate,
    points: result.entry.points,
    total: await totalFor(pax.id, result.entry.seasonId),
    repeated: result.repeated,
  };
}

/** An amount for a counter. Reaching the target pays its points once. */
export async function logProgress(_: unknown, form: FormData): Promise<LogResult> {
  const input = ProgressInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { ok: false, reason: input.error.issues[0].message };

  const pax = await currentPax();
  if (!pax) return { ok: false, reason: SIGN_IN };
  const { viewDay, ...entry } = input.data;
  if (await isNewDay(viewDay)) return { ok: false, reason: NEW_DAY };
  const db = getDb();
  const result = await addProgress(db, {
    ...entry,
    paxId: pax.id,
    source: "pax",
    actor: `pax:${pax.id}`,
  });
  if (!result.ok) return result;

  const [named] = await db.select({ name: activity.name }).from(activity).where(eq(activity.id, input.data.activityId));
  revalidatePath("/");
  revalidatePath("/log");
  revalidatePath("/me");
  return {
    ok: true,
    entryId: result.entry.id,
    name: `${named?.name ?? "Entry"}, ${amountText(result.entry.quantity)} ${result.unit}`,
    day: result.entry.activityDate,
    points: result.awarded ? (result.award?.points ?? 0) : 0,
    total: await totalFor(pax.id, result.entry.seasonId),
    repeated: result.repeated,
    progress: {
      text: progressText({ soFar: result.soFar, target: result.target, unit: result.unit }),
      reached: result.awarded,
    },
  };
}

/** Undo is the PAX's own taps only, inside the log window. */
export async function undoEntry(_: unknown, form: FormData): Promise<UndoResult> {
  const input = UndoInput.safeParse(Object.fromEntries(form));
  if (!input.success) return { ok: false, reason: input.error.issues[0].message };

  const pax = await currentPax();
  if (!pax) return { ok: false, reason: SIGN_IN };
  if (await isNewDay(input.data.viewDay)) return { ok: false, reason: NEW_DAY };
  const result = await voidEntry(getDb(), {
    entryId: input.data.entryId,
    requestId: input.data.requestId,
    source: "pax",
    actor: `pax:${pax.id}`,
    onlyOwn: { paxId: pax.id },
    // Undoing an amount that drops below the target takes the award back with it.
    then: settleProgress,
  });
  if (!result.ok) return result;

  revalidatePath("/");
  revalidatePath("/log");
  revalidatePath("/me");
  return { ok: true, total: await totalFor(pax.id, result.entry.seasonId) };
}

/** Sends the page back drawn for today, and says which day that is. */
export async function showToday(): Promise<string> {
  refresh();
  return seasonToday(getDb());
}
