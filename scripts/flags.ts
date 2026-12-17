import { parseArgs } from "node:util";
import { z } from "zod";

/**
 * Reads `--name value` or `--name=value` flags. An unknown or misspelled flag,
 * a flag with no value, or a stray word stops the script with one line.
 */
export function readFlags<const N extends string>(
  names: readonly N[],
  usage: string,
): Partial<Record<N, string>> {
  const options = Object.fromEntries(names.map((n) => [n, { type: "string" as const }]));
  let values: Record<string, unknown>;
  try {
    ({ values } = parseArgs({ args: process.argv.slice(2), options, strict: true, allowPositionals: false }));
  } catch (e) {
    const first = (e instanceof Error ? e.message : String(e)).split(". ")[0];
    throw new Error(`${first}. Usage: ${usage}`);
  }
  const out: Partial<Record<N, string>> = {};
  for (const n of names) if (typeof values[n] === "string") out[n] = values[n];
  return out;
}

const isDate = z.iso.date();

/** A calendar date like 2026-12-27, or undefined when the flag was not given. */
export function dateFlag(name: string, value: string | undefined): string | undefined {
  if (value !== undefined && !isDate.safeParse(value).success)
    throw new Error(`--${name} must be a date like 2026-12-27`);
  return value;
}
