import { describe, expect, it } from "vitest";
import { marketKey, switchRows, withLook } from "../client/src/lib/chart-recent";

describe("the quick switch", () => {
  it("knows one market under its spellings", () => {
    expect(marketKey("AAAUSDT")).toBe("AAA");
    expect(marketKey("xyz:aaa")).toBe("AAA");
  });
  it("puts the newest look first and keeps one per market, on the timeframe it was left on", () => {
    const l = withLook([{ symbol: "AAAUSDT", feed: "binance", interval: "15m" }, { symbol: "BBB", feed: "hyperliquid", interval: "1h" }], { symbol: "BBB", feed: "hyperliquid", interval: "5m" });
    expect(l.map((x) => `${x.symbol} ${x.interval}`)).toEqual(["BBB 5m", "AAAUSDT 15m"]);
  });
  it("lists recent, then open, then often, without the chart on screen, and marks what is held", () => {
    const rows = switchRows({
      recent: [{ symbol: "AAAUSDT", feed: "binance", interval: "15m" }, { symbol: "BBB", feed: "hyperliquid", interval: "1h" }],
      open: [{ symbol: "BBB", direction: "long" }, { symbol: "CCC", direction: "short" }, { symbol: "CCC", direction: "long" }],
      often: [{ symbol: "DDD", feed: "hyperliquid", interval: "4h" }, { symbol: "BBB", feed: "hyperliquid", interval: "4h" }],
      all: ["EEE"],
      current: "AAAUSDT",
      query: "",
    });
    expect(rows.map((r) => `${r.symbol}:${r.why}:${r.held ?? "-"}`)).toEqual(["BBB:recent:long", "CCC:open:both", "DDD:often:-"]);
  });
  it("prioritises the exact market even past the visible limit, preserving the position marker", () => {
    const rows = switchRows({
      recent: [{ symbol: "WBTC", feed: "hyperliquid", interval: "15m" }],
      open: [{ symbol: "BTCUSDT", direction: "short" }],
      often: [], all: ["BTC"], current: null, query: " btc ",
    });
    expect(rows[0]).toMatchObject({ symbol: "BTCUSDT", held: "short", why: "open" });
    const all = [...Array.from({ length: 40 }, (_, i) => "TOKEN" + i + "BTC"), "BTC"];
    const found = switchRows({ recent: [], open: [], often: [], all, current: "BTC", query: "BTC" });
    expect(found).toHaveLength(30);
    expect(found[0].symbol).toBe("BTC");
  });
  it("narrows as typed and reaches any market by name", () => {
    const rows = switchRows({ recent: [{ symbol: "BBB", feed: "hyperliquid", interval: "1h" }], open: [], often: [], all: ["EEE", "BEE"], current: null, query: "ee" });
    expect(rows.map((r) => r.symbol)).toEqual(["EEE", "BEE"]);
  });
});

import { scanNames } from "@/lib/chart-recent";
describe("scanNames", () => {
  it("lists the markets looked at last, then the added, then the fallback, once each", () => {
    const look = (symbol: string) => ({ symbol, feed: "binance", interval: "1h" });
    expect(scanNames([look("AAAUSDT"), look("xyz:BBB")], ["CCC", "AAA"], ["DDD", "BBB", "EEE"], 4)).toEqual(["AAA", "BBB", "CCC", "DDD"]);
  });
});
