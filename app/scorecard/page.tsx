import type { Metadata } from "next";
import { Medal } from "@phosphor-icons/react/dist/ssr";
import { and, asc, eq, ne } from "drizzle-orm";
import { capText } from "@/app/lib/log-lines";
import { editableWindow, localToday } from "@/app/lib/dates";
import { currentSeason } from "@/app/lib/season";
import { Nav } from "@/app/nav";
import { getDb } from "@/db/client";
import { activity, activityRule } from "@/db/schema";

export const metadata: Metadata = { title: "Scorecard | Iron Clad 2027" };
// Reads the database, so it must not be built ahead of time.
export const dynamic = "force-dynamic";

const TIER_COLORS: Record<string, string> = {
  Bronze: "text-orange-700",
  Silver: "text-slate-600",
  Gold: "text-yellow-600",
};

export default async function Scorecard() {
  const db = getDb();
  const s = await currentSeason(db);
  if (!s)
    return (
      <main className="mx-auto max-w-md p-4">
        <Nav current="/scorecard" />
        <h1 className="text-2xl font-black">Scorecard</h1>
        <p className="mt-2">No challenge is open right now.</p>
      </main>
    );

  const today = localToday(s.timezone);
  const day = editableWindow(s, today).to;
  const [activities, rules] = await Promise.all([
    db
      .select()
      .from(activity)
      .where(and(eq(activity.seasonId, s.id), eq(activity.status, "published"), ne(activity.kind, "counter")))
      .orderBy(asc(activity.sort), asc(activity.name)),
    db
      .select({ r: activityRule })
      .from(activityRule)
      .innerJoin(activity, eq(activity.id, activityRule.activityId))
      .where(eq(activity.seasonId, s.id)),
  ]);

  const lines = activities.flatMap((a) => {
    const rule = rules
      .map((x) => x.r)
      .filter((r) => r.activityId === a.id)
      .sort((x, y) => y.effectiveFrom.localeCompare(x.effectiveFrom) || y.version - x.version)
      .find((r) => r.effectiveFrom <= day);
    return rule ? [{ a, rule }] : [];
  });
  const section = (name: "core" | "special") => lines.filter((l) => l.a.section === name);

  return (
    <main className="mx-auto max-w-md p-4 pb-12">
      <Nav current="/scorecard" />
      <h1 className="text-2xl font-black">{s.name} scorecard</h1>
      <p className="mt-1 text-slate-700">Points for each line. Your own totals are on your page.</p>

      {(["core", "special"] as const).map((name) => (
        <section key={name} className="mt-6">
          <h2 className="text-sm font-bold uppercase tracking-wide text-slate-700">
            {name === "core" ? "Every day lines" : "Specials"}
          </h2>
          <ul className="mt-2 space-y-2">
            {section(name).map(({ a, rule }) => (
              <li key={a.id} className="flex items-start gap-3 rounded-xl border border-slate-300 bg-white p-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{a.name}</p>
                  <p className="text-sm text-slate-700">
                    {capText(rule)}
                    {a.kind === "award" ? " · organizers award this" : ""}
                  </p>
                  {a.hint && <p className="text-sm text-slate-700">{a.hint}</p>}
                </div>
                <p className="shrink-0 text-lg font-black">{rule.points}</p>
              </li>
            ))}
          </ul>
        </section>
      ))}

      <section className="mt-8">
        <h2 className="text-sm font-bold uppercase tracking-wide text-slate-700">Podium levels</h2>
        <ul className="mt-2 space-y-2">
          {s.tiers.map((t) => (
            <li key={t.name} className="flex items-center gap-3 rounded-xl bg-slate-100 p-3">
              <Medal size={22} weight="fill" aria-hidden className={TIER_COLORS[t.name] ?? "text-slate-600"} />
              <span className="font-semibold">{t.name}</span>
              <span className="ml-auto">{t.points} points</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-sm leading-relaxed text-slate-800">
          PAX reaching a podium level can purchase an exclusive <strong>IRON CLAD F3MT shirt</strong> in their podium
          color.
        </p>
      </section>
    </main>
  );
}
