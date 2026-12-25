/**
 * What the Call Sheet's pages need beside its candles, kept apart from shared/call-sheet.ts so the browser
 * does not load that module's schemas (and zod) for them: the market tag of a symbol, and the price now laid
 * over a candle document.
 */
import type { CandleDoc } from "./call-sheet";

/** Stocks and funds priced from a perp venue (Hyperliquid's builder book, shared/call-sheet.ts HL_TRADFI, or Binance). */
const TRADFI_STOCKS = new Set(["NVDA", "AAPL", "MRNA", "TSLA", "GOOGL", "INTC", "SNDK", "ASML", "SPCX",
  // Listed on Binance as perps beside the coins, so their price source does not give them away.
  "ANT", "MSTR", "COIN", "HOOD", "CRCL", "PLTR", "AMZN", "META", "MSFT", "AMD", "MU", "TSM", "ORCL", "BABA", "BYD", "ASTS", "RKLB", "CRWV", "SMH", "SOXL", "QQQ", "SPY", "EWY", "REMX"]);

/** What kind of market a symbol is, for a small tag beside it. */
export type Market = "index" | "stock" | "fx" | "commodity" | "crypto";
const INDEX = new Set(["ES", "MES", "NQ", "MNQ", "YM", "US30", "SPX", "US500", "US100", "SP500", "DXY", "RTY", "XYZ100"]);
const COMMODITY = new Set(["XAU", "XAG", "GOLD", "SILVER", "WTI", "OIL", "BRENTOIL", "CL", "NG"]);
const CCY = "(USD|EUR|JPY|GBP|CHF|CAD|AUD|NZD)";
export const MARKET_WORD: Record<Market, string> = { index: "Index", stock: "Stock", fx: "FX", commodity: "Cmdty", crypto: "Crypto" };
/**
 * `yahoo` is the candle source when known: a symbol priced from Yahoo that is none of the others is a stock,
 * whatever the tables say.
 */
export function marketOf(symbol: string, src?: string): Market {
  const k = symbol.toUpperCase();
  if (INDEX.has(k)) return "index";
  if (COMMODITY.has(k)) return "commodity";
  if (new RegExp(`^${CCY}${CCY}$`).test(k)) return "fx";
  if (TRADFI_STOCKS.has(k) || k.length === 1 || src === "yahoo" || src === "hyperliquid-tradfi") return "stock";
  return "crypto";
}

/**
 * A candle document with the price as it is now laid over it. `prev` is what the last tick made of the same
 * document, so the bar still forming keeps the highs and lows seen since, and a new bar opens at the last
 * price seen rather than at the server's older close. Only the bar after the last one is ever opened: a
 * document more than a bar behind is left as it is until the server catches up.
 */
export function withLivePrice(doc: CandleDoc, price: number | undefined, nowSec: number, prev?: CandleDoc | null): CandleDoc {
  const n = doc.t?.length ?? 0;
  if (!n || !(typeof price === "number" && price > 0) || !(doc.tf > 0)) return doc;
  // Built on the last tick's version while the server's document is the same one underneath.
  const base = prev && prev.t[0] === doc.t[0] && prev.t.length >= n && prev.t.length <= n + 1 && prev.t[n - 1] === doc.t[n - 1] ? prev : doc;
  const m = base.t.length;
  const start = Math.floor(nowSec / doc.tf) * doc.tf;
  const last = base.t[m - 1];
  if (start < last || start > last + doc.tf) return base;
  const cols = { t: base.t.slice(), o: base.o?.slice(), h: base.h?.slice(), l: base.l?.slice(), c: base.c.slice() };
  if (start === last + doc.tf) {
    const open = base.c[m - 1];
    cols.t.push(start);
    cols.o?.push(open);
    cols.h?.push(Math.max(open, price));
    cols.l?.push(Math.min(open, price));
    cols.c.push(price);
  } else {
    if (base.c[m - 1] === price) return base;
    cols.c[m - 1] = price;
    if (cols.h) cols.h[m - 1] = Math.max(cols.h[m - 1], price);
    if (cols.l) cols.l[m - 1] = Math.min(cols.l[m - 1], price);
  }
  return { ...base, ...cols, updatedAt: Math.max(doc.updatedAt ?? 0, nowSec) };
}
