import { expect, it } from "vitest";
import { pairsElsewhere } from "../client/src/components/all-open";
import { coachRefs, tradeView, viewOf, type Row } from "../client/src/lib/home-trade";
import { accountsIn, accountsOf, deskTrade, notShown, onAccount, pickOf } from "../client/src/lib/trade-list";

const row = (x: Partial<Row>): Row => ({ key: "k", market: "BTC", side: "long", source: "Propr · Auto", price: 1, size: 1, href: "/calls/propr", refs: ["a"], ...x });
const propr = row({ key: "1" });
const own = row({ key: "2", market: "ETH", source: "Main · Journal", refs: ["journal:2"] });
const both = row({ key: "3", source: "Propr + Main", places: [propr, row({ key: "journal-3", source: "Main · Journal", refs: ["journal:3"] })] });

it("labels distinct stops with the account rather than drawing a shared exit", () => {
  const view = tradeView({ ...both, levelsDiffer: true, places: [{ ...propr, stop: 0.9 }, { ...own, stop: 0.75 }] }, false);
  expect(view.levels.map(l => l.title)).toEqual(["Entry", "Propr SL", "Main SL"]);
});
it("traces every entry of a grouped trade without inventing calls for personal trades", () => {
  const personal = row({ refs: ["me:1", "journal:3", "ownit:ABC:long:1"], desk: { id: 4 } });
  expect(coachRefs({ ...both, places: [propr, { ...own, entries: [personal, personal] }] }))
    .toEqual({ journalIds: [3, 4], proprIds: ["a"] });
});
it("names each account once, however the trade came to be on it", () => {
  expect(accountsIn([propr, row({ source: "Propr · Manual" }), own, both])).toEqual(["Propr", "Main"]);
});
it("filters by account, a trade on several being on each", () => {
  const all = [propr, own, both];
  expect(onAccount(all, null)).toEqual(all);
  expect(onAccount(all, "Propr")).toEqual([propr, propr]);
  expect(onAccount(all, "Main")).toEqual([own, both.places![1]]);
});
it("keeps levels and P&L scoped across a refresh and drops a disappeared leg", () => {
  const leg = { ...own, stop: 3, target: 12, pnl: 10, r: 0.5 };
  const joined = { ...both, places: [propr, leg] };
  const [picked] = onAccount([joined], "Main");
  expect(picked).toMatchObject({ pnl: 10, r: 0.5 });
  const first = tradeView(picked, false);
  expect(viewOf(first, [joined], [], [])?.levels.map(l => l.price)).toEqual([1, 3, 12]);
  expect(viewOf(first, [propr], [], [])).toBeNull();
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
  const test = row({ source: "Main · Testnet", refs: undefined });
  expect(accountsIn([own, test])).toEqual(["Main", "Main Testnet"]);
  expect(accountsOf(both)).toEqual(["Propr", "Main"]);
  expect(onAccount([own, test], "Main")).toEqual([own]);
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
