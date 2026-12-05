/**
 * The RS watchlist: the coins strongest against BTC on the last hour, four
 * hours and day, from the screener's latest run, as TradingView symbols in
 * sections. Written to the Call Sheet's meta/rsWatchlist after each run; the
 * TradingView task copies it into the owner's watchlist.
 */
import type { ScreenerRow, Timeframe } from "./screener";

export interface RsWatchlist {
  at: string;
  /** TradingView symbols in order, with "###" section rows, as the watchlist takes them. */
  symbols: string[];
  sections: { tf: "1h" | "4h" | "24h"; coins: { coin: string; symbol: string; rs: number }[] }[];
}

const SECTIONS: { tf: "1h" | "4h" | "24h"; key: Timeframe; title: string }[] = [
  { tf: "1h", key: "1h", title: "###RS VS BTC 1H" },
  { tf: "4h", key: "4h", title: "###RS VS BTC 4H" },
  { tf: "24h", key: "1D", title: "###RS VS BTC 24H" },
];

/** A Hyperliquid perp as its Binance USDT perpetual on TradingView; null for one Binance cannot list (a builder market, a stock). */
export function binancePerp(coin: string): string | null {
  if (coin.includes(":") || !/^k?[A-Z0-9]{2,15}$/.test(coin)) return null;
  // Hyperliquid's k-coins are thousands of units, as Binance's 1000-coins are.
  const base = /^k[A-Z]/.test(coin) ? `1000${coin.slice(1)}` : coin;
  return `BINANCE:${base}USDT.P`;
}

/** The strongest `perSection` coins against BTC per timeframe; a coin already listed higher up is not repeated. */
export function rsWatchlist(rows: Pick<ScreenerRow, "coin" | "benchmark" | "tf">[], at: string, perSection = 10): RsWatchlist {
  const seen = new Set<string>();
  const sections: RsWatchlist["sections"] = [];
  const symbols: string[] = [];
  for (const s of SECTIONS) {
    const coins = rows
      .filter((r) => !r.benchmark && r.coin !== "BTC" && typeof r.tf?.[s.key]?.rs === "number" && (r.tf[s.key].rs as number) > 0)
      .map((r) => ({ coin: r.coin, symbol: binancePerp(r.coin), rs: r.tf[s.key].rs as number }))
      .filter((c): c is { coin: string; symbol: string; rs: number } => !!c.symbol && !seen.has(c.symbol))
      .sort((a, b) => b.rs - a.rs)
      .slice(0, perSection);
    coins.forEach((c) => seen.add(c.symbol));
    sections.push({ tf: s.tf, coins: coins.map((c) => ({ ...c, rs: Math.round(c.rs * 10_000) / 10_000 })) });
    if (coins.length) symbols.push(s.title, ...coins.map((c) => c.symbol));
  }
  return { at, symbols, sections };
}
