import { expect, it } from "vitest";
import { pairsElsewhere } from "../client/src/components/all-open";
import { journalIds, type Row } from "../client/src/lib/home-trade";
import { accountsOf, deskTrade, groupsIn, inGroup, markCopied, notShown, pickOf } from "../client/src/lib/trade-list";

const row = (x: Partial<Row>): Row => ({ key: "k", market: "BTC", side: "long", source: "Propr · Auto", price: 1, size: 1, href: "/calls/propr", refs: ["a"], ...x });
const propr = row({ key: "1", venue: "propr" });
const own = row({ key: "2", market: "ETH", source: "Main · Journal", refs: ["journal:2"] });
const both = row({ key: "3", source: "Propr + Main", places: [propr, row({ key: "journal-3", source: "Main · Journal", refs: ["journal:3"] })] });

it("groups his own first and names each prop account once, a trade on several being in each", () => {
  const all = [propr, row({ source: "Propr · Manual", venue: "propr" }), own, both];
  expect(groupsIn(all)).toEqual(["Personal", "Propr"]);
  expect(inGroup(all, null)).toEqual(all);
  expect(inGroup(all, "Propr")).toEqual([all[0], all[1], both]);
  expect(inGroup(all, "Personal")).toEqual([own, both]);
});
it("has a coach's trade with his own money under Hyperliquid, his own under Personal, and none under both", () => {
  const board = { rows: [{ id: "c1", source: "rp-tims", cells: { hl: { refs: [{ id: "journal:9", hand: "guess" }] } } }, { id: "journal:8", source: "you", cells: { hl: { refs: [{ id: "journal:8", hand: "guess" }] } } }] } as never;
  const sent = row({ key: "s", venue: "hl", source: "Hyperliquid Coaches", by: [{ coach: "rp-tims" }] });
  const byHand = row({ key: "h", venue: "hl", source: "Hyperliquid Coaches", refs: ["coaches:x"], by: [{ me: true }] });
  // One he opened for a call on his main account is the call's, as the board says.
  const attached = row({ key: "a", venue: "hl", source: "Main · Journal", refs: ["journal:9"] });
  const mine = row({ key: "m", venue: "hl", source: "Main · Journal", refs: ["journal:8"] });
  const all = [sent, byHand, attached, mine];
  // A coach's on a prop account is that account's.
  const theirs = { ...propr, by: [{ coach: "rp-tims" }] };
  markCopied([theirs, ...all], board);
  expect([theirs, ...all].map((r) => r.copied)).toEqual([false, true, false, true, false]);
  expect(groupsIn([theirs, ...all])).toEqual(["Personal", "Hyperliquid", "Propr"]);
  expect(inGroup(all, "Hyperliquid")).toEqual([sent, attached]);
  expect(inGroup(all, "Personal")).toEqual([byHand, mine]);
  expect(inGroup([row({ places: [theirs, attached] })], "Hyperliquid")).toHaveLength(1);
  // One plan stays together, filled or waiting, whichever of its orders the call was matched to.
  const rungs = [{ ...mine, refs: ["journal:10"], tradeId: "t" }, { ...attached, pending: true, tradeId: "t" }];
  markCopied(rungs, board);
  expect(inGroup(rungs, "Personal")).toEqual([]);
});
it("leaves out only what the card shows already", () => {
  // This market's own journal trade is above the list; Propr's on the same market is not.
  expect(notShown([propr, own, both], ["ETH"], "Main", new Set())).toEqual([propr, both]);
  expect(notShown([propr, both], ["BTC"], "Main", new Set())).toEqual([propr, both]);
  expect(notShown([own], [], "Main", new Set(["journal:2"]))).toEqual([]);
});
it("keeps another account's trade on this market, which the card above does not show", () => {
  const second = row({ key: "4", market: "ETH", source: "Second · Journal", refs: ["journal:4"] });
  const joined = row({ key: "5", market: "ETH", source: "Main + Second", places: [own, second] });
  expect(notShown([own, second, joined], ["ETH"], "Main", new Set())).toEqual([second, joined]);
  expect(notShown([own], ["ETH"], null, new Set())).toEqual([own]);
});
it("says which account is play money", () => {
  const test = row({ source: "Main · Testnet", refs: undefined, venue: "test" });
  expect(groupsIn([own, test])).toEqual(["Personal", "Main Testnet"]);
  expect(accountsOf(both)).toEqual(["Propr", "Main"]);
  expect(inGroup([own, test], "Personal")).toEqual([own]);
});
it("opens a trading account's trade on its account, as the trade it is", () => {
  const href = "/terminal/BTCUSDT/Second%20one/SHORT";
  expect(pickOf(row({ market: "BTCUSDT", href, desk: { account: "Second one", id: 7 } }), ["BTC"], false, () => false)).toEqual({ symbol: "BTCUSDT", at: { symbol: "BTCUSDT", feed: "binance" }, on: { account: "Second one", id: 7 }, account: "Second one" });
});
it("opens any other trade on the market its chart is on", () => {
  const listed = (s: string) => s === "BTCUSDT";
  expect(pickOf(propr, ["BTC"], false, listed)).toEqual({ symbol: "BTC", at: { symbol: "BTC", feed: "hyperliquid" }, on: {} });
  expect(pickOf(row({ market: "BTCUSDT" }), ["BTC"], false, listed)).toEqual({ symbol: "BTCUSDT", at: { symbol: "BTCUSDT", feed: "binance" }, on: {} });
  // The desk's own trade read from the journal, its account not answering: known, but no account to switch to.
  const desk = { account: "Main", id: 4 };
  expect(pickOf(row({ market: "BTCUSDT", href: "/trade/4", desk }), ["BTC"], false, listed)).toEqual({ symbol: "BTCUSDT", at: { symbol: "BTCUSDT", feed: "binance" }, on: desk });
  // Nowhere to draw it: the market alone. Not known yet: nothing.
  expect(pickOf(row({ market: "NOPE" }), ["BTC"], false, listed)).toEqual({ symbol: "NOPE", at: null, on: {} });
  expect(pickOf(row({ market: "NOPE" }), undefined, true, listed)).toBeNull();
});
const x = (id: number, positionSide: string, symbol = "BTCUSDT") => ({ t: { id }, ref: { account: "Main", symbol, positionSide } });
const long = x(1, "LONG"), waits = x(3, "SHORT"), short = x(2, "SHORT");
const desk = (mine: (typeof long)[], by: Parameters<typeof deskTrade>[2]) => deskTrade(mine, "BTCUSDT", by);
it("keeps the controls on the picked trade, and on none when it is not there", () => {
  const pick = (id?: number) => ({ held: null, picked: { account: "Main", id } });
  expect(desk([long, waits, short], pick(2))).toBe(short);
  // Closed, or never sent from here: not the other side, nor another trade on the same side.
  expect(desk([long, waits], pick(2))).toBeNull();
  expect(desk([long, waits], { ...pick(), side: "SHORT" })).toBeNull();
  // Another account's trade, or one of no trading account.
  expect(desk([long, short], { held: null, picked: { account: "Second", id: 2 } })).toBeNull();
  expect(desk([long, short], { held: null, picked: {} })).toBeNull();
});
it("keeps the controls on the trade chosen by hand, before the pick, and on none when it closed", () => {
  const held = (id: number | null, symbol = "BTCUSDT") => ({ held: { symbol, id }, picked: { account: "Main", id: 2 } });
  expect(desk([long, short], held(1))).toBe(long);
  expect(desk([waits, short], held(1))).toBeNull();
  expect(desk([long, waits], { held: { symbol: "BTCUSDT", id: 2 } })).toBeNull();
  expect(desk([long, short], held(null))).toBeNull();
  // One chosen on another market says nothing here.
  expect(desk([long, short], held(1, "ETHUSDT"))).toBe(short);
});
it("without either, puts the desk on the address's side of this market", () => {
  expect(desk([x(9, "SHORT", "ETHUSDT"), long, short], { held: null, side: "SHORT" })).toBe(short);
  expect(desk([long], { held: null, side: "SHORT" })).toBeNull();
  expect(desk([long, short], { held: null })).toBe(long);
  expect(desk([long, short], { held: null, side: "BOTH" })).toBe(long);
});
it("makes a pair one line, unless a leg of it is on this market", () => {
  const leg = (id: number, symbol: string, x = {}) => ({ id, symbol, status: "open", paper: false, pairId: "p", ...x }) as any;
  const pair = [leg(1, "SOL"), leg(2, "ETH")];
  expect(pairsElsewhere(pair, ["BTC"])).toEqual([pair]);
  expect(pairsElsewhere(pair, ["ETH"])).toEqual([]);
  expect(pairsElsewhere([leg(1, "SOL"), leg(2, "ETH", { status: "closed" })], [])).toEqual([]);
});
it("knows the journal's trades in a row, every order and account of it, each once", () => {
  const mine = row({ refs: ["me:1", "journal:3", "ownit:ABC:long:1"], desk: { id: 4 } });
  expect(journalIds({ ...both, places: [propr, { ...own, entries: [mine, mine] }] })).toEqual([3, 4]);
});
