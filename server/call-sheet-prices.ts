/**
 * The Call Sheet's prices, fetched by the server.
 *
 * When the Call Sheet was a page of its own it read prices only while it
 * was open, through connectors a page here does not have. The server reads
 * them instead: every ten minutes, a quarter hour a bar, for every symbol
 * with a level or an open coach trade, kept as the candle documents the
 * page and the level scoring already read. Where each symbol comes from is
 * decided in shared/call-sheet.ts.
 */
import { callSheetGen, callSheetStore, hyperliquid as universe } from "./storage";
import { fetchAllMids, hlInfo, readHlCandles } from "./hyperliquid";
import { readCandlesAt } from "./candles";
import { notifyAll } from "./events";
import { buildCandleDoc, liveCoin, priceSources, sourceName, wantedSymbols, type Bar, type CandleDoc, type PriceSource, type SymbolRegistry } from "@shared/call-sheet";
import { metered } from "./meter";
import { Turn } from "./read-turn";

const YAHOO_BASE = () => (process.env.YAHOO_BASE || "https://query1.finance.yahoo.com").replace(/\/+$/, "");
const EVERY_MS = () => Math.max(2, Number(process.env.CALL_SHEET_PRICES_MIN) || 10) * 60_000;
export const callSheetPricesEnabled = () => process.env.CALL_SHEET_PRICES !== "off";

type Tf = "5m" | "15m" | "1h" | "1d";
const TF_S: Record<Tf, number> = { "5m": 300, "15m": 900, "1h": 3600, "1d": 86400 };
/** How far back a first read goes, by timeframe. */
const BACK_MS: Record<Tf, number> = { "5m": 3 * 86400_000, "15m": 10 * 86400_000, "1h": 30 * 86400_000, "1d": 365 * 86400_000 };
const YAHOO_ASK: Record<Tf, [string, string]> = { "5m": ["5m", "5d"], "15m": ["15m", "10d"], "1h": ["60m", "1mo"], "1d": ["1d", "1y"] };

const parse = <T>(raw: string | undefined | null): T | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

/**
 * Hyperliquid's own perps, by name: asked once an hour, since a listing is rare. An older list stands while the next
 * is on its way, and a server that just started takes the one the database keeps for the symbol picker.
 */
let hlCoins: { at: number; names: Set<string> } = { at: 0, names: new Set() };
let hlFailAt = 0;
/** The one read of the list on its way, and its place in the venue's queue. */
let hlAsking: { run: Promise<void>; turn: Turn } | null = null;
/**
 * `turn`: the place in the venue's queue of a read that has to wait for the list, because there is none yet. Every
 * price read here would, so it is asked once for all of them, where the most urgent would. With a list at hand nobody
 * waits, and the next one is asked behind everything: waiting for it held the page's live prices for minutes.
 */
async function hyperliquidCoins(now: number, turn: Turn): Promise<Set<string>> {
  if ((now - hlCoins.at < 3600_000 && hlCoins.names.size) || now - hlFailAt < 60_000) return hlCoins.names;
  if (!hlCoins.names.size) {
    const kept = await universe.list().catch(() => []);
    // Its age is not known here: taken as old, so the venue is asked now. A list that came meanwhile is newer.
    if (!hlCoins.names.size) hlCoins = { at: 0, names: new Set(kept.filter((c) => !c.dex && !c.delisted).map((c) => c.name.toUpperCase())) };
  }
  const have = hlCoins.names.size > 0;
  if (hlAsking) {
    if (!have) hlAsking.turn.join(turn);
  } else {
    // A turn of its own: whoever joins moves this read up, not the caller's other reads.
    const own = new Turn(have ? "background" : turn.lane);
    const run = hlInfo({ type: "meta" }, 12_000, { lane: own })
      .then((raw) => {
        const meta = raw as { universe?: { name?: string; isDelisted?: boolean }[] } | null;
        const names = new Set((meta?.universe ?? []).filter((u) => u?.name && !u.isDelisted).map((u) => String(u.name).toUpperCase()));
        if (names.size) hlCoins = { at: now, names };
      })
      // The last list stands, and the venue is not asked again for a minute: a live-price poll does not wait on an outage.
      .catch(() => void (hlFailAt = now))
      .finally(() => (hlAsking = null));
    hlAsking = { run, turn: own };
  }
  if (!have) await hlAsking.run;
  return hlCoins.names;
}

/** The Hyperliquid market a symbol is priced from, when it is: whose funding a position in it pays. Asked by the clock's jobs: the list is read behind everything unless they say otherwise. */
export async function hyperliquidCoin(symbol: string, now = Date.now(), turn = new Turn("background")): Promise<string | null> {
  const registry = parse<SymbolRegistry>((await callSheetStore.get("meta", "symbols"))?.body) ?? {};
  return liveCoin(symbol, await hyperliquidCoins(now, turn), registry);
}

async function yahooBars(ticker: string, tf: Tf): Promise<Bar[]> {
  const [interval, range] = YAHOO_ASK[tf];
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const res = metered("yahoo", await fetch(`${YAHOO_BASE()}/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${interval}&range=${range}`, {
      signal: ctl.signal,
      headers: { "User-Agent": "Mozilla/5.0 (compatible; edgeline)", Accept: "application/json" },
    }));
    if (!res.ok) throw new Error(`Yahoo answered ${res.status} for ${ticker}`);
    const j = (await res.json()) as { chart?: { result?: { timestamp?: number[]; indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[] }[] } }[] } };
    const r = j.chart?.result?.[0];
    const q = r?.indicators?.quote?.[0];
    if (!r?.timestamp || !q) return [];
    const out: Bar[] = [];
    r.timestamp.forEach((t, i) => {
      const o = q.open?.[i];
      const c = q.close?.[i];
      if (o == null || c == null) return;
      const bar = { t: t * 1000, o, h: q.high?.[i] ?? Math.max(o, c), l: q.low?.[i] ?? Math.min(o, c), c };
      // The last trade can come as a point of its own inside the candle still forming: on its own it would wipe that candle's high and low.
      const prev = out[out.length - 1];
      const slot = TF_S[tf] * 1000;
      if (prev && Math.floor(prev.t / slot) === Math.floor(bar.t / slot)) Object.assign(prev, { h: Math.max(prev.h, bar.h), l: Math.min(prev.l, bar.l), c: bar.c });
      else out.push(bar);
    });
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function barsFrom(src: PriceSource, tf: Tf, fromMs: number, now: number, turn: Turn): Promise<Bar[]> {
  if (src.venue === "hyperliquid") return (await readHlCandles(src.coin, tf, fromMs, now, 5000, turn)).candles.map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c }));
  if (src.venue === "binance") return (await readCandlesAt({ symbol: src.symbol, market: src.market }, tf, fromMs, now, 5000, true)).candles.map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c }));
  return yahooBars(src.ticker, tf);
}

/** One symbol at one timeframe: the first source that answers with bars. Returns the document saved, or why none was. `since` asks for bars from then on, whatever is kept; `turn` is its place in the venue's queue. */
export async function refreshSymbol(symbol: string, tf: Tf = "15m", now = Date.now(), since?: number, turn = new Turn()): Promise<{ doc: CandleDoc | null; error: string | null }> {
  const registry = parse<SymbolRegistry>((await callSheetStore.get("meta", "symbols"))?.body) ?? {};
  const sources = priceSources(symbol, await hyperliquidCoins(now, turn), registry);
  if (!sources.length) return { doc: null, error: "no price source for this symbol" };
  const id = tf === "15m" ? symbol : `${symbol}@${tf}`;
  const prev = parse<CandleDoc>((await callSheetStore.get("candles", id))?.body);
  let error: string | null = null;
  for (const src of sources) {
    const name = sourceName(src);
    // From where the kept bars end, with an hour's overlap; from the start when there are none, or they are another venue's.
    const kept = prev && prev.src === name && prev.t?.length ? prev.t[prev.t.length - 1] * 1000 - 3600_000 : 0;
    const from = since ?? Math.max(now - BACK_MS[tf], kept);
    try {
      const bars = await barsFrom(src, tf, from, now, turn);
      const doc = buildCandleDoc(symbol, bars, name, prev, Math.floor(now / 1000), TF_S[tf]);
      if (!doc) continue;
      await callSheetStore.set("candles", id, JSON.stringify(doc), new Date(now).toISOString());
      return { doc, error: null };
    } catch (err: any) {
      error = String(err?.message ?? err).slice(0, 200);
    }
  }
  return { doc: null, error: error ?? "no source answered with bars" };
}

/**
 * One symbol's candles as they are kept, read again when they have gone stale: a few minutes for the short bars,
 * an hour for the daily. The kept ones stand when the source does not answer.
 */
export async function keptCandles(symbol: string, tf: Tf, now = Date.now()): Promise<{ doc: CandleDoc | null; error: string | null }> {
  const id = tf === "15m" ? symbol : `${symbol}@${tf}`;
  const doc = parse<CandleDoc>((await callSheetStore.get("candles", id))?.body);
  const maxAge = tf === "1d" ? 3600 : tf === "1h" ? 900 : 300;
  if (doc && now / 1000 - (doc.fetchedAt ?? 0) < maxAge) return { doc, error: null };
  const r = await refreshSymbol(symbol, tf, now).catch((err) => ({ doc: null, error: String(err?.message ?? err).slice(0, 200) }));
  return { doc: r.doc ?? doc, error: r.doc ? null : r.error };
}

/**
 * One symbol's candles for a Call Sheet chart. A chart asks for the quarter hours only when the page has none for
 * its symbol, and on opening that is every chart at once: the page's own candles, these same documents, are still
 * on their way. So the quarter hours the price run keeps are the answer as they are, with bars in them and no older
 * than two runs; the venue is asked when there are none, when they have gone old, and for every other timeframe.
 */
export async function pageCandles(symbol: string, tf: Tf, now = Date.now()): Promise<{ doc: CandleDoc | null; error: string | null }> {
  if (tf === "15m" && callSheetPricesEnabled()) {
    const doc = parse<CandleDoc>((await callSheetStore.get("candles", symbol))?.body);
    if (doc?.t?.length && now / 1000 - (doc.fetchedAt ?? 0) < (2 * EVERY_MS()) / 1000) return { doc, error: null };
  }
  return keptCandles(symbol, tf, now);
}

let running: { run: Promise<{ done: number; failed: string[] }>; turn: Turn } | null = null;
/** The symbols worth pricing, worked out again only when a document, the day or the kept candles changed. */
let wanted: { key: string; symbols: string[] } | null = null;
let lastRun = 0;
export let lastPriceRun: { at: string; done: number; failed: string[] } | null = null;

/** Every wanted symbol, one after another: a few dozen small requests, gentle on each venue. Someone who asks while the clock's run is on moves it up. */
export function refreshCallSheetPrices(now = Date.now(), turn = new Turn()): Promise<{ done: number; failed: string[] }> {
  if (running) {
    running.turn.join(turn);
    // The venue's coin list too, when the run waits for the first one.
    hlAsking?.turn.join(turn);
    return running.run;
  }
  // However busy the charts are, a run is over before the next is due: what is left after a while waits with what is
  // read beside the chart on screen, letting that go first (`yields`), and late in its time it takes its turn like
  // the rest, never ahead of the chart itself.
  const hurry = ([[0.3, "beside"], [0.7, "late"]] as const).map(([part, lane]) => setTimeout(() => turn.join(new Turn(lane, undefined, lane !== "late")), EVERY_MS() * part));
  const run = (async () => {
    const kept = (await callSheetStore.ids("candles")).map((d) => d.id);
    const today = new Date(now).toISOString().slice(0, 10);
    const key = `${callSheetGen.docs}|${today}|${kept.length}`;
    if (wanted?.key !== key) {
      const calls = (await callSheetStore.list("calls")).map((d) => parse<{ date?: string; items?: any[] }>(d.body) ?? {});
      const trades = (await callSheetStore.list("trades")).map((d) => parse<{ status?: string; instrument?: string }>(d.body) ?? {});
      wanted = { key, symbols: wantedSymbols(calls, trades, kept, today) };
    }
    const symbols = wanted.symbols;
    let done = 0;
    const failed: string[] = [];
    for (const k of symbols) {
      const r = await refreshSymbol(k, "15m", now, undefined, turn).catch((err) => ({ doc: null, error: String(err?.message ?? err) }));
      if (r.doc) done++;
      else failed.push(k);
    }
    lastRun = now;
    lastPriceRun = { at: new Date(now).toISOString(), done, failed };
    if (done) notifyAll("callsheetprices");
    return { done, failed };
  })().finally(() => {
    hurry.forEach(clearTimeout);
    running = null;
  });
  running = { run, turn };
  return run;
}

/** The clock's tick: a run when the last one is ten minutes old and there is anything to price. */
export async function callSheetPricesTick(now = Date.now()): Promise<boolean> {
  if (!callSheetPricesEnabled() || running || now - lastRun < EVERY_MS()) return false;
  // Nothing imported yet: nothing to price, and no reason to ask again for a while.
  const counts = await callSheetStore.count();
  if (!counts.calls && !counts.trades) return void (lastRun = now), false;
  // Nobody is waiting for it: a chart just opened goes first, and so do the timeframes read beside it.
  void refreshCallSheetPrices(now, new Turn("ahead", undefined, true)).catch((err) => console.error(`[call-sheet] ${String(err?.message ?? err)}`));
  return true;
}

/* ------------------------------- live prices ------------------------------- */

const LIVE_MS = 10_000;
/** The venue's mid prices by book ("" is its own), each kept ten seconds and shared by everyone asking. */
const mids = new Map<string, { at: number; run: Promise<Record<string, number>> }>();
const midsOf = (dex: string, now: number): Promise<Record<string, number>> => {
  const have = mids.get(dex);
  if (have && now - have.at < LIVE_MS) return have.run;
  const run = fetchAllMids(dex || undefined).catch(() => ({}) as Record<string, number>);
  mids.set(dex, { at: now, run });
  return run;
};

/**
 * The price now of every symbol whose candles come from Hyperliquid: one read of the venue's mid prices (two
 * with the builder book the stocks and metals are on). Symbols priced elsewhere are left out and keep the
 * price run's pace.
 */
export async function livePrices(symbols: string[], now = Date.now()): Promise<{ at: number; last: Record<string, number> }> {
  if (!callSheetPricesEnabled()) return { at: now, last: {} };
  const registry = parse<SymbolRegistry>((await callSheetStore.get("meta", "symbols").catch(() => null))?.body) ?? {};
  // Without the tries again a refusal gets in the other lanes: a poll every few seconds does not wait on an outage.
  const coins = await hyperliquidCoins(now, new Turn("background"));
  const last: Record<string, number> = {};
  await Promise.all(
    symbols.map(async (k) => {
      const coin = liveCoin(k, coins, registry);
      if (!coin) return;
      const book = await midsOf(coin.includes(":") ? coin.split(":")[0] : "", now);
      const px = book[coin] ?? book[coin.toUpperCase()];
      if (px > 0) last[k] = px;
    }),
  );
  return { at: now, last };
}

/** Order tickets already name the execution market. Never substitute a chart alias. */
export async function orderMids(coins: string[], now = Date.now()) {
  const last: Record<string, number> = {};
  if (callSheetPricesEnabled()) {
    await Promise.all(coins.map(async coin => {
      if (!/^(?:xyz:)?[A-Za-z0-9]{1,20}$/.test(coin)) return;
      const book = await midsOf(coin.startsWith("xyz:") ? "xyz" : "", now);
      const px = book[coin] ?? book[coin.replace(/^xyz:/, "")];
      if (Number.isFinite(px) && px > 0) last[coin] = px;
    }));
  }
  return { at: now, last };
}
