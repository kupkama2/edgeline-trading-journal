import { describe, expect, it } from "vitest";
import { followsEnd } from "../client/src/lib/follow-end";

/** A list 2,000 px long in a window of 500: 1,500 is the very end, and it rests at 1,489 (the padding under the last line). */
const at = (scrollTop: number, scrollHeight = 2000, clientHeight = 500) => ({ scrollTop, scrollHeight, clientHeight });

describe("followsEnd", () => {
  it("lets go on a small move up from where it rests: a slow finger, one press of the arrow", () => {
    expect(followsEnd(true, 1489, at(1485))).toBe(false);
    expect(followsEnd(true, 1489, at(1488.5))).toBe(false);
  });
  it("lets go on a big move up", () => {
    expect(followsEnd(true, 1489, at(600))).toBe(false);
  });
  it("stays let go while the reader goes on up, or down but still far from the end", () => {
    expect(followsEnd(false, 1485, at(1480))).toBe(false);
    expect(followsEnd(false, 600, at(900))).toBe(false);
  });
  it("takes hold again when the reader comes down near the end", () => {
    expect(followsEnd(false, 1400, at(1460))).toBe(true);
    expect(followsEnd(false, 1400, at(1500))).toBe(true);
  });
  it("does not take hold again without a move down", () => {
    expect(followsEnd(false, 1480, at(1480))).toBe(false);
  });
  it("keeps following when the list grew and the reader did not move", () => {
    expect(followsEnd(true, 1489, at(1489, 2400))).toBe(true);
  });
  it("keeps following when the list got shorter or the window taller: it moved up, but to the very end", () => {
    expect(followsEnd(true, 1489, at(1300, 1800))).toBe(true);
    expect(followsEnd(true, 1489, at(1400, 2000, 600))).toBe(true);
    // Fractions of a pixel at a browser zoom, and a bounce past the end.
    expect(followsEnd(true, 1489, at(1299.4, 1800))).toBe(true);
    expect(followsEnd(true, 1520, at(1505))).toBe(true);
  });
});
