/**
 * Guard: the tracked tree holds no value that belongs to a real region.
 *
 * Every tracked path and text file is lower-cased and split on anything but
 * letters and digits. Each word, and each pair of neighbors joined together,
 * is hashed and compared with the lists below. Every tracked file is also
 * hashed whole, to catch art that came back. A failure prints the file, the
 * line and the kind of value, never the value.
 *
 * The lists hold sha256 hashes so this file does not trip itself. They are
 * not secrecy: a short word can be guessed. A region that forks this repo
 * replaces the lists with its own, or empties them.
 *
 * Personal names are not in the lists. A hash list is the wrong tool for
 * them; read every PR for PAX data (scripts/check-no-pax-data.sh).
 *
 * AWS constants that are the same for every account, such as CloudFront's
 * hosted zone id, are not listed.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const REPO = join(import.meta.dirname, "..");

type Lists = { words: Record<string, string[]>; files: Record<string, string[]> };

const WORDS: Record<string, string[]> = {
  "region name": [
    "8c80907c96401b6de3bc1e75853590faec4fb52cb1544d35b50043493726626b",
    "4362796fbf4562eb57f5aa8d65b3e401a263d59520daad689f47282043adff58",
  ],
  "challenge name": ["2604cbd60d889e3bb425d985be5538209ed32d4485d3d279fdd9f3826ef072bb"],
  // Split at # and _, so this is the challenge name in one word followed by the year.
  "slack channel": ["82c7266dd45705b595c61a74de4312bcccf420d07d5859c929095be00f368482"],
  "shirt code": ["a17783e1ed7a3fcea3cff1f3a852dbe6947f1eaba2c9a8a52abbf0db3c0c6193"],
  "aws account id": ["1cd86c73a39493f73caa0198bc0f4a4995da6e4ea8a00ae02fca2d45aaa59208"],
  "f3 org id": ["e4dc4e0761ccc6fbb4c064517e40f3582522c325f9a4e599dd9af29ceaf4a5cb"],
  "hosted zone id": ["b8e39bee69425d82012e5df5471af8f97d3b16a293927b19218213ec8f8ea836"],
};

// Art from a real region's site: icons, install videos, opening pictures, logo, favicon.
const FILES: Record<string, string[]> = {
  "region art": [
    "26c6437eed93d90296f49777e2961f706f023f0c21de38e3c832d7370fdd11fa",
    "f72420a2f0eca02bc1c63ae81399fa9cca219ac76a9d6422bcfea45033d6897f",
    "57cc21a3194d54a9177d34f9c1a145ea09420d728b2ff366cbf420c6536fd80f",
    "26ee858639fcf696ec735001871bad168edf0e20ac3d7a9a8520dd5c1df81ce9",
    "05367f4ca6d2420a94a6aaf806b7fefd6e2eb5ec2e9f2f3d0f9ee79f93576e76",
    "eb3da9d70f31ae7f0fa2d988c59b9e4e3d078974b8f4168ce92200ebc043bb44",
    "d24dd083077e9aa0a40f0522313a4226ff1dcc59c1d96df38cfd3de2c18f26ee",
    "1d46ecff12e70915fcea30bf3273b6fe913d4d5af6a1a743778c07a62485fa9f",
    "cd0e30fd278c9e296409a8226da1067d01dec213491ec2f46780b7bbfbe9bd84",
    "e23258bace99f4a69ffd99c8e6e40833c30da3b8292612f9e933da9408652fec",
    "d238813226891353f9e28d80b4d48ef4ac44999f89877f5f96dcf13f4906864d",
    "0643f1e0e3bc2fc1423cb6451a4e96244ec9a2fda6ea4b762c8d86084c6623f6",
    "8d0b4ae1dd6041b830484fd81b68134731522c54ef153fc062183d5d5378eb48",
    "a55430d4093b2ca2011bd8d15b7472c2687158a829c2a32515c2600d26745e16",
    "4b48d2293c92f3ebe61ff37dedd8775679d85052e85b2271b292312b1e70fbc2",
    "6ea0f398f806ad0ded86483cc69967ba21a668995949b57c96d940a207af0255",
  ],
};

const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

type Finding = { file: string; line: number; kind: string };

function tokens(text: string): { word: string; line: number }[] {
  const out: { word: string; line: number }[] = [];
  let line = 1;
  for (const m of text.toLowerCase().matchAll(/\n|[a-z0-9]+/g)) {
    if (m[0] === "\n") line += 1;
    else out.push({ word: m[0], line });
  }
  return out;
}

function lookup(lists: Record<string, string[]>): Map<string, string> {
  const map = new Map<string, string>();
  for (const [kind, hashes] of Object.entries(lists)) for (const h of hashes) map.set(h, kind);
  return map;
}

/** Scan the given files under root. Returns where each listed value sits, never the value. */
export function scan(root: string, files: string[], lists: Lists): Finding[] {
  const words = lookup(lists.words);
  const whole = lookup(lists.files);
  const found: Finding[] = [];
  const check = (text: string, file: string, lineOffset: number) => {
    const toks = tokens(text);
    toks.forEach((t, i) => {
      const single = words.get(sha(t.word));
      if (single) found.push({ file, line: t.line + lineOffset, kind: single });
      const next = toks[i + 1];
      const pair = next ? words.get(sha(t.word + next.word)) : undefined;
      if (pair) found.push({ file, line: t.line + lineOffset, kind: pair });
    });
  };
  for (const file of files) {
    check(file, file, -1); // the path itself: line 0
    const full = join(root, file);
    if (!existsSync(full)) continue;
    const bytes = readFileSync(full);
    const art = whole.get(sha(bytes));
    if (art) found.push({ file, line: 0, kind: art });
    if (!bytes.subarray(0, 8000).includes(0)) check(bytes.toString("utf8"), file, 0);
  }
  return found;
}

const show = (found: Finding[]) =>
  found.map((f) => `${f.file}${f.line ? `:${f.line}` : ""} holds a ${f.kind}`).join("\n");

const tracked = () =>
  execFileSync("git", ["ls-files", "-z"], { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\0")
    .filter(Boolean);

describe("the tracked tree holds no value that belongs to a real region", () => {
  it("has none", () => {
    // On failure, read each file and line, and change the file. Do not change the lists.
    const found = scan(REPO, tracked(), { words: WORDS, files: FILES });
    expect(show(found)).toBe("");
  });
});

describe("the guard fails on a planted value", () => {
  // Made-up values, listed by hash the same way the real ones are.
  const PLANT = "zanzibarquokka"; // one word
  const lists: Lists = {
    words: { "planted word": [sha(PLANT)], "planted number": [sha("20260101")] },
    files: { "planted art": [sha(Buffer.from([1, 2, 3, 0, 4]))] },
  };
  let tmp = "";
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));
  const make = (files: Record<string, string | Buffer>) => {
    tmp = mkdtempSync(join(tmpdir(), "no-region-values-"));
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(dirname(join(tmp, name)), { recursive: true });
      writeFileSync(join(tmp, name), body);
    }
    return Object.keys(files);
  };
  const run = (files: Record<string, string | Buffer>) => {
    const names = make(files);
    return scan(tmp, names, lists);
  };

  it("passes on a tree without them", () => {
    expect(run({ "a.md": "nothing here\nat all\n", "b/c.ts": "const x = 1;" })).toEqual([]);
  });

  it("finds a word, with its file and line", () => {
    const found = run({ "a.md": `one\ntwo ${PLANT.toUpperCase()}, three\n` });
    expect(found).toEqual([{ file: "a.md", line: 2, kind: "planted word" }]);
  });

  it("finds two neighbors joined, even across a line", () => {
    const found = run({ "a.md": "one zanzibar\nQuokka two", "b.md": "zanzibar-quokka", "c.md": "zanzibar x quokka" });
    expect(found.map((f) => f.file).sort()).toEqual(["a.md", "b.md"]);
    expect(found.find((f) => f.file === "a.md")?.line).toBe(1);
  });

  it("finds a number inside other text", () => {
    expect(run({ "a.json": '{"id": 20260101}' })).toHaveLength(1);
  });

  it("finds a value in a path", () => {
    const found = run({ "docs/zanzibar-quokka.md": "clean" });
    expect(found).toEqual([{ file: "docs/zanzibar-quokka.md", line: 0, kind: "planted word" }]);
  });

  it("finds a binary by its hash", () => {
    const found = run({ "public/x.bin": Buffer.from([1, 2, 3, 0, 4]), "public/y.bin": Buffer.from([9, 9, 0]) });
    expect(found).toEqual([{ file: "public/x.bin", line: 0, kind: "planted art" }]);
  });

  it("never prints the value", () => {
    const text = show(run({ "a.md": `x ${PLANT} y` }));
    expect(text).toBe("a.md:1 holds a planted word");
    expect(text).not.toContain(PLANT);
  });
});
