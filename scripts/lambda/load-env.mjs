// Reads every SSM parameter under SSM_PREFIX and prints `export NAME='value'`
// lines for run.sh to eval. Values never reach a log or Terraform state.
import { SSMClient, GetParametersByPathCommand, GetParametersCommand } from "@aws-sdk/client-ssm";

const prefix = process.env.SSM_PREFIX;
if (!prefix) {
  console.error("SSM_PREFIX is not set");
  process.exit(1);
}
const required = (process.env.SSM_REQUIRED ?? "DATABASE_URL BETTER_AUTH_SECRET").split(" ").filter(Boolean);

const quote = (v) => `'${v.replaceAll("'", `'\\''`)}'`;

const ssm = new SSMClient({});
const found = {};
let NextToken;
do {
  const page = await ssm.send(
    new GetParametersByPathCommand({ Path: prefix, WithDecryption: true, Recursive: false, NextToken }),
  );
  for (const p of page.Parameters ?? []) found[p.Name.slice(prefix.length)] = p.Value;
  NextToken = page.NextToken;
} while (NextToken);

// SSM_EXTRA names single parameters outside the prefix (staging reuses
// /ironclad/prod/DATABASE_URL), exported under their last path segment.
const extra = (process.env.SSM_EXTRA ?? "").split(" ").filter(Boolean);
for (let i = 0; i < extra.length; i += 10) {
  const out = await ssm.send(new GetParametersCommand({ Names: extra.slice(i, i + 10), WithDecryption: true }));
  for (const p of out.Parameters ?? []) found[p.Name.split("/").pop()] ??= p.Value;
}

const missing = required.filter((k) => !(k in found));
if (missing.length) {
  console.error(`missing SSM params under ${prefix}: ${missing.join(", ")}`);
  process.exit(1);
}
for (const [k, v] of Object.entries(found)) {
  if (/^[A-Z_][A-Z0-9_]*$/.test(k)) console.log(`export ${k}=${quote(v)}`);
}
