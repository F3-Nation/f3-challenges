import { createInterface } from "node:readline/promises";
import { databaseUrl } from "./url";

const host = () => new URL(databaseUrl()).hostname;
/** The database is on this machine. */
export const isLocal = () => ["localhost", "127.0.0.1"].includes(host());

/** A person at a terminal types `expected`, or this throws. */
export async function typeBack(question: string, expected: string): Promise<void> {
  if (!process.stdin.isTTY) throw new Error("A person must run this");
  const io = createInterface({ input: process.stdin, output: process.stdout });
  const typed = await io.question(question);
  io.close();
  if (typed.trim() !== expected) throw new Error("Not confirmed");
}

/**
 * For a script that must reach the database a person means. An expired AWS
 * sign-in leaves DATABASE_URL empty, and the local fallback would then look
 * like success. Says which database it is.
 */
export function namedTarget(): void {
  if (!process.env.DATABASE_URL)
    throw new Error("DATABASE_URL is empty. Sign in to AWS again and load it. Nothing was changed.");
  console.log(`Database: ${host()}${new URL(databaseUrl()).pathname}`);
}

/** For real data: on any other machine, a person types the host back. */
export async function confirmTarget(): Promise<void> {
  if (isLocal()) return;
  await typeBack(`Writing to ${host()}. Type that host: `, host());
}

/** In place of confirmTarget when an approver approved the write on their phone: `approved` is the host their script names. */
export function approvedTarget(approved: string): void {
  if (!process.env.DATABASE_URL || host() !== approved)
    throw new Error("The approval is for another database. Nothing was changed.");
  console.log(`Writing to ${host()}, as approved.`);
}

/** For invented data: this machine only, or preview with SEED_ALLOW=1. */
export async function fakeDataTarget(): Promise<void> {
  if (!isLocal() && process.env.SEED_ALLOW !== "1")
    throw new Error(`Refusing to write fake data to ${host()}`);
  await confirmTarget();
}
