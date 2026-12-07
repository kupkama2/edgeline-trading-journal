/**
 * The Call Sheet: what each coach said (bias, levels, trades), kept as the
 * documents the hourly reading of their channels writes, and the prices the
 * levels are drawn against.
 *
 * The documents keep the shape they had when the Call Sheet was a page of
 * its own, a small document store of six collections, so the task that
 * writes them and the tasks that read them (the chart indicator, the
 * alerts) change only where they point. This file is the part both sides
 * agree on: which collections exist, what may be written, and where each
 * symbol's price comes from.
 */
import * as z from "zod";

/** `posts` holds each raw post the intake received, before and after it was read. */
export const CALL_COLLECTIONS = ["calls", "days", "trades", "videos", "meta", "candles", "posts"] as const;
export type CallCollection = (typeof CALL_COLLECTIONS)[number];

/** A document id: a date and a coach, a video's id, a symbol, a symbol at a timeframe. */
export const callDocId = z.string().regex(/^[A-Za-z0-9_\-.~:@+]{1,200}$/);

export const callWriteSchema = z.object({
  op: z.enum(["set", "update", "delete"]),
  collection: z.enum(CALL_COLLECTIONS),
  id: callDocId,
  data: z.record(z.string(), z.unknown()).optional(),
});
export type CallWrite = z.infer<typeof callWriteSchema>;
export const callPushSchema = z.object({ writes: z.array(callWriteSchema).min(1).max(500) });

/** What the page itself may write: the reader's own choices, never a coach's words. */
export const PAGE_META = ["coachPrefs", "untracked", "dismissed", "videoRules", "streamSchedule"] as const;
export function pageMayWrite(collection: string, id: string): boolean {
  if (collection === "meta") return (PAGE_META as readonly string[]).includes(id);
  // A video marked watched or skipped; a trade closed by hand or given a result.
  return collection === "videos" || collection === "trades";
}

/* --------------------------------- prices -------------------------------- */

export type PriceSource =
  | { venue: "hyperliquid"; coin: string }
  | { venue: "binance"; symbol: string; market: "spot" | "futures" }
  | { venue: "yahoo"; ticker: string };

/**
 * Hyperliquid's builder book lists these as perps that follow the cash
 * price: measured against the Call Sheet's own candles they sat within a
 * few hundredths of a percent. Gold and silver follow spot, which is what
 * the coaches quote.
 */
const HL_TRADFI: Record<string, string> = {
  NVDA: "xyz:NVDA",
  AAPL: "xyz:AAPL",
  MRNA: "xyz:MRNA",
  TSLA: "xyz:TSLA",
  GOOGL: "xyz:GOOGL",
  INTC: "xyz:INTC",
  SNDK: "xyz:SNDK",
  ASML: "xyz:ASML",
  SPCX: "xyz:SPCX",
  XAU: "xyz:GOLD",
  XAG: "xyz:SILVER",
  WTI: "xyz:CL",
  OIL: "xyz:CL",
  EURUSD: "xyz:EUR",
  USDJPY: "xyz:JPY",
  GBPUSD: "xyz:GBP",
};

/**
 * Index futures are not on any crypto venue as futures: the venue's index
 * perps follow the cash index, a moving dozen points under the contract the
 * coaches quote, which is more than the width of the zones they give. These
 * come from Yahoo, a quarter of an hour late.
 */
const YAHOO: Record<string, string> = {
  ES: "ES=F",
  NQ: "NQ=F",
  YM: "YM=F",
  US30: "YM=F",
  AUDUSD: "AUDUSD=X",
  AUDCAD: "AUDCAD=X",
  USDCAD: "USDCAD=X",
  USDCHF: "USDCHF=X",
  NZDUSD: "NZDUSD=X",
  EURJPY: "EURJPY=X",
  GBPJPY: "GBPJPY=X",
  EURGBP: "EURGBP=X",
};

/** What kind of market a symbol is, for a small tag beside it: an index, a stock, a currency pair, a commodity, or crypto. */
export type Market = "index" | "stock" | "fx" | "commodity" | "crypto";
const INDEX = new Set(["ES", "MES", "NQ", "MNQ", "YM", "US30", "SPX", "US500", "US100", "SP500", "DXY", "RTY"]);
const COMMODITY = new Set(["XAU", "XAG", "GOLD", "SILVER", "WTI", "OIL", "BRENTOIL", "CL", "NG"]);
export const MARKET_WORD: Record<Market, string> = { index: "Index", stock: "Stock", fx: "FX", commodity: "Cmdty", crypto: "Crypto" };
export function marketOf(symbol: string, registry: SymbolRegistry = {}): Market {
  const k = symbol.toUpperCase();
  if (INDEX.has(k) || /^XYZ100$/.test(k)) return "index";
  if (COMMODITY.has(k)) return "commodity";
  if (/^[A-Z]{6}$/.test(k) && /(USD|EUR|JPY|GBP|CHF|CAD|AUD|NZD)$/.test(k) && /^(USD|EUR|JPY|GBP|CHF|CAD|AUD|NZD)/.test(k)) return "fx";
  if (HL_TRADFI[k] || registry.yahoo?.[k] || k.length === 1) return "stock";
  return "crypto";
}

/** No feed anywhere: never asked for. */
const NO_FEED = new Set(["DXY", "SPACEX", "SPX", "US500", "US100"]);

export interface SymbolRegistry {
  crypto?: string[];
  yahoo?: Record<string, string>;
  nofeed?: string[];
}

// One letter is a stock ticker (U, F, T, C), never a coin.
const SYMBOL = /^[A-Z0-9]{1,12}$/;

/**
 * Where a symbol's candles come from, in the order to try. A coin is asked
 * of Hyperliquid's own book first, then Binance's perp and spot; a symbol
 * nothing here knows is tried as a coin and then as a Yahoo ticker, since a
 * coach can call anything.
 */
export function priceSources(symbol: string, hlCoins: ReadonlySet<string>, registry: SymbolRegistry = {}): PriceSource[] {
  const k = symbol.toUpperCase();
  if (!SYMBOL.test(k) || NO_FEED.has(k) || (registry.nofeed ?? []).includes(k)) return [];
  const yahoo = YAHOO[k] ?? registry.yahoo?.[k];
  const out: PriceSource[] = [];
  if (YAHOO[k]) return [{ venue: "yahoo", ticker: YAHOO[k] }];
  if (k.length === 1) return [{ venue: "yahoo", ticker: k }];
  if (HL_TRADFI[k]) out.push({ venue: "hyperliquid", coin: HL_TRADFI[k] });
  else if (hlCoins.has(k)) out.push({ venue: "hyperliquid", coin: k });
  if (!HL_TRADFI[k] && !yahoo) {
    out.push({ venue: "binance", symbol: `${k}USDT`, market: "futures" });
    out.push({ venue: "binance", symbol: `${k}USDT`, market: "spot" });
  }
  if (yahoo) out.push({ venue: "yahoo", ticker: yahoo });
  else if (!HL_TRADFI[k] && !hlCoins.has(k) && !(registry.crypto ?? []).includes(k)) out.push({ venue: "yahoo", ticker: k });
  return out;
}

export const sourceName = (s: PriceSource): string => (s.venue === "hyperliquid" ? (s.coin.includes(":") ? "hyperliquid-tradfi" : "hyperliquid") : s.venue === "binance" ? (s.market === "futures" ? "binance-perp" : "binance") : "yahoo");

export const SOURCE_NOTE: Record<string, string> = {
  hyperliquid: "Hyperliquid perp price.",
  "hyperliquid-tradfi": "Hyperliquid's perp of it, which follows the cash price; outside market hours the price is the perp's own.",
  "binance-perp": "Binance USDT perpetual price.",
  binance: "Binance spot (USDT) price. A coach's perp price can differ slightly.",
  yahoo: "Yahoo price, about 15 minutes late.",
};

/** A candle document, as the page and the scoring read it: parallel columns, one bar a quarter hour unless `tf` says otherwise. */
export interface CandleDoc {
  instrument: string;
  /** Seconds a bar. */
  tf: number;
  t: number[];
  o?: number[];
  h?: number[];
  l?: number[];
  c: number[];
  /** Closes only, drawn as a line. */
  line?: boolean;
  note?: string;
  /** Seconds: when the last bar ends, and when it was fetched. */
  updatedAt: number;
  fetchedAt: number;
  by?: string;
  src?: string;
}

export interface Bar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

const KEEP_S = 10 * 86400;

/**
 * A candle document from fresh bars (milliseconds) and what was kept before.
 * Bars from the same source are merged, newest winning; a change of source
 * starts the history again, because two venues' prices do not join.
 */
export function buildCandleDoc(instrument: string, bars: Bar[], src: string, prev: CandleDoc | null, nowS: number, tf = 900): CandleDoc | null {
  const m = new Map<number, [number, number, number, number]>();
  if (prev && prev.src === src && prev.tf === tf && Array.isArray(prev.t)) {
    for (let i = 0; i < prev.t.length; i++) {
      const c = prev.c[i];
      m.set(prev.t[i], [prev.o?.[i] ?? c, prev.h?.[i] ?? c, prev.l?.[i] ?? c, c]);
    }
  }
  let fresh = 0;
  for (const b of bars) {
    if (![b.t, b.o, b.h, b.l, b.c].every((x) => Number.isFinite(x)) || !(b.c > 0)) continue;
    m.set(Math.floor(b.t / 1000 / tf) * tf, [b.o, b.h, b.l, b.c]);
    fresh++;
  }
  if (!fresh) return null;
  let ts = Array.from(m.keys()).sort((a, b) => a - b);
  const last = ts[ts.length - 1];
  if (tf === 900) ts = ts.filter((x) => x >= last - KEEP_S);
  const col = (i: 0 | 1 | 2 | 3) => ts.map((x) => (m.get(x) as [number, number, number, number])[i]);
  return { instrument, tf, t: ts, o: col(0), h: col(1), l: col(2), c: col(3), note: SOURCE_NOTE[src] ?? "", updatedAt: last + tf, fetchedAt: nowS, by: "edgeline", src };
}

/** Which symbols need prices: any with a numeric level in the last ten days, any with an open trade, any already kept. */
export function wantedSymbols(calls: { date?: string; items?: { instrument?: string; levels?: { price?: unknown }[] }[] }[], trades: { status?: string; instrument?: string }[], kept: string[], today: string): string[] {
  const out = new Set<string>(kept.filter((k) => !k.includes("@")));
  const cut = new Date(new Date(`${today}T00:00:00Z`).getTime() - 10 * 86400_000).toISOString().slice(0, 10);
  for (const c of calls) {
    if (!c.date || c.date < cut) continue;
    for (const it of c.items ?? []) if (it.instrument && (it.levels ?? []).some((l) => typeof l.price === "number")) out.add(it.instrument);
  }
  for (const t of trades) if (t.status === "open" && t.instrument) out.add(t.instrument);
  return Array.from(out).filter((k) => SYMBOL.test(k)).sort();
}

/* ------------------------------- live prices ------------------------------- */

/**
 * A candle document with the price as it is now laid over it: the bar still forming takes the price as its
 * close (and its high or low when it goes past them), and a new bar is opened when the last one has ended.
 * The same document comes back when there is nothing to change, so nothing that reads it recomputes.
 */
export function withLivePrice(doc: CandleDoc, price: number | undefined, nowSec: number): CandleDoc {
  const n = doc.t?.length ?? 0;
  if (!n || !(typeof price === "number" && price > 0) || !(doc.tf > 0)) return doc;
  const start = Math.floor(nowSec / doc.tf) * doc.tf;
  const last = doc.t[n - 1];
  // Bars from long ago (a market that is shut, a feed that stopped) are not stitched to a price from now.
  if (start < last || start - last > 4 * doc.tf) return doc;
  const cols = { t: doc.t.slice(), o: doc.o?.slice(), h: doc.h?.slice(), l: doc.l?.slice(), c: doc.c.slice() };
  if (start > last) {
    cols.t.push(start);
    cols.o?.push(doc.c[n - 1]);
    cols.h?.push(Math.max(doc.c[n - 1], price));
    cols.l?.push(Math.min(doc.c[n - 1], price));
    cols.c.push(price);
  } else {
    if (doc.c[n - 1] === price) return doc;
    cols.c[n - 1] = price;
    if (cols.h) cols.h[n - 1] = Math.max(cols.h[n - 1], price);
    if (cols.l) cols.l[n - 1] = Math.min(cols.l[n - 1], price);
  }
  return { ...doc, ...cols, updatedAt: Math.max(doc.updatedAt ?? 0, nowSec) };
}

/** The Hyperliquid market a symbol's live price is read from, when its prices come from there. */
export function liveCoin(symbol: string, hlCoins: ReadonlySet<string>, registry: SymbolRegistry = {}): string | null {
  const first = priceSources(symbol, hlCoins, registry)[0];
  return first?.venue === "hyperliquid" ? first.coin : null;
}
