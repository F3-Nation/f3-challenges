import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { typeBack } from "../db/non-prod-guard";
import { run } from "./copy-store";
import { ownRegion } from "./region/own";

// Gets, publishes and rolls back the site copy. See docs/runbook.md, Site copy.
const exec = promisify(execFile);
const env = { ...process.env, AWS_PROFILE: process.env.AWS_PROFILE ?? "f3muletown", AWS_REGION: "us-east-1" };

run(process.argv.slice(2), {
  aws: async (args) => {
    // A string a published file leaves out is filled with the built-in text, which must be the region's.
    ownRegion("Site copy");
    return (await exec("aws", args, { env })).stdout;
  },
  print: (line) => console.log(line),
  confirm: typeBack,
}).catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
