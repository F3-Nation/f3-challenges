import { createInterface } from "node:readline";
import { z } from "zod";
import { newId } from "../app/lib/ids";
import { getDb } from "../db/client";
import { confirmTarget } from "../db/non-prod-guard";
import { user } from "../db/schema";
import { readFlags } from "./flags";

// Adds one organizer to the sign-in list: a row in "user". It asks for the name
// and the address on the keyboard, so the address is never in shell history or
// a flag. Only a person runs this against production.
//   npm run organizer:add
const USAGE = "npm run organizer:add";

const Input = z.object({
  name: z.string().trim().min(1, "A name is needed.").max(60, "Keep the name under 60 characters."),
  email: z.string().trim().toLowerCase().pipe(z.email("That does not look like an email address.")),
});

/** Reads typed lines one at a time. Works at a keyboard and with piped input. */
function ask(): (question: string) => Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  const lines = rl[Symbol.asyncIterator]();
  return async (question) => {
    process.stdout.write(question);
    const next = await lines.next();
    if (next.done) throw new Error("No answer was typed.");
    return next.value;
  };
}

async function main() {
  readFlags([], USAGE);
  await confirmTarget();
  const question = ask();
  const parsed = Input.safeParse({ name: await question("Name: "), email: await question("Email: ") });
  if (!parsed.success) throw new Error(parsed.error.issues[0].message);

  const db = getDb();
  const rows = await db
    .insert(user)
    .values({ id: newId(), ...parsed.data, emailVerified: true })
    .onConflictDoNothing()
    .returning({ id: user.id });
  console.log(rows.length ? "Added. They can sign in with an emailed code." : "That address is already on the list.");
  process.exit(0);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
