import { createInterface } from "node:readline/promises";
import { databaseUrl } from "./url";

const host = () => new URL(databaseUrl()).hostname;
const isLocal = () => ["localhost", "127.0.0.1"].includes(host());

/** A person at a terminal types `expected`, or this throws. */
export async function typeBack(question: string, expected: string): Promise<void> {
  if (!process.stdin.isTTY) throw new Error("A person must run this");
  const io = createInterface({ input: process.stdin, output: process.stdout });
  const typed = await io.question(question);
  io.close();
  if (typed.trim() !== expected) throw new Error("Not confirmed");
}

/** For real data: on any other machine, a person types the host back. */
export async function confirmTarget(): Promise<void> {
  if (isLocal()) return;
  await typeBack(`Writing to ${host()}. Type that host: `, host());
}

/** For invented data: this machine only, or preview with SEED_ALLOW=1. */
export async function fakeDataTarget(): Promise<void> {
  if (!isLocal() && process.env.SEED_ALLOW !== "1")
    throw new Error(`Refusing to write fake data to ${host()}`);
  await confirmTarget();
}
