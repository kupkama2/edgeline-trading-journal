import { describe, expect, it } from "vitest";
import { cleanNumberText, levelEdit, parseLooseNumber, parseTypedNumber } from "../shared/loose-number";

/** A number as it was copied, read as the number that was meant. */
describe("a copied number", () => {
  it("reads a Binance price, a European one, a Swiss one, and one with a currency", () => {
    expect(parseLooseNumber("79,582.3")).toBe(79582.3);
    expect(parseLooseNumber("79.582,3")).toBe(79582.3);
    expect(parseLooseNumber("79'582.3")).toBe(79582.3);
    expect(parseLooseNumber("79 582.3")).toBe(79582.3);
    expect(parseLooseNumber("$79,582.30")).toBe(79582.3);
    expect(parseLooseNumber("0.5 USDT")).toBe(0.5);
    expect(parseLooseNumber("1,234,567.89")).toBe(1234567.89);
    expect(parseLooseNumber("1.234.567,89")).toBe(1234567.89);
  });

  it("takes a lone comma as thousands when it groups three digits, as a decimal otherwise", () => {
    expect(parseLooseNumber("79,582")).toBe(79582);
    expect(parseLooseNumber("1,234")).toBe(1234);
    expect(parseLooseNumber("0,5")).toBe(0.5);
    expect(parseLooseNumber("1,25")).toBe(1.25);
    expect(parseLooseNumber("0,582")).toBe(0.582);
    expect(parseLooseNumber("3,1416")).toBe(3.1416);
  });

  it("leaves a plain number alone, keeps the sign, and refuses what is not a number", () => {
    expect(cleanNumberText("79582.3")).toBe("79582.3");
    expect(cleanNumberText("-1.5")).toBe("-1.5");
    expect(cleanNumberText("(1.5)")).toBe("-1.5");
    expect(cleanNumberText("+2")).toBe("2");
    expect(cleanNumberText(".5")).toBe(".5");
    expect(cleanNumberText("")).toBe("");
    expect(cleanNumberText("abc")).toBe("");
    expect(cleanNumberText("1.2.3.4")).toBe("1234");
    expect(parseLooseNumber("12%")).toBe(12);
  });
});

describe("a quantity typed with a decimal comma", () => {
  it("is the fraction it says, not ten times it", () => {
    expect(parseLooseNumber("0,5")).toBe(0.5);
    expect(parseLooseNumber("1,25")).toBe(1.25);
    expect(parseLooseNumber("")).toBeNull();
  });
});

describe("a number typed by hand", () => {
  it("refuses a doubled or stray mark instead of reading ten times the amount", () => {
    for (const t of ["12.5.", "12,5,", "79..5", "79,,5", "1.2.3", "12,5.", "12,500,5", "1.234.56", "0.123,", "1.234,", "12.500,", "0.123,5", "0,123.", "0.123.456", "12 5", "12'5", "12_5", "7 9"]) expect(parseTypedNumber(t), t).toBeNull();
  });

  it("reads decimals, thousands and a number still being typed", () => {
    const read = ["12,5", "12.", "1,500", "79 582.3", "79,582.3", "79.582,3", "1,234,567.89", "79'582.3", "$79,582.30", "1e-7", "-1.5"].map(parseTypedNumber);
    expect(read).toEqual([12.5, 12, 1500, 79582.3, 79582.3, 79582.3, 1234567.89, 79582.3, 79582.3, 1e-7, -1.5]);
  });
});

describe("a level's box, sent only when it was changed", () => {
  it("reads a decimal comma and thousands as the price meant", () => {
    expect(levelEdit("79,5", 80, undefined, 80)).toBe(79.5);
    expect(levelEdit("79,582.3", 80_000, undefined, 80_000)).toBe(79582.3);
    expect(levelEdit("80,0", 80, 80, 80)).toBeUndefined();
  });

  it("tells a decimal comma from thousands by the prices around it", () => {
    expect(levelEdit("1,195", 1.2, undefined, 1.2)).toBe(1.195);
    expect(levelEdit("1,195", null, undefined, 1.1)).toBe(1.195);
    expect(levelEdit("1,195", 1200, undefined, 1200)).toBe(1195);
    expect(levelEdit("79,582", 80_000, undefined, 80_000)).toBe(79582);
    expect(levelEdit("79,582", 80, undefined, 80)).toBe(79.582);
  });

  it("refuses a slip of the keys, and a price far from the trade's", () => {
    for (const t of ["79.5.", "79..5", "79,5,", "79,5.", "795", "7.95"]) expect(levelEdit(t, 80, 80, 80), t).toBeNaN();
    for (const [t, near] of [["12 5", 40], ["1.2.5", 100], ["12,5.5", 100], ["10.2.5", 250]] as const) expect(levelEdit(t, near, near, near), t).toBeNaN();
    // Near enough by themselves: refused for how they are typed.
    for (const t of ["79.", "79,", "7,9."]) expect(levelEdit(t, 80, 80, 20), t).toBeNaN();
  });

  it("never turns text that is no price into 'take mine away'", () => {
    for (const t of ["abc", "0", "-5", ",", "1e5", "Infinity"]) {
      expect(levelEdit(t, 80, 80, 80), t).toBeNaN();
      expect(levelEdit(t, null, undefined, 80), t).toBeNaN();
    }
  });

  it("takes the owner's own away only for an emptied box, and leaves an untouched one alone", () => {
    expect(levelEdit(" ", 80, 80, 80)).toBeNull();
    expect(levelEdit("", 80, undefined, 80)).toBeUndefined();
    expect(levelEdit("80", 80, 80, 80)).toBeUndefined();
    expect(levelEdit("1e-7", 1e-7, 1e-7, 1e-7)).toBeUndefined();
    expect(levelEdit("2e-7", 1e-7, undefined, 1e-7)).toBe(2e-7);
  });
});
