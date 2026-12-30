import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const REPO = join(import.meta.dirname, "..");
let dir = "";

const put = (file: string, body: string) => {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), body);
};
const check = () => {
  execFileSync("git", ["add", "-A"], { cwd: dir });
  const { status, stdout } = spawnSync("bash", [join(REPO, "scripts/check-generic.sh")], { cwd: dir, encoding: "utf8" });
  return { status, stdout };
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "check-generic-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  for (const f of ["LICENSE", "package.json", "region"]) cpSync(join(REPO, f), join(dir, f), { recursive: true });
  put("public/region/logo.svg", "<svg/>");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("passes on the example region", () => {
  expect(check()).toEqual({ status: 0, stdout: "" });
});

it.each([
  ["a region file with no example mark", "region/region.json", "{}", "region/region.json is not the example"],
  ["a season file with no example mark", "region/season.json", "{}", "region/season.json is not the example"],
  ["a real AWS account", "region/stack.tfvars.json", '{"account_id":"123456789012"}', "region/stack.tfvars.json is not the example"],
  ["a picture outside the example's folder", "docs/Photo.JPG", "x", "docs/Photo.JPG"],
  ["a picture with an accented name", "docs/café.heic", "x", "docs/café.heic"],
  ["another license text", "LICENSE", "Apache License\n", "LICENSE is not the MIT License"],
  ["another license name", "package.json", '{"license":"ISC"}', "package.json must say"],
])("fails on %s", (_, file, body, message) => {
  put(file, body);
  const { status, stdout } = check();
  expect(status).toBe(1);
  expect(stdout).toContain(message);
});
