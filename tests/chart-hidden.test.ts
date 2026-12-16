import { describe, expect, it } from "vitest";
import { levelId } from "../client/src/lib/chart-hidden";

describe("a hidden level's id", () => {
  it("a line worked out daily stays hidden as its price moves, tick or not", () => {
    expect(levelId({ src: "atr", title: "ATR hi ✓", price: 101 })).toBe(levelId({ src: "atr", title: "ATR hi", price: 105 }));
  });
  it("a coach's level is that level at that price", () => {
    const a = levelId({ src: "alpha", title: "support", price: 100 });
    expect(a).not.toBe(levelId({ src: "alpha", title: "support", price: 90 }));
    expect(a).not.toBe(levelId({ src: "beta", title: "support", price: 100 }));
  });
});
