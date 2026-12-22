import { AwsClient } from "aws4fetch";
import { DEFAULT_COPY, readCopy, type SiteCopy } from "./site-copy";

const TTL_MS = 60_000;
/** Shorter than the TTL, so one slow read at a cold start does not last a minute. */
const RETRY_MS = 10_000;
/** The longest a page waits for copy. */
const TIMEOUT_MS = 500;

type Read = (signal: AbortSignal) => Promise<string>;
type Options = { read: Read; now?: () => number; timeoutMs?: number };

/**
 * Returns a loader that never throws. It keeps the last good copy in memory,
 * and the committed defaults until there is one. A page that finds it stale
 * waits for the refresh, because Lambda freezes work left running after a response.
 */
export function copyLoader({ read, now = Date.now, timeoutMs = TIMEOUT_MS }: Options): () => Promise<SiteCopy> {
  let copy = DEFAULT_COPY;
  let checkAt = -Infinity;
  let pending: Promise<SiteCopy> | null = null;
  let lastProblem = "";

  async function refresh(): Promise<SiteCopy> {
    try {
      const signal = AbortSignal.timeout(timeoutMs);
      const tooSlow = new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(new Error(`no answer in ${timeoutMs} ms`)));
      });
      copy = readCopy(await Promise.race([tooSlow, read(signal)]));
      checkAt = now() + TTL_MS;
      lastProblem = "";
    } catch (e) {
      checkAt = now() + RETRY_MS;
      const problem = e instanceof Error ? e.message : String(e);
      if (problem !== lastProblem) console.warn(`Site copy not refreshed: ${problem}`);
      lastProblem = problem;
    }
    return copy;
  }

  return async () => {
    if (now() < checkAt) return copy;
    pending ??= refresh().finally(() => (pending = null));
    return pending;
  };
}

/**
 * Reads the file at `url`, signed for S3 with the Lambda role's own keys.
 * Without keys, as in a test, it is a plain GET.
 */
export function readFrom(url: string, env: Record<string, string | undefined> = process.env): Read {
  const { AWS_ACCESS_KEY_ID: accessKeyId, AWS_SECRET_ACCESS_KEY: secretAccessKey } = env;
  const aws =
    accessKeyId && secretAccessKey
      ? new AwsClient({
          accessKeyId,
          secretAccessKey,
          sessionToken: env.AWS_SESSION_TOKEN,
          service: "s3",
          region: env.AWS_REGION,
          retries: 0,
        })
      : null;
  return async (signal) => {
    const init: RequestInit = { signal, cache: "no-store" };
    const res = await (aws ? aws.fetch(url, init) : fetch(url, init));
    // S3 answers 403, not 404, for a missing file when the role may not list the bucket.
    if (!res.ok) throw new Error(`S3 answered ${res.status}${res.status === 403 ? " (nothing published, or no access)" : ""}`);
    return res.text();
  };
}

const url = process.env.COPY_URL;

/** The site copy for this request. Never throws and never waits long. */
export const loadCopy: () => Promise<SiteCopy> = url
  ? copyLoader({ read: readFrom(url) })
  : () => Promise.resolve(DEFAULT_COPY);
