import { createHash, createPublicKey, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { approvedTarget } from "@/db/non-prod-guard";
import { approvedValue, pinnedKeys, verifiedScript } from "@/db/phone-approval";

const pair = () =>
  generateKeyPairSync("ec", {
    namedCurve: "P-256",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const print = (pem: string) => `sha256:${sha(createPublicKey(pem).export({ type: "spki", format: "der" }))}`;
const approver = pair();
const NOW = new Date("2041-03-05T18:00:00Z");
const SCRIPT = "#!/usr/bin/env bash\n# database: db.example.com\n# name: Fake Organizer\n# email: fake@example.com\n";

function approval(o: { body?: object; receipt?: object; key?: string } = {}) {
  const body = JSON.stringify({ type: "run-script", request_id: "r1", sha: "abc", script_text: SCRIPT, ...o.body });
  const payload = JSON.stringify({
    kind: "webauthn+totp", channel: "console", request_id: "r1", body_sha256: sha(body), accepted_at: "2041-03-05T17:55:00Z", ...o.receipt,
  });
  const sig = sign("sha256", Buffer.from(payload), o.key ?? approver.privateKey).toString("base64url");
  return { kind: "webauthn+totp", body, receipt: { payload, sig } };
}
const check = (proof: unknown, o: object = {}) =>
  verifiedScript({ proof, request: "r1", keys: [approver.publicKey], pinned: [print(approver.publicKey)], head: "abc", now: NOW, ...o });

describe("a phone approval", () => {
  it("gives the text the approver read", () => {
    expect(check(approval())).toBe(SCRIPT);
  });
  it("is refused when anyone else signed it, even with their key on this machine", () => {
    const other = pair();
    expect(() => check(approval({ key: other.privateKey }), { keys: [approver.publicKey, other.publicKey] })).toThrow("no approver");
    expect(() => check(approval(), { pinned: [] })).toThrow("no approver");
  });
  it("is refused when the text was changed after the approval", () => {
    const proof = approval();
    expect(() => check({ ...proof, body: proof.body.replace("fake@example.com", "else@example.com") })).toThrow("something else");
  });
  it.each([
    ["another request", approval(), { request: "r2" }, "another request"],
    ["another commit", approval(), { head: "def" }, "another commit"],
    ["an old one", approval({ receipt: { accepted_at: "2041-03-05T17:45:00Z" } }), {}, "15 minutes"],
    ["one from the future", approval({ receipt: { accepted_at: "2041-03-05T18:06:00Z" } }), {}, "15 minutes"],
    ["another kind of approval", approval({ body: { type: "override" } }), {}, "does not approve a script"],
    ["a terminal approval", approval({ receipt: { channel: "terminal" } }), {}, "something else"],
    ["one from a bundle", approval({ receipt: { bundle_sha256: "x" } }), {}, "something else"],
    ["none on record", undefined, {}, "not a phone approval"],
  ])("is refused for %s", (_what, proof, o, why) => {
    expect(() => check(proof, o)).toThrow(why);
  });
  it("still counts when another console's key cannot be read", () => {
    expect(check(approval(), { keys: ["not a key", approver.publicKey] })).toBe(SCRIPT);
  });
  it.each(["  # email: two@example.com", "# Email: two@example.com", "#email : two@example.com"])("refuses a second line like %j", (line) => {
    expect(() => approvedValue(`${SCRIPT}${line}\n`, "email")).toThrow("needs one line");
  });
  it.each(["Good\r# name: Evil", "Good\u202eEvil", "Good\n# e\u200bmail: two@example.com", "Good\n# \u0435mail: two@example.com"])("refuses hidden and lookalike characters: %j", (name) => {
    expect(() => approvedValue(`# name: ${name}\n`, "name")).toThrow("plain ASCII");
  });
  it("needs each value exactly once", () => {
    expect(approvedValue(SCRIPT, "email")).toBe("fake@example.com");
    expect(() => approvedValue(SCRIPT, "phone")).toThrow("needs one line");
    expect(() => approvedValue(`${SCRIPT}# email: two@example.com\n`, "email")).toThrow("needs one line");
  });
  it("reads every approver's key from CHANGE.md", () => {
    const text = readFileSync("CHANGE.md", "utf8");
    expect(pinnedKeys(text)).toHaveLength(text.match(/^\s*- id:/gm)!.length);
  });
});

describe("the approved database", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("must be the one this would write to", () => {
    vi.stubEnv("DATABASE_URL", "postgresql://u:p@db.example.com/x");
    expect(() => approvedTarget("db.example.com")).not.toThrow();
    expect(() => approvedTarget("other.example.com")).toThrow("another database");
    vi.stubEnv("DATABASE_URL", "");
    expect(() => approvedTarget("localhost")).toThrow("DATABASE_URL is empty");
  });
});
