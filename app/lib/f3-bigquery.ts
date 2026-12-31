import { z } from "zod";
import { F3Error, f3FromEnv, type F3Api, type F3Attendance, type F3Event, type F3Person, type F3Settings } from "./f3-nation";
import { TOKEN_URL, tokenRequest } from "./google-auth";
import { region } from "./region";

// F3 Nation's attendance, read from its BigQuery analytics views instead of its
// API. The API key can also edit; this access cannot. The views hold every
// region, so the query keeps to this one and to the columns used here.
// Facts from the views (12.23.26): attendance_info has no sign-ups, and
// event_info leaves out workouts with no PAX count. That covers closed ones:
// all 27 closed in 2026 had none.

const SCOPE = "https://www.googleapis.com/auth/bigquery.readonly";
const WAIT_MS = 20_000;
const RETRY_AFTER_MS = 2_000;
const MAX_ROWS = 10_000;
/** A run reads about 1 GB. A query that would read more than this is refused, not billed. */
const MAX_BYTES = 5_000_000_000;
/** Workouts change all day across F3. No change for this long means the copy has stopped. */
const STALE_MS = 24 * 60 * 60 * 1000;

const QUERY = `
select e.id, e.org_id, coalesce(e.ao_name, e.region_name) as ao_name, cast(e.start_date as string) as day, e.pax_count,
  a.user_id, a.f3_name, a.q_ind, a.coq_ind,
  (select unix_millis(max(updated)) from \`f3data.analytics.event_info\`) as newest,
  regexp_extract(e.backblast, r'(?im)^\\W*PAX\\W*:(.*)$') as pax_line
from \`f3data.analytics.event_info\` e
left join \`f3data.analytics.attendance_info\` a on a.event_instance_id = e.id
where e.region_org_id = @region and e.start_date between @from and @to`;

// Each account's newest name. One that only visited is here too, so a visitor
// who shares a PAX's name shows up as a second match and links nobody.
const PEOPLE = `
select a.user_id, array_agg(a.f3_name order by a.start_date desc limit 1)[safe_offset(0)] as f3_name
from \`f3data.analytics.attendance_info\` a
left join \`f3data.analytics.event_info\` e on e.id = a.event_instance_id and e.region_org_id = @region
where a.f3_name is not null
group by a.user_id
having logical_or(a.home_region_id = @region) or count(e.id) > 0`;

const Account = z.object({ client_email: z.string(), private_key: z.string(), project_id: z.string() });
const Token = z.object({ access_token: z.string() });
// BigQuery sends every value as a string, in the order the query selects them.
const int = z.string().regex(/^\d+$/).transform(Number);
const text = z.string();
const Row = z
  .object({ f: z.array(z.object({ v: z.string().nullable() })) })
  .transform((r) => r.f.map((c) => c.v))
  .pipe(z.tuple([int, int, text, text.regex(/^\d{4}-\d{2}-\d{2}$/), int, int.nullable(), text.nullable(), text.nullable(), text.nullable(), int, text.nullable()]));
const PersonRow = z
  .object({ f: z.array(z.object({ v: z.string().nullable() })) })
  .transform((r) => r.f.map((c) => c.v))
  .pipe(z.tuple([int, text]));
const answerOf = <T>(row: z.ZodType<T>) =>
  z.object({ jobComplete: z.literal(true), pageToken: z.undefined().optional(), rows: z.array(row).default([]) });

const CHECK = "Check that GOOGLE_SA_JSON in the server's settings (SSM) is right, and that F3 Nation still shares its data with that account.";
const UNREADABLE = "F3 Nation's BigQuery sent an answer this app cannot read.";

type Options = { account: string; f3: F3Settings; fetch?: typeof fetch; retryAfterMs?: number; now?: () => number };

/**
 * One query reads the workouts and their attendance together, so the two always
 * agree. `events` runs it, and `attendance` answers from what it read.
 */
export function f3BigQuery({ account, f3, fetch: send = fetch, retryAfterMs = RETRY_AFTER_MS, now = Date.now }: Options): F3Api {
  const read = new Map<number, F3Attendance[]>();

  /** One retry after a 429 or a 5xx. No message holds the key, the token or a row. */
  async function post<T>(what: string, url: string, init: RequestInit, schema: z.ZodType<T>): Promise<T> {
    const call = async () => {
      try {
        return await send(url, { ...init, method: "POST", signal: AbortSignal.timeout(WAIT_MS), cache: "no-store" });
      } catch (e) {
        throw new F3Error("F3 Nation's BigQuery did not answer.", { detail: `${what} did not answer (${(e as Error)?.name})`, next: null });
      }
    };
    let res = await call();
    if (res.status === 429 || res.status >= 500) {
      await new Promise((r) => setTimeout(r, retryAfterMs));
      res = await call();
    }
    const detail = `${what} answered ${res.status}`;
    if (res.status === 429 || res.status >= 500) throw new F3Error("F3 Nation's BigQuery is busy or down.", { detail, next: null });
    if (!res.ok) throw new F3Error("F3 Nation's BigQuery refused the request.", { detail, next: CHECK });
    const parsed = schema.safeParse(await res.json().catch(() => null));
    if (parsed.success) return parsed.data;
    const issue = parsed.error.issues[0];
    throw new F3Error(UNREADABLE, { detail: `${what} sent an unexpected shape at ${issue.path.join(".") || "the top"} (${issue.code})` });
  }

  /** Signs in as the service account, for reading BigQuery only. */
  async function signIn(): Promise<{ token: string; project: string }> {
    try {
      const { project_id, ...key } = Account.parse(JSON.parse(account));
      const body = tokenRequest(key, SCOPE, now());
      return { token: (await post("Google sign-in", TOKEN_URL, { body }, Token)).access_token, project: project_id };
    } catch (e) {
      if (e instanceof F3Error) throw e;
      // The error's own message could echo the key.
      throw new F3Error("The Google key for F3 Nation's BigQuery cannot be read.", { detail: "GOOGLE_SA_JSON is not a service account key", next: CHECK });
    }
  }

  const param = (name: string, type: string, value: string) => ({ name, parameterType: { type }, parameterValue: { value } });

  async function query<T>(sql: string, params: ReturnType<typeof param>[], row: z.ZodType<T>): Promise<T[]> {
    const { token, project } = await signIn();
    const { rows } = await post(
      "BigQuery",
      `https://bigquery.googleapis.com/bigquery/v2/projects/${project}/queries`,
      {
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          query: sql,
          useLegacySql: false,
          location: "us-central1",
          maximumBytesBilled: String(MAX_BYTES),
          maxResults: MAX_ROWS,
          timeoutMs: WAIT_MS - 2_000,
          parameterMode: "NAMED",
          queryParameters: [param("region", "INT64", String(f3.regionOrgId)), ...params],
        }),
      },
      answerOf(row),
    );
    return rows;
  }

  return {
    async people(): Promise<F3Person[]> {
      return (await query(PEOPLE, [], PersonRow)).map(([userId, f3Name]) => ({ userId, f3Name }));
    },
    async events(from, to) {
      const rows = await query(QUERY, [param("from", "DATE", from), param("to", "DATE", to)], Row);
      if (rows.length && now() - rows[0][9] > STALE_MS)
        throw new F3Error("F3 Nation's BigQuery data has not been updated for more than a day.", {
          detail: `BigQuery's newest workout change is ${new Date(rows[0][9]).toISOString()}`,
          next: "If this goes on, ask F3 Nation whether its BigQuery copy has stopped.",
        });

      read.clear();
      const events = new Map<number, F3Event>();
      for (const [id, orgId, aoName, day, paxCount, userId, f3Name, q, coQ, , paxLine] of rows) {
        const typedPax = (paxLine ?? "").split(",").map((n) => n.trim()).filter(Boolean);
        events.set(id, { id, orgId, aoName, day, paxCount, seriesException: null, isActive: true, typedPax });
        const list = read.get(id) ?? [];
        read.set(id, list);
        if (userId === null) continue; // a workout with no attendance
        const attendanceType = q === "1" ? "q" : coQ === "1" ? "co_q" : "pax";
        list.push({ userId, isPlanned: false, attendanceType, user: { id: userId, f3Name } });
      }
      return [...events.values()];
    },
    attendance(eventId) {
      const rows = read.get(eventId);
      if (rows) return Promise.resolve(rows);
      return Promise.reject(new F3Error(UNREADABLE, { detail: `Workout ${eventId} was not in the last BigQuery answer` }));
    },
  };
}

/** What attendance waits for: a key, or the region file's F3 settings. */
type Missing = "F3_NATION_API_KEY" | "GOOGLE_SA_JSON" | "f3";
export type AttendanceSource = { api: F3Api } | { api: null; missing: Missing };

/** What is missing, in plain words. */
export const missingKeyText = (missing: Missing) =>
  ({
    f3: "Attendance from F3 Nation is not set up for this region.",
    GOOGLE_SA_JSON: "No Google key for F3 Nation's BigQuery is set yet.",
    F3_NATION_API_KEY: "No F3 Nation key is set yet.",
  })[missing];

/**
 * Where attendance is read from. ATTENDANCE_SOURCE=bigquery picks BigQuery, and
 * anything else F3 Nation's API. Neither ever falls back to the other.
 */
export function attendanceSource(env: Record<string, string | undefined> = process.env, f3 = region.f3): AttendanceSource {
  if (!f3) return { api: null, missing: "f3" };
  if (env.ATTENDANCE_SOURCE === "bigquery") {
    const account = env.GOOGLE_SA_JSON?.trim();
    return account ? { api: f3BigQuery({ account, f3 }) } : { api: null, missing: "GOOGLE_SA_JSON" };
  }
  const api = f3FromEnv(env, f3);
  return api ? { api } : { api: null, missing: "F3_NATION_API_KEY" };
}
