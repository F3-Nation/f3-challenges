"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { activePax, currentPax } from "@/app/lib/pax-session";
import { setPin } from "@/app/lib/pins";
import { getDb } from "@/db/client";

// Not exported: a "use server" file may export only async functions.
const PinInput = z.object({ paxId: z.string().regex(/^[\w-]{1,64}$/), on: z.enum(["true", "false"]) });

export type PinResult = { ok: true; pinned: boolean } | { ok: false; reason: string };

/** One answer for hidden, waiting and unknown, so nobody can tell which. */
const REFUSED: PinResult = { ok: false, reason: "That PAX cannot be pinned." };

/** The viewer comes from the cookie. Anything else in the form is ignored. */
export async function pinAction(form: FormData): Promise<PinResult> {
  const input = PinInput.safeParse(Object.fromEntries(form));
  if (!input.success) return REFUSED;
  const viewer = await activePax();
  if (!viewer) return (await currentPax()) ? REFUSED : { ok: false, reason: "Open your personal link first." };
  const pinned = input.data.on === "true";
  if (!(await setPin(getDb(), viewer.id, input.data.paxId, pinned))) return REFUSED;
  revalidatePath("/board");
  revalidatePath("/pax/[id]", "page");
  return { ok: true, pinned };
}
