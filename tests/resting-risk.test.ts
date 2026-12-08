import { describe, expect, it } from "vitest";
import { openRisk, restingRisk } from "../shared/exposure";

const t = (x: Record<string, unknown>) => ({ id: 1, symbol: "AAA", direction: "long", size: 2, pointValue: 1, entryPrice: 100, initialStop: 95, status: "pending", entryTime: "2026-12-08T10:00:00Z", fills: [], ...x }) as any;

describe("risk waiting for a fill", () => {
  it("sums each resting order at its own stop, apart from the open risk", () => {
    const book = [t({}), t({ id: 2, direction: "short", entryPrice: 50, initialStop: 52, size: 10 }), t({ id: 3, initialStop: null }), t({ id: 4, status: "open" })];
    expect(restingRisk(book)).toEqual({ trades: 3, dollars: 30, r: 2, unpriced: 1 });
    expect(openRisk(book).trades).toBe(1);
  });
});
