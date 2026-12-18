import { z } from "zod";

// The only door to F3 Nation's API. It reads and nothing else: one get() that
// sends GET, to two paths. The key F3 Nation hands out can also edit workouts
// and attendance, so this file must never grow a way to send anything else.
// Facts from F3 Nation's source (12.15.26): the workout list is public, the
// attendance list answers 401 without a key, and attendance defaults to the
// sign-up list unless isPlanned=false is sent.

/** Muletown. */
export const REGION_ORG_ID = 35838;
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

export type F3Event = Omit<z.infer<typeof EventList>["eventInstances"][number], "startDate"> & { day: string };
export type F3Attendance = z.infer<typeof AttendanceList>["attendance"][number];

/** Any failure talking to F3 Nation. The message never holds the key. */
export class F3Error extends Error {
  constructor(
    message: string,
    readonly shape = false,
  ) {
    super(message);
    this.name = "F3Error";
  }
}

export type F3Api = {
  /** Every workout in the region from `from` to `to`, both YYYY-MM-DD. */
  events(from: string, to: string): Promise<F3Event[]>;
  /** Who was at one workout. Sign-ups (planned rows) are never asked for. */
  attendance(eventId: number): Promise<F3Attendance[]>;
};

type Options = { key: string; fetch?: typeof fetch; base?: string; retryAfterMs?: number };

/**
 * Where requests go. F3_NATION_API_URL points a local run at a fake API, and
 * is obeyed only off Vercel and only for this machine, so the key can never be
 * sent anywhere but F3 Nation or localhost.
 */
export function apiBase(env: Record<string, string | undefined> = process.env): string {
  const asked = env.F3_NATION_API_URL;
  if (!asked || env.VERCEL) return BASE;
  try {
    const url = new URL(asked);
    if (url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname)) return url.origin;
  } catch {
    // Not a URL: use F3 Nation.
  }
  return BASE;
}

/** The API with the key from server settings, or null when none is set. */
export function f3FromEnv(env: Record<string, string | undefined> = process.env): F3Api | null {
  const key = env.F3_NATION_API_KEY?.trim();
  return key ? f3Nation({ key, base: apiBase(env) }) : null;
}

export function f3Nation({ key, fetch: send = fetch, base = BASE, retryAfterMs = RETRY_AFTER_MS }: Options): F3Api {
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
    if (!PATHS.some((p) => p.test(path))) throw new F3Error(`Not an allowed F3 Nation path: ${path}`);
    const url = new URL(path, base);
    url.search = new URLSearchParams(query).toString();
    const once = () =>
      slot(() =>
        send(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${key}`, Client: "iron-clad", Accept: "application/json" },
          signal: AbortSignal.timeout(WAIT_MS),
          cache: "no-store",
        }),
      );
    const call = async () => {
      try {
        return await once();
      } catch {
        throw new F3Error(`F3 Nation did not answer ${path}`);
      }
    };
    let res = await call();
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, retryAfterMs));
      res = await call();
    }
    if (!res.ok) throw new F3Error(`F3 Nation answered ${res.status} for ${path}`);
    try {
      return await res.json();
    } catch {
      throw new F3Error(`F3 Nation sent something that is not JSON for ${path}`, true);
    }
  }

  function parse<T>(schema: z.ZodType<T>, body: unknown, what: string): T {
    const parsed = schema.safeParse(body);
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0];
    throw new F3Error(`F3 Nation's ${what} changed shape at ${issue.path.join(".") || "the top"}: ${issue.message}`, true);
  }

  return {
    async events(from, to) {
      const found: F3Event[] = [];
      for (let index = 0; index < MAX_PAGES; index++) {
        const body = await get("/v1/event-instance", {
          regionOrgId: String(REGION_ORG_ID),
          startDate: from,
          startDateTo: to,
          pageSize: String(PAGE_SIZE),
          pageIndex: String(index),
        });
        const page = parse(EventList, body, "workout list");
        for (const { startDate, ...e } of page.eventInstances) found.push({ ...e, day: startDate.slice(0, 10) });
        if (page.eventInstances.length === 0 || (index + 1) * PAGE_SIZE >= page.totalCount) return found;
      }
      throw new F3Error(`F3 Nation listed more than ${MAX_PAGES * PAGE_SIZE} workouts`);
    },
    async attendance(eventId) {
      const body = await get(`/v1/attendance/event-instance/${eventId}`, { isPlanned: "false" });
      return parse(AttendanceList, body, "attendance list").attendance;
    },
  };
}
