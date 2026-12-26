import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const exec = promisify(execFile);
const LOCK = join(import.meta.dirname, "../scripts/region/lock.sh");

// A fake `aws` first on PATH: an S3 bucket that is a folder, with put-object's
// --if-none-match '*' refusing a key that is already there.
const FAKE_AWS = `#!/usr/bin/env bash
echo "$*" >> "$FAKE/calls"
args=("$@")
flag() { for i in "\${!args[@]}"; do [ "\${args[$i]}" = "$1" ] && echo "\${args[$((i+1))]}" && return; done; }
file() { echo "$FAKE/store/$(echo "$1" | tr / _)"; }
case "$1 $2" in
  "sts get-caller-identity") echo "arn:aws:iam::000000000000:user/tester" ;;
  "s3api put-object")
    f="$(file "$(flag --key)")"
    if [ -e "$f" ]; then echo "An error occurred (PreconditionFailed) when calling the PutObject operation" >&2; exit 254; fi
    mkdir -p "$FAKE/store"; cp "$(flag --body)" "$f"; echo "ver-1" ;;
  "s3api get-object") cp "$(file "$(flag --key)")" "\${args[\${#args[@]}-1]}"; echo '{}' ;;
  "s3api head-object") echo "ver-held" ;;
  "s3api delete-object") rm -f "$(file "$(flag --key)")" ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`;

let fake: string;
beforeEach(() => {
  fake = mkdtempSync(join(tmpdir(), "lock-test-"));
  mkdirSync(join(fake, "bin"));
  writeFileSync(join(fake, "bin/aws"), FAKE_AWS);
  chmodSync(join(fake, "bin/aws"), 0o755);
});
afterEach(() => rmSync(fake, { recursive: true }));

const held = () => existsSync(join(fake, "store/locks_trailhead-staging"));
const calls = () => (existsSync(join(fake, "calls")) ? readFileSync(join(fake, "calls"), "utf8") : "");

async function lock(command: string[], extra: Record<string, string> = {}) {
  const env = {
    ...process.env,
    REGION_LOCK_HELD: "",
    PATH: `${join(fake, "bin")}:${process.env.PATH}`,
    HOME: fake,
    FAKE: fake,
    AWS_PROFILE: "test",
    REGION_CONFIG: "s3://state-bucket/config",
    ...extra,
  };
  return exec("bash", [LOCK, "trailhead", "staging", ...command], { env }).then(
    (r) => ({ code: 0, out: r.stdout, err: r.stderr }),
    (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, out: e.stdout, err: e.stderr }),
  );
}

describe("region lock", () => {
  it("holds the lock while the command runs and releases it after", async () => {
    const seen = join(fake, "seen");
    const r = await lock(["bash", "-c", `ls ${fake}/store > ${seen}; echo ran`]);
    expect(r).toMatchObject({ code: 0, out: "ran\n" });
    expect(readFileSync(seen, "utf8")).toContain("locks_trailhead-staging");
    expect(held()).toBe(false);
    expect(calls()).toContain("--if-none-match *");
  });

  it("records who, when and the commit in the lock", async () => {
    const copy = join(fake, "copy");
    await lock(["bash", "-c", `cp ${fake}/store/locks_trailhead-staging ${copy}`]);
    const text = readFileSync(copy, "utf8");
    expect(text).toMatch(/^who: arn:aws:iam::000000000000:user\/tester$/m);
    expect(text).toMatch(/^when: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/m);
    expect(text).toMatch(/^commit: [0-9a-f]{40}$/m);
  });

  it("refuses a second taker, shows who holds it and runs nothing", async () => {
    mkdirSync(join(fake, "store"));
    writeFileSync(join(fake, "store/locks_trailhead-staging"), "who: somebody else\n");
    const ran = join(fake, "ran");
    const r = await lock(["touch", ran]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("trailhead-staging is locked");
    expect(r.err).toContain("who: somebody else");
    expect(r.err).toContain("aws s3api delete-object --bucket state-bucket --key locks/trailhead-staging --version-id ver-held");
    expect(existsSync(ran)).toBe(false);
    expect(held()).toBe(true); // the other holder's lock is untouched
  });

  it("releases the lock after a failed command and passes its exit code on", async () => {
    const r = await lock(["bash", "-c", "exit 7"]);
    expect(r.code).toBe(7);
    expect(held()).toBe(false);
  });

  it("does not take the lock again inside itself", async () => {
    const r = await lock(["echo", "inner"], { REGION_LOCK_HELD: "trailhead-staging" });
    expect(r).toMatchObject({ code: 0, out: "inner\n" });
    expect(calls()).toBe("");
  });

  it("says what to set when the shell names no bucket", async () => {
    const r = await lock(["echo", "x"], { REGION_CONFIG: "" });
    expect(r.code).toBe(2);
    expect(r.err).toContain("Set REGION_CONFIG");
    expect(calls()).toBe("");
  });
});
