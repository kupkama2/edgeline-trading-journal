import { describe, expect, it } from "vitest";
import { openRisk, restingRisk } from "../shared/exposure";

const t = (x: Record<string, unknown>) => ({ id: 1, symbol: "AAA", direction: "long", size: 2, pointValue: 1, entryPrice: 100, initialStop: 95, status: "pending", entryTime: "2026-12-08T10:00:00Z", fills: [], ...x }) as any;

describe("risk waiting for a fill", () => {
  it("sums each resting order at its own stop, apart from the open risk", () => {
    const book = [t({}), t({ id: 2, direction: "short", entryPrice: 50, initialStop: 52, size: 10 }), t({ id: 3, initialStop: null }), t({ id: 4, status: "open" })];
    expect(restingRisk(book)).toEqual({ trades: 3, dollars: 30, r: 2, unpriced: 1 });
    expect(openRisk(book).trades).toBe(1);
  });

  it("reads a size typed in USDT as coins: 1000 USDT at 60,000 with a 1,000 stop risks about 16.67, not a million", () => {
    const r = restingRisk([t({ size: 1000, sizeUnit: "quote", entryPrice: 60_000, initialStop: 59_000 })]);
    expect(r.dollars).toBeCloseTo(1000 / 60, 6);
  });
});

import { waitingStanding } from "../shared/today";
describe("a waiting order against the live price", () => {
  it("says how far price is from the entry and places both on the stop-to-target bar", () => {
    expect(waitingStanding({ direction: "long", entryPrice: 100, initialStop: 90, initialTarget: 140 }, 110)).toEqual({ away: 10 / 110, bar: { entry: 0.2, price: 0.4, best: null, worst: null } });
    expect(waitingStanding({ direction: "short", entryPrice: 100, initialStop: 110, initialTarget: 60 }, 95).bar).toEqual({ entry: 0.2, price: 0.3, best: null, worst: null });
    expect(waitingStanding({ direction: "long", entryPrice: 100, initialStop: 90, initialTarget: 140 }, 200).bar?.price).toBe(1);
    expect(waitingStanding({ direction: "long", entryPrice: 100, initialStop: null, initialTarget: 140 }, 110)).toEqual({ away: 10 / 110, bar: null });
    expect(waitingStanding({ direction: "long", entryPrice: 100, initialStop: 90, initialTarget: 140 }, null).away).toBeNull();
  });
  it("marks how far price went since the order was placed, toward the target and toward the stop", () => {
    // Long limit at 100, stop 90, target 140: since placed, price went up to 118 and down to 104.
    const bar = waitingStanding({ direction: "long", entryPrice: 100, initialStop: 90, initialTarget: 140 }, 110, { hi: 118, lo: 104 }).bar;
    expect(bar?.best).toBeCloseTo(28 / 50);
    expect(bar?.worst).toBeCloseTo(14 / 50);
    // A short limit reads the low as its best.
    const s = waitingStanding({ direction: "short", entryPrice: 100, initialStop: 110, initialTarget: 60 }, 95, { hi: 99, lo: 86 }).bar;
    expect(s?.best).toBeCloseTo(24 / 50);
    expect(s?.worst).toBeCloseTo(11 / 50);
  });
});
