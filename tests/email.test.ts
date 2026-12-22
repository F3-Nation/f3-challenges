import { afterEach, describe, expect, it, vi } from "vitest";
import { sendCode } from "@/app/lib/email";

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
});
