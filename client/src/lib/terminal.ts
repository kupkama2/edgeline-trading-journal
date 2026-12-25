/**
 * The terminal's reads and writes, as hooks. Every write goes through
 * /api/terminal, which does not exist for anyone not on its list.
 */
import type { GateRecord } from "@shared/gate";
import { aliasOf, resolveHlName } from "@shared/symbol-aliases";
import { useEffect, useMemo, useRef, useState } from "react";
import { replaceEqualDeep, useMutation, useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "./queryClient";
import { invalidateTrades } from "./data";
import { foldBars, foldWithLive, withLiveBars } from "./timeframes";
import { chartMoving } from "./after-move";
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
export function useTerminalCandles(symbol: string | null, interval: string, feed: Feed = "binance", every = 60_000, keep: "always" | "market" = "market") {
  const key = candlesKey(symbol, interval, feed);
  const market = marketPart(key[0]);
  return useQuery<{ pair: string; interval: string; candles: Candle[] }>({
    queryKey: key,
    enabled: !!symbol,
    // One answer refused (the exchange asks for a pause, a dropped connection) must not take the chart away: asked
    // again at once, and soon after that. A market that is not there is not asked for again.
    retry: (n, e) => n < 3 && !/^4(?!08|29)\d\d\b/.test(e.message),
    retryDelay: (n) => 700 * 2 ** n,
    refetchInterval: (q) => (q.state.status === "error" && !q.state.data ? Math.min(every, 10_000) : every),
    structuralSharing: (was, now) => (emptyAfter(was, now) ? was : replaceEqualDeep(was, now)),
    // The bars shown before stay up until the new ones are in (no blank chart between two timeframes). Across two
    // markets only the main chart keeps them ("always": it knows they are held, see useLiveKlines' `held`); a
    // reading made from bars (ATR, daily levels, the 4h structure, Market Read) never gets another market's.
    placeholderData: (prev: unknown, prevQuery: { queryKey: readonly unknown[] } | undefined) => (keep === "always" || marketPart(String(prevQuery?.queryKey?.[0] ?? "")) === market ? (prev as any) : undefined),
  });
}
/** An answer without a bar for a market that had them: the feed had nothing to say, the market did not lose its history. */
export const emptyAfter = (was: unknown, now: unknown): boolean => !(now as any)?.candles?.length && !!(was as any)?.candles?.length;
/** The market and feed in a candles key, without the timeframe. */
const marketPart = (key: string): string => key.replace(/&interval=[^&]*/, "");

export async function fetchTerminalPage(symbol: string, interval: string, before: number, feed: Feed = "binance"): Promise<{ candles: Candle[] }> {
  const res = await apiRequest("GET", `/api/terminal/candles?symbol=${encodeURIComponent(symbol)}&interval=${interval}&before=${before}${feedQ(feed)}`);
  return res.json();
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

export function useMoveBracket() {
  return useMutation({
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
    mutationFn: async (tradeId: number) =>
      (await apiRequest("POST", `/api/terminal/trades/${tradeId}/cancel`, {})).json() as Promise<{ trade: TradeWithTags }>,
    onSuccess: afterWrite,
  });
}

export function useCloseTerminalTrade() {
  return useMutation({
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

const HL_WS = (import.meta as any).env?.VITE_HYPERLIQUID_WS ?? "wss://api.hyperliquid.xyz/ws";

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
 * `held`: the history is still the market shown before, so the new market's live bars are kept off it.
 * `foldMs`: the bars are wanted folded into a longer timeframe (lib/timeframes.ts); `interval` is the feed's.
 */
export function useLiveKlines(symbol: string | null, interval: string, history: Candle[], feed: Feed = "binance", held = false, foldMs: number | null = null): { candles: Candle[]; live: boolean } {
  // The live bars with the stream they came from: another market's are not this one's price, not even for the one
  // drawing between a switch and the new stream.
  const stream = `${feed}:${symbol}:${interval}`;
  const [kept, setKept] = useState({ of: stream, bars: NO_TAIL });
  const tail = kept.of === stream ? kept.bars : NO_TAIL;
  const [live, setLive] = useState(false);
  const every = useRef(200);
  every.current = liveEveryMs(foldMs ?? feedBarMs(interval));
  useEffect(() => {
    setKept({ of: stream, bars: NO_TAIL });
    setLive(false);
    // The Call Sheet's delayed source has no stream: its bars arrive with the history's own refetch.
    if (!symbol || feed === "sheet") return;
    // The stream says more than a screen can show: what arrives is put on the chart a few times a second, and not
    // at all in the middle of a pan or zoom (a short wait, then it catches up), so a tick never costs a frame of the move.
    const pending = new Map<number, Candle>();
    let shown = new Map<number, Candle>();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let since = 0;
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
      setKept({ of: stream, bars: next });
    };
    const close = keepStream({
      url: feed === "hyperliquid" ? HL_WS : `${KLINE_WS}/ws/${symbol.toLowerCase()}@kline_${interval}`,
      // Hyperliquid's one socket is told what to send; Binance's address already says it.
      hello: feed === "hyperliquid" ? JSON.stringify({ method: "subscribe", subscription: { type: "candle", coin: symbol, interval } }) : undefined,
      ask: feed === "hyperliquid" ? '{"method":"ping"}' : '{"method":"LIST_SUBSCRIPTIONS","id":1}',
      onLive: (on) => {
        setLive(on);
        // The bar that was forming when the stream was lost stopped there: from now on it is the history's.
        if (on) return;
        shown = new Map();
        pending.clear();
        since = 0;
      },
      onText: (text) => {
        try {
          const msg = JSON.parse(text);
          // Hyperliquid: { channel: "candle", data: { t, o, h, l, c, s, i } }, for this coin and interval only.
          const k = feed === "hyperliquid" ? (msg.channel === "candle" && msg.data?.s === symbol && msg.data?.i === interval ? msg.data : null) : msg.k;
          if (!k) return;
          const bar: Candle = { t: Number(k.t), o: Number(k.o), h: Number(k.h), l: Number(k.l), c: Number(k.c), v: Number(k.v), ...(k.V != null ? { tb: Number(k.V) } : {}) };
          const was = pending.get(bar.t) ?? shown.get(bar.t);
          if (was && was.o === bar.o && was.h === bar.h && was.l === bar.l && was.c === bar.c && was.v === bar.v) return;
          pending.set(bar.t, bar);
          if (!since) since = performance.now();
          if (!timer) timer = setTimeout(flush, every.current);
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

  /*
   * Bars missing between the history and the live ones (a chart come back to within five minutes, a connection that was
   * down): the history is read again now, and once more if that did not fill them, as the server may answer the first from
   * memory. In a market with no trades in those bars they are missing for good, and that is the end of it.
   */
  const missing = held ? null : barsMissing(history, tail, feedBarMs(interval));
  useEffect(() => {
    if (!missing) return;
    const again = () => void queryClient.refetchQueries({ queryKey: candlesKey(symbol, interval, feed), exact: true });
    again();
    const t = setTimeout(again, 2_500);
    return () => clearTimeout(t);
  }, [missing, symbol, interval, feed]);

  // The history folded once, however often the stream ticks; a tick folds only the bars under the last one again.
  const settled = useMemo(() => (foldMs ? foldBars(history, foldMs) : history), [history, foldMs]);
  const candles = useMemo(() => {
    // The stream alone is a candle or two across the whole chart: nothing is drawn until the history is in.
    if (tail.size === 0 || held || !history.length) return settled;
    const fresh = Array.from(tail.values()).sort((a, b) => a.t - b.t);
    return foldMs ? foldWithLive(history, settled, fresh, foldMs) : withLiveBars(history, fresh);
  }, [history, settled, tail, held, foldMs]);
  return { candles, live };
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

export function useTicker(account: string | null, symbol: string | null) {
  return useQuery<Ticker>({
    queryKey: [`/api/terminal/ticker?account=${encodeURIComponent(account ?? "")}&symbol=${encodeURIComponent(symbol ?? "")}`],
    enabled: !!account && !!symbol,
    refetchInterval: 5_000,
    retry: false,
  });
}
