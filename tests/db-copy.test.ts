import { afterAll, beforeAll, describe, expect, it } from "vitest";
import postgres from "postgres";

/*
 * The one-time move to another Postgres: a database with the app's schema and some rows is copied into an empty
 * one, and everything arrives: every row, binary columns whole, ids that keep counting from where they were.
 */
const DB = process.env.DATABASE_URL;
const stamp = `${Date.now()}${Math.floor(Math.random() * 1e4)}`;
const SRC = `edgeline_copy_src_${stamp}`;
const DST = `edgeline_copy_dst_${stamp}`;
const urlFor = (name: string) => {
  const u = new URL(DB!);
  u.pathname = `/${name}`;
  return u.toString();
};

describe.skipIf(!DB)("copying the database", () => {
  let admin: ReturnType<typeof postgres>;
  let from: ReturnType<typeof postgres>;
  let to: ReturnType<typeof postgres>;
  let schemaSql = "";

  beforeAll(async () => {
    admin = postgres(DB!, { max: 1 });
    await admin.unsafe(`CREATE DATABASE ${SRC}`);
    await admin.unsafe(`CREATE DATABASE ${DST}`);
    from = postgres(urlFor(SRC), { max: 1, onnotice: () => {} });
    to = postgres(urlFor(DST), { max: 1, onnotice: () => {} });
    schemaSql = (await import("../server/storage")).SCHEMA_SQL;
    await from.unsafe(schemaSql);
    for (let i = 0; i < 2500; i++) await from`INSERT INTO trades (symbol, direction, size, entry_price, entry_time) VALUES (${`C${i % 7}`}, 'long', 1, ${100 + i}, '2026-01-01T00:00:00Z')`;
    const [{ id }] = await from`SELECT min(id) AS id FROM trades`;
    await from`INSERT INTO trade_fills (trade_id, kind, price, size, time) VALUES (${id}, 'partial', 110, 0.5, '2026-01-01T01:00:00Z')`;
    // Large rows, as screenshots are: fewer than one batch of them.
    for (let i = 0; i < 150; i++) await from`INSERT INTO trade_images (trade_id, kind, data, created_at) VALUES (${id}, 'other', ${"x".repeat(30_000)}, '2026-01-01')`;
    await from`INSERT INTO liq_history (at, coin, mark, accounts, body_gz) VALUES ('2026-01-01', 'BTC', 1, 2, ${Buffer.from([0, 1, 2, 255])})`;
  }, 120_000);

  afterAll(async () => {
    await from?.end();
    await to?.end();
    await admin.unsafe(`DROP DATABASE IF EXISTS ${SRC}`);
    await admin.unsafe(`DROP DATABASE IF EXISTS ${DST}`);
    await admin.end();
  });

  it("copies every row, and the target's ids carry on from the source's", async () => {
    const lines: string[] = [];
    const report = await copyDatabase((l) => lines.push(l));
    expect(report.ok).toBe(true);
    // The log counts what was written, the last partial batch too.
    expect(lines).toContain("trades: 2500 rows");
    expect(lines).toContain("trade_images: 150 rows");
    const [{ max: img }] = await to`SELECT max(id) AS max FROM trade_images`;
    const [{ id: next }] = await to`INSERT INTO trade_images (trade_id, kind, data, created_at) SELECT min(id), 'other', 'y', '2026' FROM trades RETURNING id`;
    expect(next).toBeGreaterThan(img);
    expect(report.tables.find((t) => t.table === "trades")).toEqual({ table: "trades", source: 2500, target: 2500 });
    expect(report.tables.find((t) => t.table === "trade_fills")?.target).toBe(1);
    const [row] = await to`SELECT body_gz FROM liq_history`;
    expect([...row.body_gz]).toEqual([0, 1, 2, 255]);
    const [{ max }] = await to`SELECT max(id) AS max FROM trades`;
    const [{ id }] = await to`INSERT INTO trades (symbol, direction, size, entry_price, entry_time) VALUES ('NEW', 'long', 1, 1, '2026-01-02T00:00:00Z') RETURNING id`;
    expect(id).toBeGreaterThan(max);
  }, 120_000);

  it("refuses a target that already holds data", async () => {
    await expect(copyDatabase()).rejects.toThrow(/already holds data \(.*trades/);
  }, 60_000);

  it("refuses a target with no trades but other rows, before running anything on it", async () => {
    const name = `edgeline_copy_used_${stamp}`;
    await admin.unsafe(`CREATE DATABASE ${name}`);
    const used = postgres(urlFor(name), { max: 1, onnotice: () => {} });
    try {
      // Someone's database, not this app's: one table of their own, and no schema of ours.
      await used.unsafe(`CREATE TABLE notes (id serial PRIMARY KEY, body text)`);
      await used`INSERT INTO notes (body) VALUES ('kept')`;
      const { copyDatabase: copy } = await import("../server/db-copy");
      await expect(copy(from, used, schemaSql)).rejects.toThrow(/already holds data \(notes\)/);
      expect((await used`SELECT body FROM notes`).map((r) => r.body)).toEqual(["kept"]);
      // The schema script was never run on it.
      const [{ n }] = await used`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'trades'`;
      expect(n).toBe(0);
    } finally {
      await used.end();
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name}`);
    }
  }, 60_000);

  it("the schema moves an id counter left behind its rows forward, and never back", async () => {
    await to.unsafe(`SELECT setval(pg_get_serial_sequence('trade_images', 'id'), 1, false)`);
    await to.unsafe(`SELECT setval(pg_get_serial_sequence('trades', 'id'), 1000000, true)`);
    await to.unsafe(schemaSql);
    const [{ max }] = await to`SELECT max(id) AS max FROM trade_images`;
    const [{ id }] = await to`INSERT INTO trade_images (trade_id, kind, data, created_at) SELECT min(id), 'other', 'z', '2026' FROM trades RETURNING id`;
    expect(id).toBe(max + 1);
    const [{ id: t }] = await to`INSERT INTO trades (symbol, direction, size, entry_price, entry_time) VALUES ('AHEAD', 'long', 1, 1, '2026-01-03T00:00:00Z') RETURNING id`;
    expect(t).toBe(1000001);
  }, 60_000);

  async function copyDatabase(log?: (line: string) => void) {
    const { copyDatabase: copy } = await import("../server/db-copy");
    return copy(from, to, schemaSql, { log });
  }
});
