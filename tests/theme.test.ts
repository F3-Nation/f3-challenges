import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const css = read("app/theme.css");

function declarations(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/--([a-z-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}

function block(pattern: RegExp): Record<string, string> {
  const m = pattern.exec(css);
  if (!m) throw new Error(`app/theme.css has no block matching ${pattern}`);
  return declarations(m[1]);
}

const light = block(/^:root\s*\{([^}]*)\}/m);
const mediaDark = block(/@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root:not\(\[data-theme="light"\]\)\s*\{([^}]*)\}/);
const classDark = block(/:root\[data-theme="dark"\],\s*\.theme-dark\s*\{([^}]*)\}/);
// The second top-level :root block: the colors that are the same in every theme.
const fixed = declarations([...css.matchAll(/^:root\s*\{([^}]*)\}/gm)][1]?.[1] ?? "");
const modes = { light, dark: classDark };

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("theme tokens", () => {
  it("match the design's own copy in tokens.css", () => {
    // Four blocks in each file: light, fixed, dark for System, dark when picked.
    const colors = (file: string) =>
      [...read(file).matchAll(/:root[^{}]*\{([^{}]*)\}/g)].map((m) =>
        Object.fromEntries(Object.entries(declarations(m[1])).filter(([, value]) => value.startsWith("#"))),
      );
    expect(colors("app/theme.css")).toHaveLength(4);
    expect(colors("tokens.css")).toEqual(colors("app/theme.css"));
  });

  it("writes the dark values twice, and the two blocks are equal", () => {
    expect(Object.keys(classDark).length).toBeGreaterThan(0);
    expect(mediaDark).toEqual(classDark);
  });

  it("gives every token a hex value in light and in dark", () => {
    const names = Object.keys(light);
    expect(names.length).toBeGreaterThan(0);
    expect(Object.keys(classDark).sort()).toEqual([...names].sort());
    for (const tokens of Object.values(modes))
      expect(names.filter((name) => !/^#[0-9a-f]{6}$/.test(tokens[name] ?? ""))).toEqual([]);
  });

  it("gives every fixed token one hex value, in no other block", () => {
    const names = Object.keys(fixed);
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !/^#[0-9a-f]{6}$/.test(fixed[name]))).toEqual([]);
    expect(names.filter((name) => name in light || name in classDark || name in mediaDark)).toEqual([]);
  });

  it("exposes every token to Tailwind as --color-<name>", () => {
    const mapped = css.slice(css.indexOf("@theme inline"));
    const pairs = [...mapped.matchAll(/--color-([a-z-]+):\s*var\(--([a-z-]+)\)/g)].map((m) => [m[1], m[2]]);
    expect(pairs.every(([color, token]) => color === token)).toBe(true);
    expect(pairs.map(([color]) => color).sort()).toEqual([...Object.keys(light), ...Object.keys(fixed)].sort());
  });

  // [text, ground] pairs that carry words: 4.5 to 1.
  const text: [string, string][] = [
    ...["page", "raised", "sunken", "chip"].flatMap((g): [string, string][] => [["ink", g], ["ink-muted", g]]),
    ["on-accent", "accent"],
    ["on-chip", "chip"],
    ["ok-ink", "ok-surface"],
    ["warn-ink", "warn-surface"],
    ["danger-ink", "danger-surface"],
    ["page", "ink"], // a picked meeting day
  ];
  // Borders and fills a person has to see: 3 to 1.
  const nonText: [string, string][] = [
    ...["page", "raised", "sunken"].map((g): [string, string] => ["line-strong", g]),
    ["accent", "page"],
    ["accent", "raised"],
    ["page", "ok-line"], // the check on a logged day
  ];

  for (const [mode, tokens] of Object.entries(modes)) {
    it.each(text)(`${mode}: %s on %s is at least 4.5:1`, (fg, bg) => {
      expect(contrast(tokens[fg], tokens[bg])).toBeGreaterThanOrEqual(4.5);
    });
    it.each(nonText)(`${mode}: %s on %s is at least 3:1`, (fg, bg) => {
      expect(contrast(tokens[fg], tokens[bg])).toBeGreaterThanOrEqual(3);
    });
  }

  // The plate and what is drawn on it, which no theme changes.
  it.each(["on-plate", "plate-muted", "tier-bronze", "tier-silver", "tier-gold"])("%s on plate is at least 4.5:1", (fg) => {
    expect(contrast(fixed[fg], fixed.plate)).toBeGreaterThanOrEqual(4.5);
  });
  it("plate-line on plate is at least 3:1", () => {
    expect(contrast(fixed["plate-line"], fixed.plate)).toBeGreaterThanOrEqual(3);
  });
});
