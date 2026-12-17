import { createInterface } from "node:readline/promises";
import { databaseUrl } from "./url";

const host = () => new URL(databaseUrl()).hostname;
const isLocal = () => ["localhost", "127.0.0.1"].includes(host());

/** For real data: on any other machine, a person types the host back. */
export async function confirmTarget(): Promise<void> {
  if (isLocal()) return;
  if (!process.stdin.isTTY) throw new Error("A person must run this");
  const io = createInterface({ input: process.stdin, output: process.stdout });
  const typed = await io.question(`Writing to ${host()}. Type that host: `);
  io.close();
  if (typed.trim() !== host()) throw new Error("Not confirmed");
}

/** For invented data: this machine only, or preview with SEED_ALLOW=1. */
export async function fakeDataTarget(): Promise<void> {
  if (!isLocal() && process.env.SEED_ALLOW !== "1")
    throw new Error(`Refusing to write fake data to ${host()}`);
  await confirmTarget();
}
