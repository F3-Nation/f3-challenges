import { z } from "zod";
import { region } from "./region";
import type { RegionFile } from "./region-schema";

// The only door to F3 Nation's API. It reads and nothing else: one get() that
// sends GET, to two paths. The key F3 Nation hands out can also edit workouts
// and attendance, so this file must never grow a way to send anything else.
// Facts from F3 Nation's source (12.15.26): the workout list is public, the
// attendance list answers 401 without a key, and attendance defaults to the
// sign-up list unless isPlanned=false is sent.

/** Which region this is to F3 Nation, from the region file. */
export type F3Settings = NonNullable<RegionFile["f3"]>;
const BASE = "https://api.f3nation.com";
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
/** F3 Nation allows 500 a minute. Five at a time stays far under it. */
const AT_ONCE = 5;
const WAIT_MS = 15_000;
const RETRY_AFTER_MS = 2_000;

const PATHS = [/^\/v1\/event-instance$/, /^\/v1\/attendance\/event-instance\/\d{1,12}$/];

// Unknown fields are dropped, so F3 adding one changes nothing. A field that is
// missing or of another type stops the run.
const EventList = z.object({
  totalCount: z.number(),
  eventInstances: z.array(
    z.object({
      id: z.number(),
      orgId: z.number(),
      aoName: z.string(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}/),
      seriesException: z.string().nullable(),
      isActive: z.boolean(),
      paxCount: z.number().nullable(),
    }),
  ),
});
const AttendanceList = z.object({
  attendance: z.array(
    z.object({
      userId: z.number(),
      isPlanned: z.boolean(),
      attendanceType: z.enum(["pax", "q", "co_q"]),
      user: z.object({ id: z.number(), f3Name: z.string().nullable() }),
    }),
  ),
});

export type F3Event = Omit<z.infer<typeof EventList>["eventInstances"][number], "startDate"> & {
  day: string;
  /** The names on the backblast's PAX line, as typed. Only BigQuery has them. */
  typedPax?: string[];
};
/** An F3 account that calls this region home, or was ever at a workout here. */
export type F3Person = { userId: number; f3Name: string };
export type F3Attendance = z.infer<typeof AttendanceList>["attendance"][number];

const UNREADABLE = "F3 Nation sent an answer this app cannot read.";
const MAINTAINER = "Ask the app's maintainer to check the server log.";

/**
 * Any failure talking to F3 Nation. `message` says what happened in plain words
 * for an organizer, and `next` what to do, or null when trying again later is
 * the step. `detail` is for the server log only: it may name the path and the
 * status. None of them ever holds the key.
 */
export class F3Error extends Error {
  readonly detail: string;
  readonly next: string | null;
  constructor(message: string, { detail, next = MAINTAINER }: { detail: string; next?: string | null }) {
    super(message);
    this.name = "F3Error";
    this.detail = detail;
    this.next = next;
  }
}

/** What an organizer reads for a refused or failed call, by status. */
function refusal(status: number, path: string): F3Error {
  const detail = `F3 Nation answered ${status} for ${path}`;
  if (status === 429 || status >= 500) return new F3Error("F3 Nation is busy or down.", { detail, next: null });
  if (status === 401 || status === 403)
    return new F3Error("F3 Nation did not accept the key.", {
      detail,
      next: "Check that F3_NATION_API_KEY in the server's settings (SSM) is right and has not expired.",
    });
  return new F3Error("F3 Nation refused the request.", { detail });
}

export type F3Api = {
  /** Every workout in the region from `from` to `to`, both YYYY-MM-DD. */
  events(from: string, to: string): Promise<F3Event[]>;
  /** Who was at one workout. Sign-ups (planned rows) are never asked for. */
  attendance(eventId: number): Promise<F3Attendance[]>;
  /** Every F3 account tied to the region. Only BigQuery can list them. */
  people?(): Promise<F3Person[]>;
};

type Options = { key: string; f3: F3Settings; fetch?: typeof fetch; base?: string; retryAfterMs?: number };

/**
 * Where requests go. F3_NATION_API_URL points a local run at a fake API, and
 * is obeyed only off AWS Lambda and only for this machine, so the key can never be
 * sent anywhere but F3 Nation or localhost.
 */
export function apiBase(env: Record<string, string | undefined> = process.env): string {
  const asked = env.F3_NATION_API_URL;
  if (!asked || env.AWS_LAMBDA_FUNCTION_NAME) return BASE;
  try {
    const url = new URL(asked);
    if (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)) return url.origin;
  } catch {
    // Not a URL: use F3 Nation.
  }
  return BASE;
}

/** The API with the key from server settings, or null with no key or no F3 settings for the region. */
export function f3FromEnv(env: Record<string, string | undefined> = process.env, f3 = region.f3): F3Api | null {
  const key = env.F3_NATION_API_KEY?.trim();
  return key && f3 ? f3Nation({ key, f3, base: apiBase(env) }) : null;
}

export function f3Nation({ key, f3, fetch: send = fetch, base = BASE, retryAfterMs = RETRY_AFTER_MS }: Options): F3Api {
  let running = 0;
  const queue: (() => void)[] = [];
  // A finished request hands its place straight to the next one waiting, so no
  // newcomer can slip in between and make six.
  async function slot<T>(work: () => Promise<T>): Promise<T> {
    if (running < AT_ONCE) running++;
    else await new Promise<void>((go) => queue.push(go));
    try {
      return await work();
    } finally {
      const next = queue.shift();
      if (next) next();
      else running--;
    }
  }

  /** GET only, to the two allowed paths only. One retry after a 429 or a 5xx. */
  async function get(path: string, query: Record<string, string>): Promise<unknown> {
    if (!PATHS.some((p) => p.test(path)))
      throw new F3Error("This app asked F3 Nation for something it must not.", { detail: `Not an allowed F3 Nation path: ${path}` });
    const url = new URL(path, base);
    url.search = new URLSearchParams(query).toString();
    const once = () =>
      slot(() =>
        send(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${key}`, Client: f3.client, Accept: "application/json" },
          signal: AbortSignal.timeout(WAIT_MS),
          cache: "no-store",
        }),
      );
    const call = async () => {
      try {
        return await once();
      } catch (e) {
        // The error's name only: its message could echo the request.
        throw new F3Error("F3 Nation did not answer.", { detail: `F3 Nation did not answer ${path} (${(e as Error)?.name})`, next: null });
      }
    };
    let res = await call();
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, retryAfterMs));
      res = await call();
    }
    if (!res.ok) throw refusal(res.status, path);
    try {
      return await res.json();
    } catch {
      throw new F3Error(UNREADABLE, { detail: `F3 Nation sent something that is not JSON for ${path}` });
    }
  }

  function parse<T>(schema: z.ZodType<T>, body: unknown, what: string): T {
    const parsed = schema.safeParse(body);
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0];
    throw new F3Error(UNREADABLE, {
      detail: `F3 Nation's ${what} changed shape at ${issue.path.join(".") || "the top"}: ${issue.message}`,
    });
  }

  return {
    async events(from, to) {
      const found: F3Event[] = [];
      for (let index = 0; index < MAX_PAGES; index++) {
        const body = await get("/v1/event-instance", {
          regionOrgId: String(f3.regionOrgId),
          startDate: from,
          startDateTo: to,
          pageSize: String(PAGE_SIZE),
          pageIndex: String(index),
        });
        const page = parse(EventList, body, "workout list");
        for (const { startDate, ...e } of page.eventInstances) found.push({ ...e, day: startDate.slice(0, 10) });
        if (page.eventInstances.length === 0 || (index + 1) * PAGE_SIZE >= page.totalCount) return found;
      }
      throw new F3Error("F3 Nation listed more workouts than this app reads in one go.", {
        detail: `F3 Nation listed more than ${MAX_PAGES * PAGE_SIZE} workouts`,
      });
    },
    async attendance(eventId) {
      const body = await get(`/v1/attendance/event-instance/${eventId}`, { isPlanned: "false" });
      return parse(AttendanceList, body, "attendance list").attendance;
    },
  };
}
