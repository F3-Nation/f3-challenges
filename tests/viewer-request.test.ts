import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

// The CloudFront function in front of prod, run as CloudFront runs it: one global handler.
const code = readFileSync(join(import.meta.dirname, "../infra/envs/prod/viewer-request.js"), "utf8");
type Value = { value: string; multiValue?: { value: string }[] };
const handler = runInNewContext(`${code}; handler`) as (event: object) => {
  statusCode?: number;
  headers: Record<string, { value: string }>;
};
const ask = (host: string, uri: string, querystring: Record<string, Value> = {}) =>
  handler({ request: { method: "GET", uri, querystring, headers: { host: { value: host } } } });

test.each<[string, string, Record<string, Value>, string]>([
  ["a path", "/log", {}, "/log"],
  ["the front page", "/", {}, "/"],
  ["a query", "/log", { day: { value: "2027-01-02" } }, "/log?day=2027-01-02"],
  ["a name with no value", "/", { x: { value: "" } }, "/?x"],
  ["a repeated name", "/", { a: { value: "1", multiValue: [{ value: "1" }, { value: "2%20b" }] } }, "/?a=1&a=2%20b"],
])("the old host redirects %s to the same place on the new host", (_, uri, query, to) => {
  const res = ask("challenges.f3muletown.com", uri, query);
  expect(res.statusCode).toBe(301);
  expect(res.headers.location.value).toBe(`https://ironclad.f3muletown.com${to}`);
});

test("the app host passes through with the viewer's host", () => {
  const res = ask("ironclad.f3muletown.com", "/log");
  expect(res.statusCode).toBeUndefined();
  expect(res.headers["x-forwarded-host"].value).toBe("ironclad.f3muletown.com");
});
