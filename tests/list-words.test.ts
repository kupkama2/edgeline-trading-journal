import { describe, expect, it } from "vitest";
import { grouped } from "../client/src/components/call-sheet/record-bits";
import { shownMarket } from "../client/src/components/symbol-icon";
import { countedPrice } from "../shared/call-sheet-trades";
import { consensusShort } from "../shared/call-sheet-desk";

describe("a condition's prices in a list", () => {
  it("have their thousands apart, and nothing else is touched", () => {
    expect(grouped("first below 47573")).toBe("first below 47,573");
    expect(grouped("off: 47573.5 came first")).toBe("off: 47,573.5 came first");
    expect(grouped("1d close above 1610, 4h above its 200 EMA")).toBe("1d close above 1,610, 4h above its 200 EMA");
    expect(grouped("first above 0.0587")).toBe("first above 0.0587");
    expect(grouped("held since 2026-12-28, 1400 UTC")).toBe("held since 2026-12-28, 1400 UTC");
    expect(grouped("since 30 Dec 2026, 1600 ET")).toBe("since 30 Dec 2026, 1600 ET");
    expect(grouped("Dec 30, 2026 above 47573")).toBe("Dec 30, 2026 above 47,573");
    expect(grouped("Mark 47573")).toBe("Mark 47,573");
    expect(grouped("above 47573: long")).toBe("above 47,573: long");
    expect(grouped("4h close above 92,400")).toBe("4h close above 92,400");
  });
});

describe("a market's name in a list", () => {
  it("leaves out the venue it is listed under", () => {
    expect(shownMarket("xyz:NVDA")).toBe("NVDA");
    expect(shownMarket("kPEPE")).toBe("kPEPE");
  });
});

describe("a split among the coaches", () => {
  const rows = (...bias: string[]) => bias.map((b) => ({ it: { bias: b } })) as any;
  const split = { cls: "mixed", txt: "Split · 1 bullish, 1 two-sided" } as any;
  it("counts the two-sided ones and leaves out the sides nobody is on", () => {
    expect(consensusShort(rows("bullish", "two-sided"), split)).toBe("Split · 1 up, 1 two-sided");
    expect(consensusShort(rows("bearish", "bullish", "bearish"), split)).toBe("Split · 2 down, 1 up");
  });
});

describe("the price an open coach trade is counted at", () => {
  const long = { id: "1", source: "a", instrument: "BTC", status: "open", side: "long", date: "2026-03-10", entry: 100, stop: 90 } as any;
  const short = { ...long, side: "short", stop: 110 };
  it("is the live price until the stop, and the stop from there on", () => {
    expect(countedPrice(long, 95)).toEqual({ px: 95, stopped: false });
    expect(countedPrice(long, 90)).toEqual({ px: 90, stopped: false });
    expect(countedPrice(long, 50)).toEqual({ px: 90, stopped: true });
    expect(countedPrice(short, 160)).toEqual({ px: 110, stopped: true });
    expect(countedPrice(short, 90)).toEqual({ px: 90, stopped: false });
  });
  it("is the stop in force, moved to the entry or beyond it", () => {
    expect(countedPrice({ ...long, stop: 100 }, 60)).toEqual({ px: 100, stopped: true });
    expect(countedPrice(long, 60, 120)).toEqual({ px: 120, stopped: true });
  });
  it("stays the live price without a stop, and on a trade the owner is still in", () => {
    expect(countedPrice({ ...long, stop: null }, 60)).toEqual({ px: 60, stopped: false });
    expect(countedPrice({ ...long, filledBy: "you" }, 60)).toEqual({ px: 60, stopped: false });
    expect(countedPrice({ ...long, keptOpen: "loss" }, 60)).toEqual({ px: 60, stopped: false });
  });
});
