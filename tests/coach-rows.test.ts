import { describe, expect, it } from "vitest";
import { emptyHlCoach, type HlTrade } from "@shared/coach-hl";
import { boardOf, hlView, liveView } from "@shared/accounts";
import type { ProprLive } from "@shared/propr-live";
import { coachRows, coachTrade, coachesStale, type HlCoachLive } from "../client/src/lib/coach-rows";
import { tradeView } from "../client/src/lib/home-trade";
import { oneTrade } from "../client/src/lib/one-trade";
import { waitingPlans } from "../client/src/lib/waiting-plans";

const NOW = 1_800_000_000_000;
const trade = (id: string, x: Partial<HlTrade> = {}, hl: Partial<HlTrade["hl"]> = {}): HlTrade => ({ id, source: "coach-a", instrument: "ABC", ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 20, risk: 103 }, leverage: 2, at: 1, posted: 1, plan: { entry: 100, stop: 95 }, state: "resting", stop: 95, took: [], sends: [], n: 0, hl: { asset: 1, max: 10, ...hl }, ...x });
const on = (id: string, x: Partial<HlTrade> = {}, hl: Partial<HlTrade["hl"]> = {}) => trade(id, { state: "open", filledAt: 2, fill: 100, qty: 20, stopQty: 20, ...x }, hl);
const pos = { id: "ABC", coin: "ABC", side: "long", mark: 102, pnl: 40, qty: 20 };
const doc = (trades: HlTrade[], x: Partial<HlCoachLive> = {}): HlCoachLive => ({ enabled: true, on: true, at: NOW, trades, positions: trades.some((t) => t.state === "open") ? [pos] : [], ...x });

describe("the coaches' Hyperliquid trades on Home", () => {
  it("lists one that is on with its size, result and what its stop would lose", () => {
    const { open, waiting } = coachRows(doc([on("a"), trade("old", { state: "done" })]), NOW);
    expect(waiting).toEqual([]);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ refs: ["a"], market: "ABC", side: "long", price: 100, size: 20, stop: 95, target: 115, pnl: 40, mark: 102, liveRisk: 100, initialRisk: 103, fee: 0.00045, source: "Hyperliquid Coaches", href: "/calls/hyperliquid/trade:a" });
    expect(open[0].r).toBeCloseTo(40 / 103);
  });
  it("uses the owner's own stop and target, and claims no stop that does not hold it", () => {
    expect(coachRows(doc([on("a", { mine: { stop: 98, target: 120 } })]), NOW).open[0]).toMatchObject({ stop: 98, target: 120, liveRisk: 40 });
    expect(coachRows(doc([on("a", { stopQty: undefined })]), NOW).open[0]).toMatchObject({ stop: null, liveRisk: null });
  });
  it("lists every order of a zone as one plan, and the parts still out once the first has filled", () => {
    const zone = { ticket: { coin: "ABC", side: "long" as const, entry: 100, stop: 95, target: 115, size: 10, risk: 200, rungs: [{ entry: 99, size: 10 }, { entry: 98, size: 10 }] } };
    const all = waitingPlans(coachRows(doc([trade("a", zone)]), NOW).waiting).plans;
    expect(all).toHaveLength(1);
    expect(all[0].entries.map((e) => e.price)).toEqual([100, 99, 98]);
    // One was refused, or is gone: only what may still fill.
    expect(coachRows(doc([trade("a", zone, { left: [{ n: 0, price: 100, size: 10 }, { n: 2, price: 98, size: 10 }] })]), NOW).waiting.map((o) => o.price)).toEqual([100, 98]);
    const part = on("a", zone, { left: [{ n: 2, price: 98, size: 4 }] });
    expect(coachRows(doc([part]), NOW).waiting.map((o) => [o.price, o.size])).toEqual([[98, 4]]);
    expect(coachRows(doc([{ ...part, how: "closing" }]), NOW).waiting).toEqual([]);
  });
  it("lists what the owner put on that account himself, without a word on a stop it does not know", () => {
    const d = doc([on("a")], { positions: [pos, { id: "DEF", coin: "DEF", side: "short", mark: 50, pnl: 30, qty: 10 }] });
    expect(coachRows(d, NOW).open).toHaveLength(1);
    const own = coachRows(d, NOW, true).open;
    expect(own).toHaveLength(2);
    // One of theirs that filled a moment ago is not his.
    expect(coachRows({ ...d, trades: [trade("a")] }, NOW, true).open.map((r) => r.market)).toEqual(["DEF"]);
    expect(own[1]).toMatchObject({ market: "DEF", side: "short", price: 53, size: 10, pnl: 30, stop: null, guarded: true });
  });
  it("is out of date only once a read is really missing", () => {
    const min = 60_000;
    expect(coachesStale(doc([], { at: NOW - 6 * min }), NOW)).toBe(false);
    expect(coachesStale(doc([], { at: NOW - 11 * min }), NOW)).toBe(true);
    expect(coachesStale(doc([on("a")], { at: NOW - 6 * min }), NOW)).toBe(true);
    expect(coachesStale(doc([], { on: false, at: null }), NOW)).toBe(false);
  });
  it("knows its own trades in a journal that follows the same wallet, and no others", () => {
    const d = doc([on("a", { ticket: { coin: "xyz:ABC", side: "long", entry: 100, stop: 95, target: 115, size: 20, risk: 103 } })]);
    expect(coachTrade(d, { symbol: "abc", direction: "long" })).toBe(true);
    expect(coachTrade(d, { symbol: "ABC", direction: "short" })).toBe(false);
    expect(coachTrade(d, { symbol: "DEF", direction: "long" })).toBe(false);
  });
  it("draws a coach's future in the coach's prices once on, and an order at the market's own", () => {
    const es = { instrument: "ES", gap: 10, ticket: { coin: "ABC", side: "long" as const, entry: 100, stop: 95, target: 115, size: 20, risk: 103 } };
    expect(tradeView(coachRows(doc([on("a", es)]), NOW).open[0], false)).toMatchObject({ market: "ES", parts: [{ entry: 110, stop: 105 }] });
    expect(coachRows(doc([trade("a", es)]), NOW).waiting[0]).toMatchObject({ market: "ABC", coin: "ABC", price: 100 });
  });
  it("is one trade with the same call on Propr", () => {
    const t = on("a");
    const { hl: _, ...same } = { ...t, positionId: "p" };
    const propr = liveView("propr", { on: true, account: "a", size: 1, from: 0, trades: [same], decisions: [], positions: [{ ...pos, id: "p" }] } as ProprLive, true, NOW, NOW);
    const board = boardOf([propr, hlView({ ...emptyHlCoach(), on: true, trades: [t], positions: [pos], readAt: NOW }, true, NOW)]);
    const rows = oneTrade([{ ...coachRows(doc([t]), NOW).open[0], key: "p-1", source: "Propr · Auto" }, coachRows(doc([t]), NOW).open[0]], board);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "Propr + Hyperliquid Coaches", size: 40, pnl: 80 });
  });
});
