/** The stores the features beside the journal keep: screener, calendar, portfolios, the call sheet, chat, candles and the instrument catalogue. */
import {
  binanceSymbols,
  hyperliquidSymbols,
} from "@shared/schema";
import type {
  BinanceSymbolRow,
} from "@shared/schema";
import { and, eq, desc, inArray } from "drizzle-orm";
import { gunzipSync, gzip, gzipSync } from "node:zlib";
import { promisify } from "node:util";
import { sql, db } from "./db";
import { WHOLE, changedFrom, changedSince, noteChange, type Changes } from "@shared/candle-delta";

/**
 * The allowlist, as data rather than as an environment variable.
 *
 * Sits beside `accounts` and outside DatabaseStorage for the same reason:
 * both are consulted before there is an account to scope to. Everything here
 * is owner-gated at the route, not here — this layer only stores rows.
 */
/**
 * The cached Binance pair list.
 *
 * Account-agnostic on purpose: which coins Binance lists is a fact about the
 * world, not about a journal, so one copy serves everyone and no owner scoping
 * applies. Replaced wholesale rather than diffed — a listing that vanished
 * from the feed should vanish here, and reconciling additions and removals by
 * hand is a bug surface for no benefit at this size.
 */
/** Bars read before, kept across restarts. Every call is best effort: a cache that fails is a cache that misses. */
/** The screener's rows (server/screener.ts). Global, not per account: the market is the same for everyone. */
/*
 * The big JSON blobs — a coin's month of candles, a run's table, a chart's
 * window — are kept gzipped. A month of hourly candles is 85 KB as text and
 * near 12 KB packed, and every byte read back from the database counts
 * against the host's transfer allowance (Neon's free plan allows 5 GB a
 * month; the screener alone reads every series at each boot). Rows written
 * before this keep their text, and a read takes whichever is there.
 */
const pack = (json: string): Buffer => gzipSync(Buffer.from(json, "utf8"));
/**
 * A run's own body, megabytes of it, packed off the server's thread: packed in place, every request waited behind
 * it (50 ms and more on half a core). The bytes are the same.
 */
const gzipOffThread = promisify(gzip);
const packAside = (json: string): Promise<Buffer> => gzipOffThread(Buffer.from(json, "utf8"));
const unpack = (gz: Buffer | Uint8Array | null | undefined, text: string | null | undefined): string | null => {
  if (gz && gz.length) return gunzipSync(Buffer.from(gz)).toString("utf8");
  return text && text.length ? text : null;
};

export const screenerStore = {
  async settings(): Promise<unknown> {
    const rows = await sql<{ body: string }[]>`SELECT body FROM screener_settings WHERE id = 1`;
    try {
      return rows[0] ? JSON.parse(rows[0].body) : null;
    } catch {
      return null;
    }
  },
  async saveSettings(body: unknown): Promise<void> {
    const text = JSON.stringify(body);
    await sql`INSERT INTO screener_settings (id, body) VALUES (1, ${text}) ON CONFLICT (id) DO UPDATE SET body = EXCLUDED.body`;
  },
  async latestRun(): Promise<{ id: number; at: string; tookMs: number; body: string; errors: number; universe: number; settings: string | null } | null> {
    const rows = await sql<{ id: number; at: string; took_ms: number; body: string | null; body_gz: Buffer | null; errors: number; universe: number; settings: string | null }[]>`
      SELECT id, at, took_ms, body, body_gz, errors, universe, settings FROM screener_runs ORDER BY id DESC LIMIT 1`;
    const r = rows[0];
    return r ? { id: r.id, at: r.at, tookMs: r.took_ms, body: unpack(r.body_gz, r.body) ?? "", errors: r.errors, universe: r.universe, settings: r.settings } : null;
  },
  /** The newest run at or before `target` and no older than `floor`: what "a day ago" is read from. */
  async runNear(target: string, floor: string): Promise<{ at: string; body: string } | null> {
    const rows = await sql<{ at: string; body: string | null; body_gz: Buffer | null }[]>`
      SELECT at, body, body_gz FROM screener_runs WHERE at <= ${target} AND at >= ${floor} ORDER BY at DESC LIMIT 1`;
    const r = rows[0];
    return r ? { at: r.at, body: unpack(r.body_gz, r.body) ?? "" } : null;
  },
  /** Every coin's 24h volume in the snapshot at or before `target`, no older than `tolerance`. */
  async volumesNear(target: string, tolerance: string): Promise<Map<string, number>> {
    const rows = await sql<{ coin: string; volume: number | null }[]>`
      SELECT DISTINCT ON (coin) coin, volume FROM screener_snapshots
      WHERE at <= ${target} AND at >= ${tolerance} ORDER BY coin, at DESC`;
    return new Map(rows.filter((r) => r.volume != null).map((r) => [r.coin, r.volume!]));
  },
  /** What the screener flagged and when: one row per coin and kind, for the track record. */
  async logFlags(at: string, rows: { coin: string; kind: string }[]): Promise<void> {
    if (!rows.length) return;
    await sql`INSERT INTO screener_flag_log ${sql(rows.map((r) => ({ at, coin: r.coin, kind: r.kind })))} ON CONFLICT DO NOTHING`;
  },
  async flagsSince(since: string): Promise<{ at: string; coin: string; kind: string }[]> {
    return sql<{ at: string; coin: string; kind: string }[]>`SELECT at, coin, kind FROM screener_flag_log WHERE at >= ${since} ORDER BY at`;
  },
  async saveRun(r: { at: string; tookMs: number; body: string; errors: number; universe: number; settings: string }): Promise<number> {
    const rows = await sql<{ id: number }[]>`INSERT INTO screener_runs (at, took_ms, body, body_gz, errors, universe, settings)
      VALUES (${r.at}, ${r.tookMs}, ${""}, ${await packAside(r.body)}, ${r.errors}, ${r.universe}, ${r.settings}) RETURNING id`;
    return rows[0].id;
  },
  /** The whole snapshot in one statement: a few hundred rows is one round trip, not a few hundred. */
  async saveSnapshot(at: string, rows: { coin: string; funding: number | null; openInterest: number | null; volume: number | null; mark: number | null; oracle?: number | null }[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 500) {
      const chunk = rows.slice(i, i + 500).map((r) => ({ at, coin: r.coin, funding: r.funding, open_interest: r.openInterest, volume: r.volume, mark: r.mark, oracle: r.oracle ?? null }));
      await sql`INSERT INTO screener_snapshots ${sql(chunk)} ON CONFLICT (at, coin) DO NOTHING`;
    }
  },
  /** For every coin, the snapshot at or before `target` and no older than `tolerance` before it. */
  async snapshotNear(target: string, tolerance: string): Promise<Map<string, { at: string; openInterest: number | null; mark: number | null }>> {
    const rows = await sql<{ at: string; coin: string; open_interest: number | null; mark: number | null }[]>`
      SELECT DISTINCT ON (coin) at, coin, open_interest, mark FROM screener_snapshots
      WHERE at <= ${target} AND at >= ${tolerance} ORDER BY coin, at DESC`;
    return new Map(rows.map((r) => [r.coin, { at: r.at, openInterest: r.open_interest, mark: r.mark }]));
  },
  /** Every coin's mark in the snapshots since `since`, oldest first: what the AI read's calls are priced from. */
  async marksSince(since: string, coins: string[]): Promise<{ at: string; coin: string; mark: number }[]> {
    if (!coins.length) return [];
    return sql<{ at: string; coin: string; mark: number }[]>`
      SELECT at, coin, mark FROM screener_snapshots WHERE at >= ${since} AND coin IN ${sql(coins)} AND mark IS NOT NULL ORDER BY at`;
  },
  async latestSnapshotAt(): Promise<string | null> {
    const rows = await sql<{ at: string }[]>`SELECT at FROM screener_snapshots ORDER BY at DESC LIMIT 1`;
    return rows[0]?.at ?? null;
  },
  /** Every perp in the most recent snapshot: the whole list the venue gave, filtered or not. */
  async latestSnapshot(): Promise<{ at: string; coins: { coin: string; volume: number | null; mark: number | null }[] } | null> {
    const latest = await sql<{ at: string }[]>`SELECT at FROM screener_snapshots ORDER BY at DESC LIMIT 1`;
    const at = latest[0]?.at;
    if (!at) return null;
    const rows = await sql<{ coin: string; volume: number | null; mark: number | null }[]>`SELECT coin, volume, mark FROM screener_snapshots WHERE at = ${at}`;
    return { at, coins: rows };
  },
  async snapshotsFor(coin: string, since: string): Promise<{ at: string; funding: number | null; openInterest: number | null; volume: number | null; mark: number | null; oracle: number | null }[]> {
    const rows = await sql<{ at: string; funding: number | null; open_interest: number | null; volume: number | null; mark: number | null; oracle: number | null }[]>`
      SELECT at, funding, open_interest, volume, mark, oracle FROM screener_snapshots WHERE coin = ${coin} AND at >= ${since} ORDER BY at`;
    return rows.map((r) => ({ at: r.at, funding: r.funding, openInterest: r.open_interest, volume: r.volume, mark: r.mark, oracle: r.oracle }));
  },
  /** Both of a coin's series in one statement. */
  async saveSeries(coin: string, hourly: unknown[], daily: unknown[]): Promise<void> {
    const written_at = new Date().toISOString();
    const rows = [
      { coin, interval: "1h", body: "", body_gz: pack(JSON.stringify(hourly)), written_at },
      { coin, interval: "1d", body: "", body_gz: pack(JSON.stringify(daily)), written_at },
    ];
    await sql`INSERT INTO screener_series ${sql(rows)} ON CONFLICT (coin, interval) DO UPDATE SET body = EXCLUDED.body, body_gz = EXCLUDED.body_gz, written_at = EXCLUDED.written_at`;
  },
  async series(coin: string, interval: "1h" | "1d"): Promise<string | null> {
    const rows = await sql<{ body: string | null; body_gz: Buffer | null }[]>`SELECT body, body_gz FROM screener_series WHERE coin = ${coin} AND interval = ${interval}`;
    return rows[0] ? unpack(rows[0].body_gz, rows[0].body) : null;
  },
  async seriesFor(coins: string[], interval: "1h" | "1d"): Promise<Map<string, string>> {
    if (coins.length === 0) return new Map();
    const rows = await sql<{ coin: string; body: string | null; body_gz: Buffer | null }[]>`SELECT coin, body, body_gz FROM screener_series WHERE interval = ${interval} AND coin IN ${sql(coins)}`;
    return new Map(rows.map((r) => [r.coin, unpack(r.body_gz, r.body) ?? ""]));
  },
  /** Everything but the settings, gone: a clean slate for a test. */
  async clearAll(): Promise<void> {
    await sql`DELETE FROM screener_flag_log`;
    await sql`DELETE FROM screener_snapshots`;
    await sql`DELETE FROM screener_runs`;
    await sql`DELETE FROM screener_series`;
  },
  /** One run's fine liquidation map, every coin that had positions in it. */
  async saveLiqHistory(at: string, accounts: number, rows: { coin: string; mark: number; cells: unknown }[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200).map((r) => ({ at, coin: r.coin, mark: r.mark, accounts, body_gz: pack(JSON.stringify(r.cells)) }));
      await sql`INSERT INTO liq_history ${sql(chunk)} ON CONFLICT (coin, at) DO NOTHING`;
    }
  },
  /** A coin's fine liquidation maps after `since`, oldest first. */
  async liqHistory(coin: string, since: string): Promise<{ at: string; mark: number; accounts: number; body: string }[]> {
    const rows = await sql<{ at: string; mark: number; accounts: number; body_gz: Buffer }[]>`
      SELECT at, mark, accounts, body_gz FROM liq_history WHERE coin = ${coin} AND at > ${since} ORDER BY at`;
    return rows.map((r) => ({ at: r.at, mark: r.mark, accounts: r.accounts, body: unpack(r.body_gz, null) ?? "[]" }));
  },
  async pruneLiqHistory(before: string): Promise<void> {
    await sql`DELETE FROM liq_history WHERE at < ${before}`;
  },
  /**
   * Snapshots older than `before` thinned to one per `stepMs` (the first of each step kept). The table grows by a
   * few hundred rows an hour and is the largest there is; what reads the older part of it (the week-ago volume,
   * the coin's 60-day chart, the track record, which fills gaps from the hourly candles) does not need every hour.
   * Returns how many snapshots were dropped.
   */
  async thinSnapshots(before: string, stepMs: number): Promise<number> {
    const rows = await sql<{ at: string }[]>`SELECT DISTINCT at FROM screener_snapshots WHERE at < ${before} ORDER BY at`;
    const drop = thinStamps(
      rows.map((r) => r.at),
      stepMs,
    );
    for (let i = 0; i < drop.length; i += 200) await sql`DELETE FROM screener_snapshots WHERE at IN ${sql(drop.slice(i, i + 200))}`;
    return drop.length;
  },
  /** Snapshots and runs older than their windows, gone. Series are one row per coin and replace themselves. */
  async prune(before: string, runsBefore = before): Promise<void> {
    await sql`DELETE FROM screener_snapshots WHERE at < ${before}`;
    await sql`DELETE FROM screener_flag_log WHERE at < ${before}`;
    // The latest run stays however old it is: it is the one the page shows until the next update.
    await sql`DELETE FROM screener_runs WHERE at < ${runsBefore} AND id < (SELECT max(id) FROM screener_runs)`;
  },
};

/** The stamps to drop so that one is left per `stepMs`: the first of each step stays. In order. */
export function thinStamps(stamps: string[], stepMs: number): string[] {
  const kept = new Set<number>();
  const drop: string[] = [];
  for (const at of stamps.slice().sort()) {
    const ms = Date.parse(at);
    if (!Number.isFinite(ms)) continue;
    const step = Math.floor(ms / stepMs);
    if (kept.has(step)) drop.push(at);
    else kept.add(step);
  }
  return drop;
}

export const calendarStore = {
  /** A source's events from `from` on replaced by what it just gave: a release moved or dropped is not kept. */
  async replace(kind: string, from: string, events: { id: string; kind: string; title: string; tag: string; at: string; impact: string; session?: string; forecast?: string | null; previous?: string | null }[]): Promise<void> {
    const fetched_at = new Date().toISOString();
    await sql.begin(async (tx: any) => {
      await tx`DELETE FROM calendar_events WHERE kind = ${kind} AND at >= ${from}`;
      if (events.length) {
        const rows = events.map((e) => ({ id: e.id, kind: e.kind, title: e.title, tag: e.tag, at: e.at, impact: e.impact, session: e.session ?? null, forecast: e.forecast ?? null, previous: e.previous ?? null, fetched_at }));
        await tx`INSERT INTO calendar_events ${tx(rows)} ON CONFLICT (id) DO UPDATE SET at = EXCLUDED.at, impact = EXCLUDED.impact, forecast = EXCLUDED.forecast, previous = EXCLUDED.previous, fetched_at = EXCLUDED.fetched_at`;
      }
    });
  },
  async between(from: string, to: string): Promise<{ id: string; kind: string; title: string; tag: string; at: string; impact: string; session: string | null; forecast: string | null; previous: string | null }[]> {
    return sql`SELECT id, kind, title, tag, at, impact, session, forecast, previous FROM calendar_events WHERE at >= ${from} AND at <= ${to} ORDER BY at` as any;
  },
  async lastFetchedAt(): Promise<string | null> {
    const rows = await sql<{ fetched_at: string }[]>`SELECT max(fetched_at) AS fetched_at FROM calendar_events`;
    return rows[0]?.fetched_at ?? null;
  },
  async prune(before: string): Promise<void> {
    await sql`DELETE FROM calendar_events WHERE at < ${before}`;
  },
};

export const screenerAiStore = {
  async save(r: { at: string; runId: number | null; model: string; body: string | null; error: string | null }): Promise<number> {
    const rows = await sql<{ id: number }[]>`INSERT INTO screener_ai (at, run_id, model, body, error) VALUES (${r.at}, ${r.runId}, ${r.model}, ${r.body}, ${r.error}) RETURNING id`;
    return rows[0].id;
  },
  /** The reads that came back with a body, since `since`, oldest first. */
  async since(since: string): Promise<{ id: number; at: string; body: string }[]> {
    return sql<{ id: number; at: string; body: string }[]>`SELECT id, at, body FROM screener_ai WHERE at >= ${since} AND body IS NOT NULL ORDER BY at`;
  },
  async latest(): Promise<{ id: number; at: string; runId: number | null; model: string | null; body: string | null; error: string | null } | null> {
    const rows = await sql<{ id: number; at: string; run_id: number | null; model: string | null; body: string | null; error: string | null }[]>`SELECT id, at, run_id, model, body, error FROM screener_ai ORDER BY id DESC LIMIT 1`;
    const r = rows[0];
    return r ? { id: r.id, at: r.at, runId: r.run_id, model: r.model, body: r.body, error: r.error } : null;
  },
};

/**
 * The owner's chat: conversations and their messages. A message's content is
 * kept exactly as the model's API gave or took it (text, tool calls, tool
 * results, the model's own thinking blocks), because the next request has to
 * send the history back unchanged.
 */
/** Sigil Core's days: every snapshot, the change record of each, the value history and what is known of each asset. One fund, the owner's. */
export const sigilStore = {
  async snapshot(day: string): Promise<string | null> {
    const rows = await sql<{ body: string }[]>`SELECT body FROM sigil_snapshots WHERE day = ${day}`;
    return rows[0]?.body ?? null;
  },
  async latest(): Promise<{ day: string; body: string } | null> {
    const rows = await sql<{ day: string; body: string }[]>`SELECT day, body FROM sigil_snapshots ORDER BY day DESC LIMIT 1`;
    return rows[0] ?? null;
  },
  /** The newest snapshot of a day before this one: what a day is compared with. */
  async before(day: string): Promise<{ day: string; body: string } | null> {
    const rows = await sql<{ day: string; body: string }[]>`SELECT day, body FROM sigil_snapshots WHERE day < ${day} ORDER BY day DESC LIMIT 1`;
    return rows[0] ?? null;
  },
  /** A day's snapshot, change record and history point, all or none; the history keeps its newest `keep` days. */
  async saveDay(d: { day: string; capturedAt: string; snapshot: string; change: string; value: number; count: number; keep: number }): Promise<void> {
    await sql.begin(async (tx: any) => {
      await tx`INSERT INTO sigil_snapshots (day, captured_at, body) VALUES (${d.day}, ${d.capturedAt}, ${d.snapshot}) ON CONFLICT (day) DO UPDATE SET captured_at = EXCLUDED.captured_at, body = EXCLUDED.body`;
      await tx`INSERT INTO sigil_changes (day, body) VALUES (${d.day}, ${d.change}) ON CONFLICT (day) DO UPDATE SET body = EXCLUDED.body`;
      await tx`INSERT INTO sigil_history (day, value, count) VALUES (${d.day}, ${d.value}, ${d.count}) ON CONFLICT (day) DO UPDATE SET value = EXCLUDED.value, count = EXCLUDED.count`;
      await tx`DELETE FROM sigil_history WHERE day NOT IN (SELECT day FROM sigil_history ORDER BY day DESC LIMIT ${d.keep})`;
    });
  },
  /** Every snapshot kept, oldest first: a position's price and amount day by day. */
  async snapshots(): Promise<{ day: string; body: string }[]> {
    return sql<{ day: string; body: string }[]>`SELECT day, body FROM sigil_snapshots ORDER BY day`;
  },
  async putSnapshot(day: string, capturedAt: string, body: string): Promise<void> {
    await sql`INSERT INTO sigil_snapshots (day, captured_at, body) VALUES (${day}, ${capturedAt}, ${body}) ON CONFLICT (day) DO UPDATE SET captured_at = EXCLUDED.captured_at, body = EXCLUDED.body`;
  },
  async putChange(day: string, body: string): Promise<void> {
    await sql`INSERT INTO sigil_changes (day, body) VALUES (${day}, ${body}) ON CONFLICT (day) DO UPDATE SET body = EXCLUDED.body`;
  },
  async change(day: string): Promise<string | null> {
    const rows = await sql<{ body: string }[]>`SELECT body FROM sigil_changes WHERE day = ${day}`;
    return rows[0]?.body ?? null;
  },
  /** The day of the latest snapshot alone, without its body. */
  async latestDay(): Promise<string | null> {
    const rows = await sql<{ day: string }[]>`SELECT day FROM sigil_snapshots ORDER BY day DESC LIMIT 1`;
    return rows[0]?.day ?? null;
  },
  /** The changes, newest first; from `since` (a day, inclusive) on when given. */
  async changes(since?: string): Promise<string[]> {
    const rows = since
      ? await sql<{ body: string }[]>`SELECT body FROM sigil_changes WHERE day >= ${since} ORDER BY day DESC`
      : await sql<{ body: string }[]>`SELECT body FROM sigil_changes ORDER BY day DESC`;
    return rows.map((r) => r.body);
  },
  async putHistory(day: string, value: number, count: number): Promise<void> {
    await sql`INSERT INTO sigil_history (day, value, count) VALUES (${day}, ${value}, ${count}) ON CONFLICT (day) DO UPDATE SET value = EXCLUDED.value, count = EXCLUDED.count`;
  },
  async history(): Promise<{ date: string; valueUsd: number; positionCount: number }[]> {
    const rows = await sql<{ day: string; value: number; count: number }[]>`SELECT day, value, count FROM sigil_history ORDER BY day`;
    return rows.map((r) => ({ date: r.day, valueUsd: Number(r.value), positionCount: Number(r.count) }));
  },
  async assets(): Promise<Record<string, string>> {
    const rows = await sql<{ symbol: string; body: string }[]>`SELECT symbol, body FROM sigil_assets`;
    return Object.fromEntries(rows.map((r) => [r.symbol, r.body]));
  },
  async putAsset(symbol: string, body: string): Promise<void> {
    await sql`INSERT INTO sigil_assets (symbol, body) VALUES (${symbol}, ${body}) ON CONFLICT (symbol) DO UPDATE SET body = EXCLUDED.body`;
  },
  async meta(key: string): Promise<string | null> {
    const rows = await sql<{ body: string }[]>`SELECT body FROM sigil_meta WHERE key = ${key}`;
    return rows[0]?.body ?? null;
  },
  async putMeta(key: string, body: string): Promise<void> {
    await sql`INSERT INTO sigil_meta (key, body) VALUES (${key}, ${body}) ON CONFLICT (key) DO UPDATE SET body = EXCLUDED.body`;
  },
  /** Everything gone: for the tests. */
  async clear(): Promise<void> {
    await sql`TRUNCATE sigil_snapshots, sigil_changes, sigil_history, sigil_assets, sigil_meta`;
  },
};

/** A value a day, for anything followed: a typed position's ("typed", its id), the Lulo deposit's ("lulo", the account). */
export const followedValues = {
  async put(kind: string, key: string, day: string, value: number): Promise<void> {
    await sql`INSERT INTO followed_values (kind, key, day, value) VALUES (${kind}, ${key}, ${day}, ${value}) ON CONFLICT (kind, key, day) DO UPDATE SET value = EXCLUDED.value`;
  },
  async list(kind: string, key: string, limit = 400): Promise<{ day: string; value: number }[]> {
    const rows = await sql<{ day: string; value: number }[]>`SELECT day, value FROM followed_values WHERE kind = ${kind} AND key = ${key} ORDER BY day DESC LIMIT ${limit}`;
    return rows.reverse().map((r) => ({ day: r.day, value: Number(r.value) }));
  },
  async remove(kind: string, key: string, day?: string): Promise<void> {
    if (day) await sql`DELETE FROM followed_values WHERE kind = ${kind} AND key = ${key} AND day = ${day}`;
    else await sql`DELETE FROM followed_values WHERE kind = ${kind} AND key = ${key}`;
  },
};

/** Positions the owner keeps by hand: a name, what went in, and a value typed whenever one is known. */
export const typedPositions = {
  async list(userId: number): Promise<{ id: number; name: string; entryUsd: number | null; group: string | null; createdAt: string }[]> {
    const rows = await sql<{ id: number; name: string; entry_usd: number | null; grp: string | null; created_at: string }[]>`SELECT id, name, entry_usd, grp, created_at FROM typed_positions WHERE user_id = ${userId} ORDER BY id`;
    return rows.map((r) => ({ id: r.id, name: r.name, entryUsd: r.entry_usd == null ? null : Number(r.entry_usd), group: r.grp, createdAt: r.created_at }));
  },
  async create(userId: number, name: string, entryUsd: number | null, group: string | null = null): Promise<number> {
    const rows = await sql<{ id: number }[]>`INSERT INTO typed_positions (user_id, name, entry_usd, grp, created_at) VALUES (${userId}, ${name}, ${entryUsd}, ${group}, ${new Date().toISOString()}) RETURNING id`;
    return rows[0].id;
  },
  async update(userId: number, id: number, name: string, entryUsd: number | null): Promise<boolean> {
    const rows = await sql`UPDATE typed_positions SET name = ${name}, entry_usd = ${entryUsd} WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
    return rows.length > 0;
  },
  async remove(userId: number, id: number): Promise<boolean> {
    const rows = await sql`DELETE FROM typed_positions WHERE id = ${id} AND user_id = ${userId} RETURNING id`;
    if (rows.length) await followedValues.remove("typed", String(id));
    return rows.length > 0;
  },
};

/** The day's plan levels: each account's own, a row a day and symbol. */
export const planLevelsStore = {
  async day(userId: number, day: string): Promise<{ symbol: string; levels: string; updatedAt: string }[]> {
    const rows = await sql<{ symbol: string; levels: string; updated_at: string }[]>`SELECT symbol, levels, updated_at FROM plan_levels WHERE user_id = ${userId} AND day = ${day} ORDER BY updated_at DESC`;
    return rows.map((r) => ({ symbol: r.symbol, levels: r.levels, updatedAt: r.updated_at }));
  },
  async put(userId: number, day: string, symbol: string, levels: string, updatedAt: string): Promise<void> {
    await sql`INSERT INTO plan_levels (user_id, day, symbol, levels, updated_at) VALUES (${userId}, ${day}, ${symbol}, ${levels}, ${updatedAt})
      ON CONFLICT (user_id, day, symbol) DO UPDATE SET levels = EXCLUDED.levels, updated_at = EXCLUDED.updated_at`;
  },
  async remove(userId: number, day: string, symbol: string): Promise<void> {
    await sql`DELETE FROM plan_levels WHERE user_id = ${userId} AND day = ${day} AND symbol = ${symbol}`;
  },
};

/** The account's chart state: each setting's latest value, newest first; `since` for the ones changed after it. */
export const chartStateStore = {
  async list(userId: number, since?: string): Promise<{ key: string; body: string; updatedAt: string }[]> {
    const rows = since
      ? await sql<{ key: string; body: string; updated_at: string }[]>`SELECT key, body, updated_at FROM chart_state WHERE user_id = ${userId} AND updated_at > ${since} ORDER BY updated_at`
      : await sql<{ key: string; body: string; updated_at: string }[]>`SELECT key, body, updated_at FROM chart_state WHERE user_id = ${userId} ORDER BY updated_at`;
    return rows.map((r) => ({ key: r.key, body: r.body, updatedAt: r.updated_at }));
  },
  async count(userId: number): Promise<number> {
    const [r] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM chart_state WHERE user_id = ${userId}`;
    return r?.n ?? 0;
  },
  async put(userId: number, key: string, body: string, updatedAt: string): Promise<void> {
    await sql`INSERT INTO chart_state (user_id, key, body, updated_at) VALUES (${userId}, ${key}, ${body}, ${updatedAt})
      ON CONFLICT (user_id, key) DO UPDATE SET body = EXCLUDED.body, updated_at = EXCLUDED.updated_at`;
  },
};

/** The Astekz portfolio's days, one good read each, and how the latest attempt went. */
/**
 * A number that moves with every write to the Call Sheet, the candles apart from the rest: what the page has is
 * still current while it holds the same number, so the server can answer from what it built last time. It starts
 * at the clock, so a restart never matches a number an old page holds.
 */
export const callSheetGen = { docs: Date.now(), candles: Date.now(), posts: Date.now() };
/**
 * Written by the server on its own clock and held by no page: the live Propr record is saved on every pass while a
 * position is on (its price moves), three times a minute. It is read by name, never through the number, so it
 * leaves the number alone: everything built once per change stays built.
 */
const OFF_SHEET = new Set(["meta/proprLive", "meta/hlCoach", "meta/ownitLive"]);
const bumpGen = (collection: string, id?: string) => {
  // The server's own saved bars are not the Call Sheet's: no page holds them.
  if (collection.startsWith("playbook") || collection === "bars" || OFF_SHEET.has(`${collection}/${id}`)) return;
  if (collection === "candles") callSheetGen.candles++;
  // The posts waiting to be read are not on the page: storing one leaves what the page holds current.
  else if (collection === "posts") callSheetGen.posts++;
  else callSheetGen.docs++;
};
/**
 * Documents read over and over between writes, kept here: the settings under "meta" (asked for with every live
 * price) and the candle documents (read back before each one is extended). A write goes through to what is kept.
 * The settings are read again after a minute in case they were changed straight in the database.
 */
type KeptDoc = { body: string; version: number; updatedAt: string } | null;
/** `object`: the body is known to be the text of a JSON object, so it can be set into a larger JSON text as it is. */
const keptDocs = new Map<string, { at: number; doc: KeptDoc; object?: boolean }>();
/** True for the text of a JSON object: what every document written through here is, and a row put in by hand may not be. */
const isObjectText = (body: string): boolean => {
  try {
    const v = JSON.parse(body);
    return v != null && typeof v === "object" && !Array.isArray(v);
  } catch {
    return false;
  }
};
const KEPT = (collection: string) => collection === "meta" || collection === "candles";
// A ceiling on what is held: about 24 MB of text, and so many documents.
const keptFull = (more: number) => keptBytes + more > 24_000_000 || keptDocs.size > 600;
let keptBytes = 0;
const dropDoc = (key: string) => {
  keptBytes -= keptDocs.get(key)?.doc?.body.length ?? 0;
  keptDocs.delete(key);
};
const keepDoc = (collection: string, id: string, doc: KeptDoc, object = false) => {
  const key = `${collection}/${id}`;
  dropDoc(key);
  // Past the ceiling everything is let go and read again as asked for.
  if (keptFull(doc?.body.length ?? 0)) {
    keptDocs.clear();
    keptBytes = 0;
  }
  keptBytes += doc?.body.length ?? 0;
  keptDocs.set(key, { at: Date.now(), doc, object });
};
/**
 * From which bar on each symbol's quarter-hour candles changed, by the number of the write: what lets a tab be sent
 * only that (shared/candle-delta.ts). A few numbers a symbol, no bars. Known from `candlesKnownFrom` on: a number
 * from before this process started, or before the list was let go, is answered with everything.
 */
const candleChanges = new Map<string, Changes>();
let candlesKnownFrom = callSheetGen.candles;
const forgetChanges = () => {
  candleChanges.clear();
  candlesKnownFrom = callSheetGen.candles;
};
/**
 * Called with the write's number already given out, and before what is kept is replaced: that is what the write is
 * compared with, unless it is known to have missed one (`whole`). True when the body was read here and is the text of
 * a JSON object.
 */
const noteCandles = (id: string, body: string | null, whole = false): boolean => {
  if (id.includes("@")) return false;
  let from = WHOLE;
  let object = false;
  const prev = keptDocs.get(`candles/${id}`)?.doc;
  try {
    if (prev && body) {
      const now = JSON.parse(body);
      object = now != null && typeof now === "object" && !Array.isArray(now);
      if (!whole) from = changedFrom(JSON.parse(prev.body), now);
    }
  } catch {
    /* not a document that can be compared: it goes whole */
  }
  const list = candleChanges.get(id) ?? [];
  noteChange(list, callSheetGen.candles, from);
  candleChanges.set(id, list);
  if (candleChanges.size > 600) forgetChanges();
  return object;
};
/**
 * The version and time of every candle document as this server last knew the database to hold it: from its own
 * writes, and from each look at the database while another server may still be writing (callSheetStore.seeCandles).
 * A row that says otherwise was written by someone else.
 */
const candleRows = new Map<string, string>();
/** Moves each time a look finds another server's write. */
let candleLooks = 0;
/** The symbols whose candles were written after a number; null when that is not known. */
export const candlesChangedAfter = (since: number): string[] | null =>
  since < candlesKnownFrom || since > callSheetGen.candles ? null : Array.from(candleChanges.keys()).filter((id) => candleFrom(id, since) != null);
export const candleFrom = (id: string, since: number): number | null => changedSince(candleChanges.get(id) ?? [], since);
/** The Call Sheet's documents. The owner's alone, like Sigil's: one set, no account column. */
export const callSheetStore = {
  async videoReviewIndex() {
    return sql<{id:string; title:string}[]>`SELECT id,body::json->>'title' AS title
      FROM call_sheet_docs WHERE collection='videoReviews' ORDER BY updated_at DESC`;
  },
  async addVideoReview(id: string, body: string) {
    const rows = await sql`INSERT INTO call_sheet_docs (collection,id,body,updated_at)
      VALUES ('videoReviews',${id},${body},${new Date().toISOString()})
      ON CONFLICT (collection,id) DO NOTHING RETURNING id`;
    return rows.length === 1;
  },
  async reserveComparison(id: string, day: string, origin: "shadow" | "manual") {
    // At most one winner across processes. On a slot race the next tick
    // can pick the next free slot. Never retry a claimed post.
    const rows = await sql`INSERT INTO intake_comparisons (post_id,day,slot,origin)
      SELECT ${id},${day},n,${origin} FROM generate_series(1,100) n
      WHERE NOT EXISTS (SELECT 1 FROM intake_comparisons WHERE day=${day} AND slot=n)
      ORDER BY n LIMIT 1 ON CONFLICT DO NOTHING RETURNING post_id`;
    return rows.length === 1;
  },
  async finishComparison(id: string, result: string | null) {
    await sql`UPDATE intake_comparisons SET status=${result == null ? "failed" : "done"}, result=${result}
      WHERE post_id=${id} AND status='reserved'`;
  },
  async comparisonHistory(since: string) {
    return sql<{post_id:string; day:string; origin:string; status:string; result:string|null}[]>`
      SELECT post_id, day, origin, status, result FROM intake_comparisons
      WHERE day >= ${since} ORDER BY day DESC,slot DESC`;
  },
  async appendEvidence(id: string, key: string, body: string) {
    await sql`INSERT INTO intake_evidence (post_id,event_key,body)
      VALUES (${id},${key},${body}) ON CONFLICT (post_id,event_key) DO NOTHING`;
  },
  // Advisory data stays outside the page generation and all trading collections.
  async saveReviewOnce(key: string, body: string) {
    await sql`INSERT INTO call_sheet_docs (collection,id,body,updated_at)
      VALUES ('playbookReviews',${key},${body},${new Date().toISOString()})
      ON CONFLICT (collection,id) DO NOTHING`;
  },
  async reserveReview(day: string, limit: number) {
    const rows = await sql`INSERT INTO call_sheet_docs (collection,id,body,updated_at)
      VALUES ('playbookUsage',${day},'{}',${new Date().toISOString()})
      ON CONFLICT (collection,id) DO UPDATE SET version = call_sheet_docs.version + 1
      WHERE call_sheet_docs.version < ${limit} RETURNING version`;
    return rows.length > 0;
  },
  /** `fresh` asks the database itself, not what this server kept: for a document another server may have written since. */
  async get(collection: string, id: string, fresh = false): Promise<{ body: string; version: number; updatedAt: string } | null> {
    const kept = !fresh && KEPT(collection) ? keptDocs.get(`${collection}/${id}`) : undefined;
    if (kept && (collection === "candles" || Date.now() - kept.at < 60_000)) return kept.doc;
    const gen = callSheetGen.candles;
    const rows = await sql<{ body: string; version: number; updated_at: string }[]>`SELECT body, version, updated_at FROM call_sheet_docs WHERE collection = ${collection} AND id = ${id}`;
    const doc = rows[0] ? { body: rows[0].body, version: rows[0].version, updatedAt: rows[0].updated_at } : null;
    // Candles read while others were written may be the ones just replaced: not kept over them.
    if (KEPT(collection) && (collection !== "candles" || callSheetGen.candles === gen)) keepDoc(collection, id, doc);
    return doc;
  },
  /** The candle documents of these symbols, by id: what is kept, and the rest in one query (after a start that is all of them). */
  async candleBodies(ids: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const takeKept = () => ids.forEach((id) => {
      const doc = keptDocs.get(`candles/${id}`)?.doc;
      if (doc) out.set(id, doc.body);
    });
    takeKept();
    const missing = ids.filter((id) => !keptDocs.has(`candles/${id}`));
    if (!missing.length) return out;
    const gen = callSheetGen.candles;
    const rows = await sql<{ id: string; body: string; version: number; updated_at: string }[]>`SELECT id, body, version, updated_at FROM call_sheet_docs WHERE collection = 'candles' AND id IN ${sql(missing)}`;
    for (const r of rows) {
      out.set(r.id, r.body);
      // As in `get`: read while others were written, it is not kept. Nor over what is kept by now, nor past the ceiling.
      if (callSheetGen.candles === gen && !keptDocs.has(`candles/${r.id}`) && !keptFull(r.body.length)) keepDoc("candles", r.id, { body: r.body, version: r.version, updatedAt: r.updated_at });
    }
    // One written meanwhile is newer than the row read here.
    takeKept();
    return out;
  },
  /**
   * The same documents, each as the text of a JSON object, to be set into a larger JSON text as it stands: the page's
   * answer is all of them in one object, and reading every one into numbers only to write the same text out again
   * was most of the time it took to build. A document written through `set` was read once there, to see what changed;
   * one read from the database is read once here; after that its text is trusted for as long as it is kept. One that
   * is not an object (a row put in by hand) is the empty object, as it always was.
   */
  async candleTexts(ids: string[]): Promise<Map<string, string>> {
    const out = await this.candleBodies(ids);
    for (const [id, body] of Array.from(out)) {
      const kept = keptDocs.get(`candles/${id}`);
      const same = kept?.doc?.body === body;
      if (same && kept.object) continue;
      if (!isObjectText(body)) out.set(id, "{}");
      else if (same) kept.object = true;
    }
    return out;
  },
  /** The posts still to be read: new, or failed. Chosen in the database, so the read ones never leave it. */
  async postsWaiting(): Promise<{ id: string; body: string; version: number }[]> {
    return sql<{ id: string; body: string; version: number }[]>`SELECT id, body, version FROM call_sheet_docs WHERE collection = 'posts' AND (body LIKE '%"status":"new"%' OR body LIKE '%"status":"failed"%') ORDER BY id`;
  },
  /** Keep a post only if that message is not kept yet, in one step. Returns whether it was. */
  async addPost(id: string, body: string, now: string): Promise<boolean> {
    const rows = await sql`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES ('posts', ${id}, ${body}, 1, ${now})
      ON CONFLICT (collection, id) DO NOTHING RETURNING id`;
    if (rows.length) bumpGen("posts", id);
    return rows.length > 0;
  },
  /** A richer embed arriving during inference must stay queued. */
  async finishPost(id: string, version: number, body: string, now: string) {
    const rows = await sql`UPDATE call_sheet_docs SET body = ${body}, updated_at = ${now}, version = version + 1
      WHERE collection = 'posts' AND id = ${id} AND version = ${version} RETURNING id`;
    if (rows.length) bumpGen("posts", id);
    return rows.length > 0;
  },
  /** How many posts stand at each status, counted in the database. */
  async postCounts(): Promise<Record<string, number>> {
    const rows = await sql<{ st: string | null; n: number }[]>`SELECT substring(body from '"status":"([a-z-]+)"') AS st, count(*)::int AS n FROM call_sheet_docs WHERE collection = 'posts' GROUP BY 1`;
    const out: Record<string, number> = {};
    rows.forEach((r) => (out[r.st ?? "new"] = (out[r.st ?? "new"] ?? 0) + r.n));
    return out;
  },
  async list(collection: string, since?: string): Promise<{ id: string; body: string; version: number; updatedAt: string }[]> {
    const rows = since
      ? await sql<{ id: string; body: string; version: number; updated_at: string }[]>`SELECT id, body, version, updated_at FROM call_sheet_docs WHERE collection = ${collection} AND updated_at > ${since} ORDER BY id`
      : await sql<{ id: string; body: string; version: number; updated_at: string }[]>`SELECT id, body, version, updated_at FROM call_sheet_docs WHERE collection = ${collection} ORDER BY id`;
    return rows.map((r) => ({ id: r.id, body: r.body, version: r.version, updatedAt: r.updated_at }));
  },
  async ids(collection: string): Promise<{ id: string; version: number; updatedAt: string }[]> {
    const rows = await sql<{ id: string; version: number; updated_at: string }[]>`SELECT id, version, updated_at FROM call_sheet_docs WHERE collection = ${collection} ORDER BY id`;
    return rows.map((r) => ({ id: r.id, version: r.version, updatedAt: r.updated_at }));
  },
  async set(collection: string, id: string, body: string, updatedAt: string): Promise<number> {
    const rows = await sql<{ version: number }[]>`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES (${collection}, ${id}, ${body}, 1, ${updatedAt})
      ON CONFLICT (collection, id) DO UPDATE SET body = EXCLUDED.body, version = call_sheet_docs.version + 1, updated_at = EXCLUDED.updated_at RETURNING version`;
    // Written, it always says its version. Asked in the moment the connections drop, it can come back with nothing though it never ran.
    if (!rows[0]) throw new Error(`${collection}/${id} was not saved`);
    bumpGen(collection, id);
    // Not the version after the one known here, or what is kept is not that one: it may be a document no tab was told of
    // (another server's, or this very write, read back before its answer came). The change is then the whole of it, not
    // what differs from that.
    const known = candleRows.get(id);
    const prev = collection === "candles" ? keptDocs.get(`candles/${id}`)?.doc : undefined;
    const isKnown = !prev || `${prev.version}:${prev.updatedAt}` === known;
    const between = collection === "candles" && (!isKnown || rows[0].version !== (parseInt(known ?? "0", 10) || 0) + 1);
    if (collection === "candles") candleRows.set(id, `${rows[0].version}:${updatedAt}`);
    const object = collection === "candles" && noteCandles(id, body, between);
    // Two writes of one symbol can be answered in the other order: the later one is then not put back, but read again.
    if (prev && prev.version >= rows[0].version) dropDoc(`candles/${id}`);
    else if (KEPT(collection)) keepDoc(collection, id, { body, version: rows[0].version, updatedAt }, object);
    return rows[0].version;
  },
  /** Whether there is such a document. Asked where a read came back with none: in the moment the connections drop that can happen though it never ran, and this always has a row to answer with. */
  async has(collection: string, id: string): Promise<boolean> {
    const [says] = await sql<{ there: boolean }[]>`SELECT EXISTS (SELECT 1 FROM call_sheet_docs WHERE collection = ${collection} AND id = ${id}) AS there`;
    if (typeof says?.there !== "boolean") throw new Error(`${collection}/${id} could not be read`);
    return says.there;
  },
  /** Write a document only over the version it was read at (0: only if there is none). The version it has then, or null when another write came first. */
  async setAt(collection: "meta", id: string, version: number, body: string, updatedAt: string): Promise<number | null> {
    const rows = version
      ? await sql<{ version: number }[]>`UPDATE call_sheet_docs SET body = ${body}, version = version + 1, updated_at = ${updatedAt} WHERE collection = ${collection} AND id = ${id} AND version = ${version} RETURNING version`
      : await sql<{ version: number }[]>`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES (${collection}, ${id}, ${body}, 1, ${updatedAt}) ON CONFLICT (collection, id) DO NOTHING RETURNING version`;
    dropDoc(`${collection}/${id}`);
    if (rows[0]) bumpGen(collection, id);
    return rows[0]?.version ?? null;
  },
  async remove(collection: string, id: string): Promise<boolean> {
    const rows = await sql`DELETE FROM call_sheet_docs WHERE collection = ${collection} AND id = ${id} RETURNING id`;
    bumpGen(collection, id);
    if (collection === "candles") {
      noteCandles(id, null);
      candleRows.delete(id);
    }
    dropDoc(`${collection}/${id}`);
    return rows.length > 0;
  },
  /**
   * What these collections hold, without reading a document: every name with its version and time, as one short
   * hash. Two that are equal are the same documents: every write moves a version, a delete takes a name away.
   * `exceptMeta` are settings left out of it.
   */
  async stamp(collections: string[], exceptMeta: string[] = []): Promise<string> {
    const rows = await sql<{ h: string }[]>`SELECT md5(coalesce(string_agg(collection || '/' || id || ':' || version || ':' || updated_at, ',' ORDER BY collection, id), '')) AS h
      FROM call_sheet_docs WHERE collection IN ${sql(collections)} AND NOT (collection = 'meta' AND id IN ${sql(["", ...exceptMeta])})`;
    return rows[0]?.h ?? "";
  },
  /**
   * A look at the candles for another server's writes (the one a deploy is replacing goes on writing for a while):
   * every document's version and time, no document read, against what this server knows it wrote or last saw. Its
   * own writes are not news: before, each one let go of every kept document and of the list of changes, and every
   * open tab downloaded all the candles again. A document someone else wrote, added or took away is let go alone and
   * noted as changed whole, so a tab is still sent only those. Answers a mark that moves when something was found.
   * In doubt it is found: a write of this server's own that lands during the look may be taken for another's.
   */
  async seeCandles(): Promise<string> {
    const rows = await sql<{ id: string; version: number; updated_at: string }[]>`SELECT id, version, updated_at FROM call_sheet_docs WHERE collection = 'candles'`;
    const now = new Map(rows.map((r) => [r.id, `${r.version}:${r.updated_at}`]));
    const news = Array.from(new Set([...Array.from(now.keys()), ...Array.from(candleRows.keys())])).filter((id) => now.get(id) !== candleRows.get(id));
    if (!news.length && candleLooks) return String(candleLooks);
    // The number moves first: a read under way is not kept, and the changes are noted under the new one.
    callSheetGen.candles++;
    for (const id of news) {
      dropDoc(`candles/${id}`);
      noteCandles(id, null);
      const row = now.get(id);
      if (row == null) candleRows.delete(id);
      else candleRows.set(id, row);
    }
    return String(++candleLooks);
  },
  /**
   * Another server wrote to the database (the one a deploy is replacing): what this one read and built is let go,
   * as after a write of its own. The number moves, so a read under way is not kept either.
   */
  reread(what: "docs" | "candles"): void {
    if (what === "docs") return void callSheetGen.docs++;
    callSheetGen.candles++;
    Array.from(keptDocs.keys()).forEach((key) => key.startsWith("candles/") && dropDoc(key));
    forgetChanges();
  },
  async count(): Promise<Record<string, number>> {
    const rows = await sql<{ collection: string; n: number }[]>`SELECT collection, count(*)::int AS n FROM call_sheet_docs GROUP BY collection`;
    const out: Record<string, number> = {};
    rows.forEach((r) => (out[r.collection] = r.n));
    return out;
  },
  async clear(): Promise<void> {
    await sql`TRUNCATE call_sheet_docs`;
    keptDocs.clear();
    keptBytes = 0;
    bumpGen("posts");
    bumpGen("docs");
    bumpGen("candles");
    forgetChanges();
    candleRows.clear();
  },
};

export const astekzStore = {
  async save(day: string, at: string, body: string): Promise<void> {
    await sql`INSERT INTO astekz_snapshots (day, at, body) VALUES (${day}, ${at}, ${body}) ON CONFLICT (day) DO UPDATE SET at = EXCLUDED.at, body = EXCLUDED.body`;
  },
  async all(limit = 400): Promise<{ day: string; at: string; body: string }[]> {
    const rows = await sql<{ day: string; at: string; body: string }[]>`SELECT day, at, body FROM astekz_snapshots ORDER BY day DESC LIMIT ${limit}`;
    return rows.reverse();
  },
  async tried(at: string, error: string | null): Promise<void> {
    await sql`INSERT INTO astekz_status (id, tried_at, error) VALUES (1, ${at}, ${error}) ON CONFLICT (id) DO UPDATE SET tried_at = EXCLUDED.tried_at, error = EXCLUDED.error`;
  },
  async status(): Promise<{ triedAt: string; error: string | null } | null> {
    const rows = await sql<{ tried_at: string; error: string | null }[]>`SELECT tried_at, error FROM astekz_status WHERE id = 1`;
    return rows[0] ? { triedAt: rows[0].tried_at, error: rows[0].error } : null;
  },
  async clear(): Promise<void> {
    await sql`TRUNCATE astekz_snapshots, astekz_status`;
  },
};

export const chatStore = {
  async threads(userId: number): Promise<{ id: number; title: string; model: string | null; updatedAt: string }[]> {
    const rows = await sql<{ id: number; title: string; model: string | null; updated_at: string }[]>`
      SELECT id, title, model, updated_at FROM chat_threads WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT 100`;
    return rows.map((r) => ({ id: r.id, title: r.title, model: r.model, updatedAt: r.updated_at }));
  },
  async thread(userId: number, id: number): Promise<{ id: number; title: string; model: string | null } | null> {
    const rows = await sql<{ id: number; title: string; model: string | null }[]>`SELECT id, title, model FROM chat_threads WHERE user_id = ${userId} AND id = ${id}`;
    return rows[0] ?? null;
  },
  async createThread(userId: number, title: string, model: string): Promise<number> {
    const at = new Date().toISOString();
    const rows = await sql<{ id: number }[]>`INSERT INTO chat_threads (user_id, title, model, created_at, updated_at) VALUES (${userId}, ${title}, ${model}, ${at}, ${at}) RETURNING id`;
    return rows[0].id;
  },
  async messages(threadId: number): Promise<{ role: string; content: string; meta: string | null; at: string }[]> {
    return sql<{ role: string; content: string; meta: string | null; at: string }[]>`SELECT role, content, meta, at FROM chat_messages WHERE thread_id = ${threadId} ORDER BY id`;
  },
  /** A finished turn, written whole: the question, every step the model took, the answer. */
  async append(threadId: number, model: string, rows: { role: string; content: string; meta?: string | null }[]): Promise<void> {
    if (!rows.length) return;
    const at = new Date().toISOString();
    await sql.begin(async (tx: any) => {
      await tx`INSERT INTO chat_messages ${tx(rows.map((r) => ({ thread_id: threadId, role: r.role, content: r.content, meta: r.meta ?? null, at })))}`;
      await tx`UPDATE chat_threads SET updated_at = ${at}, model = ${model} WHERE id = ${threadId}`;
    });
  },
  async notes(userId: number): Promise<string> {
    const rows = await sql<{ body: string }[]>`SELECT body FROM chat_notes WHERE user_id = ${userId}`;
    return rows[0]?.body ?? "";
  },
  async saveNotes(userId: number, body: string): Promise<void> {
    await sql`INSERT INTO chat_notes (user_id, body) VALUES (${userId}, ${body}) ON CONFLICT (user_id) DO UPDATE SET body = EXCLUDED.body`;
  },
  async deleteThread(userId: number, id: number): Promise<boolean> {
    const rows = await sql<{ id: number }[]>`DELETE FROM chat_threads WHERE user_id = ${userId} AND id = ${id} RETURNING id`;
    if (rows.length) await sql`DELETE FROM chat_messages WHERE thread_id = ${id}`;
    return rows.length > 0;
  },
};

/** The owner's portfolio rows (server/portfolio.ts), per account. */
export const portfolioStore = {
  async addresses(userId: number): Promise<{ id: number; kind: string; address: string; label: string | null }[]> {
    return sql<{ id: number; kind: string; address: string; label: string | null }[]>`
      SELECT id, kind, address, label FROM portfolio_addresses WHERE user_id = ${userId} ORDER BY id`;
  },
  async addAddress(userId: number, kind: string, address: string, label: string | null): Promise<{ id: number } | null> {
    const at = new Date().toISOString();
    const rows = await sql<{ id: number }[]>`INSERT INTO portfolio_addresses (user_id, kind, address, label, created_at)
      VALUES (${userId}, ${kind}, ${address}, ${label}, ${at}) ON CONFLICT DO NOTHING RETURNING id`;
    return rows[0] ?? null;
  },
  async updateLabel(userId: number, id: number, label: string | null): Promise<void> {
    await sql`UPDATE portfolio_addresses SET label = ${label} WHERE user_id = ${userId} AND id = ${id}`;
  },
  async removeAddress(userId: number, id: number): Promise<void> {
    await sql`DELETE FROM portfolio_addresses WHERE user_id = ${userId} AND id = ${id}`;
  },
  async costs(userId: number): Promise<Map<string, number>> {
    const rows = await sql<{ key: string; cost: number }[]>`SELECT key, cost FROM portfolio_costs WHERE user_id = ${userId}`;
    return new Map(rows.map((r) => [r.key, r.cost]));
  },
  async setCost(userId: number, key: string, cost: number | null): Promise<void> {
    if (cost == null) await sql`DELETE FROM portfolio_costs WHERE user_id = ${userId} AND key = ${key}`;
    else await sql`INSERT INTO portfolio_costs (user_id, key, cost) VALUES (${userId}, ${key}, ${cost}) ON CONFLICT (user_id, key) DO UPDATE SET cost = EXCLUDED.cost`;
  },
  /** P&L figures the owner typed in over the source's, by key. */
  async pnls(userId: number): Promise<Map<string, number>> {
    const rows = await sql<{ key: string; pnl: number }[]>`SELECT key, pnl FROM portfolio_pnl WHERE user_id = ${userId}`;
    return new Map(rows.map((r) => [r.key, r.pnl]));
  },
  async setPnl(userId: number, key: string, pnl: number | null): Promise<void> {
    if (pnl == null) await sql`DELETE FROM portfolio_pnl WHERE user_id = ${userId} AND key = ${key}`;
    else await sql`INSERT INTO portfolio_pnl (user_id, key, pnl) VALUES (${userId}, ${key}, ${pnl}) ON CONFLICT (user_id, key) DO UPDATE SET pnl = EXCLUDED.pnl`;
  },
  /** Positions and vaults the owner chose to hide, by key. */
  async hidden(userId: number): Promise<Set<string>> {
    const rows = await sql<{ key: string }[]>`SELECT key FROM portfolio_hidden WHERE user_id = ${userId}`;
    return new Set(rows.map((r) => r.key));
  },
  async setHidden(userId: number, key: string, hidden: boolean): Promise<void> {
    if (hidden) await sql`INSERT INTO portfolio_hidden (user_id, key) VALUES (${userId}, ${key}) ON CONFLICT DO NOTHING`;
    else await sql`DELETE FROM portfolio_hidden WHERE user_id = ${userId} AND key = ${key}`;
  },
  async snapshot(userId: number, at: string, value: number, pnl: number, body: string | null): Promise<void> {
    await sql`INSERT INTO portfolio_snapshots (user_id, at, value, pnl, body) VALUES (${userId}, ${at}, ${value}, ${pnl}, ${body}) ON CONFLICT DO NOTHING`;
  },
  async lastSnapshotAt(userId: number): Promise<string | null> {
    const rows = await sql<{ at: string }[]>`SELECT at FROM portfolio_snapshots WHERE user_id = ${userId} ORDER BY at DESC LIMIT 1`;
    return rows[0]?.at ?? null;
  },
  /** The value over time, each point with what it was a total of (`sig`; null on rows from before that was kept). */
  async history(userId: number, since: string): Promise<{ at: string; value: number; pnl: number; sig: string | null }[]> {
    const rows = await sql<{ at: string; value: number; pnl: number; body: string | null }[]>`SELECT at, value, pnl, body FROM portfolio_snapshots WHERE user_id = ${userId} AND at >= ${since} ORDER BY at`;
    return rows.map((r) => {
      let sig: string | null = null;
      try {
        const b = r.body ? JSON.parse(r.body) : null;
        sig = typeof b?.sig === "string" ? b.sig : null;
      } catch {
        sig = null;
      }
      return { at: r.at, value: r.value, pnl: r.pnl, sig };
    });
  },
};

export const candleStore = {
  async get(key: string): Promise<{ until: number; body: string } | null> {
    const rows = await sql<{ until: string; body: string | null; body_gz: Buffer | null }[]>`SELECT until, body, body_gz FROM candle_cache WHERE key = ${key}`;
    const row = rows[0];
    return row ? { until: Number(row.until), body: unpack(row.body_gz, row.body) ?? "" } : null;
  },
  async put(key: string, until: number, body: string): Promise<void> {
    const writtenAt = new Date().toISOString();
    await sql`INSERT INTO candle_cache (key, until, body, body_gz, written_at) VALUES (${key}, ${until}, ${""}, ${pack(body)}, ${writtenAt})
      ON CONFLICT (key) DO UPDATE SET until = EXCLUDED.until, body = EXCLUDED.body, body_gz = EXCLUDED.body_gz, written_at = EXCLUDED.written_at`;
  },
  /** Rows past their time, gone. */
  /** How many windows are kept. */
  async count(): Promise<number> {
    const rows = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM candle_cache`;
    return rows[0]?.n ?? 0;
  },
  async prune(now = Date.now()): Promise<number> {
    const rows = await sql`DELETE FROM candle_cache WHERE until < ${now} RETURNING key`;
    return rows.length;
  },
};

export const catalogue = {
  async list(): Promise<BinanceSymbolRow[]> {
    return db.select().from(binanceSymbols);
  },

  /** ISO stamp of the last successful refresh, or null when never fetched. */
  async lastFetchedAt(): Promise<string | null> {
    const [row] = await db
      .select({ at: binanceSymbols.fetchedAt })
      .from(binanceSymbols)
      .orderBy(desc(binanceSymbols.fetchedAt))
      .limit(1);
    return row?.at ?? null;
  },

  async replace(
    rows: {
      symbol: string;
      market: string;
      baseAsset: string;
      quoteAsset: string;
      status: string;
    }[],
  ): Promise<number> {
    if (rows.length === 0) return 0;
    const fetchedAt = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.delete(binanceSymbols);
      // Chunked: a few thousand pairs in one statement exceeds the parameter
      // ceiling postgres-js will build a query for.
      for (let i = 0; i < rows.length; i += 500) {
        await tx.insert(binanceSymbols).values(
          rows.slice(i, i + 500).map((r) => ({ ...r, fetchedAt })),
        );
      }
    });
    return rows.length;
  },

  /**
   * The liveness census's verdict on listing-sourced perps.
   *
   * Only ever DEMOTES: a folder that has published nothing for two weeks is
   * marked delisted, and nothing here promotes a row back. The next daily
   * refresh replaces every row anyway, and the census runs again after it.
   */
  async markDelisted(symbols: string[]): Promise<number> {
    let changed = 0;
    for (let i = 0; i < symbols.length; i += 500) {
      const done = await db
        .update(binanceSymbols)
        .set({ status: "DELISTED" })
        .where(
          and(
            eq(binanceSymbols.market, "futures"),
            inArray(binanceSymbols.symbol, symbols.slice(i, i + 500)),
          ),
        )
        .returning({ symbol: binanceSymbols.symbol });
      changed += done.length;
    }
    return changed;
  },
};

/** Hyperliquid's perp universe, cached the same way. */
export const hyperliquid = {
  async list(): Promise<
    { name: string; maxLeverage: number | null; delisted: boolean; dex: string | null }[]
  > {
    const rows = await db.select().from(hyperliquidSymbols).orderBy(hyperliquidSymbols.pos, hyperliquidSymbols.dex, hyperliquidSymbols.name);
    // Back to null at the door: '' is a storage detail forced by the key, and
    // every reader above this asks "is there a dex" rather than "is it empty".
    return rows.map((r) => ({
      name: r.name,
      maxLeverage: r.maxLeverage,
      delisted: r.delisted,
      dex: r.dex || null,
    }));
  },

  async lastFetchedAt(): Promise<string | null> {
    const [row] = await db
      .select({ at: hyperliquidSymbols.fetchedAt })
      .from(hyperliquidSymbols)
      .orderBy(desc(hyperliquidSymbols.fetchedAt))
      .limit(1);
    return row?.at ?? null;
  },

  async replace(
    perps: { name: string; maxLeverage: number | null; delisted: boolean; dex?: string | null }[],
  ): Promise<number> {
    if (perps.length === 0) return 0;
    const fetchedAt = new Date().toISOString();
    await db.transaction(async (tx) => {
      await tx.delete(hyperliquidSymbols);
      for (let i = 0; i < perps.length; i += 500) {
        await tx.insert(hyperliquidSymbols).values(
          perps.slice(i, i + 500).map((p, j) => ({
            pos: i + j,
            name: p.name,
            maxLeverage: p.maxLeverage,
            delisted: p.delisted,
            dex: p.dex ?? "",
            fetchedAt,
          })),
        );
      }
    });
    return perps.length;
  },
};
