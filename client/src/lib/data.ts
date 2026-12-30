import { inTradeOrder } from "./in-order";
import { useMemo } from "react";
import type { PositionRow } from "@shared/positions-read";
import { placeReplays, type Replayed } from "@shared/trade-patch";
import { useMutation, useQuery } from "@tanstack/react-query";
import { chapterTrades, type Chapter, type ChapterView } from "@shared/chapters";
import { useChapters } from "./chapters";
import type { CloseRead } from "@shared/close-read";
import { apiRequest, queryClient } from "./queryClient";
import type {
  AccountSettings,
  UpsertAccountSettings,
  DailyNote,
  TradeImage,
  InsertTrade,
  MistakeTag,
  TradeWithTags,
  TradingStyle,
  UpdateTrade,
  WeeklyReview,
  SetupParseResult,
  OutcomeParseResult,
  FillRowParseResult,
  OrderRowParseResult,
} from "@shared/schema";
import type { InsightsBundle, WeeklyInsights } from "@shared/weekly-insights";
import type { AccountBalance } from "@shared/schema";
import type { Mark } from "@shared/marks";
import { withBrowserPerpMarks } from "./perp-marks";
import type { Debrief } from "@shared/debrief";

/** Every trade the account has, whatever chapter it falls in. */
export function useAllTrades() {
  return useQuery<TradeWithTags[]>({ queryKey: ["/api/trades"] });
}

/**
 * One list for every reader: a list of its own for each component would say "changed" to whatever is kept for the
 * list itself, such as the progression (shared/xp.ts). Shared, so never sorted or changed in place.
 */
let shown: { all: TradeWithTags[]; chapters: Chapter[]; view: ChapterView; list: TradeWithTags[] } | null = null;
export function shownTrades(all: TradeWithTags[], chapters: Chapter[], view: ChapterView): TradeWithTags[] {
  if (shown?.all !== all || shown.chapters !== chapters || shown.view !== view)
    shown = { all, chapters, view, list: chapterTrades(all, chapters, view) };
  return shown.list;
}

/**
 * The trades of the chapter on screen — the current one unless the stats
 * were asked for another. This is what every page reads, so a fresh start
 * reaches the list, the statistics, the calendar, the review queue and the
 * health panel through one hook rather than a filter in each. The one page
 * that must find a trade from any chapter, the trade's own, reads them all.
 */
export function useTrades() {
  const q = useAllTrades();
  const { chapters, view } = useChapters();
  const data = useMemo(
    () => (q.data ? shownTrades(q.data, chapters, view) : q.data),
    [q.data, chapters, view],
  );
  return { ...q, data } as typeof q;
}

/**
 * Ask the price feed to settle any trades still waiting on a level.
 *
 * A mutation rather than a query because it WRITES — it fills in
 * noManagementOutcome on whatever it can settle — and because it should run
 * when the journal is opened, not whenever React Query feels like refetching.
 */
/**
 * Re-read ONE trade from the market, now.
 *
 * The sweep is throttled and capped, which is right for a background errand
 * and wrong when the trader is looking at the gap: the archive publishes a
 * day at a time, so a trade closed yesterday becomes readable today without
 * anything on screen changing.
 */
export function useCheckTrade() {
  return useMutation({
    mutationFn: async (v: number | { id: number; remeasure?: boolean; preview?: boolean }) => {
      const { id, remeasure, preview } = typeof v === "number" ? { id: v, remeasure: false, preview: false } : v;
      return (
        await apiRequest("POST", `/api/trades/${id}/check`, {
          ...(remeasure ? { remeasure: true } : {}),
          ...(preview ? { preview: true } : {}),
        })
      ).json();
    },
    onSuccess: (_res, v) => {
      const id = typeof v === "number" ? v : v.id;
      invalidateTrades();
      // The chart keeps its candles for five minutes, and "ask the market
      // again" is the one moment that memory is exactly wrong: the archive
      // may have published the day the chart was missing.
      queryClient.invalidateQueries({
        predicate: (q) => String(q.queryKey[0] ?? "").startsWith(`/api/trades/${id}/candles`),
      });
    },
  });
}

/** Write a market-check preview exactly as it was shown (see checkOutcomes' `proposed`). */
export async function applyCheck(id: number, patch: Record<string, unknown>) {
  const res = await apiRequest("POST", `/api/trades/${id}/check/apply`, { patch });
  await invalidateTrades();
  return res.json();
}

export function useCheckOutcomes() {
  return useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/outcomes/check", {})).json(),
    onSuccess: (res: any) => {
      // Only disturb the cache when something actually changed — which includes
      // excursions measured and funding filled in, not only outcomes settled.
      // Otherwise they stayed invisible until a reload, and an editor left
      // open could write the stale blanks back.
      if (res?.resolved?.length || res?.measured?.length || res?.funded?.length) invalidateTrades();
    },
  });
}

/** A day talked through, split onto its trades. Reads only; the page saves. */
export function useDebrief() {
  return useMutation({
    mutationFn: async (v: { day: string; text: string; tradeIds: number[] }) => {
      const res = await apiRequest("POST", "/api/debrief", v);
      return ((await res.json()) as { debrief: Debrief }).debrief;
    },
  });
}

/** Every spot pair Binance trades, for the symbol picker. */
export function useBinanceSymbols() {
  return useQuery<
    {
      symbol: string;
      baseAsset: string;
      quoteAsset: string;
      status: string;
      market: "futures" | "spot";
    }[]
  >({
    queryKey: ["/api/binance/symbols"],
    // The pair list changes when a coin lists; once a session is plenty.
    staleTime: Infinity,
  });
}

/** Candles around one trade, or an empty set when it is not a crypto pair. */
/** Hyperliquid's perps, for the picker. Delisted ones are already left out. */
export function useHyperliquidSymbols() {
  return useQuery<{ name: string; maxLeverage: number | null }[]>({
    queryKey: ["/api/hyperliquid/symbols"],
  });
}

export interface CandlesAnswer {
  pair: string | null;
  market?: "futures" | "spot";
  interval?: string;
  /** How many pairs each Binance book contributed to the catalogue in use. */
  books?: {
    futures: number;
    spot: number;
    /** These perp bars came from the file archive, the live book having refused. */
    fallback?: boolean;
  };
  candles: { t: number; o: number; h: number; l: number; c: number }[];
  /** Which exchange the bars are from. Binance unless the account says otherwise. */
  venue?: "binance" | "hyperliquid";
  /** Live API, the day-files — which stop a day or so short of now — or this browser, asking the venue itself. */
  source?: "api" | "archive" | "browser";
  /** The last instant the archive's files reach, when they were the source. */
  coveredTo?: number;
  /** The archive stopped short of the window's end. */
  archiveShort?: boolean;
  /** Bars past the archive's reach, read from the spot book instead. */
  tail?: { market: "spot"; from: number; bars: number } | null;
  /** What the server set out to read, and of which book — enough for the browser to ask the venue itself. */
  asked?: { pair: string; market: "futures" | "spot"; venue: "binance" | "hyperliquid"; interval: string; window: { from: number; to: number } } | null;
  error?: string;
  feed?: { lastError: string | null; lastTriedAt: string | null; lastOkAt: string | null } | null;
}

/**
 * The server's answer, and the browser's own read of the venue when the
 * server's carried no bars worth drawing — a refused book, a rate-banned
 * shared IP, yesterday's archive. The browser is on the trader's own
 * connection, which Binance refuses nothing, and its public book answers
 * a browser directly.
 */
export async function candlesFor(path: string): Promise<CandlesAnswer> {
  const r = (await (await apiRequest("GET", path)).json()) as CandlesAnswer;
  const a = r.asked;
  if (!a || a.venue !== "binance") return r;
  const thin = r.candles.length === 0 || r.source === "archive" || r.market !== a.market;
  if (!thin) return r;
  const { browserCandles } = await import("./browser-candles");
  const bars = await browserCandles(a.market, a.pair, a.interval, a.window.from, a.window.to);
  if (bars.length === 0) return r;
  return { ...r, pair: a.pair, market: a.market, interval: a.interval, candles: bars, source: "browser", archiveShort: false, tail: null, error: undefined, coveredTo: a.window.to };
}

/** Where a trade's bars are read, and the key they are kept under. */
export const tradeCandlesPath = (tradeId: number | null, interval?: string) => `/api/trades/${tradeId}/candles${interval ? `?interval=${interval}` : ""}`;

export function useTradeCandles(tradeId: number | null, interval?: string) {
  const path = tradeCandlesPath(tradeId, interval);
  return useQuery<CandlesAnswer>({
    queryKey: [path],
    queryFn: () => candlesFor(path),
    enabled: tradeId != null,
    staleTime: 5 * 60 * 1000,
    /*
     * Switching timeframe changes the key, and without this the hook would
     * report "no data" for the round trip — the chart would unmount, the
     * canvas would be thrown away and rebuilt, and the timeframe buttons would
     * disappear from under the cursor that just clicked one. Holding the
     * previous answer keeps the old candles on screen until the new ones land.
     */
    placeholderData: (prev: unknown) => prev as any,
  });
}


/**
 * One page of older candles, fetched imperatively rather than through a query.
 *
 * Scrolling left off the edge of a chart is not a piece of view state — it is
 * an event, and the answer is appended to what is already drawn rather than
 * replacing it. A query keyed by scroll position would cache a page per
 * position and re-render the world on each one.
 */
/**
 * The chart's bars asked for before the trade is opened — on a row the
 * pointer rests on — so the chart is there when it is. Cheap: a row the
 * pointer only crosses asks once, and a trade already held asks nothing.
 */
export function prefetchTradeCandles(tradeId: number, staleMs = 5 * 60 * 1000): void {
  // The page the candles are for, too: a row under the pointer is a trade about to be opened.
  void import("@/lib/lazy-parts").then((m) => m.preloadTradeView()).catch(() => {});
  const path = `/api/trades/${tradeId}/candles`;
  // Kept for half an hour unused, so a chart read ahead is still there to draw when it is opened.
  void queryClient.prefetchQuery({ queryKey: [path], queryFn: () => candlesFor(path), staleTime: staleMs, gcTime: 30 * 60_000 });
}

export async function fetchCandlePage(
  tradeId: number,
  interval: string,
  before: number,
): Promise<{ candles: { t: number; o: number; h: number; l: number; c: number }[] }> {
  const r = await candlesFor(`/api/trades/${tradeId}/candles?interval=${encodeURIComponent(interval)}&before=${Math.floor(before)}`);
  return { candles: r.candles };
}

export function useStyles() {
  return useQuery<TradingStyle[]>({ queryKey: ["/api/styles"] });
}

export function useMistakeTags() {
  return useQuery<MistakeTag[]>({ queryKey: ["/api/mistake-tags"] });
}

export function useAccountSettings() {
  return useQuery<AccountSettings[]>({ queryKey: ["/api/account-settings"] });
}

/**
 * Fold one account's trades into another — an evaluation that got funded.
 *
 * Invalidates trades as well as the settings: every page's numbers change the
 * moment a book's worth of trades changes account.
 */
export function useMergeAccounts() {
  return useMutation({
    mutationFn: async (v: { from: string; into: string }) =>
      (await apiRequest("POST", "/api/account-settings/merge", v)).json() as Promise<{
        ok: boolean;
        moved: number;
      }>,
    onSuccess: () => {
      invalidateTrades();
      queryClient.invalidateQueries({ queryKey: ["/api/account-settings"] });
    },
  });
}

export function useSaveAccountSettings() {
  return useMutation({
    mutationFn: async (v: UpsertAccountSettings) =>
      (await apiRequest("PUT", "/api/account-settings", v)).json(),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["/api/account-settings"] }),
  });
}

export function useWeeklyReviews() {
  return useQuery<WeeklyReview[]>({ queryKey: ["/api/weekly-reviews"] });
}

export function useDailyNotes() {
  return useQuery<DailyNote[]>({ queryKey: ["/api/daily-notes"] });
}

export function useSaveDailyNote() {
  return useMutation({
    // Finish earlier note writes before later ones, including across page changes.
    scope: { id: "daily-notes" },
    mutationFn: async (v: { day: string; body: string }): Promise<DailyNote> =>
      (await apiRequest("PUT", `/api/daily-notes/${v.day}`, { body: v.body })).json(),
    onSuccess: (note) => {
      // The PUT returns the saved row. Keep it even if the subsequent read fails.
      const queryKey = ["/api/daily-notes"];
      queryClient.setQueryData<DailyNote[]>(queryKey, (notes) => {
        if (!notes) return notes;
        return notes.some(n => n.day === note.day)
          ? notes.map(n => n.day === note.day ? note : n)
          : [note, ...notes];
      });
      return queryClient.invalidateQueries({ queryKey });
    },
  });
}

/** The list, what hangs under a trade (its screenshots), and a trade its own page read by id because the list did not have it. */
export const invalidateTrades = () =>
  queryClient.invalidateQueries({ predicate: ({ queryKey: [k] }) => k === "/api/trades" || /^\/api\/trades\/\d+$/.test(String(k)) });

/**
 * The server's replays put onto the list the page already holds (shared/trade-patch.ts placeReplays), in place of
 * reading the journal again for one field on a few trades. Anything in doubt reads the whole list, as every replay
 * used to.
 */
export function applyReplays(replays: Replayed[]): void {
  if (!replays.length) return;
  const key = ["/api/trades"];
  const next = placeReplays(queryClient.getQueryData<TradeWithTags[]>(key), queryClient.isFetching({ queryKey: key, exact: true }) > 0, replays);
  if (!next) return void invalidateTrades();
  queryClient.setQueryData<TradeWithTags[]>(key, next);
}

/*
 * A save that left a closed trade with a new or changed note starts a read of
 * it on the server, in the background (shared/note-read.ts). The answer says
 * so, and the trades are looked at again once it has had time to land.
 */
const NOTE_READ_LOOKS_MS = [4_000, 10_000];
function afterSave(res: any) {
  invalidateTrades();
  if (res?.noteReading) for (const ms of NOTE_READ_LOOKS_MS) setTimeout(invalidateTrades, ms);
}

/** A saved note onto the lists the page holds, at once: until they are read again a row would show the note from before the save. */
export const noteOnLists = (id: number, notes: string | null) =>
  queryClient.setQueriesData<TradeWithTags[]>({ queryKey: ["/api/trades"], exact: true }, (old) => old?.map((t) => (t.id === id ? { ...t, notes } : t)));

export function useCreateTrade() {
  return useMutation({
    mutationFn: async (v: { trade: InsertTrade; mistakeTagIds?: number[] }) =>
      (await apiRequest("POST", "/api/trades", v)).json(),
    onSuccess: afterSave,
  });
}

/** The gate's answers on a trade, after the fact — only the gate, whatever else the trade lacks. */
export function useSetTradeGate() {
  return useMutation({
    mutationFn: async (v: { id: number; gate: unknown }) => (await apiRequest("POST", `/api/trades/${v.id}/gate`, { gate: v.gate })).json(),
    onSuccess: invalidateTrades,
  });
}

/**
 * Saves to one trade, one after another, in the order they were asked for.
 *
 * Two presses a moment apart — the note's "gone over" and then a verdict —
 * are two requests, and sent side by side they can reach the server in
 * either order. Each trade has a line: a save waits for the one before it
 * on the same trade, whichever part of the page asked. Other trades do not
 * wait for it (lib/in-order.ts).
 */
export function useUpdateTrade() {
  return useMutation({
    mutationFn: (v: { id: number; trade: UpdateTrade; mistakeTagIds?: number[] }) =>
      inTradeOrder(v.id, async () =>
        (
          await apiRequest("PATCH", `/api/trades/${v.id}`, {
            trade: v.trade,
            mistakeTagIds: v.mistakeTagIds,
          })
        ).json(),
      ),
    onSuccess: afterSave,
  });
}

/** Commit confirmed paste-import candidates as pending trades. */
export function useImportTrades() {
  return useMutation({
    mutationFn: async (v: {
      styleId?: number | null;
      trades: {
        symbol: string;
        direction: "long" | "short";
        size: number;
        sizeUnit: "base" | "quote";
        entryPrice: number;
        initialStop?: number | null;
        initialTarget?: number | null;
        entryTime?: string | null;
      }[];
    }) => (await apiRequest("POST", "/api/trades/import", v)).json(),
    onSuccess: invalidateTrades,
  });
}

/** Open positions off a Positions tab — live trades, each with its stop. */
export function useImportPositions() {
  return useMutation({
    mutationFn: async (v: {
      styleId?: number | null;
      account?: string | null;
      rationale?: string | null;
      entryTime?: string | null;
      positions: {
        symbol: string;
        direction: "long" | "short";
        size: number;
        sizeUnit: "base" | "quote";
        entryPrice: number;
        initialStop: number;
        initialTarget?: number | null;
      }[];
    }) =>
      (await apiRequest("POST", "/api/trades/import-positions", v)).json() as Promise<{
        imported: number;
        skipped: string[];
      }>,
    onSuccess: invalidateTrades,
  });
}

/** Backfill from a broker CSV. Rows carrying an exit land as closed history. */
export function useImportCsv() {
  return useMutation({
    mutationFn: async (v: {
      styleId?: number | null;
      trades: {
        symbol: string;
        direction: "long" | "short";
        size: number;
        sizeUnit?: "base" | "quote";
        entryPrice: number;
        initialStop?: number | null;
        initialTarget?: number | null;
        exitPrice?: number | null;
        entryTime: string;
        exitTime?: string | null;
        notes?: string | null;
      }[];
    }) => (await apiRequest("POST", "/api/trades/import-csv", v)).json(),
    onSuccess: invalidateTrades,
  });
}

/** Log a scaling event on a running trade. */
export function useAddFill() {
  return useMutation({
    mutationFn: async (v: {
      tradeId: number;
      kind: "add" | "partial";
      price: number;
      size: number;
      time?: string;
      note?: string | null;
    }) =>
      (
        await apiRequest("POST", `/api/trades/${v.tradeId}/fills`, {
          kind: v.kind,
          price: v.price,
          size: v.size,
          time: v.time,
          note: v.note,
        })
      ).json(),
    onSuccess: invalidateTrades,
  });
}

export function useDeleteFill() {
  return useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/fills/${id}`);
    },
    onSuccess: invalidateTrades,
  });
}

/** Fetched per trade, only when a detail view opens — never with the list. */
export function useTradeImages(tradeId: number | null) {
  return useQuery<TradeImage[]>({
    queryKey: ["/api/trades", tradeId, "images"],
    queryFn: async () =>
      (await apiRequest("GET", `/api/trades/${tradeId}/images`)).json(),
    enabled: tradeId != null,
  });
}

export function useAddTradeImage() {
  return useMutation({
    mutationFn: async (v: { tradeId: number; kind?: "setup" | "outcome" | "other"; data: string }) =>
      (
        await apiRequest("POST", `/api/trades/${v.tradeId}/images`, {
          kind: v.kind,
          data: v.data,
        })
      ).json(),
    onSuccess: (_d, v) => {
      queryClient.invalidateQueries({ queryKey: ["/api/trades", v.tradeId, "images"] });
      invalidateTrades(); // the list's imageCount changed
    },
  });
}

export function useDeleteTradeImage() {
  return useMutation({
    mutationFn: async (v: { id: number; tradeId: number }) => {
      await apiRequest("DELETE", `/api/images/${v.id}`);
    },
    onSuccess: (_d, v) => {
      queryClient.invalidateQueries({ queryKey: ["/api/trades", v.tradeId, "images"] });
      invalidateTrades();
    },
  });
}

/** What the screenshots cost, in bytes, against the free tier's 512 MB. */
export function useStorageUsage() {
  return useQuery<{ images: number; bytes: number }>({
    queryKey: ["/api/storage-usage"],
  });
}

export function useDeleteTrade() {
  return useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/trades/${id}`);
    },
    onSuccess: invalidateTrades,
  });
}

const invalidateStyles = () =>
  queryClient.invalidateQueries({ queryKey: ["/api/styles"] });

export function useCreateStyle() {
  return useMutation({
    mutationFn: async (v: { name: string; color: string; sortOrder: number }) =>
      (await apiRequest("POST", "/api/styles", v)).json(),
    onSuccess: invalidateStyles,
  });
}

export function useUpdateStyle() {
  return useMutation({
    mutationFn: async (v: {
      id: number;
      name?: string;
      color?: string;
      sessionStart?: string | null;
      sessionEnd?: string | null;
      maxTradesPerDay?: number | null;
      defaultRisk?: number | null;
    }) =>
      (
        await apiRequest("PATCH", `/api/styles/${v.id}`, {
          name: v.name,
          color: v.color,
          sessionStart: v.sessionStart,
          sessionEnd: v.sessionEnd,
          maxTradesPerDay: v.maxTradesPerDay,
          defaultRisk: v.defaultRisk,
        })
      ).json(),
    onSuccess: invalidateStyles,
  });
}

export function useDeleteStyle() {
  return useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/styles/${id}`);
    },
    onSuccess: () => {
      invalidateStyles();
      // Trades of a deleted style become unassigned.
      invalidateTrades();
    },
  });
}

const invalidateTags = () =>
  queryClient.invalidateQueries({ queryKey: ["/api/mistake-tags"] });

export function useCreateTag() {
  return useMutation({
    mutationFn: async (v: { name: string; sortOrder: number }) =>
      (await apiRequest("POST", "/api/mistake-tags", v)).json(),
    onSuccess: invalidateTags,
  });
}

export function useUpdateTag() {
  return useMutation({
    mutationFn: async (v: { id: number; name: string }) =>
      (await apiRequest("PATCH", `/api/mistake-tags/${v.id}`, { name: v.name })).json(),
    onSuccess: invalidateTags,
  });
}

export function useDeleteTag() {
  return useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/mistake-tags/${id}`);
    },
    onSuccess: () => {
      invalidateTags();
      invalidateTrades();
    },
  });
}

export function useSubmitWeeklyReview() {
  return useMutation({
    mutationFn: async (v: { weekStart: string; plans: string; submittedAt: string }) =>
      (await apiRequest("POST", "/api/weekly-reviews", v)).json(),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ["/api/weekly-reviews"] }),
  });
}

export async function parseScreenshot(
  image: string,
  kind: "orders",
  context?: Record<string, unknown>,
): Promise<{ orders: OrderRowParseResult[]; skipped: number; isPositionsTab?: boolean }>;
export async function parseScreenshot(
  image: string,
  kind: "positions",
  context?: Record<string, unknown>,
): Promise<{ positions: PositionRow[]; skipped: number }>;
export async function parseScreenshot(
  image: string,
  kind: "setup",
  context?: Record<string, unknown>,
): Promise<SetupParseResult>;
export async function parseScreenshot(
  image: string,
  kind: "outcome",
  context?: Record<string, unknown>,
): Promise<OutcomeParseResult>;
export async function parseScreenshot(
  image: string,
  kind: "close",
  context?: Record<string, unknown>,
): Promise<unknown>;
export async function parseScreenshot(
  image: string,
  kind: "fills",
  context?: Record<string, unknown>,
): Promise<{ isExecutionLog: boolean; fills: FillRowParseResult[]; skipped: number }>;
export async function parseScreenshot(
  image: string,
  kind: "history",
  context?: Record<string, unknown>,
): Promise<unknown>;
export async function parseScreenshot(
  image: string,
  kind: "setup" | "outcome" | "orders" | "close" | "fills" | "history" | "positions",
  context?: Record<string, unknown>,
): Promise<any> {
  const res = await apiRequest("POST", "/api/parse-screenshot", {
    image,
    kind,
    context,
  });
  const json = await res.json();
  return json.result;
}

/**
 * The week as this browser's clock sees it: local Monday 00:00 to the next.
 * The server's own clock is UTC, so it is told rather than left to guess.
 */
export function localWeek(key?: string): { from?: string; to?: string } {
  if (!key || !/^\d{4}-\d{2}-\d{2}$/.test(key)) return {};
  const [y, m, d] = key.split("-").map(Number);
  const from = new Date(y, m - 1, d);
  const to = new Date(y, m - 1, d + 7);
  return { from: from.toISOString(), to: to.toISOString() };
}

/** Generate (or fetch the cached) AI reading of this week's notes vs its numbers. */
export function useWeeklyInsights() {
  return useMutation({
    mutationFn: async (v: { weekStart?: string; force?: boolean } = {}) =>
      (await apiRequest("POST", "/api/weekly-insights", { ...v, ...localWeek(v.weekStart) })).json() as Promise<{
        ok: boolean;
        cached?: boolean;
        weekStart: string;
        bundle?: InsightsBundle;
        insights?: WeeklyInsights;
        message?: string;
      }>,
    // Generating reads the week's changed notes first, which writes trades.
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/weekly-reviews"] });
      invalidateTrades();
    },
  });
}

/**
 * Read a trade's saved review note into its fields, on the server, where a
 * re-read can tell what the last read set from what you set (shared/note-read.ts).
 */
export async function readTradeNote(id: number): Promise<CloseRead | null> {
  try {
    const res = await apiRequest("POST", `/api/trades/${id}/read-note`);
    const json = await res.json();
    await invalidateTrades();
    return json?.ok && json.read ? (json.read as CloseRead) : null;
  } catch {
    return null;
  }
}

/** Every note written or changed since it was last read, in one window or overall. */
export async function readStaleNotes(window?: { from: string; to: string }) {
  const res = await apiRequest("POST", "/api/notes/read", window ?? {});
  const json = await res.json();
  await invalidateTrades();
  return json as { ok: boolean; read: number; failed: number; left: number };
}

export async function analyzeRationale(text: string): Promise<string[]> {
  try {
    const res = await apiRequest("POST", "/api/analyze-rationale", { text });
    const json = await res.json();
    return Array.isArray(json.tags) ? json.tags : [];
  } catch {
    return [];
  }
}

export function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/**
 * Longest edge, in pixels, that a screenshot is scaled down to before upload.
 *
 * Vision models bill by pixel count — Perplexity charges width×height/750 — so
 * a 2560×1440 screenshot costs four times what the same chart costs at 1280×720
 * while carrying no extra information: the numbers being read are axis labels,
 * which stay legible well below native resolution. 1280 is the size of the QA
 * chart the parser is tested against.
 */
const MAX_UPLOAD_EDGE = 1280;

/**
 * Scale an image down to MAX_UPLOAD_EDGE on its longest side. Images already at
 * or under it are returned untouched rather than re-encoded, which would cost
 * quality for nothing. Any failure falls back to the original — a larger upload
 * is a worse bill, but a failed parse is a worse product.
 */
/**
 * Re-encode an image for ARCHIVAL — the copy that lands in the database.
 *
 * Two qualities exist for two jobs. The parse copy (below) is PNG at full
 * detail because a model reads axis digits off it, and it is thrown away
 * after one request. This one is kept forever on a 512 MB Neon free tier, so
 * it optimises for "readable on review": ≤1100 px wide, WebP at 0.72 (JPEG
 * where the browser can't encode WebP). A dark chart lands around 40–90 KB —
 * five-to-ten thousand screenshots before storage is a conversation, instead
 * of a few hundred.
 */
export async function archiveDataUrl(dataUrl: string): Promise<string> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = dataUrl;
  });

  const MAX = 1100;
  const scale = Math.min(1, MAX / Math.max(img.width, img.height, 1));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) return dataUrl;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  const webp = canvas.toDataURL("image/webp", 0.72);
  // Browsers that can't encode WebP hand back PNG — fall through to JPEG.
  const out = webp.startsWith("data:image/webp") ? webp : canvas.toDataURL("image/jpeg", 0.72);
  // Never archive something LARGER than what came in.
  return out.length < dataUrl.length ? out : dataUrl;
}

export async function fileToDownscaledDataUrl(file: File): Promise<string> {
  const original = await fileToDataUrl(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = original;
    });

    const longest = Math.max(img.width, img.height);
    if (!longest || longest <= MAX_UPLOAD_EDGE) return original;

    const scale = MAX_UPLOAD_EDGE / longest;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) return original;
    // Chart text is thin; smoothing preserves it far better than nearest.
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    // PNG rather than JPEG: chart screenshots are flat colour with sharp text,
    // where JPEG ringing lands directly on the digits being read.
    return canvas.toDataURL("image/png");
  } catch {
    return original;
  }
}

/* ------------------------------- venues ------------------------------- */

export interface SyncSummary {
  accounts: {
    account: string;
    fills: number;
    created: number;
    updated: number;
    unchanged: number;
    /** Hand-logged trades recognised as the venue's and stamped, not duplicated. */
    claimed: number;
    unreconstructed: number;
    /** Every trade touched, in the order they were met. */
    written: {
      id: number;
      symbol: string;
      direction: "long" | "short";
      status: "open" | "closed";
      entryPrice: number;
      exitPrice: number | null;
      entryTime: string;
      how: "created" | "claimed" | "updated";
    }[];
    /** What was asked, shortened — a wallet "0x1234…abcd", a key "…abcd". */
    source: string | null;
    /** Every market in the venue's answer, most recently traded first. */
    markets: {
      coin: string;
      fills: number;
      trades: number;
      unreconstructed: number;
      first: number;
      last: number;
    }[];
    error?: string;
  }[];
  message?: string;
}

/**
 * Pull a wallet's fills into the journal. Every account naming a wallet, or
 * one by name. Writes trades, so the trade list is refreshed after.
 */
export function useBinanceSync() {
  return useMutation({
    mutationFn: async (account?: string) =>
      (await apiRequest("POST", "/api/binance/sync", account ? { account } : {})).json() as Promise<SyncSummary>,
    onSuccess: invalidateTrades,
  });
}

export function useHyperliquidSync() {
  return useMutation({
    mutationFn: async (account?: string) =>
      (await apiRequest("POST", "/api/hyperliquid/sync", account ? { account } : {})).json() as Promise<SyncSummary>,
    onSuccess: invalidateTrades,
  });
}

export interface TrackSummary {
  account: string;
  venue: "binance" | "hyperliquid";
  /** Trade ids the pass wrote or took under watch. */
  opened: number[];
  /** Tracked trades read back. */
  read: number;
  /** Round trips that opened and closed while nothing was watching, written whole. */
  caughtUp?: number[];
  error?: string;
}

/** One tracking pass over every watched account, now (server/tracker.ts). */
export function useTrackNow() {
  return useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/tracking/run", {})).json() as Promise<{ accounts: TrackSummary[] }>,
    onSuccess: invalidateTrades,
  });
}

/* ------------------------------ balances ------------------------------ */

const invalidateBalances = () =>
  queryClient.invalidateQueries({ queryKey: ["/api/account-balances"] });

export function useAccountBalances() {
  return useQuery<AccountBalance[]>({ queryKey: ["/api/account-balances"] });
}

export function useAddAccountBalance() {
  return useMutation({
    mutationFn: async (v: { account: string; balance: number; at?: string; note?: string | null }) =>
      (await apiRequest("POST", "/api/account-balances", v)).json() as Promise<AccountBalance>,
    onSuccess: invalidateBalances,
  });
}

export function useDeleteAccountBalance() {
  return useMutation({
    mutationFn: async (id: number) => {
      await apiRequest("DELETE", `/api/account-balances/${id}`);
    },
    onSuccess: invalidateBalances,
  });
}

/* -------------------------------- marks -------------------------------- */

/**
 * Where every open crypto trade's market is now. Polled while the journal
 * is on screen and there is something open; a minute is plenty for a
 * glance and gentle on two public venues.
 */
export function useMarks(enabled: boolean) {
  return useQuery<Record<number, Mark>>({
    queryKey: ["/api/marks"],
    // A perp the server could not price live is asked of its own book from
    // here; see withBrowserPerpMarks.
    queryFn: async () =>
      withBrowserPerpMarks((await (await apiRequest("GET", "/api/marks")).json()) as Record<number, Mark>),
    enabled,
    staleTime: 30_000,
    refetchInterval: enabled ? 60_000 : false,
  });
}
