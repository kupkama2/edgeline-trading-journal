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
