import { describe, expect, it } from "vitest";
import { bareSymbol, symbolMark } from "../client/src/components/symbol-icon";

describe("a market's mark", () => {
  it("reads the ticker under a venue prefix or a quote", () => {
    expect(bareSymbol("xyz:GOLD")).toBe("GOLD");
    expect(bareSymbol("BTCUSDT")).toBe("BTC");
    expect(bareSymbol("eth-usd")).toBe("ETH");
  });
  it("gives a known market its glyph and any other its first letter, the same colour every time", () => {
    expect(symbolMark("BTCUSDT").glyph).toBe("₿");
    const a = symbolMark("MADEUP");
    expect(a.glyph).toBe("M");
    expect(symbolMark("madeup").color).toBe(a.color);
  });
});
