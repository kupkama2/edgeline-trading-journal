import { describe, expect, it } from "vitest";
import { ANSWER_MIN_HABIT, ANSWER_MIN_TRADES, statsAnswer } from "../shared/stats-answer";
import { trade } from "./helpers";

/** Entry 100, stop 90: an exit at 120 is +2R, at 90 is −1R. One trade a day from 3 August, at the hour given. */
let next = 1;
const t = (r: number, over: Record<string, unknown> = {}, hour = 9) => {
  const id = next++;
  const day = String(2 + id).padStart(2, "0");
  const at = new Date(2026, 7, Number(day), hour, 30).toISOString();
  return trade({ id, entryTime: at, exitTime: at, exitPrice: 100 + r * 10, ...over } as any);
};
const many = (n: number, r: number, over: Record<string, unknown> = {}, hour = 9) => Array.from({ length: n }, () => t(r, over, hour));

describe("the answer at the top of the stats", () => {
  it("says so when there is nothing closed, and when nothing closed has a stop", () => {
    const empty = statsAnswer([]);
    expect(empty.trades).toBe(0);
    expect(empty.winRate).toBeNull();
    expect(empty.drawdown).toBeNull();
    expect(empty.working).toEqual([]);
    expect(empty.sentence).toMatch(/^No closed trades/);

    const noStop = statsAnswer(many(3, 1, { initialStop: null }));
    expect(noStop.trades).toBe(3);
    expect(noStop.measured).toBe(0);
    expect(noStop.sentence).toMatch(/none with a stop/);
  });

  it("adds up the record: total, win rate, the average win and loss, and the deepest fall", () => {
    // +2, +2, −1, −1, −1, +2: total +3R, half won, a 3R fall over three days, recovered... not quite (peak 4, ends 3).
    const a = statsAnswer([t(2), t(2), t(-1), t(-1), t(-1), t(2)]);
    expect(a.measured).toBe(6);
    expect(a.totalR).toBeCloseTo(3);
    expect(a.winRate).toBeCloseTo(0.5);
    expect(a.avgWinR).toBeCloseTo(2);
    expect(a.avgLossR).toBeCloseTo(-1);
    expect(a.drawdown?.r).toBeCloseTo(3);
    expect(a.drawdown?.recovered).toBe(false);
    expect(a.sentence.startsWith("Up 3.0R over 6 trades.")).toBe(true);
  });

  it("names what is working and what is costing only where there are enough trades to carry it", () => {
    const limit = many(ANSWER_MIN_TRADES, 2, { entryType: "limit", symbol: "BTC" });
    const market = many(ANSWER_MIN_TRADES, -1, { entryType: "market", symbol: "SOL" });
    const a = statsAnswer([...limit, ...market]);
    expect(a.working.map((f) => f.id)).toContain("entry:limit");
    expect(a.costing.map((f) => f.id)).toContain("entry:market");
    expect(a.working[0].totalR).toBeCloseTo(10);
    expect(a.working[0].share).toBe(1);
    expect(a.sentence).toMatch(/The most comes from .*\+10\.0R over 5.*given back by .*−5\.0R over 5/);

    // One trade short on each side: nothing may be named, and the sentence says why.
    const thin = statsAnswer([...limit.slice(1), ...market.slice(1)]);
    expect(thin.working).toEqual([]);
    expect(thin.costing).toEqual([]);
    expect(thin.sentence).toMatch(/cannot be said yet/);
  });

  it("does not name a group that is the whole record, or one too small in R to matter", () => {
    // Every trade is a limit entry on BTC at the same hour: each slice is the total under another name.
    const all = statsAnswer(many(8, 1, { entryType: "limit", symbol: "BTC" }));
    expect(all.working).toEqual([]);
    // Five trades that net to +0.2R are a group, and not a finding.
    const flat = statsAnswer([...many(3, 0.4, { symbol: "ETH" }), ...many(2, -0.5, { symbol: "ETH" }), ...many(6, 1, { symbol: "BTC" })]);
    expect(flat.working.map((f) => f.id)).not.toContain("symbol:ETH");
    expect(flat.costing.map((f) => f.id)).not.toContain("symbol:ETH");
  });

  it("takes a habit on three trades, and tilt as a habit", () => {
    const tags = [{ id: 7, name: "Chased" }] as any;
    const chased = many(ANSWER_MIN_HABIT, -1, { mistakeTagIds: [7] });
    const tilted = many(ANSWER_MIN_HABIT, -1, { tilt: true });
    const a = statsAnswer([...many(6, 1), ...chased, ...tilted], tags);
    const ids = a.costing.map((f) => f.id);
    expect(ids).toContain("habit:7");
    expect(ids).toContain("habit:tilt");
    expect(a.costing.find((f) => f.id === "habit:7")?.label).toBe("trades tagged “Chased”");
  });

  it("breaks a tie the same way whatever order the trades come in, and keeps to two of a kind and four in all", () => {
    const mk = () => [
      ...many(5, 1, { symbol: "AAA" }, 9),
      ...many(5, 1, { symbol: "BBB" }, 10),
      ...many(5, 1, { symbol: "CCC" }, 11),
      ...many(5, 1, { symbol: "DDD" }, 12),
      ...many(5, -1, { symbol: "EEE" }, 13),
    ];
    const one = statsAnswer(mk());
    const two = statsAnswer(mk().reverse());
    expect(one.working.map((f) => f.id)).toEqual(two.working.map((f) => f.id));
    expect(one.working).toHaveLength(4);
    const kinds = one.working.map((f) => f.kind);
    expect(kinds.filter((k) => k === "symbol")).toHaveLength(2);
    expect(kinds.filter((k) => k === "hour")).toHaveLength(2);
    // Equal R and equal trades: hours before symbols, then by name.
    expect(one.working.map((f) => f.label)).toEqual(["entries at 09:00", "entries at 10:00", "AAA", "BBB"]);
  });

  it("carries no money, so it reads the same with amounts hidden", () => {
    const a = statsAnswer([...many(5, 2, { entryType: "limit", size: 1000 }), ...many(5, -1, { entryType: "market", size: 1000 })]);
    const text = JSON.stringify(a);
    expect(text).not.toContain("$");
    expect(Object.keys(a).some((k) => /pnl|dollar|money|usd/i.test(k))).toBe(false);
    expect(a.working.concat(a.costing).every((f) => !Object.keys(f).some((k) => /pnl|dollar|money|usd/i.test(k)))).toBe(true);
  });
});
