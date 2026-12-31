import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// scripts/site.sh with every outside command faked. Each fake writes down how it was called.
const REPO = join(import.meta.dirname, "..");
const ACCOUNT = "111111111111";
const FAKES: Record<string, string> = {
  git: `case "$*" in *"worktree add"*) mkdir -p "\${@: -2:1}/scripts/region"; echo : > "\${@: -2:1}/scripts/region/overlay.sh" ;; *"worktree remove"*) rm -rf "\${@: -1}" ;; esac`,
  npm: "exit 0",
  npx: `case "$*" in
    *"config.ts pull"*) mkdir -p "$6"; cp "$FAKE/stack.tfvars.json" "$6/"; echo '{}' > "$6/versions.json" ;;
    *rename-pax.ts*) echo "url $DATABASE_URL" >> "$FAKE/calls" ;;
    *site-copy.ts*) exit "\${FAKE_COPY:-0}" ;;
  esac`,
  aws: `case "$1 $2" in
    "ssm get-parameter") echo postgresql://u:p@db.example.com/x ;;
    "sts get-caller-identity") case "$*" in *Arn*) echo me ;; *) echo "\${FAKE_ACCOUNT:-${ACCOUNT}}" ;; esac ;;
    "cloudfront list-distributions") echo "\${FAKE_DIST:-DIST1}" ;;
    "cloudfront create-invalidation") echo INV1 ;;
    "s3api put-object") echo v1 ;;
    "s3api delete-object") ;;
    "lambda get-function-configuration") case "$*" in
      *LATEST*CodeSha256*) echo "\${FAKE_LATEST:-sha4}" ;; *CodeSha256*) echo sha4 ;;
      *) echo "abc123 config:def456 (rollback to 3)" ;; esac ;;
    "lambda list-versions-by-function") printf '10\\tday\\tlast\\n9\\tday\\tbefore\\n' ;;
    "logs filter-log-events") echo None ;;
    "lambda get-function") echo https://signed.example.com/code ;;
    "lambda update-function-code") echo InProgress ;;
    "lambda wait") ;;
    "lambda publish-version") echo 9 ;;
    *) echo "unexpected: $*" >&2; exit 1 ;;
  esac`,
  curl: `case "$*" in *"-o "*) echo zip > "$3" ;; *) echo "\${FAKE_HEALTH:-{\\"ok\\":true,\\"database\\":true\}}" ;; esac`,
};

let fake: string;
const files = (env: string) =>
  writeFileSync(
    join(fake, "stack.tfvars.json"),
    JSON.stringify({ name: "trailhead", env, production: env === "prod", account_id: ACCOUNT, domain: "challenges.example.com" }),
  );
beforeEach(() => {
  fake = realpathSync(mkdtempSync(join(tmpdir(), "site-test-")));
  for (const d of ["bin", "tmp", "repo"]) mkdirSync(join(fake, d));
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(fake, "bin", name), `#!/usr/bin/env bash\necho "${name} $*" >> "$FAKE/calls"\n${body}\n`);
    chmodSync(join(fake, "bin", name), 0o755);
  }
  cpSync(join(REPO, "scripts"), join(fake, "repo/scripts"), { recursive: true });
  files("staging");
});
afterEach(() => rmSync(fake, { recursive: true }));

const calls = () => (existsSync(join(fake, "calls")) ? readFileSync(join(fake, "calls"), "utf8") : "");
function site(args: string[], extra: Record<string, string> = {}) {
  const env = {
    ...process.env,
    PATH: `${join(fake, "bin")}:${process.env.PATH}`,
    TMPDIR: join(fake, "tmp"),
    FAKE: fake,
    AWS_PROFILE: "test",
    REGION_CONFIG: "s3://state-bucket/config",
    REGION_LOCK_HELD: "",
    INIT_CWD: "/somewhere",
    ...extra,
  };
  const r = spawnSync("bash", [join(fake, "repo/scripts/site.sh"), ...args], { env, encoding: "utf8", input: "" });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

describe("site.sh", () => {
  it.each(["staging", "prod"])("renames on %s with that site's own database, and takes no names as words", (env) => {
    files(env);
    expect(site([env, "rename", "Fake Alpha"]).code).toBe(2);
    expect(calls()).toBe("");
    const r = site([env, "rename"]);
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(calls()).toContain(`--name /trailhead/${env}/DATABASE_URL --with-decryption`);
    expect(calls()).toContain("url postgresql://u:p@db.example.com/x");
  });

  it.each([[[]], [["live", "status"]], [["prod"]], [["prod", "purge"]], [["prod", "text", "publish"]], [["prod", "rollback", "latest"]], [["prod", "cache", "x"]]])(
    "shows the commands for %j and runs nothing",
    (args) => {
      const r = site(args);
      expect(r.code).toBe(2);
      expect(r.err).toContain("usage: npm run site");
      expect(calls()).toBe("");
    },
  );

  it("clears only the distribution that serves this site's domain", () => {
    expect(site(["staging", "cache"]).code).toBe(0);
    expect(calls()).toContain("contains(Aliases.Items, 'challenges.example.com')");
    expect(calls()).toContain("create-invalidation --distribution-id DIST1 --paths /*");
  });

  it.each([
    ["another AWS account", ["staging", "cache"], { FAKE_ACCOUNT: "222222222222" }, "Signed in to AWS account 222222222222"],
    ["files of the other environment", ["prod", "cache"], {}, "are for staging, not prod"],
    ["a domain with no distribution", ["staging", "cache"], { FAKE_DIST: "None" }, "No distribution for challenges.example.com"],
  ])("changes nothing for %s", (_, args, env, message) => {
    const r = site(args, env);
    expect(r.code).toBe(1);
    expect(r.err).toContain(message);
    expect(calls()).not.toContain("create-invalidation");
  });

  it.each([["0"], ["1"]])("edits text from a worktree it always removes, and passes on exit code %s", (exit) => {
    expect(site(["staging", "text", "publish", "draft.json"], { FAKE_COPY: exit }).code).toBe(Number(exit));
    // A file is found from where the person typed the command.
    expect(calls()).toContain("site-copy.ts publish staging /somewhere/draft.json");
    expect(calls()).toContain("worktree remove --force");
    expect(readdirSync(join(fake, "tmp"))).toEqual([]);
  });

  it("puts an earlier version back under the deploy lock, and keeps the name of its commit", () => {
    const r = site(["staging", "rollback", "4"]);
    expect(r).toMatchObject({ code: 0 });
    expect(calls()).toContain("--qualifier 4 --query Code.Location");
    expect(calls()).toContain("--description abc123 config:def456 (rollback to 4)");
    expect(calls().indexOf("--key locks/trailhead-staging")).toBeLessThan(calls().indexOf("update-function-code"));
    expect(calls()).toContain("s3api delete-object");
    expect(r.out + r.err).not.toContain("signed.example.com");
  });

  it("fails when the site is not healthy after a rollback", () => {
    const r = site(["staging", "rollback", "4"], { FAKE_HEALTH: '{"ok":false,"database":false}' });
    expect(r.code).toBe(1);
    expect(r.err).toContain("not healthy on version 9");
  });

  it.each([["sha4", false], ["sha5", true]])("status warns only when the live code is not the last version (%s)", (live, warns) => {
    const r = site(["staging", "status"], { FAKE_LATEST: live });
    expect(r.code).toBe(0);
    expect(r.out).toContain("error lines in the last hour: 0");
    expect(r.err.includes("what is live is not version 10")).toBe(warns);
  });

  it("does not roll prod back without a person at a terminal", () => {
    files("prod");
    const r = site(["prod", "rollback", "4"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("A person must run this");
    expect(calls()).not.toContain("update-function-code");
  });
});
