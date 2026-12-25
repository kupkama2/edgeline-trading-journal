import { describe, expect, it } from "vitest";
import { MismatchDirection, PriceScaleMode } from "lightweight-charts";
import { keepSlid, olderThan } from "../client/src/lib/older-bars";
import { readPriceView, scaledView, setPriceView } from "../client/src/lib/price-view";
import { emptyAfter } from "../client/src/lib/terminal";

const bars = (from: number, n: number, step = 1) => Array.from({ length: n }, (_, i) => ({ t: from + i * step, o: 1, h: 1, l: 1, c: 1 }));
const ts = (xs: { t: number }[]) => xs.map((k) => k.t);

describe("the bars a chart is handed are in time order", () => {
  it("a page of one timeframe never overlaps the window of the next", () => {
    // Daily bars paged in before a 15m window, then the daily window itself, which starts long before.
    const all = [...olderThan(bars(0, 50, 10), bars(200, 60, 10)), ...bars(200, 60, 10)];
    expect(ts(all)).toEqual([...ts(all)].sort((a, b) => a - b));
    expect(new Set(ts(all)).size).toBe(all.length);
  });
  it("leaves a page that fits as it is", () => {
    const older = bars(0, 5);
    expect(olderThan(older, bars(5, 5))).toBe(older);
  });
  it("a bar that leaves the front of the window joins the pages, so no hole opens", () => {
    const older = keepSlid(bars(0, 5), bars(5, 10), bars(7, 10));
    expect(ts([...older, ...bars(7, 10)])).toEqual(ts(bars(0, 17)));
  });
  it("another stretch of time is not joined on", () => {
    const older = bars(0, 5);
    expect(keepSlid(older, bars(5, 10), bars(100, 10))).toBe(older);
    expect(keepSlid([], bars(5, 10), bars(7, 10))).toEqual([]);
  });
});

/** A scale that behaves as the engine's: on log it reads prices and takes its own logarithms, on % both are percents. */
function engine(mode: PriceScaleMode, from: number, to: number, { close = 100, d = 4 } = {}) {
  const log = (p: number) => Math.log10(p + 10 ** -d) + d;
  const isLog = mode === PriceScaleMode.Logarithmic;
  let r = isLog ? { from: log(from), to: log(to) } : { from, to };
  const unlog = (v: number) => 10 ** (v - d) - 10 ** -d;
  const scale = {
    options: () => ({ mode }),
    setAutoScale: () => {},
    getVisibleRange: () => (isLog ? { from: unlog(r.from), to: unlog(r.to) } : r),
    setVisibleRange: (x: { from: number; to: number }) => void (r = x),
  };
  const series = { priceScale: () => scale, dataByIndex: (_: number, d: MismatchDirection) => (d === MismatchDirection.NearestRight ? { close } : null) } as any;
  const chart = { timeScale: () => ({ getVisibleLogicalRange: () => ({ from: 0, to: 10 }) }) } as any;
  return { chart, series, raw: () => r };
}

describe("the price scale after a throw or a zoom", () => {
  for (const [name, mode] of [["normal", PriceScaleMode.Normal], ["log", PriceScaleMode.Logarithmic]] as const)
    it(`${name}: a range set is the range read`, () => {
      const e = engine(mode, 80, 120);
      setPriceView(e.chart, e.series, { from: 90, to: 110 });
      const r = readPriceView(e.chart, e.series)!;
      expect(r.from).toBeCloseTo(90);
      expect(r.to).toBeCloseTo(110);
    });
  it("log: a coin under a cent, whose logarithm the engine shifts", () => {
    const e = engine(PriceScaleMode.Logarithmic, 0.0041, 0.0049, { d: 8 });
    setPriceView(e.chart, e.series, { from: 0.004, to: 0.005 });
    const r = readPriceView(e.chart, e.series)!;
    expect(r.from).toBeCloseTo(0.004, 6);
    expect(r.to).toBeCloseTo(0.005, 6);
  });
  it("percent: prices in, percents of the first bar in view kept", () => {
    const e = engine(PriceScaleMode.Percentage, -20, 20, { close: 200 });
    expect(readPriceView(e.chart, e.series)).toEqual({ from: 160, to: 240 });
    setPriceView(e.chart, e.series, { from: 190, to: 220 });
    expect(e.raw().from).toBeCloseTo(-5);
    expect(e.raw().to).toBeCloseTo(10);
  });
  it("log: a tall range thrown taller stays above zero", () => {
    const v = scaledView({ from: 1, to: 100 }, 2, true);
    expect(v.from).toBeCloseTo(0.1);
    expect(v.to).toBeCloseTo(1000);
    expect(scaledView({ from: 90, to: 110 }, 2, false)).toEqual({ from: 80, to: 120 });
  });
  it("a range that cannot be shown changes nothing", () => {
    const e = engine(PriceScaleMode.Logarithmic, 80, 120);
    const before = e.raw();
    for (const r of [{ from: -5, to: 10 }, { from: NaN, to: 10 }, { from: 10, to: 10 }]) setPriceView(e.chart, e.series, r);
    expect(e.raw()).toEqual(before);
  });
});

it("an empty answer does not empty a chart that has bars", () => {
  expect(emptyAfter({ candles: bars(0, 3) }, { candles: [] })).toBe(true);
  expect(emptyAfter(undefined, { candles: [] })).toBe(false);
  expect(emptyAfter({ candles: bars(0, 3) }, { candles: bars(1, 3) })).toBe(false);
});
