import { describe, expect, it } from "vitest";
import { alignCloses, compareSymbol, feedInterval, firstVisibleIndex, marketName, onMainScale, pairedSymbol, pctText, percentFrom } from "../client/src/components/chart/compare-math";

const M = 60_000;

describe("chart compare: lining the other market up", () => {
  it("takes the bar at the same time", () => {
    expect(alignCloses([0, M, 2 * M], [{ t: 0, c: 10 }, { t: M, c: 11 }, { t: 2 * M, c: 12 }])).toEqual([10, 11, 12]);
  });
  it("carries the last close over bars the other market has not got, nothing before its first", () => {
    const other = [{ t: M, c: 50 }, { t: 3 * M, c: 52 }];
    expect(alignCloses([0, M, 2 * M, 3 * M, 4 * M], other)).toEqual([null, 50, 50, 52, 52]);
  });
  it("reads a coarser feed onto finer bars", () => {
    const fiveMin = [{ t: 0, c: 100 }, { t: 5 * M, c: 101 }];
    const oneMin = Array.from({ length: 7 }, (_, i) => i * M);
    expect(alignCloses(oneMin, fiveMin)).toEqual([100, 100, 100, 100, 100, 101, 101]);
  });
  it("does not carry a close across a gap longer than allowed", () => {
    expect(alignCloses([0, M, 10 * M], [{ t: 0, c: 5 }], 2 * M)).toEqual([5, 5, null]);
  });
});

describe("chart compare: percent from the left edge", () => {
  it("finds the first bar in view", () => {
    expect(firstVisibleIndex(-3.5, 100)).toBe(0);
    expect(firstVisibleIndex(12.2, 100)).toBe(13);
    expect(firstVisibleIndex(140, 100)).toBe(99);
    expect(firstVisibleIndex(null, 100)).toBe(0);
  });
  it("measures from the first bar in view that has a value", () => {
    const r = percentFrom([null, 200, 210, 190, 220], 0);
    expect(r.base).toBe(200);
    expect(r.baseIndex).toBe(1);
    expect(r.pct[0]).toBeNull();
    expect(r.pct[2]).toBeCloseTo(5);
    expect(r.pct[3]).toBeCloseTo(-5);
    const later = percentFrom([null, 200, 210, 190, 220], 3);
    expect(later.base).toBe(190);
    expect(later.pct[4]).toBeCloseTo(15.789, 2);
    // Bars left of the view are measured from the same base.
    expect(later.pct[1]).toBeCloseTo(5.263, 2);
  });
  it("gives nothing when there is nothing to measure from", () => {
    expect(percentFrom([null, null], 0)).toEqual({ base: null, baseIndex: -1, pct: [null, null] });
  });
  it("draws the move on the chart's prices, from its close at the same bar", () => {
    // NQ up 2% from the left edge, drawn on an ES chart whose close there was 5000.
    expect(onMainScale([0, 2, -1, null], 5000)).toEqual([5000, 5100, 4950, null]);
  });
  it("writes the label short", () => {
    expect(pctText(1.236)).toBe("+1.24%");
    expect(pctText(-0.5)).toBe("-0.50%");
    expect(pctText(0.001)).toBe("0.00%");
  });
});

describe("chart compare: the market typed", () => {
  it("reads what was typed as the market's short name", () => {
    expect(compareSymbol(" nq ")).toBe("NQ");
    expect(compareSymbol("ETHUSDT")).toBe("ETH");
    expect(compareSymbol("btc-perp")).toBe("BTC");
    expect(compareSymbol("SOL/USDT")).toBe("SOL");
    expect(compareSymbol("xyz:GOLD")).toBe("xyz:GOLD");
    expect(compareSymbol("")).toBeNull();
    expect(compareSymbol("$$$")).toBeNull();
  });
  it("names the chart's market and its usual pair", () => {
    expect(marketName("BTCUSDT")).toBe("BTC");
    expect(marketName("xyz:GOLD")).toBe("GOLD");
    expect(pairedSymbol("ES")).toBe("NQ");
    expect(pairedSymbol("NQ")).toBe("ES");
    expect(pairedSymbol("ETHUSDT")).toBe("BTC");
    expect(pairedSymbol("BTCUSDT")).toBe("ETH");
    expect(pairedSymbol("SOLUSDT")).toBe("BTC");
  });
  it("reads the other market at a timeframe the feed has", () => {
    expect(feedInterval("15m")).toBe("15m");
    expect(feedInterval("3m")).toBe("1m");
    expect(feedInterval("2h")).toBe("1h");
    expect(feedInterval("1w")).toBe("1d");
    expect(feedInterval("weird")).toBe("15m");
  });
});
