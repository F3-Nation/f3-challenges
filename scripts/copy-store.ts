import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import type { StackFile } from "../app/lib/region-schema";
import { DEFAULT_COPY, flatCopy, readCopy, type SiteCopy } from "../app/lib/site-copy";

// Reads and writes the published site copy with the AWS CLI. scripts/site-copy.ts
// is the command line; tests/copy-store.test.ts runs this against a fake CLI.

/** The key Terraform lets the app read (copy_key in infra/stack/main.tf). */
export const COPY_KEY = "content/site-copy.json";

export type Env = "staging" | "prod";
export type Io = {
  /** The stack file of the region this checkout holds (region/stack.tfvars.json). */
  stack: () => Promise<Pick<StackFile, "name" | "env" | "account_id">>;
  /** Runs the AWS CLI and returns what it printed. */
  aws: (args: string[]) => Promise<string>;
  print: (line: string) => void;
  /** Throws unless a person at a terminal types `expected`. */
  confirm: (question: string, expected: string) => Promise<void>;
};

export const USAGE = [
  "npm run copy:get -- staging|prod|defaults <new file>",
  "npm run copy:publish -- staging|prod <file>",
  "npm run copy:rollback -- staging|prod [version id]",
].join("\n       ");

const Versions = z.object({
  Versions: z
    .array(z.object({ Key: z.string(), VersionId: z.string(), IsLatest: z.boolean(), LastModified: z.string() }))
    .default([]),
});

/** This environment's bucket, once the signed-in account is the right one. */
async function openBucket(env: Env, { aws, stack }: Io) {
  const { name, env: files, account_id: expected } = await stack();
  if (files !== env)
    throw new Error(`This worktree holds the ${files} files, not ${env}'s. Pull ${env} over a new worktree first: docs/runbook.md, Scripts that need the region's files. Nothing was changed.`);
  const account = (await aws(["sts", "get-caller-identity", "--query", "Account", "--output", "text"])).trim();
  if (account !== expected) throw new Error(`Signed in to AWS account ${account}, not ${expected}. Nothing was changed.`);
  const bucket = `${name}-assets-${env}-${account}`;
  const s3 = (command: string, ...args: string[]) =>
    aws(["s3api", command, "--bucket", bucket, "--expected-bucket-owner", account, "--output", "json", ...args]);
  return { bucket, s3 };
}
type Bucket = Awaited<ReturnType<typeof openBucket>>;

async function withTempFile<T>(work: (path: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "site-copy-"));
  try {
    return await work(join(dir, "copy.json"));
  } finally {
    await rm(dir, { recursive: true });
  }
}

/** The file's text, or null when nothing is published. */
function download({ s3 }: Bucket, version?: string): Promise<string | null> {
  return withTempFile(async (path) => {
    try {
      await s3("get-object", "--key", COPY_KEY, ...(version ? ["--version-id", version] : []), path);
    } catch (e) {
      if (!version && String(e).includes("(NoSuchKey)")) return null;
      throw e;
    }
    return readFile(path, "utf8");
  });
}

/** Stops on a name the app would ignore, which is nearly always a typo. */
function checkFile(json: string): SiteCopy {
  const copy = readCopy(json);
  const known = flatCopy(copy);
  const unknown = [...flatCopy(JSON.parse(json) as object).keys()].filter((name) => !known.has(name));
  if (unknown.length) throw new Error(`not a string the app has: ${unknown.join(", ")}`);
  return copy;
}

/** Each changed string, old line then new line. */
export function diffCopy(from: SiteCopy, to: SiteCopy): string[] {
  const before = flatCopy(from);
  return [...flatCopy(to)]
    .filter(([name, value]) => before.get(name) !== value)
    .flatMap(([name, value]) => [name, `  - ${String(before.get(name))}`, `  + ${String(value)}`]);
}

const asFile = (copy: SiteCopy) => `${JSON.stringify(copy, null, 2)}\n`;

/** Shows what changes, asks for prod, writes, and reads it back. */
async function put(env: Env, bucket: Bucket, copy: SiteCopy, io: Io): Promise<void> {
  const versioning = await bucket.s3("get-bucket-versioning");
  if (!versioning.includes('"Enabled"'))
    throw new Error(`${bucket.bucket} keeps no earlier versions, so this could not be undone. Apply the ${env} Terraform first.`);

  const now = await download(bucket);
  let shown = DEFAULT_COPY;
  let broken = false;
  if (now === null) io.print(`Nothing is published on ${env} yet. Compared with the text in the code:`);
  else
    try {
      shown = readCopy(now);
      io.print(`Compared with what is published on ${env}:`);
    } catch (e) {
      broken = true;
      io.print(`The file on ${env} is broken (${(e as Error).message}). Compared with the text in the code:`);
    }
  const changes = diffCopy(shown, copy);
  if (!changes.length && !broken) return io.print("No change. Nothing was written.");
  for (const line of changes.length ? changes : ["(the same text)"]) io.print(line);

  if (env === "prod") await io.confirm(`Writing to ${bucket.bucket}. Type that bucket: `, bucket.bucket);

  const body = asFile(copy);
  await withTempFile(async (path) => {
    await writeFile(path, body);
    await bucket.s3("put-object", "--key", COPY_KEY, "--body", path, "--content-type", "application/json");
  });
  if ((await download(bucket)) !== body) throw new Error("What S3 holds now is not what was written. Someone else may have published.");
  io.print(`Published to ${env}. Pages show it in about a minute. To undo: npm run copy:rollback -- ${env}`);
}

async function get(env: Env | "defaults", file: string, io: Io): Promise<void> {
  const now = env === "defaults" ? null : await download(await openBucket(env, io));
  // wx: never replaces a file someone is editing.
  await writeFile(file, asFile(now === null ? DEFAULT_COPY : readCopy(now)), { flag: "wx" });
  io.print(`Saved ${now === null ? "the text in the code" : `what is published on ${env}`} to ${file}`);
}

async function publish(env: Env, file: string, io: Io): Promise<void> {
  let copy: SiteCopy;
  try {
    copy = checkFile(await readFile(file, "utf8"));
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}. Nothing was changed.`);
  }
  await put(env, await openBucket(env, io), copy, io);
}

/** Publishes an earlier version again: the one before this, or the one named. */
async function rollback(env: Env, version: string | undefined, io: Io): Promise<void> {
  const bucket = await openBucket(env, io);
  const listed = Versions.parse(JSON.parse((await bucket.s3("list-object-versions", "--prefix", COPY_KEY)) || "{}"));
  const versions = listed.Versions.filter((v) => v.Key === COPY_KEY).toSorted((a, b) =>
    b.LastModified.localeCompare(a.LastModified),
  );
  for (const v of versions) io.print(`${v.LastModified}  ${v.VersionId}${v.IsLatest ? "  (published now)" : ""}`);
  const target = version ? versions.find((v) => v.VersionId === version) : versions.find((v) => !v.IsLatest);
  if (!target)
    throw new Error(
      version
        ? `No version ${version} on ${env}.`
        : `No earlier version on ${env}. For the text in the code: npm run copy:get -- defaults <new file>, then publish it.`,
    );
  io.print(`Going back to ${target.VersionId}, from ${target.LastModified}.`);
  const earlier = await download(bucket, target.VersionId);
  if (earlier === null) throw new Error(`Version ${target.VersionId} is gone from ${env}.`);
  await put(env, bucket, readCopy(earlier), io);
}

export async function run(args: string[], io: Io): Promise<void> {
  const [command, env, arg, extra] = args;
  if (extra === undefined) {
    if (command === "get" && arg && (env === "staging" || env === "prod" || env === "defaults")) return get(env, arg, io);
    if (env === "staging" || env === "prod") {
      if (command === "publish" && arg) return publish(env, arg, io);
      if (command === "rollback") return rollback(env, arg, io);
    }
  }
  throw new Error(`Usage: ${USAGE}`);
}
