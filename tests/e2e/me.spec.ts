import type { Page } from "@playwright/test";
import { hashSecret } from "@/app/lib/ids";
import { addDays, localToday } from "@/app/lib/dates";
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

/** A one-point entry written straight into the ledger, a Pre-party unless an AO makes it a post. Returns its id. */
async function entry(paxId: string, day: string, source: "pax" | "organizer" = "pax", { note, aoId }: { note?: string; aoId?: string } = {}) {
  const id = `e2e-entry-${crypto.randomUUID()}`;
  await run(
    AWARDS,
    `insert into ledger_entry (id, season_id, pax_id, activity_id, rule_id, ao_id, kind, source, activity_date, points, claim_key, note, actor, request_id)
     select $1, s.id, $2, a.id, r.id, $5, 'credit', $3, $4::date, r.points, $1, $6, 'e2e', $1
     from season s
     join activity a on a.season_id = s.id and a.slug = $7
     join activity_rule r on r.activity_id = a.id`,
    [id, paxId, source, day, aoId ?? null, note ?? null, aoId ? "post" : "pre-party"],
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

test("a repeat tap on Undo leaves the next entry alone, and each undo says which one left", async ({ page }) => {
  const me = await newPax();
  const today = localToday(BEHIND);
  for (const note of ["Fake One", "Fake Two", "Fake Three"]) await entry(me.id, today, "pax", { note });
  await signIn(page, me.link);
  await page.goto("/me");
  const undo = page.getByRole("button", { name: /^Undo Pre-party/ });
  const notice = page.getByRole("status").filter({ hasText: /^Undone: / });
  const first = (await undo.first().getAttribute("aria-label"))!;
  const at = (await undo.first().boundingBox())!;
  const tap = () => page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
  await tap();
  // The list has moved up by the time it says so.
  await expect(notice).toBeVisible();
  await expect(undo).toHaveCount(2);
  await tap();
  await page.waitForTimeout(1_100);
  await expect(undo).toHaveCount(2);
  const note = /Fake (One|Two|Three)/;
  await expect(notice).toContainText(`. Note: ${note.exec(first)![0]}.`);

  const second = (await undo.first().getAttribute("aria-label"))!;
  await undo.first().click();
  await expect(undo).toHaveCount(1);
  await expect(notice).toContainText(`. Note: ${note.exec(second)![0]}.`);
});

test("an Undo that did not save keeps the focus, for another try", async ({ page, context }) => {
  const me = await newPax();
  await entry(me.id, localToday(BEHIND));
  await signIn(page, me.link);
  await page.goto("/me");
  const undo = page.getByRole("button", { name: /^Undo Pre-party/ });
  await undo.focus();
  await context.setOffline(true);
  await page.keyboard.press("Enter");
  await expect(page.getByText(/^That did not save/)).toBeVisible();
  await expect(undo).toBeFocused();
  await context.setOffline(false);
  await page.keyboard.press("Enter");
  await expect(undo).toHaveCount(0);
});

/** Makes these the Gauntlet's AOs, in a locked month too, which the app itself never rewrites. Returns the way back. */
async function gauntletOf(ids: string[]) {
  const months = await run<{ month: string; ao_ids: string[] }>(AWARDS, "select month, ao_ids from gauntlet_month");
  const ticked = (await run<{ id: string }>(AWARDS, "select id from ao where in_gauntlet")).map((a) => a.id);
  const set = async (now: string[], listOf: (was: string[]) => string[]) => {
    await run(AWARDS, "update ao set in_gauntlet = (id = any($1))", [now]);
    await run(AWARDS, "alter table gauntlet_month disable trigger user");
    for (const m of months) await run(AWARDS, "update gauntlet_month set ao_ids = $2 where month = $1", [m.month, listOf(m.ao_ids)]);
    await run(AWARDS, "alter table gauntlet_month enable trigger user");
  };
  await set(ids, () => ids);
  return () => set(ticked, (was) => was);
}

test("the AO list says what is left for the Gauntlet, and days past the fourth fold away", async ({ page }) => {
  const aos = ["e2e-me-a", "e2e-me-b", "e2e-me-c"];
  for (const id of aos) await run(AWARDS, "insert into ao (id, name) values ($1, $2) on conflict do nothing", [id, `Fake Me AO ${id.at(-1)!.toUpperCase()}`]);
  const me = await newPax();
  const today = localToday(BEHIND);
  await entry(me.id, today, "pax", { aoId: aos[1] });
  for (const back of [1, 2, 3, 4, 5]) await entry(me.id, addDays(today, -back));
  await signIn(page, me.link);
  const restore = await gauntletOf(aos);
  try {
    await page.goto("/me");
    const fold = page.locator("details").filter({ hasText: "AOs you have posted at" });
    await expect(fold.locator("summary")).toContainText("1 AO, 2 to go for the season Gauntlet");
    await fold.locator("summary").click();
    await expect(fold.getByRole("listitem")).toHaveText([/Fake Me AO B.*posted/, /Fake Me AO A.*To go/, /Fake Me AO C.*To go/]);

    const oldest = page.getByRole("heading", { name: shortDay(addDays(today, -5)) });
    await expect(oldest).toBeHidden();
    await page.getByText("Show 2 earlier days").click();
    await expect(oldest).toBeVisible();
  } finally {
    await restore();
  }
});

test("the goal and the reminder go once the season's last day has passed", async ({ page }) => {
  const me = await newPax();
  await signIn(page, me.link);
  await page.goto("/me");
  const goal = page.getByRole("region", { name: "Your goal" });
  const reminder = page.getByText("Add a daily reminder to your calendar");
  await expect(goal).toBeVisible();
  await expect(reminder).toBeVisible();
  const calendars = page.getByRole("link", { name: /^(Google Calendar|Apple or other calendar)$/ });
  await expect(calendars).toHaveCount(2);
  const [was] = await run<{ ends_on: string }>(AWARDS, "select ends_on::text from season");
  try {
    await run(AWARDS, "update season set ends_on = $1", [addDays(localToday(BEHIND), -1)]);
    await page.reload();
    await expect(history(page)).toBeVisible();
    await expect(goal).toHaveCount(0);
    await expect(reminder).toHaveCount(0);
    await expect(calendars).toHaveCount(0);
  } finally {
    await run(AWARDS, "update season set ends_on = $1", [was.ends_on]);
  }
});
