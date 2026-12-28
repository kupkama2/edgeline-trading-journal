import { describe, expect, it } from "vitest";
import { emptyFollow, followNext, type FollowTrade, type OwnitOrder, type OwnitPosition } from "@shared/ownit-follow";
import { emptyLive } from "@shared/propr-live";
import type { Board } from "@shared/accounts";
import { riskOf } from "../client/src/lib/one-trade";
import { ownitRows, ownitStale, type OwnitPage } from "../client/src/lib/ownit-rows";
import { bookOf } from "../client/src/pages/trading-home";

const NOW = 1_800_000_000_000;
const order = (x: Partial<OwnitOrder> = {}): OwnitOrder => ({ coin: "ABC", long: true, kind: "limit", size: 10, filled: 0, price: "100", stop: "90", target: "130", ...x });
const position = (x: Partial<OwnitPosition> = {}): OwnitPosition => ({ coin: "ABC", long: true, size: 10, entry: "100", mark: "105", stop: "90", target: "130", ...x });
const coach = (x: Partial<FollowTrade> = {}): FollowTrade => ({ id: "c1", at: 1, source: "demo", coin: "ABC", long: true, entry: 100, stop: 90, target: 130, size: 10, risk: 100, state: "open", last: { entry: "100", size: 10 }, openedAt: 5, ...x });
const page = (positions: OwnitPosition[], orders: OwnitOrder[] = [], x: Partial<OwnitPage> = {}): OwnitPage => ({ on: true, readAt: NOW, trades: [], page: { positions, orders }, ...x });
const book = (d: OwnitPage, board?: Board) => {
  const { open, waiting } = ownitRows(d, [], NOW);
  return bookOf(open, waiting, board);
};

describe("Ownit's trades on Home", () => {
  it("lists the owner's own, with its result and what its stop would lose", () => {
    const { open } = book(page([position(), position({ coin: "DEF", long: false, entry: "50", mark: "52", stop: "55", target: null, size: 4 })]));
    expect(open).toHaveLength(2);
    expect(open[0]).toMatchObject({ source: "Ownit", market: "ABC", side: "long", price: 100, stop: 90, target: 130, pnl: 50, r: null, mark: 105 });
    expect(open[1]).toMatchObject({ side: "short", pnl: -8, target: null });
    expect(open.map(riskOf)).toEqual([100, 20]);
  });
  it("measures a coach's trade by what it was sent with, under the coach's name for the market", () => {
    const { open } = ownitRows(page([position()], [], { trades: [coach()] }), [{ id: "c1", instrument: "ES", gap: 10 }], NOW);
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
  it("lists what waits, each under its own name, and no size for one filled in part", () => {
    const { waiting } = book(page([], [order(), order(), order({ coin: "xyz:DEF", long: false, price: "50", stop: "55", filled: 0.4 })], { trades: [coach({ state: "resting", last: undefined })] }));
    expect(waiting).toHaveLength(3);
    expect(new Set(waiting.map((r) => r.key)).size).toBe(3);
    expect(waiting[0]).toMatchObject({ refs: ["c1"], price: 100, stop: 90, target: 130, size: 10, coin: "ABC" });
    expect(waiting[2]).toMatchObject({ side: "short", size: null });
    expect(riskOf(waiting[2])).toBeNull();
  });
  it("keeps the trades but claims no result once the browser that reads is closed", () => {
    const d = page([position()], [], { readAt: NOW - 6 * 60_000 });
    expect(ownitStale(d, NOW)).toBe(true);
    expect(book(d).open[0]).toMatchObject({ price: 100, stop: 90, pnl: undefined, mark: undefined, r: null });
    expect(ownitStale(page([]), NOW)).toBe(false);
  });
  it("lists nothing before it is started, or once it is stopped with none of theirs on", () => {
    expect(book(page([position()], [], { on: false })).open).toEqual([]);
    expect(ownitStale(page([], [], { on: false, readAt: null }), NOW)).toBe(false);
    expect(book(page([position()], [], { on: false, trades: [coach()] })).open).toHaveLength(1);
    expect(book({ ...page([]), page: null }).open).toEqual([]);
  });
  it("is one trade with the same call on Propr", () => {
    const own = ownitRows(page([position()], [], { trades: [coach()] }), [], NOW).open[0];
    const board = { rows: [{ id: "row", cells: { propr: { refs: [{ id: "c1" }] } } }] } as unknown as Board;
    const { open } = bookOf([{ ...own, key: "p-1", source: "Propr · Auto" }, own], [], board);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ source: "Propr + Ownit", pnl: 100, size: 20 });
  });
  it("comes from the last reading of Ownit, everything on it", () => {
    const doc = { ...emptyFollow(), on: true, account: "me", size: 100_000, runner: "b" };
    const snap = { account: "me", size: 100_000, equity: 1, room: 3_000, positions: [position()], orders: [order({ coin: "DEF" })] };
    followNext(doc, emptyLive(1), snap, NOW);
    expect(doc.page).toEqual({ positions: snap.positions, orders: snap.orders });
    followNext(doc, emptyLive(1), { ...snap, account: "other", positions: [] }, NOW + 1);
    expect(doc.page?.positions).toHaveLength(1);
  });
});
