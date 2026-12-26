import { describe, expect, it } from "vitest";
import { visitMarket, type MarketTab } from "../client/src/lib/market-tabs";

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
