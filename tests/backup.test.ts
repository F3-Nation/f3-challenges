import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { chooseMode, passes, Tools } from "./helpers/pg-tools";

// Runs ops/backup/backup.sh, check-dump.sh and recover.sh for real, on
// databases this file makes and drops. It covers every case in "Recovery
// cases" in docs/runbook.md. It is never skipped: with no Postgres 18 tools and
// no database container it fails and says what to install.

const BASE = new URL(process.env.TEST_DATABASE_URL!);
const OWNER = { user: "bk_owner", password: "owner-pw" };
const READER = { user: "backup_reader", password: "reader-pw" };
const RUN = Date.now().toString(36);

// Each case runs real scripts against real databases.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });

const mode = chooseMode();
const tools = new Tools(mode, realpathSync(mkdtempSync(path.join(tmpdir(), "backup-test-"))));

// The scripts see the server at localhost. In the image that is always 5432.
const port = mode === "local" ? BASE.port || "5432" : "5432";
const scriptUrl = (who: { user: string; password: string }, db: string) =>
  `postgresql://${who.user}:${who.password}@localhost:${port}/${db}`;
const nodeUrl = (who: { user: string; password: string }, db: string) => {
  const u = new URL(BASE);
  u.username = who.user;
  u.password = who.password;
  u.pathname = `/${db}`;
  return u.href;
};

async function as<T>(who: { user: string; password: string }, db: string, work: (c: Client) => Promise<T>): Promise<T> {
  const c = new Client({ connectionString: nodeUrl(who, db) });
  await c.connect();
  try {
    return await work(c);
  } finally {
    await c.end();
  }
}
// The superuser, for making databases and for damage the owner could not do.
const SUPER = { user: decodeURIComponent(BASE.username), password: decodeURIComponent(BASE.password) };
const admin = <T>(db: string, work: (c: Client) => Promise<T>) => as(SUPER, db, work);

const created: string[] = [];
let counter = 0;
async function newDb(): Promise<string> {
  const name = `bk_test_${RUN}_${++counter}`;
  await admin("postgres", (c) => c.query(`create database ${name} owner ${OWNER.user}`));
  created.push(name);
  return name;
}

// Invented people. 5 PAX, 2 organizers, 40 credits and 1 void.
const SEED = `
  insert into season(id,name,starts_on,ends_on,tiers) values('S1','Test','2027-01-01','2027-03-31','[]');
  insert into activity(id,season_id,slug,name,section,kind,updated_by) values('a','S1','post','Post','core','claim','t');
  insert into activity_rule(id,activity_id,version,points,cap_period,effective_from,created_by) values('r','a',1,1,'day','2027-01-01','t');
  update activity set status='published';
  insert into pax(id,name) select 'p'||g,'Fake '||g from generate_series(1,5) g;
  insert into "user"(id,name,email) values('u1','Fake One','one@example.com'),('u2','Fake Two','two@example.com');
  insert into session(id,expires_at,token,user_id) values('s1',now()+interval '1 day','x','u1');
  insert into ledger_entry(id,season_id,pax_id,activity_id,rule_id,kind,source,activity_date,points,claim_key,actor,request_id,created_at)
    select 'e'||g,'S1','p'||(g%5+1),'a','r','credit','pax',date '2027-01-01'+g,1,'k'||g,'t','q'||g, now()-interval '1 hour' from generate_series(1,40) g;
  insert into ledger_entry(id,season_id,pax_id,kind,source,activity_date,points,voids_id,actor,request_id,created_at)
    values('v1','S1','p1','void','pax','2027-01-01',0,'e5','t','vq',now()-interval '1 hour');
`;
const SEEDED = "41 rows, 39 points";

async function psqlFile(url: string, file: string) {
  const out = await tools.run(["psql", url, "-Xq", "-v", "ON_ERROR_STOP=1", "-f", file], { env: {} });
  expect(passes(out)).toBe("ok");
}

/** A migrated live database holding the seed, with the reader allowed to read it. */
async function liveDb(): Promise<string> {
  const db = await newDb();
  await as(OWNER, db, async (c) => {
    await migrate(drizzle({ client: c }), { migrationsFolder: "db/migrations" });
    await c.query(SEED);
  });
  await psqlFile(scriptUrl(OWNER, db), `${tools.ops}/reader-grants.sql`);
  return db;
}

const state = (db: string) =>
  admin(db, async (c) => {
    const r = await c.query<{ s: string }>("select count(*) || ' rows, ' || coalesce(sum(points), 0) || ' points' as s from ledger_entry");
    return r.rows[0].s;
  }).catch(() => "no ledger_entry");

const count = (db: string, from: string) =>
  admin(db, async (c) => {
    const r = await c.query<{ n: number }>(`select count(*)::int as n from ${from}`);
    return r.rows[0].n;
  });

const backupEnv = (live: string, restore: string) => ({
  SOURCE_URL: scriptUrl(READER, live),
  RESTORE_URL: scriptUrl(OWNER, restore),
});

async function backup(live: string, folder: string, pathFirst?: string) {
  return tools.run(["bash", `${tools.ops}/backup.sh`, tools.inside(folder)], { env: backupEnv(live, await newDb()), pathFirst });
}

async function checkDump(folder: string, restore: string) {
  return tools.run(["bash", `${tools.ops}/check-dump.sh`, tools.inside(folder)], {
    env: { RESTORE_URL: scriptUrl(OWNER, restore) },
  });
}

const stateRows = (out: string) => out.split("\n").filter((l) => l.startsWith("rows: "));

// Roles belong to the whole server, not to one database, and the scripts name
// backup_reader themselves. So one run at a time does this file, and the next waits.
let turn: Client | undefined;
beforeAll(async () => {
  const c = new Client({ connectionString: nodeUrl(SUPER, "postgres") });
  await c.connect();
  await c.query("select pg_advisory_lock(hashtext('backup.test.ts'))");
  turn = c;
}, 600_000);

beforeAll(async () => {
  // Leftovers from a run that was stopped, so the roles can be made again.
  const old = await admin("postgres", (c) => c.query<{ datname: string }>("select datname from pg_database where datname like 'bk_test_%'"));
  for (const { datname } of old.rows) await admin("postgres", (c) => c.query(`drop database ${datname} with (force)`));
  await admin("postgres", async (c) => {
    await c.query(`drop role if exists ${READER.user}`);
    await c.query(`drop role if exists ${OWNER.user}`);
    // The owner is not a superuser, like the owner on Neon.
    await c.query(`create role ${OWNER.user} login password '${OWNER.password}' createdb createrole`);
  });
  const scratch = await newDb();
  // The role is made on a migrated database, as in the runbook.
  await as(OWNER, scratch, (c) => migrate(drizzle({ client: c }), { migrationsFolder: "db/migrations" }));
  // reader-role.sql asks for the password on the keyboard.
  const made = await tools.run(["sh", "-c", `printf '%s\\n' '${READER.password}' | psql "$URL" -X -v ON_ERROR_STOP=1 -f ${tools.ops}/reader-role.sql`], {
    env: { URL: scriptUrl(OWNER, scratch) },
  });
  expect(passes(made)).toBe("ok");
}, 120_000);

afterAll(async () => {
  if (!turn) return; // the roles are another run's
  for (const name of created) await admin("postgres", (c) => c.query(`drop database if exists ${name} with (force)`));
  await admin("postgres", async (c) => {
    await c.query(`drop role if exists ${READER.user}`);
    await c.query(`drop role if exists ${OWNER.user}`);
  }).catch(() => undefined);
  await turn.end();
  rmSync(tools.host, { recursive: true, force: true });
});

describe("backup.sh", () => {
  it("as the read-only role: exits 0, totals and the row count of every table match", async () => {
    const live = await liveDb();
    const night = await backup(live, "good");
    expect(passes(night)).toBe("ok");
    expect(night.out).toContain("Backup restores and matches");

    const entries = Number(/^live: \d+\|(\d+)\|/m.exec(night.out)?.[1]);
    expect(entries).toBeGreaterThan(0);
    expect(night.out).toMatch(/^copy: \d+\|\d+\|/m);

    // Every table in the dump is counted, and the three left out are not.
    const tables = await admin(live, (c) =>
      c.query<{ t: string }>(
        "select schemaname || '.' || tablename as t from pg_tables where schemaname in ('public','drizzle') and tablename not in ('session','verification','rate_limit')",
      ),
    );
    const counted = stateRows(readFileSync(tools.onHost("good", "result.txt"), "utf8")).map((l) => l.split(" ")[1]);
    expect(counted.sort()).toEqual(tables.rows.map((r) => r.t).sort());
    expect(counted).toContain("public.heartbeat");
    expect(counted).not.toContain("public.session");
    expect(statSync(tools.onHost("good", "season.dump")).size).toBeGreaterThan(0);
  });

  it("is read-only: the role is refused a delete and an update", async () => {
    const live = await liveDb();
    for (const sql of ["delete from ledger_entry", "update pax set name = name", "truncate pax cascade"]) {
      await expect(as(READER, live, (c) => c.query(sql))).rejects.toThrow(/permission denied/);
    }
    expect(await state(live)).toBe(SEEDED);
  });

  it("refuses a dump that lacks a row, even when the ledger is complete", async () => {
    const live = await liveDb();
    const night = await backup(live, "full");
    expect(passes(night)).toBe("ok");

    mkdirSync(tools.onHost("short"));
    copyFileSync(tools.onHost("full", "result.txt"), tools.onHost("short", "result.txt"));
    await admin(live, (c) => c.query(`delete from "user" where id = 'u2'`));
    const dumped = await tools.run(
      [
        "pg_dump", scriptUrl(READER, live), "--format=custom", "--no-owner", "--no-privileges",
        "--exclude-table-data=session", "--exclude-table-data=verification", "--exclude-table-data=rate_limit",
        `--file=${tools.inside("short", "season.dump")}`,
      ],
      {},
    );
    expect(passes(dumped)).toBe("ok");
    await admin(live, (c) => c.query(`insert into "user"(id,name,email) values('u2','Fake Two','two@example.com')`));

    const checked = await checkDump("short", await newDb());
    expect(checked.code).toBe(1);
    expect(checked.out).toContain("copy: ");
    expect(checked.out).toContain("< rows: public.user 2");
    expect(checked.out).toContain("> rows: public.user 1");
    expect(checked.out).toContain("FAILED: row counts do not match");
  });

  it("matches ten times in a row while new PAX, organizers and points keep arriving", async () => {
    const live = await liveDb();
    let stop = false;
    let written = 0;
    const writer = as(OWNER, live, async (c) => {
      while (!stop) {
        const n = ++written;
        await c.query("insert into pax(id,name) values($1,$2)", [`w${n}`, `W ${n}`]);
        await c.query(`insert into "user"(id,name,email) values($1,'W',$2)`, [`w${n}`, `w${n}@example.com`]);
        await c.query(
          "insert into ledger_entry(id,season_id,pax_id,kind,source,activity_date,points,note,actor,request_id) values($1,'S1',$1,'adjust','organizer','2027-01-03',1,'x','t',$1)",
          [`w${n}`],
        );
      }
    });
    const counted: number[] = [];
    try {
      await new Promise((r) => setTimeout(r, 500));
      for (let i = 0; i < 10; i++) {
        const night = await backup(live, `w${i}`);
        expect(passes(night)).toBe("ok");
        counted.push(Number(/^rows: public\.pax (\d+)$/m.exec(night.out)?.[1]));
      }
    } finally {
      stop = true;
      await writer;
    }
    expect(written).toBeGreaterThan(10);
    // PAX kept arriving between backups, and every backup still matched.
    expect(counted[9]).toBeGreaterThan(counted[0]);
  });

  it("refuses when pg_dump fails partway, and leaves no half dump behind", async () => {
    const live = await liveDb();
    mkdirSync(tools.onHost("fake"));
    const fake = tools.onHost("fake", "pg_dump");
    writeFileSync(fake, '#!/bin/sh\nfor a in "$@"; do case "$a" in --file=*) echo partial > "${a#--file=}";; esac; done\nexit 1\n');
    chmodSync(fake, 0o755);

    const night = await backup(live, "partial", tools.inside("fake"));
    expect(night.code).toBe(1);
    expect(night.out).toContain("FAILED: the dump is missing or empty");
    expect(existsSync(tools.onHost("partial", "season.dump"))).toBe(false);
  });
});

describe("recover.sh", () => {
  let night: string; // the nightly folder name, from a healthy database
  const folderFor = (name: string) => tools.onHost(name);

  /** A fresh copy of the live database, damaged the way the runbook describes: 12 rows gone. */
  async function damagedLive(): Promise<string> {
    const live = await liveDb();
    await admin(live, async (c) => {
      await c.query("alter table ledger_entry disable trigger all");
      await c.query("delete from ledger_entry where id = 'v1' or id like 'e1%'");
      await c.query("alter table ledger_entry enable trigger all");
    });
    expect(await state(live)).toBe("29 rows, 29 points");
    return live;
  }

  /** What a person does: a terminal, the live database, an empty check database. */
  async function recover(live: string, answer: string, opts: { folder?: string; atPrompt?: () => Promise<void> } = {}) {
    const restore = await newDb();
    return tools.runOnTerminal(
      ["bash", `${tools.ops}/recover.sh`, tools.inside(opts.folder ?? night)],
      { env: { LIVE_URL: scriptUrl(OWNER, live), RESTORE_URL: scriptUrl(OWNER, restore) } },
      "Type: replace",
      answer,
      opts.atPrompt,
    );
  }

  beforeAll(async () => {
    const source = await liveDb();
    night = "night";
    const made = await backup(source, night);
    expect(passes(made)).toBe("ok");
  }, 120_000);

  it("stops when the wrong confirmation is typed, and the live database is unchanged", async () => {
    const live = await damagedLive();
    const out = await recover(live, "yes");
    expect(out.code).toBe(1);
    expect(out.out).toContain("3 of 4. Ready to replace the live database");
    expect(out.out).toContain("STOPPED: not confirmed. The live database was not changed.");
    expect(await state(live)).toBe("29 rows, 29 points");
  });

  it("refuses to run with no terminal, as when an agent runs it", async () => {
    const live = await damagedLive();
    const restore = await newDb();
    const out = await tools.run(["bash", `${tools.ops}/recover.sh`, tools.inside(night)], {
      env: { LIVE_URL: scriptUrl(OWNER, live), RESTORE_URL: scriptUrl(OWNER, restore) },
    });
    expect(out.code).toBe(1);
    expect(out.out).toBe("STOPPED: a person must run this in a terminal. The live database was not changed.");
    expect(await state(live)).toBe("29 rows, 29 points");
  });

  it("stops at step 2 when the dump is cut off, and the live database is unchanged", async () => {
    const live = await damagedLive();
    mkdirSync(folderFor("cut"));
    copyFileSync(folderFor(`${night}/result.txt`), folderFor("cut/result.txt"));
    copyFileSync(folderFor(`${night}/season.dump`), folderFor("cut/season.dump"));
    truncateSync(folderFor("cut/season.dump"), Math.min(20_000, Math.floor(statSync(folderFor("cut/season.dump")).size / 2)));

    const out = await recover(live, "replace " + live, { folder: "cut" });
    expect(out.code).toBe(1);
    expect(out.out).toContain("2 of 4. Restoring the nightly dump into the empty database");
    expect(out.out).toContain("FAILED: the dump cannot be read");
    expect(out.out).toContain("STOPPED: the nightly dump did not pass. The live database was not changed.");
    expect(out.out).not.toContain("3 of 4");
    expect(await state(live)).toBe("29 rows, 29 points");
  });

  it("rolls everything back when the last file of the swap fails", async () => {
    const live = await damagedLive();
    // reader-grants.sql is the last file of the swap, and it needs this role.
    await admin("postgres", (c) => c.query(`alter role ${READER.user} rename to parked_reader`));
    let out;
    try {
      out = await recover(live, "replace " + live);
    } finally {
      await admin("postgres", (c) => c.query(`alter role parked_reader rename to ${READER.user}`));
      await admin("postgres", (c) => c.query(`alter role ${READER.user} password '${READER.password}'`));
    }
    expect(out.code).toBe(1);
    expect(out.out).toContain("4 of 4. Replacing it in one transaction");
    expect(out.out).toContain(`role "${READER.user}" does not exist`);
    expect(out.out).toContain("STOPPED: the swap failed and rolled back. The live database was not changed.");
    expect(await state(live)).toBe("29 rows, 29 points");
    expect(await count(live, "season")).toBe(1);
  });

  it("rolls back when someone logs between the save and the swap, and keeps their row", async () => {
    const live = await damagedLive();
    const out = await recover(live, "replace " + live, {
      atPrompt: async () => {
        await as(OWNER, live, (c) =>
          c.query("insert into ledger_entry(id,season_id,pax_id,kind,source,activity_date,points,note,actor,request_id) values('late','S1','p1','adjust','pax','2027-01-03',1,'x','t','late')"),
        );
      },
    });
    expect(out.code).toBe(1);
    expect(out.out).toContain("someone logged since the live database was saved, run recover.sh again");
    expect(out.out).toContain("STOPPED: the swap failed and rolled back. The live database was not changed.");
    expect(await state(live)).toBe("30 rows, 30 points");
    expect(await count(live, "ledger_entry where id = 'late'")).toBe(1);
  });

  it("brings every row back on a correct run, with totals matching and edits refused", async () => {
    const live = await damagedLive();
    const out = await recover(live, "replace " + live);
    expect(passes(out)).toBe("ok");
    expect(out.out).toContain("1 of 4. Saving the live database as it is now");
    expect(out.out).toContain("Backup restores and matches");
    expect(out.out).toMatch(/^Host and database: localhost:\d+\/bk_test_/m);
    expect(out.out).toMatch(/^Recovered\. Keep \S+damaged-\d{8}-\d{6}\.dump\.$/m);

    expect(await state(live)).toBe(SEEDED);
    const expected = /^live: (.+)$/m.exec(readFileSync(folderFor(`${night}/result.txt`), "utf8"))?.[1];
    expect(out.out).toContain(`live now: ${expected}`);

    // The damaged copy is kept beside the dump, and it is readable.
    const kept = readdirSync(folderFor(night)).filter((f) => f.startsWith("damaged-"));
    expect(kept.length).toBeGreaterThan(0);

    // The ledger refuses edits again, and the backup role can read it.
    await expect(admin(live, (c) => c.query("update ledger_entry set points = 9"))).rejects.toThrow(/append-only/);
    await expect(admin(live, (c) => c.query("truncate ledger_entry cascade"))).rejects.toThrow(/append-only/);
    await expect(as(READER, live, (c) => c.query("select count(*) from ledger_entry"))).resolves.toBeTruthy();

    // A nightly backup passes on the recovered database, and so does a migration.
    const again = await backup(live, "after");
    expect(passes(again)).toBe("ok");
    expect(again.out).toContain("Backup restores and matches");
    await as(OWNER, live, (c) => migrate(drizzle({ client: c }), { migrationsFolder: "db/migrations" }));
  });

  it("brings every row back even when ledger_entry was dropped entirely", async () => {
    const live = await damagedLive();
    await admin(live, (c) => c.query("drop table ledger_entry cascade"));
    expect(await state(live)).toBe("no ledger_entry");

    const out = await recover(live, "replace " + live);
    expect(passes(out)).toBe("ok");
    expect(out.out).toContain("ledger rows: missing");
    expect(out.out).toMatch(/^Recovered\./m);
    expect(await state(live)).toBe(SEEDED);
  });
});

describe("check-dump.sh", () => {
  it("refuses a database that is not empty, so it can never be pointed at the live one", async () => {
    const live = await liveDb();
    const made = await backup(live, "pointed");
    expect(passes(made)).toBe("ok");

    const out = await checkDump("pointed", live);
    expect(out.code).toBe(1);
    expect(out.out).toBe("FAILED: RESTORE_URL is not an empty database");
    expect(await state(live)).toBe(SEEDED);
  });
});
