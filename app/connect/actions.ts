"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { findPax, redeemCode, signInPhone } from "@/app/lib/pax-session";
import { getDb } from "@/db/client";

const Input = z.object({ text: z.string().trim().min(1, "Type the code or paste your link.").max(500, "That is too long.") });

const FAILED = "That code did not work. Codes last 15 minutes. Get a new one from your browser, or ask an organizer.";

export type ConnectResult = { ok: false; reason: string } | undefined;

/** A code from the signed-in browser page, or a pasted personal link. */
export async function connect(_previous: ConnectResult, form: FormData): Promise<ConnectResult> {
  const parsed = Input.safeParse({ text: form.get("text") });
  if (!parsed.success) return { ok: false, reason: parsed.error.issues[0].message };
  const { text } = parsed.data;
  const db = getDb();

  const pasted = /\/p\/([A-Za-z0-9_-]+)/.exec(text);
  const paxId = pasted ? (await findPax(db, pasted[1], "link"))?.id : await redeemCode(db, text);
  if (!paxId) return { ok: false, reason: pasted ? "That link no longer works. Ask an organizer for a new one." : FAILED };

  await signInPhone(db, paxId);
  redirect("/log");
}
