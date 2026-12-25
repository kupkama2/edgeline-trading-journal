import { describe, expect, it } from "vitest";
import { moveInList, nextInList } from "../client/src/lib/chart-pins";

describe("walking the terminal's list", () => {
  const list = ["xyz:AAA", "BBB", "CCC"];
  it("steps forward and back, round and round", () => {
    expect(nextInList(list, "BBB", 1)).toBe("CCC");
    expect(nextInList(list, "CCC", 1)).toBe("xyz:AAA");
    expect(nextInList(list, "xyz:AAA", -1)).toBe("CCC");
  });
  it("finds a market under the name it is charted by", () => {
    expect(nextInList(list, "BBBUSDT", 1)).toBe("CCC");
  });
  it("starts at an end when the chart is on none of them", () => {
    expect(nextInList(list, "ZZZ", 1)).toBe("xyz:AAA");
    expect(nextInList(list, "ZZZ", -1)).toBe("CCC");
    expect(nextInList([], "ZZZ", 1)).toBeNull();
  });
  it("moves a row to another's place", () => {
    expect(moveInList(list, 0, 2)).toEqual(["BBB", "CCC", "xyz:AAA"]);
    expect(moveInList(list, 2, 0)).toEqual(["CCC", "xyz:AAA", "BBB"]);
    expect(moveInList(list, 1, 1)).toBe(list);
  });
});
