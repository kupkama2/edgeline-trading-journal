import { describe, expect, it } from "vitest";
import { barDelta, cvd, fundingOnBars, fundingYearly, liqOnBars, oiOnBars, oiPeriodFor, parseForceOrder } from "../shared/terminal-flow";

const H = 3_600_000;
const bar = (i: number, o: number, c: number, v?: number, tb?: number) => ({ t: i * H, o, h: Math.max(o, c), l: Math.min(o, c), c, v, tb });

describe("market flow", () => {
  it("delta is taker buys minus taker sells, and CVD sums it", () => {
    const bars = [bar(0, 1, 2, 10, 7), bar(1, 2, 1, 10, 2), bar(2, 1, 1)];
    expect(barDelta(bars).slice(0, 2)).toEqual([4, -6]);
    expect(cvd(bars)).toEqual([4, -2, -2]);
  });
  it("reads who opened or closed from OI change and the aggressive side", () => {
    const bars = [bar(0, 1, 2, 10, 8), bar(1, 2, 3, 10, 8), bar(2, 3, 2, 10, 2), bar(3, 2, 3, 10, 9), bar(4, 3, 2, 10, 1)];
    const oi = [100, 110, 120, 115, 105].map((usd, i) => ({ t: (i + 1) * H, usd }));
    const st = oiOnBars(bars, H, oi).map((b) => b.state);
    expect(st).toEqual(["flat", "longs-open", "shorts-open", "shorts-close", "longs-close"]);
  });
  it("skips bars whose last OI reading is too old", () => {
    const bars = [bar(0, 1, 2), bar(10, 1, 2)];
    expect(oiOnBars(bars, H, [{ t: H, usd: 5 }]).length).toBe(1);
  });
  it("sums liquidations per bar and parses Binance's forceOrder", () => {
    const e1 = parseForceOrder({ o: { S: "SELL", q: "2", z: "2", ap: "100", p: "99", T: 30 * 60_000 } })!;
    const e2 = parseForceOrder({ o: { S: "BUY", q: "1", ap: "0", p: "50", T: H + 1 } })!;
    expect(e1).toEqual({ t: 1_800_000, side: "long", usd: 200 });
    expect(e2.side).toBe("short");
    expect(liqOnBars([{ t: 0 }, { t: H }], H, [e1, e2])).toEqual([
      { t: 0, longs: 200, shorts: 0 },
      { t: H, longs: 0, shorts: 50 },
    ]);
    expect(parseForceOrder({})).toBeNull();
  });
  it("maps the chart interval to an OI period Binance has", () => {
    expect(oiPeriodFor("1m")).toBe("5m");
    expect(oiPeriodFor("4h")).toBe("4h");
  });
});

describe("funding on bars", () => {
  it("annualises and steps the last settled rate onto each bar", () => {
    expect(fundingYearly(0.0001, 8 * H)).toBeCloseTo(0.1095);
    const bars = [0, 1, 2, 3].map((i) => ({ t: i * 4 * H }));
    const f = fundingOnBars(bars, 4 * H, [{ t: 0, rate: 0.0001 }, { t: 8 * H, rate: -0.0002 }], 8 * H);
    expect(f.map((x) => Number(x.yearly.toFixed(4)))).toEqual([0.1095, -0.219, -0.219, -0.219]);
  });
});
