/**
 * The terminal's reads and writes, as hooks. Every write goes through
 * /api/terminal, which does not exist for anyone not on its list.
 */
import type { GateRecord } from "@shared/gate";
import { aliasOf, resolveHlName } from "@shared/symbol-aliases";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { replaceEqualDeep, useMutation, useMutationState, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "./queryClient";
import { invalidateTrades, type CandlesAnswer } from "./data";
import { foldBars, foldWithLive, withLiveBars } from "./timeframes";
import { chartMoving } from "./after-move";
import { hlCandles } from "./hl-stream";
import { keepStream } from "./live-stream";
import type { SymbolRules, TerminalPlan, TerminalRef } from "@shared/terminal";
import type { TradeWithTags } from "@shared/schema";
import { HL_TRADFI } from "@shared/call-sheet";
import { rewardToRisk } from "@shared/missed";
import type { EntryContext } from "@shared/entry-context";

export interface TerminalAccount {
  name: string;
  env: "live" | "testnet";
  keyHint: string;
  host: string;
  hedgeMode?: boolean;
  /** False is the one to shout about: a live key that works from any IP. */
  ipLocked?: boolean | null;
  balance?: { asset: string; balance: number; available: number } | null;
  error?: string;
}

export interface TerminalStatus {
  enabled: boolean;
  maxNotional: number | null;
  accounts: TerminalAccount[];
}

export interface VenuePosition {
  symbol: string;
  positionSide: "LONG" | "SHORT" | "BOTH";
  amt: number;
  entryPrice: number;
  markPrice: number;
  unrealized: number;
  leverage: number;
  liquidationPrice: number | null;
}

export interface VenueOrder {
  symbol: string;
  orderId: number;
  clientOrderId: string;
  side: "BUY" | "SELL";
  positionSide: "LONG" | "SHORT" | "BOTH";
  type: string;
  status: string;
  price: number | null;
  stopPrice: number | null;
  origQty: number;
  executedQty: number;
  closePosition: boolean;
  reduceOnly: boolean;
  time: number;
}

export interface Book {
  positions: VenuePosition[];
  orders: VenueOrder[];
  balance: { asset: string; balance: number; available: number }[];
}

export type Candle = { t: number; o: number; h: number; l: number; c: number; v?: number; tb?: number };

export function useTerminalStatus(enabled: boolean) {
  return useQuery<TerminalStatus>({ queryKey: ["/api/terminal/status"], enabled, refetchInterval: 30_000 });
}

export function useTerminalSymbols(account: string | null) {
  return useQuery<SymbolRules[]>({
    queryKey: [`/api/terminal/symbols?account=${encodeURIComponent(account ?? "")}`],
    enabled: !!account,
    staleTime: 60 * 60 * 1000,
  });
}

/**
 * How often the Terminal reads its trades back: every 5 s while the page has the focus (he is looking at it),
 * every 15 s while it is visible but another window has it. A hidden tab does not poll at all; on coming back
 * it reads at once.
 */
const LOOKING = { refetchInterval: () => (typeof document !== "undefined" && document.hasFocus() ? 5_000 : 15_000), refetchOnWindowFocus: "always" as const };

export function useTerminalBook(account: string | null) {
  return useQuery<Book>({
    queryKey: [`/api/terminal/book?account=${encodeURIComponent(account ?? "")}`],
    enabled: !!account,
    ...LOOKING,
  });
}

/** Where a chart's bars come from: Binance's futures, which the terminal trades, or Hyperliquid's, chart only. */
export type Feed = "binance" | "hyperliquid" | "sheet";
const feedQ = (feed: Feed) => (feed === "binance" ? "" : `&venue=${feed}`);

/** Hyperliquid's markets by the venue's names ("BTC", "kPEPE", "xyz:GOLD"). */
export function useHlSymbols(enabled: boolean) {
  return useQuery<string[]>({ queryKey: ["/api/terminal/hl-symbols"], enabled, staleTime: 60 * 60 * 1000, retry: false });
}

/** The index futures the coaches quote: charted from the Call Sheet's delayed source. */
export const SHEET_FUTURES = ["ES", "NQ", "YM"];
/** False on the shared chart page, which has no server to read that source: there those names are asked of the exchanges like any other. */
export const sources = { futures: true };
/**
 * Where a Call Sheet market's bars are read from, and under which name: the index futures from the sheet's own
 * source, what Hyperliquid lists from there, the rest from Binance. Null until Hyperliquid's list is in, so a
 * coin is not asked of Binance by mistake.
 */
export function sheetFeed(sym: string, hlNames: string[] | undefined, hlPending: boolean): { feed: Feed; symbol: string } | null {
  if (sources.futures && SHEET_FUTURES.includes(sym)) return { feed: "sheet", symbol: sym };
  const names = hlNames ?? [];
  // Its own name on the main book, else on a builder book ("xyz:ANT"), the xyz book first; a name ("Anthropic") as its ticker.
  const hl = HL_TRADFI[sym] ?? HL_TRADFI[aliasOf(sym)] ?? resolveHlName(sym, names);
  if (hl) return { feed: "hyperliquid", symbol: hl };
  return hlPending ? null : { feed: "binance", symbol: `${sym}USDT` };
}
/** The key a chart's bars are cached under: every chart of a market and timeframe reads the same entry. */
export const candlesKey = (symbol: string | null, interval: string, feed: Feed) => [`/api/terminal/candles?symbol=${encodeURIComponent(symbol ?? "")}&interval=${interval}${feedQ(feed)}`];

/**
 * `every`: how often the bars are read again. Once a minute by default: the forming bar comes from the venue's
 * stream in between, and the delayed futures source moves only every quarter hour.
 */
export function useTerminalCandles(symbol: string | null, interval: string, feed: Feed = "binance", every = 60_000, keep: "always" | "market" = "market", staleTime = Infinity) {
  const query = candlesQuery(symbol, interval, feed);
  const market = marketPart(query.queryKey[0]);
  return useQuery<{ pair: string; interval: string; candles: Candle[] }>({
    // Let go when the last part of the page showing it goes: a market walked past is not read to the end.
    ...query,
    staleTime,
    enabled: !!symbol,
    ...drawn,
    refetchInterval: (q) => (q.state.status === "error" && !q.state.data ? Math.min(every, 10_000) : every),
    // The bars shown before stay up until the new ones are in (no blank chart between two timeframes). Across two
    // markets only the main chart keeps them ("always": it knows they are held, see useLiveKlines' `held`); a
    // reading made from bars (ATR, daily levels, the 4h structure, Market Read) never gets another market's.
    placeholderData: (prev: unknown, prevQuery: { queryKey: readonly unknown[] } | undefined) => (keep === "always" || marketPart(String(prevQuery?.queryKey?.[0] ?? "")) === market ? (prev as any) : undefined),
  });
}
/** How bars a chart draws are read, whoever asks for them. */
export const drawn = {
  // One answer refused (the exchange asks for a pause, a dropped connection) must not take the chart away: asked
  // again at once, and soon after that. A market that is not there is not asked for again.
  retry: (n: number, e: Error) => n < 3 && !/^4(?!08|29)\d\d\b/.test(e.message),
  retryDelay: (n: number) => 700 * 2 ** n,
  structuralSharing: (was: unknown, now: unknown) => (emptyAfter(was, now) ? was : replaceEqualDeep(was, now)),
};
/** An answer without a bar for a market that had them: the feed had nothing to say, the market did not lose its history. */
export const emptyAfter = (was: unknown, now: unknown): boolean => !(now as any)?.candles?.length && !!(was as any)?.candles?.length;

/*
 * The charts on screen, by the key their bars are cached under. The venue answers only so much a minute, so each read says
 * what it is for and the server takes them in that order: the chart on screen, what is read beside it (the market's other
 * timeframes, its history), and last the markets nobody has opened.
 */
const onScreen = new Map<string, number>();
/** The markets drawn as a line over a chart (Compare), the same way: on screen, but not the chart itself. */
const compared = new Map<string, number>();
type ReadFor = "chart" | "beside" | "ahead";
const readFor = (url: string): ReadFor => {
  if (onScreen.has(url)) return "chart";
  const market = marketPart(url);
  return [...Array.from(onScreen.keys()), ...Array.from(compared.keys())].some((k) => marketPart(k) === market) ? "beside" : "ahead";
};
/** The reads not answered yet, and what each was asked for. */
const asking = new Map<string, ReadFor>();
/** The timeframes last read beside a chart: their forming bar may be up to an hour behind (server/bar-store.ts). */
const readBeside = new Set<string>();
async function readCandles(url: string, signal?: AbortSignal) {
  const why = readFor(url);
  asking.set(url, why);
  try {
    const res = await apiRequest("GET", url, undefined, { signal, headers: { "X-Read-For": why } });
    asking.delete(url);
    if (why === "beside" && !url.includes("&before=")) readBeside.add(url);
    else readBeside.delete(url);
    return await res.json();
  } finally {
    asking.delete(url);
  }
}
/** A chart's bars as a query, for whoever reads them ahead of a chart. */
export const candlesQuery = (symbol: string | null, interval: string, feed: Feed) => {
  const queryKey = candlesKey(symbol, interval, feed);
  return { queryKey, queryFn: ({ signal }: { signal?: AbortSignal }) => readCandles(queryKey[0], signal) };
};
export function useOnScreen(symbol: string | null, interval: string, feed: Feed, as: "chart" | "beside" = "chart"): void {
  // A layout effect, so it is known before any part of the page sends its read (those go out in effects).
  useLayoutEffect(() => (symbol ? putOnScreen(symbol, interval, feed, as) : undefined), [symbol, interval, feed, as]);
}
/** A chart, or a line `beside` one, is on screen until the function returned is called. */
export function putOnScreen(symbol: string, interval: string, feed: Feed, as: "chart" | "beside" = "chart"): () => void {
  const url = candlesKey(symbol, interval, feed)[0];
  const shown = as === "chart" ? onScreen : compared;
  shown.set(url, (shown.get(url) ?? 0) + 1);
  // This market's reads already on their way for less: asked again for what they are now, which moves the server's one read of each up.
  if (feed === "hyperliquid")
    asking.forEach((why, at) => {
      if (marketPart(at) !== marketPart(url) || at.includes("&before=") || why === "chart" || why === readFor(at)) return;
      // `staleTime`: also when older bars are held, or the refresh let go here would be lost.
      void queryClient.cancelQueries({ queryKey: [at], exact: true }).then(() => queryClient.prefetchQuery({ ...drawn, queryKey: [at], queryFn: ({ signal }) => readCandles(at, signal), staleTime: 0 }));
    });
  // Now the chart itself: drawn from those bars at once, and read again as a chart is.
  if (as === "chart" && !asking.has(url) && readBeside.has(url)) void queryClient.prefetchQuery({ ...drawn, ...candlesQuery(symbol, interval, feed), staleTime: 0 });
  return () => {
    const n = (shown.get(url) ?? 1) - 1;
    if (n > 0) shown.set(url, n);
    else shown.delete(url);
  };
}
/** The market and feed in a candles key, without the timeframe or the page. */
const marketPart = (key: string): string => key.replace(/&(interval|before)=[^&]*/g, "");

export async function fetchTerminalPage(symbol: string, interval: string, before: number, feed: Feed = "binance", signal?: AbortSignal): Promise<{ candles: Candle[] }> {
  return readCandles(`/api/terminal/candles?symbol=${encodeURIComponent(symbol)}&interval=${interval}&before=${before}${feedQ(feed)}`, signal);
}

const refreshBook = () => queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("/api/terminal/book") });
const refreshTerminalTrades = () => queryClient.invalidateQueries({ queryKey: ["/api/terminal/trades"] });
const afterWrite = () => {
  invalidateTrades();
  void refreshTerminalTrades();
  void refreshBook();
};

/** The terminal's own trades, paper ones included: the journal's list leaves those out. */
export function useTerminalTrades(enabled = true) {
  // Only what is on or waiting: the desk shows nothing else, and the closed ones would be sent again every few seconds.
  return useQuery<TradeWithTags[]>({ queryKey: ["/api/terminal/trades"], queryFn: async () => (await apiRequest("GET", "/api/terminal/trades?open=1")).json(), enabled, ...LOOKING });
}

export function useAdoptPosition() {
  return useMutation({
    mutationFn: async (v: { account: string; symbol: string; positionSide: "LONG" | "SHORT" }) =>
      (await apiRequest("POST", "/api/terminal/adopt", v)).json() as Promise<{ trade: TradeWithTags }>,
    onSuccess: afterWrite,
  });
}

export interface SendResult {
  trade: TradeWithTags;
  placed: TerminalRef;
  refused: { which: string; reason: string }[];
  sized: { qty: string; notional: number; riskDollars: number; margin: number };
}

export function useSendPlan() {
  return useMutation({
    mutationFn: async (v: { account: string; plan: TerminalPlan; gate?: GateRecord; context?: EntryContext | null }) =>
      (await apiRequest("POST", "/api/terminal/send", v)).json() as Promise<SendResult>,
    onSuccess: afterWrite,
  });
}

const MANAGE = ["terminal-manage"];
/** The trades something is still being sent for, from whichever panel: it outlives the panel, so a market switched and back cannot send it twice. */
export const useTradesSending = (): Set<number> =>
  new Set(useMutationState({
    filters: { mutationKey: MANAGE, status: "pending" },
    select: (m) => {
      const v = m.state.variables as number | { tradeId: number };
      return typeof v === "object" ? v.tradeId : v;
    },
  }));

export function useMoveBracket() {
  return useMutation({
    mutationKey: MANAGE,
    mutationFn: async (v: { tradeId: number; kind: "stop" | "target"; price: number }) =>
      (await apiRequest("POST", `/api/terminal/trades/${v.tradeId}/${v.kind}`, { price: v.price })).json() as Promise<{
        trade: TradeWithTags;
        order: VenueOrder;
      }>,
    onSuccess: afterWrite,
  });
}

export function useCancelTerminalTrade() {
  return useMutation({
    mutationKey: MANAGE,
    mutationFn: async (tradeId: number) =>
      (await apiRequest("POST", `/api/terminal/trades/${tradeId}/cancel`, {})).json() as Promise<{ trade: TradeWithTags }>,
    onSuccess: afterWrite,
  });
}

export function useCloseTerminalTrade() {
  return useMutation({
    mutationKey: MANAGE,
    mutationFn: async (tradeId: number) =>
      (await apiRequest("POST", `/api/terminal/trades/${tradeId}/close`, {})).json() as Promise<{ trade: TradeWithTags }>,
    onSuccess: afterWrite,
  });
}

export function useReconcile() {
  return useMutation({
    mutationFn: async () =>
      (await apiRequest("POST", "/api/terminal/reconcile", {})).json() as Promise<{
        checked: { id: number; status: string; error?: string }[];
      }>,
    onSuccess: () => {
      invalidateTrades();
      void refreshTerminalTrades();
    },
  });
}

export function useEnableHedgeMode() {
  return useMutation({
    mutationFn: async (account: string) =>
      (await apiRequest("POST", "/api/terminal/hedge-mode", { account })).json() as Promise<{ ok: boolean; hedgeMode: boolean }>,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/terminal/status"] }),
  });
}

export function useReduce() {
  return useMutation({
    mutationKey: MANAGE,
    mutationFn: async (v: { tradeId: number; qty?: number; fraction?: number }) =>
      (await apiRequest("POST", `/api/terminal/trades/${v.tradeId}/reduce`, { qty: v.qty, fraction: v.fraction })).json() as Promise<{
        trade: TradeWithTags;
        order: VenueOrder;
      }>,
    onSuccess: afterWrite,
  });
}

export function useAddSize() {
  return useMutation({
    mutationKey: MANAGE,
    mutationFn: async (v: { tradeId: number; qty: number; price?: number | null }) =>
      (await apiRequest("POST", `/api/terminal/trades/${v.tradeId}/add`, { qty: v.qty, price: v.price ?? null })).json() as Promise<{
        trade: TradeWithTags;
        order: VenueOrder;
      }>,
    onSuccess: afterWrite,
  });
}

export function useMoveEntry() {
  return useMutation({
    mutationKey: MANAGE,
    mutationFn: async (v: { tradeId: number; price: number }) =>
      (await apiRequest("POST", `/api/terminal/trades/${v.tradeId}/entry`, { price: v.price })).json() as Promise<{
        trade: TradeWithTags;
        order: VenueOrder | null;
      }>,
    onSuccess: afterWrite,
  });
}

export interface TerminalLogRow {
  id: number;
  at: string;
  account: string;
  action: string;
  tradeId: number | null;
  request: string | null;
  response: string | null;
  ok: boolean;
}

export function useTerminalLog(enabled: boolean) {
  return useQuery<TerminalLogRow[]>({ queryKey: ["/api/terminal/log"], enabled, ...LOOKING });
}

/*
 * The tape, live: the venue's public kline stream, straight into the
 * browser. Market data needs no key and no proxy, and it is the same prices
 * whichever host the account trades on. The server's bars are the history;
 * the stream keeps the last bar moving and adds the next.
 */
const KLINE_WS = (import.meta as any).env?.VITE_BINANCE_FUTURES_WS ?? "wss://fstream.binance.com";

/** Live bars reach the chart this often at most, and wait at most this long for a chart being moved. */
const LIVE_HOLD_MS = 1500;
/** The shorter the bars, the more a tick matters: a 1m chart moves five times a second, a 4h one once. */
export function liveEveryMs(barMs: number): number {
  if (!(barMs > 0) || barMs <= 60_000) return 200;
  if (barMs <= 15 * 60_000) return 400;
  if (barMs < 4 * 3600_000) return 700;
  return 1000;
}
const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3600_000, d: 86_400_000, w: 7 * 86_400_000 };
const feedBarMs = (interval: string) => {
  const m = /^(\d+)([smhdw])$/.exec(interval);
  return m ? Number(m[1]) * UNIT_MS[m[2]] : 0;
};

/** Where bars are missing between the history's last and the first live one after it, as a name for that gap; null when none are. */
export function barsMissing(history: Candle[], live: Map<number, Candle>, barMs: number): string | null {
  const last = history.length ? history[history.length - 1].t : null;
  if (last == null || !(barMs > 0)) return null;
  let next = Infinity;
  live.forEach((_, t) => {
    if (t > last && t < next) next = t;
  });
  return next !== Infinity && next - last > barMs * 1.5 ? `${last}|${next}` : null;
}

const NO_TAIL: Map<number, Candle> = new Map();

/**
 * The bars a market's stream has sent since the last ones of the history: the forming one and the few before it.
 * `foldMs`: the length they are drawn at when it is not the feed's, which is how often a tick is worth showing.
 */
function useTail(symbol: string | null, interval: string, feed: Feed, foldMs: number | null = null) {
  // The live bars with the stream they came from: another market's are not this one's price, not even for the one
  // drawing between a switch and the new stream.
  const stream = `${feed}:${symbol}:${interval}`;
  const [kept, setKept] = useState({ of: stream, bars: NO_TAIL, tick:0 });
  const [live, setLive] = useState(false);
  const every = useRef(200);
  every.current = liveEveryMs(foldMs ?? feedBarMs(interval));
  useEffect(() => {
    setKept({ of: stream, bars: NO_TAIL, tick:0 });
    setLive(false);
    // The Call Sheet's delayed source has no stream: its bars arrive with the history's own refetch.
    if (!symbol || feed === "sheet") return;
    // The stream says more than a screen can show: what arrives is put on the chart a few times a second, and not
    // at all in the middle of a pan or zoom (a short wait, then it catches up), so a tick never costs a frame of the move.
    const pending = new Map<number, Candle>();
    let shown = new Map<number, Candle>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let since = 0, received = 0;
    const flush = () => {
      timer = null;
      if (pending.size === 0) return;
      if (chartMoving() && performance.now() - since < LIVE_HOLD_MS) {
        timer = setTimeout(flush, 60);
        return;
      }
      const next = new Map(shown);
      pending.forEach((bar, t) => next.set(t, bar));
      pending.clear();
      since = 0;
      // Only the last few bars live here; history is the server's.
      for (const key of Array.from(next.keys()).sort((a, b) => a - b).slice(0, -5)) next.delete(key);
      shown = next;
      setKept({ of: stream, bars: next, tick:received });
    };
    const onLive = (on: boolean) => {
      setLive(on);
      // The bar that was forming when the stream was lost stopped there: from now on it is the history's.
      if (on) return;
      shown = new Map();
      pending.clear();
      since = 0;
    };
    const onBar = (k: any) => {
      const bar: Candle = { t: Number(k.t), o: Number(k.o), h: Number(k.h), l: Number(k.l), c: Number(k.c), v: Number(k.v), ...(k.V != null ? { tb: Number(k.V) } : {}) };
      const was = pending.get(bar.t) ?? shown.get(bar.t);
      if (was && was.o === bar.o && was.h === bar.h && was.l === bar.l && was.c === bar.c && was.v === bar.v) return;
      if (bar.t >= Math.max(...shown.keys(),...pending.keys())) received = Date.now();
      pending.set(bar.t, bar);
      if (!since) since = performance.now();
      if (!timer) timer = setTimeout(flush, every.current);
    };
    const close =
      feed === "hyperliquid"
        ? hlCandles(symbol, interval, { onBar, onLive })
        : keepStream({
            url: `${KLINE_WS}/ws/${symbol.toLowerCase()}@kline_${interval}`,
            ask: '{"method":"LIST_SUBSCRIPTIONS","id":1}',
            onLive,
            onText: (text) => {
              try {
                const { k } = JSON.parse(text);
                if (k) onBar(k);
              } catch {
                /* not a kline */
              }
            },
          });
    return () => {
      close();
      if (timer) clearTimeout(timer);
    };
  }, [symbol, interval, feed]);

  return { tail: kept.of === stream ? kept.bars : NO_TAIL, tick: kept.of === stream ? kept.tick : 0, live };
}

/**
 * Bars missing between the history and the live ones (a chart come back to within five minutes, a connection that was
 * down): the history is read again now, and once more if that did not fill them, as the server may answer the first from
 * memory. In a market with no trades in those bars they are missing for good, and that is the end of it.
 */
function useNoGap(missing: string | null, historyKey: string): void {
  useEffect(() => {
    if (!missing) return;
    const again = () => void queryClient.refetchQueries({ queryKey: [historyKey], exact: true });
    again();
    const t = setTimeout(again, 2_500);
    return () => clearTimeout(t);
  }, [missing, historyKey]);
}

/**
 * What a trade's own chart (/api/trades/:id/candles) follows: the market its bars are from while the trade is on and they
 * run to now. A trade held for longer than its bars can show has a window that ends before that, and stays as it is.
 */
export function followedMarket(status: string, data: CandlesAnswer | undefined, readAt: number): { symbol: string; feed: Feed } | null {
  if ((status !== "open" && status !== "pending") || !data?.pair || !data.interval || data.tail || data.source === "archive") return null;
  if (!data.candles.length || !(data.coveredTo != null && data.coveredTo > readAt - Math.max(5 * 60_000, 2 * feedBarMs(data.interval)))) return null;
  if (data.venue === "hyperliquid") return { symbol: data.pair, feed: "hyperliquid" };
  return data.market === "futures" ? { symbol: data.pair, feed: "binance" } : null;
}

/** A trade chart's bars with the last ones from the venue's stream. `historyKey`: the query they came from. No symbol: as they are. */
export function useLiveBars(symbol: string | null, interval: string, history: Candle[], feed: Feed, historyKey: string): Candle[] {
  const { tail } = useTail(symbol, interval, feed);
  const on = !!symbol && history.length > 0;
  useNoGap(on ? barsMissing(history, tail, feedBarMs(interval)) : null, historyKey);
  return useMemo(() => (on && tail.size ? withLiveBars(history, Array.from(tail.values()).sort((a, b) => a.t - b.t)) : history), [on, history, tail]);
}

/**
 * `held`: the history is still the market shown before, so the new market's live bars are kept off it.
 * `foldMs`: the bars are wanted folded into a longer timeframe (lib/timeframes.ts); `interval` is the feed's.
 */
export function useLiveKlines(symbol: string | null, interval: string, history: Candle[], feed: Feed = "binance", held = false, foldMs: number | null = null): { candles: Candle[]; live: boolean; tick:number } {
  useOnScreen(symbol, interval, feed);
  const { tail, tick, live } = useTail(symbol, interval, feed, foldMs);
  useNoGap(held ? null : barsMissing(history, tail, feedBarMs(interval)), candlesKey(symbol, interval, feed)[0]);

  // The history folded once, however often the stream ticks; a tick folds only the bars under the last one again.
  const settled = useMemo(() => (foldMs ? foldBars(history, foldMs) : history), [history, foldMs]);
  const candles = useMemo(() => {
    // The stream alone is a candle or two across the whole chart: nothing is drawn until the history is in.
    if (tail.size === 0 || held || !history.length) return settled;
    const fresh = Array.from(tail.values()).sort((a, b) => a.t - b.t);
    return foldMs ? foldWithLive(history, settled, fresh, foldMs) : withLiveBars(history, fresh);
  }, [history, settled, tail, held, foldMs]);
  return { candles, live, tick:live && !held && Math.max(...tail.keys()) >= (history.at(-1)?.t ?? Infinity) ? tick : 0 };
}

export function useReviewTrade() {
  return useMutation({
    mutationFn: async (tradeId: number) =>
      (await apiRequest("POST", `/api/terminal/trades/${tradeId}/review`, {})).json() as Promise<{ trade: TradeWithTags; review: unknown }>,
    onSuccess: () => invalidateTrades(),
  });
}

/*
 * The original levels being reached, said out loud: a toast in the terminal
 * and, when allowed, a notification that reaches a tab in the background.
 * Each hit is said once; what was already said is remembered in the browser.
 */
const ALERTS_KEY = "edgeline.terminal.planAlerts";

export function notificationsAllowed(): boolean {
  return typeof Notification !== "undefined" && Notification.permission === "granted";
}

export function usePlanAlerts(
  mine: { t: TradeWithTags; ref: TerminalRef }[],
  say: (title: string, body: string, tone: "stop" | "target") => void,
): void {
  useEffect(() => {
    let seen: string[] = [];
    try {
      seen = JSON.parse(localStorage.getItem(ALERTS_KEY) ?? "[]");
    } catch {
      /* say it again, then */
    }
    const seenSet = new Set(seen);
    let changed = false;
    for (const { t, ref } of mine) {
      const w = ref.planWatch;
      if (!w) continue;
      const idea = ref.idea;
      for (const kind of ["stop", "target"] as const) {
        const at = kind === "stop" ? w.stopHitAt : w.targetHitAt;
        if (!at) continue;
        const key = `${t.id}:${kind}:${at}`;
        if (seenSet.has(key)) continue;
        seenSet.add(key);
        changed = true;
        // Only news from the last day is worth a sound: an old hit on a first open is history.
        if (Date.now() - new Date(at).getTime() > 24 * 60 * 60_000) continue;
        const price = kind === "stop" ? w.stopHitPrice : w.targetHitPrice;
        const planR = kind === "stop" ? -1 : idea ? rewardToRisk(idea.entry, idea.stop, idea.targets[0]) : null;
        say(
          `Original ${kind} hit — ${ref.symbol} #${t.id}`,
          `The tape reached ${price ?? "the level"}${planR != null ? `; set and forget would be ${planR >= 0 ? "+" : ""}${planR.toFixed(2)}R` : ""}. The position is ${t.status === "open" ? "still on" : t.status}.`,
          kind,
        );
      }
    }
    if (changed) {
      try {
        localStorage.setItem(ALERTS_KEY, JSON.stringify(Array.from(seenSet).slice(-200)));
      } catch {
        /* nothing to do */
      }
    }
  }, [mine, say]);
}

export function useTakeAt() {
  return useMutation({
    mutationKey: MANAGE,
    mutationFn: async (v: { tradeId: number; qty: number; price: number }) =>
      (await apiRequest("POST", `/api/terminal/trades/${v.tradeId}/take`, { qty: v.qty, price: v.price })).json() as Promise<{ trade: TradeWithTags; order: VenueOrder }>,
    onSuccess: afterWrite,
  });
}

export function useCancelOrder() {
  return useMutation({
    mutationFn: async (v: { account: string; symbol: string; orderId: number }) =>
      (await apiRequest("POST", "/api/terminal/orders/cancel", v)).json() as Promise<{ cancelled: number; trades: number[] }>,
    onSuccess: afterWrite,
  });
}

export interface Ticker {
  symbol: string;
  last: number | null;
  change: number | null;
  changePct: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  quoteVolume: number | null;
  mark: number | null;
  index: number | null;
  fundingRate: number | null;
  nextFundingTime: number | null;
}

export const tickerUrl = (account: string, symbol: string) =>
  `/api/terminal/ticker?account=${encodeURIComponent(account)}&symbol=${encodeURIComponent(symbol)}`;

export function useTicker(account: string | null, symbol: string | null) {
  return useQuery<Ticker>({
    queryKey: [tickerUrl(account ?? "", symbol ?? "")],
    enabled: !!account && !!symbol,
    refetchInterval: 5_000,
    retry: false,
  });
}
