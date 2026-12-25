import { describe, expect, it } from "vitest";
import { heatRects, heatStep, hlLiqHeat, liqFineOf, liqPrice, modelLiqHeat } from "../shared/liq-heatmap";

const H = 3_600_000;
const bar = (i: number, o: number, h: number, l: number, c: number) => ({ t: i * H, o, h, l, c, v: 1 });

describe("liquidation estimate", () => {
  it("puts liquidation prices at 1/leverage minus maintenance", () => {
    expect(liqPrice(100, 10, "long")).toBeCloseTo(90.5);
    expect(liqPrice(100, 100, "short")).toBeCloseTo(100.5);
  });

  it("adds levels on OI rises and clears them once price trades through", () => {
    const bars = [bar(0, 100, 100.2, 99.8, 100), bar(1, 100, 100.2, 99.8, 100), bar(2, 100, 100.2, 99.8, 100), bar(3, 100, 100.2, 98.5, 99)];
    // OI read at each bar's close: +1M in bar 1.
    const oi = [0, 1, 2, 3].map((i) => ({ t: i * H + H, usd: i >= 1 ? 2e6 : 1e6 }));
    const h = modelLiqHeat(bars, H, oi, 0.1);
    expect(h.cols).toHaveLength(4);
    expect(h.cols[0].cells).toHaveLength(0);
    const sum = (c: [number, number][]) => c.reduce((s, x) => s + x[1], 0);
    expect(sum(h.cols[1].cells)).toBeCloseTo(1e6);
    // Bar 3 falls to 98.5: the 100x long (~99.4) is gone; the 50x long (~98.5) is reached too; shorts stay.
    const longsLeft = h.cols[3].cells.filter(([b]) => b * 0.1 < 100).reduce((s, x) => s + x[1], 0);
    expect(longsLeft).toBeCloseTo(0.5e6 * (0.35 + 0.3));
    expect(h.cols[3].to).toBeNull();
    expect(h.ref).toBeGreaterThan(0);
  });

  it("shrinks standing levels when OI falls", () => {
    const bars = [bar(0, 100, 100.1, 99.9, 100), bar(1, 100, 100.1, 99.9, 100), bar(2, 100, 100.1, 99.9, 100)];
    const oi = [{ t: H, usd: 1e6 }, { t: 2 * H, usd: 2e6 }, { t: 3 * H, usd: 1.5e6 }];
    const h = modelLiqHeat(bars, H, oi, 0.1);
    const sum = (c: [number, number][]) => c.reduce((s, x) => s + x[1], 0);
    expect(sum(h.cols[2].cells)).toBeCloseTo(1e6 * 0.75);
  });
});

describe("Hyperliquid's real map", () => {
  it("bins positions by side and drops the wrong side of the mark", () => {
    const f = liqFineOf(100, [
      { szi: 2, liquidationPx: 95 },
      { szi: -1, liquidationPx: 104 },
      { szi: 1, liquidationPx: 101 },
      { szi: 1, liquidationPx: 50 },
    ]);
    expect(f).toEqual([
      [95, -200],
      [104, 100],
    ]);
  });

  it("stands each read until the next and merges runs into rectangles", () => {
    const reads = [0, 1, 2].map((i) => ({ at: i * H, cells: [[95, -200] as [number, number]] }));
    const h = hlLiqHeat(reads, 1, -Infinity, 2.5 * H);
    expect(h.cols.map((c) => c.to)).toEqual([H, 2 * H, null]);
    // Days later the last read is not the map now: it stops after its hour.
    expect(hlLiqHeat(reads, 1, -Infinity, 72 * H).cols.map((c) => c.to)).toEqual([H, 2 * H, 3 * H]);
    const r = heatRects(h);
    expect(r).toEqual([{ t0: 0, t1: null, bin: 95, level: 10 }]);
  });
});

it("picks a round step", () => {
  expect(heatStep([{ h: 110, l: 90, c: 100 }])).toBeCloseTo(0.2);
});
