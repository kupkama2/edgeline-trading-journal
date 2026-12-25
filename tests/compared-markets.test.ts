import { describe, expect, it } from "vitest";
import { keptList, MAX_COMPARED, pairedSymbol, toggleCompared } from "../client/src/components/chart/compare-math";

describe("several markets compared", () => {
  it("reads the old single market and the new list", () => {
    expect(keptList("ES", "NQ")).toEqual(["ES"]);
    expect(keptList('["ES","btcusdt","ES","NQ"]', "NQ")).toEqual(["ES", "BTC"]);
    expect(keptList("[broken", "NQ")).toEqual([]);
    expect(keptList(null, "NQ")).toEqual([]);
  });
  it("adds and removes, keeping the newest when full", () => {
    expect(toggleCompared(["ES"], "ES")).toEqual([]);
    const full = ["A", "B", "C", "D"].slice(0, MAX_COMPARED);
    expect(toggleCompared(full, "E")).toEqual([...full.slice(1), "E"]);
  });
  it("holds a share against the Nasdaq", () => {
    expect(pairedSymbol("xyz:ABC")).toBe("NQ");
    expect(pairedSymbol("BTCUSDT")).toBe("ETH");
  });
});
