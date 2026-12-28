import { describe, expect, it } from "vitest";
import { oneTrade, unguarded, type Place } from "@/lib/one-trade";

const hl: Place = { key: "journal-7", refs: ["journal:7"], source: "Hyperliquid · Journal", side: "long", price: 100, size: 4, stop: 95, pnl: 40, r: 2 };
const propr: Place = { key: "p-1", refs: ["me:1"], source: "Propr · Manual", side: "long", price: 101, size: 2, stop: 95, pnl: 18, r: 1.5, liveRisk: 12 };
const board = (...rows: string[][]) => ({ rows: rows.map((refs, i) => ({ id: `r${i}`, cells: { propr: { state: "open", refs: refs.map((id) => ({ id })) } } })) }) as never;

describe("a trade that is on several accounts, on Home", () => {
  it("is one row, with what it makes and risks added up and each place under it", () => {
    const rows = oneTrade([hl, propr], board(["journal:7", "me:1"]));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "Hyperliquid + Propr", pnl: 58, liveRisk: 32, size: 6 });
    expect(rows[0].key).not.toBe(hl.key);
    expect(rows[0].key).toBe(oneTrade([propr, hl], board(["journal:7", "me:1"]))[0].key);
    expect(rows[0].price).toBeCloseTo(602 / 6);
    // $20 risked on one and $12 on the other.
    expect(rows[0].r).toBeCloseTo(58 / 32);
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
  });
  it("retains a breakeven leg's risk and leaves different exits to the individual accounts", () => {
    const [row] = oneTrade([hl, { ...propr, stop: 100, pnl: 0, r: 0, initialRisk: 12 }], board(["journal:7", "me:1"]));
    expect(row).toMatchObject({ pnl: 40, r: 1.25, initialRisk: 32, stop: null, levelsDiffer: true });
  });
  it("tells no risk or profit for the whole that is not known for each", () => {
    const [row] = oneTrade([hl, { ...propr, liveRisk: null, pnl: null }], board(["journal:7", "me:1"]));
    expect(row).toMatchObject({ liveRisk: null, pnl: null, r: null });
  });
});
