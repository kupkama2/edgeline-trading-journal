import { describe, expect, it } from "vitest";
import { oneTrade, unguarded, type Place } from "@/lib/one-trade";

const hl: Place = { key: "journal-7", refs: ["journal:7"], source: "Hyperliquid · Journal", side: "long", price: 100, size: 4, stop: 95, pnl: 40, r: 2 };
const propr: Place = { key: "p-1", refs: ["me:1"], source: "Propr · Manual", side: "long", price: 101, size: 2, stop: 95, pnl: 18, r: 1.5, liveRisk: 12, venue: "propr" };
const board = (...rows: string[][]) => ({ rows: rows.map((refs, i) => ({ id: `r${i}`, cells: { propr: { state: "open", refs: refs.map((id) => ({ id })) } } })) }) as never;

describe("a trade that is on several accounts, on Home", () => {
  it("is one row, with what it risks added up, each place under it, and what his own money makes", () => {
    const rows = oneTrade([hl, propr], board(["journal:7", "me:1"]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "Hyperliquid + Propr", pnl: 40, r: 2, price: 100, lead: "journal-7", liveRisk: 32, size: 6 });
    expect(rows[0].places!.map((p) => p.key)).toEqual(["journal-7", "p-1"]);
  });
  it("stays as it was where the board does not know them, says they are two, or one holds trades of two rows", () => {
    expect(oneTrade([hl, propr], undefined)).toEqual([hl, propr]);
    expect(oneTrade([hl, propr], board(["journal:7"], ["me:1"]))).toEqual([hl, propr]);
    const shares = { ...propr, refs: ["me:1", "c2"] };
    expect(oneTrade([hl, shares], board(["journal:7", "me:1"], ["c2"]))).toEqual([hl, shares]);
  });
  it("says No stop where one of its places has none", () => {
    const [row] = oneTrade([hl, { ...propr, stop: null, liveRisk: null }], board(["journal:7", "me:1"]));
    expect([unguarded(row), unguarded(oneTrade([hl, propr], board(["journal:7", "me:1"]))[0])]).toEqual([true, false]);
  });
  it("adds up plans that wait, each of all its orders", () => {
    const leg = (price: number, size: number): Place => ({ key: `${price}`, source: "", side: "long", price, size, stop: 95 });
    const plan = { ...hl, pnl: undefined, r: undefined, size: 1, average: 98.5, mark: 101, entries: [leg(100, 1), leg(98, 3)] };
    const [row] = oneTrade([plan, { ...propr, liveRisk: undefined, pnl: undefined, r: undefined, price: 100, size: 2, entries: [leg(100, 2)] }], board(["journal:7", "me:1"]));
    // The nearest order is what it waits for; no order rests at the average.
    expect(row).toMatchObject({ size: 6, price: 100, average: 99, liveRisk: 24 });
    expect(row.entries).toHaveLength(3);
    // 1R of the plan is of all its orders, as its size is.
    expect(oneTrade([{ ...plan, initialRisk: 14 }, { ...propr, price: 100, size: 2, initialRisk: 10, entries: [leg(100, 2)] }], board(["journal:7", "me:1"]))[0].initialRisk).toBe(24);
  });
  it("tells no risk for the whole that is not known for each, and no profit that is not known where it counts", () => {
    const of = (...rows: Place[]) => oneTrade(rows, board(["journal:7", "me:1", "o:1"]))[0];
    expect(of(hl, { ...propr, liveRisk: null, pnl: null })).toMatchObject({ liveRisk: null, pnl: 40, r: 2 });
    // The firm's result is not told as his.
    expect(of({ ...hl, pnl: null, r: null }, propr)).toMatchObject({ pnl: null, r: null, lead: "journal-7" });
  });
  it("shows his own money first, both of his accounts together, and else the account that makes the most", () => {
    const of = (...rows: Place[]) => oneTrade(rows, board(["journal:7", "me:1", "o:1", "c:1"]))[0];
    const ownit: Place = { ...propr, key: "o-1", refs: ["o:1"], source: "Ownit", venue: "ownit", price: 102, stop: 96, pnl: 25, r: 0.5 };
    const coaches: Place = { ...hl, key: "hl-1", refs: ["c:1"], source: "Hyperliquid Coaches", venue: "hl", pnl: -10, r: -1 };
    // The key stays the first one's: a chart that is open stays open when another account leads.
    expect(of(propr, ownit)).toMatchObject({ key: "p-1", lead: "o-1", pnl: 25, r: 0.5, price: 102, stop: 96 });
    expect(of(propr, { ...ownit, pnl: -30 })).toMatchObject({ lead: "p-1", pnl: 18, price: 101 });
    expect(of({ ...propr, pnl: null }, { ...ownit, pnl: -30 })).toMatchObject({ lead: "o-1", pnl: -30 });
    expect(of(ownit, propr, hl)).toMatchObject({ key: "o-1", lead: "journal-7", pnl: 40, price: 100, stop: 95 });
    expect(of(propr, hl, coaches)).toMatchObject({ pnl: 30, r: 30 / 30 });
    expect(of({ ...hl, venue: "test" }, propr)).toMatchObject({ pnl: 40, lead: "journal-7" });
  });
  it("keeps the row's own prices when the account it shows quotes another market", () => {
    // Propr names the coach's future, 42 above what both venues trade.
    const es: Place = { ...propr, market: "ES", gap: 42, price: 6000, stop: 5980 };
    const spx: Place = { ...hl, market: "xyz:SP500", price: 6001, stop: 5979 };
    expect(oneTrade([es, spx], board(["journal:7", "me:1"]))[0]).toMatchObject({ market: "ES", gap: 42, price: 6001, stop: 5979 });
    expect(oneTrade([es, { ...spx, market: "ES", price: 6043, stop: 6021 }], board(["journal:7", "me:1"]))[0]).toMatchObject({ price: 6001, stop: 5979 });
  });
});
