// Which SSM parameters a Lambda loads at a cold start, and the lines run.sh
// evals. Pure, so tests/ssm-env.test.ts checks it without AWS. load-env.mjs
// does the fetching; esbuild bundles this file into it.

export type Wanted = { prefix: string; names: string[]; extra: string[]; everything: boolean };

const list = (v: string | undefined) => (v ?? "").split(" ").filter(Boolean);

/**
 * SSM_NAMES lists the parameters under SSM_PREFIX this function may read.
 * Unset means every parameter under the prefix: staging, until its Terraform
 * sets SSM_NAMES. SSM_EXTRA names full paths outside the prefix; each fills a
 * name only when the prefix did not supply it.
 */
export function wanted(env: Record<string, string | undefined>): Wanted {
  const prefix = env.SSM_PREFIX;
  if (!prefix) throw new Error("SSM_PREFIX is not set");
  const names = list(env.SSM_NAMES);
  return { prefix, names: names.map((n) => prefix + n), extra: list(env.SSM_EXTRA), everything: names.length === 0 };
}

/** Adds each parameter under its last path segment, keeping a name already found. */
export function fill(found: Record<string, string>, params: { Name?: string; Value?: string }[]): void {
  for (const p of params) {
    const key = p.Name?.split("/").pop();
    if (key && p.Value !== undefined) found[key] ??= p.Value;
  }
}

const quote = (v: string) => `'${v.replaceAll("'", `'\\''`)}'`;

/** `export NAME='value'` lines. Throws naming what is missing, never a value. */
export function exportLines(found: Record<string, string>, required: string[]): string[] {
  const missing = required.filter((k) => !(k in found));
  if (missing.length) throw new Error(`missing SSM params: ${missing.join(", ")}`);
  return Object.entries(found)
    .filter(([k]) => /^[A-Z_][A-Z0-9_]*$/.test(k))
    .map(([k, v]) => `export ${k}=${quote(v)}`);
}
