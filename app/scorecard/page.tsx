import type { Metadata } from "next";
import { Medal } from "@phosphor-icons/react/dist/ssr";
import { and, asc, eq } from "drizzle-orm";
import { countText, lineHint, rulesOn, scorecardDay } from "@/app/lib/log-lines";
import { loadCopy } from "@/app/lib/load-copy";
import { localToday } from "@/app/lib/dates";
import { currentSeason } from "@/app/lib/season";
import { Nav } from "@/app/nav";
import { getDb } from "@/db/client";
import { activity, activityRule } from "@/db/schema";

export const metadata: Metadata = { title: "Scorecard | Iron Clad 2027" };
// Reads the database, so it must not be built ahead of time.
export const dynamic = "force-dynamic";

const TIER_COLORS: Record<string, string> = {
  Bronze: "text-accent-ink",
  Silver: "text-ink-muted",
  Gold: "text-gold",
};

export default async function Scorecard() {
  const db = getDb();
  const s = await currentSeason(db);
  if (!s)
    return (
      <main className="mx-auto max-w-md p-4 md:max-w-3xl md:px-8 lg:max-w-6xl">
        <Nav current="/scorecard" />
        <h1 className="text-2xl font-black">Scorecard</h1>
        <p className="mt-2">No challenge is open right now.</p>
      </main>
    );

  // Before the season opens, the rules of its first day, so early links see the full card.
  const day = scorecardDay(s, localToday(s.timezone));
  const [activities, rules, { scorecard: copy }] = await Promise.all([
    db
      .select()
      .from(activity)
      .where(and(eq(activity.seasonId, s.id), eq(activity.status, "published")))
      .orderBy(asc(activity.sort), asc(activity.name)),
    db
      .select({ r: activityRule })
      .from(activityRule)
      .innerJoin(activity, eq(activity.id, activityRule.activityId))
      .where(eq(activity.seasonId, s.id)),
    loadCopy(),
  ]);

  const inForce = rulesOn(rules.map((x) => x.r), day);
  const lines = activities.flatMap((a) => {
    const rule = inForce.get(a.id);
    return rule ? [{ a, rule }] : [];
  });
  const section = (name: "core" | "special") => lines.filter((l) => l.a.section === name);

  return (
    <main className="mx-auto max-w-md p-4 pb-12 md:max-w-3xl md:px-8 lg:max-w-6xl">
      <Nav current="/scorecard" />
      <h1 className="text-2xl font-black">{s.name} scorecard</h1>
      <p className="mt-1 text-ink-muted">{copy.intro}</p>

      <div className="lg:grid lg:grid-cols-2 lg:items-start lg:gap-8">
        {(["core", "special"] as const).map((name) => (
          <section key={name} className="mt-6">
            <h2 className="text-sm font-bold uppercase tracking-wide text-ink-muted">
              {name === "core" ? copy.core : copy.specials}
            </h2>
            <ul className="mt-2 space-y-2">
              {section(name).map(({ a, rule }) => (
                <li key={a.id} className="flex items-start gap-3 rounded-xl border border-line bg-raised p-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">{a.name}</p>
                    <p className="text-sm text-ink-muted">{countText({ ...rule, kind: a.kind, unit: a.unit })}</p>
                    {lineHint(a) && <p className="text-sm text-ink-muted">{lineHint(a)}</p>}
                  </div>
                  <p className="shrink-0 text-lg font-black">{rule.points}</p>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>

      <section className="mt-8 lg:max-w-3xl">
        <h2 className="text-sm font-bold uppercase tracking-wide text-ink-muted">{copy.podium}</h2>
        <ul className="mt-2 space-y-2 md:grid md:grid-cols-3 md:gap-3 md:space-y-0">
          {s.tiers.map((t) => (
            <li key={t.name} className="flex items-center gap-3 rounded-xl bg-sunken p-3">
              <Medal size={22} weight="fill" aria-hidden className={TIER_COLORS[t.name] ?? "text-ink-muted"} />
              <span className="font-semibold">{t.name}</span>
              <span className="ml-auto">{t.points} points</span>
            </li>
          ))}
        </ul>
        <p className="mt-4 text-sm leading-relaxed text-ink">
          PAX reaching a podium level can purchase an exclusive <strong>IRON CLAD F3MT shirt</strong> in their podium
          color.
        </p>
      </section>
    </main>
  );
}
