import { describe, expect, it } from "vitest";
import { grouped } from "../client/src/components/call-sheet/record-bits";
import { shownMarket } from "../client/src/components/symbol-icon";
import { consensusShort } from "../shared/call-sheet-desk";

describe("a condition's prices in a list", () => {
  it("have their thousands apart, and nothing else is touched", () => {
    expect(grouped("first below 47573")).toBe("first below 47,573");
    expect(grouped("off: 47573.5 came first")).toBe("off: 47,573.5 came first");
    expect(grouped("1d close above 1610, 4h above its 200 EMA")).toBe("1d close above 1,610, 4h above its 200 EMA");
    expect(grouped("first above 0.0587")).toBe("first above 0.0587");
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
