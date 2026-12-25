import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { StackFile } from "../app/lib/region-schema";
import { typeBack } from "../db/non-prod-guard";
import { run } from "./copy-store";
import { ownRegion } from "./region/own";

// Gets, publishes and rolls back the site copy. See docs/runbook.md, Site copy.
const exec = promisify(execFile);

/** The files a deploy or overlay.sh put in region/. A string a published file leaves out
 * is filled with the built-in text, so they must be the region's own. */
async function stack(): Promise<StackFile> {
  ownRegion("Site copy");
  if (!process.env.AWS_PROFILE) throw new Error("Set AWS_PROFILE to the region's AWS profile. Nothing was changed.");
  return StackFile.parse(JSON.parse(await readFile(join(import.meta.dirname, "../region/stack.tfvars.json"), "utf8")));
}

run(process.argv.slice(2), {
  stack,
  aws: async (args) => (await exec("aws", args, { env: { ...process.env, AWS_REGION: "us-east-1" } })).stdout,
  print: (line) => console.log(line),
  confirm: typeBack,
}).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
