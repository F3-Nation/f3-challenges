import net from "node:net";
import { drizzle } from "drizzle-orm/node-postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkHealth } from "@/app/lib/health";
import { appPool } from "@/db/client";
import * as schema from "@/db/schema";

// Stands between the app and the test database. Pausing it stops every byte
// both ways while the connections stay open, as `docker pause` does to a
// database: it neither answers nor refuses.
function pausableProxy(target: URL) {
  const sockets = new Set<net.Socket>();
  let paused = false;
  const hold = (s: net.Socket) => (paused ? s.pause() : s.resume());
  const server = net.createServer((client) => {
    const db = net.connect(Number(target.port || 5432), target.hostname);
    for (const s of [client, db]) {
      sockets.add(s);
      s.on("error", () => {});
      s.on("close", () => sockets.delete(s));
      hold(s);
    }
    client.pipe(db).pipe(client);
  });
  return {
    async listen() {
      await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
      const url = new URL(target);
      url.hostname = "127.0.0.1";
      url.port = String((server.address() as net.AddressInfo).port);
      return url.href;
    },
    pause(on: boolean) {
      paused = on;
      sockets.forEach(hold);
    },
    async close() {
      sockets.forEach((s) => s.destroy());
      await new Promise((done) => server.close(done));
    },
  };
}

describe("the app's connection pool", () => {
  it("waits at most 10 seconds to connect and never gives up on an answer", async () => {
    // An answer limit returns a connection to the pool inside a transaction
    // that already failed, and the next request on it commits that write.
    const pool = appPool("postgres://localhost/unused");
    expect(pool.options.connectionTimeoutMillis).toBe(10_000);
    expect(pool.options).not.toHaveProperty("query_timeout");
    await pool.end();
  });
});

describe("the health check on a hung database", () => {
  const proxy = pausableProxy(new URL(process.env.DATABASE_URL!));
  let url: string;
  beforeAll(async () => {
    url = await proxy.listen();
  });
  afterAll(() => proxy.close());

  it("says the database is down within its wait over a connection already open, then up once it answers", async () => {
    const pool = appPool(url);
    const db = drizzle({ client: pool, schema, casing: "snake_case" });
    try {
      expect((await checkHealth(() => db, 300)).database).toBe(true);
      expect(pool.idleCount).toBe(1);

      proxy.pause(true);
      const started = Date.now();
      expect(await checkHealth(() => db, 300)).toEqual({ ok: false, database: false, backupAgeHours: null });
      expect(Date.now() - started).toBeLessThan(2_000);

      proxy.pause(false);
      expect((await checkHealth(() => db, 300)).database).toBe(true);
    } finally {
      await pool.end();
    }
  });

  it("says the database is down when it cannot be reached at all", async () => {
    const health = await checkHealth(() => {
      throw new Error("DATABASE_URL is not set");
    }, 300);
    expect(health).toEqual({ ok: false, database: false, backupAgeHours: null });
  });
});
