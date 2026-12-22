import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { addDays } from "@/app/lib/dates";
import attendanceFixture from "../fixtures/f3-attendance.json";
import eventsFixture from "../fixtures/f3-events.json";

// A stand-in for F3 Nation's API, built from the invented fixtures in
// tests/fixtures. No test ever calls the real API.

type Row = Record<string, unknown>;
export type FakeEvent = Row & { id: number; orgId: number; startDate: string };
export type FakeAttendance = Row & { userId: number; isPlanned: boolean; attendanceType: string };
export type FakeState = { events: FakeEvent[]; attendance: Record<number, FakeAttendance[]> };

// Imported, not read from disk, so the browser tests' loader (no import.meta)
// can use this file too. Copied on every call, so a test can change its copy.
const FIXTURES = { "f3-events.json": eventsFixture, "f3-attendance.json": attendanceFixture };
const fixture = (name: keyof typeof FIXTURES) => structuredClone(FIXTURES[name]) as Record<string, unknown>;

/** The last day the fixtures use. */
export const FIXTURE_LAST_DAY = "2033-02-12";

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** A fresh copy of the fixtures. With `lastDay`, every date moves so the newest workout is on it. */
export function fixtureState(lastDay = FIXTURE_LAST_DAY): FakeState {
  const shift = daysBetween(FIXTURE_LAST_DAY, lastDay);
  const events = (fixture("f3-events.json").eventInstances as FakeEvent[]).map((e) => ({
    ...e,
    startDate: addDays(e.startDate, shift),
  }));
  const raw = fixture("f3-attendance.json");
  const attendance: FakeState["attendance"] = {};
  for (const [id, rows] of Object.entries(raw)) if (/^\d+$/.test(id)) attendance[Number(id)] = rows as FakeAttendance[];
  return { events, attendance };
}

export type Call = { method: string; url: URL; headers: Headers };

/**
 * Answers as F3 Nation does: the workout list pages by pageSize and pageIndex,
 * private workouts are listed only with a bearer key, and attendance needs one. `override` can answer any call itself.
 */
export function fakeF3(state: FakeState, override?: (url: URL, call: number) => Response | undefined) {
  const calls: Call[] = [];
  const answer = (req: { method: string; url: URL; headers: Headers }): Response => {
    calls.push(req);
    const special = override?.(req.url, calls.length);
    if (special) return special;
    if (req.method !== "GET") return new Response(null, { status: 405 });
    const q = req.url.searchParams;
    const keyed = /^Bearer .+/.test(req.headers.get("authorization") ?? "");
    if (req.url.pathname === "/v1/event-instance") {
      const from = q.get("startDate") ?? "";
      const to = q.get("startDateTo") ?? "9999-12-31";
      const size = Number(q.get("pageSize") ?? 100);
      const index = Number(q.get("pageIndex") ?? 0);
      const all = state.events.filter((e) => e.startDate >= from && e.startDate <= to && (keyed || !e.isPrivate));
      return Response.json({ totalCount: all.length, eventInstances: all.slice(index * size, (index + 1) * size) });
    }
    const id = /^\/v1\/attendance\/event-instance\/(\d+)$/.exec(req.url.pathname)?.[1];
    if (id) {
      if (!keyed) return Response.json({ message: "Unauthorized" }, { status: 401 });
      const rows = state.attendance[Number(id)] ?? [];
      // Sign-ups are returned unless isPlanned=false is asked for, as F3 Nation does.
      const planned = q.get("isPlanned") !== "false";
      return Response.json({ attendance: rows.filter((r) => r.isPlanned === planned) });
    }
    return new Response(null, { status: 404 });
  };

  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const headers = new Headers(init?.headers);
    return Promise.resolve(answer({ method, url, headers }));
  };
  return { fetch, calls, answer };
}

/**
 * The same fake on a local port, for a real server to call through
 * F3_NATION_API_URL (the browser tests). It listens on 127.0.0.1 only.
 */
export async function serveFakeF3(state: FakeState): Promise<{ url: string; close: () => Promise<void> }> {
  const { answer } = fakeF3(state);
  const server = createServer((req, res) => {
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
    const reply = answer({ method: req.method ?? "GET", url: new URL(req.url ?? "/", "http://127.0.0.1"), headers });
    void reply.arrayBuffer().then((body) => {
      res.writeHead(reply.status, Object.fromEntries(reply.headers));
      res.end(Buffer.from(body));
    });
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((done) => server.close(() => done())),
  };
}
