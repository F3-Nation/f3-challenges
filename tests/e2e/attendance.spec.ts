import type { Page } from "@playwright/test";
import { addOrganizer, F3, run } from "./db";
import { expect, LONG_F3_NAME, signInOrganizer, test } from "./fixtures";

// This file's server has a made-up F3 key and reads a fake F3 Nation API on
// this machine (fixtures.ts), on its own database, so linking here touches no
// other test. The tests share one signed-in page and run in order: the server
// allows 3 sign-in codes a minute. Both browsers share the database, so it
// ends where it started.
test.use({ database: F3, fakeF3: true });
test.describe.configure({ mode: "serial" });

let page: Page;
const linkOf = async (paxId: string) =>
  (await run<{ id: number | null }>(F3, "select f3_user_id as id from pax where id = $1", [paxId]))[0].id;

test.beforeAll(async ({ browser, server }) => {
  await addOrganizer(F3, "organizer@example.com");
  page = await browser.newPage({ baseURL: server, viewport: { width: 390, height: 844 } });
  await signInOrganizer(page, "organizer@example.com");
  await page.goto("/organizer/attendance");
});

test.afterAll(async () => {
  await page.close();
  await run(F3, "update pax set f3_user_id = null");
  await run(F3, "delete from attendance_hold");
});

test("Find lists every unlinked F3 name, with 1 workout in the singular, and links nothing", async () => {
  await expect(page.getByText("No F3 Nation key is set yet.")).toHaveCount(0);
  await page.getByRole("button", { name: "Find F3 names" }).click();
  await expect(page.getByRole("status").filter({ hasText: "5 F3 names are not linked." })).toBeVisible();
  const found = page.getByRole("list", { name: "F3 names not linked" });
  await expect(found.getByRole("listitem")).toHaveCount(5);
  await expect(found.getByText("(F3 user 730005, 1 workout)")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Linked (0)" })).toBeVisible();
  expect(await linkOf("fake-pax-1")).toBeNull();
});

test("a long F3 name with no spaces wraps inside a phone screen, and its Link button stays a 44 px target", async () => {
  const longLink = page.getByRole("button", { name: `Link ${LONG_F3_NAME}` });
  await expect(longLink).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const box = (await longLink.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
});

test("an answer that lands while a name is being typed in another form does not take the focus", async () => {
  const name = page.getByRole("textbox", { name: `New PAX name for ${LONG_F3_NAME}` });
  const find = page.getByRole("button", { name: "Find F3 names" });
  let answer = () => {};
  const held = new Promise<void>((release) => (answer = release));
  await page.route("**/organizer/attendance", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  try {
    await find.click();
    await expect(page.getByRole("button", { name: "Saving" })).toBeVisible();
    await name.fill("Fake ");
    answer();
    await expect(find).toBeEnabled();
    // Effects run after the page is drawn.
    await page.evaluate(() => new Promise((drawn) => requestAnimationFrame(() => setTimeout(drawn, 50))));
    await page.keyboard.type("Typed");
    await expect(name).toHaveValue("Fake Typed");
  } finally {
    answer();
    await page.unroute("**/organizer/attendance");
  }
  // With nothing focused, the answer still gets it, for a screen reader.
  await name.blur();
  await find.click();
  await expect(page.getByText("5 F3 names are not linked.")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe("5 F3 names are not linked.");
});

test("Link runs the server action and stores the link, rather than reloading the page", async () => {
  const alpha = page.getByRole("list", { name: "F3 names not linked" }).getByRole("listitem").filter({ hasText: "Fake Alpha (F3 user 730001" });
  await expect(alpha.getByLabel("Roster name for Fake Alpha")).toHaveValue("fake-pax-1");
  await alpha.getByRole("button", { name: "Link Fake Alpha" }).click();
  await expect(alpha.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  await expect(page.getByRole("heading", { name: "Linked (1)" })).toBeVisible();
  await expect(page.getByRole("listitem").filter({ hasText: "F3 user 730001" }).filter({ hasNotText: "Roster name" })).toContainText("Fake Alpha");
  expect(await linkOf("fake-pax-1")).toBe(730001);
});

test("Unlink asks first, clears the link, and says so where the keyboard focus lands", async () => {
  const linked = page.getByRole("listitem").filter({ hasText: "F3 user 730001" }).filter({ hasNotText: "Roster name" });
  page.once("dialog", (d) => void d.accept());
  await linked.getByRole("button", { name: "Unlink Fake Alpha" }).click();
  const unlinked = page.getByRole("status").filter({ hasText: "Unlinked Fake Alpha." });
  await expect(unlinked).toBeVisible();
  await expect(unlinked).toBeFocused();
  await expect(page.getByRole("heading", { name: "Linked (0)" })).toBeVisible();
  await expect(page.getByText("No PAX is linked yet.")).toBeVisible();
  expect(await linkOf("fake-pax-1")).toBeNull();
});

test("Add puts someone new on the roster, linked, and the link shown stays after finding names again", async () => {
  await page.getByRole("button", { name: "Find F3 names" }).click();
  const found = page.getByRole("list", { name: "F3 names not linked" });
  // Fake Alpha is on the roster, so the page offers only to link.
  await expect(page.getByRole("button", { name: "Add Fake Alpha as a new PAX" })).toHaveCount(0);
  await run(F3, "update pax set name = 'Fake Moved Away' where name = 'Fake Echo'");
  try {
    await page.reload();
    await page.getByRole("button", { name: "Find F3 names" }).click();
    const add = found.getByRole("button", { name: "Add Fake Echo as a new PAX" });
    const name = found.getByRole("textbox", { name: "New PAX name for Fake Echo" });
    // A taken name can be corrected on the card.
    await name.fill("Fake Moved Away");
    await add.click();
    await expect(found.getByRole("alert")).toContainText("Another PAX already has that name");
    await name.fill("Fake Echo Two");
    await add.click();
    await expect(page.getByRole("heading", { name: "1 link to send" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy message for Fake Echo Two" })).toBeVisible();
    await page.getByRole("button", { name: "Find F3 names" }).click();
    await expect(add).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "1 link to send" })).toBeVisible();
  } finally {
    await run(F3, "delete from pax_token where pax_id in (select id from pax where f3_user_id = 730005)");
    await run(F3, "delete from pax where f3_user_id = 730005");
    await run(F3, "update pax set name = 'Fake Echo' where name = 'Fake Moved Away'");
  }
});

test("held removals are listed by AO and day, and Accept stores the acceptance once", async () => {
  const [fingerprint, old] = ["0".repeat(64), "1".repeat(64)];
  const hold = (id: string, day: string, rows: number) =>
    run(F3, "insert into attendance_hold (fingerprint, rows, workouts) values ($1, $2, $3)", [id, rows, JSON.stringify([{ aoName: "Fake AO North", day, rows }])]);
  await hold(fingerprint, "2033-02-10", 12);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Removals waiting" })).toBeVisible();
  await expect(page.getByText("Fake AO North, Thu, Feb 10: 12 rows")).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Accept these removals" }).click();
  const accepted = page.getByRole("status").filter({ hasText: "Accepted. The next run removes exactly these rows, once." });
  await expect(accepted).toBeVisible();
  await expect(accepted).toBeFocused();
  await expect(page.getByRole("button", { name: "Accept these removals" })).toHaveCount(0);
  const held = await run<{ fingerprint: string; by: string | null; accepted: boolean }>(
    F3,
    "select fingerprint, accepted_by as by, accepted_at is not null as accepted from attendance_hold",
  );
  expect(held).toEqual([{ fingerprint, by: "org:e2e-organizer", accepted: true }]);

  // A second list, from days the nightly run no longer reads, is accepted on its own.
  await hold(old, "2020-01-03", 11);
  await page.reload();
  await expect(page.getByText("Fake AO North, Fri, Jan 3: 11 rows")).toBeVisible();
  await expect(page.getByText(/^If they are right, accept them\. These days are too old for the nightly run, so Credit back then removes/)).toBeVisible();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Accept these removals" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Accepted. Credit back removes exactly these rows, once." })).toBeFocused();
  await expect(accepted).toBeVisible();
});

test("Run it now reads F3 Nation and says what it found, and writes no points", async () => {
  const ledger = () => run<{ n: number }>(F3, "select count(*)::int as n from ledger_entry");
  const before = await ledger();
  const runNow = page.getByRole("button", { name: "Run it now" });
  await expect(runNow).toBeDisabled();
  await expect(runNow).toHaveAccessibleDescription("The sync is off.");
  await run(F3, "update season set autopilot = 'shadow', autopilot_since = now()");
  try {
    await page.reload();
    await runNow.click();
    await expect(page.getByRole("status").filter({ hasText: /^Done\. \d+ workouts?, \d+ new rows?\.$/ })).toBeVisible();
    await expect(page.getByText(/^Last run: .+Shadow: \d+ workouts?/)).toBeVisible();
    expect(await ledger()).toEqual(before);
  } finally {
    await run(F3, "update season set autopilot = 'off'");
    await run(F3, "delete from event_attendance");
    await run(F3, "delete from heartbeat where job like 'attendance%'");
  }
});

test("a preview refused for its removals shows the list without a reload, and Accept lets it through", async () => {
  const crowd = "select 'e2e-crowd-' || i from generate_series(1, 11) i";
  await run(F3, "insert into pax (id, name, status) select 'e2e-crowd-' || i, 'Fake Crowd ' || i, 'active' from generate_series(1, 11) i");
  // A workout on the season's first day that is no longer on F3 Nation.
  await run(F3, "insert into event_attendance (event_instance_id, pax_id, ao_id, event_date, role) select 555001, 'e2e-crowd-' || i, 'fake-ao-1', s.starts_on, 'pax' from generate_series(1, 11) i, season s");
  await run(F3, "delete from attendance_hold");
  await run(F3, "update season set autopilot = 'shadow', autopilot_since = now()");
  try {
    await page.reload();
    const waiting = page.getByRole("heading", { name: "Removals waiting" });
    await expect(waiting).toHaveCount(0);
    await page.getByRole("button", { name: "Preview credits" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "11 attendance rows would be removed in one run" })).toBeVisible();
    await expect(waiting).toBeVisible();
    page.once("dialog", (d) => void d.accept());
    await page.getByRole("button", { name: "Accept these removals" }).click();
    await expect(page.getByRole("status").filter({ hasText: "removes exactly these rows, once." })).toBeVisible();
    await page.getByRole("button", { name: "Preview credits" }).click();
    await expect(page.getByText("It would add nothing.")).toBeVisible();
  } finally {
    await run(F3, "update season set autopilot = 'off'");
    await run(F3, "delete from attendance_hold");
    await run(F3, `delete from event_attendance where pax_id in (${crowd})`);
    await run(F3, `delete from pax where id in (${crowd})`);
  }
});

test("Preview changes no points, On opens after 7 days in Shadow, and Credit back adds each point once", async () => {
  const paxId = "e2e-backblast";
  const ledger = async () =>
    (await run<{ n: number; points: number }>(F3, "select count(*)::int as n, coalesce(sum(points), 0)::int as points from ledger_entry where pax_id = $1", [paxId]))[0];
  const before = await ledger();
  const save = async (mode: string, question?: RegExp) => {
    await page.getByLabel("Mode", { exact: true }).selectOption(mode);
    if (question)
      page.once("dialog", (d) => {
        expect(d.message()).toMatch(question);
        void d.accept();
      });
    await page.getByRole("button", { name: "Save mode" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  };
  const preview = page.getByRole("button", { name: "Preview credits" });
  const creditBack = page.getByRole("button", { name: /^Credit back to / });
  const on = page.getByRole("option", { name: "On: credit posts and Qs" });
  const runNow = page.getByRole("button", { name: "Run it now" });

  // Fake Alpha's F3 user was a Q at North and a PAX at South, two days ago.
  await run(F3, "insert into pax (id, name, status, f3_user_id) values ($1, 'Fake Backblast', 'active', 730001) on conflict (id) do update set f3_user_id = 730001, status = 'active'", [paxId]);
  await run(F3, "update ao set f3_org_id = case id when 'fake-ao-1' then 910001 else 910002 end where id in ('fake-ao-1', 'fake-ao-2')");
  await run(F3, "update season set autopilot = 'shadow', autopilot_since = now()");
  const [{ ends }] = await run<{ ends: string }>(F3, "select ends_on::text as ends from season");
  try {
    await page.reload();
    await expect(on).toBeDisabled();
    await expect(page.getByText(/^On opens .+, after 7 days in Shadow\.$/)).toBeVisible();

    await run(F3, "update season set autopilot_since = now() - interval '8 days'");
    await runNow.click();
    await expect(page.getByRole("status").filter({ hasText: /^Done\. .+ new rows\.$/ })).toBeVisible();
    await expect(page.getByText("On needs a good run on 5 different days in Shadow. So far: 1.")).toBeVisible();
    await expect(on).toBeDisabled();
    await run(F3, "insert into heartbeat (job) select 'attendance-day:' || (current_date - n) from generate_series(2, 5) n");
    await page.reload();
    await preview.click();
    const said = page.getByText("It would add 3 credits for 1 PAX: 2 posts and 1 Q, 4 points.");
    await expect(said).toBeVisible();
    await expect(page.getByText("Nothing was changed. Set the mode to On to credit these.")).toBeVisible();
    await expect(creditBack).toHaveCount(0);
    expect(await ledger()).toEqual(before);

    await save("on", /^Turn On\?/);
    await expect(page.getByText("Crediting posts from backblasts is on.")).toBeVisible();
    await preview.click();
    await expect(said).toBeVisible();
    await creditBack.click();
    await expect(page.getByRole("status").filter({ hasText: "Added 3 credits for 1 PAX." })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toBe("Added 3 credits for 1 PAX.");
    expect((await ledger()).points).toBe(before.points + 4);
    await preview.click();
    await expect(page.getByText("It would add nothing.")).toBeVisible();

    await page.goto(`/organizer/pax/${paxId}`);
    await expect(page.getByRole("listitem").filter({ hasText: "By the backblast sync" }).first()).toBeVisible();
    await page.goto("/organizer/attendance");

    // The name comes off the backblast: the next run takes all three back.
    await run(F3, "update pax set f3_user_id = null where id = $1", [paxId]);
    await run(F3, "update event_attendance set removed_at = now() where pax_id = $1", [paxId]);
    await runNow.click();
    await expect(page.getByRole("status").filter({ hasText: "Credits: 0 added, 3 taken back." })).toBeVisible();
    expect((await ledger()).points).toBe(0);

    // Two weeks from the end a stop can be undone. In the grace days it cannot, and the page says so.
    const final = page.getByText(/^If you stop now, On cannot open again this season\./);
    await run(F3, "update season set ends_on = current_date + 14");
    await page.reload();
    await expect(page.getByText("Crediting posts from backblasts is on.")).toBeVisible();
    await expect(final).toHaveCount(0);
    await run(F3, "update season set ends_on = current_date - 2");
    await page.reload();
    await expect(final).toBeVisible();
    await save("off", /^Stop crediting\? .+ On cannot open again this season/);
    await expect(preview).toHaveCount(0);
  } finally {
    await run(F3, "update season set autopilot = 'off', ends_on = $1", [ends]);
    await run(F3, "delete from event_attendance");
    await run(F3, "delete from heartbeat where job like 'attendance%'");
    await run(F3, "update ao set f3_org_id = null where id in ('fake-ao-1', 'fake-ao-2')");
    await run(F3, "update pax set f3_user_id = null, status = 'hidden' where id = $1", [paxId]);
  }
});
