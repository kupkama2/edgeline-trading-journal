import { describe, expect, it } from "vitest";
import { nextUnreviewed, stepSelection } from "../shared/journal-select";

describe("moving the journal's selection", () => {
  it("steps one row and stops at the ends", () => {
    expect(stepSelection([5, 6, 7], 6, 1)).toBe(7);
    expect(stepSelection([5, 6, 7], 7, 1)).toBe(7);
    expect(stepSelection([5, 6, 7], 5, -1)).toBe(5);
  });
  it("starts at the top when nothing, or something no longer listed, is selected", () => {
    expect(stepSelection([5, 6, 7], null, 1)).toBe(5);
    expect(stepSelection([5, 6, 7], 99, -1)).toBe(5);
    expect(stepSelection([], null, 1)).toBeNull();
  });
});

describe("the next trade to review", () => {
  it("is the first unreviewed one below, and round to the top when there is none", () => {
    expect(nextUnreviewed([1, 2, 3, 4], 2, new Set([1, 4]))).toBe(4);
    expect(nextUnreviewed([1, 2, 3, 4], 4, new Set([1, 4]))).toBe(1);
  });
  it("is never the row already selected, and is nothing when none are left", () => {
    expect(nextUnreviewed([1, 2, 3], 2, new Set([2]))).toBeNull();
    expect(nextUnreviewed([1, 2, 3], 2, new Set())).toBeNull();
    expect(nextUnreviewed([], null, new Set([1]))).toBeNull();
  });
  it("starts from the top with nothing selected", () => {
    expect(nextUnreviewed([1, 2, 3], null, new Set([2, 3]))).toBe(2);
  });
});
