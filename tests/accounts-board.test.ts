import { describe, expect, it } from "vitest";
import { boardOf, liveView, type AccountView } from "@shared/accounts";
import type { LiveTrade, ProprLive } from "@shared/propr-live";
import { cellText } from "@/components/call-sheet/accounts";

const NOW = 1_800_000_000_000;
const trade = (id: string, x: Partial<LiveTrade> = {}): LiveTrade => ({ id, source: "coach-a", instrument: "ABC", ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 20, risk: 100 }, leverage: 2, at: 1, posted: 1, plan: { entry: 100, stop: 95 }, state: "resting", stop: 95, took: [], sends: [], n: 0, ...x });
const doc = (trades: LiveTrade[], x: Partial<ProprLive> = {}): ProprLive => ({ on: true, account: "a", size: 25_000, from: 0, trades, decisions: [], ...x });
const pos = (id: string, qty: number, pnl = 0) => ({ id, coin: "ABC", side: "long", mark: 101, pnl, qty });
const on = (id: string, x: Partial<LiveTrade> = {}) => trade(id, { state: "open", positionId: `p-${id}`, filledAt: 2, fill: 100, qty: 20, ...x });
const propr = (d: ProprLive, enabled = true) => liveView("propr", d, enabled, NOW, NOW);
/** Another account with a call at its own size. */
const other = (id: AccountView["id"], cells: AccountView["cells"]): AccountView => ({
  id, on: true, at: NOW, cells,
  rows: Object.keys(cells).filter((k) => ["open", "order"].includes(cells[k].state)).map((k) => ({ id: k, source: "coach-a", instrument: "ABC", side: "long", coin: "ABC", entry: 100, stop: 95, target: 115 })),
});

describe("the accounts' board", () => {
  it("adds what is on and what waits apart, per account and in all, a trade counting 1R on however many", () => {
    const b = boardOf([
      propr(doc([on("a"), trade("b")], { positions: [pos("p-a", 20)] })),
      other("hl", { a: { state: "open", open: 500, unit: 500 }, c: { state: "order", rest: 300, unit: 300 } }),
    ]);
    expect(b.open).toEqual({ usd: 600, r: 1 });
    expect(b.waiting).toEqual({ usd: 400, r: 2 });
    expect(b.accounts.map((a) => [a.id, a.open, a.waiting])).toEqual([["propr", 100, 100], ["hl", 500, 300]]);
    expect(b.rows.map((r) => [r.id, r.state, r.cells.propr?.state, r.cells.hl?.state])).toEqual([["a", "open", "open", "open"], ["c", "order", "none", "order"], ["b", "order", "order", "none"]]);
  });
  it("splits one trade's 1R where it is on at one account and still an order at another", () => {
    const b = boardOf([propr(doc([on("a")], { positions: [pos("p-a", 20)] })), other("hl", { a: { state: "order", rest: 300, unit: 300 } })]);
    expect(b.rows).toHaveLength(1);
    expect(b.rows[0].state).toBe("open");
    expect(b.open).toEqual({ usd: 100, r: 0.25 });
    expect(b.waiting).toEqual({ usd: 300, r: 0.75 });
  });
  it("counts what is left at the stop in force, and the rest of a zone as waiting", () => {
    const half = on("a", { stop: 98 });
    const zone = on("b", { rest: 40 });
    const b = boardOf([propr(doc([half, zone], { positions: [pos("p-a", 10), pos("p-b", 12)] }))]);
    expect(b.rows.find((r) => r.id === "a")).toMatchObject({ open: { usd: 20, r: 0.2 }, waiting: { usd: 0, r: 0 } });
    expect(b.rows.find((r) => r.id === "b")).toMatchObject({ open: { usd: 60, r: 0.6 }, waiting: { usd: 40, r: 0.4 } });
  });
  it("does not set a gain one stop keeps against another trade's risk", () => {
    const b = boardOf([propr(doc([on("a", { stop: 110 }), on("b")], { positions: [pos("p-a", 20), pos("p-b", 20)] }))]);
    expect(b.open.usd).toBe(100);
    expect(b.rows.find((r) => r.id === "a")!.cells.propr!.open).toBe(-200);
  });
  it("says a stop is missing, and never as no risk", () => {
    const b = boardOf([propr(doc([on("a", { noStopTold: true })], { positions: [pos("p-a", 20)] }))]);
    expect(b.accounts[0].unknown).toBe(1);
    expect(cellText(b.rows[0].cells.propr!)).toBe("no stop");
  });
  it("says where a live call is not, and why; a call that is over everywhere is not listed", () => {
    const d = doc([trade("over", { state: "done", filledAt: 2, closedAt: 3, how: "stopped" })], { decisions: [{ id: "a", at: new Date(NOW).toISOString(), source: "coach-a", instrument: "ABC", side: "long", ticket: null, why: "seen too late" }] });
    const b = boardOf([propr(d), other("hl", { a: { state: "open", open: 500, unit: 500 } })]);
    expect(b.rows.map((r) => r.id)).toEqual(["a"]);
    expect(b.rows[0].cells.propr).toEqual({ state: "skipped", why: "seen too late" });
  });
  it("lists calls that wait with no order, without risk, and none of them once it is switched off", () => {
    const waiting = [{ id: "w", source: "coach-a", instrument: "ABC", side: "long", entry: 100, cond: "above 101" }];
    const b = boardOf([propr(doc([], { waiting }))]);
    expect(b.rows[0]).toMatchObject({ id: "w", state: "waiting", cells: { propr: { state: "waiting", why: "above 101" } } });
    expect(b.waiting).toEqual({ usd: 0, r: 0 });
    expect(boardOf([propr(doc([], { waiting, on: false, halted: "loss limit" }))])).toMatchObject({ rows: [], accounts: [{ on: false, halted: "loss limit" }] });
  });
  it("tells of positions nobody here follows", () => {
    expect(boardOf([propr(doc([on("a")], { positions: [pos("p-a", 20), { ...pos("x", 5), coin: "XYZ" }] }))]).accounts[0].extra).toBe(1);
  });
  it("gives trades that share a position each its own part", () => {
    const own = (id: string, q: number) => on(id, { positionId: "p", shared: true, qty: q, did: { [id]: { q, px: 100, oid: id } } });
    const b = boardOf([propr(doc([own("a", 20), own("b", 10)], { positions: [pos("p", 30)] }))]);
    expect(b.rows.map((r) => r.open.usd)).toEqual([100, 50]);
    expect(b.accounts[0].extra).toBeUndefined();
  });
});
