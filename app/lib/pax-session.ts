import { and, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb, type Db, type Tx } from "@/db/client";
import { pax, paxToken } from "@/db/schema";
import { hashSecret, newCode, newId, newSecret } from "./ids";

const COOKIE = "ic_pax";
const SESSION_DAYS = 120;
const CODE_MINUTES = 15;

type Kind = "link" | "code" | "session";
const live = and(
  isNull(paxToken.revokedAt),
  or(isNull(paxToken.expiresAt), gt(paxToken.expiresAt, sql`now()`)),
);

/** Read only. Safe to call while rendering a GET. */
export async function findPax(db: Db, raw: string, kind: Kind) {
  const [row] = await db
    .select({ id: pax.id, name: pax.name, status: pax.status })
    .from(paxToken)
    .innerJoin(pax, eq(pax.id, paxToken.paxId))
    .where(
      and(
        eq(paxToken.tokenHash, hashSecret(raw)),
        eq(paxToken.kind, kind),
        live,
      ),
    );
  return row && row.status !== "hidden" ? row : undefined;
}

async function issue(
  tx: Db | Tx,
  paxId: string,
  kind: Kind,
  createdBy: string,
  raw: string,
  expiresAt: Date | null,
) {
  await tx.insert(paxToken).values({
    id: newId(),
    paxId,
    kind,
    tokenHash: hashSecret(raw),
    createdBy,
    expiresAt,
  });
  return raw;
}

/** A first link for a PAX who has none, such as one just added to the roster. */
export const issueLink = (tx: Db | Tx, paxId: string, actor: string) =>
  issue(tx, paxId, "link", actor, newSecret(), null);

/** New link. Ends every earlier link, code and signed-in phone for this PAX. */
export async function reissueLink(db: Db, paxId: string, actor: string) {
  return db.transaction(async (tx) => {
    await tx
      .update(paxToken)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(paxToken.paxId, paxId), isNull(paxToken.revokedAt)));
    return issueLink(tx, paxId, actor);
  });
}

export async function issueCode(db: Db, paxId: string) {
  const expires = new Date(Date.now() + CODE_MINUTES * 60_000);
  return issue(db, paxId, "code", `pax:${paxId}`, newCode(), expires);
}

/**
 * Marks the code used in the same statement that checks it. A hidden PAX's
 * code is refused and left unused.
 */
export async function redeemCode(db: Db, typed: string) {
  const raw = typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const [row] = await db
    .update(paxToken)
    .set({ usedAt: sql`now()` })
    .where(
      and(
        eq(paxToken.tokenHash, hashSecret(raw)),
        eq(paxToken.kind, "code"),
        isNull(paxToken.usedAt),
        live,
        inArray(
          paxToken.paxId,
          db.select({ id: pax.id }).from(pax).where(ne(pax.status, "hidden")),
        ),
      ),
    )
    .returning({ paxId: paxToken.paxId });
  return row?.paxId;
}

/** Only from a server action or route handler: it writes a cookie. */
export async function signInPhone(db: Db, paxId: string) {
  const maxAge = SESSION_DAYS * 86_400;
  const raw = await issue(
    db,
    paxId,
    "session",
    `pax:${paxId}`,
    newSecret(),
    new Date(Date.now() + maxAge * 1000),
  );
  (await cookies()).set(COOKIE, raw, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge,
  });
}

export async function currentPax() {
  const raw = (await cookies()).get(COOKIE)?.value;
  return raw ? findPax(getDb(), raw, "session") : undefined;
}

/** The signed-in PAX, only when an organizer has them as active. Board, other PAX and pins all start here. */
export async function activePax() {
  const who = await currentPax();
  return who?.status === "active" ? who : undefined;
}
