import { addDays, localToday } from "@/app/lib/dates";
import { addOrganizer, BEHIND, clearOfTurn, MAIN, run, setZone } from "./db";
import { expect, signIn, signInOrganizer, test } from "./fixtures";
import { said, sheet } from "./log-page";

/** The start of a day's name on the calendar, such as "4 January, ". */
const dayName = (day: string) =>
  `${Number(day.slice(8))} ${new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`))}, `;

test("an organizer sets a daily limit, and a PAX logs today, checks off past days and undoes one", async ({ page, browser, baseURL }, testInfo) => {
  // The two browsers share one database, so each makes its own challenge.
  const name = `Fake ${testInfo.project.name} daily merkins`;
  await clearOfTurn();
  await setZone(MAIN, BEHIND);
  const today = localToday(BEHIND);
  const start = addDays(today, -4);
  await page.context().setExtraHTTPHeaders({ "x-forwarded-for": `203.0.113.${testInfo.project.name === "chromium" ? 41 : 42}` });
  await addOrganizer(MAIN, "organizer@example.com");
  await signInOrganizer(page, "organizer@example.com");

  await page.goto("/organizer/specials/new");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("What PAX read").fill("100 every day. Extra does not carry over.");
  await page.getByRole("radio", { name: "Add up to a target" }).check();
  await page.getByLabel("Counted in (a word like miles or merkins)").fill("merkins");
  await page.getByLabel("Target in merkins, a whole number").fill("500");
  await page.getByLabel("Points when the target is reached").fill("10");
  await page.getByRole("radio", { name: "Live" }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("region", { name: "Live" }).getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.locator("[data-kind]")).toHaveAttribute("data-kind", "counter");
  await run(MAIN, "update activity set starts_on = $2, ends_on = $3 where name = $1", [name, start, today]);
  await page.reload();
  const limit = page.getByLabel("Most that counts each day (optional)");
  await limit.fill("99");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "5 days reach 495 at most, below the target." })).toBeVisible();
  await limit.fill("100");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await run(MAIN, "select daily_limit::int from activity where name = $1", [name]))[0]).toEqual({ daily_limit: 100 });

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, baseURL });
  const pax = await phone.newPage();
  await signIn(pax, process.env.E2E_TOKEN_MAIN);
  const box = pax.getByRole("region", { name });
  const dayButton = (day: string) => box.getByRole("button", { name: new RegExp(`^${dayName(day)}`) });
  await expect(box).toContainText("Today: 0 of 100 merkins");
  const finish = box.getByRole("button", { name: `Finish day for ${name}, today` });
  const ten = box.getByRole("button", { name: `+10, add 10 merkins to ${name}, today` });
  for (const target of [ten, finish, dayButton(start)]) {
    const size = (await target.boundingBox())!;
    expect(size.height).toBeGreaterThanOrEqual(44);
    expect(size.width).toBeGreaterThanOrEqual(34);
  }

  // Today, a set at a time.
  await ten.click();
  await expect(box).toContainText("Today: 10 of 100 merkins");
  await box.getByRole("button", { name: `Other amount for ${name}, today` }).click();
  await sheet(pax).getByLabel("Merkins to add").fill("50");
  await sheet(pax).getByRole("button", { name: /^Add merkins/ }).click();
  await expect(box).toContainText("Today: 60 of 100 merkins");
  await expect(dayButton(today)).toHaveAttribute("aria-pressed", "false");
  await finish.click();
  await expect(box).toContainText("Done for today");
  await expect(dayButton(today)).toHaveAttribute("aria-pressed", "true");

  // The four days before it, one tap after another without waiting.
  for (const back of [1, 2, 3, 4]) await dayButton(addDays(today, -back)).click();
  await expect(box).toContainText("500 of 500 merkins.");
  await expect(said(pax)).toContainText("10 points.");
  const rows = () => run(MAIN, "select l.activity_date::text as day, sum(l.quantity)::int as n from ledger_entry l join activity a on a.id = l.activity_id where a.name = $1 and l.kind = 'progress' and not exists (select 1 from ledger_entry v where v.voids_id = l.id) group by 1 order by 1", [name]);
  expect(await rows()).toEqual([-4, -3, -2, -1, 0].map((n) => ({ day: addDays(today, n), n: 100 })));

  // A second tap undoes that day, and the points go with it. It counts again on the next.
  await pax.waitForTimeout(1_100);
  await dayButton(start).click();
  await expect(dayButton(start)).toHaveAttribute("aria-pressed", "false");
  await expect(box).toContainText("400 of 500 merkins for 10 points.");
  expect(await rows()).toHaveLength(4);
  // Undo beside today takes only the last amount off, not the day.
  await pax.waitForTimeout(1_100);
  await box.getByRole("button", { name: /^Undo the last amount/ }).click();
  await expect(box).toContainText("Today: 60 of 100 merkins");
  await expect(dayButton(today)).toHaveAccessibleName(`${dayName(today)}60 of 100 merkins`);
  expect(await pax.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await pax.setViewportSize({ width: 320, height: 700 });
  expect(await pax.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect((await dayButton(start).boundingBox())!.width).toBeGreaterThanOrEqual(34);
  await phone.close();
  // The other specs count the page's days and buttons.
  await run(MAIN, "update activity set status = 'retired' where name = $1", [name]);
});

test("a tap on a day that does not save leaves it unchecked and says so", async ({ page }, testInfo) => {
  const id = `e2e-offline-${testInfo.project.name}`;
  const name = `Fake ${testInfo.project.name} offline daily`;
  await clearOfTurn();
  await setZone(MAIN, BEHIND);
  const today = localToday(BEHIND);
  await run(MAIN, "insert into activity (id, season_id, slug, name, hint, section, kind, unit, status, updated_by) select $1, season_id, $1, $2, '', 'special', 'counter', 'reps', 'draft', 'test' from activity limit 1 on conflict do nothing", [id, name]);
  await run(MAIN, "insert into activity_rule (id, activity_id, version, points, cap_period, target, effective_from, created_by) select $1 || '-v1', $1, 1, 10, 'season', 500, s.starts_on, 'test' from season s join activity a on a.season_id = s.id where a.id = $1 on conflict do nothing", [id]);
  await run(MAIN, "update activity set status = 'published', daily_limit = 100 where id = $1", [id]);
  try {
    await signIn(page, process.env.E2E_TOKEN_MAIN);
    const day = page.getByRole("region", { name }).getByRole("button", { name: new RegExp(`^${dayName(today)}`) });
    await expect(day).toHaveAttribute("aria-pressed", "false");
    await page.context().setOffline(true);
    await day.click();
    await expect(page.locator("[data-notice]")).toContainText("That did not save. Check your signal.");
    await expect(day).toHaveAttribute("aria-pressed", "false");
    await page.context().setOffline(false);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(day).toHaveAttribute("aria-pressed", "true");
  } finally {
    await run(MAIN, "update activity set status = 'retired' where id = $1", [id]);
  }
});
