import { describe, expect, it } from "vitest";
import { SCORE_MIN_SAMPLE, scorecard } from "../shared/scorecard";
import { localIso, trade } from "./helpers";

/** A closed trade worth `r` R. Entry 100, stop 90, so exit = 100 + 10r. */
const at = (r: number, over: Parameters<typeof trade>[0] = {}) =>
  trade({ exitPrice: 100 + 10 * r, ...over });

const many = (n: number, r: number, over: Parameters<typeof trade>[0] = {}) =>
  Array.from({ length: n }, () => at(r, over));

describe("scorecard", () => {
  it("pairs win rate with payoff, because neither means anything alone", () => {
    // 8 wins of +0.2R, 2 losses of −1R: 80% winners, and it loses money.
    const s = scorecard([...many(8, 0.2), ...many(2, -1)]);
    expect(s.winRate).toBeCloseTo(0.8);
    expect(s.payoff).toBeCloseTo(0.2);
    expect(s.expectancyR).toBeCloseTo(-0.04);
  });

  it("withholds a score until there is enough evidence", () => {
    const few = scorecard(many(SCORE_MIN_SAMPLE - 1, 1));
    expect(few.score).toBeNull();
    expect(few.verdict).toMatch(/1 more closed trade before a score/);
    expect(scorecard(many(SCORE_MIN_SAMPLE, 1)).score).not.toBeNull();
  });

  it("ranks a steady edge above a lucky one at the same expectancy", () => {
    // Both average +0.5R over 40 trades: one grinds it out with ordinary
    // winners and losers, the other is 39 scratches and one lottery ticket.
    const steady = scorecard([...many(20, 1.5), ...many(20, -0.5)]);
    const lumpy = scorecard([...many(39, -0.25), ...many(1, 29.75)]);
    expect(steady.expectancyR).toBeCloseTo(lumpy.expectancyR, 4);
    const c = (s: typeof steady) => s.parts.find((p) => p.label === "Consistency")!.points;
    expect(c(steady)).toBeGreaterThan(c(lumpy));
    expect(steady.score!).toBeGreaterThan(lumpy.score!);
  });

  it("is unmoved by trading the same edge larger", () => {
    const small = scorecard(many(25, 1));
    const big = scorecard(many(25, 1, { size: 10 }));
    expect(big.score).toBe(small.score);
    expect(big.totalPnL).toBeGreaterThan(small.totalPnL);
  });

  it("treats a flawless run as perfectly consistent, not inconsistent", () => {
    // Degenerate but worth pinning: identical results have zero variance.
    const s = scorecard(many(25, 1));
    expect(s.parts.find((p) => p.label === "Consistency")!.points).toBe(25);
  });

  it("credits a clean log and names the weakest part", () => {
    const sloppy = scorecard(many(25, 0.6));
    const clean = scorecard(many(25, 0.6, { rationale: "vah retest", exitReason: "target" }));
    const d = (s: typeof clean) => s.parts.find((p) => p.label === "Discipline")!.points;
    expect(d(clean)).toBeGreaterThan(d(sloppy));
    // The verdict names the weak part and the figure under it — no line
    // grading the record, which the score above it already does.
    expect(sloppy.verdict).toContain("Discipline");
    expect(sloppy.verdict).toContain(`${d(sloppy)}/25`);
    expect(sloppy.verdict).not.toMatch(/good record|not profitable/i);
  });

  it("shows the arithmetic behind the two ratios", () => {
    // The hints on the card are these numbers, so a figure can be checked by
    // hand rather than taken on faith.
    const s = scorecard([...many(3, 2), ...many(2, -1)]);
    expect(s.wins).toBe(3);
    expect(s.losses).toBe(2);
    expect(s.grossWin / s.grossLoss).toBeCloseTo(s.profitFactor, 10);
    expect(s.wins / s.count).toBeCloseTo(s.winRate, 10);
  });

  it("builds a cumulative curve in exit order", () => {
    const s = scorecard([
      at(1, { exitTime: localIso(2026, 8, 3, 10) }),
      at(-1, { exitTime: localIso(2026, 8, 2, 10) }),
      at(2, { exitTime: localIso(2026, 8, 4, 10) }),
    ]);
    expect(s.curve).toEqual([-1, 0, 2]);
    expect(s.totalR).toBe(2);
  });
});

describe("what the scorecard counts, and what it says it left out", () => {
  it("nets fees before deciding whether a trade won", () => {
    // +$2 of price action, $5 of fees: a loss, and counted as one.
    const s = scorecard([trade({ exitPrice: 100.2, fees: 5 }), ...many(3, 1)]);
    expect(s.wins).toBe(3);
    expect(s.losses).toBe(1);
    expect(s.totalPnL).toBeCloseTo(0.2 - 5 + 3 * 10);
    expect(s.noFee).toBe(3);
  });

  it("keeps a closed trade with no stop in the money and out of the R figures", () => {
    /*
     * A venue's fills can close a trade nobody set a stop on. It made or
     * lost real money, so the dollar figures have it; it has no R, so it is
     * neither a win nor a loss and not a flat step in the curve — and the
     * card is told how many were left out, rather than quietly diluting
     * the win rate by that many.
     */
    const s = scorecard([...many(2, 1), trade({ exitPrice: 90 }), trade({ initialStop: null, exitPrice: 130 })]);
    expect(s.count).toBe(4);
    expect(s.measured).toBe(3);
    expect(s.unmeasured).toBe(1);
    expect(s.wins).toBe(2);
    expect(s.losses).toBe(1);
    expect(s.winRate).toBeCloseTo(2 / 3);
    expect(s.expectancyR).toBeCloseTo((1 + 1 - 1) / 3);
    expect(s.curve).toHaveLength(3);
    expect(s.totalPnL).toBeCloseTo(10 + 10 - 10 + 30);
  });

  it("counts the trades that carry no fee at all", () => {
    const s = scorecard([trade({ fees: 1.2 }), trade({ fees: 0 }), trade({ fees: null })]);
    expect(s.noFee).toBe(1);
  });
});
