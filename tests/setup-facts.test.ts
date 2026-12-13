import { describe, expect, it } from "vitest";
import { positionOf, setupFacts, setupProblems, type CheckSetup } from "../shared/setup-facts";

/** A setup measured before the chat rates it (levels sorted by where they sit in R), and a drawn position read. */
const long: CheckSetup = { symbol: "BTCUSDT", side: "long", entry: 100, stop: 98, targets: [106], entryType: "limit", interval: "15m" };
const short: CheckSetup = { ...long, side: "short", stop: 102, targets: [94] };

describe("setupProblems", () => {
  it("passes a long with the stop under and the target over", () => {
    expect(setupProblems(long)).toEqual([]);
  });
  it("catches a stop on the wrong side and a target behind the entry", () => {
    expect(setupProblems({ ...long, stop: 101 })[0]).toMatch(/wrong side/);
    expect(setupProblems({ ...long, targets: [99] })[0]).toMatch(/behind the entry/);
    expect(setupProblems(short)).toEqual([]);
  });
});

describe("setupFacts", () => {
  const facts = (s: CheckSetup, levels: { price: number; high?: number; name: string }[], atr: number | null = 4) => setupFacts(s, levels, atr, 101).join("\n");

  it("gives risk in percent and daily ATR, and R to the target", () => {
    const f = facts(long, []);
    expect(f).toMatch(/risk 2\.00% of price, 0\.50 daily ATR/);
    expect(f).toMatch(/106 \(3\.00R/);
    expect(f).toMatch(/No level between the entry and the first target/);
  });

  it("puts a level in the way of the target, at the stop, and inside the risk", () => {
    const f = facts(long, [
      { price: 103, name: "VAH (Coach One)" },
      { price: 97.6, name: "PDL" },
      { price: 99, name: "POC" },
    ]);
    expect(f).toMatch(/between the entry and the first target: VAH \(Coach One\) 103 \(1\.50R\)/);
    expect(f).toMatch(/just beyond the stop.*PDL 97\.6 \(-1\.20R\)/);
    expect(f).toMatch(/inside the risk.*POC 99 \(-0\.50R\)/);
  });

  it("flags a stop just in front of a level, not beyond it", () => {
    expect(facts(long, [{ price: 97.9, name: "box (Coach Two)" }])).not.toMatch(/just in front of the stop/);
    expect(facts(long, [{ price: 98.1, name: "box (Coach Two)" }])).toMatch(/just in front of the stop.*box \(Coach Two\)/);
  });

  it("measures a short the other way round, and a zone by its nearer edge", () => {
    const f = facts(short, [{ price: 96, high: 97, name: "demand (Coach Three)" }]);
    expect(f).toMatch(/demand \(Coach Three\) zone 96–97 \(1\.50R\)/);
  });

  it("says when the entry sits inside a zone", () => {
    expect(facts(long, [{ price: 99.5, high: 100.5, name: "box" }])).toMatch(/the entry is inside it/);
  });
});


describe("positionOf", () => {
  it("reads a long position's entry, stop and target from its distances", () => {
    const d = { kind: "long-position", points: [{ time: 10, price: 100 }, { time: 20, price: 104 }], style: { stopLevel: 2, profitLevel: 6 } };
    expect(positionOf(d)).toEqual({ side: "long", entry: 100, stop: 98, target: 106, from: 10, to: 20 });
  });
  it("mirrors a short, and falls back to the second point's distance", () => {
    const d = { kind: "short-position", points: [{ time: 10, price: 100 }, { time: 20, price: 103 }], style: {} };
    expect(positionOf(d)).toEqual({ side: "short", entry: 100, stop: 103, target: 97, from: 10, to: 20 });
  });
  it("is null for anything else", () => {
    expect(positionOf({ kind: "trend-line", points: [{ time: 1, price: 1 }, { time: 2, price: 2 }], style: {} })).toBeNull();
  });
});
