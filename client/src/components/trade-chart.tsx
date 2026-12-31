import { FibInspector } from "@/components/terminal/fib-inspector";
import { stopTitle } from "@/lib/stop-title";
import { openingRange, framedLevels, framedScale, guestScale, entryPointer } from "@/lib/position-frame";
import { useLayout } from "@/lib/layout";
import { afterMove, chartMoved } from "@/lib/after-move";
import { cn } from "@/lib/utils";
import { levelKey, markSeen, useSeenLevels } from "@/lib/seen-levels";
import { AiSetupShade } from "@/components/ai-setup-shade";
import { rowBars, TradeBoxShade, type TradeBox } from "@/components/trade-box-shade";
import { IfThenShade, type IfThen, type IfThenMark } from "@/components/chart/if-then-shade";
import type { AiSetup } from "@/lib/ai-setup";
import { positionOf } from "@shared/setup-facts";
import { attachGlide, GLIDE_SCALE } from "@/lib/chart-glide";
import { insidePane, priceLetGo, stillWhileHeld } from "@/lib/chart-hold";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { PRICE_FONT, CANDLE_DOWN, CANDLE_UP, downColor, upColor } from "@/lib/chart-theme";
import { useToast } from "@/hooks/use-toast";
import {
  BaselineSeries,
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  MismatchDirection,
  createChart,
  createSeriesMarkers,
  type AutoscaleInfo,
  type CandlestickData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { Card } from "@/components/ui/card";
import { useTheme } from "@/lib/theme";
import { fetchCandlePage, tradeCandlesPath, useTradeCandles } from "@/lib/data";
import { followedMarket, useLiveBars } from "@/lib/terminal";
import { queryClient } from "@/lib/queryClient";
import { num } from "@/components/trade-shared";
import type { TradeWithTags } from "@shared/schema";
import { currentStop } from "@shared/stops";
import { fillHistory, bookedSoFar, positionLedger, takenParts } from "@shared/fills";
import { chartLevels, type Level, type LevelDraft, type LevelField } from "@/components/chart-levels";
import { type ReplayEvent } from "@shared/replay";
import { ChevronRight, Eye, EyeOff, Play } from "lucide-react";
import { DAYS_ID, levelId, useChartHidden } from "@/lib/chart-hidden";
import { DrawingBar, drawingBusy, drawingExtras, magnetOn, useChartDrawings, useFibActions, type DrawnPosition } from "@/components/chart-drawings";
import { latestBars } from "@/lib/price-view";
import { AssistPicker } from "@/components/terminal/assist-picker";
import { ChartKeys, takesKey, type ChartKeysOpts } from "@/components/chart/chart-keys";
import { FIB_BANDS, FIB_LEVELS, sameBand } from "@/lib/terminal-rules";
import { coeffName, fibAt, fibUp } from "@shared/terminal-rules";
import { setUpTrade } from "@/lib/trade-setup";
import type { ContextLevel } from "@shared/terminal-levels";
import { entryContextLines, parseEntryContext } from "@shared/entry-context";
import { bandSignals, trendBand, type BandPoint } from "@shared/indicators";
import { compression } from "@shared/haven";
import type { ChartDrawing } from "@shared/call-sheet-drawings";
import type { ChartPosition } from "@/components/call-sheet/call-chart";
import { cumulative, deltaAcross, lsAcross, netAcross, usdShort, type PositioningData } from "@shared/positioning";
import type { PosPane } from "@/lib/chart-setup";
import { barDelta, cvd, FUNDING_CROWDED, fundingOnBars, liqOnBars, oiOnBars, type FlowData, type LiqEvent, type OiState } from "@shared/terminal-flow";
import { heatRects, heatStep, hlLiqHeat, modelLiqHeat, type Heat } from "@shared/liq-heatmap";
import { useLineLooks, type LineLooks } from "@/lib/indicator-styles";
import { styleCandles, type CandleStyle } from "@/lib/candle-style";
import { keepSlid, olderThan } from "@/lib/older-bars";
import { BAND, BandFill, barMsOf, bandColor, DrawingShade, faded, HeatShade, lineOpts, POSITION_AHEAD_BARS, PositionShade, SQUEEZE, VolumeProfileShade, ZoneShade, type Seg } from "@/components/chart/shades";
import { ReplayBar, useReplay } from "@/components/chart/replay";
import { pill, type Candle } from "@/components/chart/bits";
import { DayStrip } from "@/components/chart/day-strip";
import { useStudies } from "@/components/chart/studies";
import type { StudiesOn } from "@/lib/chart-setup";
import { Measure } from "@/components/chart/measure";
import { ZoomBox } from "@/components/chart/zoom-box";
import { AlertBells, horizontalPrices, lineNear, typedPrice } from "@/components/chart/alert-bells";
import { Sessions } from "@/components/chart/sessions";
import { ScaleModes } from "@/components/chart/scale-modes";
import { Compare } from "@/components/chart/compare";
import { CrosshairLink } from "@/components/chart/crosshair-link";
import type { DayMark } from "@shared/chart-events";
export { pill } from "@/components/chart/bits";
import { sessionVwap, sessionVwapLast, VWAP_MAX_BAR, type VwapFrom, structureMAs, stepOnto, volumeProfile, type StructurePoint } from "@shared/indicators";

/** The indicators whose lines a right-click can find and hide. */
export type ChartIndicator = "band" | "ma" | "vwap";
const CHART_INDICATOR_NAMES: Record<ChartIndicator, string> = { band: "trend band", ma: "structure MAs", vwap: "VWAP" };

export type { LevelDraft, LevelField } from "@/components/chart-levels";

/**
 * The trade, on its own chart.
 *
 * Every number in this journal is an abstraction of a price path — R, capture,
 * give-back, the excursion bars. This is the path itself, with the four
 * decisions drawn on it: where you got in, where the stop was, where the
 * target was, where you actually got out. Reading "gave back 1.8R" is not the
 * same as seeing the wick that took it.
 *
 * Drawn with lightweight-charts, which is TradingView's own charting engine
 * released as a library, rather than with TradingView's embed widget. The
 * widget was the obvious first choice and is the wrong one for exactly one
 * reason: it cannot be annotated. A chart of BTCUSDT with none of your levels
 * on it is a chart of BTCUSDT, and you can already get one of those anywhere.
 * The levels ARE the feature. The engine gives the same panning, zooming and
 * crosshair, and lets the entry, stop, target and exit be drawn on it.
 *
 * The window extends PAST the exit on purpose. Half the questions this journal
 * asks are about what happened once you were out, and a chart that stops at
 * the exit cannot answer any of them — you would be looking at the version of
 * events where leaving was obviously right.
 */
/** A textarea, a select, and the command browsers have not removed yet. */
function fallbackCopy(text: string): boolean {
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

const HEIGHT = 300;

/** A day, the way the chips say it: "2 Sep". */
const dayOf = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** What the timeframe row offers. "auto" lets the server fit the hold. */
const TIMEFRAMES = [
  { id: "auto", label: "Auto" },
  { id: "1m", label: "1m" },
  { id: "15m", label: "15m" },
  { id: "1h", label: "1h" },
  { id: "4h", label: "4h" },
  { id: "1d", label: "1D" },
] as const;

type Timeframe = (typeof TIMEFRAMES)[number]["id"];

/** A journal candle as the chart engine wants it: seconds, named fields. */
const toBar = (k: Candle) => ({
  time: (k.t / 1000) as UTCTimestamp,
  open: k.o,
  high: k.h,
  low: k.l,
  close: k.c,
});

/**
 * The chart is a canvas, so it cannot inherit a single CSS class the way the
 * rest of the app does — every colour has to be handed to it as a string. They
 * are read from the same custom properties the stylesheet uses, so a theme
 * switch moves the chart with everything else instead of leaving one dark
 * rectangle in the middle of a light page.
 */
/** A colour made see-through by a factor: hsl() with or without its own alpha, #rrggbb, or rgb(). */
export function withAlpha(c: string, a: number): string {
  if (!(a < 1)) return c;
  const hsl = /^hsl\(([^/)]+?)(?:\s*\/\s*([\d.]+))?\)$/.exec(c);
  if (hsl) return `hsl(${hsl[1].trim()} / ${+(Number(hsl[2] ?? 1) * a).toFixed(3)})`;
  const hex = /^#([0-9a-f]{6})$/i.exec(c);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const rgb = /^rgba?\(([^,]+),([^,]+),([^,)]+)(?:,([^)]+))?\)$/.exec(c);
  if (rgb) return `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${+(Number(rgb[4] ?? 1) * a).toFixed(3)})`;
  return c;
}

/** The newest bars at a width candles read at, with a little room on the right: how a chart opens, and what "Reset view" goes back to. */
function showLatest(chart: IChartApi, n: number) {
  if (n > 0) chart.timeScale().setVisibleLogicalRange(latestBars(n, chart.timeScale().width()));
}

function palette(host: HTMLElement) {
  const cs = getComputedStyle(host);
  const tok = (name: string, alpha?: number, fallback = "#888888") => {
    const v = cs.getPropertyValue(name).trim();
    if (!v) return fallback;
    return alpha == null ? `hsl(${v})` : `hsl(${v} / ${alpha})`;
  };
  return {
    bg: tok("--card", undefined, "transparent"),
    text: tok("--muted-foreground"),
    grid: tok("--border", 0.45),
    entry: tok("--foreground", 0.65),
    // Deliberately not --primary or blue: stops are blue in the chart palette,
    // and an exit line the same colour as the stop line is the one confusion
    // this chart cannot afford.
    exit: "#ff9800",
    up: CANDLE_UP,
    down: CANDLE_DOWN,
    stop: downColor(),
    target: upColor(),
  };
}

/**
 * Ticks small enough for the instrument.
 *
 * A price scale pinned at two decimals reads a coin trading at 0.00042 as a
 * flat line at 0.00, which is worse than no chart: it looks like data.
 */
const digitsFor = (p: number) =>
  p >= 1000 ? 2 : p >= 100 ? 3 : p >= 1 ? 4 : p >= 0.01 ? 6 : 8;

/** Pixels a press must travel before it is a drag rather than a click. */
const DRAG_SLOP = 3;
/** How much fainter a level from an earlier call is drawn than one of the call being read. */
const OLDER = 0.5;

const NO_BARS: Candle[] = [];

export function TradeChart({
  trade,
  draft,
  onLevel,
  bare,
}: {
  trade: TradeWithTags;
  /** Only the trade, as a box: none of the drawings made on its market. */
  bare?: boolean;
  /** Unsaved levels to draw in the trade's place, while a form holds them. */
  draft?: LevelDraft;
  /**
   * A line was dragged. Called continuously with `done: false` as it moves and
   * once with `done: true` on release, so a caller can preview cheaply and
   * write once. Omit it and the lines are drawings rather than handles.
   */
  onLevel?: (field: LevelField, price: number, done: boolean, tradeId?: number) => void;
}) {
  const [tf, setTf] = useState<Timeframe>("auto");
  const { data, dataUpdatedAt, isLoading, isFetching, isPlaceholderData } = useTradeCandles(
    trade.id,
    tf === "auto" ? undefined : tf,
  );
  // A trade still on is drawn live, as the Terminal draws its market.
  const market = isPlaceholderData ? null : followedMarket(trade.status, data, dataUpdatedAt);
  const live = useLiveBars(market?.symbol ?? null, data?.interval ?? "15m", data?.candles ?? NO_BARS, market?.feed ?? "binance", tradeCandlesPath(trade.id, tf === "auto" ? undefined : tf));
  // Once it is closed the stream's bars are let go, so its last ones are read.
  const on = trade.status === "open" || trade.status === "pending";
  const wasOn = useRef(on);
  useEffect(() => {
    if (wasOn.current && !on) void queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0] ?? "").startsWith(tradeCandlesPath(trade.id)) });
    wasOn.current = on;
  }, [on, trade.id]);
  const replay = useReplay(trade, data?.candles ?? []);
  const chartKeys = useMemo<ChartKeysOpts>(() => ({ timeframes: TIMEFRAMES.map((f) => f.id).filter((f) => f !== "auto"), onTimeframe: (f) => setTf(f as Timeframe) }), []);

  /* Spread into the deps rather than the object itself: a caller that builds
     its draft inline hands us a new object on every keystroke, and a memo
     keyed on the object would be no memo at all. */
  const dTps = draft?.extraTargets;
  const dTpsKey = dTps ? dTps.join(",") : "";
  const v5 = useLayout().version === "v5";
  const fillMarks = useMemo(() => {
    return fillHistory(trade).map(({fill:f,avgEntry,left})=>{
      const kind = f.kind === "add" ? "add" as const : "partial" as const;
      const desc = (kind === "add" ? "Add" : "Trim") + " @ " + num(f.price) +
        " · avg " + num(avgEntry) + (left != null ? " · " + Math.round(100*left) + "% left" : "");
      return { kind, time:Date.parse(f.time), size:f.size, pct:trade.size > 0 ? (f.size / trade.size) * 100 : null, desc };
    });
  }, [trade]);
  const levels = useMemo<Level[]>(() => chartLevels(trade, draft), [
    trade,
    draft?.entryPrice,
    draft?.initialStop,
    draft?.initialTarget,
    draft?.exitPrice,
    dTpsKey,
  ]);

  // Bare: the trade as the Terminal draws it, a box from its entry; its own lines stay only as prices on the scale.
  const stop0 = currentStop(trade);
  const box = useMemo(() => {
    if (!bare || stop0 == null || stop0 === trade.entryPrice) return null;
    const on = trade.status === "open";
    return {
      side: trade.direction === "short" ? ("short" as const) : ("long" as const),
      entry: trade.entryPrice,
      stop: stop0,
      target: trade.targetSource === "default" ? null : trade.initialTarget ?? null,
      from: Date.parse(trade.entryTime) || null,
      open: on ? { size: Number(positionLedger(trade).openQty.toPrecision(8)), booked: bookedSoFar(trade)?.booked ?? null, initialStop: trade.initialStop ?? null, taken: takenParts(trade).map((p) => ({ price: p.price, time: Date.parse(p.time), pct: p.pct, pnl: p.pnl })), partials: [] } : null,
    };
  }, [bare, trade, stop0]);
  // The level the order was placed on, from the Terminal's ticket: a line behind the candles that names itself on hover.
  const placedOn = useMemo(() => entryContextLines(parseEntryContext(trade.entryContext)), [trade.entryContext]);
  const shownLevels = useMemo(() => (box ? levels.map((l) => (!l.faint && (l.color === "entry" || l.color === "stop" || l.color === "target") ? { ...l, hidden: true } : l)) : levels), [box, levels]);

  if (isLoading) {
    return (
      <Card className="border-card-border bg-card p-4">
        <p className="text-[12px] text-muted-foreground" data-testid="chart-loading">
          Loading the price path…
        </p>
      </Card>
    );
  }

  /*
   * No chart is two different situations.
   *
   * A futures trade or a ticker Binance does not list has nothing to draw and
   * nothing to apologise for — silence is right, and an error line on every
   * NQ row would be noise. But a feed that could not be REACHED is a broken
   * thing pretending to be an empty one, and rendering nothing there is how a
   * dead price feed stays invisible for a week. So the venue's own words get
   * printed, including which host said them.
   */
  const feedProblem = data?.feed?.lastError ?? data?.error ?? null;
  if (!data?.pair) {
    /*
     * No pair, and the trade looks like it should have one.
     *
     * Silence here was right while "no pair" meant a futures trade, which has
     * nothing to draw and nothing to apologise for. It stopped being right the
     * moment a crypto ticker could fail to resolve for reasons of its own — a
     * name on two books, a name on none — because then the page simply had no
     * chart section at all, which reads as a feature that does not exist
     * rather than a question with an answer.
     *
     * The server is the authority on this: it either found a book or it did
     * not, and it is the one that knows. Saying so, with the fix attached,
     * costs a line and saves the alternative, which is asking somebody why
     * their chart is missing.
     */
    if (!feedProblem && !trade.contract?.trim() && !trade.scalp) {
      return (
        <Card className="border-amber-500/40 bg-card p-4" data-testid="chart-no-pair">
          <p className="text-[12px] leading-snug text-amber-500">
            No chart: nothing here resolves “{trade.symbol}” to a market.
          </p>
          <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
            Either no venue lists it, or more than one book does and only you know which you
            traded. Point it at a book above and the chart, the outcome and the price path all
            follow.
          </p>
        </Card>
      );
    }
    if (!feedProblem) return null;
    return (
      <Card className="border-amber-500/40 bg-card p-4" data-testid="chart-feed-error">
        <p className="text-[12px] leading-snug text-amber-500">
          No chart: the price feed did not answer.
        </p>
        <p className="mt-1 font-mono text-[11px] leading-snug text-muted-foreground">
          {feedProblem}
        </p>
        <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
          Everything else on this trade is unaffected — the journal simply cannot read prices
          until the venue is reachable from the server.
        </p>
      </Card>
    );
  }

  const replaying = replay.on;
  // A replay plays the bars that were there when it began.
  const candles = replaying ? data.candles ?? NO_BARS : live;

  return (
    <Card className="min-w-0 border-card-border bg-card p-2 sm:p-4" data-testid="trade-chart">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <span className="font-mono text-foreground/80">{data.pair}</span>
        {/* Which book, because a perp and its spot pair are different prices
            and the answer to "did my stop get hit" depends on which one you
            were actually resting an order in. */}
        <span>
          {data.venue === "hyperliquid"
            ? "Hyperliquid perp"
            : data.market === "futures"
              ? "perp"
              : "spot"}
        </span>
        {/* Spot on a coin that HAS a perp is not a preference, it is a
            refusal — the perp book would not answer the server. Saying so
            here is the difference between a diagnosis and a mystery, and it
            matters: basis moves the two apart, so these candles are close to
            but not the prices your orders were resting among. */}
        {data.market !== "futures" && data.books?.futures === 0 && (
          <span className="text-amber-500" data-testid="chart-no-perp">
            perp book unreachable from the server
          </span>
        )}
        {/* The perp, but out of the published files rather than the live book.
            Worth saying: it is the right instrument, and it stops a day or so
            short of now, because the archive publishes a day at a time. */}
        {data.source === "archive" && (
          <span className="text-muted-foreground" data-testid="chart-from-archive">
            from the file archive
          </span>
        )}
        {/* The server could not read the book; this browser, on its own connection, could. */}
        {data.source === "browser" && (
          <span className="text-muted-foreground" data-testid="chart-from-browser">
            read by your browser
          </span>
        )}
        {/* The archive publishes a day at a time, so its last day is usually
            missing. Spot fills that gap when the coin has a spot pair — a
            labelled approximation within a fraction of a percent, and only
            for the bars after the archive stopped. */}
        {data.tail && (
          <span className="text-muted-foreground" data-testid="chart-spot-tail">
            spot after {dayOf(data.tail.from)}
          </span>
        )}
        {data.archiveShort && !data.tail && data.coveredTo != null && (
          <span className="text-amber-500" data-testid="chart-archive-short">
            archive ends {dayOf(data.coveredTo)}
          </span>
        )}
        {tf === "auto" && data.interval && <span>{data.interval} candles</span>}
        {isFetching && <span data-testid="chart-refetching">…</span>}

        <div className="ml-auto flex flex-wrap items-center gap-1 max-sm:w-full sm:[&>button]:min-h-7 max-sm:[&>button]:min-h-8 max-sm:[&>button]:grow max-sm:[&>button]:px-1" data-testid="chart-timeframes">
          {TIMEFRAMES.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setTf(f.id)}
              aria-pressed={tf === f.id}
              className={pill(tf === f.id)}
              data-testid={`chart-tf-${f.id}`}
            >
              {f.label}
            </button>
          ))}
          {/* The trade as it was lived: bar by bar, pausing on each decision. Not for a scalp, which has no path of its own. */}
          {!trade.scalp && candles.length > 0 && !replaying && (
            <button type="button" onClick={replay.start} className={`${pill(false)} flex items-center justify-center gap-1 sm:ml-1`} data-testid="button-replay">
              <Play className="hidden h-2.5 w-2.5 sm:block" /> Replay
            </button>
          )}
        </div>
      </div>

      {trade.targetSource === "default" && !draft && !replaying && <span className="text-xs text-muted-foreground">No recorded TP · synthetic target hidden</span>}
      {replaying && <ReplayBar replay={replay} />}

      {candles.length === 0 ? (
        /* A timeframe with nothing in it must not take the buttons down with
           it — otherwise one wrong click leaves you with no way back. */
        <p className="py-8 text-center text-[12px] text-muted-foreground" data-testid="chart-empty">
          No candles at this timeframe.
        </p>
      ) : (
        <Candles
          tradeId={trade.id}
          interval={data.interval ?? "1h"}
          held={isPlaceholderData}
          candles={candles}
          levels={replaying ? replay.levels : shownLevels}
          onLevel={replaying ? undefined : onLevel}
          planBox={replaying ? null : box}
          direction={trade.direction}
          entryMs={new Date(trade.entryTime).getTime()}
          exitMs={trade.exitTime ? new Date(trade.exitTime).getTime() : null}
          fills={fillMarks}
          // Opened closed in on the trade, with the drawings made on this market in the Terminal.
          startAt={new Date(trade.entryTime).getTime()}
          keys={chartKeys}
          endAt={trade.exitTime ? new Date(trade.exitTime).getTime() : null}
          drawingsKey={bare ? undefined : data.pair ?? trade.symbol}
          drawingsBar={false}
          context={placedOn.length ? placedOn : undefined}
          visibleUntil={replaying ? replay.untilMs : null}
          events={replaying ? replay.shown : undefined}
        />
      )}
      {v5 && !replaying && fillMarks.length > 0 && <details className="mt-2 text-xs">
        <summary className="cursor-pointer py-1 text-muted-foreground">Adds and trims · {fillMarks.length}</summary>
        <ol className="divide-y tabular-nums">{fillMarks.map((f,i)=><li className="flex flex-wrap gap-x-3 py-1.5" key={i}>
          <time className="text-muted-foreground">{new Date(f.time).toLocaleString()}</time><span>{f.desc}</span>
        </li>)}</ol>
      </details>}
    </Card>
  );
}

type LazyMarks = Pick<ISeriesMarkersPluginApi<Time>, "setMarkers">;
/** Marks on a series, set up only once there is one to show: an empty set still costs a little on every frame of a move. */
function lazyMarks(series: ISeriesApi<any>): LazyMarks {
  let made: ISeriesMarkersPluginApi<Time> | null = null;
  return {
    setMarkers(marks) {
      if (!made && !marks.length) return;
      made ??= createSeriesMarkers(series, []);
      made.setMarkers(marks);
    },
  };
}

/**
 * The same bars, but a tick of the forming bar is passed on at most every `ms`: for work done over all of them.
 * A bar added, a page of history or another market is passed on at once.
 */
function useSlowBars(candles: Candle[], ms = 1500): Candle[] {
  const kept = useRef({ bars: candles, at: 0 });
  const [, bump] = useState(0);
  const k = kept.current;
  const n = candles.length;
  const tickOnly = k.bars !== candles && k.bars.length === n && n > 0 && k.bars[0].t === candles[0].t && k.bars[n - 1].t === candles[n - 1].t;
  const due = tickOnly ? k.at + ms - performance.now() : 0;
  if (k.bars !== candles && due <= 0) kept.current = { bars: candles, at: performance.now() };
  useEffect(() => {
    if (kept.current.bars === candles) return;
    const id = setTimeout(() => bump((x) => x + 1), Math.max(0, due));
    return () => clearTimeout(id);
  }, [candles]); // eslint-disable-line react-hooks/exhaustive-deps
  return kept.current.bars;
}

/**
 * The chart itself, kept in its own component so its lifetime is the canvas's
 * lifetime: it mounts once there is something to draw and the engine is torn
 * down when it goes, rather than a chart object outliving the element it was
 * given.
 */
export function Candles({
  tradeId,
  interval,
  candles,
  levels,
  onLevel,
  onLevelClick,
  direction,
  entryMs,
  exitMs,
  loadPage,
  seriesKey,
  zoomKey, zoomMemory, clean, onMaximize,
  held = false,
  height = HEIGHT,
  entryActions,
  visibleUntil,
  events,
  fills,
  drawingsKey,
  drawingsBar = true,
  endAt,
  context: contextIn,
  fitContext = false,
  sourceName,
  contextMarks,
  onContextPick,
  band,
  quietTrend = false,
  inspectFib = false,
  bandMarkSize = 1,
  overBand,
  overCurves,
  assistPick, assistDrawings, assistHistory,
  labelAll,
  rOnly,
  squeeze,
  volume,
  structure,
  profile,
  aiSetup,
  planBox,
  keptBoxes,
  onSetUp,
  coachDrawings,
  position,
  onFitPosition,
  positions,
  keptFull,
  ifThen,
  ifThenMarks,
  onContextHover,
  onPick,
  onManage,
  onBoxClick,
  startAt,
  vwap,
  vwapFrom = "day",
  candleStyle = "normal",
  indicatorsMenu,
  onHideIndicator,
  alerts,
  rulesCoin,
  snapRef,
  flow,
  positioning,
  studies,
  days: daysIn,
  keys,
  link,
}: {
  /** The trade whose candle route pages history. Omit it and pass `loadPage`. */
  tradeId?: number;
  interval: string;
  candles: Candle[];
  levels: Level[];
  onLevel?: (field: LevelField, price: number, done: boolean, tradeId?: number) => void;
  onLevelClick?: (field: LevelField) => void;
  direction?: string;
  /** Where to mark the entry and exit. Omitted, nothing is marked. */
  entryMs?: number | null;
  exitMs?: number | null;
  /** History for a chart that is not a trade's — the terminal's, by symbol. */
  loadPage?: (before: number) => Promise<{ candles?: Candle[] }>;
  /** What "a new set of bars" means when there is no trade id: the symbol. */
  seriesKey?: string;
  zoomKey?: string;
  clean?: boolean;
  onMaximize?: () => void;
  zoomMemory?: Map<string,{ spacing: number; offset: number }>;
  /** The bars are still the ones shown before (another market's or timeframe's), kept up until the asked ones are in. */
  held?: boolean;
  height?: number;
  /**
   * Buttons that ride the entry line — "+TP" and "+SL", the way a charting
   * terminal offers them — so a bracket is added where the entry is and
   * dragged from there, rather than typed. Each is offered only until it
   * exists.
   */
  entryActions?: { price: number; hasTp: boolean; hasSl: boolean; onTp: () => void; onSl: () => void } | null;
  /** The replay: only bars up to this instant are drawn, and the view follows the last of them. */
  visibleUntil?: number | null;
  /** The replay's events so far, marked on the bars they fell in. */
  events?: ReplayEvent[];
  /** Adds and takes, marked on their bars outside the replay; several on one bar are one mark with a count. */
  fills?: { kind: "add" | "partial"; time: number; size: number; pct?: number | null; desc?:string }[];
  /** Turns on the drawing tools, with the drawings kept under this key (the symbol). */
  drawingsKey?: string;
  /** Lines and zones behind the trade's own: the coaches' levels. Never dragged. */
  context?: ContextLevel[];
  /** A single coach post can bring nearby levels into the candle range. */
  fitContext?: boolean;
  /** Where a level comes from, by its `src`, for its hover card: a coach's name, an indicator's. */
  sourceName?: (src: string) => string;
  /** Coach trades on this market: an arrow at the bar each was opened in. */
  contextMarks?: { at: number; price: number; long: boolean; text: string; color: string; pick?: ContextLevel }[];
  /** A click on one of the context levels (or inside one of its zones). */
  /** A coach's level or mark clicked; with where the click was on the page, for a card beside it. */
  onContextPick?: (l: ContextLevel, at?: { x: number; y: number }) => void;
  /** Draw the trend band: EMAs 13, 25 and 32, coloured by how they are stacked. */
  band?: boolean;
  /** How big the band's flip and pullback marks are drawn: 1 is normal, 0 leaves them out. */
  bandMarkSize?: number;
  quietTrend?: boolean;
  inspectFib?: boolean;
  /** Another timeframe's band laid over this chart, stepped onto its bars: `ms` is that timeframe's bar length. Bolder than the chart's own. */
  overBand?: { ms: number; points: BandPoint[]; label?: string } | null;
  assistDrawings?: (symbol:string,json:string) => void;
  assistHistory?: (older:Candle[]) => void;
  assistPick?: import("@/components/terminal/retracement-assist").AssistPick;
  /** Averages of other timeframes as they moved, each stepped onto this chart's bars and named on the price scale. */
  overCurves?: { color?: string; label: string; ms: number; dotted?: boolean; fade?: number; points: { t: number; v: number }[] }[] | null;
  /** Name every level at the right edge, the far and faint ones too. */
  labelAll?: boolean;
  /** An open position's figures in R, no dollars: managed on R and structure. */
  rOnly?: boolean;
  /** Tint the stretches where the 100, 200 and 300 averages have come together (Haven compression) and mark the way out. */
  squeeze?: boolean;
  /** Volume under the candles, coloured by the candle, where the feed gives it. */
  volume?: boolean;
  /**
   * Structure MAs: the 100, 200 (SMMA 99) and 300, and the 4h 200 from the
   * 4h chart's own points (left out at 4h and above). Omitted, none drawn.
   */
  structure?: { h4: { t: number; v: number }[] | null } | null;
  /** The volume profile of the bars on screen, on the right: grey rows, the value area stronger, an orange POC. */
  profile?: boolean;
  /** The chat's version of the setup: a box beside the trader's drawn position, and the levels it named. */
  aiSetup?: AiSetup | null;
  /** The order ticket's trade (or the trade picked to manage), drawn as a position box just past the last candle. */
  planBox?: { side: "long" | "short"; entry: number; stop: number; target: number | null; from?: number | null; was?: { entry: number; stop: number; target: number | null } | null; open?: import("./trade-box-shade").TradeBox["open"]; tag?: import("./trade-box-shade").TradeBox["tag"] } | null;
  /** The other trades kept on the chart (their eye on): each its own lighter box. */
  keptBoxes?: { side: "long" | "short"; entry: number; range?: { lo: number; hi: number } | null; stop: number; target: number | null; from?: number | null; was?: { entry: number; stop: number; target: number | null } | null; open?: import("./trade-box-shade").TradeBox["open"]; tag?: import("./trade-box-shade").TradeBox["tag"] }[];
  /** The dollar button on a selected long or short: hand the drawn trade to the order ticket. */
  onSetUp?: (p: DrawnPosition) => void;
  /** What a coach drew on his own chart: trendlines, arrows, paths, timed boxes and labels. */
  coachDrawings?: ChartDrawing[];
  /** A trade as a box: entry to target and entry to stop, over the time it ran. Its prices are kept in view. */
  position?: ChartPosition | null;
  onFitPosition?: () => void;
  /** More trades' boxes, each from its fill to where it ended (or the last candle while it runs). */
  positions?: ChartPosition[];
  /** Draw the kept boxes full, not dimmer: none of them is the one in focus. */
  keptFull?: boolean;
  /** A coach's "this, then that": the level with its condition written on it and an arrow to where it leads. */
  ifThen?: IfThen[];
  /** Prices a line of his notes names that are not levels: a moving average where it stands now. */
  ifThenMarks?: IfThenMark[];
  /** The level under the pointer, or null when it leaves. */
  onContextHover?: (l: ContextLevel | null) => void;
  /** While given, a click on the chart hands back its time (seconds) and price: a partial profit being placed. */
  onPick?: ((time: number, price: number) => void) | null;
  /** A double click on the chart's pane: its price and where on the screen, to manage a running trade there. */
  onManage?: ((price: number, clientX: number, clientY: number, boxId: number | null) => void) | null;
  /** A click on a trade waiting to fill: pick it. */
  onBoxClick?: ((id: number) => void) | null;
  /** Ms: a new set of bars opens with this instant at the left, not fitted whole. */
  startAt?: number | null;
  /** Ms, with startAt: the view opens closed in on startAt..endAt (a trade from its entry to its exit), a few bars either side. */
  endAt?: number | null;
  /** With drawingsKey: false shows the drawings without the tool column beside the chart. */
  drawingsBar?: boolean;
  /** The session VWAP (UTC day), dotted blue as on his TradingView; below the daily chart only. */
  vwap?: boolean;
  /** Where the VWAP starts again: each UTC day (the default), each week from Monday, or each month. */
  vwapFrom?: VwapFrom;
  /** Candles as they are, Heikin Ashi, or coloured by RSI. */
  candleStyle?: CandleStyle;
  /** The right-click menu's "Hide indicators": whether they are hidden, and the switch. */
  indicatorsMenu?: { hidden: boolean; toggle: () => void };
  /** Right-clicked on an indicator's line: the menu offers to hide that one indicator. */
  onHideIndicator?: (k: ChartIndicator) => void;
  /** Price alerts from the right-click menu: "Add alert" asks what it is for, "Remove alert" on an alert's line. Offered only where this is given. */
  alerts?: { add: (price: number, text: string) => Promise<void>; remove: (price: number) => void };
  /** A Hyperliquid market: a Fib on it can follow the high and alert, from its panel or the right-click menu. */
  rulesCoin?: string;
  /** Filled with a function that takes a picture of the chart and lists what was drawn on it, for the chat. */
  snapRef?: { current: null | (() => { canvas: HTMLCanvasElement | null; drawings: { kind: string; points: { time: number; price: number }[]; text?: string }[]; from: number | null; to: number | null }) };
  /**
   * Market flow in panes under the price: open interest with its change by
   * who opened or closed, and CVD with live liquidations; the liquidation map
   * as faint bands on the price. Omitted, none drawn.
   */
  flow?: { data: FlowData | null; liqs: LiqEvent[]; oi: boolean; cvd: boolean; map: boolean; est?: boolean } | null;
  /**
   * Positioning summed across exchanges (Coinalyze), each in a pane under the
   * flow panes: aggregated CVD, taker delta, the OI-weighted long/short ratio,
   * net longs and net shorts. Omitted, none drawn.
   */
  positioning?: { data: PositioningData | null; panes: Record<PosPane, boolean> } | null;
  /** The common studies that are on: EMAs, Bollinger bands, and RSI, MACD and the stochastic in panes under all others. */
  studies?: StudiesOn;
  /** Each day's lean the coaches called: a strip just above the dates. */
  days?: DayMark[];
  /** The keys' timeframes and symbol search (typed "15" then Enter; a letter). */
  keys?: ChartKeysOpts;
  /** Charts of one group show each other's crosshair time (the terminal's multi-chart layout). */
  link?: string;
}) {
  const { theme } = useTheme();
  const focusLayout = useLayout().version === "v5";
  const axisGap = focusLayout ? 24 : 15;
  const hostRef = useRef<HTMLDivElement>(null);
  const { toast } = useToast();
  /** How many decimals this instrument is quoted to, so the copy is exact. */
  const copyPrice = (price: number) => {
    const text = price.toFixed(digitsFor(price));
    const said = () =>
      toast({ title: `Copied ${text}`, });
    /*
     * The async clipboard needs a secure context, which a LAN address is not.
     * The old execCommand path still works there, and silently copying
     * nothing would be the worst of the three outcomes.
     */
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(said, () => fallbackCopy(text) && said());
    } else if (fallbackCopy(text)) {
      said();
    }
  };
  /* Read by the autoscale provider, which is installed once and must always
     see the current levels rather than the ones that existed at mount. */
  const levelsRef = useRef(levels);
  levelsRef.current = levels;
  const positionRef = useRef(position);
  positionRef.current = position;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const onManageRef = useRef(onManage);
  onManageRef.current = onManage;
  const onBoxClickRef = useRef(onBoxClick);
  onBoxClickRef.current = onBoxClick;
  const startAtRef = useRef(startAt);
  startAtRef.current = startAt;
  const endAtRef = useRef(endAt);
  endAtRef.current = endAt;
  /* Same reason: the pointer handlers are attached to a div that outlives any
     one render, and a stale handler would drag the level the trade had when
     the chart mounted. */
  const onLevelRef = useRef(onLevel);
  onLevelRef.current = onLevel;
  /** Which line is under the pointer, while a drag is in flight. */
  const dragRef = useRef<{
    field: LevelField;
    tradeId?: number;
    /** Its place among the trade's lines, which are drawn afresh as the box follows the pointer. */
    index: number;
    /** Where it is held now. */
    price?: number;
    /** Set once the pointer has travelled DRAG_SLOP, so a press-and-release writes nothing. */
    moved: boolean;
    /** Where the press began, to tell a drag from a hand that is not quite still. */
    startY: number;
  } | null>(null);
  /** Whether panning is currently given up in favour of a handle. */
  const armedRef = useRef(false);
  const readoutRef = useRef<HTMLSpanElement>(null);
  /*
   * History fetched by scrolling, kept out of React state on purpose: it is
   * appended to a canvas, nothing renders from it, and putting it in state
   * would re-run every effect in this component on each page.
   */
  const olderRef = useRef<Candle[]>([]);
  // How many older bars were paged in: the overlays count bars as the chart does, so they need to know.
  const [olderN, setOlderN] = useState(0);
  const loadingRef = useRef(false);
  /** Binance had nothing before the earliest bar — stop asking. */
  const exhaustedRef = useRef(false);
  /** Charts already replaced, not yet taken apart. */
  const gone = useRef<IChartApi[]>([]);
  // Keep the owner's zoom per tab for this session, and where a drag left the chart. A wheel zoom moves the latest bar
  // too, but nobody asked it to: that reopens on the latest candle. Never carry a price scale between markets.
  useEffect(() => {
    const host = hostRef.current;
    if (!zoomKey || !zoomMemory || !host) return;
    const now = () => {
      const ts = api.current?.chart.timeScale();
      return ts ? { spacing: ts.options().barSpacing, offset: ts.scrollPosition() } : null;
    };
    let before: number | undefined;
    let held: ReturnType<typeof now> = null;
    let panned = false;
    const wheel = () => {
      before ??= now()?.spacing;
      panned = false;
    };
    const down = () => {
      held = now();
      before ??= held?.spacing;
    };
    const up = () => {
      const at = now();
      if (held && at && at.spacing === held.spacing && Math.abs(at.offset - held.offset) > 0.5) panned = true;
      held = null;
    };
    host.addEventListener("wheel", wheel, { capture: true, passive: true });
    host.addEventListener("pointerdown", down, { capture: true, passive: true });
    window.addEventListener("pointerup", up, { capture: true, passive: true });
    return () => {
      host.removeEventListener("wheel", wheel, { capture: true });
      host.removeEventListener("pointerdown", down, { capture: true });
      window.removeEventListener("pointerup", up, { capture: true });
      // The chart as it is on leaving: the one of the first market is made after this effect has run.
      const at = now();
      if (before == null || !at || !Number.isFinite(at.spacing) || !Number.isFinite(at.offset) || (at.spacing === before && !panned)) return;
      zoomMemory.delete(zoomKey);
      zoomMemory.set(zoomKey, { spacing: at.spacing, offset: panned ? at.offset : 0 });
      if (zoomMemory.size > 48) zoomMemory.delete(zoomMemory.keys().next().value!);
    };
  }, [zoomKey,zoomMemory]);
  const api = useRef<{
    chart: IChartApi;
    series: ISeriesApi<"Candlestick">;
    markers: LazyMarks;
    lines: IPriceLine[];
    contextLines: IPriceLine[];
    /** What each context line asks of the price scale, before the scale is thinned. */
    contextWant?: { price: number; want: boolean; rank: number }[];
    zones: ZoneShade;
    bandLines: ISeriesApi<"Line">[];
    bandFill: BandFill;
    overLines: ISeriesApi<"Line">[];
    overFill: BandFill;
    bandMarks: LazyMarks;
    squeezeTint: ISeriesApi<"Histogram">;
    squeezeMarks: LazyMarks;
    colors: ReturnType<typeof palette>;
    /** Which window is on screen, so a refetch of the same bars doesn't refit. */
    shape: string;
    /** The bars last drawn: where they began and ended, how many, and what else the marks were drawn from. */
    drawn?: { first: number; last: number; n: number; step: number; before: string; rest: unknown[] };
    /** When the indicators over the bars were last redrawn. */
    indAt?: number;
  } | null>(null);
  const indTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const redrawInd = useRef<() => void>(() => {});
  useEffect(() => () => void (indTimer.current && clearTimeout(indTimer.current)), []);
  /* Bumped when the engine is rebuilt, so the drawing pass below knows to run
     again against the new chart rather than against a removed one. */
  const [epoch, setEpoch] = useState(0);
  // A line held while the market changes is let go unsaved: its price is the other market's.
  useLayoutEffect(() => {
    dragRef.current = null;
  }, [seriesKey, tradeId]);
  // What he took off this market's chart with the eye on its hover card.
  const hiddenOnChart = useChartHidden(drawingsKey ?? seriesKey);
  const hiddenSig = hiddenOnChart.list.map((x) => x.id).join(",");
  const context = useMemo(() => (contextIn && hiddenSig ? contextIn.filter((l) => !hiddenOnChart.has(levelId(l))) : contextIn), [contextIn, hiddenSig]); // eslint-disable-line react-hooks/exhaustive-deps
  const fitRef = useRef(fitContext ? context : undefined);
  fitRef.current = fitContext ? context : undefined;
  const days = hiddenOnChart.has(DAYS_ID) ? undefined : daysIn;
  /** The level that was clicked: its card stays, says what it is and how far, hides it, and opens the whole context. Hovering shows nothing, the line already carries its label. */
  const [hoverLvl, setHoverLvl] = useState<{ l: ContextLevel; x: number; y: number; cx: number; cy: number } | null>(null);
  const hoverLvlRef = useRef<ContextLevel | null>(null);
  const hoverOff = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  const drawings = useChartDrawings(api.current, epoch, drawingsKey, () => bars(), assistDrawings);
  const drawingsRef = useRef(drawings);
  drawingsRef.current = drawings;
  useEffect(() => {
    if (!clean || !drawings?.drawingsVisible()) return;
    drawings.setDrawingsVisible(false);
    return () => { drawings.setDrawingsVisible(true); };
  },[clean,drawings]);
  if (snapRef)
    snapRef.current = () => {
      const a = api.current;
      const range = a?.chart.timeScale().getVisibleRange();
      return {
        canvas: a ? a.chart.takeScreenshot() : null,
        drawings: (drawingsRef.current?.drawings() ?? []).map((d: any) => ({
          kind: String(d.kind),
          points: (d.points ?? []).map((p: any) => ({ time: Number(p.time), price: Number(p.price) })),
          ...(typeof d.style?.text === "string" && d.style.text ? { text: d.style.text } : {}),
          ...(d.style?.stopLevel != null ? { stopLevel: Number(d.style.stopLevel) } : {}),
          ...(d.style?.profitLevel != null ? { profitLevel: Number(d.style.profitLevel) } : {}),
        })),
        from: range ? Number(range.from) : null,
        to: range ? Number(range.to) : null,
      };
    };
  /*
   * Where the entry line is, in pixels, for the buttons that sit on it. The
   * engine has no event for "the price scale moved", so this is polled —
   * cheaply, a few times a second, and only while there are buttons to place.
   */
  const [actionY, setActionY] = useState<number | null>(null);
  // +TP and +SL show only while the pointer is near the entry line: the rest of the time they would sit on the chart for nothing.
  const [nearEntry, setNearEntry] = useState(false);
  const nearEntryRef = useRef(false);
  const actionYRef = useRef<number | null>(null);
  actionYRef.current = actionY;
  const markNear = (y: number | null) => {
    const on = y != null && actionYRef.current != null && Math.abs(y - actionYRef.current) < 28;
    if (on === nearEntryRef.current) return;
    nearEntryRef.current = on;
    setNearEntry(on);
  };
  const actionPrice = entryActions?.price ?? null;
  useEffect(() => {
    if (actionPrice == null) {
      setActionY(null);
      return;
    }
    const place = () => {
      const y = api.current?.series.priceToCoordinate(actionPrice);
      const next = y == null ? null : Math.round(Number(y));
      setActionY((was) => (was === next ? was : next));
    };
    place();
    const id = window.setInterval(place, 150);
    return () => window.clearInterval(id);
  }, [actionPrice, epoch]);

  /*
   * A new timeframe is a new set of bars, so the pages scrolled into on the
   * old one are meaningless — and prepending 1m history to 4h candles would
   * draw a chart that is simply wrong. Declared before the drawing effect so
   * it runs first on the commit where both change.
   */
  /** Bumped with every new set of bars, so a page fetched for the old one is dropped. */
  const generationRef = useRef(0);
  useEffect(() => {
    olderRef.current = [];
    setOlderN(0);
    exhaustedRef.current = false;
    generationRef.current += 1;
    // A fetch still in flight belongs to the old timeframe; it must not hold
    // the loader shut for the new one either.
    loadingRef.current = false;
    // Bricks have no pages, and the bars paged in before are no part of them.
  }, [tradeId, seriesKey, interval, held, candleStyle === "renko"]); // eslint-disable-line react-hooks/exhaustive-deps
  // The window moves on a bar at a time: what leaves its front joins the pages before it.
  const slidFrom = useRef(candles);
  useEffect(() => {
    const was = slidFrom.current;
    slidFrom.current = candles;
    const next = keepSlid(olderRef.current, was, candles);
    if (next === olderRef.current) return;
    olderRef.current = next;
    setOlderN(next.length);
  }, [candles]);

  /** Everything drawn: pages scrolled into, then the trade's own window — cut at the replay's clock when there is one. */
  /** A tick on a series' last bar. The chart refuses a time older than what it holds: false then, and the caller draws the series whole. */
  const tick = (move: () => void) => {
    try {
      move();
      return true;
    } catch {
      return false;
    }
  };
  // What bars() reads: the latest render's, so a drawing that keeps the function never draws with an old price.
  const shownNow = useRef({ candles, until: visibleUntil });
  shownNow.current = { candles, until: visibleUntil };
  // Asked for by every overlay on every tick: put together once for the same pages, candles and replay clock.
  const barsKept = useRef<{ older: Candle[]; candles: Candle[]; until: number | null | undefined; out: Candle[] } | null>(null);
  const bars = () => {
    const { candles, until } = shownNow.current;
    const kept = barsKept.current;
    if (kept && kept.older === olderRef.current && kept.candles === candles && kept.until === until) return kept.out;
    const older = olderThan(olderRef.current, candles);
    const all = older.length ? [...older, ...candles] : candles;
    const out = until == null ? all : all.filter((k) => k.t <= until);
    barsKept.current = { older: olderRef.current, candles, until, out };
    return out;
  };
  /** Which bars these are, the forming one's prices left out: the same from tick to tick, new with a bar, a page or a market. */
  const settledSig = (list: Candle[]) => {
    const prev = list[list.length - 2];
    return `${list.length}|${list[0]?.t}|${list[list.length - 1]?.t}|${prev ? `${prev.o}|${prev.h}|${prev.l}|${prev.c}|${prev.v}` : ""}|${seriesKey ?? tradeId}|${interval}`;
  };

  /** The bars as the chart holds them, for the overlays: their bar numbers are the chart's own. */
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const drawnBars = useMemo(() => bars(), [candles, olderN, visibleUntil]);
  useEffect(() => {
    assistHistory?.(olderRef.current);
  },[assistHistory,olderN,interval,seriesKey,held]);
  // What is worked out over every bar (averages, the profile, flow) follows a tick a moment later, not on each one.
  const slowBars = useSlowBars(candles);
  // Every chart says when it is being moved, so what can wait (a live tick, see useLiveKlines) does.
  useEffect(() => {
    const a = api.current;
    const el = hostRef.current;
    if (!a || !el) return;
    const ts = a.chart.timeScale();
    let down = false;
    const press = () => {
      down = true;
    };
    const lift = () => {
      down = false;
    };
    const drag = () => {
      if (down) chartMoved();
    };
    ts.subscribeVisibleLogicalRangeChange(chartMoved);
    el.addEventListener("wheel", chartMoved, { passive: true });
    el.addEventListener("pointerdown", press, { passive: true });
    el.addEventListener("pointermove", drag, { passive: true });
    window.addEventListener("pointerup", lift, { passive: true });
    window.addEventListener("pointercancel", lift, { passive: true });
    return () => {
      ts.unsubscribeVisibleLogicalRangeChange(chartMoved);
      el.removeEventListener("wheel", chartMoved);
      el.removeEventListener("pointerdown", press);
      el.removeEventListener("pointermove", drag);
      window.removeEventListener("pointerup", lift);
      window.removeEventListener("pointercancel", lift);
    };
  }, [epoch]);

  /** The trend band over everything drawn, or nothing when it is switched off. */
  const bandRef = useRef(band);
  bandRef.current = band;
  const markSizeRef = useRef(bandMarkSize);
  markSizeRef.current = bandMarkSize;
  const quietRef = useRef(quietTrend);
  quietRef.current = quietTrend;
  const drawBand = () => {
    const a = api.current;
    if (!a) return;
    const strength = quietRef.current ? 0.62 : 1;
    const pts = bandRef.current ? trendBand(bars()) : [];
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    a.bandLines[0].setData(pts.map((p) => ({ time: time(p.t), value: p.e13, color: withAlpha(bandColor(p.dir), strength * (p.dir ? 0.9 : 0.5)) })));
    a.bandLines[1].setData(pts.map((p) => ({ time: time(p.t), value: p.e25, color: withAlpha(bandColor(p.dir), strength * (p.dir ? 0.45 : 0.25)) })));
    a.bandLines[2].setData(pts.map((p) => ({ time: time(p.t), value: p.e32, color: withAlpha(bandColor(p.dir), strength * (p.dir ? 0.35 : 0.2)) })));
    a.bandFill.set(pts.map((p) => ({ time: time(p.t), a: p.e13, b: p.e32, color: withAlpha(bandColor(p.dir), strength * (p.dir ? 0.12 : 0.04)) })));
    // Its marks: an arrow where the trend flips, a dot where a pullback to the 13 held, a faint dot where it only touched.
    a.bandMarks.setMarkers(
      (bandRef.current && markSizeRef.current > 0 ? bandSignals(bars()) : []).map((m) => ({
        time: time(m.t),
        position: m.dir === 1 ? "belowBar" : "aboveBar",
        shape: m.kind === "flip" ? (m.dir === 1 ? "arrowUp" : "arrowDown") : "circle",
        color: faded(bandColor(m.dir), m.kind === "touch" ? 0.35 : 1),
        size: (m.kind === "flip" ? 1 : 0.5) * markSizeRef.current,
      })),
    );
  };

  /** Another timeframe's band over this chart: each bar takes that timeframe's last finished bar, the forming one for the newest bars. */
  const labelAllRef = useRef(labelAll);
  labelAllRef.current = labelAll;
  const overRef = useRef(overBand);
  overRef.current = overBand;
  const curvesRef = useRef(overCurves);
  curvesRef.current = overCurves;
  /** The curves' lines, made as many as are asked for and kept, emptied when not wanted. */
  const curveLines = useRef<{ chart: unknown; lines: ISeriesApi<"Line">[] }>({ chart: null, lines: [] });
  const drawCurves = () => {
    const a = api.current;
    if (!a) return;
    if (curveLines.current.chart !== a.chart) curveLines.current = { chart: a.chart, lines: [] };
    const pool = curveLines.current.lines;
    const want = curvesRef.current ?? [];
    const drawn = want.length ? bars() : [];
    const barMs = barMsOf(interval);
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    while (pool.length < want.length)
      pool.push(a.chart.addSeries(LineSeries, { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null, lineWidth: 1 }));
    pool.forEach((s, i) => {
      const c = want[i];
      if (!c) {
        s.setData([]);
        s.applyOptions({ title: "", lastValueVisible: false });
        return;
      }
      // Finer than the chart's bars: read at each chart bar's close; coarser: held flat across its own bar, as on its chart.
      const v = stepOnto(drawn, barMs, c.points, c.ms);
      const color = faded(c.color ?? "#B2B5BE", Math.max(0.2, c.fade ?? 0.85));
      s.applyOptions({ color, lineStyle: c.dotted ? LineStyle.Dotted : LineStyle.Solid });
      s.setData(drawn.flatMap((k, j) => (Number.isFinite(v[j]) ? [{ time: time(k.t), value: v[j] }] : [])));
    });
  };
  // The owner's line styles; the band's colours are read by bandColor, so they are set before anything draws.
  const looks = useLineLooks();
  const looksRef = useRef<LineLooks>(looks);
  looksRef.current = looks;
  BAND.up = looks.bandUp.color;
  BAND.down = looks.bandDown.color;
  BAND.chop = looks.bandChop.color;
  const drawOver = () => {
    const a = api.current;
    if (!a) return;
    const want = overRef.current;
    const drawn = want?.points.length ? bars() : [];
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    const step = (pick: (p: BandPoint) => number) => (want ? stepOnto(drawn, barMsOf(interval), want.points.map((p) => ({ t: p.t, v: pick(p) })), want.ms) : []);
    const e13 = step((p) => p.e13);
    const e25 = step((p) => p.e25);
    const e32 = step((p) => p.e32);
    const pts = drawn
      .map((k, i) => ({ t: k.t, e13: e13[i], e25: e25[i], e32: e32[i] }))
      .filter((p) => Number.isFinite(p.e13))
      .map((p) => ({ ...p, dir: (p.e13 > p.e25 && p.e25 > p.e32 ? 1 : p.e13 < p.e25 && p.e25 < p.e32 ? -1 : 0) as 1 | -1 | 0 }));
    a.overLines[0].setData(pts.map((p) => ({ time: time(p.t), value: p.e13, color: bandColor(p.dir) })));
    a.overLines[1].setData(pts.map((p) => ({ time: time(p.t), value: p.e25, color: faded(bandColor(p.dir), 0.6) })));
    a.overLines[2].setData(pts.map((p) => ({ time: time(p.t), value: p.e32, color: faded(bandColor(p.dir), 0.6) })));
    a.overFill.set(pts.map((p) => ({ time: time(p.t), a: p.e13, b: p.e32, color: faded(bandColor(p.dir), p.dir ? 0.2 : 0.08) })));
  };

  /** The compression tint and its marks: an arrow on the way out, a faint dot where a break came straight back. */
  const squeezeRef = useRef(squeeze);
  squeezeRef.current = squeeze;
  const drawSqueeze = () => {
    const a = api.current;
    if (!a) return;
    const c = squeezeRef.current ? compression(bars()) : { times: [], marks: [] };
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    a.squeezeTint.setData(c.times.map((t) => ({ time: time(t), value: 1 })));
    a.squeezeMarks.setMarkers(
      c.marks.map((m) => ({
        time: time(m.t),
        position: m.dir === 1 ? "belowBar" : "aboveBar",
        shape: m.kind === "exit" ? (m.dir === 1 ? "arrowUp" : "arrowDown") : "circle",
        color: faded(SQUEEZE, m.kind === "exit" ? 1 : 0.5),
        size: m.kind === "exit" ? 1 : 0.5,
      })),
    );
  };

  /**
   * Scrolled off the left edge — go and get the bars that were never asked for.
   *
   * The chart opens on the trade, which is right, but a chart that cannot be
   * scrolled back is a screenshot. Rather than loading every bar Binance holds
   * up front for a view nobody may look at, history arrives a page at a time,
   * and the visible range is shifted by exactly the number of bars prepended
   * so the candles under the cursor stay under the cursor.
   */
  async function loadOlder() {
    const a = api.current;
    // Bars kept up for another market or timeframe are not the ones to page back from.
    if (!a || held || loadingRef.current || exhaustedRef.current) return;
    const drawn = bars();
    if (drawn.length === 0) return;
    loadingRef.current = true;
    const generation = generationRef.current;
    try {
      const page = loadPage
        ? await loadPage(drawn[0].t - 1)
        : await fetchCandlePage(tradeId ?? 0, interval, drawn[0].t - 1);
      // The timeframe (or the trade) changed while this was in flight:
      // prepending it would draw the old bars over the new series.
      if (generation !== generationRef.current) return;
      const older = (page.candles ?? []).filter((k) => k.t < drawn[0].t);
      if (older.length === 0) {
        exhaustedRef.current = true;
        return;
      }
      olderRef.current = [...older, ...olderRef.current];
      setOlderN(olderRef.current.length);
      const ts = a.chart.timeScale();
      const was = ts.getVisibleLogicalRange();
      a.series.setData(styleCandles(bars(), candleStyle));
      drawBand();
      drawSqueeze();
      drawOver();
      drawVolume();
      drawStructure();
      drawVwap();
      drawFlow();
      if (was) ts.setVisibleLogicalRange({ from: was.from + older.length, to: was.to + older.length });
    } catch {
      // A failed page is a page you can ask for again by scrolling; there is
      // nothing to say and nothing to undo.
    } finally {
      if (generation === generationRef.current) loadingRef.current = false;
    }
  }

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const colors = palette(host);
    const chart = createChart(host, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: colors.bg },
        textColor: colors.text,
        fontFamily: PRICE_FONT,
        fontSize: 11,
        panes: { separatorColor: colors.grid, separatorHoverColor: colors.grid },
      },
      // A plain background: the levels are the lines that matter.
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      rightPriceScale: { borderColor: colors.grid, scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { borderColor: colors.grid, timeVisible: true, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
      // The glide and the wheel zoom are our own (chart-glide), shorter and smoother than the chart's.
      kineticScroll: { mouse: false, touch: false },
      handleScale: GLIDE_SCALE,
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: colors.up,
      downColor: colors.down,
      borderUpColor: colors.up,
      borderDownColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
      // The series' own last-price line would land a second unlabelled line
      // among the four that mean something. The axis value stays.
      priceLineVisible: false,
      /*
       * The levels are part of the vertical range, not decoration on top of
       * it. A target that was never reached must still be on the chart, or it
       * quietly answers "how far away was it" with "off the top" — which is
       * the version of the trade where you left nothing on the table.
       */
      autoscaleInfoProvider: stillWhileHeld<AutoscaleInfo>((base) => {
        const info = base();
        const prices = levelsRef.current.map((l) => l.price);
        for (const l of fitRef.current ?? []) {
          prices.push(l.price);
          if (l.priceHigh != null) prices.push(l.priceHigh);
        }
        const box = positionRef.current;
        if (box) for (const v of [box.entry, box.stop, box.target]) if (typeof v === "number" && Number.isFinite(v)) prices.push(v);
        if (!info?.priceRange || prices.length === 0) return info;
        /* "Auto" fits the candles in view, as TradingView does: a level counts only when it is within one height
           of them, so a far stop or target cannot squash the bars into a line while the chart is scrolled. One with
           a change waiting counts wherever it is, or it could not be picked up again. */
        const { minValue: lo, maxValue: hi } = info.priceRange;
        if (box?.frame) {
          const range = (box.guest ? guestScale : framedScale)(lo,hi,box,box.frame,levelsRef.current);
          return { ...info, priceRange: range };
        }
        const reach = Math.max(hi - lo, Math.abs(hi) * 0.002);
        // Our own trade is seen whole: its stop and target are in view however far they are.
        const whole = box?.whole ? [box.entry, box.stop, box.target].filter((v): v is number => typeof v === "number" && Number.isFinite(v)) : [];
        const near = prices.filter((v) => v >= lo - reach && v <= hi + reach).concat(whole, levelsRef.current.filter((l) => l.changed).map((l) => l.price));
        if (near.length === 0) return info;
        return {
          ...info,
          priceRange: {
            minValue: Math.min(lo, ...near),
            maxValue: Math.max(hi, ...near),
          },
        };
      }, () => dragRef.current != null),
    });
    const offGlide = attachGlide(chart, host, series);

    /* The OHLC readout is written straight into the DOM rather than held in
       state: it changes on every pixel of mouse movement, and re-rendering the
       whole card that often to update four numbers is a lot of work to make a
       chart feel worse. */
    chart.subscribeCrosshairMove((param) => {
      const el = readoutRef.current;
      if (!el) return;
      const bar = param.seriesData.get(series) as CandlestickData | undefined;
      el.textContent = bar
        ? `O ${num(bar.open)}  H ${num(bar.high)}  L ${num(bar.low)}  C ${num(bar.close)}`
        : "";
    });

    const zones = new ZoneShade();
    series.attachPrimitive(zones as any);
    const bandFill = new BandFill();
    series.attachPrimitive(bandFill as any);
    // The 13 leads and is drawn plainly, the 25 dotted, the 32 faint: the fill between them is the band.
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null } as const;
    const bandLines = [
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 1 }),
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 1, lineStyle: LineStyle.Dotted }),
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 1 }),
    ];
    const overFill = new BandFill();
    series.attachPrimitive(overFill as any);
    // Another timeframe's band: dashed, so it stands apart from this chart's own solid band.
    const overLines = [
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 2, lineStyle: LineStyle.Dashed }),
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 1, lineStyle: LineStyle.Dotted }),
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 2, lineStyle: LineStyle.Dashed }),
    ];
    // Compression is a tint over the full height of its bars: a histogram on a scale of its own, never read as a price.
    const squeezeTint = chart.addSeries(HistogramSeries, { priceScaleId: "squeeze", priceLineVisible: false, lastValueVisible: false, color: faded(SQUEEZE, 0.07), priceFormat: { type: "volume" } });
    chart.priceScale("squeeze").applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
    api.current = {
      chart,
      series,
      markers: lazyMarks(series),
      lines: [],
      contextLines: [],
      zones,
      bandLines,
      bandFill,
      overLines,
      overFill,
      bandMarks: lazyMarks(series),
      squeezeTint,
      squeezeMarks: lazyMarks(series),
      colors,
      shape: "",
    };
    armedRef.current = false;
    setEpoch((n) => n + 1);
    return () => {
      offGlide();
      /* Out of the page now, taken apart once everything drawn on it has let go (the last effect below): a chart
         taken apart first draws once more when a study or a scale is removed from it, and that throws. */
      chart.chartElement().remove();
      gone.current.push(chart);
      api.current = null;
    };
  }, [theme]);

  /*
   * Volume: its own histogram in the bottom fifth of the pane, on a scale of
   * its own so it never moves the price axis. Bars without a volume (the
   * delayed futures source keeps none) draw nothing.
   */
  const volRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const volSig = useRef("");
  const volOf = useRef<unknown>(null);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const drawVolume = () => {
    const s = volRef.current;
    const a = api.current;
    if (!s || !a) return;
    const rows = volumeRef.current ? bars().filter((k) => k.v != null && Number.isFinite(k.v)) : [];
    const point = (k: Candle) => ({ time: (k.t / 1000) as UTCTimestamp, value: k.v!, color: faded(k.c >= k.o ? a.colors.up : a.colors.down, 0.35) });
    // A tick changes the last bar alone: only that bar is redrawn, the rest stay as they are.
    const sig = `${seriesKey ?? tradeId}|${rows.length}|${rows[0]?.t}|${rows[rows.length - 1]?.t}`;
    if (rows.length && sig === volSig.current && volOf.current === s && tick(() => s.update(point(rows[rows.length - 1])))) return;
    volSig.current = sig;
    volOf.current = s;
    s.setData(rows.map(point));
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const s = a.chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
    a.chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volRef.current = s;
    drawVolume();
    return () => {
      volRef.current = null;
      try {
        a.chart.removeSeries(s);
      } catch {
        /* the chart itself is already gone */
      }
    };
  }, [epoch]);
  useEffect(() => {
    drawVolume();
  }, [volume, candles, visibleUntil, epoch]);

  /*
   * Structure MAs, as on the owner's TradingView ("Always" mode): the 100
   * solid, the 200 dashed, the 300 dotted, the 4h 200 brighter and thicker,
   * all at a little over half strength. No ↗ ↘ marks: the owner wants the lines only.
   */
  const structRef = useRef(structure);
  structRef.current = structure;
  const structSeries = useRef<{ lines: ISeriesApi<"Line">[] } | null>(null);
  const structPoints = useRef<Map<number, StructurePoint>>(new Map());
  const structSig = useRef("");
  const structOf = useRef<unknown>(null);
  const drawStructure = () => {
    const s = structSeries.current;
    if (!s) return;
    const want = structRef.current;
    const drawn = want ? bars() : [];
    const barMs = barMsOf(interval);
    const h4 = want?.h4 && barMs < 4 * 3600_000 ? stepOnto(drawn, barMs, want.h4) : null;
    const points = want ? structureMAs(drawn, h4) : [];
    structPoints.current = new Map(points.map((p) => [p.t / 1000, p]));
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    const keys = ["ma100", "ma200", "ma300", "h4"] as const;
    // A tick moves the last point alone; the lines are set whole only when the bars or the 4h values change.
    const lastP = points[points.length - 1];
    const sig = `${seriesKey ?? tradeId}|${points.length}|${points[0]?.t}|${lastP?.t}|${barMs}|${h4 ? h4[h4.length - 1] : ""}|${h4 ? h4[0] : ""}`;
    if (lastP && sig === structSig.current && structOf.current === s) {
      if (tick(() => keys.forEach((k, i) => Number.isFinite(lastP[k]) && s.lines[i].update({ time: time(lastP.t), value: lastP[k] })))) return;
    }
    structSig.current = sig;
    structOf.current = s;
    keys.forEach((k, i) => s.lines[i].setData(points.filter((p) => Number.isFinite(p[k])).map((p) => ({ time: time(p.t), value: p[k] }))));
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null } as const;
    const lines = [
      // Unnamed on the price scale: the mouse on a line says which it is.
      a.chart.addSeries(LineSeries, { ...quiet, ...lineOpts(looksRef.current.ma100) }),
      a.chart.addSeries(LineSeries, { ...quiet, ...lineOpts(looksRef.current.ma200) }),
      a.chart.addSeries(LineSeries, { ...quiet, ...lineOpts(looksRef.current.ma300) }),
      a.chart.addSeries(LineSeries, { ...quiet, ...lineOpts(looksRef.current.h4) }),
    ];
    structSeries.current = { lines };
    drawStructure();
    return () => {
      structSeries.current = null;
      for (const l of lines)
        try {
          a.chart.removeSeries(l);
        } catch {
          /* the chart itself is already gone */
        }
    };
  }, [epoch]);
  useEffect(() => {
    drawStructure();
  }, [structure, slowBars, visibleUntil, epoch, interval]);

  /*
   * The chat's version of the setup, beside the trader's own position box (the last one drawn), and the levels
   * it named as dashed lines across the chart.
   */
  const aiShade = useRef<AiSetupShade | null>(null);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new AiSetupShade();
    a.series.attachPrimitive(shade as any);
    aiShade.current = shade;
    return () => {
      aiShade.current = null;
      try {
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart went first */
      }
    };
  }, [epoch]);
  useEffect(() => {
    const a = api.current;
    const shade = aiShade.current;
    if (!a || !shade) return;
    // A bar's number for a time in seconds; past the last bar, counted on at the bar spacing.
    const logicalOf = (sec: number) => {
      const all = bars();
      const ms = sec * 1000;
      if (!all.length) return 0;
      const step = all.length > 1 ? all[all.length - 1].t - all[all.length - 2].t : 60_000;
      if (ms >= all[all.length - 1].t) return all.length - 1 + (ms - all[all.length - 1].t) / step;
      let lo = 0;
      let hi = all.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (all[mid].t >= ms) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    const place = () => {
      const mine = (drawingsRef.current?.drawings() ?? []).map((d: any) => positionOf({ kind: String(d.kind), points: (d.points ?? []).map((p: any) => ({ time: Number(p.time), price: Number(p.price) })), style: d.style })).filter(Boolean).at(-1);
      return mine ? { from: logicalOf(Math.min(mine.from, mine.to)), to: logicalOf(Math.max(mine.from, mine.to)) } : null;
    };
    shade.set(aiSetup ?? null, place, () => bars().length - 1);
    const lines = (aiSetup?.levels ?? []).map((l) =>
      a.series.createPriceLine({ price: l.price, title: `AI ${l.label}`, color: "rgba(242,243,245,0.7)", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true }),
    );
    const off = drawingsRef.current?.on("change", () => shade.update());
    return () => {
      off?.();
      // After a theme switch the chart these lines were on is already gone, and takes them with it.
      for (const l of lines) {
        try {
          a.series.removePriceLine(l);
        } catch {
          /* the chart is already gone */
        }
      }
    };
  }, [aiSetup, epoch, drawings]);

  /*
   * The trades as his position tool draws them, side by side past the last candle: the one in focus (the ticket's,
   * or the trade under the mouse or opened) full, the others kept on the chart dimmer.
   */
  const boxShade = useRef<TradeBoxShade | null>(null);
  useEffect(() => boxShade.current?.setROnly(!!rOnly), [rOnly, epoch]);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new TradeBoxShade();
    a.series.attachPrimitive(shade as any);
    boxShade.current = shade;
    return () => {
      boxShade.current = null;
      try {
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart went first */
      }
    };
  }, [epoch]);
  const boxSig = [planBox, ...(keptBoxes ?? [])].map((b) => (b ? `${b.side}|${b.entry}|${JSON.stringify("range" in b ? b.range : null)}|${b.stop}|${b.target}|${b.from ?? ""}|${JSON.stringify(b.was ?? null)}|${b.open?.size ?? ""}|${b.open?.booked ?? ""}|${JSON.stringify(b.open?.partials ?? [])}|${JSON.stringify(b.open?.stops ?? [])}|${b.open?.initial ?? ""}|${b.open?.initialStop ?? ""}|${b.open?.taken?.length ?? 0}|${JSON.stringify(b.tag ?? null)}` : "")).join(",");
  useEffect(() => {
    const list = bars();
    const price = list.length ? list[list.length - 1].c : null;
    // Side by side past the last candle: the entry nearest the price next to the candles.
    const every: TradeBox[] = [...(keptBoxes ?? []).map((b) => ({ ...b, dim: !keptFull })), ...(planBox ? [{ ...planBox, dim: false }] : [])];
    // A position on is drawn across the pane, not as a box: only the waiting ones take a place in the row.
    const waiting = every
      .filter((b) => !b.open)
      .sort((x, y) => (price == null ? 0 : Math.abs(x.entry - price) - Math.abs(y.entry - price)))
      .map((b, col) => ({ ...b, col }));
    const all = [...every.filter((b) => b.open), ...waiting];
    // Room past the last candle: an open position's tags (about 210px, whatever the zoom), then the row of waiting boxes.
    const ts = api.current?.chart.timeScale();
    const openRoom = ts && every.some((b) => b.open) ? Math.ceil(150 / Math.max(1, ts.options().barSpacing)) : 0;
    boxShade.current?.set(
      all,
      () => bars().length - 1,
      () => {
        const l = bars();
        return l.length ? l[l.length - 1].c : null;
      },
      openRoom,
    );
    const room = openRoom + rowBars(waiting.length);
    if (ts && ts.options().rightOffset < room) ts.applyOptions({ rightOffset: room });
  }, [boxSig, keptFull, epoch, candles.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /*
   * The visible range's volume profile, worked out again whenever the view
   * moves (at most once a frame), drawn on the right quarter of the pane.
   */
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const vp = useRef<VolumeProfileShade | null>(null);
  const vpDrawn = useRef<{ shade: VolumeProfileShade | null; sig: string }>({ shade: null, sig: "" });
  const drawProfile = () => {
    const a = api.current;
    const shade = vp.current;
    if (!a || !shade) return;
    const none = () => {
      vpDrawn.current = { shade: null, sig: "" };
      shade.set(null);
    };
    if (!profileRef.current) return none();
    const range = a.chart.timeScale().getVisibleLogicalRange();
    const all = bars();
    if (!range || !all.length) return none();
    const from = Math.max(0, Math.ceil(range.from));
    const to = Math.min(all.length - 1, Math.floor(range.to));
    // A tick moves the forming bar alone: with that bar out of view and the view where it was, the profile is the one already drawn.
    const sig = `${from}|${to}|${settledSig(all)}`;
    const was = vpDrawn.current;
    vpDrawn.current = { shade, sig };
    if (was.shade === shade && was.sig === sig && to < all.length - 1) return;
    shade.set(to > from ? volumeProfile(all.slice(from, to + 1), 160, 0.7) : null);
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new VolumeProfileShade();
    a.series.attachPrimitive(shade as any);
    vp.current = shade;
    // Counted once the view has stopped: a profile recounted on every frame of a pan is what made the pan stutter.
    const settle = afterMove(drawProfile, 140);
    const onRange = () => settle.moved();
    a.chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    drawProfile();
    return () => {
      settle.stop();
      vp.current = null;
      try {
        a.chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
  }, [epoch]);
  useEffect(() => {
    drawProfile();
  }, [profile, slowBars, visibleUntil, epoch]);

  /* The coaches' own drawings, over the candles. Redrawn when they change or a bar is added, not on every tick. */
  const coachDrawKey = JSON.stringify(coachDrawings ?? null);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new DrawingShade();
    a.series.attachPrimitive(shade as any);
    shade.set(coachDrawings ?? [], bars().map((k) => Math.floor(k.t / 1000)), barMsOf(interval) / 1000);
    return () => {
      try {
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coachDrawKey, epoch, interval, candles.length, candles[0]?.t, olderN, visibleUntil]);

  /* The trade's box, behind the candles. Redrawn when it changes or a bar is added. */
  // Only an explicit change of framing restores auto scale. Price ticks preserve manual zoom.
  useEffect(() => {
    if (!position?.frame) return;
    api.current?.series.priceScale().setAutoScale(true);
    setFreeScale(null);
  }, [position?.frame]);
  const [eventHint,setEventHint] = useState("");
  const positionKey = JSON.stringify(position ?? null);
  const fillHints = useRef(new Map<number,string[]>());
  const [fillHint,setFillHint] = useState("");
  useEffect(()=>{
    const a=api.current;
    setFillHint("");
    if (!a || !fills?.length || events) return;
    const inspect=(e:{time?:Time})=>setFillHint(typeof e.time==="number" ? fillHints.current.get(e.time)?.join(" / ") ?? "" : "");
    a.chart.subscribeCrosshairMove(inspect);
    return ()=>{try {a.chart.unsubscribeCrosshairMove(inspect);} catch { /* detached */ }};
  },[epoch, fills, events, interval]);
  const [outside,setOutside] = useState<string[]>([]);
  useEffect(() => {
    const a = api.current;
    if (!a || !position?.frame) return;
    // Manual price-axis zoom doesn't emit a time-range event. Read actual pane
    // coordinates, including user zoom and any indicator panes below the chart.
    const measure = () => {
      const height = a.chart.panes()[0]?.getHeight();
      if (!height || document.hidden) return;
      const labels = new Set<string>();
      const pos = positionRef.current;
      const pointer = pos && entryPointer(pos,bars().at(-1)?.c ?? 0,price=>a.series.priceToCoordinate(price),height);
      if (pointer) labels.add(pointer);
      for (const l of framedLevels(levelsRef.current, pos?.guest)) {
        if (pointer && /^(entry|order)\b/i.test(l.label)) continue;
        const y = a.series.priceToCoordinate(l.price);
        if (y != null && (y < 0 || y > height)) labels.add((y < 0 ? "↑ " : "↓ ") + l.label);
      }
      const next = Array.from(labels);
      setOutside(old=>old.join("|")===next.join("|") ? old : next);
    };
    measure();
    const timer = setInterval(measure,300);
    return ()=>clearInterval(timer);
  },[epoch,position?.frame]);
  // A trade still on, or still waiting, reaches past the last candle: the view opens with room for it there.
  const aheadRef = useRef(0);
  aheadRef.current = position && (position.ahead || position.to == null) ? POSITION_AHEAD_BARS + 2 : 0;
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new PositionShade();
    const host = position?.tags?.length ? hostRef.current : null;
    const hint = (e:PointerEvent) => {
      const rect = host!.getBoundingClientRect();
      setEventHint(shade.markerAt(e.clientX-rect.left,e.clientY-rect.top));
    };
    const clearHint = () => setEventHint("");
    host?.addEventListener("pointermove",hint);
    host?.addEventListener("pointerleave",clearHint);
    a.series.attachPrimitive(shade as any);
    shade.set(position ?? null, bars().map((k) => Math.floor(k.t / 1000)), barMsOf(interval) / 1000);
    const ts = a.chart.timeScale();
    if (ts.options().rightOffset < aheadRef.current) ts.applyOptions({ rightOffset: aheadRef.current });
    return () => {
      host?.removeEventListener("pointermove",hint);
      host?.removeEventListener("pointerleave",clearHint);
      if (host) clearHint();
      try {
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionKey, epoch, interval, candles.length, candles[0]?.t, olderN, visibleUntil]);

  /* A coach's "if this, then that": his level, the condition on it and an arrow to where it leads. */
  const ifThenKey = JSON.stringify([ifThen ?? [], ifThenMarks ?? []]);
  useEffect(() => {
    const a = api.current;
    if (!a || !(ifThen?.length || ifThenMarks?.length)) return;
    const shade = new IfThenShade();
    a.series.attachPrimitive(shade as any);
    const waiting = (keptBoxes ?? []).filter((b) => !b.open).length;
    shade.set(ifThen ?? [], ifThenMarks ?? [], () => bars().length - 1 + rowBars(waiting), (p) => p.toLocaleString("en-US", { maximumFractionDigits: p < 10 ? 4 : 2 }));
    return () => {
      try {
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ifThenKey, epoch, keptBoxes?.length]);

  /* Other trades' boxes, behind the candles, each as the trade's own box is drawn. */
  const positionsKey = JSON.stringify(positions ?? []);
  useEffect(() => {
    const a = api.current;
    if (!a || !positions?.length) return;
    const times = bars().map((k) => Math.floor(k.t / 1000));
    const shades = positions.map((p) => {
      const shade = new PositionShade();
      a.series.attachPrimitive(shade as any);
      shade.set(p, times, barMsOf(interval) / 1000);
      return shade;
    });
    return () => {
      for (const shade of shades)
        try {
          a.series.detachPrimitive(shade as any);
        } catch {
          /* the chart itself is already gone */
        }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionsKey, epoch, interval, candles.length, candles[0]?.t, olderN, visibleUntil]);

  /* The VWAP: one dotted blue line, starting again at each UTC day, week or month. */
  const vwapOn = useRef(vwap);
  vwapOn.current = vwap;
  const vwapSeries = useRef<ISeriesApi<"Line"> | null>(null);
  const vwapPoints = useRef<Map<number, number>>(new Map());
  const vwapDrawn = useRef<{ series: unknown; sig: string }>({ series: null, sig: "" });
  const drawVwap = () => {
    const s = vwapSeries.current;
    if (!s) return;
    const drawn = vwapOn.current && barMsOf(interval) <= VWAP_MAX_BAR[vwapFrom] ? bars() : [];
    // A tick changes the forming bar alone, and each bar's VWAP is summed from the bars before it: only the last point moves.
    const sig = `${settledSig(drawn)}|${vwapFrom}`;
    const was = vwapDrawn.current;
    if (was.series === s && was.sig === sig) {
      const last = drawn[drawn.length - 1];
      if (!last) return;
      const value = sessionVwapLast(drawn, vwapFrom);
      if (tick(() => s.update({ time: (last.t / 1000) as UTCTimestamp, value }))) {
        vwapPoints.current.set(last.t / 1000, value);
        return;
      }
    }
    vwapDrawn.current = { series: s, sig };
    const v = sessionVwap(drawn, vwapFrom);
    vwapPoints.current = new Map(drawn.map((k, i) => [k.t / 1000, v[i]]));
    s.setData(drawn.map((k, i) => ({ time: (k.t / 1000) as UTCTimestamp, value: v[i] })));
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const s = a.chart.addSeries(LineSeries, { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null, ...lineOpts(looksRef.current.vwap) });
    vwapSeries.current = s;
    drawVwap();
    return () => {
      vwapSeries.current = null;
      try {
        a.chart.removeSeries(s);
      } catch {
        /* the chart itself is already gone */
      }
    };
  }, [epoch]);
  useEffect(() => {
    drawVwap();
  }, [vwap, vwapFrom, candles, visibleUntil, epoch, interval]);

  // A style changed in the settings: the lines take it at once, and the band is drawn again in its colours.
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const l = looksRef.current;
    a.bandLines.forEach((s, i) => s.applyOptions(lineOpts([l.band13, l.band25, l.band32][i], false)));
    structSeries.current?.lines.forEach((s, i) => {
      const look = [l.ma100, l.ma200, l.ma300, l.h4][i];
      s.applyOptions(lineOpts({...look, opacity: look.opacity * (quietTrend ? 0.62 : 1)}));
    });
    vwapSeries.current?.applyOptions(lineOpts(l.vwap));
    drawBand();
    drawOver();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [looks, epoch, quietTrend]);

  /*
   * Market flow. Open interest gets a pane of its own: the line, and under it
   * each bar's change coloured by who moved it (opened: full colour of the
   * aggressive side, closed: the same faded). CVD and live liquidations share
   * the next pane, liquidated longs down, shorts up. The liquidation map is
   * a faint purple heat on the price pane: where the largest Hyperliquid
   * accounts would be liquidated, darker where more sits.
   */
  const flowRef = useRef(flow);
  flowRef.current = flow;
  const oiOn = !!flow?.oi;
  const cvdOn = !!flow?.cvd;
  const flowSeries = useRef<{ oiLine?: ISeriesApi<"Line">; oiDelta?: ISeriesApi<"Histogram">; fund?: ISeriesApi<"Line">; cvdLine?: ISeriesApi<"Line">; liqL?: ISeriesApi<"Histogram">; liqS?: ISeriesApi<"Histogram"> } | null>(null);
  const liqShade = useRef<ZoneShade | null>(null);
  /** Who moved open interest in each bar, for the tag under the mouse. */
  const oiStates = useRef<Map<number, OiState>>(new Map());
  const heatShades = useRef<{ est: HeatShade; real: HeatShade } | null>(null);
  const heatDrawn = useRef<{ key: string; data: unknown }>({ key: "", data: null });
  const flowDrawn = useRef<{ series: unknown; shape: string; data: unknown; liqs: unknown; cvdBefore: number }>({ series: null, shape: "", data: null, liqs: null, cvdBefore: NaN });
  const drawFlow = () => {
    const a = api.current;
    const f = flowRef.current;
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    const heatKey = `${seriesKey ?? tradeId}|${bars().length}|${bars()[0]?.t}|${bars()[bars().length - 1]?.t}|${interval}|${f?.map}|${f?.est}`;
    if (a && heatShades.current && (heatDrawn.current.key !== heatKey || heatDrawn.current.data !== f?.data)) {
      heatDrawn.current = { key: heatKey, data: f?.data };
      const drawnBars = bars();
      const ms = barMsOf(interval);
      const step = heatStep(drawnBars);
      const times = drawnBars.map((k) => k.t);
      // A time as the bar it falls in: the latest bar starting at or before it (before the first: the first).
      const snap = (t: number): Time | null => {
        if (!times.length) return null;
        let lo = 0;
        let hi = times.length - 1;
        if (t <= times[0]) return (times[0] / 1000) as UTCTimestamp;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (times[mid] <= t) lo = mid;
          else hi = mid - 1;
        }
        return (times[lo] / 1000) as UTCTimestamp;
      };
      const paint = (h: Heat, maxA: number) =>
        heatRects(h)
          // The thin spread of small amounts is noise that hides the candles: only clusters of a third of the strongest and up, rising steeply.
          .filter((r) => r.level >= 4)
          .map((r) => ({ t0: snap(r.t0)!, t1: r.t1 == null || r.t1 > times[times.length - 1] ? null : snap(r.t1), lo: r.bin * h.step, hi: (r.bin + 1) * h.step, a: Math.pow(r.level / 10, 2) * maxA }))
          .filter((r) => r.t0 != null);
      const est = f?.est && f.data?.oi.length ? modelLiqHeat(drawnBars, ms, f.data.oi, step) : null;
      const hist = f?.map ? f.data?.liqHistory ?? [] : [];
      const real = hist.length ? hlLiqHeat(hist, step, times[0] ?? -Infinity) : null;
      heatShades.current.est.set(est ? paint(est, 0.45) : [], "179,157,219");
      heatShades.current.real.set(real ? paint(real, 0.35) : [], "226,229,236");
    }
    if (a && liqShade.current) {
      // The latest read as bands, only until there is a kept history to draw as heat.
      const lv = f?.map && !f.data?.liqHistory?.length ? f.data?.liqLevels ?? [] : [];
      const max = Math.max(0, ...lv.map((l) => l.usd));
      liqShade.current.set(max > 0 ? lv.map((l) => ({ lo: l.price * 0.995, hi: l.price * 1.005, color: `rgba(179,157,219,${(0.02 + 0.13 * (l.usd / max)).toFixed(3)})`, from: null })) : []);
    }
    const s = flowSeries.current;
    if (!a || !s || !f) return;
    const drawn = bars();
    const barMs = barMsOf(interval);
    // The live tape changes the last bar several times a second: the same bars are not worked out and set again,
    // only the forming bar's CVD moves; open interest and liquidations are redrawn when they themselves change.
    const shape = `${seriesKey ?? tradeId}|${drawn.length}|${drawn[0]?.t}|${drawn[drawn.length - 1]?.t}|${barMs}`;
    const was = flowDrawn.current;
    const sameSeries = was.series === s;
    if (s.oiLine && s.oiDelta && !(sameSeries && was.shape === shape && was.data === f.data)) {
      const ob = f.data ? oiOnBars(drawn, barMs, f.data.oi) : [];
      const col = (st: OiState) => (st === "longs-open" ? a.colors.up : st === "shorts-open" ? a.colors.down : st === "shorts-close" ? faded(a.colors.up, 0.35) : st === "longs-close" ? faded(a.colors.down, 0.35) : "rgba(0,0,0,0)");
      oiStates.current = new Map(ob.map((b) => [b.t / 1000, b.state]));
      s.oiLine.setData(ob.map((b) => ({ time: time(b.t), value: b.usd })));
      s.oiDelta.setData(ob.map((b) => ({ time: time(b.t), value: b.change, color: col(b.state) })));
      // Funding, yearly, on the same bars: grey while ordinary, the side's colour once it is crowded.
      if (s.fund) {
        const fb = f.data ? fundingOnBars(drawn, barMs, f.data.funding, f.data.fundingEveryMs) : [];
        s.fund.setData(fb.map((b) => ({ time: time(b.t), value: b.yearly * 100, color: b.yearly >= FUNDING_CROWDED ? a.colors.up : b.yearly <= -FUNDING_CROWDED ? a.colors.down : "#4F535E" })));
      }
    }
    if (s.cvdLine) {
      const last = drawn[drawn.length - 1];
      const own = last ? barDelta([last])[0] : NaN;
      const d = Number.isFinite(own) ? own : 0;
      const line = s.cvdLine;
      if (!(sameSeries && was.shape === shape && last && Number.isFinite(was.cvdBefore) && tick(() => line.update({ time: time(last.t), value: was.cvdBefore + d })))) {
        const c = cvd(drawn);
        s.cvdLine.setData(drawn.map((k, i) => ({ time: time(k.t), value: c[i] })).filter((p) => Number.isFinite(p.value)));
        // The sum before the forming bar, so a tick only adds that bar's own delta.
        was.cvdBefore = drawn.length >= 2 ? c[drawn.length - 2] : NaN;
        if (drawn.length >= 2 && !Number.isFinite(was.cvdBefore) && Number.isFinite(c[drawn.length - 1])) was.cvdBefore = 0;
      }
    }
    if (s.liqL && s.liqS && !(sameSeries && was.shape === shape && was.liqs === f.liqs)) {
      // Only bars the chart has: a liquidation in a bar not drawn yet waits for that bar.
      const have = new Set(drawn.map((k) => k.t));
      const lb = liqOnBars(drawn, barMs, f.liqs).filter((b) => have.has(b.t));
      s.liqL.setData(lb.filter((b) => b.longs > 0).map((b) => ({ time: time(b.t), value: -b.longs, color: faded(a.colors.down, 0.85) })));
      s.liqS.setData(lb.filter((b) => b.shorts > 0).map((b) => ({ time: time(b.t), value: b.shorts, color: faded(a.colors.up, 0.85) })));
    }
    was.series = s;
    was.shape = shape;
    was.data = f.data;
    was.liqs = f.liqs;
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new ZoneShade();
    a.series.attachPrimitive(shade as any);
    liqShade.current = shade;
    const est = new HeatShade();
    const real = new HeatShade();
    a.series.attachPrimitive(est as any);
    a.series.attachPrimitive(real as any);
    heatShades.current = { est, real };
    heatDrawn.current = { key: "", data: null };
    drawFlow();
    return () => {
      liqShade.current = null;
      heatShades.current = null;
      try {
        a.series.detachPrimitive(est as any);
        a.series.detachPrimitive(real as any);
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
  }, [epoch]);

  /*
   * An open position over everything else: attached after every other drawing, so no level, zone or coach box
   * lies on it.
   */
  useEffect(() => {
    const a = api.current;
    const shade = boxShade.current;
    if (!a || !shade) return;
    a.series.attachPrimitive(shade.top as any);
    return () => {
      try {
        a.series.detachPrimitive(shade.top as any);
      } catch {
        /* the chart went first */
      }
    };
  }, [epoch]);
  useEffect(() => {
    const a = api.current;
    if (!a || (!oiOn && !cvdOn)) return;
    const usd = (x: number) => {
      const v = Math.abs(x);
      const t = v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(0)}K` : v.toFixed(0);
      return `${x < 0 ? "-" : ""}${t}`;
    };
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false } as const;
    const fmt = { type: "custom" as const, formatter: usd, minMove: 0.01 };
    const made: NonNullable<typeof flowSeries.current> = {};
    let pane = 1;
    if (oiOn) {
      made.oiLine = a.chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, title: "OI", color: "#A9ADB8", lineWidth: 1, priceFormat: fmt }, pane);
      made.oiDelta = a.chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: "oid", priceFormat: fmt }, pane);
      a.chart.priceScale("right", pane).applyOptions({ scaleMargins: { top: 0.08, bottom: 0.45 } });
      a.chart.priceScale("oid", pane).applyOptions({ scaleMargins: { top: 0.6, bottom: 0 }, visible: false });
      // Funding as a yearly %, a dotted step line over the OI line on its own hidden scale; its value shows in the axis tag.
      made.fund = a.chart.addSeries(
        LineSeries,
        { ...quiet, lastValueVisible: true, title: "Fund %/y", color: "#4F535E", lineWidth: 1, lineStyle: 1, lineType: 1, priceScaleId: "fund", priceFormat: { type: "custom" as const, formatter: (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`, minMove: 0.1 } },
        pane,
      );
      a.chart.priceScale("fund", pane).applyOptions({ scaleMargins: { top: 0.08, bottom: 0.45 }, visible: false });
      pane++;
    }
    if (cvdOn) {
      made.cvdLine = a.chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, title: "CVD", color: "#B39DDB", lineWidth: 1, priceFormat: fmt }, pane);
      made.liqL = a.chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: "liq", priceFormat: fmt }, pane);
      made.liqS = a.chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: "liq", priceFormat: fmt }, pane);
      a.chart.priceScale("right", pane).applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
      a.chart.priceScale("liq", pane).applyOptions({ scaleMargins: { top: 0.55, bottom: 0.05 }, visible: false });
    }
    // The price keeps the room it had; each flow pane gets about 110 px of the taller chart.
    const ps = a.chart.panes();
    ps.forEach((p, i) => p.setStretchFactor(i === 0 ? 500 : 110));
    flowSeries.current = made;
    drawFlow();
    return () => {
      flowSeries.current = null;
      for (const x of Object.values(made))
        try {
          a.chart.removeSeries(x as ISeriesApi<"Line">);
        } catch {
          /* the chart itself is already gone */
        }
    };
  }, [epoch, oiOn, cvdOn]);
  useEffect(() => {
    drawFlow();
  }, [flow, slowBars, visibleUntil, epoch, interval]);

  /*
   * Positioning: a pane each, under the flow panes, green and red only. CVD
   * and the long/short ratio are lines green above their middle (0, 1) and
   * red below; the delta and the ratio's distance from 1 are bars; net longs
   * green, net shorts red. The axis tag is the name and the last value.
   */
  const posRef = useRef(positioning);
  posRef.current = positioning;
  const posOn = { acvd: !!positioning?.panes.acvd, tdelta: !!positioning?.panes.tdelta, lsr: !!positioning?.panes.lsr, netpos: !!positioning?.panes.netpos };
  const posPaint = useRef<(() => void) | null>(null);
  const posSeries = useRef<{ cvd?: ISeriesApi<"Baseline">; delta?: ISeriesApi<"Histogram">; ls?: ISeriesApi<"Baseline">; lsBars?: ISeriesApi<"Histogram">; longs?: ISeriesApi<"Line">; shorts?: ISeriesApi<"Line"> } | null>(null);
  const posDrawn = useRef<{ series: unknown; shape: string; data: unknown }>({ series: null, shape: "", data: null });
  const drawPos = () => {
    const a = api.current;
    const s = posSeries.current;
    const p = posRef.current;
    if (!a || !s || !p) return;
    const drawn = bars();
    const barMs = barMsOf(interval);
    // Coinalyze's numbers change once a minute: the live tape's ticks redraw nothing here.
    const shape = `${seriesKey ?? tradeId}|${drawn.length}|${drawn[0]?.t}|${drawn[drawn.length - 1]?.t}|${barMs}`;
    const was = posDrawn.current;
    if (was.series === s && was.shape === shape && was.data === p.data) return;
    posDrawn.current = { series: s, shape, data: p.data };
    const times = drawn.map((k) => k.t);
    const series = p.data?.on ? p.data.series : [];
    const step = p.data?.stepMs || barMs;
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    const line = (vals: number[]) => times.map((t, i) => ({ time: time(t), value: vals[i] })).filter((x) => Number.isFinite(x.value));
    if (s.cvd || s.delta) {
      const d = deltaAcross(times, barMs, series);
      s.cvd?.setData(line(cumulative(d)));
      const soft = s.cvd ? 0.5 : 1;
      s.delta?.setData(times.map((t, i) => ({ time: time(t), value: d[i], color: faded(d[i] >= 0 ? a.colors.up : a.colors.down, soft) })).filter((x) => Number.isFinite(x.value)));
    }
    if (s.ls || s.lsBars) {
      const r = lsAcross(times, barMs, series, step);
      s.ls?.setData(line(r));
      s.lsBars?.setData(times.map((t, i) => ({ time: time(t), value: r[i] - 1, color: faded(r[i] >= 1 ? a.colors.up : a.colors.down, s.ls ? 0.45 : 0.22) })).filter((x) => Number.isFinite(x.value)));
    }
    if (s.longs && s.shorts) {
      const n = netAcross(times, barMs, series, step);
      s.longs.setData(line(n.longs));
      s.shorts.setData(line(n.shorts));
    }
    posPaint.current?.();
  };
  useEffect(() => {
    const a = api.current;
    if (!a || (!posOn.acvd && !posOn.tdelta && !posOn.lsr && !posOn.netpos)) return;
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false } as const;
    const fmt = { type: "custom" as const, formatter: usdShort, minMove: 0.01 };
    const noFill = { topFillColor1: "rgba(0,0,0,0)", topFillColor2: "rgba(0,0,0,0)", bottomFillColor1: "rgba(0,0,0,0)", bottomFillColor2: "rgba(0,0,0,0)" };
    const made: NonNullable<typeof posSeries.current> = {};
    // After the flow panes, which are made first.
    let pane = a.chart.panes().length;
    const fit = (margins = { top: 0.1, bottom: 0.1 }) => a.chart.priceScale("right", pane).applyOptions({ scaleMargins: margins });
    /*
     * Two panes, not four. What the tape did: each bar's taker delta as bars,
     * and its running sum (CVD) as the line over them. Who is positioned: net
     * longs and net shorts as lines, the long/short ratio a faint backdrop
     * behind them. Each pane has one readout, top left, for the bar under the
     * mouse (the latest bar when the mouse is elsewhere).
     */
    const legends: { pane: number; el: HTMLDivElement; parts: () => [string, number | undefined, string, boolean?][] }[] = [];
    const host = a.chart.chartElement();
    const at = (x: ISeriesApi<any> | undefined, seen?: Map<unknown, unknown>) => {
      if (!x) return undefined;
      const v = seen ? (seen.get(x) as { value?: number } | undefined)?.value : (x.data().at(-1) as { value?: number } | undefined)?.value;
      return v != null && Number.isFinite(v) ? v : undefined;
    };
    let seen: Map<unknown, unknown> | undefined;
    const legend = (parts: () => [string, number | undefined, string, boolean?][]) => {
      const el = document.createElement("div");
      el.style.cssText = "position:absolute;left:8px;z-index:3;pointer-events:none;font-size:10px;line-height:14px;font-variant-numeric:tabular-nums;white-space:nowrap";
      host.appendChild(el);
      legends.push({ pane, el, parts });
    };
    if (posOn.acvd || posOn.tdelta) {
      const both = posOn.acvd && posOn.tdelta;
      if (posOn.tdelta) {
        made.delta = a.chart.addSeries(HistogramSeries, { ...quiet, lastValueVisible: !both, title: both ? "" : "Delta", priceFormat: fmt, ...(both ? { priceScaleId: "dlt" } : {}) }, pane);
        if (both) a.chart.priceScale("dlt", pane).applyOptions({ scaleMargins: { top: 0.45, bottom: 0.02 }, visible: false });
      }
      if (posOn.acvd)
        made.cvd = a.chart.addSeries(BaselineSeries, { ...quiet, ...noFill, lastValueVisible: true, title: "CVD", baseValue: { type: "price", price: 0 }, topLineColor: a.colors.up, bottomLineColor: a.colors.down, lineWidth: 1, priceFormat: fmt }, pane);
      fit(both ? { top: 0.12, bottom: 0.3 } : undefined);
      legend(() => [
        ["CVD", at(made.cvd, seen), "usd"],
        ["Δ", at(made.delta, seen), "usd"],
      ]);
      pane++;
    }
    if (posOn.lsr || posOn.netpos) {
      const both = posOn.lsr && posOn.netpos;
      if (posOn.lsr) {
        made.lsBars = a.chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: "lsb", priceFormat: { type: "price" as const, precision: 2, minMove: 0.01 } }, pane);
        a.chart.priceScale("lsb", pane).applyOptions({ scaleMargins: both ? { top: 0.1, bottom: 0.1 } : { top: 0.55, bottom: 0.05 }, visible: false });
        if (!both)
          made.ls = a.chart.addSeries(
            BaselineSeries,
            { ...quiet, ...noFill, lastValueVisible: true, title: "L/S", baseValue: { type: "price", price: 1 }, topLineColor: a.colors.up, bottomLineColor: a.colors.down, lineWidth: 1, priceFormat: { type: "price" as const, precision: 2, minMove: 0.01 } },
            pane,
          );
      }
      if (posOn.netpos) {
        made.longs = a.chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, title: "", color: a.colors.up, lineWidth: 1, priceFormat: fmt }, pane);
        made.shorts = a.chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, title: "", color: a.colors.down, lineWidth: 1, priceFormat: fmt }, pane);
      }
      fit();
      legend(() => {
        const bar = at(made.lsBars, seen);
        return [
          ["L/S", bar == null ? undefined : bar + 1, "ratio"],
          ["longs", at(made.longs, seen), "usd", true],
          ["shorts", at(made.shorts, seen), "usd", false],
        ];
      });
      pane++;
    }
    const muted = "rgba(148,163,184,0.75)";
    const paint = () => {
      const top0 = host.getBoundingClientRect().top;
      for (const l of legends) {
        const row = a.chart.panes()[l.pane]?.getHTMLElement();
        if (!row) continue;
        l.el.style.top = `${row.getBoundingClientRect().top - top0 + 3}px`;
        l.el.replaceChildren();
        for (const [name, v, kind, up] of l.parts()) {
          if (v == null) continue;
          const k = document.createElement("span");
          k.textContent = `${name} `;
          k.style.color = muted;
          const n = document.createElement("span");
          n.textContent = `${kind === "ratio" ? v.toFixed(2) : usdShort(v)}   `;
          n.style.whiteSpace = "pre";
          n.style.color = (up ?? (kind === "ratio" ? v >= 1 : v >= 0)) ? a.colors.up : a.colors.down;
          l.el.append(k, n);
        }
      }
    };
    const onCross = (param: { point?: unknown; seriesData?: Map<unknown, unknown> }) => {
      seen = param.point ? param.seriesData : undefined;
      paint();
    };
    a.chart.subscribeCrosshairMove(onCross as any);
    posPaint.current = () => {
      seen = undefined;
      paint();
    };
    a.chart.panes().forEach((p, i) => p.setStretchFactor(i === 0 ? 500 : 110));
    posSeries.current = made;
    posDrawn.current = { series: null, shape: "", data: null };
    drawPos();
    requestAnimationFrame(paint);
    return () => {
      posSeries.current = null;
      posPaint.current = null;
      for (const l of legends) l.el.remove();
      try {
        a.chart.unsubscribeCrosshairMove(onCross as any);
      } catch {
        /* the chart itself is already gone */
      }
      for (const x of Object.values(made))
        try {
          a.chart.removeSeries(x as ISeriesApi<"Line">);
        } catch {
          /* the chart itself is already gone */
        }
    };
  }, [epoch, oiOn, cvdOn, posOn.acvd, posOn.tdelta, posOn.lsr, posOn.netpos]);
  useEffect(() => {
    drawPos();
  }, [positioning, slowBars, visibleUntil, epoch, interval]);
  const panesOn = [oiOn, cvdOn, posOn.acvd, posOn.tdelta, posOn.lsr, posOn.netpos].join();
  // After the flow and positioning panes, and made again when one of those comes or goes: always the last ones.
  const studyLines = useStudies(api, studies, bars, [slowBars, olderN, visibleUntil, interval], epoch, panesOn);

  /*
   * Hover a line for what it is: the nearest indicator line or level within a
   * few pixels of the cursor gets a small tag beside it with its name, price
   * and distance from the last price. Written straight into the DOM, as the
   * OHLC readout is, so moving the mouse re-renders nothing.
   */
  const hoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const onMove = (param: { point?: { x: number; y: number }; time?: Time; paneIndex?: number; seriesData?: Map<unknown, unknown> }) => {
      const el = hoverRef.current;
      if (!el) return;
      const hide = () => {
        el.style.display = "none";
      };
      if (!param.point || drawingsRef.current?.tool()) return hide();
      const y = param.point.y;
      const pane = param.paneIndex ?? 0;
      // Every line drawn as a series, by name: the one under the mouse is read from the chart at that bar.
      const big = (x: number) => {
        const v = Math.abs(x);
        return `${x < 0 ? "-" : ""}${v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(2)}`;
      };
      const tfOf = (ms: number) => (ms >= 604_800_000 ? "1W" : ms >= 86_400_000 ? "1D" : ms >= 3_600_000 ? `${ms / 3_600_000}h` : `${ms / 60_000}m`);
      type Named = { s: ISeriesApi<any>; name: string; bar?: boolean; flow?: boolean };
      const named: Named[] = [];
      if (bandRef.current) ["EMA 13", "EMA 25", "EMA 32"].forEach((name, i) => named.push({ s: a.bandLines[i], name }));
      if (overRef.current) ["EMA 13", "EMA 25", "EMA 32"].forEach((name, i) => named.push({ s: a.overLines[i], name: `${tfOf(overRef.current!.ms)} ${name}` }));
      curveLines.current.lines.forEach((s, i) => {
        const c = curvesRef.current?.[i];
        if (c) named.push({ s, name: c.label });
      });
      const fs = flowSeries.current;
      if (fs?.oiLine) named.push({ s: fs.oiLine, name: "Open interest", flow: true });
      if (fs?.cvdLine) named.push({ s: fs.cvdLine, name: "CVD", flow: true });
      if (fs?.oiDelta) named.push({ s: fs.oiDelta, name: "OI change", bar: true, flow: true });
      if (fs?.liqL) named.push({ s: fs.liqL, name: "Longs liquidated", bar: true, flow: true });
      if (fs?.liqS) named.push({ s: fs.liqS, name: "Shorts liquidated", bar: true, flow: true });
      for (const x of studyLines.current) named.push(x);
      const pz = posSeries.current;
      if (pz?.cvd) named.push({ s: pz.cvd, name: "Agg CVD", flow: true });
      if (pz?.delta) named.push({ s: pz.delta, name: "Taker delta", bar: true, flow: true });
      if (pz?.ls) named.push({ s: pz.ls, name: "L/S", flow: true });
      if (pz?.longs) named.push({ s: pz.longs, name: "Net longs", flow: true });
      if (pz?.shorts) named.push({ s: pz.shorts, name: "Net shorts", flow: true });
      const cands: { name: string; price: number; cy: number | null; text?: string; d?: number }[] = [];
      for (const n of named) {
        let at = 0;
        try {
          at = n.s.getPane().paneIndex();
        } catch {
          continue;
        }
        if (at !== pane) continue;
        const v = (param.seriesData?.get(n.s) as { value?: number } | undefined)?.value;
        if (v == null || !Number.isFinite(v)) continue;
        const cy = n.s.priceToCoordinate(v);
        if (cy == null) continue;
        let name = n.name;
        if (n.s === fs?.oiDelta) {
          const st = param.time != null ? oiStates.current.get(param.time as number) : undefined;
          if (st && st !== "flat") name = st === "longs-open" ? "Longs opening" : st === "shorts-open" ? "Shorts opening" : st === "longs-close" ? "Longs closing" : "Shorts closing";
        }
        const text = n.flow ? `${name}  ${big(n.s === fs?.liqL ? -v : v)}` : undefined;
        if (n.bar) {
          // A bar is under the mouse anywhere between its base and its tip.
          const base = n.s.priceToCoordinate(0);
          if (base == null) continue;
          const inside = y >= Math.min(base, cy) - 2 && y <= Math.max(base, cy) + 2;
          if (inside) cands.push({ name, price: v, cy, text, d: 5 });
        } else cands.push({ name, price: v, cy, text });
      }
      if (pane === 0) {
        const own = (name: string, price: number) => cands.push({ name, price, cy: Number.isFinite(price) ? a.series.priceToCoordinate(price) : null });
        const sp = param.time != null ? structPoints.current.get(param.time as number) : undefined;
        if (sp && structRef.current) {
          own("MA 100", sp.ma100);
          own("200", sp.ma200);
          own("MA 300", sp.ma300);
          own("4h 200", sp.h4);
        }
        const vw = param.time != null && vwapOn.current ? vwapPoints.current.get(param.time as number) : undefined;
        if (vw != null) own("VWAP", vw);
        const prof = profileRef.current ? vp.current?.get() : null;
        if (prof) own("POC", prof.poc);
      }
      let best: (typeof cands)[number] | null = null;
      let bd = 6;
      for (const c of cands) {
        if (c.cy == null) continue;
        const d = c.d ?? Math.abs(c.cy - y);
        if (d < bd) {
          bd = d;
          best = c;
        }
      }
      if (!best) return hide();
      const all = bars();
      const last = all.length ? all[all.length - 1].c : null;
      const pct = last ? ((best.price / last - 1) * 100).toFixed(2) : null;
      el.textContent = best.text ?? `${best.name}  ${num(best.price)}${pct != null ? `  ${Number(pct) >= 0 ? "+" : ""}${pct}%` : ""}`;
      // The pane's own top, for the panes under the price.
      let top = 0;
      try {
        const ps = a.chart.panes();
        for (let i = 0; i < pane && i < ps.length; i++) top += ps[i].getHeight() + 1;
      } catch {
        /* one pane */
      }
      el.style.display = "block";
      el.style.left = `${param.point.x + 12}px`;
      el.style.top = `${top + (best.d != null ? y : (best.cy ?? y)) - 22}px`;
    };
    a.chart.subscribeCrosshairMove(onMove as any);
    return () => {
      try {
        a.chart.unsubscribeCrosshairMove(onMove as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
  }, [epoch]);

  /*
   * Levels on their own clock, apart from the bars.
   *
   * These used to be redrawn in the same pass as the candles, which was fine
   * while a level only changed when the trade was saved. Dragging one changes
   * it on every pixel of pointer movement, and calling setData over a
   * thousand-bar window that often turns a gesture into a slideshow. The bars
   * have not changed; only five lines have.
   */
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const { series, colors } = a;
    for (const line of a.lines) series.removePriceLine(line);
    /* Levels as price lines: they get an axis label too, so a target sitting
       off the top of the visible range still says what it is and how far away
       it was rather than silently vanishing. */
    a.lines = levels.map((l) =>
      series.createPriceLine({
        price: l.price,
        // One of the trade's own colours by name, or a colour given outright.
        // "stop@0.45": that colour, see-through.
        color: withAlpha((colors as any)[l.color.split("@")[0]] ?? (/^(#|rgb|hsl)/.test(l.color) ? l.color.split("@")[0] : colors.entry), l.color.includes("@") ? Number(l.color.split("@")[1]) : 1),
        lineWidth: 1,
        // A level kept for context rather than one in force — the stop a
        // trade started with, once it has been moved. Dotted and unlabelled
        // on the axis so it never competes with the live one.
        lineStyle: l.faint ? LineStyle.Dotted : l.dashed ? LineStyle.Dashed : LineStyle.Solid,
        lineVisible: !l.hidden,
        axisLabelVisible: !l.faint || !!l.hidden,
        title: l.hidden ? "" : l.label,
      }),
    );
    // Drawn afresh mid-drag (the box follows the pointer): the held line stays shown.
    showHeld();
    askThin();
  }, [levels, epoch]);

  /*
   * The coaches' levels, under the trade's own lines. Each is its own line
   * at its exact price; the far ones fade and the faintest lose their label,
   * so a crowded day stays readable around the price. A zone is shaded
   * between its two prices, and both of its edges are drawn.
   */
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const { series } = a;
    for (const line of a.contextLines) series.removePriceLine(line);
    a.contextLines = [];
    a.contextWant = [];
    axisShown.current = new WeakMap();
    for (const l of context ?? []) {
      const style = l.dotted ? LineStyle.Dotted : l.dashed ? LineStyle.Dashed : LineStyle.Solid;
      const edges = l.priceHigh != null ? [l.price, l.priceHigh] : [l.price];
      edges.forEach((price) => {
        // An earlier call's level asks for its place on the scale after every level of the call being read.
        a.contextWant!.push({ price, want: l.src !== "inspection" && !l.box && (labelAllRef.current || l.fade >= 0.45), rank: (l.earlier ? 3 : 2) - l.fade });
        a.contextLines.push(
          series.createPriceLine({
            price,
            color: faded(l.color, l.fade * (l.box ? 0.5 : 0.85) * (l.earlier ? OLDER : 1)),
            lineWidth: 1,
            lineStyle: style,
            // The line itself is drawn from where the level was posted (below); this keeps its label on the scale.
            lineVisible: false,
            axisLabelVisible: l.src !== "inspection" && !l.box && (labelAllRef.current || l.fade >= 0.45),
            // The name is drawn small above the line (below); the scale keeps only the price.
            title: "",
          }),
        );
      });
    }
    askThin();
  }, [context, labelAll, epoch]);

  /*
   * The levels as lines that start at the bar they were posted in, so a new level reads as new and an old one as
   * old; the first bar to reach one after that marks it tested (a dot, and the line fainter from there). Coach
   * trades get an arrow at the bar they were opened in.
   */
  const contextRef = useRef(context);
  contextRef.current = context?.filter(l => l.src !== "inspection");
  const seen = useSeenLevels();
  const glowRef = useRef<{ key: string; prices: number[] }[]>([]);
  const marksRef = useRef(contextMarks);
  marksRef.current = contextMarks;
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const n = candles.length;
    const time = (i: number) => (candles[i].t / 1000) as UTCTimestamp;
    // The first bar at or after a moment; null before the first bar (the left edge), the last bar after the last.
    const barAt = (ms: number | null): number | null => {
      if (ms == null || !n || ms <= candles[0].t) return null;
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (candles[mid].t >= ms) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    const shade: { lo: number; hi: number; color: string; from: Time | null }[] = [];
    const segs: Seg[] = [];
    const glowing: { key: string; prices: number[] }[] = [];
    // The first visit: what is on the chart now is taken as seen.
    if (!seen.init && context?.length) markSeen(context.filter((l) => l.src && !["atr", "daily", "read", "inspection"].includes(l.src)).map(levelKey), true);
    for (const l of context ?? []) {
      const posted = l.from != null ? l.from : l.about?.at ? Date.parse(l.about.at) : l.about?.date ? Date.parse(`${l.about.date}T00:00:00Z`) : NaN;
      const i0 = barAt(Number.isFinite(posted) ? posted : null);
      const from = i0 == null ? null : time(i0);
      const lo = l.priceHigh != null ? Math.min(l.price, l.priceHigh) : l.price;
      const hi = l.priceHigh != null ? Math.max(l.price, l.priceHigh) : l.price;
      // The bar it was posted in does not count as reaching it: the coach drew it with that bar on screen.
      let touch: Time | null = null;
      for (let i = (i0 ?? -1) + 1; l.src !== "inspection" && i < n; i++) {
        if (candles[i].l <= hi && candles[i].h >= lo) {
          touch = time(i);
          break;
        }
      }
      const dash = l.dotted ? [2, 3] : l.dashed ? [6, 4] : [];
      // A level from an earlier call: the same colour for its kind, fainter and thinner, and never new.
      const older = l.earlier ? OLDER : 1;
      const color = faded(l.color, l.fade * (l.box ? 0.5 : 0.85) * older);
      const coachLevel = !!l.src && !["atr", "daily", "read", "inspection"].includes(l.src);
      const glow = coachLevel && !l.earlier && seen.init && !seen.keys[levelKey(l)] ? l.color : null;
      if (glow && !l.zone) glowing.push({ key: levelKey(l), prices: l.priceHigh != null ? [l.price, l.priceHigh] : [l.price] });
      // Named once, over the top of a zone; the faintest levels unnamed unless every level is asked to be.
      const named = !!l.title && (l.box || labelAll || l.fade >= 0.65);
      // "Tested" is said by the line itself: its dot where it was reached and the fainter rest.
      const title = coachLevel ? l.title.replace(/\s*[·(,-]?\s*\b(?:re)?tested\b\)?\s*$/i, "").replace(/\s*✓$/, "") : l.title;
      if (l.zone && l.priceHigh != null) {
        // A zone is its shading alone, faint, with no edges: its name sits inside it.
        shade.push({ lo, hi, from, color: faded(l.color, (l.box ? 0.16 : 0.12) * l.fade * older) });
        if (named) segs.push({ price: (lo + hi) / 2, color: faded(l.color, Math.max(0.6, l.fade) * older), from, touch, dash, glow: null, label: title, rank: l.fade * older, inside: true });
      } else (l.priceHigh != null ? [l.price, l.priceHigh] : [l.price]).forEach((price) => segs.push({ price, color, from, touch, dash, glow, thin: !!l.earlier, ...(named && price === hi ? { label: title, rank: l.fade * older } : {}) }));
    }
    const marks = (contextMarks ?? []).flatMap((m) => {
      const i = barAt(m.at);
      // Opened before the bars on screen: its arrow would sit on the wrong candle.
      return i == null ? [] : [{ time: time(i) as Time, price: m.price, color: m.color, up: m.long, text: m.text }];
    });
    a.zones.set(shade, segs, marks);
    glowRef.current = glowing;
    // The last bar's time and range are all a tick can change here.
  }, [context, contextMarks, epoch, candles.length, candles[candles.length - 1]?.h, candles[candles.length - 1]?.l, seen, labelAll]);
  /* A glowing level loses its glow once the mouse passes within a few pixels of it. */
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const onMove = (param: { point?: { x: number; y: number } }) => {
      const y = param.point?.y;
      if (y == null || !glowRef.current.length) return;
      const hit = glowRef.current.filter((g) => g.prices.some((p) => {
        const py = a.series.priceToCoordinate(p);
        return py != null && Math.abs(py - y) <= 6;
      }));
      if (hit.length) markSeen(hit.map((g) => g.key));
    };
    a.chart.subscribeCrosshairMove(onMove as any);
    return () => {
      try {
        a.chart.unsubscribeCrosshairMove(onMove as any);
      } catch {
        /* the chart went first */
      }
    };
  }, [epoch]);

  // Switched on or off between ticks: drawn at once, not at the next bar.
  useEffect(() => {
    drawBand();
  }, [band, bandMarkSize, epoch]);
  useEffect(() => {
    drawSqueeze();
  }, [squeeze, epoch]);
  useEffect(() => {
    drawOver();
  }, [overBand, epoch]);
  useEffect(() => {
    drawCurves();
    // A new bar moves the curves on with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overCurves, epoch, candles.length, interval]);

  useEffect(() => {
    const a = api.current;
    if (!a || candles.length === 0) return;
    const { series, colors } = a;

    const digits = digitsFor(candles[candles.length - 1].c);
    /*
     * A tick: the same bars with only the last one moved. That one bar is
     * updated in place, and the indicators over it are redrawn at most every
     * second and a half; the marks and the view are left as they are.
     */
    const lastK = candles[candles.length - 1];
    const prevK = candles[candles.length - 2];
    const before = prevK ? `${prevK.t}|${prevK.o}|${prevK.h}|${prevK.l}|${prevK.c}` : "";
    const rest: unknown[] = [a, direction, entryMs, exitMs, epoch, events, fills, seriesKey ?? tradeId, interval, digits, candleStyle];
    const was = a.drawn;
    const step = candles.length > 1 ? candles[1].t - candles[0].t : 0;
    a.drawn = { first: candles[0].t, last: lastK.t, n: candles.length, step, before, rest };
    redrawInd.current = () => {
      if (api.current !== a) return;
      a.indAt = Date.now();
      drawBand();
      drawSqueeze();
      drawOver();
    };
    if (visibleUntil == null && was && was.n === candles.length && was.first === candles[0].t && was.last === lastK.t && was.before === before && was.rest.every((x, i) => x === rest[i])) {
      const moved = tick(() => series.update(candleStyle === "normal" ? toBar(lastK) : styleCandles(bars(), candleStyle).at(-1)!));
      if (!moved) series.setData(styleCandles(bars(), candleStyle));
      if (Date.now() - (a.indAt ?? 0) > 1500) redrawInd.current();
      else if (!indTimer.current)
        indTimer.current = setTimeout(() => {
          indTimer.current = null;
          redrawInd.current();
        }, 1500);
      return;
    }
    series.applyOptions({
      priceFormat: { type: "price", precision: digits, minMove: 10 ** -digits },
    });
    series.setData(styleCandles(bars(), candleStyle));
    redrawInd.current();

    /* And the two instants, because a level line says at what price and these
       say when — the difference between "the stop was there" and "the stop was
       there for two days before it went". */
    const snap = (ms: number) => {
      let best = candles[0];
      for (const k of candles) {
        if (k.t > ms) break;
        best = k;
      }
      return (best.t / 1000) as UTCTimestamp;
    };
    const long = direction === "long";
    const shownBars = bars();
    let barWidth = Infinity;
    for (let i = 1; i < Math.min(candles.length, 50); i++) {
      const d = candles[i].t - candles[i - 1].t;
      if (d > 0 && d < barWidth) barWidth = d;
    }
    if (!Number.isFinite(barWidth)) barWidth = 60_000;
    const drawnUntil = shownBars.length ? shownBars[shownBars.length - 1].t + barWidth - 1 : -Infinity;
    const marks: SeriesMarker<Time>[] = [];
    fillHints.current.clear();
    if (events) {
      /* The replay: each thing that happened, on the bar it happened in, as
         it happens — a stop moved, a piece off, an add, the exit. */
      const tone = (k: ReplayEvent["kind"]) => (k === "stop" ? colors.stop : k === "target" || k === "partial" ? colors.target : k === "exit" ? colors.exit : k === "plan-hit" ? colors.text : colors.entry);
      const label = (e: ReplayEvent) =>
        e.kind === "entry" ? "in" : e.kind === "exit" ? "out" : e.kind === "stop" ? `SL ${e.stop != null ? num(e.stop) : ""}` : e.kind === "target" ? `TP ${e.targets[0] != null ? num(e.targets[0]) : ""}` : e.kind === "partial" || e.kind === "add" ? "" : "tape";
      for (const e of events) {
        if (e.at > drawnUntil) continue;
        const above = e.kind === "stop" ? !long : e.kind === "entry" ? !long : e.kind === "add" ? !long : long;
        marks.push({
          time: snap(e.at),
          position: above ? "aboveBar" : "belowBar",
          shape: e.kind === "entry" ? (long ? "arrowUp" : "arrowDown") : e.kind === "exit" ? "circle" : e.kind === "partial" || e.kind === "add" ? ((e.kind === "add") === long ? "arrowUp" : "arrowDown") : "square",
          // Fills as on the live chart: a buy green, a sell red.
          color: e.kind === "partial" || e.kind === "add" ? ((e.kind === "add") === long ? "#22c55e" : "#ef4444") : tone(e.kind),
          text: label(e),
          size: e.kind === "plan-hit" ? 0 : 1,
        });
      }
    } else if (entryMs != null && entryMs <= drawnUntil) {
      marks.push({
        time: snap(entryMs),
        position: long ? "belowBar" : "aboveBar",
        shape: long ? "arrowUp" : "arrowDown",
        color: colors.entry,
        text: "in",
      });
      if (exitMs != null && exitMs <= drawnUntil) {
        marks.push({
          time: snap(exitMs),
          position: long ? "aboveBar" : "belowBar",
          shape: "circle",
          color: colors.exit,
          text: "out",
        });
      }
      /*
       * The adds and the takes, on the bars they filled in. One order often
       * fills in many pieces, so a bar's fills of one kind are one mark with
       * a count; takes on the exit's own bar are the exit's pieces, already
       * marked "out".
       */
      const exitBar = exitMs != null ? snap(exitMs) : null;
      const byBar = new Map<number, Set<string>>();
      // V3 and V4: a buy and a sell on one bar apart, each with its share of the opening position.
      const parts = new Map<string, { time: number; kind: "add" | "partial"; pct: number | null }>();
      for (const f of fills ?? []) {
        if (f.time > drawnUntil || f.time < candles[0].t) continue;
        const time = snap(f.time);
        if (f.desc) {
          const info = fillHints.current.get(time) ?? [];
          info.push(f.desc);
          fillHints.current.set(time,info);
        }
        if (f.kind === "partial" && time === exitBar) continue;
        const kinds = byBar.get(time) ?? new Set<string>();
        kinds.add(f.kind);
        byBar.set(time,kinds);
        const had = parts.get(`${time}:${f.kind}`);
        const pct = f.pct ?? null;
        if (had) had.pct = had.pct != null && pct != null ? had.pct + pct : null;
        else parts.set(`${time}:${f.kind}`, { time, kind: f.kind, pct });
      }
      const pctText = (p: number | null) => (p == null ? "" : p < 1 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`);
      if (!focusLayout) for (const m of parts.values()) {
        // A buy is green and points up, a sell red and points down: a take on a long is a sell, an add a buy.
        const buy = (m.kind === "add") === long;
        marks.push({ time: m.time as UTCTimestamp, position: buy ? "belowBar" : "aboveBar", shape: buy ? "arrowUp" : "arrowDown", color: buy ? "#22c55e" : "#ef4444", text: pctText(m.pct) });
      }
      else for (const [time,kinds] of byBar) {
        const buy = kinds.has("add") === long;
        marks.push({ time:time as UTCTimestamp, position:buy ? "belowBar" : "aboveBar",
          shape:"circle",color:kinds.size>1 ? colors.text : buy ? "#22c55e" : "#ef4444",text:"" });
      }
      // The engine wants its marks in time order.
      marks.sort((x, y) => (x.time as number) - (y.time as number));
    }
    a.markers.setMarkers(marks);
    // The replay's view follows the newest bar, as a live chart would, with room on the right for its marks.
    if (visibleUntil != null) a.chart.timeScale().scrollToPosition(6, false);

    /*
     * Fit only when the window itself changed — a new trade, a new timeframe.
     * A background refetch returns the same bars in a new array, and fitting
     * on that would yank the view back to the default every few minutes,
     * undoing whatever the trader had just zoomed into.
     */
    // Keyed on where the window begins, not how many bars it holds: a live
    // bar appended every minute must not yank the view back to the default.
    // The server's window slides forward a bar at a time: bars that overlap the ones drawn before are the same
    // window, and only a market, a timeframe or a stretch of time not seen before fits the view again.
    // Bars held over from before are not yet this market's; bricks are cut afresh as their size moves.
    const bricks = candleStyle === "renko";
    const shape = `${seriesKey ?? tradeId}:${interval}${held ? ":held" : ""}${bricks ? ":renko" : ""}`;
    const slid = !!was && (bricks || was.step === step) && candles[0].t >= was.first && candles[0].t <= was.last && lastK.t >= was.last;
    if (shape !== a.shape || !slid) {
      a.shape = shape;
      // Another market or timeframe: the price scale goes back to automatic, or the new bars could sit off screen.
      a.series.priceScale().setAutoScale(true);
      setFreeScale(null);
      a.chart.timeScale().fitContent();
      // A trade's chart opens on the trade: from a few bars before it began to now.
      const from = startAtRef.current;
      const until = endAtRef.current;
      const plan = positionRef.current;
      if (plan?.frame) {
        const ts = a.chart.timeScale();
        ts.setVisibleLogicalRange(openingRange(candles, ts.width(), plan, plan.ahead ? null : from ?? null, aheadRef.current + 1));
      } else if (positionRef.current?.latest || positionRef.current?.ahead) {
        // fitContent/showLatest would crop the projected box against the price axis.
        a.chart.timeScale().setVisibleLogicalRange({from: Math.max(0, candles.length - 85), to: candles.length + 3 + aheadRef.current});
      } else if (from != null && until !== undefined) {
        // Closed in on the trade, as the Terminal opens: a few bars before the entry to a few after the exit (or
        // now), never fewer than 60 bars wide nor more than 250.
        const n = candles.length;
        const started = candles.findIndex((k) => k.t >= from);
        const i = started < 0 ? n - 1 : started;
        const j = until == null ? n - 1 : (() => {
          const at = candles.findIndex((k) => k.t >= until);
          return at < 0 ? n - 1 : at;
        })();
        let hi = until == null ? n + 3 + aheadRef.current : Math.min(n + 3, j + 20);
        let lo = Math.max(0, i - 20);
        if (hi - lo < 60) lo = Math.max(0, hi - 60);
        if (hi - lo < 60) hi = lo + 60;
        if (hi - lo > 250) lo = hi - 250;
        a.chart.timeScale().setVisibleLogicalRange({ from: lo, to: hi });
      } else if (from != null) {
        const i = candles.findIndex((k) => k.t >= from);
        if (i > 12) a.chart.timeScale().setVisibleLogicalRange({ from: i - 12, to: candles.length + 3 + aheadRef.current });
      } else {
        const spacing = zoomKey && zoomMemory?.get(zoomKey);
        showLatest(a.chart, candles.length);
        if (spacing) {
          a.chart.timeScale().applyOptions({barSpacing:spacing.spacing});
          if (spacing.offset < -1 && spacing.offset > -candles.length) a.chart.timeScale().scrollToPosition(spacing.offset,false);
        }
      }
    }
  }, [candles, direction, entryMs, exitMs, epoch, visibleUntil, events, fills, candleStyle]);

  const loadOlderRef = useRef(loadOlder);
  loadOlderRef.current = loadOlder;
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const ts = a.chart.timeScale();
    /* Twelve bars of runway before the edge: enough that the page lands
       before you reach the end of the data, not so much that a small nudge
       fetches history nobody wanted. */
    const onRange = (range: { from: number; to: number } | null) => {
      if (range && range.from < 12) void loadOlderRef.current();
    };
    ts.subscribeVisibleLogicalRangeChange(onRange);
    return () => ts.unsubscribeVisibleLogicalRangeChange(onRange);
    // Listened to once for a chart: the loader reads the bars as they stand through its ref.
  }, [epoch, tradeId, seriesKey, interval]);

  /** How close the pointer has to be to a line to mean it. */
  const GRAB_PX = 7;

  /** The y of a pointer event within the canvas, or null if we cannot say. */
  const yOf = (e: { clientY: number }) => {
    const host = hostRef.current;
    return host ? e.clientY - host.getBoundingClientRect().top : null;
  };

  /**
   * The draggable level nearest the pointer, if one is within reach.
   *
   * Nearest rather than first, because entry and stop sit on top of each other
   * on a tight setup and grabbing whichever happened to be drawn first is how
   * you rewrite the wrong number.
   */
  /*
   * The price scale kept readable. Every level puts a tag on the scale, and
   * around the price they used to pile into one block that hid the scale's
   * own numbers. The trade's own lines and the last price always keep theirs;
   * a coach's or a daily level, then a moving average, keeps its tag only
   * where it does not land on one already shown. Worked out again, at most
   * once a frame, whenever the view moves.
   */
  const axisShown = useRef<WeakMap<object, boolean>>(new WeakMap());
  const thinFrame = useRef(0);
  const lastClose = candles[candles.length - 1]?.c;
  useEffect(() => {
    const prices = levels.filter(l => !l.faint).map(l => l.price);
    if (lastClose != null) prices.push(lastClose);
    api.current?.zones.reserve(focusLayout ? prices : []);
  }, [epoch, levels, lastClose, focusLayout]);

  const thinAxis = () => {
    const a = api.current;
    if (!a) return;
    const y = (p: number) => a.series.priceToCoordinate(p);
    const kept: number[] = [];
    const room = (v: number | null) => v == null || !kept.some((k) => Math.abs(k - v) < axisGap);
    levels.forEach((l, i) => {
      const v = l.faint ? null : y(l.price);
      if (v != null && a.lines[i]) kept.push(v);
    });
    const last = candles.length ? y(candles[candles.length - 1].c) : null;
    if (last != null) kept.push(last);
    const set = (key: object, on: boolean, apply: (on: boolean) => void) => {
      if (axisShown.current.get(key) === on) return;
      axisShown.current.set(key, on);
      apply(on);
    };
    const want = a.contextWant ?? [];
    const order = want.map((w, i) => ({ ...w, i })).sort((p, q) => p.rank - q.rank);
    for (const w of order) {
      const line = a.contextLines[w.i];
      if (!line) continue;
      const v = y(w.price);
      const on = w.want && room(v);
      if (on && v != null) kept.push(v);
      set(line, on, (x) => line.applyOptions({ axisLabelVisible: x }));
    }
  };
  const thinLatest = useRef(thinAxis);
  thinLatest.current = thinAxis;
  const askThin = () => {
    if (thinFrame.current) return;
    thinFrame.current = requestAnimationFrame(() => {
      thinFrame.current = 0;
      thinLatest.current();
    });
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const ts = a.chart.timeScale();
    const settle = afterMove(askThin);
    const onRange = () => settle.moved();
    const onCross = () => {
      if (!settle.moving()) askThin();
    };
    ts.subscribeVisibleLogicalRangeChange(onRange);
    ts.subscribeSizeChange(askThin);
    a.chart.subscribeCrosshairMove(onCross);
    askThin();
    return () => {
      ts.unsubscribeVisibleLogicalRangeChange(onRange);
      ts.unsubscribeSizeChange(askThin);
      a.chart.unsubscribeCrosshairMove(onCross);
      settle.stop();
      cancelAnimationFrame(thinFrame.current);
      thinFrame.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch]);
  useEffect(() => askThin(), [candles, structure, levels, axisGap]);

  /*
   * The price scale, as on TradingView: on "auto" it fits the candles in view, so dragging the chart sideways
   * zooms in and out with them and a drag never moves it up or down. Dragging the price scale (or a wheel on it)
   * takes it off auto, and the chart then pans both ways; the "auto" toggle in the corner switches either way.
   */
  const [scaleBox, setScaleBox] = useState<{ x: number; y: number; auto: boolean } | null>(null);
  const readFree = () => {
    const a = api.current;
    if (!a) return;
    const auto = a.series.priceScale().options().autoScale !== false;
    const x = a.chart.timeScale().width();
    const y = a.chart.panes()[0]?.getHeight() ?? 0;
    if (!x || !y) return;
    setScaleBox((was) => (was && was.x === x && was.y === y && was.auto === auto ? was : { x, y, auto }));
  };
  const setFreeScale = (_: null) => requestAnimationFrame(readFree);
  /* The right-click menu, and what it switches. */
  const [menu, setMenu] = useState<{ x: number; y: number; price: number | null; alert: number | null; fib?: string | null; ind?: ChartIndicator | null } | null>(null);
  /** The indicator whose line is under the pointer (within a few pixels), on the price pane. */
  function indicatorAt(x: number, y: number): ChartIndicator | null {
    const a = api.current;
    if (!a) return null;
    const logical = a.chart.timeScale().coordinateToLogical(x);
    if (logical == null) return null;
    const i = Math.round(logical);
    const groups: [ChartIndicator, ISeriesApi<"Line">[]][] = [
      ["band", a.bandLines],
      ["ma", (structSeries.current?.lines ?? []) as ISeriesApi<"Line">[]],
      ["vwap", vwapSeries.current ? [vwapSeries.current as ISeriesApi<"Line">] : []],
    ];
    let best: ChartIndicator | null = null;
    let bd = 7;
    for (const [k, list] of groups)
      for (const s of list) {
        const d = s.dataByIndex(i, MismatchDirection.None) as { value?: number } | null;
        if (d?.value == null) continue;
        const c = s.priceToCoordinate(d.value);
        if (c != null && Math.abs(c - y) < bd) {
          bd = Math.abs(c - y);
          best = k;
        }
      }
    return best;
  }
  const fibActs = useFibActions(drawings, rulesCoin);
  /* A new alert being written: where, at what price, and the words. */
  const [alertDraft, setAlertDraft] = useState<{ x: number; y: number; /** The price it opened with, "" when none. */ from: string; price: string; text: string; busy: boolean } | null>(null);
  /** The price a new alert starts from; null where the menu was opened at none, or on an alert at that very price. */
  const alertAt = (m: { price: number | null; alert: number | null }): string | null => {
    const at = m.price?.toFixed(digitsFor(m.price)) ?? null;
    return at != null && at === m.alert?.toFixed(digitsFor(m.alert)) ? null : at;
  };
  // Another market: what was open belongs to the last one's prices.
  useEffect(() => {
    setMenu(null);
    setAlertDraft(null);
  }, [drawingsKey]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", key);
    };
  }, [menu]);
  const [drawingsShown, setDrawingsShown] = useState(true);
  useEffect(() => {
    if (!drawings) return;
    setDrawingsShown(drawings.drawingsVisible());
    return drawings.on("visibility", (v: boolean) => setDrawingsShown(v));
  }, [drawings]);
  /** Back to the opening view: the price scale automatic, the last 200 bars with a little room on the right. */
  const resetView = () => {
    const a = api.current;
    if (!a) return;
    a.series.priceScale().setAutoScale(true);
    setFreeScale(null);
    if (zoomKey) zoomMemory?.delete(zoomKey);
    showLatest(a.chart, bars().length);
    askThin();
  };
  /* Keys while the chart is under the pointer or the last thing clicked: R resets the view, F a fib, L and S a long or short position,
     Ctrl+Z (Cmd+Z) takes back the last drawing change, Ctrl+Shift+Z or Ctrl+Y brings it again. Typing in a field never reaches them. */
  const resetRef = useRef(resetView);
  resetRef.current = resetView;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      const dm = drawingsRef.current;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && ((k === "z" && e.shiftKey) || (k === "y" && !e.shiftKey))) {
        if (takesKey(hostRef.current, "undo") && drawingExtras(dm)?.redo()) e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && k === "z") {
        if (takesKey(hostRef.current, "undo") && drawingExtras(dm)?.undo()) e.preventDefault();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || !takesKey(hostRef.current, "letter")) return;
      const tool = k === "f" ? "fib-retracement" : k === "l" ? "long-position" : k === "s" ? "short-position" : null;
      if (k === "r") resetRef.current();
      else if (tool && dm) dm.setTool(dm.tool() === tool ? null : (tool as any));
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  const autoScale = () => {
    const ps = api.current?.series.priceScale();
    if (!ps) return;
    ps.setAutoScale(ps.options().autoScale === false);
    readFree();
    askThin();
  };
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // A drag or a wheel on the scale, or a double click on it, changes it: read back whether it is automatic.
    const after = () => requestAnimationFrame(() => {
      readFree();
      askThin();
    });
    host.addEventListener("dblclick", after);
    host.addEventListener("wheel", after, { passive: true });
    window.addEventListener("pointerup", after);
    // The toggle sits in the main pane's corner, wherever a resize or another pane puts it.
    const ro = new ResizeObserver(after);
    ro.observe(host);
    after();
    return () => {
      ro.disconnect();
      host.removeEventListener("dblclick", after);
      host.removeEventListener("wheel", after);
      window.removeEventListener("pointerup", after);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch]);
  useEffect(() => {
    api.current?.series.priceScale().setAutoScale(true);
    setFreeScale(null);
  }, [seriesKey, tradeId, interval, held, epoch]);
  // A pane that comes or goes changes the price pane's height, once the chart has laid itself out again.
  useEffect(() => {
    const t = setTimeout(readFree, 60);
    return () => clearTimeout(t);
  }, [studies, panesOn]);

  function grabAt(y: number): { field: LevelField; index: number; tradeId?: number } | null {
    const a = api.current;
    if (!a || !onLevelRef.current) return null;
    let field: LevelField | null = null;
    let index = -1;
    let near = GRAB_PX;
    const all = levelsRef.current;
    for (let i = 0; i < all.length; i++) {
      const l = all[i];
      if (!l.field) continue;
      const ly = a.series.priceToCoordinate(l.price);
      if (ly == null) continue;
      const d = Math.abs(ly - y);
      if (d <= near) {
        near = d;
        field = l.field;
        index = i;
      }
    }
    return field ? { field, index, tradeId: all[index].tradeId } : null;
  }

  /**
   * The price at a pointer position, rounded the way the instrument is quoted.
   *
   * Without the rounding a dragged stop lands on 4.1234567890123 — a number
   * that is not wrong so much as unsayable, and that reads in the field as
   * though the journal had invented precision nobody has.
   */
  function priceAt(y: number): number | null {
    const a = api.current;
    const raw = a?.series.coordinateToPrice(y);
    if (raw == null || !isFinite(raw as number)) return null;
    const v = Number(raw);
    return Number(v.toFixed(digitsFor(Math.abs(v))));
  }

  /*
   * Panning is turned OFF while the pointer is over a handle, not while a drag
   * is running.
   *
   * The engine listens on its own canvas, so by the time a React handler sees
   * the mousedown the chart has already decided it is being panned — there is
   * nothing left to prevent. Disabling it on approach means the press that
   * starts a drag never reaches a live pan in the first place. It comes
   * straight back on as soon as the pointer leaves the line.
   */
  function armFor(y: number | null) {
    const a = api.current;
    const host = hostRef.current;
    if (!a || !host) return;
    // While a drawing tool is armed the press belongs to the drawing, not to a level.
    const on = y != null && !drawingsRef.current?.tool() && grabAt(y) != null;
    // Every pointer move comes through here, including on a chart with no
    // handles at all. Reconfiguring the engine sixty times a second to tell it
    // the same thing it already knows is the kind of cost that only shows up
    // on somebody else's laptop.
    if (on === armedRef.current) return;
    armedRef.current = on;
    host.style.cursor = on ? "ns-resize" : "";
    a.chart.applyOptions({ handleScroll: !on, handleScale: on ? false : GLIDE_SCALE });
  }

  /* The level whose line the pointer is on, told to whoever links it to the coach's words. */
  function hoverLevelAt(x: number, y: number | null) {
    const a = api.current;
    let best: ContextLevel | null = null;
    if (a && y != null && !drawingsRef.current?.tool()) {
      let bd = 5;
      for (const l of contextRef.current ?? []) {
        for (const p of l.priceHigh != null ? [l.price, l.priceHigh] : [l.price]) {
          const c = a.series.priceToCoordinate(p);
          if (c != null && Math.abs(c - y) < bd) {
            bd = Math.abs(c - y);
            best = l;
          }
        }
      }
    }
    if (best) {
      if (hoverOff.current) clearTimeout(hoverOff.current);
      hoverOff.current = null;
      if (hoverLvlRef.current === best) return;
      hoverLvlRef.current = best;
      onContextHover?.(best);
    } else if (hoverLvlRef.current && !hoverOff.current) {
      hoverOff.current = setTimeout(() => {
        hoverOff.current = null;
        hoverLvlRef.current = null;
        onContextHover?.(null);
      }, 500);
    }
  }
  /** The day an earlier call's level was given: "Tue 8 Dec". */
  const givenOn = (l: ContextLevel): string => {
    const ms = l.from ?? Date.parse(l.about?.at ?? `${l.about?.date ?? ""}T12:00:00Z`);
    return Number.isFinite(ms) ? new Date(ms).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }) : "";
  };
  const nameOfSrc = (src: string) => sourceName?.(src) ?? ({ atr: "ATR", daily: "Daily levels", alert: "Alert" } as Record<string, string>)[src] ?? src;

  /* A trade's own line is drawn by its box and kept invisible; while it is held it shows, thick and dashed, so it is plain which line is moving. */
  function showHeld() {
    const drag = dragRef.current;
    const line = drag?.moved && drag.price != null ? api.current?.lines[drag.index] : null;
    line?.applyOptions({ price: drag!.price!, lineVisible: true, axisLabelVisible: true, lineWidth: 2, lineStyle: LineStyle.Dashed, title: drag!.field === "initialStop" ? stopTitle(drag!.price!, levelsRef.current[drag!.index]?.basis, rOnly) : drag!.field === "initialTarget" ? "TP" : "entry" });
  }

  // Last of all the effects: what was drawn on a replaced chart has let go of it by now.
  useEffect(() => {
    for (const c of gone.current.splice(0)) c.remove();
  }, [epoch]);
  useEffect(
    () => () => {
      setTimeout(() => {
        for (const c of gone.current.splice(0)) c.remove();
      }, 0);
    },
    [],
  );

  /**
   * The right-click menu, from anywhere on the chart: a line, a drawing, the price or time scale, an indicator's own
   * pane, or a tag or button lying over the candles. Only a text field keeps the browser's menu.
   */
  const openMenu = (e: React.MouseEvent<HTMLElement>) => {
    const a = api.current;
    const host = hostRef.current;
    const on = e.target as Element;
    // A popover opened from the chart is drawn elsewhere on the page, yet its events come through here.
    if (!a || !host || !e.currentTarget.contains(on) || on.closest("input, textarea")) return;
    e.preventDefault();
    if (on.closest('[data-testid="chart-menu"]')) return;
    const r = host.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    // Under the candles (an indicator's pane, the time scale) the pointer is at no price.
    const onPrices = y >= 0 && y < (a.chart.panes()[0]?.getHeight() ?? 0);
    const at = onPrices ? Number(a.series.coordinateToPrice(y) ?? NaN) : NaN;
    // A Fib under the mouse: picked, so its panel opens, and its server options lead the menu.
    const hov = drawings?.hoveredId?.() ?? null;
    const fib = hov && fibActs && (drawings!.drawings().find((d) => d.id === hov) as any)?.kind === "fib-retracement" ? hov : null;
    if (fib) drawings!.select([fib]);
    const toY = (p: number) => a.series.priceToCoordinate(p);
    const lines = onPrices ? contextRef.current ?? [] : [];
    // Right-clicked on an alert's line: the menu offers to remove it.
    const alert = lineNear(toY, lines.filter((l) => l.src === "alert").map((l) => l.price), y);
    // On a line (a horizontal line he drew, a level): its own price, not the pointer's.
    const onLine = onPrices
      ? lineNear(toY, [...(drawings && drawingsShown ? horizontalPrices(drawings.drawings() as any) : []), ...lines.filter((l) => l.src !== "alert").flatMap((l) => (l.priceHigh != null ? [l.price, l.priceHigh] : [l.price]))], y)
      : null;
    setAlertDraft(null);
    setMenu({ x, y, price: onLine ?? (at > 0 && isFinite(at) ? at : null), alert, fib, ind: onHideIndicator && onPrices ? indicatorAt(x, y) : null });
  };

  /* A click elsewhere closes an alert nothing was typed into. */
  const leaveDraft = (e: React.FocusEvent<HTMLInputElement>) => {
    if (!alertDraft || e.currentTarget.form?.contains(e.relatedTarget as Node | null)) return;
    if (!alertDraft.text.trim() && alertDraft.price === alertDraft.from && !alertDraft.busy) setAlertDraft(null);
  };

  const body = (
    <div className="relative min-w-0 flex-1" onContextMenu={openMenu}>
      {fillHint && <div className="pointer-events-none absolute left-2 top-7 z-20 max-w-[80%] rounded border bg-card/95 px-2 py-1 text-xs [overflow-wrap:anywhere]">{fillHint}</div>}
      {eventHint && <div role="tooltip" className="pointer-events-none absolute left-2 top-7 z-20 max-w-[75%] rounded border border-border bg-card/95 px-2 py-1 text-xs [overflow-wrap:anywhere]">{eventHint}</div>}
      {position?.frame && outside.length > 0 && onFitPosition && <button type="button"
        title={"Fit full trade · " + outside.join(" · ")}
        className="absolute right-16 top-2 z-10 max-w-[70%] whitespace-normal text-right rounded border border-border bg-card/95 px-2 py-1 text-xs hover:bg-secondary"
        onClick={()=>{ api.current?.series.priceScale().setAutoScale(true); setFreeScale(null); onFitPosition(); }}>
        {outside.map((label,i)=><span className="inline-block" key={label}>{i ? " · " : ""}{label}</span>)}
      </button>}
      {inspectFib && drawings && <FibInspector dm={drawings} coin={rulesCoin}/>}
      {days && days.length > 0 && <DayStrip api={api as any} host={hostRef} candles={drawnBars} days={days} epoch={epoch} onHide={() => hiddenOnChart.hide({ id: DAYS_ID, label: "Daily bias" })} />}
      {hoverLvl &&
        (() => {
          const l = hoverLvl.l;
          const label = (l.about?.label || l.title || "level").replace(/\s*✓$/, "");
          const all = bars();
          const last = all.length ? all[all.length - 1].c : null;
          const pct = last ? (l.price / last - 1) * 100 : null;
          const more = !!onContextPick && !!l.about;
          return (
            <div
              className="absolute z-20 flex max-w-[320px] items-center gap-1.5 rounded border border-border bg-card/95 px-1.5 py-0.5 text-[11px] shadow-md"
              style={{ left: Math.max(4, hoverLvl.x + 10), top: (hostRef.current?.offsetTop ?? 0) + hoverLvl.y - 26 }}
              data-testid="chart-level-hover"
            >
              <button
                type="button"
                disabled={!more}
                title={more ? "Open the whole context" : undefined}
                className={`flex min-w-0 items-center gap-1.5 text-left ${more ? "hover:text-primary" : ""}`}
                onClick={() => {
                  onContextPick?.(l, { x: hoverLvl.cx, y: hoverLvl.cy });
                  setHoverLvl(null);
                }}
                data-testid="chart-level-open"
              >
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: l.color }} />
                <span className="truncate">{label}</span>
                <span className="shrink-0 text-muted-foreground">{nameOfSrc(l.src)}</span>
                <span className="shrink-0 tabular-nums">{num(l.price)}</span>
                {l.earlier && givenOn(l) && <span className="shrink-0 text-muted-foreground">{givenOn(l)}</span>}
                {pct != null && <span className={`shrink-0 tabular-nums ${pct >= 0 ? "text-emerald-500" : "text-red-500"}`}>{`${pct >= 0 ? "+" : ""}${pct.toFixed(2)}%`}</span>}
                {more && <ChevronRight className="h-3 w-3 shrink-0 text-muted-foreground" />}
              </button>
              <button
                type="button"
                title="Hide on this chart"
                className="shrink-0 text-muted-foreground hover:text-foreground"
                onClick={() => {
                  hiddenOnChart.hide({ id: levelId(l), label: [label, nameOfSrc(l.src), l.earlier ? givenOn(l) : ""].filter(Boolean).join(" · ") });
                  setHoverLvl(null);
                }}
                data-testid="chart-level-hide"
              >
                <Eye className="h-3 w-3" />
              </button>
            </div>
          );
        })()}
      {hiddenOnChart.list.length > 0 && (
        <div className="absolute bottom-9 left-1 z-20 text-[11px]" data-testid="chart-hidden">
          {hiddenOpen && (
            <div className="mb-1 max-h-56 w-56 overflow-y-auto rounded border border-border bg-card/95 py-1 shadow-md">
              {hiddenOnChart.list.map((x) => (
                <button key={x.id} type="button" onClick={() => hiddenOnChart.show(x.id)} title="Show again" className="flex w-full items-center gap-1.5 px-2 py-0.5 text-left text-muted-foreground hover:bg-secondary/60 hover:text-foreground" data-testid="chart-hidden-item">
                  <EyeOff className="h-3 w-3 shrink-0" />
                  <span className="truncate">{x.label}</span>
                </button>
              ))}
            </div>
          )}
          <button type="button" onClick={() => setHiddenOpen((v) => !v)} aria-pressed={hiddenOpen} title="Hidden on this chart: click one to show it again" className="flex items-center gap-1 rounded bg-card/80 px-1.5 py-0.5 text-muted-foreground hover:text-foreground" data-testid="chart-hidden-toggle">
            <EyeOff className="h-3 w-3" />
            {hiddenOnChart.list.length}
          </button>
        </div>
      )}
      {assistPick && !held && <AssistPicker pick={assistPick} locate={(x,y) => {
        const a = api.current;
        if (!a || y < 0 || y >= a.chart.panes()[0].getHeight()) return null;
        const scale = a.chart.timeScale();
        if (x < 0 || x >= scale.width()) return null;
        const time = scale.coordinateToTime(x), price = a.series.coordinateToPrice(y);
        if (typeof time !== "number" || price == null || price <= 0) return null;
        return { time:time*1000, price, x:scale.timeToCoordinate(time) ?? x, y };
      }}/>}
      <Measure api={api as any} host={hostRef} candles={drawnBars} magnet={() => magnetOn(drawingsRef.current)} busy={() => drawingBusy(drawingsRef.current)} />
      <ZoomBox api={api as any} host={hostRef} epoch={epoch} />
      <ChartKeys host={hostRef} dm={drawings} opts={keys} />
      {alerts && <AlertBells api={api as any} host={hostRef} prices={(context ?? []).filter((l) => l.src === "alert").map((l) => l.price)} />}
      <Sessions api={api as any} host={hostRef} candles={drawnBars} interval={interval} symbol={seriesKey} epoch={epoch} />
      {drawingsKey && <Compare api={api as any} host={hostRef} candles={drawnBars} symbol={drawingsKey} interval={interval} epoch={epoch} />}
      {link && <CrosshairLink api={api as any} host={hostRef} group={link} epoch={epoch} />}
      <div
        ref={hostRef}
        style={{ height }}
        data-testid="chart-canvas"
        /*
         * Drag a level to where it belongs.
         *
         * Reading a price off the chart and typing it into a field is most of
         * what filling a trade in after the fact actually is, and the chart is
         * where the answer is. Pointer events rather than mouse: the same
         * handful of lines then works under a finger on a phone, where typing
         * a price to four decimals is worst.
         */
        onPointerDown={(e) => {
          if (!onLevelRef.current || e.button !== 0 || drawingsRef.current?.tool()) return;
          const y = yOf(e);
          const hit = y == null ? null : grabAt(y);
          if (!hit || y == null) return;
          e.preventDefault();
          const a = api.current;
          // The chart lets go before its own press arrives, even when no move came first to arm it.
          if (a && !armedRef.current) {
            armedRef.current = true;
            a.chart.applyOptions({ handleScroll: false, handleScale: false });
          }
          dragRef.current = { field: hit.field, tradeId: hit.tradeId, index: hit.index, moved: false, startY: y };
          e.currentTarget.setPointerCapture(e.pointerId);
          /* Nothing is reported yet. The price under a pointer NEAR a line is
             not that line's price, so emitting here would let a stray click
             nudge a stop from 4.2 to 4.1993 without anybody moving anything.
             The first actual move says what it means. */
        }}
        onPointerMove={(e) => {
          const y = yOf(e);
          const host = hostRef.current;
          if (host && y != null) boxShade.current?.hover({ x: e.clientX - host.getBoundingClientRect().left, y });
          markNear(y);
          const drag = dragRef.current;
          // A button held with no level in hand is someone else's gesture (a drawing moved, the chart panned):
          // the pan stays as that gesture left it, or the chart would start sliding along under the drawing.
          if (!drag) {
            if (!e.buttons) hoverLevelAt(host ? e.clientX - host.getBoundingClientRect().left : 0, y);
            return e.buttons ? undefined : armFor(y);
          }
          if (y == null) return;
          /* A few pixels of jitter, or a touch landing, is not a drag. Any
             pointermove used to count, so a click could still save a stop
             snapped to wherever the pointer twitched. */
          if (!drag.moved && Math.abs(y - drag.startY) < DRAG_SLOP) return;
          // At the chart's edge the line stops, in sight: let go there, the scale takes a running trade's line in and it can be picked up again.
          const price = priceAt(insidePane(y, api.current?.chart.panes()[0]?.getHeight() ?? 0));
          if (price == null) return;
          /* Moved here as well as through the caller: a parent that only
             writes on release would otherwise leave the line pinned where it
             started while the pointer walked away from it. */
          drag.moved = true;
          drag.price = price;
          e.currentTarget.style.cursor = "grabbing";
          showHeld();
          onLevelRef.current?.(drag.field, price, false, drag.tradeId);
        }}
        onPointerUp={(e) => {
          const drag = dragRef.current;
          if (!drag) return;
          dragRef.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            e.currentTarget.releasePointerCapture(e.pointerId);
          // Only where the pointer actually went somewhere. A press and a
          // release on the same pixel is a click, and a click is not an edit.
          const price = priceLetGo(drag);
          if (price != null) onLevelRef.current?.(drag.field, price, true, drag.tradeId);
          else if (!drag.moved && levelsRef.current[drag.index]?.field === drag.field) onLevelClick?.(drag.field);
          e.currentTarget.style.cursor = armedRef.current ? "ns-resize" : "";
          armFor(yOf(e));
        }}
        /* A cancelled gesture — the browser took the pointer, or the window
           lost focus mid-drag. Whatever the last preview said stands; there is
           no release price to commit, and inventing one from a pointer that is
           gone is worse than leaving the form holding it. */
        onPointerCancel={(e) => {
          const drag = dragRef.current;
          dragRef.current = null;
          /* The last preview is settled as it stands, so a box that followed the pointer is not left there with nothing behind it. */
          if (drag?.moved && drag.price != null) onLevelRef.current?.(drag.field, drag.price, true, drag.tradeId);
          e.currentTarget.style.cursor = armedRef.current ? "ns-resize" : "";
          armFor(null);
        }}
        onPointerLeave={(e) => {
          hoverLevelAt(0, null);
          markNear(null);
          boxShade.current?.hover(null);
          if (!dragRef.current && !e.buttons) armFor(null);
        }}
        onDoubleClick={(e) => {
          // On the pane only: a double click on the price scale resets it, as it always has.
          const a = api.current;
          const host = hostRef.current;
          if (!a || !host || drawingsRef.current?.tool()) return;
          if (e.clientX - host.getBoundingClientRect().left > a.chart.timeScale().width()) return;
          const y = yOf(e);
          const price = y == null ? null : priceAt(y);
          const boxId = y == null ? null : boxShade.current?.boxAt(e.clientX - host.getBoundingClientRect().left, y) ?? null;
          if (onMaximize && !e.shiftKey && y != null && y < a.chart.panes()[0].getHeight() && boxId == null && !boxShade.current?.onOpen(y) &&
            !grabAt(y) && !hoverLvlRef.current && !onPickRef.current && drawingsRef.current?.hoveredId() == null && !drawingsRef.current?.selection().length) {
            onMaximize();
            return;
          }
          if (price != null) onManageRef.current?.(price, e.clientX, e.clientY, boxId);
        }}
        onClick={(e) => {
          // A click on a coach's level (or inside its zone) says what it is; a level being dragged or a drawing tool keeps the click.
          const a = api.current;
          const picking = onPickRef.current;
          if (picking && a && hostRef.current && !drawingsRef.current?.tool()) {
            // A price being placed: the click's own time and price.
            const py = yOf(e);
            const at = a.chart.timeScale().coordinateToTime(e.clientX - hostRef.current.getBoundingClientRect().left);
            const price = py == null ? null : priceAt(py);
            if (typeof at === "number" && price != null) picking(at, price);
            return;
          }
          // A click on a trade waiting to fill picks it (its lines then drag).
          if (onBoxClickRef.current && a && hostRef.current && !drawingsRef.current?.tool()) {
            const by = yOf(e);
            const id = by == null || grabAt(by) != null ? null : boxShade.current?.boxAt(e.clientX - hostRef.current.getBoundingClientRect().left, by) ?? null;
            if (id != null) return onBoxClickRef.current(id);
          }
          const list = contextRef.current ?? [];
          if (!a || drawingsRef.current?.tool()) return;
          const y = yOf(e);
          if (y == null || grabAt(y) != null) return;
          // A coach's entry mark first: the arrow sits on its candle, so the click has to be near it both ways.
          const host = hostRef.current;
          if (host && onContextPick) {
            const x = e.clientX - host.getBoundingClientRect().left;
            let near: ContextLevel | null = null;
            let nd = 14;
            for (const m of marksRef.current ?? []) {
              if (!m.pick) continue;
              const k = m.at > (candles[0]?.t ?? Infinity) ? candles.find((c) => c.t >= m.at) : undefined;
              const mx = k ? a.chart.timeScale().timeToCoordinate((k.t / 1000) as Time) : null;
              const my = a.series.priceToCoordinate(m.price);
              if (mx == null || my == null) continue;
              const d = Math.hypot(mx - x, my - y);
              if (d < nd) {
                nd = d;
                near = m.pick;
              }
            }
            if (near) return onContextPick(near, { x: e.clientX, y: e.clientY });
          }
          if (!list.length) return setHoverLvl(null);
          let best: ContextLevel | null = null;
          let bd = 7;
          for (const l of list) {
            for (const p of l.priceHigh != null ? [l.price, l.priceHigh] : [l.price]) {
              const c = a.series.priceToCoordinate(p);
              if (c != null && Math.abs(c - y) < bd) {
                bd = Math.abs(c - y);
                best = l;
              }
            }
          }
          if (!best) {
            const price = a.series.coordinateToPrice(y);
            if (price != null) best = list.find((l) => l.priceHigh != null && price >= Math.min(l.price, l.priceHigh) && price <= Math.max(l.price, l.priceHigh)) ?? null;
          }
          // A click on a level holds its card; the card opens the rest.
          const ly = best ? a.series.priceToCoordinate(best.price) : null;
          setHoverLvl(best && host ? { l: best, x: e.clientX - host.getBoundingClientRect().left, y: ly ?? y, cx: e.clientX, cy: e.clientY } : null);
        }}
      />
      {menu && (
        <div
          className="absolute z-30 min-w-[170px] rounded-md border border-border bg-popover py-1 text-[12px] shadow-lg"
          style={{ left: Math.min(menu.x, (hostRef.current?.clientWidth ?? 9999) - 180) }}
          // Whole inside the chart however many rows it has: near the bottom its last ones were cut off.
          ref={(el) => {
            if (el) el.style.top = `${Math.max(0, Math.min(menu.y, (hostRef.current?.clientHeight ?? 9999) - el.offsetHeight))}px`;
          }}
          onPointerDown={(e) => e.stopPropagation()}
          data-testid="chart-menu"
        >
          {(
            [
              menu.ind && onHideIndicator && ["hide-ind", `Hide ${CHART_INDICATOR_NAMES[menu.ind]}`, () => onHideIndicator(menu.ind!)],
              menu.price != null && ["copy", `Copy price ${menu.price.toFixed(digitsFor(menu.price))}`, () => copyPrice(menu.price!)],
              menu.alert != null && alerts && ["alert-remove", `Remove alert ${menu.alert}`, () => alerts.remove(menu.alert!)],
              // Always offered. Where the pointer is at no price, or on an alert already there, the price is typed.
              alerts && ["alert", alertAt(menu) != null ? `Add alert at ${alertAt(menu)}` : "Add alert…", () => setAlertDraft({ x: menu.x, y: menu.y, from: alertAt(menu) ?? "", price: alertAt(menu) ?? "", text: "", busy: false })],
              ...(menu.fib && fibActs
                ? (() => {
                    const id = menu.fib;
                    const d = drawings?.drawings().find((x) => x.id === id) as any;
                    const bear = d?.points?.length >= 2 && Number(d.points[1].price) < Number(d.points[0].price);
                    const alerts = fibActs.alertsOf(id);
                    // The level of his under the pointer: an order that follows it, opened as a box (stop at the fib's start, target at its end) for him to drag.
                    const at = fibActs.anchors(id);
                    const near = at && menu.price != null ? FIB_LEVELS.map((c) => ({ c, p: fibAt(at, c) })).sort((x, y) => Math.abs(x.p - menu.price!) - Math.abs(y.p - menu.price!))[0] : null;
                    const up = at ? fibUp(at) : !bear;
                    return [
                      ...(near && rulesCoin
                        ? [
                            [
                              "fib-order",
                              `${up ? "Long" : "Short"} at ${coeffName(near.c)} · ${near.p.toFixed(digitsFor(near.p))}`,
                              async () => {
                                const rule = await fibActs.ensure(id);
                                if (rule != null) setUpTrade({ coin: rulesCoin, side: up ? "long" : "short", entry: near.p, stop: fibAt(at!, 1), target: fibAt(at!, 0), from: "chat", peg: `fib:${rule}:${near.c}` });
                              },
                            ],
                          ]
                        : []),
                      ["fib-follow", fibActs.following(id) ? `Stop following the ${bear ? "low" : "high"}` : `Follow the ${bear ? "low" : "high"}`, () => fibActs.follow(id, !fibActs.following(id))],
                      ...FIB_BANDS.slice(0, 2).map((b) => [`fib-alert-${b.name}`, `${alerts.some((x) => sameBand(x, b)) ? "✓ " : ""}Alert: ${b.name}`, () => fibActs.toggleAlert(id, b)]),
                    ];
                  })()
                : []),
              drawings && ["drawings", drawingsShown ? "Hide drawings" : "Show drawings", () => drawings.setDrawingsVisible(!drawingsShown)],
              indicatorsMenu && ["indicators", indicatorsMenu.hidden ? "Show indicators" : "Hide indicators", indicatorsMenu.toggle],
              ["reset", "Reset view", resetView],
            ].filter(Boolean) as [string, string, () => void][]
          ).map(([k, label, run]) => (
            <button
              key={k}
              type="button"
              className="block w-full px-3 py-1 text-left hover:bg-secondary"
              onClick={() => {
                run();
                setMenu(null);
              }}
              data-testid={`chart-menu-${k}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {alertDraft && alerts && (
        <form
          className="absolute z-30 flex w-[260px] items-center gap-1.5 rounded-md border border-border bg-popover p-1.5 shadow-lg"
          style={{ left: Math.max(0, Math.min(alertDraft.x, (hostRef.current?.clientWidth ?? 9999) - 266)), top: Math.max(0, Math.min(alertDraft.y, (hostRef.current?.clientHeight ?? 9999) - 44)) }}
          onPointerDown={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            if (alertDraft.busy || !(typedPrice(alertDraft.price, lastClose) > 0)) return;
            setAlertDraft({ ...alertDraft, busy: true });
            alerts.add(typedPrice(alertDraft.price, lastClose), alertDraft.text.trim()).then(
              () => setAlertDraft(null),
              () => setAlertDraft((d) => (d ? { ...d, busy: false } : d)),
            );
          }}
          data-testid="chart-alert-draft"
        >
          <input
            autoFocus={!alertDraft.from}
            value={alertDraft.price}
            onChange={(e) => setAlertDraft({ ...alertDraft, price: e.target.value.replace(/[^\d.,]/g, "") })}
            onKeyDown={(e) => e.key === "Escape" && setAlertDraft(null)}
            onBlur={leaveDraft}
            inputMode="decimal"
            placeholder="price"
            aria-label="Alert price"
            className="w-[76px] shrink-0 rounded border border-transparent bg-transparent px-1 py-1 font-mono text-[12px] outline-none focus:border-primary"
            data-testid="chart-alert-price"
          />
          <input
            autoFocus={!!alertDraft.from}
            value={alertDraft.text}
            onChange={(e) => setAlertDraft({ ...alertDraft, text: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setAlertDraft(null)}
            onBlur={leaveDraft}
            placeholder="what is it for"
            maxLength={300}
            className="min-w-0 flex-1 rounded border border-border/60 bg-background px-2 py-1 text-[12px] outline-none focus:border-primary"
            data-testid="chart-alert-text"
          />
          <button type="submit" disabled={alertDraft.busy || !(typedPrice(alertDraft.price, lastClose) > 0)} className="shrink-0 rounded bg-primary px-2 py-1 text-[12px] font-medium text-primary-foreground disabled:opacity-40" data-testid="chart-alert-save">
            Set
          </button>
        </form>
      )}
      {scaleBox && (
        <div className="absolute z-10 flex -translate-x-full -translate-y-full gap-1" style={{ left: scaleBox.x - 4, top: scaleBox.y - 4 - (days?.length ? 12 : 0) }}>
        <ScaleModes api={api as any} interval={interval} epoch={epoch} />
        <button
          type="button"
          onClick={autoScale}
          className={cn(
            "rounded border px-1.5 py-0.5 font-mono text-[11px] shadow-sm",
            scaleBox.auto ? "border-primary/50 bg-primary/15 text-primary" : "border-border bg-background/90 text-muted-foreground hover:text-foreground",
          )}
          title={scaleBox.auto ? "Auto: the price scale fits the candles in view. Click to fix it." : "Back to the automatic price scale"}
          aria-pressed={scaleBox.auto}
          data-testid="button-chart-auto-scale"
        >
          auto
        </button>
        </div>
      )}
      <div
        ref={hoverRef}
        className="pointer-events-none absolute z-20 hidden whitespace-nowrap rounded border border-border bg-popover/95 px-1.5 py-0.5 font-mono text-[11px] text-foreground shadow"
        style={{ display: "none" }}
        data-testid="chart-hover-tag"
      />
      <span
        ref={readoutRef}
        className="pointer-events-none absolute left-1 top-1 z-10 font-mono text-[11px] text-muted-foreground"
        data-testid="chart-ohlc"
      />
      {entryActions && nearEntry && actionY != null && actionY > 8 && actionY < height - 8 && (!entryActions.hasTp || !entryActions.hasSl) && (
        <div
          onPointerEnter={() => {
            nearEntryRef.current = true;
            setNearEntry(true);
          }}
          className="absolute left-2 z-10 flex -translate-y-1/2 gap-1"
          style={{ top: actionY }}
          data-testid="chart-entry-actions"
        >
          {!entryActions.hasTp && (
            <button
              type="button"
              onClick={entryActions.onTp}
              className="rounded border border-gain/50 bg-background/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-gain shadow-sm backdrop-blur transition-colors hover:bg-gain/15"
              data-testid="button-chart-add-tp"
            >
              +TP
            </button>
          )}
          {!entryActions.hasSl && (
            <button
              type="button"
              onClick={entryActions.onSl}
              className="rounded border border-loss/50 bg-background/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-loss shadow-sm backdrop-blur transition-colors hover:bg-loss/15"
              data-testid="button-chart-add-sl"
            >
              +SL
            </button>
          )}
        </div>
      )}
    </div>
  );
  if (!drawingsKey || !drawingsBar) return body;
  return (
    <div className="relative flex">
      <DrawingBar dm={drawings} onSetUp={onSetUp} rulesCoin={rulesCoin} height={height} />
      {body}
    </div>
  );
}
