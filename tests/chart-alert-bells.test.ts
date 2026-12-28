import { describe, expect, it } from "vitest";
import { horizontalPrices, lineNear, typedPrice } from "../client/src/components/chart/alert-bells";

// A price scale of one pixel per point, 100 at the top.
const toY = (p: number) => 100 - p;

describe("the line a right-click is on", () => {
  it("takes the nearest line within a few pixels", () => {
    expect(lineNear(toY, [50, 54, 60], 49)).toBe(50);
    expect(lineNear(toY, [50, 54, 60], 47)).toBe(54);
  });
  it("is none when no line is that near", () => {
    expect(lineNear(toY, [50, 60], 30)).toBeNull();
    expect(lineNear(toY, [], 50)).toBeNull();
  });
  it("skips prices off the scale", () => {
    expect(lineNear(() => null, [50], 50)).toBeNull();
    expect(lineNear(toY, [NaN, 50], 50)).toBe(50);
  });
});

describe("horizontal lines among the drawings", () => {
  it("are read at their one price, other drawings left out", () => {
    const list = [
      { kind: "horizontal-line", points: [{ price: 4512.25 }] },
      { kind: "fib-retracement", points: [{ price: 1 }, { price: 2 }] },
      { kind: "horizontal-line", points: [] },
    ];
    expect(horizontalPrices(list)).toEqual([4512.25]);
  });
});

describe("a typed price", () => {
  it("reads a decimal comma and a thousands comma", () => {
    expect(["0,25", "1,5", "7,000", "89,209.33", "4512.25"].map((t) => typedPrice(t, null))).toEqual([0.25, 1.5, 7000, 89209.33, 4512.25]);
  });
  it("reads 2,345 as the one nearer the market", () => {
    expect(typedPrice("2,345", 2.3)).toBe(2.345);
    expect(typedPrice("2,345", 2300)).toBe(2345);
  });
  it("is none for what is no price", () => {
    expect(["", "0", "1.2.3", "1,2,3"].map((t) => typedPrice(t, 100))).toEqual([NaN, NaN, NaN, NaN]);
  });
});
