"use server";

import { and, eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ADJUST_MAX, adjust } from "@/app/lib/adjust";
import { requireOrganizer } from "@/app/lib/auth";
import { newId } from "@/app/lib/ids";
import {
  type AwardChanges,
  evaluateAwardsAfterLog,
  GAUNTLET_LIST_REFUSED,
  gauntletListOpen,
  lockGauntletMonths,
  settleVoid,
  voidText,
} from "@/app/lib/awards";
import { credit, type LedgerRow, type Result, voidEntry } from "@/app/lib/ledger";
import { addProgress, amountField } from "@/app/lib/progress";
import { currentSeason } from "@/app/lib/season";
import { reissueLink } from "@/app/lib/pax-session";
import { NAME_MAX, ROSTER_MAX, importRoster } from "@/app/lib/roster";
import { getDb } from "@/db/client";
import { ao, ledgerEntry, pax } from "@/db/schema";

// Every action here parses its input first, then asks who is calling, then
// touches the database. The schemas are not exported: a "use server" file may
// export only async functions.
const id = (message: string) => z.string(message).regex(/^[\w-]{1,64}$/, message);
const requestId = id("Reload the page and try again.");
const day = z.iso.date("Pick a date.");
const reason = (message: string) => z.string(message).trim().min(1, message).max(500, "Keep it under 500 characters.");
// One space between words, as the roster saves it: the unique indexes would take
// "Fake  Alpha" as a second name beside "Fake Alpha", and both look the same.
const name = z
  .string("Enter a name.")
  .overwrite((v) => v.replace(/\s+/g, " ").trim())
  .min(1, "Enter a name.")
  .max(NAME_MAX, `Keep the name to ${NAME_MAX} characters or fewer.`);
// The box takes a positive number, and Add or Take away gives the sign, because
// the iPhone number pad has no minus key. A box left empty is "", and Number("")
// is 0, so the digits are checked first. " 5 " and "+5" are 5.
const POINTS = `Enter a whole number from 1 to ${ADJUST_MAX}. To take points away, pick Take points away.`;
const direction = z.enum(["add", "take"], "Pick Add points or Take points away.");
const points = z.string(POINTS).trim().regex(/^\+?\d{1,3}$/, POINTS).transform(Number);
const aoKind = z.enum(["regular", "black_ops", "outpost"], "Pick a kind.");
// A checkbox is sent as "on" when ticked and left out when not.
const ticked = z.string().optional().transform((v) => v !== undefined);
// The weekdays an AO meets, one checkbox each, 0 = Sunday. Sorted, no repeats.
// None ticked saves all seven: null means "not set yet", which the AO import
// fills, and an organizer's "any day" must not be overwritten by it.
// updateAoAction leaves the days alone when the sheet showed them not set and none is ticked.
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const meetsOn = z
  .array(z.string("Pick a weekday.").regex(/^[0-6]$/, "Pick a weekday.").transform(Number))
  .max(7, "Pick a weekday.")
  .transform((days) => (days.length ? [...new Set(days)].sort((a, b) => a - b) : ALL_DAYS));

/**
 * `revert`: fields the form puts back to their saved state, because nothing was saved.
 * `savedBefore`: an earlier press of this form saved something else.
 */
type Failed = { ok: false; reason: string; revert?: string[]; savedBefore?: true };
export type Done<T = object> = ({ ok: true } & T) | Failed;
const fail = (e: z.ZodError): Failed => ({ ok: false, reason: e.issues[0].message });
const NAME_TAKEN = "Another PAX already has that name.";
const AO_TAKEN = "An AO with that name is already here. Letter case does not make it a new name.";

/** Postgres error 23505 is a unique index refusing a repeat. */
function isRepeat(e: unknown) {
  return (e as { cause?: { code?: string } })?.cause?.code === "23505" || (e as { code?: string })?.code === "23505";
}

export type ImportResult = Done<{ added: { name: string; token: string }[]; skipped: string[] }>;

export async function importRosterAction(_: unknown, form: FormData): Promise<ImportResult> {
  const input = z
    .object({
      names: z
        .string("Paste at least one name.")
        .transform((text, ctx) => {
          // Spaced as importRoster stores it, so the length checked is the length kept.
          const lines = text.split(/\r?\n/).map((l) => l.trim().replace(/\s+/g, " "));
          const long = lines.findIndex((l) => l.length > NAME_MAX);
          if (long >= 0) {
            ctx.addIssue({ code: "custom", message: `The name on line ${long + 1} is too long. Keep each name to ${NAME_MAX} characters or fewer.` });
            return z.NEVER;
          }
          return lines.filter(Boolean);
        })
        .pipe(
          z
            .array(z.string())
            .min(1, "Paste at least one name.")
            .max(ROSTER_MAX, `Paste at most ${ROSTER_MAX} names at a time.`),
        ),
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const result = await importRoster(getDb(), input.data.names, actor);
  revalidatePath("/organizer");
  return { ok: true, added: result.added.map(({ name, token }) => ({ name, token })), skipped: result.skipped };
}

export type VoidResult = Done<{ awards?: string }>;

export async function voidAction(_: unknown, form: FormData): Promise<VoidResult> {
  const input = z
    .object({ entryId: id("That entry is not here."), reason: reason("Add a reason."), requestId })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  let changes: AwardChanges | null = null;
  const result = await voidEntry(getDb(), {
    entryId: input.data.entryId,
    requestId: input.data.requestId,
    note: input.data.reason,
    source: "organizer",
    actor,
    // Voiding an amount that drops below the target, or a post a 6 Pack or
    // Gauntlet used, takes that award back with it. An award voided here is
    // never paid again by the evaluator, but another award the PAX's posts
    // earn may pay in its place, and the answer says so.
    then: async (tx, voided) => void (changes = await settleVoid(tx, voided)),
  });
  if (!result.ok) return result;
  revalidatePath("/organizer", "layout");
  return { ok: true, awards: voidNotice(changes) };
}

/** What a void changed in the awards: what was taken back with it, then what paid in its place. */
function voidNotice(changes: AwardChanges | null): string | undefined {
  return changes ? voidText(changes, "did") : undefined;
}

const FIRST_SAVED = "Your first press saved, so this change did not. Close this and check History. To add another entry, open this form again.";
const VOIDED_SINCE = "Your first press saved, but that entry was voided since, so nothing was added. To add it again, close this and open this form again.";

/**
 * The refusal when this request id already wrote a row that is not what was
 * sent now, or null: the answer to the first press was lost, and the form was
 * changed, or the row voided, before the second. The ledger answers any repeat
 * of an id with the row it has, so without this the form would say it saved.
 */
async function editedRetry(result: Result, paxId: string, requestId: string, sent: Partial<LedgerRow>): Promise<Failed | null> {
  if (result.ok && !result.repeated) return null;
  const [first] = await getDb()
    .select()
    .from(ledgerEntry)
    .where(and(eq(ledgerEntry.requestId, requestId), eq(ledgerEntry.paxId, paxId)));
  if (!first) return null;
  const same = (Object.keys(sent) as (keyof LedgerRow)[]).every((k) => first[k] === sent[k]);
  const [voided] = await getDb().select({ id: ledgerEntry.id }).from(ledgerEntry).where(eq(ledgerEntry.voidsId, first.id));
  if (same && !voided) return null;
  revalidatePath("/organizer", "layout");
  return { ok: false, reason: same ? VOIDED_SINCE : FIRST_SAVED, savedBefore: true };
}

export async function adjustAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    .object({ paxId: id("That PAX is not here."), direction, points, day, note: reason("Add a reason."), requestId })
    .transform(({ direction, points, ...rest }) => ({ ...rest, points: direction === "take" ? -points : points }))
    // The signed result, as adjust() takes it: -50 to 50, not 0.
    .refine(({ points }) => points !== 0 && Math.abs(points) <= ADJUST_MAX, POINTS)
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const fix = input.data;
  const result = await adjust(getDb(), { ...fix, actor });
  const edited = await editedRetry(result, fix.paxId, fix.requestId, { kind: "adjust", activityDate: fix.day, points: fix.points, note: fix.note });
  if (edited) return edited;
  if (!result.ok) return result;
  revalidatePath("/organizer", "layout");
  return { ok: true };
}

export async function logForPaxAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    .object({
      paxId: id("That PAX is not here."),
      activityId: id("Pick a challenge."),
      // The form sends "" when the line asks for no AO.
      aoId: z.preprocess((v) => (v === "" ? undefined : v), id("Pick an AO.").optional()),
      day,
      note: z.string().max(500, "Keep the note under 500 characters.").optional(),
      // For a line that adds up to a target. The form sends "" for the rest.
      amount: z.preprocess((v) => (v === "" ? undefined : v), amountField.optional()),
      requestId,
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const { amount, aoId, ...entry } = input.data;
  // An amount goes to a counter, through the same checks and award as /log.
  // A counter with no amount is refused by credit with "Log an amount for this one."
  const result =
    amount === undefined
      ? await credit(getDb(), { ...entry, aoId, source: "organizer", actor })
      : await addProgress(getDb(), { ...entry, amount, source: "organizer", actor });
  const edited = await editedRetry(result, entry.paxId, entry.requestId, {
    activityId: entry.activityId,
    activityDate: entry.day,
    note: entry.note?.trim() || null,
    ...(amount === undefined ? { kind: "credit", aoId: aoId ?? null } : { kind: "progress", quantity: amount }),
  });
  if (edited) return edited;
  if (!result.ok) return result;
  if (amount === undefined) await evaluateAwardsAfterLog(getDb(), entry.paxId, result.entry.seasonId);
  revalidatePath("/organizer", "layout");
  return { ok: true };
}

export async function renameAction(_: unknown, form: FormData): Promise<Done> {
  const input = z.object({ paxId: id("That PAX is not here."), name }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  try {
    const rows = await getDb().update(pax).set({ name: input.data.name }).where(eq(pax.id, input.data.paxId)).returning({ id: pax.id });
    if (!rows.length) return { ok: false, reason: "That PAX is not here." };
  } catch (e) {
    if (isRepeat(e)) return { ok: false, reason: NAME_TAKEN };
    throw e;
  }
  revalidatePath("/organizer", "layout");
  return { ok: true };
}

export async function setStatusAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    .object({ paxId: id("That PAX is not here."), status: z.enum(["pending", "active", "hidden"], "Pick a status.") })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const rows = await getDb().update(pax).set({ status: input.data.status }).where(eq(pax.id, input.data.paxId)).returning({ id: pax.id });
  if (!rows.length) return { ok: false, reason: "That PAX is not here." };
  revalidatePath("/organizer", "layout");
  return { ok: true };
}

export type NewLinkResult = Done<{ token: string }>;

/** Replaces the PAX's link, and signs out every phone and code that used the old one. */
export async function newLinkAction(_: unknown, form: FormData): Promise<NewLinkResult> {
  const input = z.object({ paxId: id("That PAX is not here.") }).safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const db = getDb();
  const [who] = await db.select({ id: pax.id }).from(pax).where(eq(pax.id, input.data.paxId));
  if (!who) return { ok: false, reason: "That PAX is not here." };
  return { ok: true, token: await reissueLink(db, who.id, actor) };
}

const LIST_REFUSED: Failed = { ok: false, reason: GAUNTLET_LIST_REFUSED, revert: ["inGauntlet"] };

export async function addAoAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    .object({ name, kind: aoKind, inGauntlet: ticked, meetsOn })
    .safeParse({ ...Object.fromEntries(form), meetsOn: form.getAll("meetsOn") });
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const db = getDb();
  const now = new Date();
  const s = await currentSeason(db);
  if (input.data.inGauntlet && !gauntletListOpen(now, s)) return LIST_REFUSED;
  try {
    // Saving the list pays nothing. A month that has locked gets its list
    // written first, so the change applies from the month whose 1st is today.
    await db.transaction(async (tx) => {
      if (s) await lockGauntletMonths(tx, s, now);
      await tx.insert(ao).values({ id: newId(), ...input.data });
    });
  } catch (e) {
    if (isRepeat(e)) return { ok: false, reason: AO_TAKEN };
    throw e;
  }
  revalidatePath("/organizer", "layout");
  return { ok: true };
}

export async function updateAoAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    .object({ aoId: id("That AO is not here."), name, kind: aoKind, inGauntlet: ticked, active: ticked, meetsOn })
    .safeParse({ ...Object.fromEntries(form), meetsOn: form.getAll("meetsOn") });
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const { aoId, meetsOn: days, ...fields } = input.data;
  const db = getDb();
  const [was] = await db.select({ inGauntlet: ao.inGauntlet }).from(ao).where(eq(ao.id, aoId));
  if (!was) return { ok: false, reason: "That AO is not here." };
  // Judged by what the sheet showed, not by the row now: the AO import may have
  // filled the days since, and nobody here cleared them.
  const daysUntouched = form.has("daysUnset") && !form.has("meetsOn");
  const now = new Date();
  const s = await currentSeason(db);
  if (was.inGauntlet !== fields.inGauntlet && !gauntletListOpen(now, s)) return LIST_REFUSED;
  try {
    // Turning an AO off takes it off the list too, so any save writes the
    // lists of months that have locked before it changes anything.
    const rows = await db.transaction(async (tx) => {
      if (s) await lockGauntletMonths(tx, s, now);
      return tx.update(ao).set(daysUntouched ? fields : { ...fields, meetsOn: days }).where(eq(ao.id, aoId)).returning({ id: ao.id });
    });
    if (!rows.length) return { ok: false, reason: "That AO is not here." };
  } catch (e) {
    if (isRepeat(e)) return { ok: false, reason: AO_TAKEN };
    throw e;
  }
  revalidatePath("/organizer", "layout");
  return { ok: true };
}
