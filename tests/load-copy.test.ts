import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyLoader, loadCopy, readFrom } from "@/app/lib/load-copy";
import { DEFAULT_COPY } from "@/app/lib/site-copy";

const saying = (headline: string) => JSON.stringify({ version: 1, home: { headline } });
const never = () => new Promise<string>(() => {});
const warn = vi.spyOn(console, "warn");

beforeEach(() => void warn.mockReset().mockReturnValue());

/** A loader on a clock the test moves, reading whatever `next` returns. */
function setup(first: () => Promise<string>) {
  const at = { time: 1_000_000, next: first };
  const read = vi.fn<(signal: AbortSignal) => Promise<string>>(() => at.next());
  const load = copyLoader({ read, now: () => at.time, timeoutMs: 30 });
  return { at, read, load, headline: async () => (await load()).home.headline };
}

describe("copyLoader", () => {
  it("reads once a minute and then sees new copy", async () => {
    const { at, read, headline } = setup(() => Promise.resolve(saying("One")));
    expect(await headline()).toBe("One");
    at.next = () => Promise.resolve(saying("Two"));
    at.time += 59_999;
    expect(await headline()).toBe("One");
    expect(read).toHaveBeenCalledTimes(1);
    at.time += 1;
    expect(await headline()).toBe("Two");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("shares one read between pages that ask at once", async () => {
    const { read, headline } = setup(() => Promise.resolve(saying("One")));
    expect(await Promise.all([headline(), headline(), headline()])).toEqual(["One", "One", "One"]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  const failures: [string, () => Promise<string>][] = [
    ["missing", () => Promise.reject(new Error("S3 answered 403"))],
    ["invalid", () => Promise.resolve('{"version":1,"home":{"headline":5}}')],
    ["not JSON", () => Promise.resolve("<Error/>")],
    ["slow", never],
  ];

  it.each(failures)("shows the committed text when the file is %s", async (_, fail) => {
    const { load } = setup(fail);
    expect(await load()).toEqual(DEFAULT_COPY);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each(failures)("keeps the last good copy when the file becomes %s, then recovers", async (_, fail) => {
    const { at, read, headline } = setup(() => Promise.resolve(saying("Good")));
    await headline();
    at.next = fail;
    at.time += 60_000;
    expect(await headline()).toBe("Good");
    // Between tries no page waits for the broken file.
    at.time += 9_999;
    expect(await headline()).toBe("Good");
    expect(read).toHaveBeenCalledTimes(2);
    at.next = () => Promise.resolve(saying("Fixed"));
    at.time += 1;
    expect(await headline()).toBe("Fixed");
  });

  it("aborts a slow read and logs the same problem once", async () => {
    const { at, read, headline } = setup(never);
    await headline();
    expect(read.mock.calls[0][0].aborted).toBe(true);
    at.time += 10_000;
    await headline();
    expect(read).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("readFrom", () => {
  let headers: IncomingHttpHeaders = {};
  let status = 200;
  let asked = 0;
  const server = createServer((req, res) => {
    asked++;
    headers = req.headers;
    res.writeHead(status).end("the file");
  });
  beforeEach(async () => {
    asked = 0;
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  });
  afterEach(() => new Promise<void>((done) => void server.close(() => done())));
  const address = () => `http://127.0.0.1:${(server.address() as AddressInfo).port}/content/site-copy.json`;
  const env = { AWS_ACCESS_KEY_ID: "FAKEKEY", AWS_SECRET_ACCESS_KEY: "fake", AWS_SESSION_TOKEN: "session", AWS_REGION: "us-west-2" };

  it("signs for S3 with the role's keys and session", async () => {
    status = 200;
    expect(await readFrom(address(), env)(AbortSignal.timeout(5000))).toBe("the file");
    expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=FAKEKEY\/\d{8}\/us-west-2\/s3\/aws4_request, /);
    expect(headers["x-amz-security-token"]).toBe("session");
  });

  it.each([403, 404, 500, 503])("fails on a %i without trying again", async (code) => {
    status = code;
    await expect(readFrom(address(), env)(AbortSignal.timeout(5000))).rejects.toThrow(`S3 answered ${code}`);
    expect(asked).toBe(1);
  });
});

it("uses the committed text, with no request, when COPY_URL is not set", async () => {
  expect(process.env.COPY_URL ?? "").toBe("");
  expect(await loadCopy()).toBe(DEFAULT_COPY);
});
