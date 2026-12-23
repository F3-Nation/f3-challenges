import type { Page } from "@playwright/test";
import { addDays, localToday, weekStart } from "@/app/lib/dates";
import { AWARDS, BEHIND, clearOfTurn, run, setZone } from "./db";
import { expect, signIn, test } from "./fixtures";
import { openFold } from "./log-page";

// Its own database, so the posts here change no other test. Both browsers run
// it on the same database, so it starts by undoing the fake PAX's live credits.
test.use({ database: AWARDS });

const PAX = "fake-pax-1";
const AOS = Array.from({ length: 11 }, (_, i) => (i < 3 ? `fake-ao-${i + 1}` : `e2e-award-ao-${i + 1}`));

/** Voids every live credit of the fake PAX, so each test starts from nothing. */
const clearPax = () =>
  run(
    AWARDS,
    `insert into ledger_entry (id, season_id, pax_id, kind, source, activity_date, points, voids_id, actor, request_id)
     select 'e2e-void-' || e.id, e.season_id, e.pax_id, 'void', 'organizer', e.activity_date, 0, e.id, 'org:e2e', 'e2e-void-' || e.id
     from ledger_entry e
     where e.pax_id = $1 and e.kind = 'credit' and not exists (select 1 from ledger_entry v where v.voids_id = e.id)`,
    [PAX],
  );

/** An award given by hand, written straight into the ledger. */
const award = (slug: string, day: string) =>
  run(
    AWARDS,
    `insert into ledger_entry (id, season_id, pax_id, activity_id, rule_id, kind, source, activity_date, points, claim_key, actor, request_id)
     select $1, s.id, $2, s.id || '-' || $3, r.id, 'credit', 'organizer', $4::date, r.points, $1, 'org:e2e', $1
     from season s join activity_rule r on r.activity_id = s.id || '-' || $3`,
    [`e2e-award-${crypto.randomUUID()}`, PAX, slug, day],
  );

/** A post written straight into the ledger, as an organizer's log would, on any day of the season. */
const post = (day: string, aoId: string) =>
  run(
    AWARDS,
    `insert into ledger_entry (id, season_id, pax_id, activity_id, rule_id, ao_id, kind, source, activity_date, points, claim_key, actor, request_id)
     select $1, s.id, $2, s.id || '-post', r.id, $3, 'credit', 'organizer', $4::date, 1,
            $2 || '|' || s.id || '-post|' || $3 || '|' || $4 || '|0', 'org:e2e', $1
     from season s join activity_rule r on r.activity_id = s.id || '-post'`,
    [`e2e-post-${crypto.randomUUID()}`, PAX, aoId, day],
  );

// The same two lines show under Season goals on /log and, until Me is rebuilt, on /me.
const places = (page: Page) => [
  async () => {
    await page.goto("/log");
    await openFold(page, "Season goals");
    await expect(page.getByText("The Gauntlet and 6 Pack are worked out from your posts.")).toBeVisible();
    return page.locator("main section").filter({ has: page.getByRole("button", { name: /^Season goals/ }) });
  },
  async () => {
    await page.goto("/me");
    return page.getByRole("region", { name: "Awards on the way" });
  },
];

test("/log and /me show 4 of 6 days this week and 7 of 11 AOs this month", async ({ page }) => {
  await clearOfTurn();
  await setZone(AWARDS, BEHIND);
  const today = localToday(BEHIND);

  await clearPax();
  for (const [i, id] of AOS.entries())
    await run(AWARDS, "insert into ao (id, name) values ($1, $2) on conflict do nothing", [id, `Fake Award AO ${i + 1}`]);
  await run(AWARDS, "update ao set in_gauntlet = (id = any($1))", [AOS]);

  // Four of Monday to Saturday this week, today among them unless it is Sunday,
  // all at the first AO. Seven AOs today: today is always this month, and it
  // is either one of the four days or a Sunday, so neither count moves the other.
  const monday = weekStart(today);
  const week = Array.from({ length: 6 }, (_, i) => addDays(monday, i));
  const days = [...(week.includes(today) ? [today] : []), ...week.filter((d) => d !== today)].slice(0, 4);
  for (const day of days) await post(day, AOS[0]);
  for (const aoId of AOS.slice(1, 7)) await post(today, aoId);
  if (!week.includes(today)) await post(today, AOS[0]);

  await signIn(page, process.env.E2E_TOKEN_AWARDS);
  for (const open of places(page)) {
    const box = await open();
    // On a Sunday the line says how the week that just ended went.
    await expect(box).toContainText(
      week.includes(today)
        ? "6 Pack: 4 of 6 days logged this week, Monday to Saturday"
        : "6 Pack: the week ended Saturday with 4 of 6 days. A new week starts tomorrow.",
    );
    // On a month's 1st the list can still change, so the line says "so far".
    await expect(box).toContainText(today.endsWith("-01") ? "Gauntlet: 7 of 11 AOs so far." : "Gauntlet: 7 of 11 AOs this month");
  }
});

test("/log and /me say when the season's 6 Packs and its Gauntlet are used up", async ({ page }) => {
  await clearOfTurn();
  await setZone(AWARDS, BEHIND);
  const today = localToday(BEHIND);
  await clearPax();
  await award("six-pack", today);
  await award("six-pack", today);
  await award("gauntlet", today);

  await signIn(page, process.env.E2E_TOKEN_AWARDS);
  for (const open of places(page)) {
    const box = await open();
    await expect(box).toContainText("6 Pack: both earned this season.");
    await expect(box).toContainText("Gauntlet: earned this season.");
  }
});
