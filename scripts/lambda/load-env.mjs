// Loads this function's SSM parameters and prints `export NAME='value'` lines
// for run.sh to eval. Values never reach a log or Terraform state.
import { GetParametersByPathCommand, GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm";
import { exportLines, fill, wanted } from "./ssm-env.ts";

const want = wanted(process.env);
const ssm = new SSMClient({});
const found = {};

async function byName(names) {
  for (let i = 0; i < names.length; i += 10) {
    const out = await ssm.send(new GetParametersCommand({ Names: names.slice(i, i + 10), WithDecryption: true }));
    fill(found, out.Parameters ?? []);
  }
}

if (want.everything) {
  console.error(`SSM_NAMES is not set: loading every parameter under ${want.prefix}`);
  let NextToken;
  do {
    const page = await ssm.send(
      new GetParametersByPathCommand({ Path: want.prefix, WithDecryption: true, Recursive: false, NextToken }),
    );
    fill(found, page.Parameters ?? []);
    NextToken = page.NextToken;
  } while (NextToken);
} else {
  await byName(want.names);
}
await byName(want.extra);

const required = (process.env.SSM_REQUIRED ?? "DATABASE_URL BETTER_AUTH_SECRET").split(" ").filter(Boolean);
try {
  console.log(exportLines(found, required).join("\n"));
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
