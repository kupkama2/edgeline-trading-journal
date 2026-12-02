import { describe, expect, it } from "vitest";
import { todayBoard } from "../shared/today";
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
    expect(b.today).toEqual({ trades: 1, r: 1 });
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
