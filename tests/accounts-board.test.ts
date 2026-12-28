import { describe, expect, it } from "vitest";
import { boardOf, hlView, joinHand, liveView, type AccountView, type Call, type HandTrade, type Said } from "@shared/accounts";
import { emptyHlCoach, type HlCoachDoc, type HlTrade } from "@shared/coach-hl";
import type { LiveTrade, ProprLive } from "@shared/propr-live";
import { cellText } from "@/components/call-sheet/accounts";

const NOW = 1_800_000_000_000;
const trade = (id: string, x: Partial<LiveTrade> = {}): LiveTrade => ({ id, source: "coach-a", instrument: "ABC", ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 20, risk: 103 }, leverage: 2, at: 1, posted: 1, plan: { entry: 100, stop: 95 }, state: "resting", stop: 95, took: [], sends: [], n: 0, ...x });
const doc = (trades: LiveTrade[], x: Partial<ProprLive> = {}): ProprLive => ({ on: true, account: "a", size: 25_000, from: 0, trades, decisions: [], ...x });
const pos = (id: string, qty: number, pnl = 0) => ({ id, coin: "ABC", side: "long", mark: 100 + pnl / qty, pnl, qty });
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
    expect(b.open).toEqual({ usd: 603, r: 1 });
    expect(b.waiting).toEqual({ usd: 403, r: 2 });
    expect(b.accounts.map((a) => [a.id, a.open, a.waiting])).toEqual([["propr", 103, 103], ["hl", 500, 300]]);
    expect(b.rows.map((r) => [r.id, r.state, r.cells.propr?.state, r.cells.hl?.state])).toEqual([["a", "open", "open", "open"], ["c", "order", "none", "order"], ["b", "order", "order", "none"]]);
  });
  it("splits one trade's 1R where it is on at one account and still an order at another", () => {
    const b = boardOf([propr(doc([on("a")], { positions: [pos("p-a", 20)] })), other("hl", { a: { state: "order", rest: 309, unit: 309 } })]);
    expect(b.rows).toHaveLength(1);
    expect(b.rows[0].state).toBe("open");
    expect(b.open).toEqual({ usd: 103, r: 0.25 });
    expect(b.waiting).toEqual({ usd: 309, r: 0.75 });
  });
  it("counts what is left at the stop in force, and the rest of a zone as waiting", () => {
    const half = on("a", { stop: 98 });
    const zone = on("b", { rest: 40 });
    const b = boardOf([propr(doc([half, zone], { positions: [pos("p-a", 10), pos("p-b", 12)] }))]);
    expect(b.rows.find((r) => r.id === "a")).toMatchObject({ open: { usd: 21.5 }, waiting: { usd: 0, r: 0 } });
    expect(b.rows.find((r) => r.id === "b")).toMatchObject({ open: { usd: 61.8 }, waiting: { usd: 40 } });
  });
  it("does not set a gain one stop keeps against another trade's risk", () => {
    const b = boardOf([propr(doc([on("a", { stop: 110 }), on("b")], { positions: [pos("p-a", 20), pos("p-b", 20)] }))]);
    expect(b.open.usd).toBe(103);
    expect(b.rows.find((r) => r.id === "a")!.cells.propr!.open).toBeCloseTo(-197);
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
  it("tells of positions nobody here follows, beside the total too", () => {
    expect(boardOf([propr(doc([on("a")], { positions: [pos("p-a", 20), { ...pos("x", 5), coin: "XYZ" }] }))])).toMatchObject({ extra: 1, accounts: [{ extra: 1 }] });
  });
  it("gives trades that share a position each its own part", () => {
    const own = (id: string, q: number) => on(id, { positionId: "p", shared: true, qty: q, did: { [id]: { q, px: 100, oid: id } } });
    const b = boardOf([propr(doc([own("a", 20), own("b", 10)], { positions: [pos("p", 30)] }))]);
    expect(b.rows.map((r) => r.open.usd)).toEqual([103, 51.5]);
    expect(b.accounts[0].extra).toBeUndefined();
    // What the account holds beyond them is said once it has lasted.
    const more = (n: number) => boardOf([propr(doc([own("a", 20), own("b", 10)], { positions: [pos("p", 45)], extra: { p: n } }))]).extra;
    expect([more(8), more(9)]).toEqual([0, 1]);
  });
  it("counts a trade as the order it was until the account says what filled, not as one without a stop", () => {
    const b = boardOf([propr(doc([on("a", { qty: undefined })], { positions: [] }))]);
    expect(b.open).toEqual({ usd: 103, r: 1 });
    expect(b.accounts[0].unknown).toBe(0);
  });
  it("goes by its own orders once its position is off the list, not by the most it ever held", () => {
    const sold = (q: number) => on("a", { did: { in: { q: 20, px: 100, oid: "1" }, out: { q, px: 104, out: true, oid: "2" } } });
    expect(boardOf([propr(doc([sold(10)], { positions: [] }))]).open.usd).toBe(51.5);
    // Its whole part of a shared position is gone while the other trade holds on.
    expect(boardOf([propr(doc([{ ...sold(20), shared: true, positionId: "p" }], { positions: [pos("p", 10)] }))]).accounts[0]).toMatchObject({ open: 0, unknown: 0 });
  });
  it("takes a short and a wider stop on the book as they are, the chart's R the same as the row's", () => {
    const short = on("a", { ticket: { coin: "ABC", side: "short", entry: 100, stop: 105, target: 80, size: 20, risk: 203 }, stop: 110, soft: { tf: "4h", price: 105, hard: 110 } });
    const b = boardOf([propr(doc([short], { positions: [{ ...pos("p-a", 20), side: "short" }] }))]);
    expect(b.open).toEqual({ usd: 203, r: 1 });
    expect(b.rows[0]).toMatchObject({ stop: 110, riskUnit: 10.15 });
  });
  it("is 1R once filled on a market with a fee of its own", () => {
    const gold = on("a", { ticket: { coin: "xyz:GOLD", side: "long", entry: 4500, stop: 4480, target: null, size: 5, risk: 104.5 }, stop: 4480, fill: 4500, qty: 5 });
    const b = boardOf([propr(doc([gold], { positions: [{ id: "p-a", coin: "xyz:GOLD", side: "long", mark: 4510, pnl: 50, qty: 5 }] }))]);
    expect(b.open.usd).toBe(104.5);
    expect(b.open.r).toBeCloseTo(1);
  });
  it("reckons a zone from all it got in at, and what the owner added by hand from the account's average", () => {
    const did = { a: { q: 10, px: 100, oid: "1" }, b: { q: 10, px: 98, oid: "2" }, c: { q: 10, px: 96, oid: "3" } };
    const zone = on("a", { ticket: { coin: "ABC", side: "long", entry: 100, stop: 90, target: null, size: 10, risk: 244.41, rungs: [{ entry: 98, size: 10 }, { entry: 96, size: 10 }] }, stop: 90, qty: 30, did });
    expect(boardOf([propr(doc([zone], { positions: [] }))]).open).toEqual({ usd: 244.41, r: 1 });
    // 20 at 100 of the trade's and 20 at 110 of his own, both out at 95.
    const added = boardOf([propr(doc([on("a")], { positions: [{ ...pos("p-a", 40), mark: 110, pnl: 200 }] }))]);
    expect(added.open.usd).toBeCloseTo(400 + 40 * 105 * 0.0015);
  });
  it("draws a trade from its average entry, with 1R of price over the size that is on, as the Propr page does", () => {
    // Half taken off: what is left makes 1.5R at 115, not 2.9R.
    const [half] = boardOf([propr(doc([on("a")], { positions: [pos("p-a", 10, 20)] }))]).rows;
    expect((half.target! - half.entry) / half.riskUnit!).toBeCloseTo(150 / 103);
    // Two of a zone's orders in, at 100 and 98.
    const did = { a: { q: 10, px: 100, oid: "1" }, b: { q: 10, px: 98, oid: "2" } };
    const zone = on("a", { ticket: { coin: "ABC", side: "long", entry: 100, stop: 90, target: 120, size: 10, risk: 240, rungs: [{ entry: 98, size: 10 }, { entry: 96, size: 10 }] }, stop: 90, qty: 20, did, rest: 65 });
    const [row] = boardOf([propr(doc([zone], { positions: [] }))]).rows;
    expect(row).toMatchObject({ entry: 99, riskUnit: 12 });
  });
  it("starts a trade at its exact fill though the profit is in whole cents, so a stop moved there is at entry", () => {
    for (const [px, qty, mark] of [[3012.4, 0.37, 3023.55], [1.2345, 850, 1.23907], [94321, 0.012, 94800.7]]) {
      const pnl = Math.round((mark - px) * qty * 100) / 100;
      const t = on("a", { fill: px, qty, stop: px, did: { a: { q: qty, px, oid: "1" } } });
      const [row] = boardOf([propr(doc([t], { positions: [{ ...pos("p-a", qty), mark, pnl }] }))]).rows;
      expect(row.entry).toBe(px);
    }
  });
  it("counts a trade of unknown size once: a shared one as its ticket, a zone without what still rests", () => {
    const none = on("a", { shared: true, positionId: "p", qty: undefined });
    expect(boardOf([propr(doc([none], { positions: [pos("p", 30)] }))]).rows[0].open).toEqual({ usd: 103, r: 1 });
    expect(boardOf([propr(doc([on("b", { qty: undefined, rest: 40 })], { positions: [] }))])).toMatchObject({ open: { usd: 63 }, waiting: { usd: 40 } });
  });

  describe("with the coaches' sub-account on Hyperliquid", () => {
    const hlTrade = (id: string, x: Partial<HlTrade> = {}): HlTrade => ({ ...on(id, { positionId: "ABC", ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 97, risk: 499.55 }, qty: 97, stopSent: 3, stopQty: 97 }), hl: { asset: 1, max: 10 }, ...x });
    const hl = (trades: HlTrade[], x: Partial<HlCoachDoc> = {}) => hlView({ ...emptyHlCoach(), on: true, readAt: NOW, trades, positions: [{ ...pos("ABC", 97) }], ...x }, true, NOW);
    it("is the same trade, once, with each account's own dollars", () => {
      const b = boardOf([propr(doc([on("a")], { positions: [pos("p-a", 20)] })), hl([hlTrade("a")])]);
      expect(b.rows).toHaveLength(1);
      expect(b.open.r).toBeCloseTo(1);
      expect(b.accounts.map((a) => [a.id, a.open])).toEqual([["propr", 103], ["hl", 499.55]]);
    });
    it("goes by the stop the owner put there himself, from its own app", () => {
      expect(boardOf([hl([hlTrade("a", { mine: { stop: 98 } })])]).open.usd).toBeCloseTo(97 * 2 + 97 * 100 * 0.0015);
      expect(boardOf([hl([hlTrade("a", { stopSent: undefined, stopQty: undefined, mine: { stop: 98 }, hl: { asset: 1, max: 10, seen: [7] } })])]).accounts[0].unknown).toBe(0);
    });
    it("tells a trade that no stop holds: the one that came with its order works only once all of that has filled", () => {
      const none = (x: Partial<HlTrade>, more: Partial<HlTrade["hl"]> = {}) => boardOf([hl([hlTrade("a", { stopSent: undefined, stopQty: undefined, ...x, hl: { asset: 1, max: 10, ...more } })])]).accounts[0];
      expect(none({})).toMatchObject({ unknown: 1, open: 0, live: 1 });
      expect(none({}, { end: { filled: false, cum: 40 } }).unknown).toBe(1);
      expect(none({}, { end: { filled: true, cum: 97 } })).toMatchObject({ unknown: 0, open: 499.55 });
      // Refused while a part was in, and then all of it filled.
      expect(none({}, { end: { filled: true, cum: 97 }, no: { stop: 1 } }).unknown).toBe(0);
      // More is on than came with a stop.
      expect(none({ ticket: { ...hlTrade("a").ticket, size: 50 } }, { end: { filled: true, cum: 50 } }).unknown).toBe(1);
      expect(none({}, { end: { filled: true, cum: 97 }, no: { stop: 3 } }).unknown).toBe(1);
      // One for a part of what is on, or only a target of his seen on the book, holds not all of it.
      expect(none({ stopSent: 3, stopQty: 40 }).unknown).toBe(1);
      expect(none({ mine: { stop: 98 } }, { seen: [7], no: { stop: 1 } }).unknown).toBe(1);
      // A move that is on its way or was refused leaves the one before; one that is gone and refused is none.
      expect(none({ stopQty: 97 }).unknown).toBe(0);
      expect(none({ stopQty: 97 }, { no: { stop: 1 } }).unknown).toBe(1);
    });
    it("is not counted as read while the server has it off", () => {
      expect(hlView({ ...emptyHlCoach(), on: true, readAt: 1, positions: [pos("ABC", 97)] }, false, NOW)).toMatchObject({ on: false });
      expect(hlView({ ...emptyHlCoach(), on: true, readAt: 1, positions: [pos("ABC", 97)] }, false, NOW).extra).toBeUndefined();
    });
    it("says nothing of what was there when it was last read, once it is off and holds no trade", () => {
      expect(hl([], { on: false }).extra).toBeUndefined();
      expect(hl([]).extra).toBe(1);
      expect(hl([hlTrade("a")], { on: false })).toMatchObject({ on: false, cells: { a: { state: "open" } } });
    });
  });

  describe("with what the owner placed himself", () => {
    const AT = NOW - 60_000;
    // His own numbers of 28 Dec, sizes made up: the call, and what he sent to two accounts by hand minutes later.
    const call: Call = { id: "c1", source: "coach-a", symbol: "BTC", side: "long", entry: 40357.7, stop: 40057.9, target: 41410.5, at: AT - 8 * 60_000 };
    const byHand = trade("me:1", { source: "you", instrument: "BTC", state: "open", positionId: "p", filledAt: AT, fill: 40530, qty: 0.3, stop: 40058, ticket: { coin: "BTC", side: "long", entry: 40630, stop: 40058, target: 41411, size: 0.3, risk: 193.48 } });
    const main = (x: Partial<HandTrade> = {}): HandTrade => ({ ref: "journal:7", account: "hl", book: "Main", open: true, symbol: "BTC", side: "long", entry: 40515, qty: 0.4, stop: 40058, target: 41411, now: 40058, at: AT + 90_000, fee: 0.0003, ...x });
    const views = (trades = [byHand]) => [propr(doc(trades, { positions: [{ id: "p", coin: "BTC", side: "long", mark: 40600, pnl: 21, qty: 0.3 }] }))];
    const board = (hand = [main()], calls = [call], said: Said = {}, v = views()) => {
      const j = joinHand(v, hand, calls, said);
      return boardOf(j.views, j.loose);
    };
    it("leaves indistinguishable calls unlinked in either order until explicitly chosen", () => {
      const other = { ...call, id: "c2" };
      for (const calls of [[call, other], [other, call]]) {
        const guessed = joinHand(views(), [main()], calls, {}, { "journal:7": "c1", "me:1": "c1" });
        expect(guessed.loose).toHaveLength(1);
        expect(guessed.found).toEqual({});
        expect(guessed.views[0].rows[0].id).toBe("me:1");
        const explicit = board([main()], calls, { "journal:7": "c2" });
        expect(explicit.rows.find(r => r.id === "c2")?.cells.hl?.refs?.[0].hand).toBe("said");
      }
    });
    it("is one trade, the coach's, with every place under it", () => {
      const b = board();
      expect(b.rows).toHaveLength(1);
      expect(b.rows[0]).toMatchObject({ id: "c1", source: "coach-a", state: "open", cells: { propr: { state: "open", refs: [{ id: "me:1", hand: "guess" }] }, hl: { state: "open", refs: [{ id: "journal:7", hand: "guess" }], at: { entry: 40515, qty: 0.4 } } } });
      expect(b.accounts.map((a) => [a.id, a.live])).toEqual([["propr", 1], ["hl", 1]]);
      expect(b.rows[0].cells.hl!.open).toBeCloseTo((40515 - 40058 + 40515 * 0.0006) * 0.4);
      expect(b.open.usd).toBeCloseTo(b.accounts[0].open + b.accounts[1].open);
      expect(b.open.r).toBeLessThanOrEqual(1);
      expect(b.loose).toEqual([]);
    });
    it("is one trade without a coach's call too, as he placed them close together", () => {
      const b = board(undefined, []);
      expect(b.rows.map((r) => [r.id, Object.keys(r.cells)])).toEqual([["me:1", ["propr", "hl"]]]);
    });
    it("is the same though the price had run when he got in, minutes after the coach", () => {
      const call: Call = { id: "c1", source: "coach-a", symbol: "ABC", side: "long", entry: 32.7, stop: 32, at: AT - 5 * 60_000 };
      const late = (x: Partial<HandTrade> = {}) => board([main({ symbol: "ABC", entry: 33.45, stop: 32, now: 32, target: null, ...x })], [call]).rows.map((r) => r.id);
      expect(late()).toContain("c1");
      expect(late({ stop: 32.005, now: 32.005 })).toContain("c1");
      // A call still open for days is no reason: he got in long after it was given.
      const old = { ...call, at: AT - 72 * 3600_000, to: NOW };
      expect(board([main({ symbol: "ABC", entry: 33.45, stop: 32, now: 32, target: null })], [old]).rows.map((r) => r.id)).not.toContain("c1");
      for (const x of [{ at: AT + 3600_000 }, { stop: 32.2 }, { entry: 34 }, { entry: 31.5 }]) expect(late(x)).not.toContain("c1");
    });
    it("is the same though only one of them has a target, when got into close together", () => {
      const call: Call = { id: "c1", source: "coach-a", symbol: "ABC", side: "long", entry: 32.7, stop: 32, at: AT - 5 * 60_000 };
      const mine = (x: Partial<HandTrade> = {}, c = call) => board([main({ symbol: "ABC", entry: 32.8, stop: 32, now: 32, target: 37, ...x })], [c]).rows.map((r) => r.id);
      expect(mine()).toContain("c1");
      expect(mine({ at: 0, to: AT })).toContain("c1");
      expect(mine({ target: null }, { ...call, target: 37 })).toContain("c1");
      for (const x of [{ at: AT + 3600_000 }, { stop: 31.5 }]) expect(mine(x)).not.toContain("c1");
      expect(mine({}, { ...call, target: 36 })).not.toContain("c1");
      // First seen on Ownit after the call was over.
      expect(mine({ at: 0, to: AT }, { ...call, at: AT - 40 * 86_400_000, to: AT - 39 * 86_400_000 })).not.toContain("c1");
      // The coach who gave that target comes first, though the other's entry is nearer.
      const both = board([main({ symbol: "ABC", entry: 32.8, stop: 32, now: 32, target: 37 })], [{ ...call, id: "c2", entry: 32.8 }, { ...call, target: 37 }]);
      expect(both.rows.map((r) => r.id).filter((id) => id !== "me:1")).toEqual(["c1"]);
      const none = board([main({ symbol: "ABC", entry: 32.8, stop: 32, now: 32, target: 37 })], [{ ...call, id: "c2", entry: 32.4 }, call]);
      expect(none.rows.map((r) => r.id).filter((id) => id !== "me:1")).toEqual(["c1"]);
    });
    it("keeps two orders he has on one account apart", () => {
      const rest = (id: string, entry: number) => ({ ...byHand, id, state: "resting" as const, positionId: undefined, filledAt: undefined, fill: undefined, ticket: { ...byHand.ticket, entry } });
      expect(boardOf(joinHand([propr(doc([rest("me:2", 40500), rest("me:3", 40600)]))], [], [], {}).views).rows).toHaveLength(2);
    });
    it("is not the same with another stop, target or side, a far entry, or hours apart", () => {
      for (const x of [{ stop: 39900, now: 39900 }, { target: 41800 }, { target: null }, { entry: 41300 }, { entry: 40900, at: AT + 3600_000 }, { at: AT + 3 * 3600_000 }, { symbol: "ETH" }]) {
        const b = board([main(x)], []);
        expect([b.rows.length, b.loose.map((h) => h.ref)]).toEqual([1, ["journal:7"]]);
        expect(b.accounts.map((a) => a.id)).toEqual(["propr"]);
      }
    });
    it("is the same trade while one still waits, and by the levels both were moved to before they filled", () => {
      const resting = { ...byHand, state: "resting" as const, filledAt: undefined, fill: undefined, at: AT - 5 * 3600_000, ticket: { ...byHand.ticket, entry: 40515 } };
      const rows = (h: HandTrade, t: LiveTrade = resting) => board([h], [], {}, [propr(doc([t]))]).rows;
      expect(rows(main())).toHaveLength(1);
      expect(rows(main())[0]).toMatchObject({ state: "open", waiting: { usd: 193.48 }, cells: { propr: { state: "order" }, hl: { state: "open" } } });
      expect(rows(main({ stop: 39900, target: 41900 }), { ...resting, mine: { stop: 39900, target: 41900 } })[0].cells.hl).toBeDefined();
      expect(rows(main({ open: false, to: NOW }))[0].waiting.usd).toBeCloseTo(193.48 + (457 + 40515 * 0.0006) * 0.4);
    });
    it("stays with the call it was found for, though the coach has moved his target since", () => {
      const first = joinHand(views([]), [main()], [call], {});
      expect(first.found).toEqual({ "journal:7": "c1" });
      const later = { ...call, target: 50_500 };
      expect(joinHand(views([]), [main()], [later], {}).loose).toHaveLength(1);
      const kept = joinHand(views([]), [main()], [later], {}, first.found);
      expect([boardOf(kept.views).rows.map((r) => r.id), kept.found]).toEqual([["c1"], first.found]);
      expect(joinHand(views([]), [main()], [later], { "journal:7": null }, first.found).loose).toHaveLength(1);
    });
    it("stays one trade where the two filled hours apart after they were put together", () => {
      const j = (before = {}) => joinHand(views(), [main({ at: AT + 5 * 3600_000 })], [], {}, before);
      expect([j().loose.length, j({ "journal:7": "me:1" }).loose.length, j({ "journal:7": "gone" }).loose.length]).toEqual([1, 0, 1]);
    });
    it("counts R against the whole trade once some of it is taken off, and never against less than nothing", () => {
      const half = board([main({ whole: 0.8 })]).rows[0].cells.hl!;
      expect(half.open! / half.unit!).toBeCloseTo(0.5);
      expect(board([main({ stop: 40058, entry: 40057, now: 40058 })], undefined, { "journal:7": "c1" }).rows[0].cells.hl!.unit).toBeGreaterThan(0);
    });
    it("is one trade on two of his own accounts there, but two orders of one account are not each other's", () => {
      const two = (book: string) => board([main(), main({ ref: "journal:8", book })], [], {}, [propr(doc([]))]);
      expect(two("Second").rows).toHaveLength(1);
      expect(two("Main")).toMatchObject({ rows: [], loose: [{ ref: "journal:7" }, { ref: "journal:8" }] });
    });
    it("knows it by the stop it was placed with, and counts the one it has now", () => {
      const b = board([main({ now: 40515 })]);
      expect(b.rows).toHaveLength(1);
      expect(b.rows[0].cells.hl!.open).toBeCloseTo(40515 * 0.0006 * 0.4);
    });
    it("goes by his own word over the prices, both ways", () => {
      const apart = board(undefined, undefined, { "journal:7": null });
      expect([apart.rows.map((r) => r.id), apart.loose.map((h) => h.ref)]).toEqual([["c1"], ["journal:7"]]);
      const put = board([main({ stop: 47000, now: 47000 })], undefined, { "journal:7": "c1" });
      expect(put.rows[0].cells.hl).toMatchObject({ state: "open", refs: [{ id: "journal:7", hand: "said" }] });
      // Each named for the other is no reason to lose either.
      expect(board(undefined, [], { "journal:7": "me:1", "me:1": "journal:7" }).rows).toHaveLength(1);
      expect(board(undefined, [], { "me:1": null }).rows.map((r) => r.id)).toEqual(["me:1"]);
    });
    it("adds to the same call's trade where the automation has one on that account", () => {
      const auto = { ...byHand, id: "c1", source: "coach-a", positionId: "q" };
      const b = board([], undefined, {}, views([byHand, auto]));
      expect(b.rows).toHaveLength(1);
      expect(b.rows[0].cells.propr).toMatchObject({ state: "open", unit: 386.96, refs: [{ id: "c1" }, { id: "me:1", hand: "guess" }] });
    });
    it("leaves his own other trades out of every figure", () => {
      const b = board([main({ ref: "journal:9", symbol: "XMR", entry: 300, stop: 290, now: 290, target: 330 })]);
      expect(b.accounts.map((a) => a.id)).toEqual(["propr"]);
      expect(b.loose).toHaveLength(1);
    });
  });
});
