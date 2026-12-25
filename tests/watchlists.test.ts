import { describe, expect, it } from "vitest";
import { findMarkets } from "../client/src/lib/market-search";
import { binanceQuotes, hlQuotes } from "../client/src/lib/quotes";
import { addMarket, fromTradingView, listed, marketsOf, moveRow, onScreen, parseList, pinOf, readLists, resolveMarket, stepFrom, toggleMarket, toTradingView, writeList, type Row } from "../client/src/lib/watchlists";

const HL = ["BTC", "ETH", "HYPE", "PUMP", "SPX", "kPEPE", "xyz:NVDA", "xyz:GOLD", "xyz:SP500", "xyz:XYZ100", "xyz:CL", "xyz:EUR"];
const binance = (s: string) => ["BTCUSDT", "WETUSDT", "SPXUSDT", "1000PEPEUSDT"].includes(s);
const charted = (tv: string) => resolveMarket(fromTradingView(tv), HL, binance, false)?.charted ?? null;

describe("TradingView's names", () => {
  it("opens the market that is meant, whichever exchange it was listed from", () => {
    for (const [tv, name] of [
      ["BINANCE:BTCUSDT.P", "BTC"],
      ["BYBIT:BTCUSD.P", "BTC"],
      ["FTX:ETHPERP", "ETH"],
      ["BINANCE:ETHUSDTPERP", "ETH"],
      ["HYPERLIQUID:HYPEUSDC.P", "HYPE"],
      ["BINANCE:WETUSDT.P", "WETUSDT"],
      ["BINANCE:1000PEPEUSDT.P", "kPEPE"],
      ["NASDAQ:NVDA", "xyz:NVDA"],
      ["OANDA:XAUUSD", "xyz:GOLD"],
      ["COMEX:GC1!", "xyz:GOLD"],
      ["NYMEX:MCLJ2026", "xyz:CL"],
      ["CME_MINI:NQH2026", "NQ"],
      ["CME_MINI:ES1!", "ES"],
      ["PURPLETRADING:US100_P", "xyz:XYZ100"],
      ["OANDA:SPX500USD", "xyz:SP500"],
      ["SP:SPX", "xyz:SP500"],
      ["PURPLETRADING:EURUSD_P", "xyz:EUR"],
      ["btcusdt", "BTC"],
    ])
      expect([tv, charted(tv)]).toEqual([tv, name]);
  });
  it("never opens another market that shares the ticker", () => {
    // A stock is not the coin of its name, a coin not the index of its name, a cross not its first half.
    expect(charted("NYSE:PUMP")).toBeNull();
    expect(charted("BINANCE:SPXUSDT.P")).toBe("SPXUSDT");
    for (const tv of ["BINANCE:ETHBTC", "KRAKEN:ETHEUR", "FX:USDCHF", "CRYPTOCAP:BTC.D", "UNISWAP3BASE:FAIWETH_68B27E.USD", "NYMEX:PUP17Z2025"]) expect([tv, charted(tv)]).toEqual([tv, null]);
  });
  it("reads a coin on the venue that is traded first", () => {
    expect(resolveMarket("BTC", HL, binance, true)).toEqual({ charted: "BTCUSDT", feed: "binance" });
    expect(resolveMarket("BTC", HL, binance, false)).toEqual({ charted: "BTC", feed: "hyperliquid" });
  });
});

describe("TradingView's file", () => {
  const text = "###MAJORS,BYBIT:BTCUSD.P,BYBIT:BTCUSDT.P,BINANCE:ETHUSDT.P\r\n###\u2064STOCKS, NASDAQ:NVDA,\\,NYSE:ELF";
  it("reads sections and markets, one of each, and what cannot be charted", () => {
    expect(parseList(text)).toEqual([{ h: "MAJORS" }, { s: "BTC", tv: "BYBIT:BTCUSD.P" }, { s: "ETH", tv: "BINANCE:ETHUSDT.P" }, { h: "STOCKS" }, { s: "xyz:NVDA", tv: "NASDAQ:NVDA" }, { s: "xyz:ELF", tv: "NYSE:ELF" }]);
    expect(parseList("")).toEqual([]);
  });
  it("writes back what it read, and TradingView's name for a market added here", () => {
    const rows: Row[] = [...parseList("###A,BINANCE:ETHUSDT.P"), ...["HYPE", "WET", "xyz:GOLD", "ES", "kPEPE", "xyz:NVDA"].map((s) => ({ s }))];
    const out = writeList({ id: "x", name: "x", rows }, (r) => toTradingView(r, resolveMarket(r.s, HL, binance, false), binance));
    expect(out).toBe("###A,BINANCE:ETHUSDT.P,HYPERLIQUID:HYPEUSDC.P,BINANCE:WETUSDT.P,OANDA:XAUUSD,CME_MINI:ES1!,BINANCE:1000PEPEUSDT.P,NVDA");
    expect(marketsOf({ id: "", name: "", rows: parseList(out) })).toEqual(["ETH", "HYPE", "WET", "xyz:GOLD", "ES", "1000PEPE", "NVDA"]);
  });
});

describe("a watchlist", () => {
  const rows: Row[] = [{ s: "A" }, { h: "one" }, { s: "B" }, { s: "C" }, { h: "two" }, { s: "D" }];
  const text = (r: Row[]) => r.map((x) => ("h" in x ? `#${x.h}` : x.s)).join(" ");
  it("moves a market to where it was dropped", () => {
    expect(text(moveRow(rows, 0, 3))).toBe("#one B C A #two D");
    expect(text(moveRow(rows, 5, 2))).toBe("A #one D B C #two");
    expect(moveRow(rows, 1, 1)).toBe(rows);
  });
  it("moves a section whole, never into another", () => {
    expect(text(moveRow(rows, 4, 2))).toBe("A #two D #one B C");
    expect(text(moveRow(rows, 1, 4))).toBe("A #two D #one B C");
    expect(moveRow(rows, 1, 3)).toBe(rows);
  });
  it("puts a market on and takes it off, whatever the spelling", () => {
    expect(pinOf("ETHUSDT")).toBe("ETH");
    expect(pinOf("XYZ:abc")).toBe("xyz:ABC");
    const on = toggleMarket(rows, "SOLUSDT");
    expect(listed(on, "SOL")).toBe(true);
    expect(toggleMarket(on, "SOL")).toEqual(rows);
    expect(addMarket(rows, { s: "B" })).toBe(rows);
    expect(listed([{ s: "xyz:ABC" }], "ABC")).toBe(true);
    expect(listed(rows, null)).toBe(false);
  });
  it("is walked round and round", () => {
    expect([stepFrom(1, 3, 1), stepFrom(2, 3, 1), stepFrom(0, 3, -1)]).toEqual([2, 0, 2]);
    expect([stepFrom(-1, 3, 1), stepFrom(-1, 3, -1)]).toEqual([0, 2]);
  });
  it("starts from the markets pinned before, and drops what is broken", () => {
    expect(readLists(null, '["BTC","xyz:ANT"]')).toEqual({ at: "first", lists: [{ id: "first", name: "Watchlist", rows: [{ s: "BTC" }, { s: "xyz:ANT" }] }] });
    expect(readLists("{", null).lists[0].rows.length).toBeGreaterThan(0);
    expect(readLists(null, "[]").lists[0].rows).toEqual([]);
    const kept = readLists(JSON.stringify({ at: "gone", lists: [{ id: "a", name: "A", rows: [{ s: "BTC" }, null, 3, { h: "x" }] }, { id: 5 }] }), '["ETH"]');
    expect(kept).toEqual({ at: "a", lists: [{ id: "a", name: "A", rows: [{ s: "BTC" }, { h: "x" }] }] });
  });
});

describe("the list's prices", () => {
  it("reads a venue's whole day at once", () => {
    expect(hlQuotes([{ universe: [{ name: "BTC" }, { name: "OLD", isDelisted: true }, { name: "NEW" }] }, [{ midPx: "110", markPx: "109", prevDayPx: "100" }, { markPx: "1", prevDayPx: "1" }, { midPx: null, markPx: "5", prevDayPx: "0" }]], "")).toEqual({ BTC: { last: 110, change: 10 }, NEW: { last: 5, change: null } });
    expect(Object.keys(hlQuotes([{ universe: [{ name: "xyz:GOLD" }] }, [{ markPx: "2", prevDayPx: "1" }]], "xyz"))).toEqual(["xyz:GOLD"]);
    expect(binanceQuotes([{ symbol: "BTCUSDT", lastPrice: "90", openPrice: "100" }, { symbol: "X", lastPrice: "" }])).toEqual({ BTCUSDT: { last: 90, change: -10 } });
    expect(hlQuotes(null, "")).toEqual({});
  });
});

it("finds a market by what is typed, the exact name first", () => {
  const all = ["ETHFI", "BTC", "xyz:ETH", "METHUSDT", "ETHUSDT"].map((name) => ({ name, venue: "" }));
  expect(findMarkets("eth", all).map((m) => m.name)).toEqual(["xyz:ETH", "ETHUSDT", "ETHFI", "METHUSDT"]);
});

describe("the order Space steps through", () => {
  const rows: Row[] = [{ s: "SOL" }, { s: "BTC" }, { h: "Later", shut: true }, { s: "XRP" }, { h: "Now" }, { s: "ETH" }];
  it("leaves out what a folded heading hides", () => expect(onScreen(rows, null)).toEqual(["SOL", "BTC", "ETH"]));
  it("is the sorted one on screen", () => expect(onScreen(rows, ["BTC", "ETH", "SOL"])).toEqual(["BTC", "ETH", "SOL"]));
  it("is the list's own once the sorted one names other markets", () => {
    expect(onScreen(rows, ["BTC", "ETH"])).toEqual(["SOL", "BTC", "ETH"]);
    expect(onScreen(rows, ["BTC", "ETH", "XRP"])).toEqual(["SOL", "BTC", "ETH"]);
  });
});
