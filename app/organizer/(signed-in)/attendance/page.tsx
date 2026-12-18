import { and, asc, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Metadata } from "next";
import { compare, syncRange, syncStatus } from "@/app/lib/attendance";
import { requireOrganizer } from "@/app/lib/auth";
import { localToday } from "@/app/lib/dates";
import { shortDay } from "@/app/lib/log-lines";
import { organizerSeason } from "@/app/lib/organizer-view";
import { getDb } from "@/db/client";
import { pax } from "@/db/schema";
import { KeyTestForm, LinkFinder, ModeForm, Unlink } from "./attendance-forms";

export const metadata: Metadata = {
  title: "Attendance | Iron Clad 2027",
  robots: { index: false, follow: false },
};

export default async function Attendance() {
  await requireOrganizer();
  const db = getDb();
  const s = await organizerSeason(db);
  const hasKey = Boolean(process.env.F3_NATION_API_KEY?.trim());
  const byName = asc(sql`lower(${pax.name})`);
  const linked = await db
    .select({ id: pax.id, name: pax.name, f3UserId: pax.f3UserId })
    .from(pax)
    .where(isNotNull(pax.f3UserId))
    .orderBy(byName);
  const roster = await db
    .select({ id: pax.id, name: pax.name })
    .from(pax)
    .where(and(isNull(pax.f3UserId), ne(pax.status, "hidden")))
    .orderBy(byName);

  if (!s) {
    return (
      <main>
        <h1 className="text-2xl font-black">Attendance</h1>
        <p className="mt-1 text-slate-700">No season is loaded.</p>
      </main>
    );
  }

  const status = await syncStatus(db, s.autopilot);
  const today = localToday(s.timezone);
  const window = syncRange(today);
  const range = { from: window.from > s.startsOn ? window.from : s.startsOn, to: window.to };
  const shown = range.from <= range.to ? await compare(db, s.id, range) : null;

  return (
    <main className="space-y-8">
      <section>
        <h1 className="text-2xl font-black">Attendance</h1>
        <p className="mt-1 text-slate-700">
          Once a day, about 8 pm Central, the app reads the last 14 days of backblasts from F3 Nation. In shadow mode it
          only records who was at each workout, for linked PAX. No points change.
        </p>
        {!hasKey && (
          <p className="mt-2 rounded-lg bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-950">
            No F3 Nation key is set yet. The sync, the key test and Find F3 names wait for it.
          </p>
        )}
        {status.detail && <p className="mt-2 text-sm text-slate-700">Last run: {status.detail}</p>}
      </section>

      <section>
        <h2 className="text-lg font-bold">Mode for {s.name}</h2>
        {s.autopilot === "on" ? (
          <p className="mt-1">Crediting posts from backblasts is on.</p>
        ) : (
          <div className="mt-2">
            <ModeForm seasonId={s.id} mode={s.autopilot} />
          </div>
        )}
      </section>

      <section>
        <h2 className="text-lg font-bold">Key test</h2>
        <p className="mb-2 mt-1 text-sm text-slate-700">
          Reads the last 30 days from F3 Nation on the server and shows totals only. The key never leaves the server.
        </p>
        <KeyTestForm />
      </section>

      <section>
        <h2 className="text-lg font-bold">Link PAX</h2>
        <p className="mb-2 mt-1 text-sm text-slate-700">
          Lists F3 names at the last 14 days of workouts that no PAX is linked to. Pick the roster name for each one you
          are sure of, then press Link. Names that are not linked are not saved.
        </p>
        <LinkFinder roster={roster} />
        <h3 className="mt-6 font-bold">Linked ({linked.length})</h3>
        <ul className="mt-2 divide-y divide-slate-300 rounded-xl border border-slate-300 bg-white">
          {linked.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{p.name}</span>
                <span className="block text-sm text-slate-700">F3 user {p.f3UserId}</span>
              </span>
              <Unlink paxId={p.id} name={p.name} />
            </li>
          ))}
          {linked.length === 0 && <li className="p-3">No PAX is linked yet.</li>}
        </ul>
      </section>

      <section>
        <h2 className="text-lg font-bold">Compared with self-logged posts</h2>
        {shown ? (
          <>
            <p className="mt-1 text-sm text-slate-700">
              Linked PAX, {shortDay(range.from)} to {shortDay(range.to)}. A match is the same PAX, AO and day.
            </p>
            <dl className="mt-2 divide-y divide-slate-300 rounded-xl border border-slate-300 bg-white">
              {[
                ["Self-logged posts with a matching attendance row", shown.matched],
                ["Self-logged posts without one", shown.unmatched],
                ["Attendance rows with no self-logged post", shown.rowsOnly],
              ].map(([label, n]) => (
                <div key={label} className="flex items-center gap-3 px-3 py-2">
                  <dt className="min-w-0 flex-1 text-sm">{label}</dt>
                  <dd className="font-bold">{n}</dd>
                </div>
              ))}
            </dl>
          </>
        ) : (
          <p className="mt-1">The season has not started, so there is nothing to compare yet.</p>
        )}
      </section>
    </main>
  );
}
