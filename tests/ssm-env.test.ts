import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { exportLines, fill, wanted } from "@/scripts/lambda/ssm-env";

describe("wanted", () => {
  it("puts SSM_NAMES under the prefix and keeps SSM_EXTRA paths as given", () => {
    expect(
      wanted({
        SSM_PREFIX: "/ironclad/staging/",
        SSM_NAMES: "DATABASE_URL BETTER_AUTH_SECRET",
        SSM_EXTRA: "/ironclad/prod/DATABASE_URL",
      }),
    ).toEqual({
      prefix: "/ironclad/staging/",
      names: ["/ironclad/staging/DATABASE_URL", "/ironclad/staging/BETTER_AUTH_SECRET"],
      extra: ["/ironclad/prod/DATABASE_URL"],
      everything: false,
    });
  });

  it.each([undefined, "", "  "])("asks for everything under the prefix when SSM_NAMES is %j", (names) => {
    expect(wanted({ SSM_PREFIX: "/p/", SSM_NAMES: names })).toEqual({
      prefix: "/p/",
      names: [],
      extra: [],
      everything: true,
    });
  });

  it("throws when SSM_PREFIX is unset", () => {
    expect(() => wanted({ SSM_NAMES: "DATABASE_URL" })).toThrow("SSM_PREFIX is not set");
  });
});

describe("fill", () => {
  it("keys each value by the last path segment", () => {
    const found: Record<string, string> = {};
    fill(found, [{ Name: "/ironclad/prod/OPS_SECRET", Value: "ops" }]);
    expect(found).toEqual({ OPS_SECRET: "ops" });
  });

  it("uses an extra value only for a name the prefix did not supply", () => {
    const extra = [{ Name: "/ironclad/prod/DATABASE_URL", Value: "prod" }];
    const own: Record<string, string> = {};
    fill(own, [{ Name: "/ironclad/staging/DATABASE_URL", Value: "staging" }]);
    fill(own, extra);
    expect(own).toEqual({ DATABASE_URL: "staging" });

    const none: Record<string, string> = {};
    fill(none, extra);
    expect(none).toEqual({ DATABASE_URL: "prod" });
  });
});

describe("exportLines", () => {
  it("names every missing parameter and shows no value", () => {
    let message = "";
    try {
      exportLines({ DATABASE_URL: "hidden-value" }, ["DATABASE_URL", "CRON_SECRET", "OPS_SECRET"]);
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toBe("missing SSM params: CRON_SECRET, OPS_SECRET");
  });

  it("survives the shell unchanged, quotes and all", () => {
    const value = `it's "$HOME" \`id\` \\ $(id)\nline two`;
    const lines = exportLines({ X: value }, ["X"]).join("\n");
    // As run.sh does it: the lines arrive in a variable and are evaled.
    const out = execFileSync("bash", ["-c", 'eval "$LINES_IN"; printf %s "$X"'], {
      env: { ...process.env, LINES_IN: lines },
      encoding: "utf8",
    });
    expect(out).toBe(value);
  });

  it("skips names that are not upper-case identifiers", () => {
    expect(exportLines({ GOOD_1: "a", "bad-name": "b", lower: "c", "1ST": "d" }, [])).toEqual(["export GOOD_1='a'"]);
  });
});
