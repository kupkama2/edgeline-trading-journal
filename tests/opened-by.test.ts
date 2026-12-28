import { describe, expect, it } from "vitest";
import { boardOf, hlView, joinHand, liveView } from "@shared/accounts";
import { emptyHlCoach, type HlCoachDoc, type HlTrade } from "@shared/coach-hl";
import { hlHand, seeHlOwn } from "@shared/hl-own";
import type { HlOpenOrder } from "@shared/hyperliquid";
import { cellOpeners, openedText, opener, openerText, plainName } from "@shared/opened-by";
import type { ProprLive, PxPosition } from "@shared/propr-live";
import type { Row } from "../client/src/lib/home-trade";
import { oneTrade } from "../client/src/lib/one-trade";
import { openedOf, openedOn } from "../client/src/lib/trade-list";

const NOW = 1_800_000_000_000;
const name = (id: string) => ({ a: "Ann", b: "Bob (Room)" })[id] ?? id;
const trade = (id: string, x: Partial<HlTrade> = {}): HlTrade => ({ id, source: "a", instrument: "ABC", ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 20, risk: 103 }, leverage: 2, at: NOW - 60_000, posted: 1, plan: { entry: 100, stop: 95 }, state: "open", filledAt: NOW - 60_000, fill: 100, qty: 20, stopQty: 20, stop: 95, took: [], sends: [], n: 0, hl: { asset: 1, max: 10 }, ...x });
const pos = (base: string, side: string, qty: number, entry: number): PxPosition => ({ positionId: base, base, positionSide: side, quantity: String(qty), entryPrice: String(entry), markPrice: String(entry), unrealizedPnl: "0", marginUsed: "0" });
const order = (coin: string, x: Partial<HlOpenOrder>): HlOpenOrder => ({ coin, oid: 1, side: "A", limitPx: null, sz: 0, isTrigger: true, triggerPx: 1, orderType: "Stop Market", reduceOnly: true, isPositionTpsl: false, timestamp: 1, ...x });

describe("who opened a trade", () => {
  it("says the owner, the coach, or both", () => {
    expect(openerText([opener("a")], name)).toBe("Ann");
    expect(openerText([opener("b", true)], name)).toBe("Me, from Bob");
    expect(openerText([opener("you", true)], name)).toBe("Me");
    // A call of his own is nobody else's.
    expect(openerText([opener("me-x")], name)).toBe("Me");
    expect(openerText([opener("a"), opener("b"), opener("a")], name)).toBe("Ann + Bob");
    expect(plainName("(x)")).toBe("(x)");
  });
  it("says it once for all accounts, and per account where they differ", () => {
    const mine = [opener("a", true)];
    expect(openedText([{ where: "P", who: mine }, { where: "H", who: mine }], name)).toEqual({ who: "Me, from Ann", where: "P + H" });
    expect(openedText([{ where: "P", who: [opener("a")] }, { where: "H", who: mine }, { where: "O", who: mine }], name)).toEqual({ who: "Ann on P · Me on H + O", where: "" });
    expect(openedText([{ where: "P", who: [opener("b")] }, { where: "H", who: mine }], name).who).toBe("Bob on P · Me, from Ann on H");
  });
});

describe("what the owner opened on the coaches' account", () => {
  const see = (positions: PxPosition[], orders: HlOpenOrder[] = [], trades: HlTrade[] = [], was?: Parameters<typeof seeHlOwn>[0], now = NOW, last = now - 60_000) => seeHlOwn(was, { positions, orders }, trades, now, last);
  it("is each position none of ours is on", () => {
    expect(see([pos("ABC", "long", 20, 100), pos("DEF", "long", 5, 50)], [], [trade("t")]).map((x) => x.coin)).toEqual(["DEF"]);
    expect(see([pos("ABC", "short", 20, 100)], [], [trade("t")])).toHaveLength(1);
  });
  it("is not one of ours a moment around its fill or its close", () => {
    const p = [pos("ABC", "long", 20, 100)];
    expect(see(p, [], [trade("t", { state: "resting" })])).toEqual([]);
    expect(see(p, [], [trade("t", { state: "done", closedAt: NOW - 30_000 })])).toEqual([]);
    expect(see(p, [], [trade("t", { state: "done", closedAt: NOW - 120_000 })])).toHaveLength(1);
    // One known as his stays so while a call of a coach rests there.
    const was = see(p);
    expect(see(p, [], [trade("t", { state: "resting" })], was)).toHaveLength(1);
  });
  it("has the stop that holds all of it, and says when there is one for a part only", () => {
    const p = [pos("DEF", "long", 10, 50)];
    expect(see(p, [order("DEF", { triggerPx: 45, isPositionTpsl: true }), order("DEF", { triggerPx: 60, orderType: "Take Profit Market", sz: 10 })])[0]).toMatchObject({ stop: 45, target: 60, first: 45 });
    expect(see(p, [order("DEF", { triggerPx: 45, sz: 4 })])[0]).toMatchObject({ stop: null, part: true });
    expect(see(p, [order("DEF", { triggerPx: 45, sz: 4 }), order("DEF", { triggerPx: 47, sz: 6 })])[0]).toMatchObject({ stop: 45 });
    expect(see(p, [order("DEF", { isTrigger: false, triggerPx: null, orderType: "Limit", limitPx: 58, sz: 5 })])[0]).toMatchObject({ stop: null, target: 58 });
    expect(see(p)[0].part).toBeUndefined();
    // Another market's, or one that would open.
    expect(see(p, [order("XYZ", { sz: 10 }), order("DEF", { side: "B", sz: 10 })])[0].stop).toBeNull();
  });
  it("keeps its name, its first stop and when it was first seen; another one gets a new name", () => {
    const p = pos("DEF", "long", 10, 50);
    const stop = (at: number) => [order("DEF", { triggerPx: at, isPositionTpsl: true })];
    const a = see([p], stop(45));
    expect(a[0].before).toBe(true);
    const b = see([pos("DEF", "long", 4, 50)], stop(49), [], a, NOW + 1000);
    expect(b[0]).toMatchObject({ ref: a[0].ref, since: NOW, qty: 4, whole: 10, first: 45, stop: 49 });
    expect(see([pos("DEF", "long", 12, 51)], stop(49), [], b, NOW + 2000)[0].ref).toBe(a[0].ref);
    const c = see([pos("DEF", "long", 3, 55)], stop(52), [], b, NOW + 2000);
    expect(c[0]).toMatchObject({ first: 52, since: NOW + 2000 });
    expect(c[0].ref).not.toBe(a[0].ref);
    expect(c[0].before).toBeUndefined();
    // Read again five minutes later, as with no coach trade on: a larger one with other exits is another.
    expect(see([pos("DEF", "long", 12, 58)], stop(56), [], a, NOW + 320_000, NOW)[0]).toMatchObject({ first: 56 });
    expect(see([pos("DEF", "long", 3, 50.04)], stop(49), [], a, NOW + 320_000, NOW)[0]).toMatchObject({ first: 49, whole: 3 });
    // A larger one after a while without a reading is another, unless it has the same exits.
    const later = NOW + 3600_000;
    expect(see([pos("DEF", "long", 12, 80)], stop(76), [], a, later, NOW)[0]).toMatchObject({ first: 76, since: later, before: true });
    expect(see([pos("DEF", "long", 12, 52)], stop(45), [], a, later, NOW)[0].ref).toBe(a[0].ref);
  });
});

describe("the same words on every list", () => {
  const positions = [{ id: "DEF", coin: "DEF", side: "long", mark: 51, pnl: 10, qty: 10 }, { id: "ABC", coin: "ABC", side: "long", mark: 100, pnl: 0, qty: 20 }];
  const own = seeHlOwn(undefined, { positions: [pos("DEF", "long", 10, 50)], orders: [order("DEF", { triggerPx: 45, isPositionTpsl: true })] }, [], NOW);
  const hl: HlCoachDoc = { ...emptyHlCoach(), on: true, trades: [trade("t")], positions, own, readAt: NOW };
  const propr = { on: true, account: "p", size: 1, from: 0, decisions: [], positions: [{ id: "p1", coin: "DEF", side: "long", mark: 51, pnl: 10, qty: 10 }], trades: [{ ...trade("call", { positionId: "p1", instrument: "DEF", ticket: { coin: "DEF", side: "long", entry: 50, stop: 45, target: 60, size: 10, risk: 50 } }) }] } as ProprLive;
  const call = { id: "call", source: "a", symbol: "DEF", side: "long", entry: 50.1, stop: 45, target: null, at: NOW - 3600_000, to: NOW };
  const joined = (views: Parameters<typeof joinHand>[0]) => joinHand(views, hlHand(hl, true, NOW), [call], {});
  it("puts his own on the coaches' account with the call it is of, and no longer as not followed", () => {
    const view = hlView(hl, true, NOW);
    expect(view.extra).toBeUndefined();
    const all = joined([view]);
    const board = { ...boardOf(all.views, all.loose), names: { a: "Ann" } };
    const row = board.rows.find((r) => r.id === "call")!;
    expect(row.source).toBe("a");
    expect(openerText(cellOpeners(row.source, row.cells.hl!), name)).toBe("Me, from Ann");
    expect(openedOf({ key: "k", refs: [own[0].ref], by: [{ me: true }], market: "DEF", side: "long", source: "Hyperliquid Coaches", price: 50, size: 10, href: "" }, board)).toEqual({ who: "Me, from Ann", where: "Hyperliquid Coaches" });
    // Off and nothing on: not read, so not claimed.
    expect(hlHand({ ...hl, on: false, trades: [] }, true, NOW)).toEqual([]);
  });
  it("names each account where one was sent for him and one he opened", () => {
    const all = joined([liveView("propr", propr, true, NOW, NOW), hlView(hl, true, NOW)]);
    const board = { ...boardOf(all.views, all.loose), names: { a: "Ann" } };
    const row = (key: string, ref: string, source: string, by: Row["by"]): Row => ({ key, refs: [ref], by, market: "DEF", side: "long", source, price: 50, size: 10, href: "" });
    const [one] = oneTrade([row("1", "call", "Propr · Auto", [{ coach: "a" }]), row("2", own[0].ref, "Hyperliquid Coaches", [{ me: true }])], board);
    expect(openedOf(one, board)).toEqual({ who: "Ann on Propr · Me on Hyperliquid Coaches", where: "" });
    expect(openedOn(one, board)).toEqual([{ who: "Ann", where: ["Propr"] }, { who: "Me", where: ["Hyperliquid Coaches"] }]);
    // Not on the board: by its own account's word; nothing said is the owner's.
    expect(openedOf(row("3", "x", "Binance", undefined), board)).toEqual({ who: "Me", where: "Binance" });
  });
  it("tells one call apart on two accounts, sent for him on one and by himself on the other", () => {
    const t = { ...hl, own: [], trades: [trade("call", { forced: { key: "k" } })] };
    const board = { ...boardOf([liveView("propr", propr, true, NOW, NOW), hlView(t, true, NOW)]), names: { a: "Ann" } };
    const row = (key: string, source: string, by: Row["by"]): Row => ({ key, refs: ["call"], by, market: "DEF", side: "long", source, price: 50, size: 10, href: "" });
    const [one] = oneTrade([row("1", "Propr · Auto", [{ coach: "a" }]), row("2", "Hyperliquid Coaches", [{ me: true, coach: "a" }])], board);
    expect(openedOf(one, board).who).toBe("Ann on Propr · Me on Hyperliquid Coaches");
    expect(openedOf(one.places![1], board).who).toBe("Me, from Ann");
    // Both of a kind on one account: the coach is named once.
    expect(openerText([opener("a"), opener("a", true)], name)).toBe("Ann + Me");
  });
  it("keeps the coach's name on a row drawn from the owner's own trade", () => {
    const wait = { ...propr, positions: [], trades: [{ ...propr.trades[0], id: "lv:1", state: "resting" as const, positionId: undefined }] } as ProprLive;
    const all = joinHand([liveView("propr", wait, true, NOW, NOW), hlView(hl, true, NOW)], hlHand(hl, true, NOW), [], { [own[0].ref]: "lv:1" });
    const row = boardOf(all.views, all.loose).rows.find((r) => r.id === "lv:1")!;
    expect([row.state, row.source]).toEqual(["open", "a"]);
  });
  it("tells a coach's call the owner sent off himself as his, from the coach", () => {
    const t = { ...hl, trades: [trade("t", { forced: { key: "k" } })] };
    const board = boardOf([hlView(t, true, NOW)]);
    expect(openerText(cellOpeners(board.rows[0].source, board.rows[0].cells.hl!), name)).toBe("Me, from Ann");
  });
});
