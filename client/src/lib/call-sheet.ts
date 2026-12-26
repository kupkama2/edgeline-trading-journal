import { withOwn } from "@shared/call-sheet-trades";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "./queryClient";
import type { CandleDoc } from "@shared/call-sheet";
import { mergeCandles, type CandleDelta } from "@shared/candle-delta";
import { withLivePrice } from "@shared/call-sheet-live";
import { coachColorIndex, type CallCtx, type CallDoc, type CoachSource, type CoachTrade, type Tier } from "@shared/call-sheet-view";

/** A coach's video, as the hourly reading files it. */
export interface CallVideo {
  id: string;
  source?: string;
  title?: string;
  url?: string;
  date?: string;
  at?: string;
  status?: string;
  [k: string]: unknown;
}
export interface PriceRun {
  at: string;
  done: number;
  failed: string[];
}
export interface CallSheetData {
  calls: CallDoc[];
  days: Record<string, { events?: unknown[]; [k: string]: unknown }>;
  trades: CoachTrade[];
  videos: CallVideo[];
  meta: Record<string, any>;
  /** Whether the task's door is open: a token is set on the server. */
  tokenSet: boolean;
  /** The copy from the old page: whether Refresh can start it, and when it last ran and copied. */
  copy?: { configured: boolean; lastFiredAt: string | null; lastRunAt: string | null; lastCopyAt: string | null; lastCopied: number | null };
}
interface CandlesData {
  candles: Record<string, CandleDoc>;
  prices: PriceRun | null;
  /** The number of the candles held, named when asking what changed since. */
  gen?: number;
}

const SHEET = ["/api/call-sheet"] as const;
const CANDLES = ["/api/call-sheet/candles"] as const;
/** Each symbol's last bar alone: where price is, for a reader that draws no chart. */
const LAST_BARS = ["/api/call-sheet/candles?bars=last"] as const;
const NO_BARS = ["/api/call-sheet/candles?bars=none"] as const;
const NO_DOCS: Record<string, CandleDoc> = {};
/** The intake's heartbeat, a small answer of its own: it moves every few minutes and is not a reason to read the sheet again. */
const INTAKE = ["/api/call-sheet/intake-meta"] as const;
/**
 * When the channels last posted and the reader's tabs last said they were open. Read again at every word from the
 * server (a write, a price run, the line coming back). Until it is in, or from a server that has no such answer
 * yet, what the sheet itself held when it was last read.
 */
export function useIntakeMeta<T>(sheet: CallSheetData | null | undefined): T | undefined {
  const own = useQuery<{ intake: T | null }>({ queryKey: INTAKE, staleTime: 60_000 });
  return own.data ? (own.data.intake ?? undefined) : (sheet?.meta.intake as T | undefined);
}
const readLastBars = async (): Promise<CandlesData> => (await apiRequest("GET", LAST_BARS[0])).json();
/**
 * The candles: all of them the first time, then only what changed since the ones held. The server answers with all
 * of them when it cannot tell (it restarted, or is an older one), and they are asked for when the change does not fit.
 */
export async function readCandles(held = queryClient.getQueryData<CandlesData>(CANDLES)): Promise<CandlesData> {
  const res = await apiRequest("GET", held?.gen ? `${CANDLES[0]}?since=${held.gen}` : CANDLES[0]);
  const body = (await res.json()) as CandlesData | (CandleDelta & { prices: PriceRun | null });
  if ("changed" in body) {
    const candles = held && mergeCandles(held.candles, body);
    return candles ? { candles, prices: body.prices, gen: body.gen } : readCandles({ candles: {}, prices: null });
  }
  // The number of a full answer is in its tag.
  return { ...body, gen: Number(/"cc-(\d+)-/.exec(res.headers.get("etag") ?? "")?.[1]) || undefined };
}
/** The highest number of the sheet this page holds: from its last read, or from its own last save. */
let knownGen = 0;
const knowGen = (g: unknown) => {
  if (typeof g === "number" && g > knownGen) knownGen = g;
};
/**
 * A change on the server: refetch the documents unless the page already holds that state (its own save comes back
 * as an event too). A price run refetches the quarter-hour candles alone: the other timeframes keep their own clock.
 */
export const invalidateCallSheet = (withPrices = true, gen?: number) => {
  void queryClient.invalidateQueries({ queryKey: INTAKE, exact: true });
  if (withPrices) {
    void queryClient.invalidateQueries({ queryKey: CANDLES, exact: true });
    void queryClient.invalidateQueries({ queryKey: LAST_BARS, exact: true });
  }
  // A burst of writes is one word: a trade and its first prices can arrive as a price word, so the
  // documents are read again whenever the server is past what the page holds, whatever the word.
  if (typeof gen === "number" ? gen <= knownGen : withPrices) return;
  // A first read still on its way is left to finish, and may have begun before this change.
  const again = queryClient.getQueryData(SHEET) !== undefined;
  void queryClient.invalidateQueries({ queryKey: SHEET, exact: true }).then(() => {
    // An unchanged sheet comes back from the browser's own copy, with the number it had then: what the server was
    // at is known all the same once that read is in, or every later word would read it again.
    if (again && queryClient.getQueryState(SHEET)?.isInvalidated === false) knowGen(gen);
  });
};

/* Coaches hidden on this device only: a way to quiet the page for a moment, not a choice the tasks should follow. */
const HIDDEN_KEY = "edgeline.calls.hidden";
let hiddenCache: { raw: string | null; set: Set<string> } = { raw: "", set: new Set() };
const hiddenSubs = new Set<() => void>();
function readHidden(): Set<string> {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(HIDDEN_KEY);
  } catch {
    /* private window: nothing is hidden */
  }
  if (raw !== hiddenCache.raw) {
    let list: unknown = [];
    try {
      list = raw ? JSON.parse(raw) : [];
    } catch {
      list = [];
    }
    hiddenCache = { raw, set: new Set(Array.isArray(list) ? list.map(String) : []) };
  }
  return hiddenCache.set;
}
export function setCoachHidden(id: string, hidden: boolean): void {
  const next = new Set(readHidden());
  if (hidden) next.add(id);
  else next.delete(id);
  try {
    localStorage.setItem(HIDDEN_KEY, JSON.stringify(Array.from(next)));
  } catch {
    /* not kept */
  }
  hiddenCache = { raw: null, set: new Set() };
  hiddenCache.raw = "\u0000";
  hiddenSubs.forEach((f) => f());
}
const subscribeHidden = (f: () => void) => {
  hiddenSubs.add(f);
  return () => void hiddenSubs.delete(f);
};

export interface CallSheet {
  /** The last price run, said with the candles; undefined until they are read. */
  prices: PriceRun | null | undefined;
  loading: boolean;
  error: string | null;
  data: CallSheetData | null;
  ctx: CallCtx;
  /** Nothing has been brought over or written yet. */
  empty: boolean;
}

/**
 * The Call Sheet's documents and prices, and the reading context the shared code works from.
 *
 * `bars` is how much of the candles the reader needs, megabytes when it is all of them: "all" for charts and
 * anything worked out from past bars; "last" for where price is now and no more (never handed to a chart: it
 * would draw one bar); "none" when it shows nothing of them yet.
 */
export function useCallSheet(bars: "all" | "last" | "none" = "all"): CallSheet {
  const sheet = useQuery<CallSheetData>({ queryKey: SHEET, staleTime: 60_000 });
  knowGen((sheet.data as { gen?: number } | undefined)?.gen);
  // One reading under the name of what was asked for: a reader of less never holds on to (or reads from) all of them
  // left behind by another, which nobody keeps current once that one is gone.
  const candles = useQuery<CandlesData>({
    queryKey: bars === "all" ? CANDLES : bars === "last" ? LAST_BARS : NO_BARS,
    queryFn: bars === "all" ? () => readCandles() : readLastBars,
    staleTime: 60_000,
    enabled: bars !== "none",
    // All of them stay for the tab's life once read, as they always did: coming back asks only for what changed.
    gcTime: bars === "all" ? Infinity : undefined,
    // One lost request would otherwise leave the page without candles until the next price word.
    retry: 2,
    // Nor does a longer fault: asked again until an answer comes, while the tab is in front.
    refetchInterval: (q) => (q.state.status === "error" ? 15_000 : false),
  });
  // No reader may have been there to keep them current (the alerts read the last bars alone). Candles read before
  // this reader came, and written to since (a price word, or a lost line, marks them), are not shown until
  // the ones of now are in: a request that failed does not make the old ones current.
  const since = useRef(Date.now());
  const waiting = bars === "all" && candles.dataUpdatedAt < since.current && queryClient.getQueryState(CANDLES)?.isInvalidated === true;
  const candleDocs = waiting ? undefined : candles.data?.candles;
  const hidden = useSyncExternalStore(subscribeHidden, readHidden, readHidden);
  // The page's clock, a minute at a time: a refetch that brings nothing new keeps the same data (TanStack shares it), so nothing recomputes for it.
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    const t = setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 15_000);
    return () => clearInterval(t);
  }, []);
  // The price now, asked every fifteen seconds while the tab is in front, laid over each symbol's last candle:
  // the charts, the R figures and the alerts move between the server's price runs.
  const symbols = useMemo(() => Object.keys(candleDocs ?? {}).sort().join(","), [candleDocs]);
  const live = useQuery<{ at: number; last: Record<string, number> }>({
    queryKey: ["/api/call-sheet/last", symbols],
    queryFn: async () => (await apiRequest("GET", `/api/call-sheet/last?symbols=${encodeURIComponent(symbols)}`)).json(),
    enabled: symbols.length > 0,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    staleTime: 10_000,
    retry: false,
  });
  // Each tick is folded into the last one's documents, so a forming bar keeps what it has shown.
  const liveRef = useRef<Record<string, CandleDoc>>({});
  const liveCandles = useMemo(() => {
    const docs = candleDocs ?? NO_DOCS;
    const last = live.data?.last;
    if (!last) return docs;
    const nowSec = (live.data?.at ?? Date.now()) / 1000;
    let changed = false;
    const out: typeof docs = {};
    for (const k of Object.keys(docs)) {
      // Only over Hyperliquid's own candles: its price on another venue's bars would be stitched to the wrong market.
      out[k] = String(docs[k].src ?? "").startsWith("hyperliquid") ? withLivePrice(docs[k], last[k], nowSec, liveRef.current[k]) : docs[k];
      if (out[k] !== docs[k]) changed = true;
    }
    liveRef.current = out;
    return changed ? out : docs;
  }, [candleDocs, live.data]);
  // The reader's own levels laid over every trade once per change of the trades, not once a minute.
  const trades = useMemo(() => (sheet.data?.trades ?? []).map(withOwn), [sheet.data?.trades]);
  const ctx = useMemo<CallCtx>(() => {
    const d = sheet.data;
    const meta = d?.meta ?? {};
    return {
      calls: d?.calls ?? [],
      // The reader's own stop and target, set on a trade's chart, read in place of the coach's everywhere.
      trades,
      candles: liveCandles,
      sources: (meta.sources?.sources ?? {}) as Record<string, CoachSource>,
      hidden,
      tiers: (meta.coachPrefs?.tiers ?? {}) as Record<string, Tier>,
      untracked: { trades: new Set<string>(meta.untracked?.trades ?? []), coaches: new Set<string>(meta.untracked?.coaches ?? []) },
      now: Date.now(),
    };
  }, [sheet.data, trades, liveCandles, hidden, minute]);
  return {
    prices: candles.data?.prices,
    loading: sheet.isLoading,
    error: sheet.error ? String((sheet.error as Error).message ?? sheet.error) : null,
    data: sheet.data ?? null,
    ctx,
    empty: !!sheet.data && !sheet.data.calls.length && !sheet.data.trades.length && !sheet.data.videos.length,
  };
}

/** Write one of the page's own documents, showing the change at once and taking it back if the server refuses. */
export async function saveCallDoc(collection: "meta" | "videos" | "trades", id: string, data: Record<string, unknown>, merge = false): Promise<void> {
  const before = queryClient.getQueryData<CallSheetData>(SHEET);
  queryClient.setQueryData<CallSheetData>(SHEET, (old) => {
    if (!old) return old;
    if (collection === "meta") return { ...old, meta: { ...old.meta, [id]: merge ? { ...old.meta[id], ...data } : data } };
    const list = old[collection] as { id: string }[];
    const next = list.some((x) => x.id === id) ? list.map((x) => (x.id === id ? { ...(merge ? x : {}), ...data, id } : x)) : [...list, { ...data, id }];
    return { ...old, [collection]: next } as CallSheetData;
  });
  try {
    const res = await apiRequest("PUT", `/api/call-sheet/docs/${collection}/${encodeURIComponent(id)}`, { data, merge });
    knowGen(((await res.json().catch(() => null)) as { gen?: number } | null)?.gen);
  } catch (err) {
    if (before) queryClient.setQueryData(SHEET, before);
    throw err;
  }
}
export const setCoachTier = (ctx: CallCtx, ids: string | string[], tier: Tier): Promise<void> => {
  const tiers = { ...ctx.tiers };
  ([] as string[]).concat(ids).forEach((id) => {
    if (tier === "other") delete tiers[id];
    else tiers[id] = tier;
  });
  return saveCallDoc("meta", "coachPrefs", { tiers, updatedAt: new Date().toISOString() }, true);
};
export const setUntracked = (ctx: CallCtx, kind: "trades" | "coaches", id: string, on: boolean): Promise<void> => {
  const next = { trades: new Set(ctx.untracked.trades), coaches: new Set(ctx.untracked.coaches) };
  if (on) next[kind].add(id);
  else next[kind].delete(id);
  return saveCallDoc("meta", "untracked", { trades: Array.from(next.trades), coaches: Array.from(next.coaches), updatedAt: new Date().toISOString() });
};

/** Which coaches give the day's bias and levels ("daily") and the setups called ahead ("outlook"): read by the desk. */
export const coachRoleIds = (meta: Record<string, any> | undefined, role: "daily" | "outlook"): string[] => {
  const own = meta?.coachPrefs?.roles?.[role];
  return Array.isArray(own) ? own.map(String) : [];
};
export const setCoachRole = (meta: Record<string, any> | undefined, id: string, role: "daily" | "outlook", on: boolean): Promise<void> => {
  const roles = { daily: coachRoleIds(meta, "daily"), outlook: coachRoleIds(meta, "outlook") };
  roles[role] = on ? Array.from(new Set([...roles[role], id])) : roles[role].filter((x) => x !== id);
  return saveCallDoc("meta", "coachPrefs", { roles, updatedAt: new Date().toISOString() }, true);
};

/** One symbol at another timeframe, read when a chart asks for it. */
export const useCallCandles = (symbol: string | null, tf: "5m" | "15m" | "1h" | "1d" | null) =>
  useQuery<{ candles: CandleDoc | null; error: string | null }>({
    queryKey: ["/api/call-sheet/candles", symbol, tf],
    queryFn: async () => (await apiRequest("GET", `/api/call-sheet/candles?symbol=${encodeURIComponent(symbol as string)}&tf=${tf}`)).json(),
    enabled: !!symbol && !!tf,
    staleTime: tf === "5m" ? 55_000 : 5 * 60_000,
    // An open chart keeps moving: read again about once a bar on the short ones, every few minutes on the long.
    refetchInterval: tf === "5m" ? 60_000 : tf === "1d" ? 15 * 60_000 : 5 * 60_000,
    refetchIntervalInBackground: false,
    retry: false,
  });

/** Sixteen series colours that read on both themes; a coach keeps theirs as long as the list's order holds. */
const COACH_COLORS = ["#38bdf8", "#f59e0b", "#a78bfa", "#34d399", "#f472b6", "#fb923c", "#22d3ee", "#facc15", "#818cf8", "#4ade80", "#e879f9", "#f87171", "#2dd4bf", "#c084fc", "#fbbf24", "#60a5fa"];
export const coachColor = (ctx: CallCtx, id: string): string => COACH_COLORS[coachColorIndex(ctx, id)];
