import { describe, expect, it } from "vitest";
import { pairSplit } from "@shared/pair-split";

const leg = (id: number, direction: string, size: number, entryPrice: number) => ({ id, direction, size, entryPrice });

describe("pairSplit", () => {
  it("splits a long bigger than its shorts into the pair and a long of its own", () => {
    const s = pairSplit([leg(1, "long", 50, 100), leg(2, "short", 10, 20), leg(3, "short", 100, 2)]);
    expect(s.hedged).toBe(400);
    expect(s.own).toEqual({ id: 1, direction: "long", usd: 4600, share: 0.92 });
  });
  it("leaves sides about equal whole", () => {
    expect(pairSplit([leg(1, "long", 10, 100), leg(2, "short", 1, 950)]).own).toBeNull();
  });
  it("does not lay a surplus spread over many legs on one of them", () => {
    expect(pairSplit([leg(1, "long", 5, 10), leg(2, "short", 1, 20), leg(3, "short", 1, 20), leg(4, "short", 1, 20), leg(5, "short", 1, 20)]).own).toBeNull();
  });
});
