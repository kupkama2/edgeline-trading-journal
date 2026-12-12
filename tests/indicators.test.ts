import { describe, expect, it } from "vitest";
import { dailyAtrLevels, ema, trendBand, type Bar } from "../shared/indicators";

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
