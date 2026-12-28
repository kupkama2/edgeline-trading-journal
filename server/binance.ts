/**
 * The price feed, kept at arm's length.
 *
 * Two things are fetched: the list of pairs Binance actually trades, so the
 * journal knows what a typed ticker means rather than guessing, and candles,
 * so a trade taken off by hand can be told what would have happened if it had
 * been left alone.
 *
 * Everything that DECIDES anything lives in shared/binance.ts and is pure.
 * This file only fetches, caches and hands over — which is what makes the
 * decision logic testable without a network, and it is the decision logic that
 * must never be wrong.
 *
 * Public endpoints, no key, no account. Binance weights requests rather than
 * counting them; klines at these limits are weight 2, exchangeInfo is 20, and
 * the daily catalogue refresh plus a few dozen klines a day is not close to
 * any ceiling. Failures are returned, never thrown into a request handler: a
 * price feed being down is a reason to leave a trade parked, not to break the
 * journal.
 */
import { fetch as undiciFetch } from "undici";
import { egressFor } from "./egress";
import { assertNotBanned, forgetRateBans, noteRateLimit, rateBans } from "./binance-ban";
import { archiveCandles } from "./binance-archive";
import { fetchListedPerps, listingStatus, type ListingStatus } from "./binance-listing";
import type { BinanceSymbol, Candle, Market } from "@shared/binance";
import { kindOf, metered } from "./meter";

/**
 * Overridable so the whole path can be exercised without the live venue —
 * against a stub in a sandbox with no egress, or a regional mirror if
 * api.binance.com is ever blocked from the host. Defaults to the real thing.
 */
/**
 * Spot hosts, tried in order.
 *
 * data-api.binance.vision is Binance's own market-data mirror: same paths, no
 * account, and — the reason it is here — it is not geo-restricted the way the
 * main API is. api.binance.com answers 451 to a US IP, which is where a Render
 * service in Oregon is calling from, and a 451 looks exactly like "no coins
 * exist" once it has been swallowed.
 */
const SPOT_HOSTS = (process.env.BINANCE_BASE
  ? [process.env.BINANCE_BASE]
  : ["https://api.binance.com", "https://data-api.binance.vision"]
).map((h) => h.replace(/\/+$/, ""));
/**
 * USD-M futures — the perpetuals. A different host and a different price for
 * the same name: basis and funding separate them, and a liquidation cascade
 * wicks the perp through levels the spot book never prints. Reading a perp
 * trade off spot candles answers "did my stop get hit" with the price on a
 * market the order was never resting in.
 */
const FUTURES_HOSTS = (process.env.BINANCE_FUTURES_BASE
  ? [process.env.BINANCE_FUTURES_BASE]
  : ["https://fapi.binance.com", "https://fapi1.binance.com", "https://fapi2.binance.com"]
).map((h) => h.replace(/\/+$/, ""));

const hostsFor = (m: Market) => (m === "futures" ? FUTURES_HOSTS : SPOT_HOSTS);

/**
 * The last thing the feed said when it refused.
 *
 * Kept because the alternative is what shipped: every failure swallowed, an
 * empty pair list, and no way to tell "Binance answered 451" from "nobody has
 * asked yet". Both look like a journal that has quietly decided none of your
 * coins exist.
 */
export interface FeedStatus {
  lastError: string | null;
  lastTriedAt: string | null;
  lastOkAt: string | null;
  /**
   * How many pairs each book returned last time it was asked.
   *
   * A PARTIAL failure is the one that hides best: the perp book refuses, the
   * spot mirror answers, and the catalogue comes back full of pairs with
   * nothing anywhere saying that every perp is missing. Every trade then
   * resolves to spot, the chart says "spot", and it reads as a preference
   * rather than a refusal. These counts are what makes it sayable.
   */
  books: { futures: number; spot: number };
  /**
   * Why a book was missing from the last catalogue fetch.
   *
   * Separate from lastError because that one is cleared by the next success,
   * and successes keep arriving: one spot klines call wipes the record of the
   * perp book's 451 and the status endpoint goes back to looking healthy while
   * every perpetual is still gone. This is only ever written by a catalogue
   * fetch, so it survives until the next one says otherwise.
   */
  catalogueError: string | null;
  /** When the historical archive last answered — the perp path from a US host. */
  archiveOkAt: string | null;
  /**
   * Where the perp book came from last time: the futures API, the archive
   * bucket's folder listing when the API refused, or nowhere.
   */
  futuresSource: "fapi" | "listing" | "none";
  /** The bucket listing's own record: names fetched, census run, errors. */
  listing: ListingStatus;
  /** Hosts rate-banning this server's IP right now, and until when (server/binance-ban.ts). */
  rateBans: { host: string; until: string; why: string }[];
}
const status: Omit<FeedStatus, "listing" | "rateBans"> = {
  lastError: null,
  lastTriedAt: null,
  lastOkAt: null,
  books: { futures: 0, spot: 0 },
  catalogueError: null,
  archiveOkAt: null,
  futuresSource: "none",
};
export const feedStatus = (): FeedStatus => ({ ...status, listing: listingStatus(), rateBans: rateBans() });

/** Perp symbols the last catalogue fetch took from the bucket listing. */
let listed: string[] = [];
export const lastListed = (): string[] => listed.slice();

/**
 * Hosts that answered 451, and when.
 *
 * A geo-block does not lift between one request and the next, and asking
 * three futures hosts in turn before every archive read was costing every
 * chart a round of refusals it could have predicted. So a 451 is remembered
 * per host and book for a few hours, and the archive is asked straight away.
 * Remembered per BOOK as well as host because a test stub serves both books
 * from one host, and so, one day, might a mirror.
 *
 * `forgetRefusals` is for the status endpoint's ?refresh=1 — the moment
 * somebody has changed something and wants the question asked again.
 */
const PERP_TICKER_TTL_MS = 10_000;
let perpTickers: { at: number; prices: Record<string, number> } | null = null;

const REFUSAL_TTL_MS = 6 * 60 * 60 * 1000;
const refusals = new Map<string, { at: number; error: string }>();
const bookOf = (path: string) => (path.startsWith("/fapi") ? "/fapi" : "/api");
export function forgetRefusals(): void {
  refusals.clear();
  forgetRateBans();
  // The held ticker book too: "ask again" has to mean everything, or a
  // refresh pressed because prices looked wrong would hand back the same
  // wrong prices.
  perpTickers = null;
}

/**
 * Try each host in turn. What gets reported is the first failure that says something: the spare futures hosts
 * answer some reads with an empty body and a geo-block says nothing about the question, and either would hide
 * what another host said. With nothing better, the first failure stands. When the one reported is a connection
 * that dropped, that host is asked once more at the end; an answer, a ban or a timeout is not repeated.
 */
async function getAny(hosts: string[], path: string): Promise<any> {
  let failed: { host: string; err: any; vague: boolean } | null = null;
  const note = (host: string, err: any) => {
    const vague = /HTTP 451\b|unreadable reply/.test(String(err?.message ?? err));
    if (!failed || (failed.vague && !vague)) failed = { host, err, vague };
  };
  const ask = async (host: string) => {
    const out = await get(host, path);
    status.lastOkAt = new Date().toISOString();
    status.lastError = null;
    refusals.delete(host + bookOf(path));
    return out;
  };
  for (const host of hosts) {
    const key = host + bookOf(path);
    const held = refusals.get(key);
    if (held && Date.now() - held.at < REFUSAL_TTL_MS) {
      note(host, new Error(held.error));
      continue;
    }
    try {
      return await ask(host);
    } catch (err: any) {
      note(host, err);
      const msg = String(err?.message ?? err);
      if (/HTTP 451\b/.test(msg)) {
        refusals.set(key, { at: Date.now(), error: `${msg} (remembered; not asked again for a few hours)` });
      }
    }
  }
  const told = failed as { host: string; err: any } | null;
  if (!told) throw new Error("no hosts configured");
  // A TypeError is what undici throws when no answer came at all, a connect timeout included.
  if (told.err instanceof TypeError && (told.err as any).cause?.code !== "UND_ERR_CONNECT_TIMEOUT") return ask(told.host);
  throw told.err;
}
const klinePath = (m: Market) => (m === "futures" ? "/fapi/v1/klines" : "/api/v3/klines");

/**
 * A plain public read of Binance's spot book, the main host first and the
 * market-data mirror after it — the mirror answers where the main host
 * geo-blocks, which is what lets the screener read spot taker flow from
 * the server itself, with no relay.
 */
export const spotGet = (path: string): Promise<any> => getAny(SPOT_HOSTS, path);


async function get(base: string, path: string, timeoutMs = 12_000): Promise<any> {
  const host = new URL(base).hostname;
  // A host that has banned this IP is not asked: asking extends the ban.
  assertNotBanned(host);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = metered(kindOf("binance", base + path.split("?")[0]), await undiciFetch(`${base}${path}`, {
      signal: ctl.signal,
      dispatcher: egressFor(base),
      headers: { accept: "application/json" },
    }));
    if (!res.ok) {
      // The status and the host both matter: 451 from api.binance.com is a
      // geo-block, and saying which host said it is the difference between a
      // diagnosis and a shrug. A 429 or 418 is remembered until the end the
      // venue names, so the next request waits instead of making it longer.
      let said = "";
      // A 400 says what was wrong with the question ("Invalid symbol."), which the status alone does not.
      if (res.status === 400 || res.status === 429 || res.status === 418) {
        try {
          const j: any = await res.json();
          said = j?.msg ? ` — ${String(j.msg)}` : "";
        } catch {
          /* no body worth reading */
        }
        // Only a 429 or a 418 is held against the host.
        noteRateLimit(host, res.status, said, Number(res.headers.get("retry-after")) || null);
      }
      throw new Error(`${host} → HTTP ${res.status} on ${path.split("?")[0]}${said}`);
    }
    /*
     * A 200 whose body is not JSON.
     *
     * res.json() throws "Unexpected end of JSON input" for an empty body, and
     * that string went all the way to the chart card as the explanation for
     * why there was no chart — a sentence about a parser, printed to somebody
     * asking about a market. The status errors above go to the trouble of
     * naming the host; losing it here is the difference between a diagnosis
     * and a shrug.
     */
    try {
      return await res.json();
    } catch (err: any) {
      const why = String(err?.message ?? err);
      throw new Error(`${new URL(base).hostname} → unreadable reply on ${path.split("?")[0]} (${why})`);
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Every pair Binance lists, from BOTH books, tagged with which one.
 *
 * Futures first in the returned list and preferred by the matcher. Only
 * PERPETUAL contracts are taken: the quarterlies (BTCUSDT_240329) are a
 * different instrument with a different price, and their names would collide
 * with nothing useful.
 *
 * If either book fails the other still counts — half a catalogue matches half
 * the trades, which beats matching none.
 */
export async function fetchCatalogue(): Promise<BinanceSymbol[]> {
  status.lastTriedAt = new Date().toISOString();
  const [futures, spot] = await Promise.allSettled([
    getAny(FUTURES_HOSTS, "/fapi/v1/exchangeInfo"),
    // Without the permission lists, most of a 17 MB answer nothing here reads; parsing it whole once a day nearly filled the host's memory.
    getAny(SPOT_HOSTS, "/api/v3/exchangeInfo?showPermissionSets=false"),
  ]);

  const out: BinanceSymbol[] = [];
  listed = [];
  status.futuresSource = "none";
  if (futures.status === "fulfilled") {
    for (const s of futures.value?.symbols ?? []) {
      // Quarterlies and anything not a straight perp are skipped.
      if (s?.contractType && s.contractType !== "PERPETUAL") continue;
      out.push({
        symbol: String(s.symbol),
        baseAsset: String(s.baseAsset),
        quoteAsset: String(s.quoteAsset),
        status: String(s.status),
        market: "futures",
      });
    }
    status.futuresSource = "fapi";
  } else {
    /*
     * The API refused the perp book — 451 from a US host, every time. The
     * archive bucket lists the same perps and refuses nobody, so the names
     * come from there instead, provisionally TRADING until the liveness
     * census (the caller runs it, in the background) says otherwise. A
     * listing that fails too leaves the book empty, which is what it was.
     */
    try {
      const rows = await fetchListedPerps();
      out.push(...rows);
      listed = rows.map((r) => r.symbol);
      status.futuresSource = "listing";
    } catch {
      // listingStatus() carries the reason; the books count says the rest.
    }
  }
  if (spot.status === "fulfilled") {
    for (const s of spot.value?.symbols ?? []) {
      out.push({
        symbol: String(s.symbol),
        baseAsset: String(s.baseAsset),
        quoteAsset: String(s.quoteAsset),
        status: String(s.status),
        market: "spot",
      });
    }
  }
  status.books = {
    futures: out.filter((s) => s.market === "futures").length,
    spot: out.filter((s) => s.market === "spot").length,
  };

  /*
   * A book that refused is recorded even when the other one answered.
   *
   * getAny clears lastError on any success, so without this a spot fetch that
   * lands a second after the futures fetch refuses erases the only evidence
   * that the perps are gone. Written after both have settled, so it is the
   * whole truth about this attempt rather than whichever finished last.
   */
  const why = [
    ["futures", futures] as const,
    ["spot", spot] as const,
  ]
    .filter(([, r]) => r.status === "rejected")
    .map(([book, r]) => `${book}: ${String((r as PromiseRejectedResult).reason?.message ?? (r as PromiseRejectedResult).reason)}`)
    .join(" · ");
  status.catalogueError = why || null;
  if (why) status.lastError = why;

  if (out.length === 0) {
    status.lastError = why || "Neither Binance book returned any symbols";
    throw new Error(status.lastError);
  }
  return out;
}

export type Interval = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";
/** How wide one bar is, per timeframe. */
export const BAR_MS: Record<Interval, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

/**
 * Candles for a window, following Binance's pagination to the end of it.
 *
 * One request caps at 1000 bars, and a swing left parked for a month is more
 * hourly bars than that. Stopping at the cap would silently scan only the
 * first stretch of the window and report "pending" for a trade whose target
 * was hit in week three — a wrong answer produced by an unexamined limit,
 * which is the kind this module is least allowed to produce.
 */
export interface CandleRead {
  candles: Candle[];
  /**
   * The last instant the data actually reaches.
   *
   * The live API answers up to the moment you ask, so this is the end of the
   * window. The archive answers up to the last file that exists, which is
   * yesterday at best — and a caller writing down a maximum excursion needs to
   * know the difference between "price never went further" and "the files
   * stopped there".
   */
  coveredTo: number;
  source: "api" | "archive";
}

/**
 * Candles, from the live API if it will answer and the archive if it will not.
 *
 * The fallback is what makes perpetuals readable at all from a US host: the
 * API refuses with a 451 and has no mirror, while data.binance.vision serves
 * the same bars as files from an unrestricted domain. It is a day behind, so
 * this returns what exists and says how far it got rather than pretending.
 */
export async function readCandles(
  pair: { symbol: string; market: Market },
  interval: Interval,
  startMs: number,
  endMs: number,
  maxBars = 5000,
  /** See binance-archive's prefix rule — the chart may begin late, the
      settler may not. */
  allowLateStart = false,
): Promise<CandleRead> {
  try {
    const candles = await liveCandles(pair, interval, startMs, endMs, maxBars);
    /*
     * The API answers up to the moment it is asked — unless the bar cap cut
     * the read short, in which case claiming the whole window would hand a
     * caller a maximum excursion measured over a stretch it never saw. The
     * intervals are chosen so this does not happen; saying so honestly costs
     * one comparison and removes the trap if that ever stops being true.
     */
    const truncated = candles.length >= maxBars;
    const last = candles.length ? candles[candles.length - 1].t : startMs;
    return { candles, coveredTo: truncated ? last : endMs, source: "api" };
  } catch (err) {
    const read = await archiveCandles(pair, interval, startMs, endMs, allowLateStart);
    if (read.candles.length === 0) {
      // Nothing from either place. The API's own words are the more useful
      // ones — "451 from fapi.binance.com" is a diagnosis, "no file for
      // today" is a consequence.
      status.lastError = String((err as any)?.message ?? err);
      throw err;
    }
    status.archiveOkAt = new Date().toISOString();
    return { candles: read.candles, coveredTo: read.coveredTo, source: "archive" };
  }
}

/** Just the bars, for callers that do not care where they came from. */
export async function fetchCandles(
  pair: { symbol: string; market: Market },
  interval: Interval,
  startMs: number,
  endMs: number,
  maxBars = 5000,
): Promise<Candle[]> {
  return (await readCandles(pair, interval, startMs, endMs, maxBars)).candles;
}

async function liveCandles(
  pair: { symbol: string; market: Market },
  interval: Interval,
  startMs: number,
  endMs: number,
  maxBars: number,
): Promise<Candle[]> {
  const out: Candle[] = [];
  let cursor = startMs;
  while (cursor < endMs && out.length < maxBars) {
    const page: any[] = await getAny(
      hostsFor(pair.market),
      `${klinePath(pair.market)}?symbol=${encodeURIComponent(pair.symbol)}&interval=${interval}` +
        `&startTime=${Math.floor(cursor)}&endTime=${Math.floor(endMs)}&limit=1000`,
    );
    if (!Array.isArray(page) || page.length === 0) break;
    for (const k of page) {
      out.push({ t: Number(k[0]), o: Number(k[1]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]), v: Number(k[5]), ...(k.length > 9 && Number.isFinite(Number(k[9])) ? { tb: Number(k[9]) } : {}) });
    }
    const last = Number(page[page.length - 1][0]);
    // A page that cannot advance the cursor would loop forever.
    if (!isFinite(last) || last < cursor) break;
    cursor = last + 1;
    if (page.length < 1000) break;
  }
  return out;
}

/**
 * How coarse a bar to scan a window with.
 *
 * Coarser bars mean fewer requests and more ambiguity — the wider the bar, the
 * likelier it swallows both levels and the verdict comes back unusable. So:
 * fine enough that a typical window resolves cleanly, coarse enough that a
 * month-old trade is a handful of requests rather than forty.
 */
export function intervalFor(spanMs: number): Interval {
  const hours = spanMs / 3_600_000;
  if (hours <= 12) return "1m";
  if (hours <= 72) return "5m";
  if (hours <= 24 * 14) return "1h";
  return "4h";
}

/**
 * The spot mirror's last price for each pair, in one request.
 *
 * For an open trade's "where is it now". The perp's own price lives on the
 * futures API, which refuses a US host, and this is the book that answers
 * from anywhere — within basis of the perp, and labelled spot wherever it
 * is shown, because within basis is not the same as the price the position
 * is marked at.
 */
/**
 * Last traded price for perpetuals, from the futures book.
 *
 * The book a perp trade was actually resting in. Marks used to come from spot
 * for every Binance trade, which is close and wrong in the way this journal
 * least tolerates — and, for a coin listed as a perp and not as a spot pair,
 * simply absent: the trade showed no live P&L at all while its own book was
 * quoting it happily.
 */
/**
 * Held briefly, because this path returns the WHOLE futures book.
 *
 * fapi takes no symbols[] filter here, so every request is a few hundred
 * kilobytes of every pair Binance runs — and marks are asked for once a
 * minute by every open tab. Ten seconds of reuse turns a room full of tabs
 * into one request without ever showing a price old enough to matter for a
 * figure that is already labelled as a live snapshot.
 */
export async function fetchPerpPrices(symbols: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (symbols.length === 0) return out;

  let all = perpTickers && Date.now() - perpTickers.at < PERP_TICKER_TTL_MS ? perpTickers.prices : null;
  if (!all) {
    const rows: any = await getAny(FUTURES_HOSTS, "/fapi/v1/ticker/price");
    all = {};
    for (const r of Array.isArray(rows) ? rows : []) {
      const p = Number(r?.price);
      if (typeof r?.symbol === "string" && Number.isFinite(p) && p > 0) all[r.symbol] = p;
    }
    // Only a real book is worth holding; an empty answer must not be cached
    // as if the venue had said there are no perps.
    if (Object.keys(all).length > 0) perpTickers = { at: Date.now(), prices: all };
  }
  for (const sym of symbols) if (all[sym]) out[sym] = all[sym];
  return out;
}

/** One perpetual's last price, asked for by name: a few bytes rather than the whole book. */
export async function fetchPerpPrice(symbol: string): Promise<number | null> {
  const p = Number((await getAny(FUTURES_HOSTS, `/fapi/v1/ticker/price?symbol=${encodeURIComponent(symbol)}`))?.price);
  return Number.isFinite(p) && p > 0 ? p : null;
}

export async function fetchSpotPrices(symbols: string[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  if (symbols.length === 0) return out;
  const q = encodeURIComponent(JSON.stringify(symbols));
  const rows: any = await getAny(SPOT_HOSTS, `/api/v3/ticker/price?symbols=${q}`);
  for (const r of Array.isArray(rows) ? rows : []) {
    const p = Number(r?.price);
    if (typeof r?.symbol === "string" && Number.isFinite(p) && p > 0) out[r.symbol] = p;
  }
  return out;
}
