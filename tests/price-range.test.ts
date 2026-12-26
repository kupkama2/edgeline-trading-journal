import { expect, it } from "vitest";
import { entryGap, distance, priceRange } from "../client/src/lib/price-range";

it("shows a long in proportion to its unequal risk and reward", () => {
  expect(priceRange({entry:100, stop:90, target:130, mark:110})).toEqual({entry:0.25,stop:0,target:1,mark:0.5,order:null});
});
it("puts a short stop above entry and keeps an overshoot visible", () => {
  expect(priceRange({entry:100, stop:110, target:80, mark:70},true)).toEqual({entry:0.25,stop:0,target:0.75,mark:1,order:null});
});
it("does not imply missing prices or divide by zero", () => {
  expect(priceRange({entry:4,order:4})).toBeNull();
  expect(priceRange({order:4,mark:5})).toEqual({entry:null,stop:null,target:null,order:0,mark:1});
});

it("measures order distance from the mark and preserves missing quotes", () => {
  expect(distance(90, 100)).toBe("10.00%");
  expect(distance(100.001, 100)).toBe("<0.01%");
  expect(distance(90, undefined)).toBeNull();
});

it("measures the move required from market, without implying a fill", () => {
  expect(entryGap(99, 100).text).toBe("↓ 1.00%");
  expect(entryGap(100.001, 100).text).toBe("↑ <0.01%");
  expect(entryGap(99, 99).text).toBe("At entry");
  for (const price of [0, NaN, undefined, Infinity]) expect(entryGap(99, price).text).toBe("—");
  const zone = { lo: 98, hi: 102 };
  expect(entryGap(100, 100, zone).text).toBe("In zone");
  expect(entryGap(100, 120, zone).text).toBe("↓ 15.00%");
  expect(entryGap(100, 80, zone).text).toBe("↑ 22.50%");
});
