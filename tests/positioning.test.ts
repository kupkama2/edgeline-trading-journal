import { describe, expect, it } from "vitest";
import {
  candlesOnBars,
  coinOfChart,
  cumulative,
  czIntervalFor,
  czWaitMs,
  czWindow,
  deltaAcross,
  lsAcross,
  netAcross,
  normBase,
  pickMarkets,
  usdShort,
  type CzMarket,
  type PosSeries,
} from "../shared/positioning";

const M = 60_000;
const H = 60 * M;
const times = [0, H, 2 * H, 3 * H];

const series = (over: Partial<PosSeries>): PosSeries => ({ symbol: "X", exchange: "A", denom: "base", candles: [], oi: [], ls: [], ...over });
const k = (t: number, o: number, c: number, v: number, bv: number) => ({ t, o, c, v, bv });

describe("names", () => {
  it("strips multipliers and Hyperliquid's k", () => {
    expect(normBase("1000PEPE")).toBe("PEPE");
    expect(normBase("kPEPE")).toBe("PEPE");
    expect(normBase("KAVA")).toBe("KAVA");
    expect(coinOfChart("1000PEPEUSDT", "binance")).toBe("PEPE");
    expect(coinOfChart("BTC", "hyperliquid")).toBe("BTC");
    expect(coinOfChart("xyz:ANT", "hyperliquid")).toBeNull();
  });
  it("picks one perp per exchange, stablecoin and buy volume first, skipping exchanges without it", () => {
    const m = (symbol: string, exchange: string, base: string, quote: string, extra: Partial<CzMarket> = {}): CzMarket => ({ symbol, exchange, base, quote, perp: true, denom: "base", hasLs: true, hasOhlcv: true, hasBuySell: true, ...extra });
    const list = [
      m("BTCUSD_PERP.A", "A", "BTC", "USD"),
      m("BTCUSDT_PERP.A", "A", "BTC", "USDT"),
      m("BTCUSDT.6", "6", "BTC", "USDT", { hasBuySell: false }),
      m("BTCPERP.6", "6", "BTC", "USDC"),
      m("BTC_FUT.3", "3", "BTC", "USDT", { perp: false }),
      m("ETHUSDT_PERP.A", "A", "ETH", "USDT"),
    ];
    expect(pickMarkets(list, "BTC", ["A", "6", "3"]).map((x) => x.symbol)).toEqual(["BTCUSDT_PERP.A", "BTCPERP.6"]);
  });
});

describe("intervals", () => {
  it("uses the longest Coinalyze step that divides the bar", () => {
    expect(czIntervalFor(15 * M)).toEqual({ interval: "15min", ms: 15 * M });
    expect(czIntervalFor(3 * M)).toEqual({ interval: "1min", ms: M });
    expect(czIntervalFor(7 * 24 * H).interval).toBe("daily");
    expect(czWindow(1_000 * M, 3 * M, M)).toEqual({ from: 1_000 * M - 1500 * M, to: 1_000 * M });
  });
});

describe("delta and CVD across exchanges", () => {
  it("makes base volume dollars at the close and sums exchanges per bar", () => {
    const a = series({ candles: [k(0, 10, 10, 4, 3), k(H, 10, 20, 2, 0)] });
    // Quoted in dollars already: no price.
    const b = series({ exchange: "6", denom: "quote", candles: [k(0, 10, 10, 100, 30), k(30 * M, 10, 10, 50, 50)] });
    const d = deltaAcross(times, H, [a, b]);
    // Bar 0: a (2*3-4)*10 = 20, b (60-100) + (100-50) = 10. Bar 1: a (0-2)*20 = -40.
    expect(d.slice(0, 2)).toEqual([30, -40]);
    expect(Number.isNaN(d[2])).toBe(true);
    expect(cumulative(d)).toEqual([30, -10, -10, -10]);
  });
  it("puts finer points on the chart's bar they start in", () => {
    const fb = candlesOnBars([0, 3 * M], 3 * M, series({ candles: [k(0, 1, 2, 1, 1), k(M, 2, 3, 1, 0), k(3 * M, 3, 4, 2, 2)] }));
    expect(fb[0]).toMatchObject({ o: 1, c: 3, v: 2 + 3, tb: 2 });
    expect(fb[1]).toMatchObject({ o: 3, c: 4, v: 8, tb: 8 });
  });
});

describe("long/short ratio", () => {
  it("averages the exchanges weighted by their open interest", () => {
    // Readings stamped at the interval start: each is the bar's close.
    const a = series({ ls: [{ t: 0, r: 2 }], oi: [{ t: 0, usd: 300 }] });
    const b = series({ exchange: "6", ls: [{ t: 0, r: 0.5 }], oi: [{ t: 0, usd: 100 }] });
    const noOi = series({ exchange: "3", ls: [{ t: 0, r: 9 }] });
    const r = lsAcross(times, H, [a, b, noOi], H);
    expect(r[0]).toBeCloseTo((2 * 300 + 0.5 * 100) / 400);
    expect(Number.isNaN(r[3])).toBe(true);
  });
});

describe("net longs and shorts", () => {
  it("counts each bar's OI change by the aggressive side and sums it", () => {
    const oi = [100, 110, 120, 115].map((usd, i) => ({ t: i * H, usd }));
    // Buyers, buyers, sellers, buyers: flat start, longs open +10, shorts open +10, shorts close -5.
    const candles = [k(0, 1, 2, 10, 8), k(H, 2, 3, 10, 8), k(2 * H, 3, 2, 10, 2), k(3 * H, 2, 3, 10, 9)];
    const a = series({ candles, oi });
    // A second exchange: longs closing 4 in the last bar.
    const b = series({ exchange: "6", candles: [k(2 * H, 1, 1, 1, 0), k(3 * H, 1, 1, 1, 0)], oi: [{ t: 2 * H, usd: 50 }, { t: 3 * H, usd: 46 }] });
    const n = netAcross(times, H, [a, b], H);
    expect(n.longs).toEqual([0, 10, 10, 6]);
    expect(n.shorts).toEqual([0, 0, 10, 5]);
  });
});

describe("pacing and labels", () => {
  it("waits until calls fit the minute's budget, and out a 429", () => {
    expect(czWaitMs([{ at: 0, n: 20 }], 10_000, 9, 30)).toBe(0);
    expect(czWaitMs([{ at: 0, n: 20 }, { at: 5_000, n: 9 }], 10_000, 9, 30)).toBe(50_000);
    expect(czWaitMs([], 0, 1, 30, 7_000)).toBe(7_000);
  });
  it("writes dollars short", () => {
    expect(usdShort(668_800_000)).toBe("668.8M");
    expect(usdShort(-1_250_000_000)).toBe("-1.25B");
  });
});
