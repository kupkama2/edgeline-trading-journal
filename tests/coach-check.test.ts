import { describe, expect, it } from "vitest";
import { reviewText, setupFacts, setupProblems, trendLine, type CheckSetup } from "../shared/coach-check";
import { centsOf, cleanResult, CHECK_SYSTEM, REVIEW_SYSTEM } from "../server/coach-check";
import { COACH_CARDS } from "../server/coach-cards";

/**
 * The AI check: the setup measured before the model sees it (levels sorted by where they sit in R), the
 * drawing's own mistakes caught without a call, and the model's answer cleaned before it is drawn.
 */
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
      { price: 103, name: "VAH (Wolf)" },
      { price: 97.6, name: "PDL" },
      { price: 99, name: "POC" },
    ]);
    expect(f).toMatch(/between the entry and the first target: VAH \(Wolf\) 103 \(1\.50R\)/);
    expect(f).toMatch(/just beyond the stop.*PDL 97\.6 \(-1\.20R\)/);
    expect(f).toMatch(/inside the risk.*POC 99 \(-0\.50R\)/);
  });

  it("flags a stop just in front of a level, not beyond it", () => {
    expect(facts(long, [{ price: 97.9, name: "box (Tims)" }])).not.toMatch(/just in front of the stop/);
    expect(facts(long, [{ price: 98.1, name: "box (Tims)" }])).toMatch(/just in front of the stop.*box \(Tims\)/);
  });

  it("measures a short the other way round, and a zone by its nearer edge", () => {
    const f = facts(short, [{ price: 96, high: 97, name: "demand (Loma)" }]);
    expect(f).toMatch(/demand \(Loma\) zone 96–97 \(1\.50R\)/);
  });

  it("says when the entry sits inside a zone", () => {
    expect(facts(long, [{ price: 99.5, high: 100.5, name: "box" }])).toMatch(/the entry is inside it/);
  });
});

describe("the model's answer", () => {
  it("keeps known coaches only, once each, and the high warnings first", () => {
    const id = COACH_CARDS[0].id;
    const r = cleanResult(
      {
        verdict: "skip",
        summary: "Into resistance.",
        warnings: [{ kind: "reward", high: false, text: "1.2R" }, { kind: "level", high: true, text: "VAH 0.4R above." }],
        coaches: [{ id, stance: "against", why: "a" }, { id, stance: "take", why: "b" }, { id: "nobody", stance: "take", why: "c" }],
      },
      "claude-sonnet-5-5",
      3.2,
    );
    expect(r.verdict).toBe("skip");
    expect(r.warnings[0].high).toBe(true);
    expect(r.coaches).toEqual([{ id, name: COACH_CARDS[0].name, stance: "against", why: "a" }]);
  });

  it("prices a call from its usage", () => {
    // 2k fresh input at $2, 16k cached at $0.10, 1.5k out at $10 = $0.0206.
    expect(centsOf("claude-sonnet-5-5", { input_tokens: 2000, cache_read_input_tokens: 16000, output_tokens: 1500 })).toBe(2.1);
  });

  it("has a card for every coach, Tom Dante and Crypto Cred among them, and a fixed prompt", () => {
    expect(COACH_CARDS.map((c) => c.id)).toEqual(expect.arrayContaining(["dante", "cred"]));
    expect(COACH_CARDS.length).toBeGreaterThanOrEqual(17);
    expect(CHECK_SYSTEM).not.toMatch(/\d{4}-\d{2}-\d{2}/);
    expect(REVIEW_SYSTEM).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe("a journal trade for review", () => {
  it("measures the plan, gives the read at the entry, and keeps only what was recorded", () => {
    const text = reviewText({
      setup: long,
      dailyAtr: 4,
      reads: [trendLine("4h", null)],
      digest: { symbol: "BTCUSDT", resultR: -1, bestReachR: 1.8, notes: "chased it", exitReason: null, marks: [] },
    });
    expect(text).toMatch(/risk 2\.00% of price/);
    expect(text).toMatch(/4h: not enough candles/);
    expect(text).toMatch(/- bestReachR: 1\.8/);
    expect(text).toMatch(/- notes: chased it/);
    expect(text).not.toMatch(/exitReason|marks/);
  });
  it("says when no stop was recorded", () => {
    expect(reviewText({ setup: null, dailyAtr: null, reads: [], digest: {} })).toMatch(/No stop was recorded/);
  });
});
