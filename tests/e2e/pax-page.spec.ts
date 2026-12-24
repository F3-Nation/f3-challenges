import { hashSecret } from "@/app/lib/ids";
import { gapLine, placeOf } from "@/app/lib/place";
import { notesOnlyFor, SEEN } from "@/app/lib/privacy";
import { AWARDS, run } from "./db";
import { expect, signIn, test } from "./fixtures";

// The database whose tests make their own PAX, so rows planted on Fake Bravo change no other file's counts.
test.use({ database: AWARDS });

const OTHER = "fake-pax-2";
const CANARY = "CANARY";
const F3_USER = "918273646";
const SHOWN_AO = "Fake Page AO Shown";
const UNDONE_AO = "Fake Page AO Undone";

/** One row for Fake Bravo, five days back, written straight into the ledger. Safe to run again. */
const plant = (id: string, kind: "credit" | "adjust", note: string, aoId: string | null) =>
  run(
    AWARDS,
    `insert into ledger_entry (id, season_id, pax_id, activity_id, rule_id, ao_id, kind, source, activity_date, points, claim_key, note, actor, request_id)
     select $1, s.id, $2, a.id, r.id, $3, $4, 'organizer', current_date - 5,
            case when $4 = 'credit' then r.points else 2 end, case when $4 = 'credit' then $1 end, $5, $6, $1
     from season s
     left join activity a on a.season_id = s.id and a.slug = 'post' and $4 = 'credit'
     left join activity_rule r on r.activity_id = a.id
     limit 1
     on conflict do nothing`,
    [id, OTHER, aoId, kind, note, `org:${CANARY}`],
  );

test.beforeAll(async () => {
  for (const [id, name] of [
    ["e2e-page-ao-shown", SHOWN_AO],
    ["e2e-page-ao-undone", UNDONE_AO],
  ])
    await run(AWARDS, "insert into ao (id, name) values ($1, $2) on conflict do nothing", [id, name]);
  await run(AWARDS, "update pax set f3_user_id = $2 where id = $1", [OTHER, Number(F3_USER)]);
  await plant(`e2e-${CANARY}-shown`, "credit", `${CANARY} credit note`, "e2e-page-ao-shown");
  await plant(`e2e-${CANARY}-fix`, "adjust", `${CANARY} correction reason`, null);
  await plant(`e2e-${CANARY}-undone`, "credit", `${CANARY} undone note`, "e2e-page-ao-undone");
  await run(
    AWARDS,
    `insert into ledger_entry (id, season_id, pax_id, kind, source, activity_date, points, voids_id, note, actor, request_id)
     select id || '-void', season_id, pax_id, 'void', 'organizer', activity_date, -points, id, $2, $3, id || '-void'
     from ledger_entry where id = $1
     on conflict do nothing`,
    [`e2e-${CANARY}-undone`, `${CANARY} void reason`, `org:${CANARY}`],
  );
});

test("another PAX's page shows their activity and sends nothing private, as a page or as data", async ({ page }) => {
  await signIn(page, process.env.E2E_TOKEN_AWARDS);
  for (const rsc of [false, true]) {
    const res = await page.request.get(`/pax/${OTHER}`, { headers: rsc ? { RSC: "1" } : {} });
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toContain(rsc ? "text/x-component" : "text/html");
    expect(res.headers()["cache-control"]).toContain("no-store");
    expect(res.headers()["x-robots-tag"]).toBe("noindex, nofollow");
    const body = await res.text();
    // The planted rows are on the page, so what is missing was left out, not never there.
    expect(body).toContain(SHOWN_AO);
    expect(body).toContain("Correction by an organizer");
    // By name, so a failure never prints the body.
    expect([CANARY, UNDONE_AO, F3_USER].filter((w) => body.includes(w))).toEqual([]);
  }

  await page.goto(`/pax/${OTHER}`);
  await expect(page.getByRole("heading", { level: 1, name: "Fake Bravo" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Activity" })).toBeVisible();
  await expect(page.getByText(notesOnlyFor("Fake Bravo"))).toBeVisible();
  await expect(page.getByRole("button", { name: /^Undo/ })).toHaveCount(0);
  await expect(page.getByText(/^Note:|^Logged by an organizer/)).toHaveCount(0);
  const back = await page.getByRole("link", { name: "Back to Board" }).boundingBox();
  expect(back!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("the plate gives their total, place and tier, and says how far apart you are", async ({ page }) => {
  await signIn(page, process.env.E2E_TOKEN_AWARDS);
  const totals = await run<{ id: string; points: number }>(
    AWARDS,
    `select p.id, sum(l.points)::int as points from ledger_entry l join pax p on p.id = l.pax_id
     where p.status = 'active' group by p.id having sum(l.points) > 0`,
  );
  const of = (id: string) => totals.find((t) => t.id === id)?.points ?? 0;
  const theirs = of(OTHER);
  const place = placeOf(totals.filter((t) => t.points > theirs).length + 1);
  const before = await run<{ id: string; tiers: unknown }>(AWARDS, "select id, tiers from season");
  await run(AWARDS, "update season set tiers = $1::jsonb", [JSON.stringify([{ name: "Fake Tier", points: theirs }])]);
  try {
    await page.goto(`/pax/${OTHER}`);
    await expect(page.getByRole("region", { name: "Their total" }).getByText(`${place}, Fake Tier`, { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "Their total" })).toContainText(`${theirs} points`);
    const gap = gapLine(theirs, of("fake-pax-1"));
    if (gap) await expect(page.getByText(gap, { exact: true })).toBeVisible();
    else await expect(page.getByText(/ of you$| behind you$|^Tied with you$/)).toHaveCount(0);
  } finally {
    for (const s of before) await run(AWARDS, "update season set tiers = $1::jsonb where id = $2", [JSON.stringify(s.tiers), s.id]);
  }
});

test("your own page is Me, and a PAX who is not here answers 404", async ({ page }) => {
  await signIn(page, process.env.E2E_TOKEN_AWARDS);
  await page.goto("/pax/fake-pax-1");
  await expect(page).toHaveURL(/\/me$/);

  const id = `e2e-page-hidden-${crypto.randomUUID()}`;
  await run(AWARDS, "insert into pax (id, name, status) values ($1, $2, 'hidden')", [id, `Fake Hidden ${id.slice(-12)}`]);
  for (const path of ["/pax/nobody", `/pax/${id}`]) {
    const res = await page.goto(path);
    expect(res?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "That page is not here." })).toBeVisible();
    expect(await page.content()).not.toContain("Fake Hidden");
  }
});

test("signed out, it sends people to connect", async ({ page }) => {
  await page.goto(`/pax/${OTHER}`);
  await expect(page).toHaveURL(/\/connect$/);
  await expect(page.getByText("Fake Bravo")).toHaveCount(0);
});

test("a PAX waiting for approval gets 404 and no name, and the personal link said who would see them", async ({ page }) => {
  const id = `e2e-page-waiting-${crypto.randomUUID()}`;
  const link = crypto.randomUUID();
  await run(AWARDS, "insert into pax (id, name, status) values ($1, $2, 'pending')", [id, `Fake Waiting ${id.slice(-12)}`]);
  await run(AWARDS, "insert into pax_token (id, pax_id, kind, token_hash, created_by) values ($1, $1, 'link', $2, 'e2e')", [
    id,
    hashSecret(link),
  ]);
  await page.goto(`/p/${link}`);
  await expect(page.getByText(SEEN)).toBeVisible();
  await signIn(page, link);
  for (const rsc of [false, true]) {
    const res = await page.request.get(`/pax/${OTHER}`, { headers: rsc ? { RSC: "1" } : {} });
    const body = await res.text();
    // Next.js answers a request for data with 200 even here, so what it holds is what counts.
    if (!rsc) expect(res.status()).toBe(404);
    expect(body).toContain("NEXT_HTTP_ERROR_FALLBACK;404");
    expect(["Fake Bravo", SHOWN_AO, "Activity", CANARY].filter((w) => body.includes(w))).toEqual([]);
  }
});

test("nothing a pinned PAX can open says who pinned them", async ({ page }) => {
  const tail = crypto.randomUUID().slice(0, 8);
  const [pinner, pinned] = [`e2e-page-pinner-${tail}`, `e2e-page-pinned-${tail}`];
  const link = crypto.randomUUID();
  await run(AWARDS, "insert into pax (id, name) values ($1, $2), ($3, $4)", [pinner, `Fake Pinner ${tail}`, pinned, `Fake Pinned ${tail}`]);
  await run(AWARDS, "insert into pax_pin (pax_id, pinned_pax_id) values ($1, $2)", [pinner, pinned]);
  await run(AWARDS, "insert into pax_token (id, pax_id, kind, token_hash, created_by) values ($1, $1, 'link', $2, 'e2e')", [
    pinned,
    hashSecret(link),
  ]);
  try {
    await signIn(page, link);
    // Neither has points, so neither is on the Board: the name could only come from the pin.
    for (const path of ["/me", "/board", "/log"]) {
      const body = await (await page.request.get(path)).text();
      expect(body.includes(`Fake Pinner ${tail}`), path).toBe(false);
    }
    await page.goto(`/pax/${pinner}`);
    await expect(page.getByRole("button", { name: `Pin to track Fake Pinner ${tail}` })).toBeVisible();
    await expect(page.getByText(/pinned you/i)).toHaveCount(0);
  } finally {
    await run(AWARDS, "update pax set status = 'hidden' where id in ($1, $2)", [pinner, pinned]);
  }
});
