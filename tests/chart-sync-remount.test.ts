import { describe, expect, it } from "vitest";
import { remountsTerminal, syncedKey } from "../client/src/lib/chart-sync";

describe("what another device changed", () => {
  it("redraws the Terminal for a setting, not for a chart looked at or a drawing", () => {
    for (const k of ["terminal.indicators.v1", "terminal.timeframes.v1", "terminal.layout.v1", "terminal.coaches-off.v1", "terminal.market-read.pins.v2"]) expect(remountsTerminal(k)).toBe(true);
    for (const k of ["terminal.chart-habits.v1", "terminal.recent.v1", "terminal.seen-levels.v1", "terminal.watchlists.v1", "terminal.favourites.v1", "terminal.last-tools.v1", "drawings.v1.BTC"]) {
      expect(syncedKey(k)).toBe(true);
      expect(remountsTerminal(k)).toBe(false);
    }
  });

  it("leaves the Terminal, and a half-filled ticket on it, alone when an order went out elsewhere", () => {
    for (const k of ["terminal.send-log.v1", "terminal.ownit-sends.v1", "terminal.hl-hidden-trades.v1", "terminal.scan-added.v1", "terminal.list", "terminal.market-read.open.v1"]) {
      expect(syncedKey(k)).toBe(true);
      expect(remountsTerminal(k)).toBe(false);
    }
  });
});
