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
    const report = await copyDatabase();
    expect(report.ok).toBe(true);
    expect(report.tables.find((t) => t.table === "trades")).toEqual({ table: "trades", source: 2500, target: 2500 });
    expect(report.tables.find((t) => t.table === "trade_fills")?.target).toBe(1);
    const [row] = await to`SELECT body_gz FROM liq_history`;
    expect([...row.body_gz]).toEqual([0, 1, 2, 255]);
    const [{ max }] = await to`SELECT max(id) AS max FROM trades`;
    const [{ id }] = await to`INSERT INTO trades (symbol, direction, size, entry_price, entry_time) VALUES ('NEW', 'long', 1, 1, '2026-01-02T00:00:00Z') RETURNING id`;
    expect(id).toBeGreaterThan(max);
  }, 120_000);

  it("refuses a target that already holds trades", async () => {
    await expect(copyDatabase()).rejects.toThrow(/already holds trades/);
  }, 60_000);

  async function copyDatabase() {
    const { copyDatabase: copy } = await import("../server/db-copy");
    return copy(from, to, schemaSql);
  }
});
