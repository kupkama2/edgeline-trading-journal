import { describe, expect, it } from "vitest";
import { alertHit, alertSide, alertText, closedText, endOf, openedText } from "../shared/telegram-text";

const t = { symbol: "BTC", direction: "long", account: "Hyperliquid", entryPrice: 46621, initialStop: 46421, initialTarget: 47070 };

describe("Telegram wording", () => {
  it("says a trade opened with its stop and target", () => {
    expect(openedText(t)).toBe("BTC long opened at 46,621 · stop 46,421 · target 47,070\nHyperliquid");
    expect(openedText({ ...t, initialStop: null, initialTarget: null, account: null })).toBe("BTC long opened at 46,621");
  });

  it("says how it ended, with the R", () => {
    expect(closedText({ ...t, exitPrice: 46421 })).toBe("BTC long: stop hit at 46,421 · −1.0R\nHyperliquid");
    expect(closedText({ ...t, exitPrice: 47075 })).toBe("BTC long: target hit at 47,075 · +2.3R\nHyperliquid");
    expect(closedText({ ...t, exitPrice: 46800 })).toMatch(/^BTC long: closed at 46,800 · \+0\.9R/);
    expect(endOf({ ...t, exitPrice: 46800, exitReason: "trailed" })).toBe("stop");
    expect(closedText({ ...t, direction: "short", initialStop: 46821, exitPrice: 46421 })).toMatch(/\+1\.0R/);
  });

  it("fires an alert from the side the price came from", () => {
    expect(alertSide(47000, 46600)).toBe("above");
    expect(alertSide(46000, 46600)).toBe("below");
    expect(alertHit({ price: 47000, side: "above" }, 46999)).toBe(false);
    expect(alertHit({ price: 47000, side: "above" }, 47000)).toBe(true);
    expect(alertHit({ price: 46000, side: "below" }, 45990)).toBe(true);
    expect(alertText({ id: 1, coin: "xyz:GOLD", price: 3800, side: "above", text: "look for the short" }, 3801.2)).toBe("xyz:GOLD up to 3,800\nlook for the short\nnow 3,801.2");
  });
});
