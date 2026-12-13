/**
 * Moving the whole database from one Postgres to another, once.
 *
 * The target gets the app's own schema, is emptied (the schema script seeds a few rows), and then every table the
 * two share is copied across in batches, column for column, `trades` first because other tables point at it. Each
 * table's id sequence is set past its highest id, so new rows do not collide. Every table's row count is compared
 * at the end: the copy says it is done only when they all match.
 *
 * Nothing is written to the source. A target that holds any rows at all is refused unless forced, before anything
 * is run on it, so pointing the copy at the wrong database, or running it a second time by mistake, cannot empty a
 * database that has been in use.
 */
import type { Sql } from "postgres";

export interface CopyReport {
  tables: { table: string; source: number; target: number }[];
  ok: boolean;
  ms: number;
}

const BATCH = 2000;
/** Copied first: the tables others point at. */
const FIRST = ["trades"];
/** Not copied: the target's own record of its schema. */
const SKIP = new Set(["schema_version"]);

async function tablesOf(db: Sql): Promise<string[]> {
  const rows = await db<{ table_name: string }[]>`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`;
  return rows.map((r) => r.table_name);
}

async function columnsOf(db: Sql, table: string): Promise<string[]> {
  const rows = await db<{ column_name: string }[]>`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = ${table} AND is_generated = 'NEVER' ORDER BY ordinal_position`;
  return rows.map((r) => r.column_name);
}

const count = async (db: Sql, table: string) => Number((await db.unsafe(`SELECT count(*)::bigint AS n FROM "${table}"`))[0].n);

export async function copyDatabase(from: Sql, to: Sql, schemaSql: string, opts: { force?: boolean; log?: (line: string) => void } = {}): Promise<CopyReport> {
  const log = opts.log ?? (() => {});
  const t0 = Date.now();
  // Asked first, before the schema script touches it, and of every table: an account, a coach or a setting is as
  // much someone's data as a trade.
  if (!opts.force) {
    const used: string[] = [];
    for (const table of await tablesOf(to)) if (!SKIP.has(table) && (await count(to, table)) > 0) used.push(table);
    if (used.length) throw new Error(`The target already holds data (${used.slice(0, 5).join(", ")}${used.length > 5 ? ", …" : ""}): refusing to overwrite it.`);
  }
  await to.unsafe(schemaSql);
  const theirs = new Set(await tablesOf(to));

  const ours = (await tablesOf(from)).filter((t) => theirs.has(t) && !SKIP.has(t));
  const order = [...FIRST.filter((t) => ours.includes(t)), ...ours.filter((t) => !FIRST.includes(t))];
  // Emptied in one statement, so the links between them do not stand in the way.
  if (order.length) await to.unsafe(`TRUNCATE ${order.map((t) => `"${t}"`).join(", ")} RESTART IDENTITY CASCADE`);

  for (const table of order) {
    const have = new Set(await columnsOf(to, table));
    const cols = (await columnsOf(from, table)).filter((c) => have.has(c));
    if (!cols.length) continue;
    const list = cols.map((c) => `"${c}"`).join(", ");
    let n = 0;
    // A cursor, so a large table never sits in memory whole; read as an iterator, so each batch is written before the next is asked for.
    for await (const rows of from.unsafe(`SELECT ${list} FROM "${table}"`).cursor(BATCH) as AsyncIterable<Record<string, unknown>[]>) {
      // An insert carries at most 65,534 values: wide tables go in smaller pieces.
      const per = Math.max(1, Math.floor(60_000 / cols.length));
      for (let i = 0; i < rows.length; i += per) await (to as any)`INSERT INTO ${to(table)} ${(to as any)(rows.slice(i, i + per), ...cols)}`;
      n += rows.length;
    }
    log(`${table}: ${n} rows`);
  }

  // Each serial column's sequence past its highest value, once every row is in.
  for (const table of order) {
    const serials = await to<{ column_name: string; seq: string }[]>`
      SELECT column_name, pg_get_serial_sequence(${`"${table}"`}, column_name) AS seq
        FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = ${table} AND pg_get_serial_sequence(${`"${table}"`}, column_name) IS NOT NULL`;
    for (const s of serials) await to.unsafe(`SELECT setval('${s.seq}', COALESCE((SELECT max("${s.column_name}") FROM "${table}"), 0) + 1, false)`);
  }

  const tables: CopyReport["tables"] = [];
  for (const table of order) tables.push({ table, source: await count(from, table), target: await count(to, table) });
  const ok = tables.every((t) => t.source === t.target);
  return { tables, ok, ms: Date.now() - t0 };
}

/**
 * The move as a start of the server on its host: with DB_COPY=1 and NEW_DATABASE_URL set, the server starts nothing
 * of its own (no tracker, no alerts, no routes), copies DATABASE_URL into NEW_DATABASE_URL, and then keeps answering
 * "moving" until it is started again without DB_COPY, pointing at the new database. Nothing can write to the old
 * one meanwhile, so the copy is the whole of it.
 */
export async function runCopyOnBoot(): Promise<void> {
  const { createServer } = await import("node:http");
  const postgres = (await import("postgres")).default;
  const { SCHEMA_SQL, stripLibpqOnlyParams } = await import("./storage");
  let state = "Moving the database: Edgeline is back in a few minutes.";
  const port = parseInt(process.env.PORT || "5000", 10);
  createServer((req, res) => {
    // The host's health check is answered, so the move is not cut short; everything else waits.
    res.statusCode = req.url === "/" ? 200 : 503;
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.end(state);
  }).listen({ port, host: "0.0.0.0" });
  const target = process.env.NEW_DATABASE_URL;
  if (!target) {
    state = "DB_COPY is set but NEW_DATABASE_URL is not: nothing was copied.";
    console.error(`[db-copy] ${state}`);
    return;
  }
  const from = postgres(stripLibpqOnlyParams(process.env.DATABASE_URL!), { prepare: false, max: 2, onnotice: () => {} });
  const to = postgres(stripLibpqOnlyParams(target), { prepare: false, max: 2, onnotice: () => {} });
  try {
    console.log("[db-copy] starting");
    const report = await copyDatabase(from, to, SCHEMA_SQL, { log: (line) => console.log(`[db-copy] ${line}`) });
    const bad = report.tables.filter((t) => t.source !== t.target);
    for (const t of bad) console.error(`[db-copy] MISMATCH ${t.table}: ${t.source} → ${t.target}`);
    state = report.ok
      ? `Database moved: ${report.tables.length} tables, ${report.tables.reduce((a, t) => a + t.target, 0)} rows, in ${Math.round(report.ms / 1000)}s. Point DATABASE_URL at the new database and remove DB_COPY.`
      : `The copy did not match on ${bad.map((t) => t.table).join(", ")}. The old database is untouched.`;
    console.log(`[db-copy] ${report.ok ? "DONE" : "FAILED"}: ${state}`);
  } catch (err: any) {
    state = `The copy failed: ${String(err?.message ?? err).slice(0, 300)}. The old database is untouched.`;
    console.error(`[db-copy] FAILED: ${state}`);
  } finally {
    await from.end().catch(() => {});
    await to.end().catch(() => {});
  }
}
