import { describe, expect, it } from "vitest";
import { dailyAtrLevels, dailyLevels, ema, sma, smma, stepOnto, structureMAs, trendBand, volumeProfile, sessionVwap, sessionVwapLast, type Bar } from "../shared/indicators";

const bar = (t: number, c: number, h = c + 1, l = c - 1): Bar => ({ t, o: c, h, l, c });

describe("the exponential average", () => {
  it("starts at the plain average of its first values and follows from there", () => {
    const e = ema([1, 2, 3, 4, 5], 3);
    expect(e.slice(0, 2).every(Number.isNaN)).toBe(true);
    expect(e[2]).toBe(2);
    expect(e[3]).toBe(3);
    expect(e[4]).toBe(4);
  });
  it("has nothing for fewer values than its length", () => {
    expect(ema([1, 2], 3).every(Number.isNaN)).toBe(true);
  });
});

describe("the trend band", () => {
  it("reads a steady rise as up, a steady fall as down, and starts once all three averages exist", () => {
    const up = trendBand(Array.from({ length: 60 }, (_, i) => bar(i, 100 + i)));
    expect(up).toHaveLength(60 - 31);
    expect(up[up.length - 1].dir).toBe(1);
    expect(up[up.length - 1].e13).toBeGreaterThan(up[up.length - 1].e32);
    const down = trendBand(Array.from({ length: 60 }, (_, i) => bar(i, 200 - i)));
    expect(down[down.length - 1].dir).toBe(-1);
  });
  it("is choppy when the averages are not stacked", () => {
    // A long rise, then a drop sharp enough to pull the 13 under the 25 while the 25 is still over the 32.
    const bars = [...Array.from({ length: 60 }, (_, i) => bar(i, 100 + i)), ...Array.from({ length: 14 }, (_, i) => bar(60 + i, 150 - i * 6))];
    const dirs = trendBand(bars).map((p) => p.dir);
    expect(dirs).toContain(0);
  });
});

describe("the day's ATR levels", () => {
  it("hangs one average range off today's low and high, from the finished days only", () => {
    // Fifteen finished days of range 10, then today: 100 to 104 so far.
    const days = [...Array.from({ length: 15 }, (_, i) => ({ t: i, o: 100, h: 105, l: 95, c: 100 })), { t: 15, o: 100, h: 104, l: 100, c: 103 }];
    const r = dailyAtrLevels(days)!;
    expect(r.atr).toBe(10);
    expect(r.hi).toBe(110);
    expect(r.lo).toBe(94);
    expect(r.reachedHi).toBe(false);
    expect(r.reachedLo).toBe(false);
  });
  it("says when today has already travelled a full range", () => {
    const days = [...Array.from({ length: 15 }, (_, i) => ({ t: i, o: 100, h: 105, l: 95, c: 100 })), { t: 15, o: 100, h: 111, l: 100, c: 110 }];
    expect(dailyAtrLevels(days)!.reachedHi).toBe(true);
  });
  it("has nothing without enough days", () => {
    expect(dailyAtrLevels(Array.from({ length: 10 }, (_, i) => bar(i, 100)))).toBeNull();
  });
});

describe("Structure MAs", () => {
  it("sma and smma match their definitions", () => {
    const v = [1, 2, 3, 4, 5, 6];
    expect(sma(v, 3).slice(2)).toEqual([2, 3, 4, 5]);
    const s = smma(v, 3);
    expect(s[2]).toBe(2);
    expect(s[3]).toBeCloseTo((2 * 2 + 4) / 3);
    expect(Number.isNaN(s[1])).toBe(true);
  });
  it("steps the 4h value onto bars only once the 4h bar has closed", () => {
    const H = 3600_000;
    const bars = [0, 1, 2, 3, 4, 5].map((i) => ({ t: i * H, o: 1, h: 1, l: 1, c: 1 }));
    const out = stepOnto(bars, H, [{ t: 0, v: 10 }, { t: 4 * H, v: 20 }]);
    expect(out.slice(0, 3).every(Number.isNaN)).toBe(true);
    expect(out[3]).toBe(10);
    expect(out[4]).toBe(10);
  });
  it("gives each bar its three averages and the stepped 4h value", () => {
    const bars = Array.from({ length: 320 }, (_, i) => ({ t: i, o: 100, h: 100.5, l: 99.5, c: 100 }));
    const points = structureMAs(bars, bars.map(() => 130));
    expect(points[319]).toMatchObject({ t: 319, ma100: 100, ma300: 100, h4: 130 });
    expect(Number.isNaN(points[98].ma100)).toBe(true);
  });
});

describe("volume profile", () => {
  it("finds the POC and a value area holding 70%", () => {
    const bars = [
      { t: 0, o: 0, h: 1, l: 0, c: 1, v: 10 },
      { t: 1, o: 5, h: 6, l: 5, c: 6, v: 100 },
      { t: 2, o: 9, h: 10, l: 9, c: 10, v: 10 },
    ];
    const p = volumeProfile(bars, 10)!;
    expect(p.poc).toBeGreaterThanOrEqual(5);
    expect(p.poc).toBeLessThanOrEqual(6);
    const inVa = p.rows.slice(p.vaFrom, p.vaTo + 1).reduce((a, b) => a + b, 0);
    expect(inVa / p.rows.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(0.7);
  });
  it("gives the opens and yesterday's value area", () => {
    const D = 86_400_000;
    const now = Date.UTC(2026, 11, 12, 15); // a Saturday
    const daily = [Date.UTC(2026, 11, 1), Date.UTC(2026, 11, 7), Date.UTC(2026, 11, 12)].map((t, i) => ({ t, o: 100 + i, h: 0, l: 0, c: 0 }));
    const intraday = Array.from({ length: 96 }, (_, i) => ({ t: Date.UTC(2026, 11, 11) + i * 900_000, o: 50, h: 51, l: 49, c: 50, v: 1 }));
    const lv = dailyLevels(daily, intraday, now);
    const by = Object.fromEntries(lv.map((l) => [l.name, l.price]));
    expect(by.mOpen).toBe(100);
    expect(by.wOpen).toBe(101);
    expect(by.dOpen).toBe(102);
    expect(by.pdHigh).toBe(51);
    expect(by.pdVAL).toBeLessThan(by.pdPOC);
    expect(by.pdVAH).toBeGreaterThan(by.pdPOC);
    expect(D).toBeGreaterThan(0);
  });
});

describe("session VWAP", () => {
  it("weights the typical price by volume and starts again each UTC day", () => {
    const D = 86_400_000;
    const v = sessionVwap([
      { t: 0, o: 0, h: 3, l: 3, c: 3, v: 1 },
      { t: 3600_000, o: 0, h: 6, l: 6, c: 6, v: 2 },
      { t: D, o: 0, h: 9, l: 9, c: 9, v: 5 },
    ]);
    expect(v[1]).toBe(5);
    expect(v[2]).toBe(9);
  });
  it("gives the last bar alone the same number as the whole series does", () => {
    let seed = 7;
    const rand = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
    const H = 3_600_000;
    for (const from of ["day", "week", "month"] as const) {
      for (const step of [5 * 60_000, H, 4 * H, 86_400_000]) {
        const bars: (Bar & { v?: number })[] = [];
        for (let i = 0; i < 400; i++) {
          const c = 100 + rand() * 50;
          const r = rand();
          // Volume as the feeds give it: a number, nothing traded, none kept, or not a number.
          const v = r < 0.7 ? rand() * 1000 : r < 0.8 ? 0 : r < 0.9 ? undefined : NaN;
          bars.push({ t: 1_700_000_000_000 - (1_700_000_000_000 % step) + i * step, o: c, h: c + rand(), l: c - rand(), c, ...(v === undefined ? {} : { v }) });
          expect(sessionVwapLast(bars, from)).toBe(sessionVwap(bars, from)[i]);
        }
      }
    }
    expect(sessionVwapLast([])).toBeNaN();
  });
});

describe("dailyAtrLevels over 20 days", () => {
  // 30 completed days, each 10 wide, then today: ATR 10 whatever the length.
  const done = Array.from({ length: 30 }, (_, i) => ({ t: i * 86_400_000, o: 100, h: 105, l: 95, c: 100 }));
  const today = { t: 30 * 86_400_000, o: 100, h: 103, l: 99, c: 101 };
  it("leaves today out and projects from today's range", () => {
    const a = dailyAtrLevels([...done, today], 20)!;
    expect(a.atr).toBeCloseTo(10);
    expect(a.hi).toBeCloseTo(109);
    expect(a.lo).toBeCloseTo(93);
  });
  it("weighs the last days less than a 14-day ATR does", () => {
    const wide = [...done.slice(0, 29), { ...done[29], h: 120, l: 80 }];
    const a14 = dailyAtrLevels([...wide, today])!;
    const a20 = dailyAtrLevels([...wide, today], 20)!;
    expect(a20.atr).toBeLessThan(a14.atr);
  });
  it("wants 20 days and today", () => {
    expect(dailyAtrLevels([...done.slice(0, 20), today], 20)).toBeNull();
  });
});
