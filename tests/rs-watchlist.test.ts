import { describe, expect, it } from "vitest";
import { binancePerp, rsWatchlist } from "../shared/rs-watchlist";

const row = (coin: string, h1: number | null, h4: number | null, d1: number | null, benchmark?: string) => ({
  coin,
  benchmark,
  tf: { "1h": { rs: h1 }, "4h": { rs: h4 }, "1D": { rs: d1 } } as never,
});

describe("the RS watchlist", () => {
  it("names a perp as Binance lists it on TradingView, and nothing Binance cannot list", () => {
    expect(binancePerp("SOL")).toBe("BINANCE:SOLUSDT.P");
    expect(binancePerp("kPEPE")).toBe("BINANCE:1000PEPEUSDT.P");
    expect(binancePerp("xyz:NVDA")).toBeNull();
    expect(binancePerp("not a coin")).toBeNull();
  });
  it("lists the strongest against BTC per timeframe, each coin once, BTC and stocks left out", () => {
    const rows = [row("SOL", 0.02, 0.05, 0.01), row("ETH", 0.01, -0.01, 0.08), row("HYPE", -0.01, 0.03, 0.04), row("BTC", 0, 0, 0), row("NVDA", 0.09, 0.09, 0.09, "SPX"), row("DOGE", null, null, null)];
    const w = rsWatchlist(rows, "2026-12-05T10:00:00.000Z", 2);
    expect(w.symbols).toEqual(["###RS VS BTC 1H", "BINANCE:SOLUSDT.P", "BINANCE:ETHUSDT.P", "###RS VS BTC 4H", "BINANCE:HYPEUSDT.P"]);
    expect(w.sections.map((s) => [s.tf, s.coins.map((c) => c.coin)])).toEqual([["1h", ["SOL", "ETH"]], ["4h", ["HYPE"]], ["24h", []]]);
  });
});
