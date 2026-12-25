import { describe, expect, it } from "vitest";
import { remountsTerminal, syncedKey } from "../client/src/lib/chart-sync";

describe("what another device changed", () => {
  it("redraws the Terminal for a setting, not for a chart looked at or a drawing", () => {
    for (const k of ["terminal.indicators.v1", "terminal.favorites.v1"]) expect(remountsTerminal(k)).toBe(true);
    for (const k of ["terminal.chart-habits.v1", "terminal.recent.v1", "terminal.seen-levels.v1", "drawings.v1.BTC"]) {
      expect(syncedKey(k)).toBe(true);
      expect(remountsTerminal(k)).toBe(false);
    }
  });
});
