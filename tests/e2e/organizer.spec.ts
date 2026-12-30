import { CENTRAL, localToday } from "@/app/lib/dates";
import { addOrganizer, clearLists, MAIN, plantLists, run, setZone } from "./db";
import { expect, expectRingClearsLabel, signInOrganizer, test } from "./fixtures";

// One test, so each browser asks for one sign-in code: the server allows 3 a minute.
test("organizer forms keep what was typed when a save is refused, a correction can take points away, and the attendance sync switches to shadow", async ({ page }) => {
  await addOrganizer(MAIN, "organizer@example.com");
  await signInOrganizer(page, "organizer@example.com");
  const alert = (text: string) => page.getByRole("alert").filter({ hasText: text });

  // Organizers open on Home, with the four tabs.
  const menu = page.getByRole("navigation", { name: "Organizer" });
  const tab = (name: string) => menu.getByRole("link", { name, exact: true });
  await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
  await expect(tab("Home")).toHaveAttribute("aria-current", "page");
  await expect(page.getByText(/^\d+ of \d+ PAX have logged this season\.$/)).toBeVisible();
  for (const name of ["Home", "PAX", "Specials", "More"]) expect((await tab(name).boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // Home's buttons and each notice land where they say.
  await page.getByRole("link", { name: "New special" }).click();
  await expect(page.getByRole("heading", { name: "New special" })).toBeVisible();
  await tab("Home").click();
  const notice = page.getByRole("link", { name: /have not signed in yet|has not signed in yet/ });
  await notice.click();
  await expect(page.getByRole("heading", { level: 1, name: "Not signed in yet" })).toBeVisible();
  await expect(page).toHaveURL(/\/organizer\/pax\?show=signed-out$/);
  await expect(tab("PAX")).toHaveAttribute("aria-current", "page");

  // Search narrows as you type, in any letter case. An unknown filter shows everyone.
  await page.goto("/organizer/pax?show=nonsense");
  await expect(page.getByRole("heading", { level: 1, name: "PAX" })).toBeVisible();
  const rows = page.getByRole("main").locator("ul li:visible");
  const everyone = await rows.count();
  expect(everyone).toBeGreaterThan(1);
  await expectRingClearsLabel(page.getByLabel("Find a PAX"));
  await page.getByLabel("Find a PAX").fill("fAKE bRAVO");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Fake Bravo");
  await page.getByLabel("Find a PAX").fill("Nobody at all");
  await expect(page.getByText("No PAX by that name.")).toBeVisible();
  await page.getByLabel("Find a PAX").fill("");
  await expect(rows).toHaveCount(everyone);

  // Each filter is a link with its count, and has its own heading. The search box starts empty.
  await plantLists(MAIN);
  await page.reload();
  const show = page.getByRole("navigation", { name: "Show" });
  for (const [link, heading, path, first] of [
    ["Quiet", "Nothing logged for 10 days", "?show=quiet", [/Fake Quiet Zeke\s*12 days/, /Fake Quiet Abel\s*11 days/]],
    ["Waiting", "Waiting for approval", "?show=waiting", [/Fake Waiting.*, waiting/]],
    ["Hidden", "Hidden", "?show=hidden", [/Fake Hidden.*, hidden/]],
    ["Not signed in", "Not signed in yet", "?show=signed-out", [/New link/]],
  ] as const) {
    await page.getByLabel("Find a PAX").fill("Fake");
    const chip = show.getByRole("link", { name: new RegExp(`^${link} \\(\\d+\\)$`) });
    const count = Number(/\((\d+)\)/.exec((await chip.textContent())!)![1]);
    await chip.click();
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    expect(page.url()).toContain(path);
    await expect(page.getByLabel("Find a PAX")).toHaveValue("");
    await expect(rows).toHaveCount(count);
    for (const [i, text] of first.entries()) await expect(rows.nth(i)).toContainText(text);
  }
  await clearLists(MAIN);

  // A new link made from the list stays on screen while the search hides its row.
  const made = page.getByRole("button", { name: "New link for Fake Lima" });
  page.once("dialog", (d) => void d.accept());
  await made.click();
  const shownOnce = page.getByText("This link shows once. Copy it now.");
  await expect(shownOnce).toBeVisible();
  await page.getByLabel("Find a PAX").fill("Fake Bravo");
  await expect(shownOnce).toBeHidden();
  await page.getByLabel("Find a PAX").fill("");
  await expect(shownOnce).toBeVisible();

  // A PAX's page goes back to the list.
  await page.goto("/organizer/pax/fake-pax-2");
  await page.getByRole("main").getByRole("link", { name: "PAX" }).click();
  await page.waitForURL("**/organizer/pax");
  await page.getByRole("link", { name: "Add PAX" }).click();
  await page.waitForURL("**/organizer/pax/new");

  // A refused paste keeps every name, and says which line is too long.
  const names = page.getByLabel("Names, one per line");
  const pasted = `Fake Kept Name\n${"y".repeat(61)}`;
  await names.fill(pasted);
  await page.getByRole("button", { name: "Add and make links" }).click();
  await expect(alert("The name on line 2 is too long.")).toBeVisible();
  await expect(names).toHaveValue(pasted);

  // New links stay on screen after a press that adds nobody or is refused.
  const fresh = `Fake Fresh ${Date.now()}`;
  const add = page.getByRole("button", { name: "Add and make links" });
  await names.fill(fresh);
  await add.click();
  await expect(page.getByRole("heading", { name: "1 link to send" })).toBeVisible();
  const copy = page.getByRole("button", { name: `Copy message for ${fresh}` });
  await add.click();
  await expect(alert("Paste at least one name.")).toBeVisible();
  await expect(copy).toBeVisible();
  await names.fill(fresh);
  await add.click();
  await expect(page.getByText("Nobody new to add. 1 already on the roster.")).toBeVisible();
  await expect(copy).toBeVisible();

  // A refused correction keeps the choice and the points. A saved one clears them.
  await page.goto("/organizer/pax/fake-pax-2");
  const summary = page.getByText(/^-?\d+ points?[,.] /);
  const total = async () => Number((await summary.textContent())!.split(" ")[0]);
  const before = await total();
  const sheet = page.getByRole("dialog");
  const correct = page.getByRole("button", { name: /^Correct points/ });
  await correct.click();
  await expect(sheet.getByText("Fake Bravo sees the reason. Other PAX do not.")).toBeVisible();
  const takeAway = sheet.getByLabel("Take points away");
  const points = sheet.getByLabel("Points, from 1 to 50");
  await takeAway.check();
  await points.fill("5");
  await sheet.getByRole("button", { name: "Save correction" }).click();
  await expect(alert("Add a reason.")).toBeVisible();
  await expect(points).toHaveValue("5");
  await expect(takeAway).toBeChecked();

  // Selecting text from a box to outside the sheet does not close it. A press outside does.
  const reason = sheet.getByLabel("Reason");
  const phone = page.viewportSize()!;
  await page.setViewportSize({ width: 1280, height: 800 });
  await reason.fill("Fake recount");
  const box = (await reason.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(20, box.y + 20, { steps: 4 });
  await page.mouse.up();
  await expect(reason).toHaveValue("Fake recount");
  await page.mouse.click(20, box.y + 20);
  await expect(sheet).toHaveCount(0);
  await page.setViewportSize(phone);

  // The server saves, but its answer is lost. The sheet stays while it waits, and
  // the same correction typed again in a new sheet counts once.
  const correction = async (amount = "5") => {
    await correct.click();
    await takeAway.check();
    await points.fill(amount);
    await reason.fill("Fake recount");
    await sheet.getByRole("button", { name: "Save correction" }).click();
  };
  let answer = () => {};
  const held = new Promise<void>((done) => (answer = done));
  const here = "**/organizer/pax/fake-pax-2";
  const loseAnswers = (until?: Promise<void>) =>
    page.route(here, async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      await route.fetch();
      await until;
      await route.abort();
    });
  await loseAnswers(held);
  await correction();
  await expect(sheet.getByRole("button", { name: "Saving" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(sheet).toBeVisible();
  answer();
  await expect(alert("That did not save.")).toBeVisible();
  await page.unroute(here);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await correction();
  await expect(sheet.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expect(summary).toHaveText(new RegExp(`^${before - 5} points?[,.] `));
  await expect(points).toHaveValue("");
  await expect(takeAway).not.toBeChecked();

  // "Saved." goes once the form is changed, and a refused press does not bring it back.
  const saved = sheet.getByRole("status").filter({ hasText: "Saved." });
  await points.fill("2");
  await expect(saved).toHaveCount(0);
  await takeAway.check();
  await sheet.getByRole("button", { name: "Save correction" }).click();
  await expect(alert("Add a reason.")).toBeVisible();
  await points.fill("3");
  await expect(alert("Add a reason.")).toHaveCount(0);
  await expect(saved).toHaveCount(0);
  await page.keyboard.press("Escape");

  // The answer is lost again, and the points are changed before the second press.
  // It says the first one saved, however often it is pressed. A new sheet saves a new entry.
  const FIRST_SAVED = "Your first press saved, so this change did not. Close this and check History. To add another entry, open this form again.";
  await loseAnswers();
  await correction("1");
  await expect(alert("That did not save.")).toBeVisible();
  await page.unroute(here);
  await points.fill("2");
  for (let press = 0; press < 2; press++) {
    await Promise.all([page.waitForResponse((r) => r.request().method() === "POST"), sheet.getByRole("button", { name: "Save correction" }).click()]);
    await expect(sheet.getByRole("button", { name: "Save correction" })).toBeVisible();
    await expect(alert(FIRST_SAVED)).toBeVisible();
    await expect(points).toHaveValue("2");
    await expect(summary).toHaveText(new RegExp(`^${before - 6} points?[,.] `));
  }
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await correction("2");
  await expect(saved).toBeVisible();
  await expect(summary).toHaveText(new RegExp(`^${before - 8} points?[,.] `));
  // Put the points back, for the total below and the other browser.
  await sheet.getByLabel("Add points").check();
  await points.fill("3");
  await reason.fill("Fake put back");
  await sheet.getByRole("button", { name: "Save correction" }).click();
  await expect(summary).toHaveText(new RegExp(`^${before - 5} points?[,.] `));

  // Escape closes a sheet, and focus goes back to what opened it.
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(correct).toBeFocused();

  // Log for them asks only for what the picked line takes.
  const logFor = page.getByRole("button", { name: /^Log for them/ });
  await logFor.click();
  // Safari does not count a date box as focused by keyboard, and it still shows the ring.
  const logDay = sheet.locator('input[type="date"]');
  await logDay.focus();
  expect(await logDay.evaluate((el) => getComputedStyle(el).outline)).toMatch(/solid/);
  await sheet.getByLabel("What").selectOption({ label: "Post at an AO" });
  await expect(sheet.getByLabel("AO", { exact: true })).toBeVisible();
  await expect(sheet.getByLabel(/^Amount in /)).toHaveCount(0);
  await expect(sheet.getByLabel("Note")).toHaveCount(0);
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(logFor).toBeFocused();

  // A void with no reason is refused. With one, the row is voided and says so
  // where the focus lands. This takes back the correction made above.
  const row = page.getByRole("listitem").filter({ hasText: "Note: Fake recount" }).filter({ has: page.getByRole("button", { name: /-5$/ }) });
  const voidButton = row.getByRole("button", { name: /^Void / });
  const size = (await voidButton.boundingBox())!;
  expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(44);
  await voidButton.click();
  await sheet.getByRole("button", { name: "Void this row" }).click();
  await expect(alert("Add a reason.")).toBeVisible();
  await expect(sheet).toBeVisible();
  await sheet.getByLabel("Reason").fill("Fake mistake");
  await sheet.getByRole("button", { name: "Void this row" }).click();
  const voided = page.getByRole("status").filter({ hasText: "Saved. This row is voided." });
  await expect(voided).toBeFocused();
  await expect(sheet).toHaveCount(0);
  await expect(summary).toHaveText(new RegExp(`^${before} points?[,.] `));

  // Rename or hide holds the name and the three statuses.
  await page.getByRole("button", { name: "Rename or hide" }).click();
  await expect(sheet.getByLabel("F3 name")).toHaveValue("Fake Bravo");
  await expect(sheet.getByLabel("Status").locator("option")).toHaveText(["Active", "Waiting for approval", "Hidden"]);
  await sheet.getByRole("button", { name: "Set status" }).click();
  await expect(saved).toBeVisible();
  await sheet.getByLabel("Status").selectOption("hidden");
  await expect(saved).toHaveCount(0);
  await page.keyboard.press("Escape");

  // An AO renamed so its row moves keeps its sheet a sheet: Escape still closes it.
  await page.goto("/organizer/aos");
  const rename = async (from: string, to: string) => {
    await page.getByRole("button", { name: new RegExp(`^${from}`) }).click();
    await sheet.getByLabel("Name").fill(to);
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("button", { name: new RegExp(`^${to}`), includeHidden: true })).toHaveCount(1);
    expect(await sheet.evaluate((d) => d.matches(":modal"))).toBe(true);
    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  };
  await rename("Fake AO Central", "Zzz Fake");
  await rename("Zzz Fake", "Fake AO Central");

  // The sheet fits a narrow phone, with its seven days.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.getByRole("button", { name: /^Fake AO West/ }).click();
  expect(await sheet.evaluate((d) => d.scrollWidth - d.clientWidth)).toBe(0);
  await page.keyboard.press("Escape");
  await page.setViewportSize(phone);

  // An AO name that differs only in letter case is refused, and stays typed.
  await page.getByRole("button", { name: "Add an AO" }).click();
  const aoName = sheet.getByLabel("Name");
  await aoName.fill("fake ao NORTH");
  await sheet.getByRole("button", { name: "Add AO" }).click();
  await expect(alert("An AO with that name is already here.")).toBeVisible();
  await expect(aoName).toHaveValue("fake ao NORTH");
  await page.keyboard.press("Escape");

  // Meeting days: seven chips, each 44 px, one AO sheet. An AO with none set says so.
  // Saving with every chip clear stores all seven days and shows them unticked.
  // The other browser runs on the same database, so it ends as it started.
  // Saving one with every chip clear keeps it so, and its sheet says how to pick any day.
  await expect(page.getByText("Not set yet, offered every day.").first()).toBeVisible();
  await page.getByRole("main").getByRole("button", { name: /Not set yet, offered every day/ }).first().click();
  await expect(sheet.getByText("Tick its days, or all seven for any day. With none ticked it stays not set.")).toBeVisible();
  const unsetAos = () => run<{ n: number }>(MAIN, "select count(*)::int as n from ao where meets_on is null");
  const unsetBefore = await unsetAos();
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  expect(await unsetAos()).toEqual(unsetBefore);
  // The AO import fills its days while the sheet is open: a save keeps them and ticks their boxes.
  const unsetId = await sheet.locator('input[name="aoId"]').inputValue();
  await run(MAIN, "update ao set meets_on = '{2,4}' where id = $1", [unsetId]);
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  for (const day of ["Tuesday", "Thursday"]) await expect(sheet.getByLabel(day)).toBeChecked();
  const answered = page.waitForResponse((r) => r.request().method() === "POST");
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await answered;
  expect(await run(MAIN, "select meets_on from ao where id = $1", [unsetId])).toEqual([{ meets_on: [2, 4] }]);
  await run(MAIN, "update ao set meets_on = null where id = $1", [unsetId]);
  // A sheet ignores Escape until its save is done, which is just after the answer lands.
  await expect(sheet.locator('form[aria-busy="true"]')).toHaveCount(0);
  await page.keyboard.press("Escape");
  const [{ name: westName }] = await run<{ name: string }>(MAIN, "select name from ao where id = 'fake-ao-4'");
  const openWest = () => page.getByRole("main").getByRole("button", { name: new RegExp(`^${westName}`) }).click();
  await openWest();
  const chip = (day: string) => sheet.locator("label").filter({ has: page.locator(`input[aria-label="${day}"]`) });
  const ticked = (day: string) => sheet.locator(`input[aria-label="${day}"]`);
  const saveWest = async () => {
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    await expect(sheet.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    await page.reload();
    await openWest();
  };
  const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  for (const day of WEEK) {
    const box = (await chip(day).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
  await expect(sheet.getByText("Leave all unticked if it can be logged any day.")).toBeVisible();
  for (const day of WEEK) await expect(ticked(day)).toBeChecked({ checked: [1, 3, 5].includes(WEEK.indexOf(day)) });
  await chip("Sunday").click();
  await saveWest();
  await expect(ticked("Sunday")).toBeChecked();
  for (const day of ["Sunday", "Monday", "Wednesday", "Friday"]) await chip(day).click();
  await saveWest();
  for (const day of WEEK) await expect(ticked(day)).not.toBeChecked();
  expect(await run<{ days: number[] }>(MAIN, "select meets_on as days from ao where id = 'fake-ao-4'")).toEqual([
    { days: [0, 1, 2, 3, 4, 5, 6] },
  ]);
  for (const day of ["Monday", "Wednesday", "Friday"]) await chip(day).click();
  await saveWest();
  for (const day of WEEK) await expect(ticked(day)).toBeChecked({ checked: [1, 3, 5].includes(WEEK.indexOf(day)) });

  // A Gauntlet box changed on any day but the 1st (Central) is refused, and
  // goes back to its saved state. On the 1st the change would save, so skip.
  if (!localToday(CENTRAL).endsWith("-01")) {
    const box = sheet.getByLabel("Counts for the Gauntlet");
    const saved = await box.isChecked();
    await box.setChecked(!saved);
    await sheet.getByRole("button", { name: "Save", exact: true }).click();
    await expect(alert("The Gauntlet list changes on the first of a month only")).toBeVisible();
    await expect(alert("Nothing was saved.")).toBeVisible();
    await expect(box).toBeChecked({ checked: saved });
  }
  await page.keyboard.press("Escape");
  await expect(page.getByText("Gauntlet lists and rules")).toBeVisible();

  // More holds the other pages, and stays current under each.
  await tab("More").click();
  await expect(page.getByText("Signed in as Fake Organizer")).toBeVisible();
  await expect(tab("More")).toHaveAttribute("aria-current", "page");
  for (const name of ["AOs", "Attendance", "Activity"]) {
    await page.getByRole("main").getByRole("link", { name: new RegExp(`^${name}`) }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(tab("More")).toHaveAttribute("aria-current", "true");
    await tab("More").click();
    await page.waitForURL("**/organizer/more");
  }

  // Times show in the season's zone, not UTC. Other specs move the season, so set
  // it here and put it back at the end.
  const [{ zone }] = await run<{ zone: string }>(MAIN, "select timezone as zone from season order by starts_on desc limit 1");
  await setZone(MAIN, CENTRAL);
  await page.goto("/organizer/activity");
  await expect(page.getByText(/By Fake Organizer, .+ C[DS]T\./).first()).toBeVisible();
  await expect(page.getByText("UTC")).toHaveCount(0);

  // The attendance page: no key in this build, so it says so, and the mode
  // switch moves between off and shadow. Both browsers share the database, so
  // it ends where it started.
  await page.goto("/organizer/attendance");
  await expect(page.getByText("No F3 Nation key is set yet.")).toBeVisible();
  const banner = page.getByRole("status").filter({ hasText: /^Attendance sync is off\.$|^No attendance sync has run yet/ });
  await expect(banner).toHaveText("Attendance sync is off.");
  const runNow = page.getByRole("button", { name: "Run it now" });
  await expect(runNow).toBeDisabled();
  await expect(runNow).toHaveAccessibleDescription("The sync is off.");
  const mode = page.getByLabel("Mode");
  expect((await mode.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await mode.selectOption("shadow");
  await page.getByRole("button", { name: "Save mode" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await expect(banner).toHaveText("No attendance sync has run yet. It runs once a day, about 8 pm Central, 9 pm in daylight time.");
  await expect(runNow).toBeDisabled();
  await expect(runNow).toHaveAccessibleDescription("No F3 Nation key is set yet.");
  await page.getByRole("button", { name: "Run key test" }).click();
  await expect(alert("No F3 Nation key is set yet.")).toBeVisible();
  // Switched on for days with no run, so Home says the sync stopped.
  const [{ since }] = await run<{ since: Date }>(MAIN, "select autopilot_since as since from season order by starts_on desc limit 1");
  await run(MAIN, "update season set autopilot_since = now() - interval '3 days' where autopilot = 'shadow'");
  await tab("Home").click();
  const stopped = page.getByRole("link", { name: /Attendance sync stopped/ });
  await expect(stopped).toContainText("It has not worked since it was turned on");
  await stopped.click();
  await page.waitForURL("**/organizer/attendance");
  await run(MAIN, "update season set autopilot_since = $1 where autopilot = 'shadow'", [since]);
  await page.reload();
  await mode.selectOption("off");
  await page.getByRole("button", { name: "Save mode" }).click();
  await expect(banner).toHaveText("Attendance sync is off.");
  await setZone(MAIN, zone);
});

test("a signed-out visitor is sent to sign in from every new address", async ({ page }) => {
  for (const path of [
    "/organizer",
    "/organizer/pax",
    "/organizer/pax?show=quiet",
    "/organizer/pax?show=signed-out",
    "/organizer/pax/new",
    "/organizer/more",
    "/organizer/pax/fake-pax-2",
    "/organizer/aos",
    "/organizer/activity",
    "/organizer/attendance",
  ]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/organizer\/sign-in$/);
    await expect(page.getByText("Fake Bravo")).toHaveCount(0);
  }
});
