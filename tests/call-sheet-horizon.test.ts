import { describe, expect, it } from "vitest";
import { horizonPatch, tradeHorizon } from "@shared/call-sheet-trades";
import type { CoachTrade } from "@shared/call-sheet-view";

const t = (note: string, more: Partial<CoachTrade> = {}): CoachTrade => ({ id: "x", source: "alba", instrument: "ABC", status: "open", side: "long", note, ...more });

describe("what kind of position a trade is", () => {
  it("reads spot and portfolio buys as long-term", () => {
    expect(tradeHorizon(t("Bought some spot here, no leverage."))).toBe("hold");
    expect(tradeHorizon(t("Taking 25% of a portfolio position at 10."))).toBe("hold");
    expect(tradeHorizon(t("Long-term buy, DCA through the range."))).toBe("hold");
  });
  it("reads positions built in parts, on high timeframes or through options as swings", () => {
    expect(tradeHorizon(t("Starting a position, 33% of total size, two adds planned."))).toBe("swing");
    expect(tradeHorizon(t("Stop below the daily lows."))).toBe("swing");
    expect(tradeHorizon(t("Puts expiring in March."))).toBe("swing");
  });
  it("reads the rest as trades", () => {
    expect(tradeHorizon(t("1m chart, entry 10, stop 9, target 14."))).toBe("trade");
    expect(tradeHorizon(t(""))).toBe("trade");
  });
  it("puts the check's word over the note, and the reader's over both", () => {
    expect(tradeHorizon(t("Bought spot.", { horizon: "trade" }))).toBe("trade");
    const mine = { ...t("Bought spot.", { horizon: "trade" }), ...horizonPatch(t(""), "swing") };
    expect(tradeHorizon(mine)).toBe("swing");
    expect(horizonPatch(mine, null).own.horizon).toBeUndefined();
  });
});
