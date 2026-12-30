import { execFileSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

// The text of a script an approver in CHANGE.md approved on their phone. The
// Change Fabric runner passes only a request id, which any process could set, so
// this checks the console's signed receipt itself. Take what to write from the
// returned text, never from flags, input or the environment: the text is what
// the approver read.

/** How long an approval is good for, as in the runner. */
const MAX_AGE_MS = 15 * 60_000;
const MAX_SKEW_MS = 5 * 60_000;

const Proof = z.object({
  kind: z.literal("webauthn+totp"),
  body: z.string(),
  receipt: z.object({ payload: z.string(), sig: z.string() }),
});
const Body = z.object({ type: z.literal("run-script"), request_id: z.string(), sha: z.string(), script_text: z.string() });
const Receipt = z.object({
  kind: z.literal("webauthn+totp"),
  channel: z.literal("console"),
  request_id: z.string(),
  body_sha256: z.string(),
  accepted_at: z.iso.datetime(),
});

const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const refuse = (why: string): never => {
  throw new Error(`The phone approval is refused: ${why}. Nothing was changed.`);
};

/** The receipt keys pinned in CHANGE.md, as "sha256:<hex>" of the public key. */
export const pinnedKeys = (changeMd: string) =>
  [...changeMd.matchAll(/^\s*receipt_key_fingerprint:\s*"(sha256:[0-9a-f]{64})"\s*$/gm)].map((m) => m[1]);

type Claim = { proof: unknown; request: string; keys: string[]; pinned: string[]; head: string; now?: Date };

/** The approved text, or an error that says why the approval does not count. */
export function verifiedScript({ proof, request, keys, pinned, head, now = new Date() }: Claim): string {
  const p = Proof.safeParse(proof);
  if (!p.success) return refuse("it is not a phone approval");
  const { body: text, receipt } = p.data;
  // A key may come from anywhere on this machine: the fingerprint on main says whether it counts.
  const signed = keys.some((pem) => {
    const key = createPublicKey(pem);
    return (
      pinned.includes(`sha256:${sha256(key.export({ type: "spki", format: "der" }))}`) &&
      verify("sha256", Buffer.from(receipt.payload), key, Buffer.from(receipt.sig, "base64url"))
    );
  });
  if (!signed) return refuse("no approver in CHANGE.md signed it");
  const r = Receipt.safeParse(JSON.parse(receipt.payload));
  if (!r.success || r.data.body_sha256 !== sha256(text)) return refuse("the receipt is for something else");
  const body = Body.safeParse(JSON.parse(text));
  if (!body.success) return refuse("it does not approve a script");
  if (body.data.request_id !== request || r.data.request_id !== request) return refuse("it is for another request");
  if (body.data.sha !== head) return refuse("it is for another commit");
  const age = now.getTime() - Date.parse(r.data.accepted_at);
  if (age >= MAX_AGE_MS || age < -MAX_SKEW_MS) return refuse("it is not from the last 15 minutes");
  return body.data.script_text;
}

/** The value on the script's one line "# <name>: <value>". */
export function approvedValue(script: string, name: string): string {
  const start = `# ${name}: `;
  const found = script.split("\n").filter((l) => l.startsWith(start));
  return found.length === 1 ? found[0].slice(start.length).trim() : refuse(`the script needs one line that starts "${start}"`);
}

const json = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
const list = (dir: string) => {
  try {
    return readdirSync(dir).map((f) => join(dir, f));
  } catch {
    return [];
  }
};

/** The approved script this process runs in, or undefined when no approval is claimed. */
export function approvedScript(): string | undefined {
  const request = process.env.CF_APPROVED_REQUEST;
  if (!request) return undefined;
  const cf = join(homedir(), ".claude", "cf");
  const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const proof = list(join(cf, "change", "run-scripts"))
    .filter((f) => f.endsWith(".json"))
    .map((f) => json(f).proof as { body?: string } | undefined)
    .find((p) => p?.body?.includes(request));
  // Each console's pins. Public keys only.
  const keys = list(join(cf, "secrets"))
    .flatMap((d) => list(join(d, "approval", "consoles")))
    .flatMap((d) => list(d).filter((f) => f.endsWith("/credentials.json")))
    .map((f) => json(f).receipt_public_key)
    .filter((k) => typeof k === "string");
  git("fetch", "--quiet", "origin", "main");
  return verifiedScript({ proof, request, keys, pinned: pinnedKeys(git("show", "FETCH_HEAD:CHANGE.md")), head: git("rev-parse", "HEAD") });
}
