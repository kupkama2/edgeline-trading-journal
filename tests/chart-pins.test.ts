import { describe, expect, it } from "vitest";
import { DEFAULT_PINS, isPinned, pinOf, togglePinIn } from "../client/src/lib/chart-pins";
import { keptList, MAX_COMPARED, pairedSymbol, toggleCompared } from "../client/src/components/chart/compare-math";

describe("pinned markets", () => {
  it("starts with a builder-book share and BTC", () => {
    expect(DEFAULT_PINS).toEqual(["xyz:ANT", "BTC"]);
  });
  it("pins by the bare name, a builder book's name as it is", () => {
    expect(pinOf("ETHUSDT")).toBe("ETH");
    expect(pinOf("XYZ:abc")).toBe("xyz:ABC");
  });
  it("adds at the end and takes off again, whatever the spelling", () => {
    const a = togglePinIn(["BTC"], "SOLUSDT");
    expect(a).toEqual(["BTC", "SOL"]);
    expect(togglePinIn(a, "BTCUSDT")).toEqual(["SOL"]);
    expect(isPinned(["xyz:ABC"], "ABC")).toBe(true);
    expect(isPinned(["xyz:ABC"], null)).toBe(false);
  });
});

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
