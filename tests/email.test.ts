import { afterEach, describe, expect, it, vi } from "vitest";
import { sendCode } from "@/app/lib/email";
import { readSignInLink } from "@/app/lib/sign-in-link";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("sendCode", () => {
  it("gives up when its signal aborts", async () => {
    vi.stubEnv("SEND_EMAIL", "1");
    const fetch = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_done, fail) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => fail(signal.reason as Error));
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const signal = AbortSignal.timeout(50);
    const started = performance.now();
    await expect(sendCode("a@example.com", "123456", signal)).rejects.toMatchObject({ name: "TimeoutError" });
    expect(performance.now() - started).toBeLessThan(500);
    expect(fetch.mock.calls[0][1]?.signal).toBe(signal);
  });

  it("emails the code and a link whose address and code come after the #", async () => {
    vi.stubEnv("SEND_EMAIL", "1");
    vi.stubEnv("BETTER_AUTH_URL", "https://app.example.com");
    const fetch = vi.fn<(url: string, init: { body: string }) => Promise<Response>>(() => Promise.resolve(new Response()));
    vi.stubGlobal("fetch", fetch);
    await sendCode("a+b@example.com", "012345");
    const { content } = JSON.parse(fetch.mock.calls[0][1].body) as { content: { value: string }[] };
    expect(content[0].value).toContain("code is 012345.");
    const link = new URL(/^https:.*$/m.exec(content[0].value)![0]);
    expect(link.origin + link.pathname + link.search).toBe("https://app.example.com/organizer/sign-in");
    expect(readSignInLink(link.hash)).toEqual({ email: "a+b@example.com", code: "012345" });
  });
});

describe("readSignInLink", () => {
  it("takes nothing from a hash without an address and a 6 digit code", () => {
    for (const hash of ["", "#", "#email=a%40example.com", "#code=123456", "#email=a%40example.com&code=12345x", "#email=Call+this+number&code=123456"])
      expect(readSignInLink(hash)).toBeNull();
  });
});
