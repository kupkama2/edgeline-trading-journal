/**
 * Which venue's bars a trade is read against.
 *
 * Until now every trade was read against Binance, whatever exchange it
 * happened on. For a Hyperliquid trade that is close and wrong in the way
 * this journal least tolerates: basis moves the two books apart, and a
 * liquidation cascade on Hyperliquid wicks through levels Binance never
 * prints — the wick that actually took the stop. Settling that trade on
 * Binance's candles answers "did my stop get hit" with a price the order
 * was never resting against.
 *
 * So the account decides. An account whose name says Hyperliquid reads
 * Hyperliquid's candles for any coin the venue lists; everything else, and
 * any coin Hyperliquid does not have, reads Binance as before. Both callers
 * — the chart and the settler — go through here, because the two already
 * disagreed once when a rule lived in only one of them.
 */
import {
  pairForTradeWithFallback,
  type BinanceSymbol,
  type Candle,
  type PairRef,
} from "@shared/binance";
import { hlAssetFor, splitHlAsset, venueOfAccount } from "@shared/hyperliquid";
import { parsePricePair } from "@shared/price-pair";
import { fetchCandles, readCandles, type CandleRead, type Interval } from "./binance";
import { readHlCandles } from "./hyperliquid";
import { BAR_MS } from "./binance";
import { candleStore } from "./storage";
import { publicRelayFor, relayPublic } from "./relay";
import { registerCache } from "./meter";
import { Turn } from "./read-turn";
import { forgetBars, liveBars, type BarRead } from "./bar-store";
import type { HlSub } from "./hl-socket";

/** The pair a trade is read against, on the venue its account names. */
export function pairForTradeAt(
  trade: {
    symbol: string;
    contract?: string | null;
    account?: string | null;
    pricePair?: string | null;
  },
  cat: BinanceSymbol[],
  /**
   * Qualified names, or the rows themselves. The rows carry the delisted
   * flag, which decides an otherwise ambiguous ticker — see hlAssetFor.
   */
  hlNames: (string | { name: string; dex: string | null; delisted?: boolean })[],
): PairRef | null {
  /*
   * A pair chosen by hand wins everything below, including the contract check.
   * The rules under here are inference — from a ticker, from an account name —
   * and somebody who went and picked a book knows something none of them do.
   * That includes overriding "this has a contract code, so it is not crypto":
   * the point of the override is the case the inference got wrong.
   */
  const said = parsePricePair(trade.pricePair);
  if (said) return said;
  if (trade.contract?.trim()) return null;
  if (venueOfAccount(trade.account) === "hyperliquid") {
    // hlNames carries builder books qualified ("vntls:NVDA"), and resolving
    // is deliberately strict: the coin universe wins outright, and a ticker
    // only it does not list resolves to a builder book when exactly one of
    // them has it. Two candidates is a question for the pair picker, never a
    // tie broken by sort order.
    const coin = hlAssetFor(
      trade.symbol,
      hlNames.map((n) => {
        if (typeof n !== "string") return n;
        const { dex, coin } = splitHlAsset(n);
        return { name: coin, dex };
      }),
    );
    if (coin) return { symbol: coin, market: "futures", venue: "hyperliquid" };
    // The account says Hyperliquid but the venue does not list the coin.
    // Binance's book is a wrong venue rather than no venue, and the chart
    // says which it drew; falling through beats a blank.
  }
  return pairForTradeWithFallback(trade, cat);
}

/** Candles for a window, from whichever venue the pair names. */
export async function readCandlesAt(
  pair: PairRef,
  interval: Interval,
  startMs: number,
  endMs: number,
  maxBars = 5000,
  /**
   * Whether the run may BEGIN after the window does, when the archive has no
   * files that far back — a newly listed coin. The chart says yes; the
   * settler must not, and the default is its answer. See the prefix rule in
   * binance-archive.ts.
   */
  allowLateStart = false,
  /**
   * A chart running to now may be drawn from the last read of its window (up to STALE_MS old) while a fresh
   * read runs behind it: the chart is there at once and catches up on the next ask. The settler never does.
   */
  staleOk = false,
  /** Its place in the venue's queue (server/read-turn.ts). */
  turn = new Turn(),
): Promise<CandleRead> {
  const bar = BAR_MS[interval] ?? 60_000;
  // A window that ends in the past is the same bars every time it is asked
  // for; one that runs to now is the same bars until the current bar closes.
  const liveEnd = endMs > Date.now() - bar;
  // A window that runs to now is cut from the market's series in memory, topped up rather than read again (server/bar-store.ts).
  if (liveEnd) {
    const kept = await liveBars(seriesKey(pair, interval), interval, startMs, endMs, maxBars, venueRead(pair, interval), { staleOk, allowLateStart, turn, stream: staleOk ? streamOf(pair, interval) : undefined });
    if (kept) return kept;
  }
  const key = `${pair.venue ?? "binance"}:${pair.symbol}:${pair.market}:${interval}:${Math.floor(startMs)}:${liveEnd ? Math.floor(endMs / bar) : Math.floor(endMs)}:${maxBars}:${allowLateStart ? 1 : 0}`;
  const held = candleCache.get(key);
  if (held && held.until > Date.now()) return held.read;
  // The same window whatever minute it is: where the last read of a live window is kept.
  const lastKey = `${pair.venue ?? "binance"}:${pair.symbol}:${pair.market}:${interval}:${Math.floor(startMs)}:live:${maxBars}:${allowLateStart ? 1 : 0}`;
  const flying = inFlight.get(key);
  const last = liveEnd ? lastLive.get(lastKey) : undefined;
  const stale = staleOk && last && Date.now() - last.at < STALE_MS ? last.read : null;
  if (flying) {
    flying.turn.join(turn);
    return stale ?? flying.run;
  }
  const run = (async () => {
    // A window read by an earlier process: served from the table, remembered here.
    if (!liveEnd) {
      const row = await candleStore.get(key).catch(() => null);
      if (row && row.until > Date.now()) {
        try {
          const read = JSON.parse(row.body) as CandleRead;
          if (Array.isArray(read.candles) && read.candles.length) {
            candleCache.set(key, { read, until: row.until });
            return read;
          }
        } catch {
          /* an unreadable row is a miss */
        }
      }
    }
    const read = pair.venue === "hyperliquid" ? await readHlCandles(pair.symbol, interval, startMs, endMs, maxBars, turn) : await readCandles(pair, interval, startMs, endMs, maxBars, allowLateStart);
    // A past window is kept for good only when the read reached its end: the archive
    // stops a day short, and tomorrow's file is the whole reason to ask again.
    const complete = read.coveredTo >= endMs - bar;
    const ttl = liveEnd || !complete ? Math.min(bar, LIVE_TTL_MS) : CLOSED_TTL_MS;
    remember(key, read, ttl);
    if (liveEnd && read.candles.length) keepLive(lastKey, read);
    if (!liveEnd && complete && read.candles.length) void candleStore.put(key, Date.now() + ttl, JSON.stringify(read)).catch(() => {});
    return read;
  })();
  inFlight.set(key, { run, turn });
  const done = run.finally(() => inFlight.delete(key));
  if (stale) {
    // The fresh read lands in the cache for the next ask; its failure is the next ask's to report.
    done.catch(() => {});
    return stale;
  }
  return await done;
}

/** How old a live window's last read may be and still be drawn while the fresh one is read. */
const STALE_MS = 10 * 60_000;
/** Few now: a window that runs to now is cut from its series (server/bar-store.ts), and only lands here when it cannot be. */
const LIVE_MAX = 50;
const lastLive = new Map<string, { read: CandleRead; at: number }>();
function keepLive(key: string, read: CandleRead): void {
  lastLive.delete(key);
  lastLive.set(key, { read, at: Date.now() });
  while (lastLive.size > LIVE_MAX) {
    const oldest = lastLive.keys().next().value;
    if (oldest == null) break;
    lastLive.delete(oldest);
  }
}

/*
 * Bars already read, kept in memory.
 *
 * Opening a trade used to cost a round trip to the venue every time, and a
 * venue that refuses — a US host, a rate ban — turned that into an archive
 * read of a dozen day-files. The bars of a window that ended in the past do
 * not change, so they are kept for the life of the process; a window that
 * runs to now is kept until the bar closes. Two charts asking for the same
 * window at once share one read.
 */
const CLOSED_TTL_MS = 30 * 24 * 60 * 60_000;
const LIVE_TTL_MS = 60_000;
/** Past windows are kept in the database too (candle_cache), so memory holds only the most recent few hundred. */
const CACHE_MAX = 200;
const candleCache = new Map<string, { read: CandleRead; until: number }>();
const inFlight = new Map<string, { run: Promise<CandleRead>; turn: Turn }>();
registerCache("windows", () => candleCache.size);
registerCache("liveWindows", () => lastLive.size);
function remember(key: string, read: CandleRead, ttl: number): void {
  // Nothing worth keeping: an empty read is asked again next time.
  if (read.candles.length === 0) return;
  candleCache.delete(key);
  candleCache.set(key, { read, until: Date.now() + ttl });
  while (candleCache.size > CACHE_MAX) {
    const oldest = candleCache.keys().next().value;
    if (oldest == null) break;
    candleCache.delete(oldest);
  }
}
/** For tests and ?refresh=1: every held window forgotten. */
export function forgetCandles(): void {
  candleCache.clear();
  lastLive.clear();
  forgetBars();
}

/** The one name a market's series goes by, whoever asks: the trade charts, the terminal, the plan watch. */
export const seriesKey = (pair: { symbol: string; market: string; venue?: string | null }, interval: Interval): string => `${pair.venue ?? "binance"}:${pair.symbol}:${pair.market}:${interval}`;

/** The venue's stream of a market's candles, where the server follows one. */
export const streamOf = (pair: { symbol: string; venue?: string | null }, interval: Interval): HlSub | undefined => (pair.venue === "hyperliquid" ? { type: "candle", coin: pair.symbol, interval } : undefined);

/** How a series is read from its venue. */
const venueRead =
  (pair: PairRef, interval: Interval): BarRead =>
  (from, to, allowLateStart, maxBars, turn) =>
    pair.venue === "hyperliquid" ? readHlCandles(pair.symbol, interval, from, to, maxBars, turn) : readCandles(pair, interval, from, to, maxBars, allowLateStart);

/** Just the bars, for callers that do not care where they came from. */
export async function fetchCandlesAt(
  pair: PairRef,
  interval: Interval,
  startMs: number,
  endMs: number,
  maxBars = 5000,
): Promise<Candle[]> {
  if (pair.venue === "hyperliquid") {
    return (await readHlCandles(pair.symbol, interval, startMs, endMs, maxBars)).candles;
  }
  return fetchCandles(pair, interval, startMs, endMs, maxBars);
}

/**
 * A Binance perp's bars asked through the person's own relay.
 *
 * Binance's futures API refuses this server (a US host), so a read from here
 * falls back to the daily archive, which stops at the end of yesterday: the
 * plan watch on a trade from today could not see today's tape until tomorrow,
 * and "set and forget" sat at "?" for a day. The relay is the person's own
 * machine, which Binance answers. Null when no live relay that makes public
 * reads is connected; the caller then reads as before.
 */
export async function relayFuturesCandles(userId: number, symbol: string, interval: Interval, startMs: number, endMs: number, maxBars = 1500): Promise<Candle[] | null> {
  const relay = publicRelayFor(userId);
  if (!relay.account) return null;
  const out: Candle[] = [];
  let cursor = Math.floor(startMs);
  while (cursor < endMs && out.length < maxBars) {
    const r = await relayPublic(userId, relay.account, "/fapi/v1/klines", { symbol, interval, startTime: cursor, endTime: Math.floor(endMs), limit: 1000 });
    if (r.status !== 200) throw new Error(`The relay's klines answered HTTP ${r.status}`);
    const page = JSON.parse(r.body) as unknown;
    if (!Array.isArray(page) || page.length === 0) break;
    for (const k of page as unknown[][]) {
      const c = { t: Number(k[0]), o: Number(k[1]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]), v: Number(k[5]), ...(k.length > 9 && Number.isFinite(Number(k[9])) ? { tb: Number(k[9]) } : {}) };
      if ([c.t, c.o, c.h, c.l, c.c].every(Number.isFinite)) out.push(c);
    }
    const last = Number((page[page.length - 1] as unknown[])[0]);
    // A page that cannot move the cursor would loop forever.
    if (!Number.isFinite(last) || last < cursor) break;
    cursor = last + 1;
    if (page.length < 1000) break;
  }
  return out.slice(0, maxBars);
}
