import { withOwn } from "@shared/call-sheet-trades";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest, queryClient } from "./queryClient";
import type { CandleDoc } from "@shared/call-sheet";
import { mergeCandles, type CandleDelta } from "@shared/candle-delta";
import { withLivePrice } from "@shared/call-sheet-live";
import { isSheetDelta, mergeSheet, type HeldSheet } from "@shared/sheet-delta";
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
/**
 * What changed is put into what the tab holds, so it is only as true as that. Whatever may have left the tab
 * holding something the server does not have raises `doubts`, and the next read is then the whole sheet, which
 * owes nothing to what is held: a save that failed (two at once roll back onto each other's unsaved value, and a
 * read under way was put into the unsaved value), and the event line coming back (asleep, offline, a deploy).
 * `settled` is how many of them a whole read has answered for.
 */
let doubts = 0;
let settled = 0;
/** The doubts a whole read that has come back answers for, until the cache has taken it: one let go on the way (a newer read began) answers for none. */
let returned: number | null = null;
queryClient.getQueryCache().subscribe((e) => {
  if (e.type !== "updated" || e.action.type !== "success" || e.action.manual || e.query.queryKey.length !== 1 || e.query.queryKey[0] !== SHEET[0] || returned == null) return;
  settled = returned;
  returned = null;
});
/** The next read of the sheet is the whole of it. */
export const doubtSheet = () => void doubts++;
/**
 * And the whole sheet again once the last one is this old, at the next change: a document changed in the database
 * by hand, without its version raised, is seen by nothing else.
 */
const WHOLE_EVERY_MS = 60 * 60_000;
let wholeAt = 0;
/** Reads that came back: a save that was on its way meanwhile may have been written over by one. */
let reads = 0;
/**
 * The sheet: all of it the first time, then only the documents written or deleted since the number held, put into
 * what is held (shared/sheet-delta.ts). The whole sheet is read whenever that cannot be done safely: the server does
 * not know the number (it restarted, or is an older one), what it sent does not fit what is held, or what is held
 * is in doubt.
 */
export async function readSheet(held: CallSheetData | null | undefined = queryClient.getQueryData<CallSheetData>(SHEET)): Promise<CallSheetData> {
  const mark = doubts;
  const whole = (sheet: CallSheetData): CallSheetData => {
    // Doubts raised while it was read are answered for by the next one.
    returned = mark;
    wholeAt = Date.now();
    reads++;
    return sheet;
  };
  const since = (held as { gen?: unknown } | null | undefined)?.gen;
  if (mark === settled && Date.now() - wholeAt < WHOLE_EVERY_MS && held && typeof since === "number" && since > 0) {
    const body = (await (await apiRequest("GET", `${SHEET[0]}?since=${since}`)).json()) as unknown;
    // A doubt raised while this was on its way is about the very sheet it would be put into.
    const merged = doubts === mark && isSheetDelta(body) ? mergeSheet(held as unknown as HeldSheet, body) : null;
    if (merged) return (returned = null), reads++, merged as unknown as CallSheetData;
    // An older server answers `?since=` with the sheet itself.
    if (body && typeof body === "object" && Array.isArray((body as CallSheetData).calls)) return whole(body as CallSheetData);
  }
  return whole((await (await apiRequest("GET", SHEET[0])).json()) as CallSheetData);
}
// Every reader of the sheet (this page, the alerts, the levels on a chart) reads it this way.
queryClient.setQueryDefaults(SHEET, { queryFn: () => readSheet() });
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
  if (withPrices) void queryClient.invalidateQueries({ queryKey: CANDLES, exact: true });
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

/** The Call Sheet's documents and prices, and the reading context the shared code works from. */
export function useCallSheet(): CallSheet {
  const sheet = useQuery<CallSheetData>({ queryKey: SHEET, staleTime: 60_000 });
  knowGen((sheet.data as { gen?: number } | undefined)?.gen);
  const candles = useQuery<CandlesData>({ queryKey: CANDLES, queryFn: () => readCandles(), staleTime: 60_000 });
  const hidden = useSyncExternalStore(subscribeHidden, readHidden, readHidden);
  // The page's clock, a minute at a time: a refetch that brings nothing new keeps the same data (TanStack shares it), so nothing recomputes for it.
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    const t = setInterval(() => setMinute(Math.floor(Date.now() / 60_000)), 15_000);
    return () => clearInterval(t);
  }, []);
  // The price now, asked every fifteen seconds while the tab is in front, laid over each symbol's last candle:
  // the charts, the R figures and the alerts move between the server's price runs.
  const symbols = useMemo(() => Object.keys(candles.data?.candles ?? {}).sort().join(","), [candles.data]);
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
    const docs = candles.data?.candles ?? {};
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
  }, [candles.data, live.data]);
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

/** Saves on their way, and whether the sheet is to be read again when the last of them is done. */
let saving = 0;
let recheck = false;
/**
 * Write one of the page's own documents, showing the change at once and taking it back if the server refuses.
 *
 * What is shown at once is this tab's guess, and nothing later reads the whole sheet to put a wrong guess right,
 * so each way it can end up wrong is read again here: a save that failed (the whole sheet, see `doubts`), saves
 * that were on their way together (the server may have taken them in another order), and a read that came back
 * meanwhile (it may have written the guess over, from before the server had it).
 */
export async function saveCallDoc(collection: "meta" | "videos" | "trades", id: string, data: Record<string, unknown>, merge = false): Promise<void> {
  const before = queryClient.getQueryData<CallSheetData>(SHEET);
  const readsBefore = reads;
  if (saving++ > 0) recheck = true;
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
    doubtSheet();
    recheck = true;
    throw err;
  } finally {
    if (reads !== readsBefore) recheck = true;
    if (--saving === 0 && recheck) {
      recheck = false;
      void queryClient.invalidateQueries({ queryKey: SHEET, exact: true });
    }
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
