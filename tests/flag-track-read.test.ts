import { beforeAll, describe, expect, it, vi } from "vitest";
import { summarizeFlags } from "../shared/flag-track";

/** The flag track record reads its coins' hourly bars in batches, around the cache and not through it. */
const H = 3_600_000;
const DAY = 24 * H;
// On the half hour, so the newest bar is still open and must not be priced from.
const NOW = Date.UTC(2026, 10, 20, 12, 30);
const iso = (ms: number) => new Date(ms).toISOString();
const name = (p: string, i: number) => `${p}${String(i).padStart(3, "0")}`;

/** Forty days of hourly bars, the last one still open and far off, different for every coin. */
function bars(seed: number) {
  const last = Math.floor(NOW / H) * H;
  return Array.from({ length: 40 * 24 + 1 }, (_, i) => {
    const t = last - (40 * 24 - i) * H;
    const c = t === last ? 9_999 : 100 + seed + 10 * Math.sin(i / 17 + seed);
    return { t, o: c, h: c, l: c, c, v: 1 };
  });
}

describe("the flag track record's reads", () => {
  let screener: typeof import("../server/screener");
  let store: typeof import("../server/storage")["screenerStore"];
  let sql: typeof import("../server/db")["sql"];
  const cached = Array.from({ length: 150 }, (_, i) => name("C", i));
  const unread = Array.from({ length: 22 }, (_, i) => name("U", i));
  const prices = new Map<string, ReturnType<typeof bars>>();

  beforeAll(async () => {
    const storage = await import("../server/storage");
    await storage.initSchema();
    screener = await import("../server/screener");
    ({ sql } = await import("../server/db"));
    store = storage.screenerStore;
    await store.clearAll();
    let seed = 0;
    for (const coin of [...cached, ...unread, "BTC", "BROKEN", "NEW"]) {
      prices.set(coin, bars(++seed));
      await store.saveSeries(coin, prices.get(coin)!, []);
    }
    await sql`UPDATE screener_series SET body = '[{"t":1,', body_gz = NULL WHERE coin = 'BROKEN'`;
    // The cache filled to its limit, the first of them the next to go.
    for (const coin of cached) await screener.storedSeries(coin);
    // Flagged: some the cache has, some it does not, one whose row is unreadable and one with no row at all.
    for (const [i, coin] of [...cached.slice(0, 20), ...unread, "BROKEN", "GONE"].entries()) {
      await store.logFlags(iso(NOW - (8 + (i % 12)) * DAY), [{ coin, kind: i % 2 ? "candidate-1D" : "rating" }]);
    }
    // The one with no row still has its snapshots to be priced from.
    for (let h = 0; h < 25 * 24; h += 4) await store.saveSnapshot(iso(NOW - h * H), [{ coin: "GONE", funding: 0, openInterest: 1, volume: 1, mark: 50 + (h % 7) }]);
  }, 60_000);

  it("prices every coin as before, in a query per ten coins, and leaves the cache as it was", async () => {
    expect(screener.seriesKept()).toBe(150);
    const one = vi.spyOn(store, "series");
    const many = vi.spyOn(store, "seriesFor");
    const track = await screener.flagTrackRecord(() => NOW);

    // 22 uncached, the broken one, the missing one and BTC: 25 coins, three queries, the hourly bars only.
    expect(one).not.toHaveBeenCalled();
    expect(many.mock.calls.map(([coins, interval]) => [coins.length, interval])).toEqual([[10, "1h"], [10, "1h"], [5, "1h"]]);

    // The same figures as pricing each coin by itself, from its closed bars and its snapshots.
    const since = iso(NOW - 30 * DAY);
    const log = await store.flagsSince(since);
    const series = new Map<string, { at: number; mark: number }[]>();
    for (const [coin, b] of prices) if (coin !== "BROKEN") series.set(coin, b.map((x) => ({ at: x.t + H, mark: x.c })).filter((p) => p.at >= NOW - 30 * DAY && p.at <= NOW));
    series.set("GONE", (await store.marksSince(since, ["GONE"])).map((m) => ({ at: Date.parse(m.at), mark: m.mark })));
    expect(track).toEqual(summarizeFlags(log, series, NOW, since));
    // 44 flags, all over a week old, and only the broken coin's has no price.
    expect(track.entries).toBe(44);
    expect(track.kinds.reduce((n, k) => n + k.cells["1w"].n, 0)).toBe(43);

    // Same size, and same order: one more coin lets go of the first one in, though it was flagged, and not the second.
    expect(screener.seriesKept()).toBe(150);
    await screener.storedSeries("NEW");
    one.mockClear();
    await screener.storedSeries(cached[1]);
    expect(one).not.toHaveBeenCalled();
    await screener.storedSeries(cached[0]);
    expect(one).toHaveBeenCalledTimes(2);
    vi.restoreAllMocks();
    await store.clearAll();
  }, 30_000);
});
