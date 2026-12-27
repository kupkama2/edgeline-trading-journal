import { beforeEach, describe, expect, it } from "vitest";
import { BARS_MAX, PER_SERIES, SERIES_MAX, barStoreSize, forgetBars, liveBars, mergeBars, restoreSeries, snapshotSeries, type BarRead } from "../server/bar-store";
import type { CandleRead } from "../server/binance";
import { Turn } from "../server/read-turn";

const MIN = 60_000;
const T0 = Math.floor(1_800_000_000_000 / MIN) * MIN;
const bar = (t: number, c = 1) => ({ t, o: c, h: c, l: c, c });

/** A venue with a bar every minute whose close is the minute it is asked in, so a top-up is visible. */
function venue(opts: { source?: "api" | "archive"; fail?: boolean } = {}) {
  const asked: { from: number; to: number }[] = [];
  const read: BarRead = async (from, to, _late, maxBars): Promise<CandleRead> => {
    asked.push({ from, to });
    await new Promise((r) => setTimeout(r, 5));
    if (opts.fail) throw new Error("down");
    const out = [];
    for (let t = Math.ceil(from / MIN) * MIN; t <= to && out.length < maxBars; t += MIN) out.push(bar(t, to));
    return { candles: out, coveredTo: to, source: opts.source ?? "api" };
  };
  return { asked, read };
}

describe("the bar store", () => {
  beforeEach(() => forgetBars());

  it("merges later bars over earlier ones at the same time, in order", () => {
    expect(mergeBars([bar(1, 1), bar(2, 1)], [bar(2, 2), bar(3, 2)]).map((k) => [k.t, k.c])).toEqual([[1, 1], [2, 2], [3, 2]]);
    expect(mergeBars([bar(5, 1)], [bar(1, 2), bar(5, 2)]).map((k) => [k.t, k.c])).toEqual([[1, 2], [5, 2]]);
    expect(mergeBars([], [bar(1)])).toHaveLength(1);
  });

  it("reads a series once for callers asking together, and cuts each window from it", async () => {
    const v = venue();
    const from = T0 - 100 * MIN;
    const [a, b] = await Promise.all([
      liveBars("k", "1m", from, T0, 1200, v.read, { now: T0 }),
      liveBars("k", "1m", from + 50 * MIN, T0, 1200, v.read, { now: T0 }),
    ]);
    expect(v.asked).toHaveLength(1);
    expect(a!.candles).toHaveLength(101);
    expect(b!.candles).toHaveLength(51);
    expect(b!.candles[0].t).toBe(from + 50 * MIN);
  });

  it("tops a stale series up from its last bar, and reaches back for only the missing bars", async () => {
    const v = venue();
    await liveBars("k", "1m", T0 - 10 * MIN, T0, 1200, v.read, { now: T0 });
    // Fresh for fifteen seconds at one-minute bars.
    await liveBars("k", "1m", T0 - 10 * MIN, T0, 1200, v.read, { now: T0 + 10_000 });
    expect(v.asked).toHaveLength(1);
    const r = await liveBars("k", "1m", T0 - 12 * MIN, T0 + 2 * MIN, 1200, v.read, { now: T0 + 2 * MIN });
    expect(v.asked.slice(1)).toEqual([
      { from: T0 - 12 * MIN, to: T0 - 10 * MIN - 1 },
      { from: T0, to: T0 + 2 * MIN },
    ]);
    expect(r!.candles.map((k) => k.t)).toEqual(Array.from({ length: 15 }, (_, i) => T0 - 12 * MIN + i * MIN));
    // The forming bar was replaced by the newer read of it.
    expect(r!.candles.find((k) => k.t === T0)!.c).toBe(T0 + 2 * MIN);
  });

  it("draws an open trade's chart without waiting when its start has moved back over a bar since the warm-up", async () => {
    const v = venue();
    await liveBars("k", "1m", T0 - 90 * MIN, T0, 1200, v.read, { now: T0, allowLateStart: true });
    const now = T0 + 30_000;
    const r = await liveBars("k", "1m", T0 - 91 * MIN, now, 1200, v.read, { now, staleOk: true });
    // Exactly the window asked for, and only the bars since the warm-up read, behind it.
    expect(r!.candles).toEqual(Array.from({ length: 92 }, (_, i) => bar(T0 - 91 * MIN + i * MIN, T0)));
    expect(r!.coveredTo).toBe(now);
    expect(v.asked.slice(1)).toEqual([{ from: T0, to: now }]);
    await new Promise((res) => setTimeout(res, 20));
  });

  it("never reaches back past the length of a series", async () => {
    const v = venue();
    // Ten bars of room: ten bars further back, not thirty, and no bar at either end lost to the cap.
    const from = T0 - (PER_SERIES - 11) * MIN;
    const r = await liveBars("k", "1m", from, T0, 5000, v.read, { now: T0, allowLateStart: true });
    expect(v.asked).toEqual([{ from: from - 10 * MIN, to: T0 }]);
    expect(barStoreSize().bars).toBe(PER_SERIES);
    expect([r!.candles[0].t, r!.candles.at(-1)!.t]).toEqual([from, T0]);
    // No room at all: read as asked.
    const w = venue();
    expect(await liveBars("full", "1m", T0 - PER_SERIES * MIN, T0, 5000, w.read, { now: T0, allowLateStart: true })).not.toBeNull();
    expect(w.asked).toEqual([{ from: T0 - PER_SERIES * MIN, to: T0 }]);
  });

  it("does not ask again for the time before a coin was listed", async () => {
    const v = venue();
    const listed = T0 - 20 * MIN;
    const read: BarRead = async (from, to, late, max) => {
      const r = await v.read(from, to, late, max);
      return { ...r, candles: r.candles.filter((k) => k.t >= listed) };
    };
    for (let i = 0; i <= 10; i++) {
      const r = await liveBars("new", "1m", T0 - (25 + i) * MIN, T0, 1200, read, { now: T0 + i, allowLateStart: true });
      expect(r!.candles[0].t).toBe(listed);
      expect(r!.candles).toHaveLength(21);
    }
    expect(v.asked).toEqual([{ from: T0 - 55 * MIN, to: T0 }]);
  });

  it("reads exactly the window asked for when it is not a chart's: the settler judges on those bars", async () => {
    const v = venue();
    await liveBars("k", "1m", T0 - 10 * MIN, T0, 1200, v.read, { now: T0 });
    await liveBars("k", "1m", T0 - 12 * MIN, T0, 1200, v.read, { now: T0 });
    expect(v.asked).toEqual([
      { from: T0 - 10 * MIN, to: T0 },
      { from: T0 - 12 * MIN, to: T0 - 10 * MIN - 1 },
    ]);
  });

  it("answers a chart from what is held at once when it may, and catches up behind it", async () => {
    const v = venue();
    await liveBars("k", "1m", T0 - 10 * MIN, T0, 1200, v.read, { now: T0 });
    const quick = await liveBars("k", "1m", T0 - 10 * MIN, T0 + MIN, 1200, v.read, { now: T0 + MIN, staleOk: true });
    expect(quick!.candles).toHaveLength(11);
    expect(v.asked).toHaveLength(2);
    await new Promise((r) => setTimeout(r, 20));
    const after = await liveBars("k", "1m", T0 - 10 * MIN, T0 + MIN, 1200, v.read, { now: T0 + MIN });
    expect(after!.candles).toHaveLength(12);
    expect(v.asked).toHaveLength(2);
  });

  it("draws what is read beside a chart from what is held as long as no bar has closed since, for an hour at most", async () => {
    const HOUR = 60 * MIN;
    const day = Math.floor(T0 / (24 * HOUR)) * 24 * HOUR;
    const reads = async (interval: "1h" | "1d", held: number, now: number, lane: "beside" | "chart", staleOk = true) => {
      forgetBars();
      const turns: Turn[] = [];
      let release = () => {};
      const read: BarRead = async (from, to, _late, _max, turn) => {
        turns.push(turn);
        // The first fill answers; what comes after waits, as it does in a full queue.
        if (turns.length > 1) await new Promise<void>((r) => (release = r));
        return { candles: [bar(Math.floor(to / HOUR) * HOUR)], coveredTo: to, source: "api" };
      };
      await liveBars("k", interval, day - 48 * HOUR, held, 1200, read, { now: held });
      const answer = liveBars("k", interval, day - 48 * HOUR, now, 1200, read, { now, staleOk, turn: new Turn(lane) });
      const first = await Promise.race([answer.then(() => "at once"), new Promise((r) => setTimeout(() => r("waited"), 20))]);
      release();
      await answer;
      return { first, lane: turns[1]?.lane };
    };
    // The same hour: at once, and the catching up gives way to whatever somebody waits for.
    expect(await reads("1h", day + 5 * MIN, day + 50 * MIN, "beside")).toEqual({ first: "at once", lane: "ahead" });
    // An hour has closed since: its bar is waited for.
    expect(await reads("1h", day + 45 * MIN, day + 61 * MIN, "beside")).toEqual({ first: "waited", lane: "beside" });
    // The same day, but over an hour behind.
    expect(await reads("1d", day + HOUR, day + 2 * HOUR + MIN, "beside")).toEqual({ first: "waited", lane: "beside" });
    // Whoever does not take old bars (a trade being settled) never gets them.
    expect(await reads("1h", day + 5 * MIN, day + 50 * MIN, "beside", false)).toEqual({ first: "waited", lane: "beside" });
    // The chart itself is never drawn more than ten minutes behind.
    expect(await reads("1h", day + 5 * MIN, day + 50 * MIN, "chart")).toEqual({ first: "waited", lane: "chart" });
  });

  it("keeps the first bars of a window too long for the cap, and says where they stop", async () => {
    const v = venue();
    const r = await liveBars("k", "1m", T0 - 100 * MIN, T0, 10, v.read, { now: T0 });
    expect(r!.candles).toHaveLength(10);
    expect(r!.coveredTo).toBe(T0 - 91 * MIN);
  });

  it("keeps nothing it cannot trust: a window in the past, one too long, an answer from the day-files", async () => {
    const v = venue();
    expect(await liveBars("k", "1m", T0 - 100 * MIN, T0 - 50 * MIN, 1200, v.read, { now: T0 })).toBeNull();
    expect(await liveBars("k", "1m", T0 - (PER_SERIES + 1) * MIN, T0, 5000, v.read, { now: T0 })).toBeNull();
    expect(v.asked).toHaveLength(0);
    const archive = venue({ source: "archive" });
    expect(await liveBars("a", "1m", T0 - 10 * MIN, T0, 1200, archive.read, { now: T0 })).toBeNull();
    expect(barStoreSize().series).toBe(0);
  });

  it("keeps nothing from a failed first read, and asks again next time", async () => {
    await expect(liveBars("k", "1m", T0 - 10 * MIN, T0, 1200, venue({ fail: true }).read, { now: T0 })).rejects.toThrow("down");
    expect(barStoreSize().series).toBe(0);
    const v = venue();
    expect((await liveBars("k", "1m", T0 - 10 * MIN, T0, 1200, v.read, { now: T0 }))!.candles).toHaveLength(11);
  });

  it("holds at most so many series and bars, letting the least recently used go", async () => {
    const v = venue();
    for (let i = 0; i < SERIES_MAX + 10; i++) await liveBars(`s${i}`, "1m", T0 - 10 * MIN, T0, 1200, v.read, { now: T0 + i });
    expect(barStoreSize().series).toBe(SERIES_MAX);
    // The first ones asked for are the ones gone.
    const n = v.asked.length;
    await liveBars(`s${SERIES_MAX + 9}`, "1m", T0 - 10 * MIN, T0, 1200, v.read, { now: T0 + 1_000 });
    expect(v.asked.length).toBe(n);
    await liveBars("s0", "1m", T0 - 10 * MIN, T0, 1200, v.read, { now: T0 + 1_000 });
    expect(v.asked.length).toBe(n + 1);
    // And never more bars than the ceiling, however many series.
    forgetBars();
    const per = 2_500;
    for (let i = 0; i * per <= BARS_MAX + per; i++) await liveBars(`b${i}`, "1m", T0 - (per - 1) * MIN, T0, 5000, v.read, { now: T0 + i });
    expect(barStoreSize().bars).toBeLessThanOrEqual(BARS_MAX);
  });

  it("trims a series that grows past its length, keeping the latest bars", async () => {
    const v = venue();
    await liveBars("k", "1m", T0 - (PER_SERIES - 1) * MIN, T0, 5000, v.read, { now: T0 });
    const r = await liveBars("k", "1m", T0, T0 + 30 * MIN, 5000, v.read, { now: T0 + 30 * MIN });
    expect(r!.candles.at(-1)!.t).toBe(T0 + 30 * MIN);
    expect(barStoreSize().bars).toBe(PER_SERIES);
  });

  it("is saved and put back after a restart: drawn at once, only the bars since the save read again", async () => {
    const v = venue();
    const from = T0 - 100 * MIN;
    await liveBars("k", "1m", from, T0, 1200, v.read, { now: T0 });
    const saved = JSON.parse(JSON.stringify(snapshotSeries()));
    expect(saved).toHaveLength(1);
    expect(saved[0].bars).toHaveLength(101);
    forgetBars();
    expect(restoreSeries(saved, T0 + 2 * MIN)).toBe(1);
    // Two minutes on: drawn from what was saved, the new bars read behind it, from the last bar held.
    const w = venue();
    const r = await liveBars("k", "1m", from + 2 * MIN, T0 + 2 * MIN, 1200, w.read, { now: T0 + 2 * MIN, staleOk: true });
    expect(r!.candles[0].t).toBe(from + 2 * MIN);
    await new Promise((res) => setTimeout(res, 20));
    expect(w.asked).toEqual([{ from: T0, to: T0 + 2 * MIN }]);
    // Bad rows are skipped, and a key already held is left alone.
    expect(restoreSeries([{ key: "k", interval: "1m", syncedAt: T0, bars: [[T0, 1, 1, 1, 1]] }])).toBe(0);
    expect(restoreSeries([{ key: "z", interval: "1m", syncedAt: T0, bars: [[T0, NaN, 1, 1, 1]] }])).toBe(0);
  });
});
