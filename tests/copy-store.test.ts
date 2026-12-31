import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_COPY, readCopy } from "@/app/lib/site-copy";
import { typeBack } from "@/db/non-prod-guard";
import { COPY_KEY, type Env, run } from "@/scripts/copy-store";

const ACCOUNT = "111111111111";
let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), "copy-test-"))));
afterEach(() => rmSync(dir, { recursive: true }));

const saying = (headline: string) => JSON.stringify({ version: 1, home: { headline } });
const draft = (text: string) => {
  const path = join(dir, "draft.json");
  writeFileSync(path, text);
  return path;
};

const etag = (body = "") => `"${createHash("md5").update(body).digest("hex")}"`;

/** An S3 bucket in memory, behind the few AWS CLI commands the script runs. */
function fakeAws(published: string[] = [], options: { account?: string; files?: Env; versioning?: string } = {}) {
  const { account = ACCOUNT, files = "staging", versioning = '{"Status":"Enabled"}' } = options;
  const versions = [...published];
  const calls: string[][] = [];
  const printed: string[] = [];
  const aws = (args: string[]): Promise<string> => {
    calls.push(args);
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    switch (args[1]) {
      case "get-caller-identity":
        return Promise.resolve(`${account}\n`);
      case "get-bucket-versioning":
        return Promise.resolve(versioning);
      case "get-object": {
        const id = args.includes("--version-id") ? Number(after("--version-id").slice(1)) : versions.length;
        const body = versions[id - 1];
        if (body === undefined)
          return Promise.reject(new Error("An error occurred (NoSuchKey) when calling the GetObject operation"));
        writeFileSync(args[args.length - 1], body);
        return Promise.resolve(JSON.stringify({ ETag: etag(body) }));
      }
      case "put-object":
        // As S3 does: --if-match is for the version it names, --if-none-match for no file at all.
        if (args.includes("--if-match") ? `"${after("--if-match")}"` !== etag(versions.at(-1)) : versions.length)
          return Promise.reject(new Error("An error occurred (PreconditionFailed) when calling the PutObject operation"));
        versions.push(readFileSync(after("--body"), "utf8"));
        return Promise.resolve("{}");
      case "list-object-versions":
        return Promise.resolve(
          JSON.stringify({
            Versions: versions.map((_, i) => ({
              Key: COPY_KEY,
              VersionId: `v${i + 1}`,
              IsLatest: i === versions.length - 1,
              LastModified: `2027-01-0${i + 1}T00:00:00+00:00`,
            })),
          }),
        );
      default:
        return Promise.reject(new Error(`unexpected: ${args.join(" ")}`));
    }
  };
  const confirm = vi.fn<(question: string, expected: string) => Promise<void>>(() => Promise.resolve());
  return {
    io: { aws, confirm, stack: () => Promise.resolve({ name: "trailhead", env: files, account_id: ACCOUNT }), print: (line: string) => void printed.push(line) },
    versions,
    calls,
    confirm,
    out: () => printed.join("\n"),
    wrote: () => calls.some((c) => c[1] === "put-object"),
  };
}

describe("copy:publish", () => {
  it("shows the change, writes to that environment's bucket and keeps the earlier version", async () => {
    const s3 = fakeAws([saying("Old")]);
    await run(["publish", "staging", draft(saying("New"))], s3.io);
    expect(s3.out()).toContain("home.headline\n  - Old\n  + New");
    expect(s3.versions).toHaveLength(2);
    expect(readCopy(s3.versions[1]).home.headline).toBe("New");
    const put = s3.calls.find((c) => c[1] === "put-object");
    expect(put).toEqual(
      expect.arrayContaining([`trailhead-assets-staging-${ACCOUNT}`, "--expected-bucket-owner", COPY_KEY]),
    );
    expect(s3.confirm).not.toHaveBeenCalled();
  });

  it("compares a first publish with the text in the code", async () => {
    const s3 = fakeAws();
    await run(["publish", "staging", draft(saying("New"))], s3.io);
    expect(s3.out()).toContain(`  - ${DEFAULT_COPY.home.headline}\n  + New`);
    expect(s3.versions).toHaveLength(1);
  });

  it("asks for the prod bucket by name after the diff, and writes nothing if refused", async () => {
    const s3 = fakeAws([saying("Old")], { files: "prod" });
    s3.confirm.mockImplementation(() => {
      expect(s3.out()).toContain("+ New");
      return Promise.reject(new Error("Not confirmed"));
    });
    await expect(run(["publish", "prod", draft(saying("New"))], s3.io)).rejects.toThrow("Not confirmed");
    expect(s3.confirm.mock.calls[0][1]).toBe(`trailhead-assets-prod-${ACCOUNT}`);
    expect(s3.wrote()).toBe(false);
  });

  it.each([
    ["broken JSON", "{", "not valid JSON"],
    ["HTML", saying("<b>Hi</b>"), "home.headline: must be plain text"],
    ["a misspelled name", '{"version":1,"home":{"headlin":"Hi"}}', "not a string the app has: home.headlin"],
  ])("refuses %s before it calls AWS", async (_, json, message) => {
    const s3 = fakeAws();
    await expect(run(["publish", "staging", draft(json)], s3.io)).rejects.toThrow(message);
    expect(s3.calls).toEqual([]);
  });

  it("refuses another AWS account", async () => {
    const s3 = fakeAws([], { account: "000000000000" });
    await expect(run(["publish", "staging", draft(saying("New"))], s3.io)).rejects.toThrow(
      "Signed in to AWS account 000000000000",
    );
    expect(s3.calls).toHaveLength(1);
  });

  it("refuses an environment whose files this worktree does not hold, before it calls AWS", async () => {
    const s3 = fakeAws([], { files: "prod" });
    await expect(run(["publish", "staging", draft(saying("New"))], s3.io)).rejects.toThrow("holds the prod files, not staging's");
    expect(s3.calls).toEqual([]);
  });

  it("refuses a bucket that keeps no earlier versions", async () => {
    const s3 = fakeAws([], { versioning: "" });
    await expect(run(["publish", "staging", draft(saying("New"))], s3.io)).rejects.toThrow(
      "Apply the staging Terraform first",
    );
    expect(s3.wrote()).toBe(false);
  });

  it("writes nothing when nothing changed", async () => {
    const s3 = fakeAws([saying("Same")], { files: "prod" });
    await run(["publish", "prod", draft(saying("Same"))], s3.io);
    expect(s3.wrote()).toBe(false);
    expect(s3.confirm).not.toHaveBeenCalled();
  });

  it("does not overwrite what someone publishes while a person is confirming", async () => {
    const s3 = fakeAws([saying("Old")], { files: "prod" });
    s3.confirm.mockImplementation(() => Promise.resolve(void s3.versions.push(saying("Theirs"))));
    await expect(run(["publish", "prod", draft(saying("Mine"))], s3.io)).rejects.toThrow("changed after you saved your file");
    expect(s3.versions).toHaveLength(2);
  });

  it("replaces a broken published file, even with the text in the code", async () => {
    const s3 = fakeAws(["{"]);
    await run(["publish", "staging", draft('{"version":1}')], s3.io);
    expect(s3.out()).toContain("The file on staging is broken");
    expect(readCopy(s3.versions[1])).toEqual(DEFAULT_COPY);
  });
});

describe("copy:rollback", () => {
  it("publishes the version before this one again", async () => {
    const s3 = fakeAws([saying("One"), saying("Two"), saying("Three")]);
    await run(["rollback", "staging"], s3.io);
    expect(readCopy(s3.versions[3]).home.headline).toBe("Two");
  });

  it("goes back to a named version, and asks first on prod", async () => {
    const s3 = fakeAws([saying("One"), saying("Two"), saying("Three")], { files: "prod" });
    await run(["rollback", "prod", "v1"], s3.io);
    expect(s3.confirm).toHaveBeenCalledTimes(1);
    expect(readCopy(s3.versions[3]).home.headline).toBe("One");
  });

  it("refuses when there is no earlier version", async () => {
    const s3 = fakeAws([saying("One")]);
    await expect(run(["rollback", "staging"], s3.io)).rejects.toThrow("No earlier version on staging");
    expect(s3.wrote()).toBe(false);
  });
});

describe("copy:get", () => {
  it("saves what is published, ready to edit and publish", async () => {
    const s3 = fakeAws([saying("Live")], { files: "prod" });
    const file = join(dir, "got.json");
    await run(["get", "prod", file], s3.io);
    expect(readCopy(readFileSync(file, "utf8")).home.headline).toBe("Live");
    await run(["publish", "prod", file], s3.io);
    expect(s3.out()).toContain("No change");
  });

  it("refuses a saved file once someone else has published", async () => {
    const s3 = fakeAws([saying("Live")]);
    const file = join(dir, "got.json");
    await run(["get", "staging", file], s3.io);
    writeFileSync(file, readFileSync(file, "utf8").replace("Live", "Mine"));
    s3.versions.push(saying("Theirs"));
    await expect(run(["publish", "staging", file], s3.io)).rejects.toThrow("changed after you saved your file");
    expect(s3.versions.at(-1)).toBe(saying("Theirs"));
  });

  it("publishes one saved file twice in a row, and never publishes its mark", async () => {
    const s3 = fakeAws([saying("Live")]);
    const file = join(dir, "got.json");
    await run(["get", "staging", file], s3.io);
    for (const [from, to] of [["Live", "One"], ["One", "Two"]]) {
      writeFileSync(file, readFileSync(file, "utf8").replace(from, to));
      await run(["publish", "staging", file], s3.io);
    }
    expect(readCopy(s3.versions[2]).home.headline).toBe("Two");
    expect(s3.versions[2]).not.toContain("savedFrom");
  });

  it("lets a file saved from prod go to staging first", async () => {
    const prod = fakeAws([saying("Live")], { files: "prod" });
    const file = join(dir, "got.json");
    await run(["get", "prod", file], prod.io);
    writeFileSync(file, readFileSync(file, "utf8").replace("Live", "New"));
    const staging = fakeAws([saying("Older")]);
    await run(["publish", "staging", file], staging.io);
    await run(["publish", "prod", file], prod.io);
    expect([staging, prod].map((s) => readCopy(s.versions[1]).home.headline)).toEqual(["New", "New"]);
  });

  it("never replaces a file that is there", async () => {
    const s3 = fakeAws();
    await expect(run(["get", "defaults", draft("mine")], s3.io)).rejects.toThrow("EEXIST");
    expect(readFileSync(join(dir, "draft.json"), "utf8")).toBe("mine");
  });
});

it.each([
  { args: [] },
  { args: ["publish"] },
  { args: ["publish", "live", "x"] },
  { args: ["publish", "defaults", "x"] },
  { args: ["publish", "prod", "a", "b"] },
])("stops with the usage line for $args", async ({ args }) => {
  const s3 = fakeAws();
  await expect(run(args, s3.io)).rejects.toThrow("Usage:");
  expect(s3.calls).toEqual([]);
});

it("typeBack refuses without a terminal, as when an agent runs it", async () => {
  const tty = process.stdin.isTTY;
  process.stdin.isTTY = false;
  try {
    await expect(typeBack("Type it: ", "it")).rejects.toThrow("A person must run this");
  } finally {
    process.stdin.isTTY = tty;
  }
});

it("the command line stops with one line and a failing exit code", async () => {
  const [code, stderr] = await new Promise<[unknown, string]>((done) => {
    execFile("npx", ["tsx", "scripts/site-copy.ts", "publish", "prod", draft("{")], (e, _, err) => done([e?.code, err]));
  });
  expect(code).toBe(1);
  expect(stderr).toMatch(/^.*draft\.json: not valid JSON\. Nothing was changed\.\n$/);
});

it("never touches a real site's copy from a checkout that holds the example region", async () => {
  const [code, stderr] = await new Promise<[unknown, string]>((done) => {
    execFile("npx", ["tsx", "scripts/site-copy.ts", "publish", "prod", draft(saying("New"))], (e, _, err) => done([e?.code, err]));
  });
  expect(code).toBe(1);
  expect(stderr).toContain("Site copy needs the region's own files");
});

describe("a deploy", () => {
  it("cannot write or delete published copy, and ship.sh is the only script that uploads to the site", () => {
    const syncs = readFileSync("scripts/lambda/ship.sh", "utf8").match(/^aws s3 .*$/gm) ?? [];
    expect(syncs).toHaveLength(2);
    for (const line of syncs) {
      expect(line).not.toContain("--delete");
      expect(line).toMatch(/"s3:\/\/\$bucket\/_next\/static"|--exclude 'content\/\*'/);
    }
    // deploy.sh may only read: one file, to standard output.
    const reads = readFileSync("scripts/deploy.sh", "utf8").match(/aws s3 .*/g) ?? [];
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatch(/^aws s3 cp "[^"]+" - \|/);
  });

  it("Terraform lets the app read exactly the key the script writes", () => {
    expect(readFileSync("infra/stack/main.tf", "utf8")).toContain(`copy_key = "${COPY_KEY}"`);
  });
});
