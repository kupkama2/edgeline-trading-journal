import { describe, expect, it } from "vitest";
import { linkNames, maNow, maRefs, planLink, planLinks, readLine, tradeLine } from "@shared/plan-links";

describe("planLink", () => {
  it("reads a reclaim and where it leads", () => {
    const l = planLink("Back inside above mVAL 1,533.25 → last month's value, mPOC 1,700");
    expect(l).toMatchObject({ ifPrice: 1533.25, cond: "above", word: "reclaim", targets: [1700] });
  });
  it("reads a loss as below", () => {
    expect(planLink("Lose 48,300 -> 47,200 then 46,000")).toMatchObject({ ifPrice: 48300, cond: "below", word: "lose", targets: [47200, 46000] });
  });
  it("takes the side from the target when no word says", () => {
    expect(planLink("H4 close 120 → 90")).toMatchObject({ ifPrice: 120, cond: "below", targets: [90] });
  });
  it("is not a link without a price before the arrow or without an arrow", () => {
    expect(planLink("Wait for the open → then decide")).toBeNull();
    expect(planLink("Above 48,300 looks good")).toBeNull();
    expect(planLinks(["Bias: long", "Above 10 → 12"])).toHaveLength(1);
  });
  it("knows the prices it names", () => {
    const l = planLink("Above 100 → 120")!;
    expect(linkNames(l, 100.005)).toBe(true);
    expect(linkNames(l, 110)).toBe(false);
    expect(linkNames(l, 118, 121)).toBe(true);
  });
});

describe("a stated trade", () => {
  it("is not a condition: its arrow is entry to target, its stop leads nowhere", () => {
    expect(planLink("Long ABC from 100.5 → 115, stop 95 (trades/2026-01-02-coach-2): swing")).toBeNull();
    expect(planLink("Earlier short from 120 → 110, stop 124: stopped by price")).toBeNull();
    expect(tradeLine("Long above 100 → 115")).toBe(false);
    expect(planLink("Reclaim 100 → 115")?.targets).toEqual([115]);
  });
  it("still names its prices, and not the record it points to", () => {
    const r = readLine("Long ABC from 100.5 → 115, stop 95 (trades/2026-01-02-coach-2)", () => null);
    expect(r.link).toBeNull();
    expect(r.prices).toEqual([100.5, 115, 95]);
  });
});

describe("a report of what happened", () => {
  it("is not a condition", () => {
    expect(planLink("ABC back to 130 → his target zone 130.63 hit")).toBeNull();
    expect(planLink("14:40: 'how about that 120 to 118 buy zone' → +15 from 118.68 to 133.6")).toBeNull();
    expect(planLink("Reclaim 130 → 133.5")).not.toBeNull();
  });
});

describe("moving averages in a line", () => {
  it("finds them and leaves their length out of the prices", () => {
    expect(maRefs("under the H1 200 EMA and the D1 trend").map((r) => r.label)).toEqual(["H1 200 EMA"]);
    // Named without a length: the timeframe's structure average, the chart's "200".
    expect(maRefs("holding the H4 MA, lost the 4h MMA").map((r) => [r.label, r.kind, r.len])).toEqual([
      ["H4 200", "smma", 99],
      ["H4 200", "smma", 99],
    ]);
    expect(readLine("under the H1 200 EMA", () => null)).toMatchObject({ prices: [], marks: [], link: null });
  });
  it("reads a chain of averages as this, then that", () => {
    const r = readLine("If H4 trend flips → H4 100 MA → H4 200 EMA gap fills", (ref) => (ref.len === 100 ? 50 : 60));
    expect(r.marks).toEqual([{ price: 50, label: "H4 100 MA" }, { price: 60, label: "H4 200 EMA" }]);
    expect(r.link).toMatchObject({ ifPrice: 50, targets: [60], cond: "above", ifTag: "H4 100 MA", thenTag: "H4 200 EMA" });
  });
  it("computes where an average stands", () => {
    expect(maNow([1, 2, 3, 4], 2, "sma")).toBe(3.5);
    expect(maNow([1, 2], 3, "ema")).toBeNull();
    expect(maNow([2, 2, 2, 2], 3, "ema")).toBe(2);
    expect(maNow([3, 3, 6], 2, "smma")).toBe(4.5);
  });
});
