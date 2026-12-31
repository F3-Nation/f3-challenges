import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { z } from "zod";
import { checkSeason, parseFile, RegionFile, SeasonFile, StackFile } from "../../app/lib/region-schema";

// Checks, pulls and pushes a region's files: region.json, season.json,
// stack.tfvars.json and public/. They live in the private state bucket under
// config/<env>/ (see the plan, "Files a region supplies"). Nothing has a
// default: the shell names REGION_CONFIG and AWS_PROFILE. Run with npx tsx.
//   npx tsx scripts/region/config.ts check <dir>
//   npx tsx scripts/region/config.ts pull <staging|prod> <new dir> [--pin <id>]
//   npx tsx scripts/region/config.ts push <staging|prod> <dir>
//   npx tsx scripts/region/config.ts pin <dir>      the pin id a build is made from

export type Env = "staging" | "prod";
export type Io = {
  /** Runs the AWS CLI and returns what it printed. */
  aws: (args: string[]) => Promise<string>;
  print: (line: string) => void;
  env: Record<string, string | undefined>;
  /** Runs `config.ts <argv>` while holding the lock for name-env. */
  lock: (name: string, env: Env, argv: string[]) => Promise<void>;
};

export const USAGE = [
  "npx tsx scripts/region/config.ts check <dir>",
  "npx tsx scripts/region/config.ts pull staging|prod <new dir> [--pin <id>]",
  "npx tsx scripts/region/config.ts push staging|prod <dir>",
  "npx tsx scripts/region/config.ts pin <dir>",
].join("\n       ");

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const MAX_BYTES = 5 * 1024 * 1024;
const JSON_FILES = ["region.json", "season.json", "stack.tfvars.json"] as const;
/** Written by pull. Not part of what a region supplies. */
const VERSIONS = "versions.json";

// ------------------------------------------------------------------- images

type Kind = "svg" | "jpeg" | "png" | "icon" | "mp4";
type Spec = { kind: Kind; size?: [number, number]; optional?: boolean };
/** The fixed names in public/. The opening picture's size comes from region.json. The video sizes are the ones app/install/install-guide.tsx holds space for. */
const IMAGES: Record<string, Spec> = {
  "logo.svg": { kind: "svg" },
  "opening.jpg": { kind: "jpeg" },
  "og-image.jpg": { kind: "jpeg", size: [1200, 630] },
  "icon-192x192.png": { kind: "png", size: [192, 192] },
  "icon-384x384.png": { kind: "png", size: [384, 384] },
  "icon-512x512.png": { kind: "png", size: [512, 512] },
  "apple-touch-icon.png": { kind: "png", size: [180, 180] },
  "apple-touch-icon-120x120.png": { kind: "png", size: [120, 120] },
  "apple-touch-icon-152x152.png": { kind: "png", size: [152, 152] },
  "apple-touch-icon-167x167.png": { kind: "png", size: [167, 167] },
  "favicon.ico": { kind: "icon" },
  "install-ios.mp4": { kind: "mp4", size: [720, 1710], optional: true },
  "install-android.mp4": { kind: "mp4", size: [720, 1744], optional: true },
};
const TYPES: Record<string, string> = {
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
};
const typeOf = (name: string) => TYPES[name.slice(name.lastIndexOf("."))] ?? "application/octet-stream";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngSize(b: Buffer): [number, number] | null {
  return b.length >= 24 && b.subarray(0, 8).equals(PNG_SIG) ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
}

function jpegSize(b: Buffer): [number, number] | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

/** The size a video plays at: its track header's, with the sides swapped when the phone recorded it turned. */
function mp4Size(b: Buffer): [number, number] | null {
  if (b.length < 12 || b.toString("latin1", 4, 8) !== "ftyp") return null;
  const find = (from: number, end: number): [number, number] | null => {
    for (let i = from; i + 8 <= end; ) {
      const type = b.toString("latin1", i + 4, i + 8);
      const long = b.readUInt32BE(i) === 1; // the length did not fit, so 8 more bytes hold it
      if (long && i + 16 > end) return null;
      const body = i + (long ? 16 : 8);
      const size = long ? Number(b.readBigUInt64BE(i + 8)) : b.readUInt32BE(i) || end - i;
      const next = i + size;
      if (next < body || next > end) return null;
      if (type === "moov" || type === "trak") {
        const got = find(body, next);
        if (got) return got;
      } else if (type === "tkhd" && next - body >= 84) {
        // It ends with a 36-byte matrix, then width and height as 16.16 numbers.
        const [w, h] = [b.readUInt32BE(next - 8) >>> 16, b.readUInt32BE(next - 4) >>> 16];
        if (w && h) return b.readInt32BE(next - 44) === 0 ? [h, w] : [w, h]; // sound has no size
      }
      i = next;
    }
    return null;
  };
  return find(0, b.length);
}

/** What is wrong with one public file, or null. */
function imageProblem(name: string, spec: Spec, b: Buffer, opening: [number, number] | null): string | null {
  const want = spec.size ?? (name === "opening.jpg" ? opening : null);
  const sized = (got: [number, number] | null, label: string) => {
    if (!got) return `is not a readable ${label} file. Export it again as a real ${label}.`;
    if (want && (got[0] !== want[0] || got[1] !== want[1])) return `is ${got[0]} x ${got[1]}, and must be ${want[0]} x ${want[1]}.`;
    return null;
  };
  switch (spec.kind) {
    case "png":
      return sized(pngSize(b), "PNG");
    case "jpeg":
      return sized(jpegSize(b), "JPEG");
    case "icon":
      return b.length > 6 && b.readUInt16LE(0) === 0 && b.readUInt16LE(2) === 1 ? null : pngSize(b) ? null : "is not an icon or PNG file. Export it again.";
    case "mp4":
      return sized(mp4Size(b), "MP4");
    case "svg": {
      const text = b.toString("utf8");
      if (!/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/.test(text)) return "is not an SVG file: it must start with <svg>.";
      if (/<script|\son[a-z]+\s*=|<foreignObject|javascript:/i.test(text)) return "has a script or foreign content in it. Use plain shapes only.";
      return null;
    }
  }
}

// ----------------------------------------------------- what must not be here

/** The same patterns as scripts/check-no-pax-data.sh, run over a folder's text files. */
const PATTERNS: [string, RegExp][] = [
  ["F3 Nation key", /f3_[0-9a-f]{40,}/],
  ["SendGrid key", /SG\.[A-Za-z0-9_-]{16,}\./],
  ["Personal link", /\/p\/[A-Za-z0-9_-]{22}([^A-Za-z0-9_-]|$)/m],
  ["Database password", /postgres(ql)?:\/\/[^:/ ]+:[^@ ]+@[^/ ]*neon\.tech/],
  ["Email address", /[A-Za-z0-9._%+-]+@(gmail|yahoo|outlook|hotmail|icloud|me)\.(com|net)/],
];

// -------------------------------------------------------------------- folder

type Found = { rel: string; path: string };

async function walk(dir: string, prefix = ""): Promise<Found[]> {
  const out: Found[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name), rel)));
    else out.push({ rel, path: join(dir, e.name) });
  }
  return out;
}

/** Where the images are: <dir>/public, or public/region beside the repo's own region folder. */
function imagesDir(dir: string): string | null {
  if (existsSync(join(dir, "public"))) return join(dir, "public");
  if (basename(dir) === "region" && existsSync(join(dir, "../public/region"))) return resolve(dir, "../public/region");
  return null;
}

/** Every problem in a folder, or an empty list. Reads nothing outside it. */
export async function checkFolder(dir: string): Promise<string[]> {
  const errors: string[] = [];
  const read = async (name: string) => (existsSync(join(dir, name)) ? readFile(join(dir, name), "utf8") : null);
  const parsed: { region?: RegionFile; season?: SeasonFile; stack?: StackFile } = {};

  const load = async <T>(name: string, schema: z.ZodType<T>): Promise<T | undefined> => {
    const text = await read(name);
    if (text === null) {
      errors.push(`${name}: missing from ${dir}. Add it, or pull it from the bucket.`);
      return undefined;
    }
    const r = parseFile(schema, name, text);
    if (r.ok) return r.value;
    errors.push(...r.errors);
    return undefined;
  };
  parsed.region = await load("region.json", RegionFile);
  parsed.season = await load("season.json", SeasonFile);
  parsed.stack = await load("stack.tfvars.json", StackFile);
  if (parsed.season) errors.push(...checkSeason(parsed.season));
  if (parsed.region && parsed.season && parsed.region.timezone !== parsed.season.season.timezone)
    errors.push(`season.json: season.timezone: is ${parsed.season.season.timezone}, but region.json says ${parsed.region.timezone}. Make them the same.`);

  const images = imagesDir(dir);
  const opening: [number, number] | null = parsed.region ? [parsed.region.opening.width, parsed.region.opening.height] : null;
  const files: Found[] = (await walk(dir)).filter((f) => !f.rel.startsWith("public/"));
  if (!images) errors.push(`public: missing. Put the images in ${join(dir, "public")} (the repo's example keeps them in public/region).`);
  else {
    const found = await walk(images);
    for (const f of found) files.push({ rel: `public/${f.rel}`, path: f.path });
    for (const [name, spec] of Object.entries(IMAGES)) {
      const f = found.find((x) => x.rel === name);
      if (!f) {
        if (!spec.optional) errors.push(`public/${name}: missing. Every region needs it.`);
        continue;
      }
      const why = imageProblem(name, spec, await readFile(f.path), opening);
      if (why) errors.push(`public/${name}: ${why}`);
    }
    for (const f of found)
      if (!(f.rel in IMAGES)) errors.push(`public/${f.rel}: not a file name the app uses. Remove it or rename it to one of: ${Object.keys(IMAGES).join(", ")}.`);
  }

  const allowed = new Set<string>([...JSON_FILES, VERSIONS]);
  for (const f of files) {
    const size = (await stat(f.path)).size;
    if (size > MAX_BYTES) errors.push(`${f.rel}: is ${(size / 1048576).toFixed(1)} MB, and the limit is 5 MB. Compress it.`);
    if (!f.rel.startsWith("public/") && !allowed.has(f.rel)) errors.push(`${f.rel}: not a file a region supplies. Move private notes to the bucket's notes/ folder.`);
    if (/\.(json|svg)$/.test(f.rel)) {
      const text = await readFile(f.path, "utf8");
      for (const [what, pattern] of PATTERNS) if (pattern.test(text)) errors.push(`${f.rel}: looks like a ${what.toLowerCase()}. Remove it. Nothing was printed.`);
    }
  }
  return errors;
}

// ------------------------------------------------------------------- versions

type PulledFile = { versionId: string; etag: string };
export type Versions = { version: 1; env: Env; files: Record<string, PulledFile> };

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** The first 12 characters of the sha256 of the file's keys and values, with keys sorted. */
export const pinId = (v: Versions): string => createHash("sha256").update(canonical(v)).digest("hex").slice(0, 12);

const VersionsFile = z.object({
  version: z.literal(1),
  env: z.enum(["staging", "prod"]),
  files: z.record(z.string(), z.object({ versionId: z.string().min(1), etag: z.string() })),
});

async function readVersions(dir: string): Promise<Versions | null> {
  const path = join(dir, VERSIONS);
  if (!existsSync(path)) return null;
  const r = VersionsFile.safeParse(JSON.parse(await readFile(path, "utf8")));
  if (!r.success) throw new Error(`${path}: is not a versions file this script wrote. Pull again into a new folder.`);
  return r.data;
}

// --------------------------------------------------------------------- bucket

const isEnv = (s: string | undefined): s is Env => s === "staging" || s === "prod";

function where(io: Io) {
  const url = io.env.REGION_CONFIG;
  const m = url ? /^s3:\/\/([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])\/([A-Za-z0-9._/-]+?)\/?$/.exec(url) : null;
  if (!io.env.AWS_PROFILE) throw new Error("Set AWS_PROFILE to the profile for the region's AWS account, such as: export AWS_PROFILE=my-region. Nothing was changed.");
  if (!m) throw new Error("Set REGION_CONFIG to where the region files live, such as: export REGION_CONFIG=s3://<state bucket>/config. Nothing was changed.");
  return { bucket: m[1], prefix: m[2] };
}

async function openBucket(io: Io) {
  const { bucket, prefix } = where(io);
  const account = (await io.aws(["sts", "get-caller-identity", "--query", "Account", "--output", "text"])).trim();
  const s3 = (command: string, ...args: string[]) =>
    io.aws(["s3api", command, "--bucket", bucket, "--expected-bucket-owner", account, "--output", "json", ...args]);
  return { bucket, prefix, account, s3 };
}
type Bucket = Awaited<ReturnType<typeof openBucket>>;

type Remote = { versionId: string; etag: string };
const ListFile = z.object({
  Versions: z.array(z.object({ Key: z.string(), VersionId: z.string(), IsLatest: z.boolean(), ETag: z.string() })).default([]),
});

/** The newest version of each object under config/<env>/, apart from pins/ and notes/. */
async function listLatest(b: Bucket, env: Env): Promise<Map<string, Remote>> {
  const base = `${b.prefix}/${env}/`;
  const listed = ListFile.parse(JSON.parse((await b.s3("list-object-versions", "--prefix", base)) || "{}"));
  const out = new Map<string, Remote>();
  for (const v of listed.Versions) {
    const rel = v.Key.slice(base.length);
    if (!v.IsLatest || !v.Key.startsWith(base) || rel.startsWith("pins/") || rel.startsWith("notes/") || rel === "") continue;
    out.set(rel, { versionId: v.VersionId, etag: v.ETag });
  }
  return out;
}

async function download(b: Bucket, key: string, to: string, versionId?: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await b.s3("get-object", "--key", key, ...(versionId ? ["--version-id", versionId] : []), to);
}

function insideRepo(dir: string): boolean {
  const rel = relative(REPO, resolve(dir));
  return rel === "" || (!rel.startsWith("..") && !rel.startsWith(sep));
}

// ----------------------------------------------------------------------- pull

async function pull(env: Env, dirArg: string, pin: string | undefined, io: Io): Promise<void> {
  const dir = resolve(dirArg);
  if (insideRepo(dir) && io.env.REGION_DEPLOY !== "1")
    throw new Error(`${dir} is inside the repo. Pull into a new folder outside it, so a region's files cannot be committed. Nothing was changed.`);
  if (existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} is not empty. Use a new folder. Nothing was changed.`);

  const b = await openBucket(io);
  let entries: Map<string, Remote>;
  if (pin) {
    const pinned = join(dir, ".pin.json");
    await download(b, `${b.prefix}/${env}/pins/${pin}.json`, pinned);
    const v = VersionsFile.parse(JSON.parse(await readFile(pinned, "utf8")));
    if (v.env !== env) throw new Error(`Pin ${pin} is for ${v.env}, not ${env}.`);
    if (pinId(v) !== pin) throw new Error(`Pin ${pin} does not match what its file holds. Do not use it.`);
    entries = new Map(Object.entries(v.files).map(([rel, f]) => [rel, f]));
    await rmFile(pinned);
  } else {
    entries = await listLatest(b, env);
  }
  if (!entries.has("stack.tfvars.json")) throw new Error(`config/${env}/stack.tfvars.json is not in the bucket. Push the region's files first.`);

  const fetchOne = async (rel: string) => download(b, `${b.prefix}/${env}/${rel}`, join(dir, rel), entries.get(rel)!.versionId);
  await fetchOne("stack.tfvars.json");
  const stack = parseFile(StackFile, "stack.tfvars.json", await readFile(join(dir, "stack.tfvars.json"), "utf8"));
  if (!stack.ok) throw new Error(`${stack.errors.join("\n")}\nNothing else was fetched.`);
  if (stack.value.account_id !== b.account)
    throw new Error(`Signed in to AWS account ${b.account}, but stack.tfvars.json names ${stack.value.account_id}. Sign in to that account. Nothing else was fetched.`);
  for (const rel of [...entries.keys()].toSorted()) if (rel !== "stack.tfvars.json") await fetchOne(rel);

  const versions: Versions = {
    version: 1,
    env,
    files: Object.fromEntries([...entries].toSorted(([a], [c]) => (a < c ? -1 : 1)).map(([rel, r]) => [rel, { versionId: r.versionId, etag: r.etag }])),
  };
  await writeFile(join(dir, VERSIONS), `${JSON.stringify(JSON.parse(canonical(versions)), null, 2)}\n`);

  const id = pinId(versions);
  if (pin && id !== pin) throw new Error(`The files fetched make pin ${id}, not ${pin}.`);
  const errors = await checkFolder(dir);
  if (errors.length) throw new Error(`What was fetched failed the check:\n${errors.join("\n")}\nIt is in ${dir}.`);
  io.print(`Pulled ${entries.size} files for ${env} into ${dir}. Pin ${id}.`);
}

const rmFile = (path: string) => rm(path, { force: true });

// ----------------------------------------------------------------------- push

/** Lines only in `from`, then only in `to`, so a person sees what changes. */
function lineDiff(from: string, to: string): string[] {
  const a = from.split("\n");
  const c = to.split("\n");
  const inA = new Set(a);
  const inC = new Set(c);
  const out = [...a.filter((l) => !inC.has(l)).map((l) => `    - ${l}`), ...c.filter((l) => !inA.has(l)).map((l) => `    + ${l}`)];
  return out.length > 40 ? [...out.slice(0, 40), `    ... ${out.length - 40} more lines`] : out;
}

async function push(env: Env, dirArg: string, io: Io): Promise<void> {
  const dir = resolve(dirArg);
  const errors = await checkFolder(dir);
  if (errors.length) throw new Error(`The check failed. Nothing was changed.\n${errors.join("\n")}`);
  const region = JSON.parse(await readFile(join(dir, "region.json"), "utf8")) as { example?: boolean };
  const season = JSON.parse(await readFile(join(dir, "season.json"), "utf8")) as { example?: boolean };
  if (region.example || season.example) throw new Error("This is the example region (it has example: true). Write the region's own files. Nothing was changed.");
  const stack = StackFile.parse(JSON.parse(await readFile(join(dir, "stack.tfvars.json"), "utf8")));
  if (stack.env !== env) throw new Error(`stack.tfvars.json is for ${stack.env}, not ${env}. Nothing was changed.`);

  const held = `${stack.name}-${env}`;
  if (io.env.REGION_LOCK_HELD !== held) return io.lock(stack.name, env, ["push", env, dir]);

  const b = await openBucket(io);
  if (b.account !== stack.account_id)
    throw new Error(`Signed in to AWS account ${b.account}, but stack.tfvars.json names ${stack.account_id}. Nothing was changed.`);
  if (!(await b.s3("get-bucket-versioning")).includes('"Enabled"'))
    throw new Error(`${b.bucket} keeps no earlier versions, so a change could not be undone. Run scripts/region/bootstrap.sh ${b.bucket}. Nothing was changed.`);
  const block = JSON.parse((await b.s3("get-public-access-block")) || "{}") as { PublicAccessBlockConfiguration?: Record<string, boolean> };
  const cfg = block.PublicAccessBlockConfiguration;
  if (!cfg || !["BlockPublicAcls", "IgnorePublicAcls", "BlockPublicPolicy", "RestrictPublicBuckets"].every((k) => cfg[k] === true))
    throw new Error(`${b.bucket} does not block all public access. Run scripts/region/bootstrap.sh ${b.bucket}. Nothing was changed.`);

  const remote = await listLatest(b, env);
  const pulled = await readVersions(dir);
  if (pulled && pulled.env !== env) throw new Error(`The folder was pulled from ${pulled.env}, not ${env}. Nothing was changed.`);

  const local: Found[] = [];
  for (const f of await walk(dir)) if (f.rel !== VERSIONS && !f.rel.startsWith(".")) local.push(f);
  const images = imagesDir(dir);
  const mine = local.filter((f) => !f.rel.startsWith("public/"));
  if (images) for (const f of await walk(images)) mine.push({ rel: `public/${f.rel}`, path: f.path });

  const plan: { rel: string; path: string; body: Buffer; etag: string | null }[] = [];
  for (const f of mine.toSorted((x, y) => (x.rel < y.rel ? -1 : 1))) {
    const body = await readFile(f.path);
    const there = remote.get(f.rel);
    const was = pulled?.files[f.rel];
    if (was && there && there.versionId !== was.versionId)
      throw new Error(`${f.rel} was changed in the bucket after this folder was pulled. Pull again into a new folder and redo your change. Nothing was changed.`);
    if (there && there.etag.replaceAll('"', "") === createHash("md5").update(body).digest("hex")) {
      io.print(`  same     ${f.rel}`);
      continue;
    }
    io.print(`  ${there ? "changed " : "new     "} ${f.rel} (${body.length} bytes)`);
    if (there && /\.(json|svg)$/.test(f.rel)) {
      const old = join(dir, `.remote-${basename(f.rel)}`);
      await download(b, `${b.prefix}/${env}/${f.rel}`, old, there.versionId);
      for (const line of lineDiff(await readFile(old, "utf8"), body.toString("utf8"))) io.print(line);
      await rmFile(old);
    }
    plan.push({ rel: f.rel, path: f.path, body, etag: there ? (was?.etag ?? there.etag) : null });
  }
  for (const rel of remote.keys()) if (!mine.some((f) => f.rel === rel)) io.print(`  bucket only ${rel} (push never deletes)`);
  if (!plan.length) return io.print(`No change. Nothing was written to ${env}.`);

  for (const p of plan) {
    try {
      await b.s3(
        "put-object",
        "--key",
        `${b.prefix}/${env}/${p.rel}`,
        "--body",
        p.path,
        "--content-type",
        typeOf(p.rel),
        ...(p.etag ? ["--if-match", p.etag] : ["--if-none-match", "*"]),
      );
    } catch (e) {
      const text = String(e);
      if (/PreconditionFailed|412|ConditionalRequestConflict/.test(text))
        throw new Error(`${p.rel} was changed by someone else just now, so it was not written. Pull again into a new folder and redo your change.`, { cause: e });
      throw e;
    }
    io.print(`  wrote    ${p.rel}`);
  }
  io.print(`Pushed ${plan.length} file(s) to ${env}. The app does not read them until a deploy pulls them.`);
}

// ------------------------------------------------------------------------ pin

/** For package.sh: the pin id of region/, or why this folder must not be built for a deploy. */
async function pin(dirArg: string, io: Io): Promise<void> {
  const dir = resolve(dirArg);
  for (const name of ["region.json", "season.json"]) {
    const text = existsSync(join(dir, name)) ? (JSON.parse(await readFile(join(dir, name), "utf8")) as { example?: boolean }) : null;
    if (!text) throw new Error(`${name} is missing from ${dir}.`);
    if (text.example) throw new Error(`${dir}/${name} is the example region. A deploy builds the region's own files: pull them over region/ first.`);
  }
  const v = await readVersions(dir);
  if (!v) throw new Error(`${dir}/${VERSIONS} is missing. A deploy builds files pulled from the bucket: run pull, then overlay them.`);
  io.print(pinId(v));
}

// ------------------------------------------------------------------------ run

export async function run(args: string[], io: Io): Promise<void> {
  const [command, a, b, flag, value, extra] = args;
  if (command === "check" && a && !b) {
    const errors = await checkFolder(resolve(a));
    if (errors.length) throw new Error(`${errors.length} problem(s):\n${errors.join("\n")}`);
    return io.print(`${a}: all three files and the images pass.`);
  }
  if (command === "pin" && a && !b) return pin(a, io);
  if (isEnv(a) && b && command === "pull") {
    if (!flag) return pull(a, b, undefined, io);
    if (flag === "--pin" && value && !extra && /^[0-9a-f]{12}$/.test(value)) return pull(a, b, value, io);
  }
  if (isEnv(a) && b && command === "push" && !flag) return push(a, b, io);
  throw new Error(`Usage: ${USAGE}`);
}

const exec = promisify(execFile);

function realIo(): Io {
  const env = { ...process.env, AWS_REGION: "us-east-1" };
  return {
    aws: async (args) => (await exec("aws", args, { env, maxBuffer: 64 * 1024 * 1024 })).stdout,
    print: (line) => console.log(line),
    env,
    lock: (name, e, argv) =>
      new Promise<void>((done, fail) => {
        const child = spawn(
          "bash",
          [join(REPO, "scripts/region/lock.sh"), name, e, "npx", "--no-install", "tsx", join(REPO, "scripts/region/config.ts"), ...argv],
          { stdio: "inherit", env, cwd: REPO },
        );
        child.on("exit", (code) => (code === 0 ? done() : fail(new Error(`Stopped (exit ${code}).`))));
      }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  run(process.argv.slice(2), realIo()).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
