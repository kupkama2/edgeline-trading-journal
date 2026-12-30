import { describe, expect, it } from "vitest";
import { emptyFollow, followNext, type FollowTrade, type OwnitLive, type OwnitOrder, type OwnitPosition } from "@shared/ownit-follow";
import { seeOwn } from "@shared/ownit-own";
import { emptyLive } from "@shared/propr-live";
import type { Board } from "@shared/accounts";
import { riskOf } from "../client/src/lib/one-trade";
import { otherIssues, ownitAge, ownitListed, ownitMarked, ownitRows, ownitStale, type OwnitShown } from "../client/src/lib/ownit-rows";
import { bookOf } from "../client/src/pages/trading-home";

const NOW = 1_800_000_000_000;
const order = (x: Partial<OwnitOrder> = {}): OwnitOrder => ({ coin: "ABC", long: true, kind: "limit", size: 10, filled: 0, price: "100", stop: "90", target: "130", ...x });
const position = (x: Partial<OwnitPosition> = {}): OwnitPosition => ({ coin: "ABC", long: true, size: 10, entry: "100", mark: "105", stop: "90", target: "130", ...x });
const coach = (x: Partial<FollowTrade> = {}): FollowTrade => ({ id: "c1", at: 1, source: "demo", coin: "ABC", long: true, entry: 100, stop: 90, target: 130, size: 10, risk: 100, state: "open", left: 10, fill: 100, entered: 3, last: { entry: "100", size: 10 }, openedAt: 5, ...x });
const page = (positions: OwnitPosition[], orders: OwnitOrder[] = [], x: Partial<OwnitShown> = {}, at = NOW): OwnitShown => ({ on: false, readAt: null, trades: [], page: { at, account: "me", positions, orders }, ...x });
const book = (d: OwnitShown, board?: Board) => {
  const { open, waiting } = ownitRows(d);
  return bookOf(open, waiting, board);
};

describe("Ownit's trades on Home", () => {
  it("reserves the known working remainder separately and flags a partial with no verified stop",()=>{
    const trade=coach({entered:0,left:4,held:4,pendingQty:6,pendingStop:94,bare:1});
    const rows=book(page([position({size:4,stop:null})],[order({filled:0.4,stop:"94"})],{trades:[trade]}));
    expect(rows.open).toHaveLength(1);
    expect(rows.open[0]).toMatchObject({stop:null,liveRisk:null});
    expect(rows.waiting).toHaveLength(1);
    expect(rows.waiting[0]).toMatchObject({price:100,size:6,stop:94});
    expect(riskOf(rows.waiting[0])).toBe(36);
  });
  it("lists the owner's own, with its result and what its stop would lose", () => {
    const { open } = book(page([position(), position({ coin: "DEF", long: false, entry: "50", mark: "52", stop: "55", target: null, size: 4 })]));
    expect(open).toHaveLength(2);
    expect(open[0]).toMatchObject({ source: "Ownit", market: "ABC", side: "long", price: 100, stop: 90, target: 130, pnl: 50, r: null, mark: 105 });
    expect(open[1]).toMatchObject({ side: "short", pnl: -8, target: null });
    expect(open.map(riskOf)).toEqual([100, 20]);
  });
  it("measures a coach's trade by what it was sent with, under the coach's name for the market", () => {
    const { open } = ownitRows(page([position()], [], { trades: [coach()] }), [{ id: "c1", instrument: "ES", gap: 10 }]);
    expect(open[0]).toMatchObject({ refs: ["c1"], market: "ES", gap: 10, r: 0.5, initialRisk: 100, opened: 5 });
  });
  it("does not take the owner's own for a coach's on the same market", () => {
    const { open } = book(page([position({ entry: "97", size: 30 })], [], { trades: [coach()] }));
    expect(open[0].refs).not.toContain("c1");
    expect(open[0].r).toBeNull();
  });
  it("finds the stops in the orders where the position does not say them, and claims no risk they do not cover", () => {
    const stops = (n: number) => [order({ kind: "stop", price: "92", size: 5, stop: null, target: null }), order({ kind: "stop", price: "90", size: n, stop: null, target: null })];
    const all = book(page([position({ stop: null, target: null })], stops(5)));
    expect(all.open[0]).toMatchObject({ stop: 92, target: null });
    expect(all.waiting).toEqual([]);
    expect(all.unmatched).toEqual([]);
    expect(riskOf(all.open[0])).toBe(90);
    expect(riskOf(book(page([position({ stop: null })], stops(2))).open[0])).toBeNull();
  });
  it("keeps the position's own stop where another belongs to an order still waiting", () => {
    const more = [order({ kind: "stop", price: "90", stop: null, target: null }), order({ kind: "stop", price: "85", size: 5, stop: null, target: null })];
    expect(riskOf(book(page([position()], more)).open[0])).toBe(100);
  });
  it("tells a long and a short on one market apart, and two markets that share a short name", () => {
    const d = page([position({ coin: "xyz:GOLD", stop: null, target: null }), position({ coin: "flx:GOLD", stop: null, target: null }), position({ coin: "xyz:GOLD", long: false, stop: null, target: null })], [order({ coin: "xyz:GOLD", kind: "stop", price: "95", stop: null, target: null }), order({ coin: "xyz:GOLD", kind: "close", price: "120", size: 4, stop: null, target: null })]);
    const { open, unmatched } = book(d);
    expect(open.map((r) => [r.key, r.stop, r.exits?.length ?? 0])).toEqual([["ownit:xyz:GOLD:long", 95, 2], ["ownit:flx:GOLD:long", null, 0], ["ownit:xyz:GOLD:short", null, 0]]);
    expect(unmatched).toEqual([]);
  });
  it("lists what waits, each under its own name, and no size for one filled in part", () => {
    const { waiting } = book(page([], [order({ price: "80" }), order({ price: "80" }), order({ coin: "xyz:DEF", long: false, price: "50", stop: "55", filled: 0.4 })]));
    expect(waiting).toHaveLength(3);
    expect(new Set(waiting.map((r) => r.key)).size).toBe(3);
    expect(waiting[0]).toMatchObject({ price: 80, stop: 90, target: 130, size: 10, coin: "ABC" });
    expect(waiting[2]).toMatchObject({ side: "short", size: null });
    expect(riskOf(waiting[2])).toBeNull();
  });
  it("gives a coach only the order that is theirs", () => {
    const rests = { trades: [coach({ state: "resting", last: undefined, left: undefined, fill: undefined, entered: undefined })] };
    const refs = (orders: OwnitOrder[], x: Partial<OwnitShown> = rests) => ownitRows(page([], orders, x)).waiting.map((r) => r.refs?.[0] === "c1");
    expect(refs([order(), order({ price: "100.05", size: 3, stop: "95" })])).toEqual([true, false]);
    // Two that could be: neither is claimed.
    expect(refs([order(), order()])).toEqual([false, false]);
    expect(refs([order({ long: false })])).toEqual([false]);
    // Theirs is on already: this one is added by the owner.
    expect(refs([order({ price: "100.05", size: 3 })], { trades: [coach()] })).toEqual([false]);
  });
  it("shows orders that belong to no position, and calls none unprotected beside one it cannot name", () => {
    const d = book(page([position({ stop: null, target: null })], [order({ kind: "other", price: null }), order({ coin: "DEF", kind: "stop" })]));
    expect(d.unmatched.map((r) => [r.market, r.kind])).toEqual([["ABC", "order"], ["DEF", "stop"]]);
    expect(d.open[0].guarded).toBe(true);
    expect(book(page([position({ stop: null })])).open[0].guarded).toBe(false);
  });
  it("follows the market between readings, and keeps the last result where the market has no price", () => {
    const row = ownitRows(page([position()], [], { trades: [coach()] })).open[0];
    expect(ownitMarked(row, 110)).toMatchObject({ mark: 110, pnl: 100, r: 1 });
    expect(ownitMarked(row, undefined)).toMatchObject({ mark: 105, pnl: 50, r: 0.5 });
    // Another market's price: the page's stands.
    expect(ownitMarked(row, 0.5)).toMatchObject({ mark: 105, pnl: 50 });
    expect(ownitMarked({ ...row, side: "short" }, 110).pnl).toBe(-100);
  });
  it("says so when no browser has read it for a while, and only when there is something to say it of", () => {
    const min = 60_000;
    expect(ownitStale(page([position()], [], {}, NOW - 9 * min), NOW)).toBe(false);
    expect(ownitStale(page([position()], [], {}, NOW - 11 * min), NOW)).toBe(true);
    expect(ownitStale(page([position()], [], { on: true }, NOW - 6 * min), NOW)).toBe(true);
    const missed = (at: number) => ({ missed: { at, text: "No Ownit tab is open." } });
    expect(ownitAge(page([position()], [], missed(NOW), NOW - 9 * min), NOW)).toBeNull();
    expect(ownitAge(page([position()], [], missed(NOW), NOW - 72 * min), NOW)).toBe("Ownit as of 1 h 12 min ago: No Ownit tab is open.");
    expect(ownitAge(page([position()], [], missed(NOW - 90 * min), NOW - 11 * min), NOW)).toBe("Ownit as of 11 min ago");
    // Nobody has tried for a while: why it failed then says nothing of now.
    expect(ownitAge(page([position()], [], missed(NOW - 60 * min), NOW - 72 * min), NOW)).toBe("Ownit as of 1 h 12 min ago");
    expect(ownitListed(page([]), NOW)).toBe(false);
    expect(ownitListed(page([], [order()]), NOW)).toBe(true);
    expect(ownitListed(page([position()], [], {}, NOW - 13 * 60 * min), NOW)).toBe(false);
    expect(ownitListed({ ...page([]), page: null }, NOW)).toBe(false);
  });
  it("is one trade with the same call on Propr", () => {
    const own = ownitRows(page([position()], [], { trades: [coach()] })).open[0];
    const board = { rows: [{ id: "row", cells: { propr: { refs: [{ id: "c1" }] } } }] } as unknown as Board;
    const { open } = bookOf([{ ...own, key: "p-1", source: "Propr · Auto" }, own], [], board);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ source: "Propr + Ownit", pnl: 100, size: 20 });
  });
  it("does not call the other accounts incomplete for a page read a while ago", () => {
    expect(otherIssues(["Ownit"], true)).toBe(false);
    expect(otherIssues(["Ownit"], false)).toBe(true);
    expect(otherIssues(["Ownit", "Propr"], true)).toBe(true);
  });
  it("has the name the Accounts board gives the owner's own, so one of them on two accounts is one row", () => {
    const d: OwnitLive = { ...emptyFollow() };
    const snap = { account: "me", size: 1, equity: 1, room: 1, positions: [position()], orders: [order({ price: "80" })] };
    seeOwn(d, snap, NOW);
    const { open, waiting } = ownitRows({ ...page(snap.positions, snap.orders), own: d.own });
    expect(open[0].refs).toEqual([d.own!.list.find((t) => t.open)!.ref]);
    expect(waiting[0].refs).toEqual([d.own!.list.find((t) => !t.open)!.ref]);
    const board = { rows: [{ id: "row", cells: { hl: { refs: [{ id: "journal:1" }] }, ownit: { refs: [{ id: open[0].refs![0] }] } } }] } as unknown as Board;
    const both = bookOf([{ ...open[0], key: "journal-1", source: "Hyperliquid · Journal", refs: ["journal:1"] }, ...open], [], board).open;
    expect(both).toHaveLength(1);
    expect(both[0].source).toBe("Hyperliquid + Ownit");
    // Each at its own 1R: 50 of 100 on both.
    expect(open[0].r).toBe(0.5);
    expect(both[0].r).toBeCloseTo(0.5);
  });
  it("comes from the last reading of Ownit, everything on it", () => {
    const doc = { ...emptyFollow(), on: true, account: "me", size: 100_000, runner: "b" };
    const snap = { account: "me", size: 100_000, equity: 1, room: 3_000, positions: [position()], orders: [order({ coin: "DEF" })] };
    followNext(doc, emptyLive(1), snap, NOW);
    expect(doc.page).toEqual({ at: NOW, account: "me", positions: snap.positions, orders: snap.orders });
    followNext(doc, emptyLive(1), { ...snap, account: "other", positions: [] }, NOW + 1);
    expect(doc.page?.positions).toHaveLength(1);
  });
});
