"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { ADJUST_MAX, adjust } from "@/app/lib/adjust";
import { requireOrganizer } from "@/app/lib/auth";
import { newId } from "@/app/lib/ids";
import { credit, voidEntry } from "@/app/lib/ledger";
import { reissueLink } from "@/app/lib/pax-session";
import { NAME_MAX, ROSTER_MAX, importRoster } from "@/app/lib/roster";
import { getDb } from "@/db/client";
import { ao, pax } from "@/db/schema";

// Every action here parses its input first, then asks who is calling, then
// touches the database. The schemas are not exported: a "use server" file may
// export only async functions.
const id = (message: string) => z.string(message).regex(/^[\w-]{1,64}$/, message);
const requestId = id("Reload the page and try again.");
const day = z.iso.date("Pick a date.");
const reason = (message: string) => z.string(message).trim().min(1, message).max(500, "Keep it under 500 characters.");
const name = z.string("Enter a name.").trim().min(1, "Enter a name.").max(NAME_MAX, `Keep the name under ${NAME_MAX} characters.`);
// A box left empty is "", and Number("") is 0, so the digits are checked first.
const points = z
  .string("Enter the points.")
  .regex(/^-?\d{1,3}$/, `Points must be a whole number from -${ADJUST_MAX} to ${ADJUST_MAX}, not 0.`)
  .transform(Number)
  .refine((n) => n !== 0 && Math.abs(n) <= ADJUST_MAX, `Points must be a whole number from -${ADJUST_MAX} to ${ADJUST_MAX}, not 0.`);
const aoKind = z.enum(["regular", "black_ops", "outpost"], "Pick a kind.");
// A checkbox is sent as "on" when ticked and left out when not.
const ticked = z.string().optional().transform((v) => v !== undefined);

type Failed = { ok: false; reason: string };
export type Done<T = object> = ({ ok: true } & T) | Failed;
const fail = (e: z.ZodError): Failed => ({ ok: false, reason: e.issues[0].message });
const NAME_TAKEN = "Another PAX already has that name.";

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
        .transform((t) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean))
        .pipe(
          z
            .array(z.string().max(NAME_MAX, `Each name must be under ${NAME_MAX} characters.`))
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

export async function voidAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    .object({ entryId: id("That entry is not here."), reason: reason("Add a reason."), requestId })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const result = await voidEntry(getDb(), {
    entryId: input.data.entryId,
    requestId: input.data.requestId,
    note: input.data.reason,
    source: "organizer",
    actor,
  });
  if (!result.ok) return result;
  revalidatePath("/organizer", "layout");
  return { ok: true };
}

export async function adjustAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    .object({ paxId: id("That PAX is not here."), points, day, note: reason("Add a reason."), requestId })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const result = await adjust(getDb(), { ...input.data, actor });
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
      requestId,
    })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  const { actor } = await requireOrganizer();
  const result = await credit(getDb(), { ...input.data, source: "organizer", actor });
  if (!result.ok) return result;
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

export async function addAoAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    .object({ name, kind: aoKind, inGauntlet: ticked })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  try {
    await getDb().insert(ao).values({ id: newId(), ...input.data });
  } catch (e) {
    if (isRepeat(e)) return { ok: false, reason: "An AO with that name is already here." };
    throw e;
  }
  revalidatePath("/organizer", "layout");
  return { ok: true };
}

export async function updateAoAction(_: unknown, form: FormData): Promise<Done> {
  const input = z
    .object({ aoId: id("That AO is not here."), name, kind: aoKind, inGauntlet: ticked, active: ticked })
    .safeParse(Object.fromEntries(form));
  if (!input.success) return fail(input.error);

  await requireOrganizer();
  const { aoId, ...fields } = input.data;
  try {
    const rows = await getDb().update(ao).set(fields).where(eq(ao.id, aoId)).returning({ id: ao.id });
    if (!rows.length) return { ok: false, reason: "That AO is not here." };
  } catch (e) {
    if (isRepeat(e)) return { ok: false, reason: "An AO with that name is already here." };
    throw e;
  }
  revalidatePath("/organizer", "layout");
  return { ok: true };
}
