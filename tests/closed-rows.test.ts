import { describe, expect, it } from "vitest";
import { withOf } from "@shared/accounts";
import type { HlTrade } from "@shared/coach-hl";
import { emptyFollow, type FollowTrade } from "@shared/ownit-follow";
import { seeOwn } from "@shared/ownit-own";
import type { LiveTrade } from "@shared/propr-live";
import type { TradeWithTags } from "@shared/schema";
import { closedPlaces, closedTogether, type ClosedOf } from "../client/src/lib/closed-rows";
import { closedView } from "../client/src/lib/home-trade";
import { listed, type HomeFilter } from "../client/src/lib/open-risk";

const NOW = Date.UTC(2026, 0, 5, 12);
const MIN = 60_000;
const HOUR = 60 * MIN;
const at = (ms: number) => new Date(ms).toISOString();
const sent = (id: string, x: Partial<LiveTrade> = {}): LiveTrade => ({ id, source: "coach-a", instrument: "ABC", ticket: { coin: "ABC", side: "long", entry: 100, stop: 95, target: 115, size: 20, risk: 100 }, leverage: 2, at: NOW - 3 * HOUR, posted: 1, plan: { entry: 100, stop: 95 }, state: "done", stop: 98, took: [], sends: [], n: 0, filledAt: NOW - 2 * HOUR, closedAt: NOW - HOUR, fill: 100, qty: 20, pnl: 60, ...x });
const hl = (id: string, x: Partial<LiveTrade> = {}) => ({ ...sent(id, x), hl: { asset: 1, max: 10 } }) as HlTrade;
const mine = (id: number, x: Partial<TradeWithTags> = {}) => ({ id, symbol: "ABC", direction: "long", status: "closed", paper: false, scalp: false, account: "Main", entryPrice: 100, exitPrice: 110, initialStop: 95, initialTarget: 120, size: 10, sizeUnit: "base", pointValue: 1, fees: 0, funding: 0, entryTime: at(NOW - 2 * HOUR), exitTime: at(NOW - HOUR), fills: [], ...x }) as unknown as TradeWithTags;
const settings = [
  { name: "Main", wallet: "0xmain", kind: "live", feeMode: "percent", takerFee: 0 },
  { name: "Firm", wallet: null, kind: "evaluation", feeMode: "percent", takerFee: 0 },
] as ClosedOf["settings"];
const list = (of: ClosedOf, filter: HomeFilter = "All") => closedTogether(closedPlaces({ settings, ...of }).filter((r) => listed(filter, r.venue, !!r.copied)), of.with);

describe("closed trades on Home", () => {
  it("lists what was filled and is over, the last closed first, with its result and exit", () => {
    const rows = list({
      journal: [mine(1), mine(2, { status: "open" }), mine(3, { paper: true }), mine(4, { exitPrice: null }), mine(5, { exitTime: at(NOW - 5 * HOUR), entryTime: at(NOW - 6 * HOUR), exitPrice: 95 })],
      propr: [sent("a", { closedAt: NOW, did: { in: { q: 20, px: 101, oid: "1" }, half: { q: 10, px: 104, out: true, oid: "2" }, rest: { q: 10, px: 106, out: true, oid: "3" } } }), sent("never", { filledAt: undefined }), sent("on", { state: "open", closedAt: undefined })],
    });
    expect(rows.map((r) => r.key)).toEqual([`propr-a-${NOW - 3 * HOUR}`, "journal-1", "journal-5"]);
    // The stop it was got into with: its 1R.
    expect(rows[0]).toMatchObject({ price: 101, mark: 105, stop: 95, pnl: 60, r: 0.6, source: "Propr" });
    expect(rows[1]).toMatchObject({ price: 100, mark: 110, pnl: 100, r: 2, by: [{ me: true }] });
    expect(rows[2]).toMatchObject({ pnl: -50, r: -1 });
  });
  it("goes by the same groups as the open trades", () => {
    const of: ClosedOf = {
      journal: [mine(1), mine(2, { symbol: "DEF" }), mine(3, { symbol: "GHI", account: "Firm" })],
      propr: [sent("p", { instrument: "JKL" })],
      coaches: { sub: "0xsub", trades: [hl("h", { instrument: "MNO" })] },
      ownit: { trades: [{ id: "o", at: 1, source: "coach-a", coin: "PQR", long: true, entry: 1, stop: 0.5, target: 2, size: 5, risk: 2, state: "done", held: 5, doneAt: NOW }, { id: "unfilled", at: 1, source: "coach-a", coin: "PQR", long: true, entry: 1, stop: 0.5, target: 2, size: 5, risk: 2, state: "done", doneAt: NOW }] as FollowTrade[] },
      with: { "journal:2": { id: "call", source: "coach-b" } },
    };
    const on = (f: HomeFilter) => list(of, f).map((r) => r.market).sort().join(" ");
    expect(on("All")).toBe("ABC DEF GHI JKL MNO PQR");
    expect(on("Personal")).toBe("ABC");
    expect(on("Hyperliquid")).toBe("DEF MNO");
    expect(on("Prop")).toBe("GHI JKL PQR");
    expect(on("Ownit")).toBe("PQR");
    expect(list(of, "Ownit")[0].pnl).toBeNull();
    expect(list(of).find((r) => r.market === "DEF")!.by).toEqual([{ me: true, coach: "coach-b" }]);
  });
  it("shows a trade that was on several accounts once, by his own money", () => {
    const of: ClosedOf = { journal: [mine(1)], propr: [sent("a", { pnl: 500, closedAt: NOW })], with: { "journal:1": { id: "a", source: "coach-a" } } };
    const [row, ...more] = list(of);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ pnl: 100, r: 2, mark: 110, closed: NOW - HOUR });
    expect(row.places).toHaveLength(2);
    // Alone where the other account is not listed.
    expect(list(of, "Prop")).toMatchObject([{ pnl: 500 }]);
  });
  it("keeps two trades of one call apart when the second began after the first was over", () => {
    const again = sent("a", { at: NOW - 30 * MIN, filledAt: NOW - 20 * MIN, closedAt: NOW });
    expect(list({ propr: [again, sent("a")] })).toHaveLength(2);
    // One that was on through both is with the one it ended with, and what the other made still shows.
    const both = list({ propr: [sent("a", { pnl: -100 }), again], coaches: { sub: null, trades: [hl("a", { closedAt: NOW })] } });
    expect(both.map((r) => [r.places?.length, r.pnl])).toEqual([[2, 60], [undefined, -100]]);
    // The nearest end counts, in whatever order they come.
    const early = [mine(1, { exitTime: at(NOW - 58 * MIN) })];
    expect(list({ journal: early, propr: [sent("a"), again], coaches: { sub: null, trades: [hl("a", { closedAt: NOW - MIN })] }, with: { "journal:1": { id: "a" } } }).map((r) => (r.places ?? [r]).length).sort()).toEqual([2, 2]);
    // One that was on all along does not join two that never were at once.
    const through = { propr: [sent("a", { closedAt: NOW - 90 * MIN, pnl: -100 })], coaches: { sub: null, trades: [hl("a", { closedAt: NOW })] }, journal: [mine(1, { account: "Firm", entryTime: at(NOW - 30 * MIN), exitTime: at(NOW) })], with: { "journal:1": { id: "a" } } };
    expect(list(through).map((r) => (r.places ?? [r]).length)).toEqual([2, 1]);
    // Five minutes of slack are Ownit's only.
    expect(list({ propr: [sent("a")], coaches: { sub: null, trades: [hl("a", { filledAt: NOW - HOUR + MIN, closedAt: NOW })] } })).toHaveLength(2);
    // So do two at once on one account.
    const twice = { journal: [mine(1, { account: "Firm" }), mine(2, { account: "Firm", exitPrice: 90, exitTime: at(NOW) })], with: { "journal:1": { id: "a" }, "journal:2": { id: "a" } } };
    expect(list(twice).map((r) => r.pnl)).toEqual([-100, 100]);
  });
  it("joins one read off Ownit's page though its start, or all of it, was read late", () => {
    const own = { at: NOW, list: [], closed: [{ ref: "ownit:x", coin: "ABC", long: true, open: true, size: 1, whole: 1, entry: 100, stop: 95, target: 115, first: { stop: 95, target: 115 }, since: NOW - 90 * MIN, before: true as const, closed: NOW - HOUR + 2 * MIN, pnl: 5 }] };
    const of: ClosedOf = { journal: [mine(1)], ownit: { trades: [], own }, with: { "journal:1": { id: "a" }, "ownit:x": { id: "a" } } };
    expect(list(of)).toHaveLength(1);
    expect(list(of)[0].opened).toBe(NOW - 2 * HOUR);
    const quick = { id: "a", at: 1, source: "coach-a", coin: "ABC", long: true, entry: 1, stop: 0.5, target: 2, size: 5, risk: 2, state: "done", held: 5, openedAt: NOW - HOUR + MIN, doneAt: NOW - HOUR + 2 * MIN } as FollowTrade;
    expect(list({ propr: [sent("a")], ownit: { trades: [quick] } })).toHaveLength(1);
    // Two on one account are two, however soon the second came.
    const second = { ...quick, at: 2, openedAt: NOW - HOUR + 4 * MIN, doneAt: NOW };
    expect(list({ ownit: { trades: [quick, second] } })).toHaveLength(2);
    expect(list({ propr: [sent("a")], ownit: { trades: [quick, second] } }).map((r) => (r.places ?? [r]).map((p) => p.key))).toEqual([["ownit-a-2"], ["ownit-a-1", `propr-a-${NOW - 3 * HOUR}`]]);
  });
  it("does not list a coach's trade twice when the journal follows that wallet too", () => {
    const of: ClosedOf = { settings: [{ name: "Main", wallet: "0xSUB", kind: "live", feeMode: "percent", takerFee: 0 }] as ClosedOf["settings"], journal: [mine(3, { entryTime: at(NOW - HOUR + MIN), exitTime: at(NOW - HOUR + 5 * MIN) }), mine(1, { exitTime: at(NOW - HOUR + MIN) }), mine(2, { exitTime: at(NOW - 9 * HOUR) })], coaches: { sub: "0xsub", trades: [hl("h", { filledAt: NOW - HOUR - 40 * MIN })] } };
    expect(closedPlaces(of).map((r) => r.key)).toEqual(["journal-3", `hl-h-${NOW - 3 * HOUR}`, "journal-2"]);
  });
  it("draws from the entry to the exit, in the coach's prices, and only lines when the start is not known", () => {
    const [row] = closedPlaces({ propr: [sent("a", { gap: 10 })] });
    expect(closedView(row)).toMatchObject({ position: { from: (NOW - 2 * HOUR) / 1000, to: (NOW - HOUR) / 1000, entry: 110, stop: 105, target: 125 }, levels: [{ title: "Exit", price: 113 }] });
    const bare = closedView({ ...row, opened: undefined });
    expect(bare.position).toBeNull();
    expect(bare.levels.map((l) => l.title)).toEqual(["Entry", "Exit"]);
  });
});

describe("what is over on Ownit", () => {
  const page = (size: number | null, mark = "100") => ({ account: "me", size: 1, equity: 1, room: 1, orders: [], positions: size == null ? [] : [{ coin: "ABC", long: true, size, entry: "100", mark, stop: "90", target: "130" }] });
  const read = (pages: [min: number, size: number | null, mark?: string][]) => {
    const doc = emptyFollow();
    for (const [min, size, mark] of pages) seeOwn(doc, page(size, mark), NOW + min * MIN);
    return doc.own!;
  };
  it("is kept once three readings are without it, with what it made by the last prices", () => {
    expect(read([[0, 4], [3, null], [6, null]]).closed).toBeUndefined();
    const own = read([[0, 4], [3, 4, "120"], [6, 1, "125"], [9, null], [12, null], [15, null]]);
    expect(own.list).toEqual([]);
    // Three went at about 120, the last at about 125.
    expect(own.closed).toMatchObject([{ coin: "ABC", whole: 4, closed: NOW + 9 * MIN, pnl: 85 }]);
    const [row] = closedPlaces({ ownit: { trades: [], own } });
    expect(row).toMatchObject({ venue: "ownit", pnl: 85, r: 85 / 40, about: true });
  });
  it("is not over when it shows again as it was, and is when another one came after it was gone", () => {
    const gone: [number, number | null, string?][] = [[0, 4], [1, null], [2, null], [3, null]];
    expect(read(gone).closed).toHaveLength(1);
    const again = read([...gone, [4, 4]]);
    expect(again.closed).toBeUndefined();
    expect(again.list).toMatchObject([{ size: 4, since: NOW }]);
    // Its order at the same price filled: that is a new trade.
    const twice = emptyFollow();
    const order = { coin: "ABC", long: true, kind: "limit" as const, size: 4, filled: 0, price: "100", stop: "90", target: "130" };
    [4, null, null, null].forEach((n, i) => seeOwn(twice, page(n), NOW + i * MIN));
    seeOwn(twice, { ...page(null), orders: [order] }, NOW + 4 * MIN);
    const { ref } = twice.own!.list[0];
    seeOwn(twice, page(4), NOW + 5 * MIN);
    expect(twice.own!.list).toMatchObject([{ ref, open: true, since: NOW + 4 * MIN }]);
    expect(twice.own!.closed).toHaveLength(1);
    // So it is where the page shows the fill a little beside the order's price.
    const beside = emptyFollow();
    [4, null, null, null].forEach((n, i) => seeOwn(beside, page(n), NOW + i * MIN));
    seeOwn(beside, { ...page(null), orders: [{ ...order, price: "100.04" }] }, NOW + 4 * MIN);
    seeOwn(beside, page(4), NOW + 5 * MIN);
    expect(beside.own!.closed).toHaveLength(1);
    expect(beside.own!.list).toMatchObject([{ open: true, since: NOW + 4 * MIN }]);
    // One at another price that is not on the page yet did not go into it.
    const still = emptyFollow();
    const higher = { ...order, price: "110" };
    seeOwn(still, { ...page(4), orders: [higher] }, NOW);
    [1, 2].forEach((n) => seeOwn(still, { ...page(null), orders: [higher] }, NOW + n * MIN));
    seeOwn(still, page(null), NOW + 3 * MIN);
    expect(still.own!.closed).toHaveLength(1);
    seeOwn(still, page(4), NOW + 4 * MIN);
    expect(still.own!.closed).toBeUndefined();
    expect(still.own!.list.find((x) => x.open)).toMatchObject({ entry: 100, since: NOW });
    // Missed once, then larger with its stop moved: it may have been added to.
    const more = emptyFollow();
    const grown = page(9);
    Object.assign(grown.positions[0], { entry: "104", stop: "99" });
    [page(4), page(null), grown].forEach((p, i) => seeOwn(more, p, NOW + i * MIN));
    expect(more.own!.closed).toBeUndefined();
    const doc = emptyFollow();
    seeOwn(doc, page(4), NOW);
    seeOwn(doc, page(null), NOW + MIN);
    const next = page(2);
    next.positions[0].entry = "110";
    seeOwn(doc, next, NOW + 2 * MIN);
    expect(doc.own!.closed).toMatchObject([{ entry: 100, closed: NOW + MIN }]);
    expect(doc.own!.list).toMatchObject([{ entry: 110, size: 2 }]);
  });
  it("does not say what it made when nobody read the page as it ended", () => {
    const own = read([[0, 4, "120"], [60, null], [63, null], [66, null]]);
    expect(own.closed).toMatchObject([{ pnl: null }]);
    expect(closedPlaces({ ownit: { trades: [], own } })[0]).toMatchObject({ pnl: null, r: null, about: undefined, mark: undefined });
    expect(read([[0, 4], [60, 1, "120"], [63, null], [66, null], [69, null]]).closed![0].pnl).toBeNull();
  });
});

describe("whose call one of his trades was", () => {
  it("follows what was found, and his word over it", () => {
    const of = (id: string) => (id === "call" ? "coach-a" : undefined);
    const found = { "journal:1": "me:1", "me:1": "call", "journal:2": "ownit:X", "journal:3": "call" };
    expect(withOf(found, { "journal:3": null }, of)).toEqual({ "journal:1": { id: "call", source: "coach-a" }, "me:1": { id: "call", source: "coach-a" }, "journal:2": { id: "ownit:X" } });
    expect(withOf({ a: "b", b: "a" }, {}, of)).toBeTypeOf("object");
  });
});
