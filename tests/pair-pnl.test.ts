import { describe, expect, it } from "vitest";
import { foldPairs, pairLead, pairNames, pairResult } from "@shared/pair-pnl";

type L = { id: number; symbol: string; direction: string; size: number; entryPrice: number; pairId: string | null; pnl: number | null; risk: number | null };
const leg = (id: number, symbol: string, direction: string, size: number, entryPrice: number, pnl: number | null, risk: number | null = null, pairId: string | null = "p1"): L => ({
  id,
  symbol,
  direction,
  size,
  entryPrice,
  pairId,
  pnl,
  risk,
});
const pnl = (l: L) => l.pnl;
const risk = (l: L) => l.risk;

describe("foldPairs", () => {
  it("folds a pair's legs into one entry where the first stood, and keeps a lone leg a trade", () => {
    const rows = [leg(1, "AAA", "long", 1, 10, 0, null, null), leg(2, "BBB", "long", 1, 10, 0), leg(3, "CCC", "short", 1, 10, 0, null, null), leg(4, "DDD", "short", 1, 10, 0), leg(5, "EEE", "short", 1, 10, 0, null, "p2")];
    const f = foldPairs(rows);
    expect(f.map((x) => (x.kind === "pair" ? `pair:${x.legs.map((l) => l.id).join(",")}` : x.t.id))).toEqual([1, "pair:2,4", 3, 5]);
  });
});

describe("pairResult", () => {
  it("sums matched legs' P&L and risk into one R", () => {
    const r = pairResult([leg(1, "AAA", "long", 10, 100, 50, 20), leg(2, "BBB", "short", 5, 200, -20, 20)], pnl, risk);
    expect(r.own).toBeNull();
    expect(r.pnl).toBe(30);
    expect(r.risk).toBe(40);
    expect(r.r).toBeCloseTo(0.75);
  });
  it("splits the bigger leg's P&L by value between the pair and its own part", () => {
    // Long 2000 against shorts 500: three quarters of the long is its own.
    const r = pairResult([leg(1, "AAA", "long", 20, 100, 400, 100), leg(2, "BBB", "short", 5, 60, -40, 10), leg(3, "CCC", "short", 10, 20, 0, 10)], pnl, risk);
    expect(r.hedged).toBe(500);
    expect(r.own?.id).toBe(1);
    expect(r.own?.share).toBeCloseTo(0.75);
    expect(r.own?.pnl).toBeCloseTo(300);
    expect(r.pnl).toBeCloseTo(100 - 40 + 0);
    expect(r.own?.r).toBeCloseTo(4);
    expect(r.risk).toBeCloseTo(25 + 20);
    // Nothing lost or counted twice.
    expect((r.pnl as number) + (r.own?.pnl as number)).toBeCloseTo(360);
  });
  it("has no P&L while a leg is unpriced, and no R while a leg's risk is unknown", () => {
    expect(pairResult([leg(1, "AAA", "long", 1, 100, 5, 1), leg(2, "BBB", "short", 1, 100, null, 1)], pnl, risk).pnl).toBeNull();
    const r = pairResult([leg(1, "AAA", "long", 1, 100, 5, 1), leg(2, "BBB", "short", 1, 100, -2, null)], pnl, risk);
    expect(r.pnl).toBe(3);
    expect(r.r).toBeNull();
    expect(pairResult([leg(1, "AAA", "long", 1, 100, 5), leg(2, "BBB", "short", 1, 100, -2)], pnl).r).toBeNull();
  });
});

describe("pairNames and pairLead", () => {
  it("names the sides and opens on a long that is not the own part", () => {
    const legs = [leg(1, "AAA", "long", 1, 1, 0), leg(2, "BBB", "short", 1, 1, 0), leg(3, "CCC", "short", 1, 1, 0), leg(4, "DDD", "short", 1, 1, 0)];
    expect(pairNames(legs)).toEqual({ longs: "AAA", shorts: "BBB +2" });
    expect(pairLead(legs).id).toBe(1);
    expect(pairLead(legs, 1).id).toBe(2);
  });
});

import { onePerPair } from "@shared/pair-pnl";
describe("onePerPair", () => {
  const t = (id: number, pairId: string | null, direction: string, status: string, pnl: number | null, risk: number | null) => ({
    id, pairId, direction, symbol: `S${id}`, size: 1, entryPrice: 10, entryTime: `2026-01-0${id}`, exitTime: status === "closed" ? `2026-01-1${id}` : null, status, pnl, risk,
  });
  const run = (rows: ReturnType<typeof t>[]) => onePerPair(rows, (x) => x.pnl, (x) => x.risk);
  it("counts a settled pair once, its result summed", () => {
    const out = run([t(1, "p", "long", "closed", 30, 10), t(2, "p", "short", "closed", -10, 10), t(3, null, "long", "closed", 5, 5)]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ id: 1, scalp: true, netPnl: 20, riskAmount: 20, entryTime: "2026-01-01", exitTime: "2026-01-12", symbol: "S1 / S2" });
  });
  it("leaves a pair with a leg still running as it is, and has no R where a risk is unknown", () => {
    expect(run([t(1, "p", "long", "open", null, 10), t(2, "p", "short", "closed", -10, 10)])).toHaveLength(2);
    expect(run([t(1, "p", "long", "closed", 30, null), t(2, "p", "short", "closed", -10, 10)])[0]).toMatchObject({ riskAmount: null });
  });
});

import { statTradesOf } from "@shared/pair-pnl";
import { aggregate } from "@shared/metrics";
describe("statTradesOf", () => {
  it("makes a settled pair one trade in the aggregate, with the summed P&L", () => {
    const leg = (id: number, direction: "long" | "short", entry: number, exit: number) =>
      ({ id, pairId: "p", direction, symbol: `S${id}`, size: 1, pointValue: 1, entryPrice: entry, initialStop: direction === "long" ? entry - 1 : entry + 1, exitPrice: exit, entryTime: "2026-01-01T00:00:00Z", exitTime: "2026-01-02T00:00:00Z", status: "closed", fees: 0, funding: 0 }) as never;
    const list = [leg(1, "long", 10, 13), leg(2, "short", 10, 11)];
    const a = aggregate(statTradesOf(list));
    expect(a.count).toBe(1);
  });
});
