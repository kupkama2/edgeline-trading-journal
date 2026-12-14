import { describe, expect, it } from "vitest";
import { planSides } from "../shared/terminal-levels";
import { ticketTrades } from "../client/src/components/call-sheet/plan-ticket";

describe("a coach's trades ready to place from the Call Sheet", () => {
  it("takes his plan's whole trades, then his logged ones not already among them", () => {
    const plan = planSides(["Short 40-42, stop H4 close above 43.50 → 36", "Long at 30 (no stop given)"]);
    const out = ticketTrades(plan, [
      { side: "short", entry: 40.1, stop: 43.5, target: 36, status: "open" },
      { side: "long", entry: 31, stop: 29, target: 35, status: "planned" },
    ]);
    expect(out.map((t) => [t.side, t.lo, t.hi, t.stop, t.target])).toEqual([
      ["short", 40, 42, 43.5, 36],
      ["long", 31, 31, 29, 35],
    ]);
  });
});
