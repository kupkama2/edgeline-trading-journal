import { describe, expect, it } from "vitest";
import type { Bar } from "../shared/indicators";
import type { TfRead } from "../shared/market-read";
import { advice, higherOf, maContext, realizedVol, volState } from "../shared/market-read-context";

const DAY = 86_400_000;
const START = Date.UTC(2022, 0, 3); // a Monday
const days = (closes: number[], wick = 1): Bar[] =>
  closes.map((c, i) => {
    const o = i ? closes[i - 1] : c;
    return { t: START + i * DAY, o, h: Math.max(o, c) + wick, l: Math.min(o, c) - wick, c };
  });
const read = (over: Partial<TfRead>): TfRead => ({ score: 0, reg: 0, adx: 20, rsi: 50, st: 0, width: 1, rpos: 0.5, dv: 0, dScore: 0, agree: 0, marks: "", history: [], track: { e13: 0, e25: 0, e32: 0, swingHigh: null, swingLow: null, rangeHigh: 0, rangeLow: 0 }, ...over });

describe("advice", () => {
  it("says the TradingView lines outside a range", () => {
    expect(advice(read({ reg: 1, score: 80 }), read({ score: 70 }), "4h")).toBe("Uptrend: buy pullbacks to the band");
    expect(advice(read({ reg: 1, score: -80 }), read({ score: -70 }), "4h")).toBe("Downtrend: sell rallies to the band");
    expect(advice(read({ reg: 0, score: 80 }), read({ score: 70 }), "4h")).toBe("Long bias, messy trend: be picky");
    expect(advice(read({ reg: 1, score: 80 }), read({ score: -70 }), "4h")).toBe("No clear edge: wait");
  });
  it("reads a range by its edge and the higher timeframe", () => {
    expect(advice(read({ reg: -1, rpos: 0.9 }), read({ score: -60 }), "1D")).toBe("Range top, 1D is down: shorts fit");
    expect(advice(read({ reg: -1, rpos: 0.1 }), read({ score: 0 }), "1D")).toBe("Range bottom: don't chase shorts");
    expect(advice(read({ reg: -1, rpos: 0.5 }), read({ score: 90 }), "1D")).toBe("In a range, mid-range: wait for an edge");
  });
  it("waits for both readings and knows the next timeframe up", () => {
    expect(advice(null, read({}), "1h")).toBeNull();
    expect(["5m", "15m", "1h", "4h", "1d"].map(higherOf)).toEqual(["1h", "4h", "4h", "1D", "1W"]);
  });
});

describe("maContext", () => {
  it("puts price over every average in a long climb, with a golden cross before the history", () => {
    const d = days(Array.from({ length: 1500 }, (_, i) => 100 + i));
    const m = maContext(d.slice(-600), d)!;
    expect([m.h4200, m.d21, m.d50, m.d200, m.band]).toEqual([true, true, true, true, "up"]);
    expect(m.nUp).toBe(5);
    expect(m.nKnown).toBe(5);
    expect(m.p200).toBeGreaterThan(0);
    expect(m.p200w).toBeGreaterThan(0);
    expect(m.mayer).toBeCloseTo(1599 / (1599 - 99.5), 6);
    expect(m.cross).toEqual({ golden: true, days: null });
    expect(m.weekOpen).toBe(true);
    expect(m.monthOpen).toBe(true);
    // The prices behind the row are there to be drawn.
    expect(m.at.d200).toBeCloseTo(1599 - 99.5, 6);
    expect(m.at.w200).not.toBeNull();
    expect(m.at.monthOpen).toBeLessThan(1599);
  });
  it("dates a death cross and leaves out what the history cannot give", () => {
    const d = days([...Array.from({ length: 400 }, (_, i) => 500 + i), ...Array.from({ length: 150 }, (_, i) => 899 - i * 4)]);
    const m = maContext([], d)!;
    expect(m.cross!.golden).toBe(false);
    expect(m.cross!.days).toBeGreaterThan(0);
    expect(m.cross!.days).toBeLessThan(150);
    expect(m.h4200).toBeNull();
    expect(m.p200w).toBeNull();
    expect(m.nKnown).toBe(4);
    expect(m.nDown).toBe(4);
  });
});

describe("volatility", () => {
  it("calls big candles after small ones wild, and the reverse quiet", () => {
    const calm = Array.from({ length: 300 }, (_, i) => 100 + (i % 2 ? 0.2 : -0.2));
    const rough = Array.from({ length: 40 }, (_, i) => 100 + (i % 2 ? 6 : -6));
    expect(volState(days([...calm, ...rough]))!.word).toBe("wild");
    expect(volState(days([...rough, ...rough, ...rough, ...rough, ...rough, ...rough, ...calm.slice(0, 60)]))!.word).toBe("quiet");
    expect(volState(days(calm.slice(0, 200)))).toBeNull();
  });
  it("puts realized volatility in yearly terms", () => {
    // Alternating +1% and -1% days: a daily spread of about 1%, so about 19% a year on 365 days.
    let p = 100;
    const d = days(Array.from({ length: 60 }, (_, i) => (p *= i % 2 ? 1.01 : 1 / 1.01)));
    expect(realizedVol(d, true)!).toBeCloseTo(0.00995 * Math.sqrt(365) * 100, 0);
    expect(realizedVol(d, false)!).toBeLessThan(realizedVol(d, true)!);
  });
});

import { maCurves } from "@shared/market-read-context";
describe("maCurves", () => {
  it("draws the daily averages as they moved, one point per bar once each has enough bars", () => {
    const day = 86_400_000;
    const daily = Array.from({ length: 60 }, (_, i) => ({ t: i * day, o: 100 + i, h: 101 + i, l: 99 + i, c: 100 + i }));
    const h4 = daily.map((k, i) => ({ ...k, t: i * 4 * 3_600_000 }));
    const c = maCurves(h4, daily);
    const d50 = c.find((x) => x.label === "50D")!;
    expect(d50.points).toHaveLength(11);
    // A curve, not a flat line: it rises with price.
    expect(d50.points[10].v).toBeGreaterThan(d50.points[0].v);
    expect(c.find((x) => x.label === "200D")).toBeUndefined();
  });
});
