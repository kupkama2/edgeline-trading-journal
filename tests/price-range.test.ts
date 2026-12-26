import { expect, it } from "vitest";
import { priceRange } from "../client/src/lib/price-range";

it("shows a long in proportion to its unequal risk and reward", () => {
  expect(priceRange({entry:100, stop:90, target:130, mark:110})).toEqual({entry:0.75,stop:1,target:0,mark:0.5,order:null});
});
it("puts a short stop above entry and keeps an overshoot visible", () => {
  expect(priceRange({entry:100, stop:110, target:80, mark:70})).toEqual({entry:0.25,stop:0,target:0.75,mark:1,order:null});
});
it("does not imply missing prices or divide by zero", () => {
  expect(priceRange({entry:4,order:4})).toBeNull();
  expect(priceRange({order:4,mark:5})).toEqual({entry:null,stop:null,target:null,order:1,mark:0});
});
