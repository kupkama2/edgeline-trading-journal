import { describe, expect, it } from "vitest";
import { fmtMoneyShort, MINUS } from "@shared/metrics";

/** A calendar day on a phone has room for about six characters. */
describe("fmtMoneyShort", () => {
  it("keeps whole dollars under a thousand", () => {
    expect(fmtMoneyShort(155)).toBe("+$155");
    expect(fmtMoneyShort(0.58)).toBe("+$1");
    expect(fmtMoneyShort(0)).toBe("$0");
    expect(fmtMoneyShort(-80.29)).toBe(`${MINUS}$80`);
  });

  it("shortens thousands and millions to a few digits", () => {
    expect(fmtMoneyShort(1064)).toBe("+$1.1k");
    expect(fmtMoneyShort(-1064)).toBe(`${MINUS}$1.1k`);
    expect(fmtMoneyShort(9960)).toBe("+$10k");
    expect(fmtMoneyShort(18009)).toBe("+$18k");
    expect(fmtMoneyShort(17110)).toBe("+$17k");
    expect(fmtMoneyShort(120143)).toBe("+$120k");
    expect(fmtMoneyShort(999.7)).toBe("+$1k");
    expect(fmtMoneyShort(1_250_000)).toBe("+$1.3M");
  });

  it("says nothing for a missing figure", () => {
    expect(fmtMoneyShort(null)).toBe("—");
    expect(fmtMoneyShort(Number.NaN)).toBe("—");
  });

  it("never runs longer than six characters below a billion", () => {
    for (const v of [999, 1000, 9_999, 99_999, 999_999, 9_999_999, 99_999_999, 999_000_000]) expect(fmtMoneyShort(-v).length).toBeLessThanOrEqual(6);
  });
});
