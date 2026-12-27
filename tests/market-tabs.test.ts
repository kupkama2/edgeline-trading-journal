import { describe, expect, it } from "vitest";
import { arrange, groups, namedPair, tabId, validPairs, visitMarket, type MarketTab } from "../client/src/lib/market-tabs";

describe("chart tabs", () => {
  const btc: MarketTab = {symbol: "BTCUSDT", feed: "binance", interval: "15m"};
  const eth: MarketTab = {symbol: "ETHUSDT", feed: "binance", interval: "1h"};
  it("preserves order and each market's timeframe", () => {
    const tabs = visitMarket([btc], eth);
    expect(visitMarket(tabs, {...btc, interval:"4h"})).toEqual([{...btc, interval:"4h"}, eth]);
    expect(visitMarket(tabs, btc)).toBe(tabs);
  });
  it("keeps the same symbol on different venues separate", () => {
    expect(visitMarket([btc], {...btc, feed:"hyperliquid"})).toHaveLength(2);
  });
  it("bounds the strip to twelve charts", () => {
    const initial = Array.from({length:12}, (_,i) => ({...btc, symbol:String(i)}));
    expect(visitMarket(initial, btc)).toEqual([...initial.slice(1),btc]);
  });
});

describe("paired views", () => {
  const a: MarketTab = {symbol:"BTC", feed:"hyperliquid", interval:"1h"};
  const b: MarketTab = {symbol:"BTCUSDT", feed:"binance", interval:"15m"};
  const c: MarketTab = {symbol:"NQ", feed:"sheet", interval:"4h"};
  const pair = arrange([a,b,c],tabId(b),tabId(a),"pair");

  it("keeps the original market and exact comparison venue when a timeframe changes", () => {
    const next = visitMarket(pair, {...a,interval:"5m"});
    expect(groups(next)).toHaveLength(2);
    expect(groups(next)[0].right).toEqual(b);
    expect(groups(next)[0].left.interval).toBe("5m");
    expect(groups(visitMarket(next,{...b,interval:"1h"}))[0].right?.interval).toBe("1h");
  });

  it("moves an entire pair, without nesting it on a centre drop", () => {
    expect(arrange(pair,tabId(a),tabId(c),"after")).toEqual([c,...pair.slice(0,2)]);
    expect(arrange(pair,tabId(c),tabId(a),"before")).toEqual([c,...pair.slice(0,2)]);
    expect(arrange(pair,tabId(c),tabId(a),"pair")).toBe(pair);
    expect(arrange(pair,tabId(a),tabId(c),"pair")).toBe(pair);
  });

  it("does not resurrect a pair after its second market leaves the strip", () => {
    const [left] = validPairs([pair[0],c]);
    expect(left).toEqual(a);
    expect(groups(visitMarket([left,c], b))).toHaveLength(3);
  });

  it("reuses existing intervals and breaks previous links when opening a named pair", () => {
    const next = namedPair(pair, c, {...b,interval:"5m"}, "Compare");
    expect(next).toHaveLength(3);
    expect(groups(next)[0].left.pair).toBeUndefined();
    expect(groups(next)[1].left.pair?.name).toBe("Compare");
    expect(groups(next)[1].right?.interval).toBe("15m");
  });

  it("rejects self-links, chains and cycles in saved views", () => {
    const link = (m: MarketTab, target: MarketTab) => ({...m,pair:{key:tabId(target),name:""}});
    expect(validPairs([link(a,a)])).toEqual([a]);
    expect(validPairs([link(a,b),link(b,c),link(c,a)])).toEqual([link(a,b),b,c]);
  });
});

it("keeps the market on screen when a preset needs room for its pair", () => {
  const full = Array.from({ length: 12 }, (_, i): MarketTab => ({ symbol: "M" + i, interval: "1h", feed: "futures" }));
  const next = namedPair(full, { symbol: "NQ", interval: "15m", feed: "sheet" }, { symbol: "ES", interval: "15m", feed: "sheet" }, "Indices", tabId(full[0]));
  expect(next).toHaveLength(12);
  expect(next.map((t) => t.symbol)).toEqual(["M0", ...full.slice(3).map((t) => t.symbol), "NQ", "ES"]);
});
