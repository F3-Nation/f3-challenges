// Loads the thousands of icon files here, where no test's time limit counts them.
import "@phosphor-icons/react";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Crest } from "@/app/crest";
import { region } from "@/app/lib/region";
import { siteOrigin } from "@/app/lib/site";
import manifest from "@/app/manifest";
import { f3Settings, kindFor } from "@/db/ao-import";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("@/app/lib/region");
  vi.resetModules();
});

describe("the web manifest", () => {
  it("names the region's app and keeps the two values an installed app is known by", () => {
    expect(manifest()).toMatchObject({ name: region.appName, short_name: region.shortName, id: "/", start_url: "/log", display: "standalone" });
  });

  it("lists icons that are there", () => {
    for (const { src } of manifest().icons!) expect(existsSync(`public${src}`)).toBe(true);
  });
});

describe("the site's address", () => {
  it("is the one that is set, then the caller's, then this machine", () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://app.test/x");
    expect(siteOrigin("https://other.test")).toBe("https://app.test");
    vi.stubEnv("BETTER_AUTH_URL", "");
    expect(siteOrigin("https://other.test/y")).toBe("https://other.test");
    expect(siteOrigin()).toBe("http://localhost:3000");
  });

  it("is never guessed on Lambda", () => {
    vi.stubEnv("BETTER_AUTH_URL", "");
    vi.stubEnv("AWS_LAMBDA_FUNCTION_NAME", "app");
    expect(() => siteOrigin()).toThrow("BETTER_AUTH_URL is not set");
  });
});

it("draws the region's logo in its own box, with the wing only when there is a total", () => {
  const draw = (fill: [number, number, number] | null) => renderToStaticMarkup(createElement(Crest, { fill, part: "whole" }));
  expect(draw(null)).toContain(`viewBox="${region.logo.viewBox}"`);
  expect(draw(null)).toContain('<image href="/region/logo.svg"');
  expect(draw(null)).not.toContain("<polygon");
  expect(draw([1, 0, 0])).toContain(`viewBox="${region.logo.withWing.viewBox}"`);
  expect(draw([1, 0, 0]).match(/clip-path="/g)).toHaveLength(3);
});

it.each([
  ["", 0],
  ["ios android", 1],
])("the install page shows a player only for a video the region has: %j", async (videos, players) => {
  vi.stubEnv("INSTALL_VIDEOS", videos);
  vi.resetModules();
  vi.doMock("@/app/install/actions", () => ({ getCode: vi.fn() }));
  const { InstallGuide } = await import("@/app/install/install-guide");
  const html = renderToStaticMarkup(createElement(InstallGuide, { signedIn: false }));
  expect(html.match(/<video[^>]* width="720" height="1710"|<video width="720" height="1710"/g) ?? []).toHaveLength(players);
  expect(html.includes("/region/install-ios.mp4")).toBe(players === 1);
});

it("uses neutral words for a string the region file does not name", async () => {
  vi.resetModules();
  vi.doMock("@/app/lib/region", () => ({ region: { ...region, copy: { home: { headline: "Opens soon here" } } } }));
  const { DEFAULT_COPY } = await import("@/app/lib/site-copy");
  expect(DEFAULT_COPY.home).toMatchObject({ group: region.region, headline: "Opens soon here" });
  expect(DEFAULT_COPY.home.details).not.toMatch(/\d/);
});

describe("AO names", () => {
  const f3 = { ...region.f3!, blackOpsNames: ["night ops"], outpostNames: ["Far"] };
  it.each([
    ["Fake NIGHT OPS run", "black_ops"],
    ["fake far field", "outpost"],
    ["Fake Black Ops", "regular"],
  ])("%s is %s by the region's own words", (name, kind) => expect(kindFor(name, f3)).toBe(kind));

  it("says in one line that a region with no F3 settings adds AOs by hand", () => {
    expect(() => f3Settings(null)).toThrow(/Add AOs by hand/);
  });
});

describe("scripts/region/overlay.sh", () => {
  let tmp: string;
  let tree: string;
  let pulled: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, stdio: "pipe" });
  const overlay = (cwd: string) => spawnSync("bash", ["scripts/region/overlay.sh", pulled], { cwd, encoding: "utf8" });

  beforeEach(() => {
    tmp = realpathSync(mkdtempSync(join(tmpdir(), "overlay-")));
    const main = join(tmp, "main");
    for (const d of ["scripts/region", "region", "public/region", "app"]) mkdirSync(join(main, d), { recursive: true });
    cpSync("scripts/region/overlay.sh", join(main, "scripts/region/overlay.sh"));
    for (const f of ["region/region.json", "public/region/only-the-example.png", "app/favicon.ico"]) writeFileSync(join(main, f), "example");
    git(main, "init", "-q");
    git(main, "add", ".");
    git(main, "commit", "-qm", "x");
    tree = join(tmp, "tree");
    git(main, "worktree", "add", "-q", "--detach", tree);
    pulled = join(tmp, "pulled");
    mkdirSync(join(pulled, "public"), { recursive: true });
    for (const f of ["region.json", "season.json", "stack.tfvars.json", "versions.json", "public/favicon.ico", "public/logo.svg"])
      writeFileSync(join(pulled, f), "own");
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("puts every file in place and leaves none of the example's pictures", () => {
    expect(overlay(tree).status).toBe(0);
    for (const f of ["region/region.json", "region/versions.json", "public/region/logo.svg", "app/favicon.ico"])
      expect(readFileSync(join(tree, f), "utf8")).toBe("own");
    expect(existsSync(join(tree, "public/region/only-the-example.png"))).toBe(false);
  });

  it("refuses the main checkout, a worktree with changes, and a folder that is not all there", () => {
    expect(overlay(join(tmp, "main")).stderr).toContain("main checkout");
    rmSync(join(pulled, "versions.json"));
    expect(overlay(tree).stderr).toContain("versions.json is missing");
    writeFileSync(join(tree, "mine.txt"), "work");
    expect(overlay(tree).stderr).toContain("has changes");
    expect(readFileSync(join(tree, "region/region.json"), "utf8")).toBe("example");
  });
});
