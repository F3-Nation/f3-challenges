/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- these tests edit JSON files whose shape the schemas check */
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkSeason, RegionFile, SeasonFile, StackFile } from "@/app/lib/region-schema";
import { checkFolder, run, type Io } from "@/scripts/region/config";

const REPO = join(import.meta.dirname, "..");
const ACCOUNT = "111111111111";
const read = (path: string) => JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
const example = (name: string) => read(join(REPO, "region", name));

let tmp: string;
beforeEach(() => void (tmp = mkdtempSync(join(tmpdir(), "region-test-"))));
afterEach(() => rmSync(tmp, { recursive: true }));

/** The example region as a folder, written as a real region would: no example flag, its own account. */
function folder(name: string, change: (f: { region: Record<string, any>; season: Record<string, any>; stack: Record<string, any> }) => void = () => {}) {
  const dir = join(tmp, name);
  mkdirSync(dir);
  const f = { region: example("region.json"), season: example("season.json"), stack: example("stack.tfvars.json") };
  delete f.region.example;
  delete f.season.example;
  f.stack.account_id = ACCOUNT;
  f.stack.env = "staging";
  f.stack.production = false;
  change(f);
  writeFileSync(join(dir, "region.json"), JSON.stringify(f.region));
  writeFileSync(join(dir, "season.json"), JSON.stringify(f.season));
  writeFileSync(join(dir, "stack.tfvars.json"), JSON.stringify(f.stack));
  cpSync(join(REPO, "public/region"), join(dir, "public"), { recursive: true });
  return dir;
}

// ---------------------------------------------------------------- the example

describe("the example region", () => {
  it("passes the check, images included", async () => {
    expect(await checkFolder(join(REPO, "region"))).toEqual([]);
  });

  it("is marked as the example", () => {
    expect(example("region.json").example).toBe(true);
    expect(example("season.json").example).toBe(true);
    expect(example("stack.tfvars.json")).toMatchObject({ account_id: "000000000000" });
  });

  it("keeps the shapes the tests and seed-fake need", () => {
    const lines = SeasonFile.parse(example("season.json")).lines;
    const slugs = lines.map((l) => l.slug);
    for (const s of ["post", "outpost", "dr", "q", "fng", "pre-party"]) expect(slugs).toContain(s);
    expect(lines.filter((l) => l.kind === "counter" && l.startsOn && l.endsOn)).toHaveLength(1);
    expect(lines.some((l) => l.status === "draft" && l.rule)).toBe(true);
    expect(lines.some((l) => l.status === "draft" && !l.rule)).toBe(true);
    const awards = lines.flatMap((l) => (l.award ? [{ ...l.award, seasonCap: l.rule?.seasonCap }] : []));
    expect(awards.some((a) => a.kind === "days" && a.seasonCap === 2)).toBe(true);
    expect(awards.some((a) => a.kind === "aos" && a.period === "month")).toBe(true);
    expect(awards.some((a) => a.kind === "aos" && a.period === "season")).toBe(true);
  });
});

// ------------------------------------------------------------------ the rules

describe("each rule fails with a message that says what to do", () => {
  const season = () => SeasonFile.parse(example("season.json"));
  const withLines = (change: (lines: ReturnType<typeof season>["lines"]) => void) => {
    const s = season();
    change(s.lines);
    return checkSeason(s);
  };
  const line = (lines: ReturnType<typeof season>["lines"], slug: string) => lines.find((l) => l.slug === slug)!;

  it("accepts the example", () => expect(checkSeason(season())).toEqual([]));

  it("refuses a key it does not know, naming the path", () => {
    const r = SeasonFile.safeParse({ ...example("season.json"), extra: 1 });
    expect(r.success).toBe(false);
    const bad = RegionFile.safeParse({ ...example("region.json"), shortname: "x" });
    expect(bad.success).toBe(false);
  });

  it("wants exactly three tiers", () => {
    const s = example("season.json");
    s.season.tiers = s.season.tiers.slice(0, 2);
    const r = SeasonFile.safeParse(s);
    expect(r.success ? "" : r.error.issues[0].message).toContain("exactly three tiers");
  });

  it("wants tier points to rise", () => {
    const s = season();
    s.season.tiers[1].points = 10;
    expect(checkSeason(s).join("\n")).toContain("season.tiers.1.points: must be more than the tier before it");
  });

  it("refuses a date that is not real", () => {
    const s = example("season.json");
    s.season.startsOn = "2027-02-30";
    const r = SeasonFile.safeParse(s);
    expect(r.success ? "" : r.error.issues[0].message).toContain("real date written YYYY-MM-DD");
  });

  it("refuses a season that ends before it starts", () => {
    const s = season();
    s.season.endsOn = "2026-12-31";
    expect(checkSeason(s).join("\n")).toContain("season.endsOn: must not be before season.startsOn");
  });

  it("refuses a repeated slug and a repeated name", () => {
    expect(withLines((l) => void (l[1].slug = l[0].slug)).join("\n")).toContain('"post" is used again');
    expect(withLines((l) => void (l[1].name = l[0].name.toUpperCase())).join("\n")).toContain("is used again");
  });

  it("wants a rule on a published line", () => {
    expect(withLines((l) => void (line(l, "read-a-book").rule = null)).join("\n")).toContain('"read-a-book" is published, so it needs a rule');
  });

  it("allows a unit and target on a counter only", () => {
    expect(withLines((l) => void (line(l, "post").unit = "miles")).join("\n")).toContain("only a counter has a unit");
    expect(withLines((l) => void (line(l, "post").rule!.target = 5)).join("\n")).toContain("only a counter has a target");
    expect(withLines((l) => void (line(l, "trail-steps").unit = null)).join("\n")).toContain("is a counter, so it needs a unit");
  });

  it("keeps a line's own dates inside the season and in pairs", () => {
    expect(withLines((l) => void (line(l, "trail-steps").endsOn = "2028-01-01")).join("\n")).toContain("must sit inside the season");
    expect(withLines((l) => void (line(l, "trail-steps").endsOn = null)).join("\n")).toContain("both startsOn and endsOn");
  });

  it("refuses an award object on a line that is not an award", () => {
    expect(withLines((l) => void (line(l, "post").award = { label: "X", kind: "aos", period: "season" })).join("\n")).toContain('only a line with kind "award"');
  });

  it("checks a days award", () => {
    expect(withLines((l) => void (line(l, "early-bird").award!.need = 6)).join("\n")).toContain("is 6, but only 5 day(s) count");
    expect(withLines((l) => void (line(l, "early-bird").award!.weekdays = [1, 1, 2])).join("\n")).toContain("lists a day twice");
  });

  it("refuses a week period on an AO award", () => {
    expect(withLines((l) => void (line(l, "trail-tour").award!.period = "week")).join("\n")).toContain('cannot use "week"');
  });

  it("refuses a count award on a counter, and on a line that is not there", () => {
    const count = { label: "Q Month", kind: "count", period: "month", need: 4 } as const;
    expect(withLines((l) => void (line(l, "read-a-book").award = { ...count, line: "trail-steps" }, (line(l, "read-a-book").kind = "award"))).join("\n")).toContain("is a counter, which already pays at its own target");
    expect(withLines((l) => void (line(l, "read-a-book").award = { ...count, line: "nope" }, (line(l, "read-a-book").kind = "award"))).join("\n")).toContain('"nope" is not a line');
    expect(withLines((l) => void (line(l, "read-a-book").award = { ...count, line: "q" }, (line(l, "read-a-book").kind = "award"))).join("\n")).toEqual("");
  });

  it("checks what an award replaces", () => {
    expect(withLines((l) => void (line(l, "trail-tour").award!.replaces = "post")).join("\n")).toContain("is not an award line");
    expect(withLines((l) => void (line(l, "trail-tour").award!.replaces = "trail-tour")).join("\n")).toContain("cannot replace itself");
    expect(withLines((l) => void (line(l, "grand-tour").rule!.capPeriod = "month")).join("\n")).toContain("both awards must pay once a season");
    expect(withLines((l) => void (line(l, "grand-tour").award!.replaces = "trail-tour")).join("\n")).toContain("cannot itself be replaced");
  });

  it("wants slackChannel to be null or a # and a name", () => {
    expect(RegionFile.safeParse({ ...example("region.json"), slackChannel: "winter" }).success).toBe(false);
    expect(RegionFile.safeParse({ ...example("region.json"), slackChannel: null }).success).toBe(true);
  });

  it("refuses copy the app has no string for", () => {
    const r = RegionFile.safeParse({ ...example("region.json"), copy: { home: { headlin: "x" } } });
    expect(r.success ? "" : r.error.issues[0].message).toContain("names a string the app does not have");
  });

  it("wants a real account number and a domain under the zone", () => {
    expect(StackFile.safeParse({ ...example("stack.tfvars.json"), account_id: "123" }).success).toBe(false);
    expect(StackFile.safeParse({ ...example("stack.tfvars.json"), domain: "other.org" }).success).toBe(false);
    const named = (name: string) => StackFile.safeParse({ ...example("stack.tfvars.json"), name }).success;
    expect(["f3-trailhead", "abc"].map(named)).toEqual([true, true]);
    expect(["ab", "-abc", "abc-", "Abc", "a".repeat(21)].map(named)).toEqual([false, false, false, false, false]);
  });
});

describe("check on a folder", () => {
  it("names a missing, misnamed or wrongly sized image", async () => {
    const dir = folder("images");
    rmSync(join(dir, "public/logo.svg"));
    cpSync(join(dir, "public/icon-192x192.png"), join(dir, "public/icon-384x384.png"));
    writeFileSync(join(dir, "public/stray.png"), "x");
    const out = (await checkFolder(dir)).join("\n");
    expect(out).toContain("public/logo.svg: missing");
    expect(out).toContain("public/icon-384x384.png: is 192 x 192, and must be 384 x 384");
    expect(out).toContain("public/stray.png: not a file name the app uses");
  });

  it("checks the opening picture against region.json", async () => {
    const dir = folder("opening", ({ region }) => void (region.opening = { width: 500, height: 700 }));
    expect((await checkFolder(dir)).join("\n")).toContain("public/opening.jpg: is 1024 x 1536, and must be 500 x 700");
  });

  it("wants a video at the size the install page holds for it", async () => {
    const box = (type: string, ...body: Buffer[]) => {
      const all = Buffer.concat(body);
      const head = Buffer.alloc(8);
      head.writeUInt32BE(all.length + 8);
      head.write(type, 4, "latin1");
      return Buffer.concat([head, all]);
    };
    const track = (w: number, h: number, turned = false) => {
      const b = Buffer.alloc(84);
      b.writeInt32BE(turned ? 0 : 0x10000, 40);
      b.writeUInt32BE(w * 0x10000, 76);
      b.writeUInt32BE(h * 0x10000, 80);
      return box("trak", box("tkhd", b));
    };
    // The sound track comes first and has no size.
    const video = (...of: Parameters<typeof track>) => Buffer.concat([box("ftyp", Buffer.from("mp42")), box("mdat", Buffer.alloc(9)), box("moov", track(0, 0), track(...of))]);
    const dir = folder("videos");
    const check = async (ios: Buffer, android: Buffer) => {
      writeFileSync(join(dir, "public/install-ios.mp4"), ios);
      writeFileSync(join(dir, "public/install-android.mp4"), android);
      return (await checkFolder(dir)).filter((e) => e.includes("install-"));
    };
    expect(await check(video(720, 1710), video(1744, 720, true))).toEqual([]);
    expect(await check(video(1080, 1920), video(720, 1710))).toEqual([
      "public/install-ios.mp4: is 1080 x 1920, and must be 720 x 1710.",
      "public/install-android.mp4: is 720 x 1710, and must be 720 x 1744.",
    ]);
    expect((await check(video(720, 1710).subarray(0, 40), Buffer.from("not a video"))).join()).toMatch(/ios.*not a readable MP4.*android.*not a readable MP4/);
  });

  it("refuses a file over 5 MB", async () => {
    const dir = folder("big");
    writeFileSync(join(dir, "public/install-ios.mp4"), Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypmp42"), Buffer.alloc(6 * 1024 * 1024)]));
    expect((await checkFolder(dir)).join("\n")).toMatch(/install-ios\.mp4: is 6\.0 MB, and the limit is 5 MB/);
  });

  it("refuses text that looks like PAX data, without printing it", async () => {
    const dir = folder("pax", ({ region }) => void (region.prize = `mail pat.example@${"gmail"}.com`));
    const out = (await checkFolder(dir)).join("\n");
    expect(out).toContain("region.json: looks like a email address");
    expect(out).not.toContain("pat.example");
  });

  it("refuses a script in the logo", async () => {
    const dir = folder("svg");
    writeFileSync(join(dir, "public/logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><script>x</script></svg>');
    expect((await checkFolder(dir)).join("\n")).toContain("public/logo.svg: has a script");
  });

  it("says the zone and season must share a time zone", async () => {
    const dir = folder("tz", ({ season }) => void (season.season.timezone = "America/Chicago"));
    expect((await checkFolder(dir)).join("\n")).toContain("season.timezone: is America/Chicago, but region.json says America/New_York");
  });
});

// ----------------------------------------------------------------- the bucket

type Version = { id: string; body: Buffer; latest: boolean };

/** A versioned S3 bucket in memory, behind the AWS CLI commands the script runs. */
function fakeBucket({ account = ACCOUNT, versioning = "Enabled", blocked = true } = {}) {
  const objects = new Map<string, Version[]>();
  const calls: string[][] = [];
  const printed: string[] = [];
  const locks: string[][] = [];
  let n = 0;
  const etag = (b: Buffer) => `"${createHash("md5").update(b).digest("hex")}"`;
  const put = (key: string, body: Buffer) => {
    const list = objects.get(key) ?? [];
    for (const v of list) v.latest = false;
    list.push({ id: `v${++n}`, body, latest: true });
    objects.set(key, list);
  };
  const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
  const aws = (args: string[]): Promise<string> => {
    calls.push(args);
    if (args[0] === "sts") return Promise.resolve(`${account}\n`);
    switch (args[1]) {
      case "get-bucket-versioning":
        return Promise.resolve(`{"Status":"${versioning}"}`);
      case "get-public-access-block":
        return Promise.resolve(JSON.stringify({ PublicAccessBlockConfiguration: { BlockPublicAcls: blocked, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true } }));
      case "list-object-versions": {
        const prefix = after(args, "--prefix");
        return Promise.resolve(
          JSON.stringify({
            Versions: [...objects]
              .filter(([k]) => k.startsWith(prefix))
              .flatMap(([k, list]) => list.map((v) => ({ Key: k, VersionId: v.id, IsLatest: v.latest, ETag: etag(v.body) }))),
          }),
        );
      }
      case "get-object": {
        const list = objects.get(after(args, "--key"));
        const want = args.includes("--version-id") ? list?.find((v) => v.id === after(args, "--version-id")) : list?.find((v) => v.latest);
        if (!want) return Promise.reject(new Error("An error occurred (NoSuchKey) when calling the GetObject operation"));
        writeFileSync(args[args.length - 1], want.body);
        return Promise.resolve("{}");
      }
      case "put-object": {
        const key = after(args, "--key");
        const latest = objects.get(key)?.find((v) => v.latest);
        if (args.includes("--if-none-match") && latest) return Promise.reject(new Error("An error occurred (PreconditionFailed) when calling the PutObject operation"));
        if (args.includes("--if-match") && (!latest || etag(latest.body) !== after(args, "--if-match")))
          return Promise.reject(new Error("An error occurred (PreconditionFailed) when calling the PutObject operation"));
        put(key, readFileSync(after(args, "--body")));
        return Promise.resolve("{}");
      }
      default:
        return Promise.reject(new Error(`unexpected: ${args.join(" ")}`));
    }
  };
  const io: Io = {
    aws,
    print: (l) => void printed.push(l),
    env: { AWS_PROFILE: "test", REGION_CONFIG: "s3://state-bucket/config" },
    lock: (name, env, argv) => {
      locks.push([name, env, ...argv]);
      return run(argv, { ...io, env: { ...io.env, REGION_LOCK_HELD: `${name}-${env}` } });
    },
  };
  return {
    io,
    objects,
    calls,
    locks,
    put,
    out: () => printed.join("\n"),
    writes: () => calls.filter((c) => c[1] === "put-object"),
    keys: (env: string) => [...objects.keys()].filter((k) => k.startsWith(`config/${env}/`)).map((k) => k.slice(`config/${env}/`.length)).sort(),
  };
}

const files = (dir: string, prefix = ""): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]));

describe("push", () => {
  it("checks, then uploads every file to config/<env>/ under the lock", async () => {
    const s3 = fakeBucket();
    const dir = folder("p1");
    await run(["push", "staging", dir], s3.io);
    expect(s3.locks).toEqual([["trailhead", "staging", "push", "staging", dir]]);
    expect(s3.keys("staging")).toEqual(files(dir).sort());
    expect(s3.writes().every((c) => c.includes("--if-none-match"))).toBe(true);
    expect(s3.out()).toContain("Pushed 14 file(s) to staging");
  });

  it("writes only what changed, with the ETag it saw", async () => {
    const s3 = fakeBucket();
    const dir = folder("p2");
    await run(["push", "staging", dir], s3.io);
    const before = s3.writes().length;
    await run(["push", "staging", dir], s3.io);
    expect(s3.writes()).toHaveLength(before);
    expect(s3.out()).toContain("No change. Nothing was written to staging.");

    const region = read(join(dir, "region.json"));
    region.prize = "A new prize";
    writeFileSync(join(dir, "region.json"), JSON.stringify(region));
    await run(["push", "staging", dir], s3.io);
    const last = s3.writes().at(-1)!;
    expect(s3.writes()).toHaveLength(before + 1);
    expect(last[last.indexOf("--key") + 1]).toBe("config/staging/region.json");
    expect(last).toContain("--if-match");
    expect(s3.out()).toContain("+ {");
  });

  it("refuses a changed ETag and says to pull again", async () => {
    const s3 = fakeBucket();
    const dir = folder("p3");
    await run(["push", "staging", dir], s3.io);
    // Someone else changes region.json, then this person changes it from a folder with an old pull.
    const regionKey = "config/staging/region.json";
    const mine = read(join(dir, "region.json"));
    mine.prize = "Mine";
    writeFileSync(join(dir, "region.json"), JSON.stringify(mine));
    const old = s3.objects.get(regionKey)![0];
    const stale = JSON.stringify({ version: 1, env: "staging", files: { "region.json": { versionId: old.id, etag: `"${createHash("md5").update(old.body).digest("hex")}"` } } });
    writeFileSync(join(dir, "versions.json"), stale);
    s3.put(regionKey, Buffer.from(JSON.stringify({ ...mine, prize: "Theirs" })));
    const wrote = s3.writes().length;
    await expect(run(["push", "staging", dir], s3.io)).rejects.toThrow(/was changed in the bucket after this folder was pulled. Pull again/);
    expect(s3.writes()).toHaveLength(wrote);
  });

  it("stops on a precondition failure at write time too", async () => {
    const s3 = fakeBucket();
    const dir = folder("p4");
    await run(["push", "staging", dir], s3.io);
    const region = read(join(dir, "region.json"));
    region.prize = "Mine";
    writeFileSync(join(dir, "region.json"), JSON.stringify(region));
    const inner = s3.io.aws;
    // The change lands between the listing and the write.
    s3.io.aws = (args) => {
      if (args[1] === "put-object") s3.put("config/staging/region.json", Buffer.from("{}"));
      return inner(args);
    };
    await expect(run(["push", "staging", dir], s3.io)).rejects.toThrow(/changed by someone else just now.*Pull again/);
  });

  it("refuses the example, an env that does not match, and the wrong account", async () => {
    const s3 = fakeBucket();
    await expect(run(["push", "staging", join(REPO, "region")], s3.io)).rejects.toThrow(/example region/);
    await expect(run(["push", "prod", folder("p5")], s3.io)).rejects.toThrow(/stack.tfvars.json is for staging, not prod/);
    const other = fakeBucket({ account: "222222222222" });
    await expect(run(["push", "staging", folder("p6")], other.io)).rejects.toThrow(/Signed in to AWS account 222222222222, but stack.tfvars.json names 111111111111/);
    expect(s3.writes()).toHaveLength(0);
    expect(other.writes()).toHaveLength(0);
  });

  it("refuses a bucket with versioning off or public access not blocked", async () => {
    await expect(run(["push", "staging", folder("p7")], fakeBucket({ versioning: "Suspended" }).io)).rejects.toThrow(/keeps no earlier versions/);
    await expect(run(["push", "staging", folder("p8")], fakeBucket({ blocked: false }).io)).rejects.toThrow(/does not block all public access/);
  });

  it("refuses a folder that fails the check, before any call", async () => {
    const s3 = fakeBucket();
    const dir = folder("p9");
    rmSync(join(dir, "public/opening.jpg"));
    await expect(run(["push", "staging", dir], s3.io)).rejects.toThrow(/public\/opening.jpg: missing/);
    expect(s3.calls).toHaveLength(0);
  });

  it("stops with a line that says what to set when the shell names nothing", async () => {
    const s3 = fakeBucket();
    const dir = folder("p10");
    await expect(run(["push", "staging", dir], { ...s3.io, env: { ...s3.io.env, REGION_CONFIG: undefined, REGION_LOCK_HELD: "trailhead-staging" } })).rejects.toThrow(/Set REGION_CONFIG/);
    await expect(run(["push", "staging", dir], { ...s3.io, env: { REGION_CONFIG: "s3://b/config", REGION_LOCK_HELD: "trailhead-staging" } })).rejects.toThrow(/Set AWS_PROFILE/);
  });
});

describe("pull", () => {
  it("fetches the newest versions by id, writes versions.json and checks the result", async () => {
    const s3 = fakeBucket();
    await run(["push", "staging", folder("src")], s3.io);
    s3.put("config/staging/pins/abc.json", Buffer.from("{}"));
    s3.put("config/staging/notes/private.md", Buffer.from("x"));
    const out = join(tmp, "pulled");
    await run(["pull", "staging", out], s3.io);
    const gets = s3.calls.filter((c) => c[1] === "get-object");
    expect(gets.length).toBe(14);
    expect(gets.every((c) => c.includes("--version-id"))).toBe(true);
    expect(files(out).sort()).toEqual([...files(join(tmp, "src")), "versions.json"].sort());
    expect(Object.keys(read(join(out, "versions.json")).files)).not.toContain("notes/private.md");
    expect(s3.out()).toMatch(/Pulled 14 files for staging into .* Pin [0-9a-f]{12}\./);
  });

  it("with a pin asks for exactly those VersionIds, even after a newer push", async () => {
    const s3 = fakeBucket();
    const src = folder("src");
    await run(["push", "staging", src], s3.io);
    await run(["pull", "staging", join(tmp, "first")], s3.io);
    const pin = /Pin ([0-9a-f]{12})/.exec(s3.out())![1];
    const versions = read(join(tmp, "first/versions.json"));
    s3.put(`config/staging/pins/${pin}.json`, Buffer.from(JSON.stringify(versions)));
    // A newer region.json is published after the pin.
    s3.put("config/staging/region.json", Buffer.from(JSON.stringify({ ...read(join(src, "region.json")), prize: "Newer" })));

    s3.calls.length = 0;
    await run(["pull", "staging", join(tmp, "second"), "--pin", pin], s3.io);
    const asked = s3.calls.filter((c) => c[1] === "get-object" && !c.includes("pins/".concat(pin, ".json")) && c.includes("--version-id")).map((c) => [c[c.indexOf("--key") + 1], c[c.indexOf("--version-id") + 1]]);
    for (const [key, id] of asked) expect(versions.files[key.replace("config/staging/", "")].versionId).toBe(id);
    expect(read(join(tmp, "second/region.json")).prize).not.toBe("Newer");
    expect(readFileSync(join(tmp, "second/region.json"))).toEqual(readFileSync(join(tmp, "first/region.json")));
  });

  it("refuses a pin whose file does not match its name", async () => {
    const s3 = fakeBucket();
    await run(["push", "staging", folder("src")], s3.io);
    await run(["pull", "staging", join(tmp, "first")], s3.io);
    s3.put("config/staging/pins/000000000000.json", readFileSync(join(tmp, "first/versions.json")));
    await expect(run(["pull", "staging", join(tmp, "second"), "--pin", "000000000000"], s3.io)).rejects.toThrow(/does not match what its file holds/);
  });

  it("refuses a folder inside the repo, and one that is not empty", async () => {
    const s3 = fakeBucket();
    await expect(run(["pull", "staging", join(REPO, "pulled-region")], s3.io)).rejects.toThrow(/inside the repo/);
    expect(s3.calls).toHaveLength(0);
    expect(existsSync(join(REPO, "pulled-region"))).toBe(false);
    mkdirSync(join(tmp, "full"));
    writeFileSync(join(tmp, "full/x"), "x");
    await expect(run(["pull", "staging", join(tmp, "full")], s3.io)).rejects.toThrow(/is not empty/);
  });

  it("refuses when the signed-in account is not the one in stack.tfvars.json", async () => {
    const s3 = fakeBucket();
    await run(["push", "staging", folder("src")], s3.io);
    const wrong = fakeBucket({ account: "222222222222" });
    for (const [k, list] of s3.objects) wrong.objects.set(k, list);
    await expect(run(["pull", "staging", join(tmp, "out")], wrong.io)).rejects.toThrow(/Signed in to AWS account 222222222222, but stack.tfvars.json names 111111111111/);
    expect(wrong.calls.filter((c) => c[1] === "get-object")).toHaveLength(1);
  });

  it("stops when what it fetched fails the check", async () => {
    const s3 = fakeBucket();
    await run(["push", "staging", folder("src")], s3.io);
    s3.put("config/staging/season.json", Buffer.from('{"version":1}'));
    await expect(run(["pull", "staging", join(tmp, "bad")], s3.io)).rejects.toThrow(/What was fetched failed the check/);
  });
});

describe("pin", () => {
  it("refuses the example, and a folder with no versions.json", async () => {
    const s3 = fakeBucket();
    await expect(run(["pin", join(REPO, "region")], s3.io)).rejects.toThrow(/is the example region/);
    await expect(run(["pin", folder("nov")], s3.io)).rejects.toThrow(/versions.json is missing/);
  });

  it("prints the pin that pull printed", async () => {
    const s3 = fakeBucket();
    await run(["push", "staging", folder("src")], s3.io);
    await run(["pull", "staging", join(tmp, "got")], s3.io);
    const printed = /Pin ([0-9a-f]{12})/.exec(s3.out())![1];
    await run(["pin", join(tmp, "got")], s3.io);
    expect(s3.out().trim().endsWith(printed)).toBe(true);
  });
});
