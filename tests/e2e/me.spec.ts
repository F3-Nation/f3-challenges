import type { Page } from "@playwright/test";
import { hashSecret } from "@/app/lib/ids";
import { localToday } from "@/app/lib/dates";
import { shortDay } from "@/app/lib/log-lines";
import { LIST_SEEN } from "@/app/lib/privacy";
import { AWARDS, BEHIND, clearOfTurn, run, setZone } from "./db";
import { expect, signIn, test } from "./fixtures";

// Each test signs in as a new invented PAX, so their history is theirs alone.
test.use({ database: AWARDS });

/** A PAX with nothing logged and a personal link. Returns both. */
async function newPax() {
  const id = `e2e-me-${crypto.randomUUID()}`;
  const link = crypto.randomUUID();
  await run(AWARDS, "insert into pax (id, name, status) values ($1, $2, 'active')", [id, `Fake History ${id.slice(-12)}`]);
  await run(AWARDS, "insert into pax_token (id, pax_id, kind, token_hash, created_by) values ($1, $1, 'link', $2, 'e2e')", [
    id,
    hashSecret(link),
  ]);
  return { id, link };
}

/** A one-point Pre-party written straight into the ledger. Returns its id. */
async function entry(paxId: string, day: string, source: "pax" | "organizer" = "pax") {
  const id = `e2e-entry-${crypto.randomUUID()}`;
  await run(
    AWARDS,
    `insert into ledger_entry (id, season_id, pax_id, activity_id, rule_id, kind, source, activity_date, points, claim_key, actor, request_id)
     select $1, s.id, $2, a.id, r.id, 'credit', $3, $4::date, r.points, $1, 'e2e', $1
     from season s
     join activity a on a.season_id = s.id and a.slug = 'pre-party'
     join activity_rule r on r.activity_id = a.id`,
    [id, paxId, source, day],
  );
  return id;
}

const undoBy = (entryId: string, source: "pax" | "organizer") =>
  run(
    AWARDS,
    `insert into ledger_entry (id, season_id, pax_id, kind, source, activity_date, points, voids_id, actor, request_id)
     select 'e2e-void-' || id, season_id, pax_id, 'void', $2, activity_date, 0, id, 'e2e', 'e2e-void-' || id
     from ledger_entry where id = $1`,
    [entryId, source],
  );

const history = (page: Page) => page.getByRole("heading", { name: "Your history" });

test.beforeEach(async () => {
  await clearOfTurn();
  await setZone(AWARDS, BEHIND);
});

test("with nothing logged there is no row of zeros, and the last Undo keeps the focus and says what left", async ({ page }) => {
  const me = await newPax();
  await signIn(page, me.link);
  await page.goto("/me");
  const stats = page.getByRole("region", { name: "Season so far" });
  await expect(page.getByText(LIST_SEEN)).toBeVisible();
  await expect(page.getByText("Nothing logged yet.")).toBeVisible();
  await expect(stats).toHaveCount(0);

  const today = localToday(BEHIND);
  await entry(me.id, today);
  await page.reload();
  await expect(stats).toContainText("post");
  await page.getByRole("button", { name: /^Undo Pre-party/ }).click();
  await expect(page.getByRole("status").filter({ hasText: /^Undone: / })).toHaveText(`Undone: Pre-party, 30 min, ${shortDay(today)}.`);
  await expect(history(page)).toBeFocused();
  await expect(page.getByText("Nothing logged yet.")).toBeVisible();
  await expect(stats).toHaveCount(0);
});

test("an entry an organizer undid stays struck through, and one the PAX undid is gone", async ({ page }) => {
  const me = await newPax();
  const today = localToday(BEHIND);
  await undoBy(await entry(me.id, today), "organizer");
  await undoBy(await entry(me.id, today), "pax");
  await entry(me.id, today, "organizer");
  await signIn(page, me.link);
  await page.goto("/me");

  const rows = page.getByRole("listitem").filter({ hasText: "Pre-party" });
  await expect(rows).toHaveCount(2);
  const undone = rows.filter({ hasText: "Undone by an organizer" });
  await expect(undone).toHaveCount(1);
  await expect(undone.getByText("Pre-party")).toHaveCSS("text-decoration-line", "line-through");
  await expect(rows.filter({ hasText: "Logged by an organizer" })).toHaveCount(1);
  // Neither an organizer's entry nor an undone one can be undone here.
  await expect(rows.getByRole("button")).toHaveCount(0);
});
