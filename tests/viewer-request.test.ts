import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";

// The CloudFront function in front of prod, run as CloudFront runs it: one global handler.
// Terraform puts the names in front of it; this builds the same string.
const file = readFileSync(join(import.meta.dirname, "../infra/stack/viewer-request.js"), "utf8");
const SITE = "challenges.example.com";
const OLD = ["old.example.com", "older.example.com"];
const built = (site: string, old: string[]) => `var SITE = ${JSON.stringify(site)}, OLD = ${JSON.stringify(old)};\n${file}`;
type Value = { value: string; multiValue?: { value: string }[] };
type Answer = { statusCode?: number; headers: Record<string, { value: string }> };
const ask = (host: string, uri: string, querystring: Record<string, Value> = {}, old = OLD) =>
  (runInNewContext(`${built(SITE, old)}; handler`) as (event: object) => Answer)({ request: { method: "GET", uri, querystring, headers: { host: { value: host } } } });

test.each<[string, string, Record<string, Value>, string]>([
  ["a path", "/log", {}, "/log"],
  ["the front page", "/", {}, "/"],
  ["a query", "/log", { day: { value: "2027-01-02" } }, "/log?day=2027-01-02"],
  ["a name with no value", "/", { x: { value: "" } }, "/?x"],
  ["a repeated name", "/", { a: { value: "1", multiValue: [{ value: "1" }, { value: "2%20b" }] } }, "/?a=1&a=2%20b"],
])("the old host redirects %s to the same place on the new host", (_, uri, query, to) => {
  const res = ask(OLD[0], uri, query);
  expect(res.statusCode).toBe(301);
  expect(res.headers.location.value).toBe(`https://${SITE}${to}`);
});

test("the app host passes through with the viewer's host", () => {
  const res = ask(SITE, "/log");
  expect(res.statusCode).toBeUndefined();
  expect(res.headers["x-forwarded-host"].value).toBe(SITE);
});

test("every old address redirects, and with none listed nothing does", () => {
  expect(ask(OLD[1], "/log").statusCode).toBe(301);
  const res = ask(OLD[0], "/log", {}, []);
  expect(res.statusCode).toBeUndefined();
  expect(res.headers["x-forwarded-host"].value).toBe(OLD[0]);
});

test("Terraform puts the same line in front", () => {
  expect(readFileSync(join(import.meta.dirname, "../infra/stack/main.tf"), "utf8")).toContain(
    'code = "var SITE = ${jsonencode(var.domain)}, OLD = ${jsonencode(var.redirect_domains)};\\n${file("${path.module}/viewer-request.js")}"',
  );
});
