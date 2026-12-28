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
    expect(cell({ state: "sent" })).toMatchObject({ state: "order", rest: 500 });
    expect(cell({ left: 20, held: 20, entered: 0 })).toMatchObject({ open: 180, rest: 300 });
    expect(cell({ left: 25 }).open).toBe(225);
    expect(cell({ left: 25 }).rest).toBeUndefined();
    expect(cell({ stop: 105 }).open).toBe(-300);
    expect(cell({ long: false, entry: 100, fill: 101, stop: 110, target: 80 })).toMatchObject({ open: 450, at: { entry: 101, qty: -50 } });
    expect(cell({ bare: FOLLOW.gone })).toMatchObject({ open: null, why: "no stop" });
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
    it("reads the stop from the list of orders, tells waiting orders apart, and leaves the follower's markets alone", () => {
      const doc = follow({ trades: [trade()] });
      seeOwn(doc, snap([{ stop: null }, { coin: "ABC" }], [{ kind: "stop", price: "44" }, {}, { price: "47" }, { coin: "NOSTOP", stop: null }]), NOW);
      const refs = doc.own!.list.map((t) => t.ref);
      expect(new Set(refs).size).toBe(4);
      expect(ownitHand(doc, NOW).map((h) => [h.open, h.entry, h.stop])).toEqual([[true, 50, 44], [false, 48, 45], [false, 47, 45]]);
    });
  });
});
