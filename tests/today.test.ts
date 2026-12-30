import { describe, expect, it } from "vitest";
import { trade } from "./helpers";

/** Open, 1 unit, entry 100, stop 90, target 130: one R is ten points. */
const live = (over: Record<string, unknown> = {}) =>
  trade({ status: "open", exitPrice: null, exitTime: null, exitReason: null, entryPrice: 100, initialStop: 90, initialTarget: 130, size: 1, ...over } as any);
/** Closed long from 100 with a stop at 90, out at the price given. */
const done = (id: number, exitPrice: number, exitTime: string) =>
  trade({ id, status: "closed", entryPrice: 100, initialStop: 90, initialTarget: 130, size: 1, exitPrice, exitTime, entryTime: exitTime } as any);
const fill = (id: number, kind: "add" | "partial", price: number, size: number) => ({ id, tradeId: 1, kind, price, size, time: "2026-08-03T10:00:00Z", note: null }) as any;

// A Wednesday at noon, local.
const NOW = new Date(2026, 7, 5, 12, 0, 0);
const local = (y: number, m: number, d: number, h = 10) => new Date(y, m, d, h).toISOString();

describe("the Today board", () => {
  it("prices an open trade in R against its mark, and its distance to the stop and the target", () => {
    const b = todayBoard([live({ id: 1 })], { 1: { price: 105 } }, NOW);
    expect(b.open).toHaveLength(1);
    expect(b.open[0].openR).toBeCloseTo(0.5);
    expect(b.open[0].toStopR).toBeCloseTo(1.5);
    expect(b.open[0].toTargetR).toBeCloseTo(2.5);
    expect(b.open[0].leftPct).toBe(100);
    expect(b.open[0].bookedR).toBe(0);
    expect(b.atRiskR).toBeCloseTo(1);
  });

  it("says what a partial banked, in R of the opening risk, and how much is left", () => {
    // 4 units risking 40; half taken at 120 banks 40: one R, half left.
    const b = todayBoard([live({ id: 1, size: 4, fills: [fill(1, "partial", 120, 2)] })], { 1: { price: 110 } }, NOW);
    expect(b.open[0].leftPct).toBeCloseTo(50);
    expect(b.open[0].bookedR).toBeCloseTo(1);
    expect(b.bookedR).toBeCloseTo(1);
    // What is still on is told apart from it: 2 units, ten points up, on 40 of risk.
    expect(b.open[0].openR).toBeCloseTo(0.5);
    expect(b.openR).toBeCloseTo(0.5);
    // The bar shows price, not money: 110 stands halfway between the stop at 90 and the target at 130, the entry a quarter in.
    const bar = standingBar(b.open[0]);
    expect(bar?.price).toBeCloseTo(0.5);
    expect(bar?.entry).toBeCloseTo(0.25);
  });

  it("leaves the open figure blank without a live price, and puts the trade nearest its stop first", () => {
    const b = todayBoard([live({ id: 1 }), live({ id: 2 }), live({ id: 3 })], { 1: { price: 120 }, 2: { price: 92 } }, NOW);
    expect(b.open.map((t) => t.id)).toEqual([2, 1, 3]);
    expect(b.open[2].openR).toBeNull();
    expect(b.openR).toBeCloseTo(2 - 0.8);
  });

  it("flags a trade whose price is through its stop", () => {
    const b = todayBoard([live({ id: 1 })], { 1: { price: 89 } }, NOW);
    expect(b.open[0].crossed).toBe("stop");
  });

  it("counts today, the week from Monday and the month, each in R", () => {
    const b = todayBoard(
      [
        done(1, 110, local(2026, 7, 5, 9)), // today, +1R
        done(2, 95, local(2026, 7, 4)), // Tuesday, −0.5R
        done(3, 120, local(2026, 7, 3)), // Monday, +2R
        done(4, 90, local(2026, 7, 2)), // Sunday: last week, this month, −1R
        done(5, 130, local(2026, 6, 30)), // last month
      ],
      undefined,
      NOW,
    );
    expect(b.today).toMatchObject({ trades: 1, r: 1 });
    // And in dollars: one unit from 100, so +$10 today, +$25 this week, +$15 this month.
    expect(b.today.usd).toBeCloseTo(10);
    expect(b.week.usd).toBeCloseTo(25);
    expect(b.month.usd).toBeCloseTo(15);
    expect(b.week.trades).toBe(3);
    expect(b.week.r).toBeCloseTo(2.5);
    expect(b.month.trades).toBe(4);
    expect(b.month.r).toBeCloseTo(1.5);
    expect(b.recent).toEqual({ trades: 5, wins: 3, winRate: 0.6 });
    expect(b.lastClosed.map((c) => c.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it("counts orders waiting for a fill apart from what is open", () => {
    const b = todayBoard([live({ id: 1, status: "pending" }), live({ id: 2 })], undefined, NOW);
    expect(b.pending).toBe(1);
    expect(b.open.map((t) => t.id)).toEqual([2]);
  });
});

import { needsYou, standingBar, todayBoard } from "../shared/today";

describe("where price stands between the stop and the target", () => {
  it("puts the stop at 0, the target at 1, and the entry where it was", () => {
    // Entry 100, stop 90, target 130, price 105: 1.5R to the stop, 2.5R to the target, +0.5R open.
    const bar = standingBar({ openR: 0.5, toStopR: 1.5, toTargetR: 2.5 });
    expect(bar?.price).toBeCloseTo(1.5 / 4);
    expect(bar?.entry).toBeCloseTo(1 / 4);
  });
  it("marks how far it went each way since the entry, on the same scale", () => {
    // Entry 100, stop 90, target 130, price 105; it went to 112 and down to 96.
    const b = todayBoard([live({ id: 1 })], { 1: { price: 105, hi: 112, lo: 96 } }, NOW);
    expect(b.open[0].bestR).toBeCloseTo(1.2);
    expect(b.open[0].worstR).toBeCloseTo(-0.4);
    const bar = standingBar(b.open[0]);
    expect(bar?.best).toBeCloseTo(22 / 40);
    expect(bar?.worst).toBeCloseTo(6 / 40);
    // A short reads them the other way round; without a high and low there is nothing to mark.
    const s = todayBoard([live({ id: 2, direction: "short", initialStop: 110, initialTarget: 70 })], { 2: { price: 95, hi: 104, lo: 88 } }, NOW);
    expect(s.open[0].bestR).toBeCloseTo(1.2);
    expect(s.open[0].worstR).toBeCloseTo(-0.4);
    expect(standingBar(todayBoard([live({ id: 3 })], { 3: { price: 105 } }, NOW).open[0])?.best).toBeNull();
  });
  it("is absent without a stop or a target, and stays on the bar when price is through either", () => {
    expect(standingBar({ openR: 0.5, toStopR: null, toTargetR: 2 })).toBeNull();
    expect(standingBar({ openR: -1.2, toStopR: -0.2, toTargetR: 4.2 })?.price).toBe(0);
  });
});

describe("the one list of what is waiting", () => {
  const quiet = { open: [], unreviewed: 0, oldestUnreviewed: null, reviewHref: "/review", noOutcome: 0, missing: 0, freshMoves: 0, exportAgeDays: 0, planWritten: true };
  it("is empty when nothing is", () => {
    expect(needsYou(quiet)).toEqual([]);
  });
  it("puts money at risk first, then the record, then the portfolios followed", () => {
    const b = todayBoard([live({ id: 7, symbol: "SOL" })], { 7: { price: 91 } }, NOW);
    const list = needsYou({ ...quiet, open: b.open, unreviewed: 6, oldestUnreviewed: "Monday", noOutcome: 5, missing: 2, freshMoves: 2, exportAgeDays: 3, planWritten: false });
    expect(list.map((n) => n.id)).toEqual(["near-stop", "review", "outcome", "missing", "moves", "export", "plan"]);
    expect(list[0].what).toBe("SOL is 0.1R from its stop");
    expect(list[0].href).toBe("/trade/7");
    expect(list[1].n).toBe(6);
  });
  it("leaves out the portfolios for someone who follows none, and a fresh export", () => {
    const list = needsYou({ ...quiet, freshMoves: null, exportAgeDays: null });
    expect(list).toEqual([]);
    expect(needsYou({ ...quiet, exportAgeDays: 1 })).toEqual([]);
  });
});
