import { describe, expect, it } from "vitest";
import { boardOf, joinHand, liveView, ownitView, type Call } from "@shared/accounts";
import { FOLLOW, emptyFollow, type FollowTrade, type OwnitLive, type OwnitOrder, type OwnitPosition, type OwnitSnap } from "@shared/ownit-follow";
import { ownitHand, seeOwn } from "@shared/ownit-own";
import { emptyLive, type LiveTrade } from "@shared/propr-live";

const NOW = Date.UTC(2026, 0, 5, 12);
const HOUR = 3600_000;
const trade = (x: Partial<FollowTrade> = {}): FollowTrade => ({ id: "c1", at: NOW - HOUR, source: "coach-a", coin: "ABC", long: true, entry: 100, stop: 90, target: 130, size: 50, risk: 500, state: "open", fill: 99, left: 50, held: 50, entered: FOLLOW.gone, openedAt: NOW - HOUR / 2, ...x });
const follow = (x: Partial<OwnitLive> = {}): OwnitLive => ({ ...emptyFollow(), on: true, from: 1, account: "me", size: 100_000, readAt: NOW, ...x });
const cell = (x: Partial<FollowTrade>) => ownitView(follow({ trades: [trade(x)] }), NOW).cells.c1;
const snap = (positions: Partial<OwnitPosition>[] = [], orders: Partial<OwnitOrder>[] = []): OwnitSnap => ({
  account: "me", size: 100_000, equity: 100_000, room: 3_000,
  positions: positions.map((p) => ({ coin: "XYZ", long: true, size: 4, entry: "50", mark: "51", stop: "45", target: "70", ...p })),
  orders: orders.map((o) => ({ coin: "XYZ", long: true, kind: "limit", size: 4, filled: 0, price: "48", stop: "45", target: "70", ...o })),
});

describe("Ownit on the accounts' board", () => {
  it("puts a followed trade under the same call as Propr's, each with its own dollars", () => {
    const propr: LiveTrade = { id: "c1", source: "coach-a", instrument: "ABC", leverage: 2, sz: 2, at: NOW - HOUR, posted: NOW - HOUR, plan: { entry: 100, stop: 90 }, state: "resting", stop: 90, took: [], sends: [], n: 0, ticket: { coin: "ABC", side: "long", entry: 100, stop: 90, target: 130, size: 10, risk: 100 } };
    const views = [liveView("propr", { ...emptyLive(25_000), on: true, trades: [propr] }, true, NOW, NOW), ownitView(follow({ trades: [trade()] }), NOW)];
    const j = joinHand(views, [], [], {});
    const b = boardOf(j.views);
    expect(b.rows).toHaveLength(1);
    expect(b.rows[0]).toMatchObject({ id: "c1", state: "open", open: { usd: 450 }, waiting: { usd: 100 }, cells: { propr: { state: "order", refs: [{ id: "c1" }] }, ownit: { state: "open", refs: [{ id: "c1" }], at: { entry: 99, qty: 50 } } } });
    expect(b.accounts.map((a) => [a.id, a.open, a.waiting])).toEqual([["propr", 0, 100], ["ownit", 450, 0]]);
  });
  it("says what is waiting, half filled, half off, without a stop, over or not taken", () => {
    expect(cell({ state: "sent" })).toMatchObject({ state: "order", rest: expect.any(Number), why: "Waiting for Ownit confirmation" });
    expect(cell({ state: "resting" })).toMatchObject({ state: "order", rest: 500 });
    expect(cell({ left:20, observedStop:97, pendingQty:30, pendingStop:88 })).toMatchObject({open:40,rest:360});
    expect(cell({ bare:1 })).toMatchObject({open:null,why:"Stop unconfirmed"});
    expect(cell({ left: 20, held: 20, entered: 0 })).toMatchObject({ open: 180, rest: 300 });
    expect(cell({ left: 25 }).open).toBe(225);
    expect(cell({ left: 25 }).rest).toBeUndefined();
    expect(cell({ stop: 105 }).open).toBe(-300);
    expect(cell({ long: false, entry: 100, fill: 101, stop: 110, target: 80 })).toMatchObject({ open: 450, at: { entry: 101, qty: -50 } });
    expect(cell({ bare: FOLLOW.gone, naked: FOLLOW.gone })).toMatchObject({ open: null, why: "no stop" });
    // A stop for a part of it is listed: that is not none.
    expect(cell({ bare: 9 })).toMatchObject({ open: null, why: "Stop unconfirmed" });
    expect(cell({ state: "sent", why: "Ownit did not answer" }).why).toBe("Ownit did not answer");
    expect(cell({ state: "done", why: "closed on Propr" })).toEqual({ state: "closed", why: "closed on Propr" });
    expect(cell({ state: "done", held: undefined }).state).toBe("unfilled");
    expect(cell({ state: "new" })).toBeUndefined();
    const skipped = [{ id: "c2", at: 1, source: "coach-a", coin: "ABC", long: true, why: "no target" }];
    expect(ownitView(follow({ skipped }), NOW).cells.c2).toEqual({ state: "skipped", why: "no target" });
    expect(ownitView(follow({ skipped, on: false }), NOW).cells.c2).toBeUndefined();
  });

  describe("the owner's own trades there", () => {
    const call: Call = { id: "c9", source: "coach-a", symbol: "XYZ", side: "long", entry: 50.1, stop: 45, target: 70, at: NOW - 6 * HOUR };
    const row = (doc: OwnitLive, calls = [call]) => boardOf(joinHand([ownitView(doc, NOW)], ownitHand(doc, NOW), calls, {}).views).rows;
    it("puts one that was there before reading began with its call, and one seen to come only if it came in time", () => {
      const doc = follow();
      seeOwn(doc, snap([{}]), NOW);
      expect(row(doc)[0]).toMatchObject({ id: "c9", source: "coach-a", cells: { ownit: { state: "open", open: 20 } } });
      const later = follow();
      seeOwn(later, snap(), NOW - 20_000);
      seeOwn(later, snap([{}]), NOW);
      expect(row(later)).toEqual([]);
      expect(row(later, [{ ...call, at: NOW - HOUR }])).toHaveLength(1);
      // Not read for an hour, it may have come at any time in it.
      const away = follow();
      seeOwn(away, snap(), NOW - HOUR);
      seeOwn(away, snap([{}]), NOW);
      expect(row(away)).toHaveLength(1);
    });
    it("keeps its name while it is there, over a missed reading, and gives the next one a new one", () => {
      const doc = follow();
      const see = (s: OwnitSnap, n: number) => (seeOwn(doc, s, NOW + n * 20_000), doc.own!.list.map((t) => t.ref));
      const [ref] = see(snap([{}]), 0);
      expect(see(snap(), 1)).toEqual([ref]);
      expect(see(snap([{ size: 2, stop: "50" }]), 2)).toEqual([ref]);
      expect(ownitHand(doc, NOW)[0]).toMatchObject({ qty: 2, whole: 4, stop: 45, now: 50, open: true });
      expect([3, 4, 5].map((n) => see(snap(), n).length)).toEqual([1, 1, 0]);
      expect(see(snap([{}]), 6)[0]).not.toBe(ref);
    });
    it("follows an order into its fill as one trade, counted once", () => {
      const doc = follow();
      seeOwn(doc, snap([], [{ price: "50" }, { price: "47", stop: "44" }]), NOW - 60_000);
      const [ref, other] = doc.own!.list.map((t) => t.ref);
      expect(row(doc)[0].cells.ownit).toMatchObject({ state: "order", rest: 20 });
      // Some of it, then all.
      seeOwn(doc, snap([{ size: 1 }], [{ price: "50", filled: 0.25 }, { price: "47", stop: "44" }]), NOW - 40_000);
      expect(row(doc)[0]).toMatchObject({ open: { usd: 5, r: 0.25 }, waiting: { usd: 15, r: 0.75 } });
      // His word on it is for both parts, and holds when it is whole.
      const apart = () => joinHand([ownitView(doc, NOW)], ownitHand(doc, NOW), [call], { [ref]: null });
      expect([apart().loose.filter((h) => h.ref === ref).length, boardOf(apart().views).rows.length]).toEqual([1, 0]);
      seeOwn(doc, snap([{}], [{ price: "47", stop: "44" }]), NOW - 20_000);
      expect(row(doc)[0]).toMatchObject({ open: { usd: 20 }, waiting: { usd: 0 } });
      expect(apart().loose.map((h) => h.ref)).toContain(ref);
      const once = follow();
      seeOwn(once, snap([], [{ price: "50" }, { price: "47", stop: "44" }]), NOW - 60_000);
      seeOwn(once, snap([{}], [{ price: "47", stop: "44" }]), NOW);
      expect(once.own!.list.map((t) => [t.ref, t.open])).toEqual([[other, false], [ref, true]]);
      expect(ownitHand(once, NOW)[1]).toMatchObject({ to: NOW });
    });
    it("takes a position at another price for another trade, unless it was added to", () => {
      const doc = follow();
      const refs = () => doc.own!.list.filter((t) => !t.gone).map((t) => t.ref);
      seeOwn(doc, snap([{}]), NOW - HOUR);
      const [ref] = refs();
      seeOwn(doc, snap([{ size: 8, entry: "52" }]), NOW - HOUR + 20_000);
      expect(refs()).toEqual([ref]);
      seeOwn(doc, snap([{ size: 9, entry: "60", stop: "58" }]), NOW);
      expect(refs()).not.toContain(ref);
      expect(doc.own!.list).toHaveLength(1);
      seeOwn(doc, snap([{ size: 3, entry: "55" }]), NOW + 20_000);
      expect(doc.own!.list[0].since).toBe(NOW + 20_000);
    });
    it("measures an order from the stop it has now, and one that filled from the stop it filled with", () => {
      const doc = follow();
      seeOwn(doc, snap([], [{ price: "50" }]), NOW - 60_000);
      seeOwn(doc, snap([], [{ price: "45", stop: "40", target: "70" }]), NOW - 40_000);
      expect(row(doc, [{ ...call, entry: 45, stop: 40 }])[0]).toMatchObject({ waiting: { usd: 20, r: 1 } });
      seeOwn(doc, snap([{ entry: "45", stop: "40" }]), NOW - 20_000);
      seeOwn(doc, snap([{ entry: "45", stop: "42.5" }]), NOW);
      expect(row(doc, [{ ...call, entry: 45, stop: 40 }])[0]).toMatchObject({ open: { usd: 10, r: 0.5 } });
    });
    it("keeps the other orders as one fills into a position, though the list of orders was missed", () => {
      const doc = follow();
      seeOwn(doc, snap([{}], [{ price: "49" }, { price: "48" }]), NOW - 60_000);
      const refs = doc.own!.list.map((t) => t.ref);
      seeOwn(doc, snap([{ size: 8, entry: "49.5" }]), NOW - 40_000);
      seeOwn(doc, snap([{ size: 8, entry: "49.5" }], [{ price: "48" }]), NOW - 20_000);
      expect(doc.own!.list.map((t) => t.ref)).toEqual([refs[1], refs[2]]);
      const first = follow();
      seeOwn(first, snap([], [{ price: "50" }, { price: "47" }]), NOW);
      const was = first.own!.list.map((t) => t.ref);
      seeOwn(first, snap([{}]), NOW + 20_000);
      expect(first.own!.list.map((t) => t.ref)).toEqual(was);
      // Added to with the browser closed: his exits tell it.
      seeOwn(doc, snap([{ size: 12, entry: "49" }]), NOW + HOUR);
      expect(doc.own!.list[0].ref).toBe(refs[2]);
    });
    it("does not take an order waiting at a worse price for the one a position came from", () => {
      const page = snap([{ entry: "50", stop: "40", target: "90" }], [{ price: "53", stop: "52", target: "56" }]);
      const doc = follow();
      seeOwn(doc, page, NOW);
      const [order, open] = doc.own!.list;
      expect(open).toMatchObject({ first: { stop: 40, target: 90 }, open: true });
      expect(open.ref).not.toBe(order.ref);
      // One that shows a part of it filled is that.
      const half = follow();
      seeOwn(half, snap([{ size: 1 }], [{ price: "50", filled: 0.25 }]), NOW);
      expect(new Set(half.own!.list.map((t) => t.ref)).size).toBe(1);
      // Kept wrong before, it is put right by the next reading.
      const kept = follow({ own: { at: NOW, account: "me", list: [{ ...order }, { ...open, ref: order.ref, first: order.first, filled: NOW }] } });
      seeOwn(kept, page, NOW + 20_000);
      const [was, now] = kept.own!.list;
      expect([was.ref, now.ref === order.ref, now.first]).toEqual([order.ref, false, { stop: 40, target: 90 }]);
      const names = kept.own!.list.map((t) => t.ref);
      seeOwn(kept, page, NOW + 40_000);
      expect(kept.own!.list.map((t) => t.ref)).toEqual(names);
    });
    it("knows an order again whose price was moved, and one the page missed once", () => {
      const doc = follow();
      seeOwn(doc, snap([{ entry: "46" }], [{}]), NOW);
      const refs = doc.own!.list.map((t) => t.ref);
      seeOwn(doc, snap([{ entry: "46" }], [{ price: "47" }]), NOW + 20_000);
      expect(doc.own!.list.map((t) => [t.ref, t.entry])).toEqual([[refs[0], 47], [refs[1], 46]]);
      seeOwn(doc, snap([{ entry: "46" }]), NOW + 40_000);
      seeOwn(doc, snap([{ entry: "46" }], [{ price: "47" }]), NOW + 60_000);
      expect(doc.own!.list.map((t) => t.ref)).toEqual(refs);
    });
    it("lets them go once nothing reads Ownit, and says what lies beside the follower's", () => {
      const doc = follow();
      seeOwn(doc, snap([{}]), NOW - HOUR);
      expect(ownitHand(doc, NOW)).toHaveLength(1);
      expect(ownitView(doc, NOW).at).toBe(NOW);
      expect(ownitHand(doc, NOW + 12 * HOUR)).toEqual([]);
      seeOwn(doc, { ...snap(), account: "other" }, NOW);
      expect(doc.own!.list).toEqual([]);
      const mixed = follow({ trades: [trade()] });
      seeOwn(mixed, snap([{ coin: "ABC", size: 50 }]), NOW);
      expect(ownitView(mixed, NOW).extra).toBeUndefined();
      seeOwn(mixed, snap([{ coin: "ABC", size: 80 }]), NOW);
      expect(ownitView(mixed, NOW).extra).toBe(1);
    });
    it("knows a market by the name it has there, and keeps the coach's name and the gap to his prices", () => {
      const p: LiveTrade = { id: "me:1", source: "you", instrument: "NQ", gap: 150, leverage: 2, sz: 2, at: NOW - HOUR, posted: NOW - HOUR, plan: { entry: 50, stop: 45 }, state: "resting", stop: 45, took: [], sends: [], n: 0, ticket: { coin: "xyz:XYZ100", side: "long", entry: 50, stop: 45, target: 70, size: 1, risk: 5 } };
      const live = { ...emptyLive(25_000), on: true, trades: [p] };
      const doc = follow();
      seeOwn(doc, snap([{ coin: "xyz:XYZ100" }]), NOW);
      const b = boardOf(joinHand([liveView("propr", live, true, NOW, NOW), ownitView(doc, NOW, live)], ownitHand(doc, NOW), [], {}).views);
      expect(b.rows.map((r) => [r.id, r.cells.propr?.state, r.cells.ownit?.state])).toEqual([["me:1", "order", "open"]]);
      const v = ownitView(follow({ trades: [trade({ id: "me:1", coin: "xyz:XYZ100" })] }), NOW, live);
      expect(v.rows[0]).toMatchObject({ instrument: "NQ", gap: 150, coin: "xyz:XYZ100" });
    });
    it("takes one without a stop only on his word, and then says so", () => {
      const doc = follow();
      seeOwn(doc, snap([{ stop: null }]), NOW);
      const hand = ownitHand(doc, NOW);
      const j = (said: Record<string, string>) => joinHand([ownitView(doc, NOW)], hand, [call], said);
      expect([j({}).loose.length, boardOf(j({}).views).rows.length]).toEqual([1, 0]);
      expect(boardOf(j({ [hand[0].ref]: "c9" }).views).rows[0]).toMatchObject({ open: { usd: 0 }, cells: { ownit: { state: "open", open: null } } });
    });
    it("reads the stop from the list of orders, tells waiting orders apart, and leaves the follower's markets alone", () => {
      const doc = follow({ trades: [trade()] });
      seeOwn(doc, snap([{ stop: null }, { coin: "ABC" }], [{ kind: "stop", price: "44" }, {}, { price: "47" }, { coin: "NOSTOP", stop: null }]), NOW);
      const refs = doc.own!.list.map((t) => t.ref);
      expect(new Set(refs).size).toBe(4);
      expect(ownitHand(doc, NOW).map((h) => [h.open, h.entry, h.stop])).toEqual([[false, 48, 45], [false, 47, 45], [false, 48, null], [true, 50, 44]]);
    });
  });
});
