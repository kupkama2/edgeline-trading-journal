import { describe, expect, it } from "vitest";
import { planTickers } from "../shared/plan-tickers";

describe("the tickers in the day's plan", () => {
  it("reads plain words: what to long, short and watch", () => {
    expect(planTickers("Looking to long hype and vvv. Looking to short Bitcoin\nwatching SOL")).toEqual([
      { symbol: "HYPE", intent: "long" },
      { symbol: "VVV", intent: "long" },
      { symbol: "BTC", intent: "short" },
      { symbol: "SOL", intent: "watch" },
    ]);
  });
  it("takes capitals and $ as tickers, skips the words of the trade, and lets a later intent win", () => {
    expect(planTickers("Watch ABC and $xyz around CPI; ABC long above the VWAP")).toEqual([
      { symbol: "ABC", intent: "long" },
      { symbol: "XYZ", intent: "watch" },
    ]);
    expect(planTickers("no trades today, limits 2R")).toEqual([]);
  });
});

import { parsePlanRead } from "../shared/plan-read";
describe("the plan's stored reading", () => {
  it("is used only for the text it was read from", () => {
    const r = JSON.stringify({ from: "long hype above 31", enter: [{ symbol: "HYPE", side: "long", note: "above 31", levels: [31] }], exit: [], watch: [], general: [] });
    expect(parsePlanRead(r, "long hype above 31")?.enter[0].levels).toEqual([31]);
    expect(parsePlanRead(r, "long hype and vvv")).toBeNull();
    expect(parsePlanRead("not json", "x")).toBeNull();
    expect(parsePlanRead(null, "x")).toBeNull();
  });
});
