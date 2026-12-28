import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// scripts/deploy.sh from the point where it holds the lock, with every outside
// command faked: `bucket/` stands for the region's files in S3, and anyone may
// change them after the pull.
const exec = promisify(execFile);
const REPO = join(import.meta.dirname, "..");
const ACCOUNT = "111111111111";
const FAKES: Record<string, string> = {
  npm: "exit 0",
  // config.ts pull: copies the bucket's files, then the bucket changes.
  npx: `cp -R "$FAKE/bucket/." "$6"; echo '{}' > "$6/versions.json"; echo '{"name":"other"}' > "$FAKE/bucket/stack.tfvars.json"`,
  aws: `case "$1 $2" in
    "sts get-caller-identity") echo "\${FAKE_ACCOUNT:-${ACCOUNT}}" ;;
    "s3api list-objects-v2") echo "\${FAKE_STATES:-1}" ;;
    "s3api copy-object") echo etag ;;
    *) echo "unexpected: $*" >&2; exit 1 ;;
  esac`,
  terraform: `case "$2" in
    plan) for a in "$@"; do case "$a" in -var-file=*) cp "\${a#-var-file=}" "$FAKE/planned" ;; esac; done ;;
    show) echo "$FAKE_PLAN" ;;
  esac`,
  curl: `echo '{"database":true}'`,
};

let fake: string;
const stack = { name: "trailhead", env: "staging", production: false, account_id: ACCOUNT, domain: "challenges.example.com" };
beforeEach(() => {
  fake = mkdtempSync(join(tmpdir(), "deploy-test-"));
  for (const d of ["bin", "bucket", "src/scripts/region", "region"]) mkdirSync(join(fake, d), { recursive: true });
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(fake, "bin", name), `#!/usr/bin/env bash\necho "${name} $*" >> "$FAKE/calls"\n${body}\n`);
    chmodSync(join(fake, "bin", name), 0o755);
  }
  for (const f of ["deploy.sh", "region/env.sh"]) cpSync(join(REPO, "scripts", f), join(fake, "src/scripts", f));
  writeFileSync(join(fake, "bucket/stack.tfvars.json"), JSON.stringify(stack));
});
afterEach(() => rmSync(fake, { recursive: true }));

const calls = () => readFileSync(join(fake, "calls"), "utf8");
async function deploy(extra: Record<string, string> = {}) {
  const env = {
    ...process.env,
    PATH: `${join(fake, "bin")}:${process.env.PATH}`,
    FAKE: fake,
    AWS_PROFILE: "test",
    REGION_CONFIG: "s3://state-bucket/config",
    REGION_LOCK_HELD: "trailhead-staging",
    DEPLOY_PINNED: "abc123",
    FAKE_PLAN: '{"resource_changes":[]}',
    ...extra,
  };
  return exec("bash", [join(fake, "src/scripts/deploy.sh"), "staging", "infra", "--yes"], { env }).then(
    (r) => ({ code: 0, out: r.stdout, err: r.stderr }),
    (e: { code: number; stdout: string; stderr: string }) => ({ code: e.code, out: e.stdout, err: e.stderr }),
  );
}

describe("deploy.sh", () => {
  it("plans with the files it pulled, even when the bucket changes after the pull", async () => {
    const r = await deploy();
    expect(r).toMatchObject({ code: 0, err: "" });
    expect(JSON.parse(readFileSync(join(fake, "bucket/stack.tfvars.json"), "utf8"))).toEqual({ name: "other" });
    expect(JSON.parse(readFileSync(join(fake, "planned"), "utf8"))).toEqual(stack);
    expect(calls().match(/config\.ts pull/g)).toHaveLength(1);
    expect(calls()).toContain("-backend-config=bucket=state-bucket -backend-config=key=trailhead-staging/terraform.tfstate");
    expect(r.out).toContain("url: https://challenges.example.com");
  });

  it("copies the state before it plans, under a name with the time and the commit", async () => {
    await deploy();
    expect(calls()).toMatch(/copy-object .*--key trailhead-staging\/terraform\.tfstate\.before-\d{8}T\d{6}Z-abc123 /);
    expect(calls().indexOf("copy-object")).toBeLessThan(calls().indexOf("infra/stack plan"));
  });

  it("goes on with no copy when the site has no state yet", async () => {
    const r = await deploy({ FAKE_STATES: "0" });
    expect(r.code).toBe(0);
    expect(calls()).not.toContain("copy-object");
  });

  it.each([
    ["deletes", ["delete"]],
    ["replaces", ["create", "delete"]],
  ])("does not apply a plan that %s something", async (_, actions) => {
    const r = await deploy({ FAKE_PLAN: JSON.stringify({ resource_changes: [{ change: { actions } }] }) });
    expect(r.code).toBe(1);
    expect(r.err).toContain("Not applying");
    expect(calls()).not.toContain("infra/stack apply");
  });

  it.each([
    ["another AWS account", { FAKE_ACCOUNT: "222222222222" }, "Signed in to AWS account 222222222222"],
    ["files that name another site than the lock", { REGION_LOCK_HELD: "somewhere-staging" }, "holds the lock somewhere-staging, but the region's files name trailhead-staging"],
  ])("stops before Terraform for %s", async (_, env, message) => {
    const r = await deploy(env);
    expect(r.code).toBe(1);
    expect(r.err).toContain(message);
    expect(calls()).not.toContain("terraform");
    expect(existsSync(join(fake, "planned"))).toBe(false);
  });

  it("stops when the files are for the other environment", async () => {
    writeFileSync(join(fake, "bucket/stack.tfvars.json"), JSON.stringify({ ...stack, env: "prod" }));
    const r = await deploy();
    expect(r.code).toBe(1);
    expect(r.err).toContain("are for prod, not staging");
  });
});
