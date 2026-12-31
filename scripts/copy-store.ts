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
  "npm run site -- <staging|prod> text get|defaults <new file>",
  "npm run site -- <staging|prod> text publish <file>",
  "npm run site -- <staging|prod> text rollback [version id]",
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

const Got = z.object({ ETag: z.string() });
type Published = { text: string; etag: string };

/** The file's text and S3's mark for it, or null when nothing is published. */
function download({ s3 }: Bucket, version?: string): Promise<Published | null> {
  return withTempFile(async (path) => {
    let got: string;
    try {
      got = await s3("get-object", "--key", COPY_KEY, ...(version ? ["--version-id", version] : []), path);
    } catch (e) {
      if (!version && String(e).includes("(NoSuchKey)")) return null;
      throw e;
    }
    return { text: await readFile(path, "utf8"), etag: Got.parse(JSON.parse(got)).ETag };
  });
}

/**
 * The line `get` adds to a saved file: the environment and the version it came
 * from. `publish` uses it to refuse a file that is older than what is live, and
 * takes it off. A file without it is compared with what is live at that moment.
 */
const FROM = "savedFrom";
const markOf = (env: Env, now: Published | null) => `${env} ${now?.etag.replaceAll('"', "") ?? "nothing"}`;

function splitMark(json: string): { mark: string | null; json: string } {
  let file: unknown;
  try {
    file = JSON.parse(json);
  } catch {
    return { mark: null, json }; // readCopy says what is wrong
  }
  if (typeof file !== "object" || file === null || !(FROM in file)) return { mark: null, json };
  const { [FROM]: mark, ...copy } = file;
  return { mark: String(mark), json: JSON.stringify(copy) };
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

const asFile = (copy: SiteCopy, mark?: string) => `${JSON.stringify(mark ? { [FROM]: mark, ...copy } : copy, null, 2)}\n`;

const stale = (env: Env) =>
  new Error(`The text on ${env} changed after you saved your file. Nothing was written. Get it again into a new file and redo your change.`);

/** Shows what changes, asks for prod, writes, and reads it back. Returns what is live then. */
async function put(env: Env, bucket: Bucket, copy: SiteCopy, io: Io, mark: string | null = null): Promise<Published | null> {
  const versioning = await bucket.s3("get-bucket-versioning");
  if (!versioning.includes('"Enabled"'))
    throw new Error(`${bucket.bucket} keeps no earlier versions, so this could not be undone. Apply the ${env} Terraform first.`);

  const now = await download(bucket);
  if (mark?.startsWith(`${env} `) && mark !== markOf(env, now)) throw stale(env);
  let shown = DEFAULT_COPY;
  let broken = false;
  if (now === null) io.print(`Nothing is published on ${env} yet. Compared with the text in the code:`);
  else
    try {
      shown = readCopy(now.text);
      io.print(`Compared with what is published on ${env}:`);
    } catch (e) {
      broken = true;
      io.print(`The file on ${env} is broken (${(e as Error).message}). Compared with the text in the code:`);
    }
  const changes = diffCopy(shown, copy);
  if (!changes.length && !broken) {
    io.print("No change. Nothing was written.");
    return now;
  }
  for (const line of changes.length ? changes : ["(the same text)"]) io.print(line);

  if (env === "prod") await io.confirm(`Writing to ${bucket.bucket}. Type that bucket: `, bucket.bucket);

  const body = asFile(copy);
  await withTempFile(async (path) => {
    await writeFile(path, body);
    // S3 itself refuses if someone published since the comparison above.
    const only = now ? ["--if-match", now.etag] : ["--if-none-match", "*"];
    try {
      await bucket.s3("put-object", "--key", COPY_KEY, "--body", path, "--content-type", "application/json", ...only);
    } catch (e) {
      if (/PreconditionFailed|ConditionalRequestConflict/.test(String(e))) throw stale(env);
      throw e;
    }
  });
  const live = await download(bucket);
  if (live?.text !== body) throw new Error("What S3 holds now is not what was written. Someone else may have published.");
  io.print(`Published to ${env}. Pages show it in about a minute. To undo: npm run site -- ${env} text rollback`);
  return live;
}

async function get(env: Env | "defaults", file: string, io: Io): Promise<void> {
  const now = env === "defaults" ? null : await download(await openBucket(env, io));
  const mark = env === "defaults" ? undefined : markOf(env, now);
  // wx: never replaces a file someone is editing.
  await writeFile(file, asFile(now === null ? DEFAULT_COPY : readCopy(now.text), mark), { flag: "wx" });
  io.print(`Saved ${now === null ? "the text in the code" : `what is published on ${env}`} to ${file}`);
}

async function publish(env: Env, file: string, io: Io): Promise<void> {
  let copy: SiteCopy;
  let mark: string | null;
  let text: string;
  try {
    text = await readFile(file, "utf8");
    const given = splitMark(text);
    mark = given.mark;
    copy = checkFile(given.json);
  } catch (e) {
    throw new Error(`${file}: ${(e as Error).message}. Nothing was changed.`);
  }
  const live = await put(env, await openBucket(env, io), copy, io, mark);
  // The file is now what is live, so the next edit can start from it, unless it was edited meanwhile.
  if (mark?.startsWith(`${env} `) && (await readFile(file, "utf8")) === text) await writeFile(file, asFile(copy, markOf(env, live)));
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
        : `No earlier version on ${env}. For the text in the code: npm run site -- ${env} text defaults <new file>, then publish it.`,
    );
  io.print(`Going back to ${target.VersionId}, from ${target.LastModified}.`);
  const earlier = await download(bucket, target.VersionId);
  if (earlier === null) throw new Error(`Version ${target.VersionId} is gone from ${env}.`);
  await put(env, bucket, readCopy(earlier.text), io);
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
