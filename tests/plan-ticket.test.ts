import { describe, expect, it } from "vitest";
import { planSides } from "../shared/terminal-levels";
import { num, shareOf, ticketTrades, unreadBoxes } from "../client/src/components/call-sheet/plan-ticket";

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

describe("a price or a risk typed into the ticket", () => {
  it("takes a comma as the decimal mark, never as nothing", () => {
    expect(["12,5", "0,5", "1,25", "79.582,3"].map(num)).toEqual([12.5, 0.5, 1.25, 79582.3]);
  });

  it("still reads thousands, and a plain number, as before", () => {
    expect(["1,500", "79,582.3", "1,234,567", " 75 ", "150.505", "0.004"].map(num)).toEqual([1500, 79582.3, 1234567, 75, 150.505, 0.004]);
  });

  it("is nothing for what is no amount", () => {
    expect(["", "0", "-50", "abc", ","].map(num)).toEqual([null, null, null, null, null]);
  });

  it("is nothing for a doubled mark, never ten times the risk", () => {
    expect(["12.5.", "12,5,", "79..5", "1.2.3"].map(num)).toEqual([null, null, null, null]);
  });

  it("names a box whose text is no number, so it is never sent as an empty one", () => {
    expect(unreadBoxes([["Entry to", "42"], ["Stop", "43,5"], ["Target", "79..5"], ["Risk", "abc"]])).toEqual(["Target is not a number above 0", "Risk is not a number above 0"]);
    expect(unreadBoxes([["Target", " "]])).toEqual([]);
  });

  it("reads the first entry's share, and refuses one above the whole", () => {
    expect(["", "0", "33,5", "50%", "100"].map(shareOf)).toEqual([null, null, 0.335, 0.5, 0.95]);
    for (const t of ["33,333", "120", "abc", "12.5."]) expect(shareOf(t), t).toBeNaN();
  });
});
