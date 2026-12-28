/**
 * Compare, as on TradingView: other markets (ES beside NQ, ETH beside BTC, up to four) each as a line over the candles, moved in
 * percent from the first bar in view. The line is drawn on the chart's own prices, starting at the candles' close
 * at the left edge, so the two moves read against each other while the chart's prices, trade lines and levels stay
 * real; its label at the right edge is the market and its move. Scrolling moves the starting bar with the view.
 *
 * Lines only (a spaghetti chart): the candles step back and the chart's own market is a line too, so every market
 * reads as its move from the same bar and the one in front is plain to see.
 *
 * The other market's bars come from the same route the terminal's charts read (/api/terminal/candles), cached
 * under the same key, at the chart's timeframe where the feed has it. The market compared is kept per chart market.
 */
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { LineSeries, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { ChartSpline, GitCompareArrows, X } from "lucide-react";
import type { Candle } from "@/components/chart/bits";
import { fetchTerminalPage, SHEET_FUTURES, sheetFeed, sources, useHlSymbols, useOnScreen, useTerminalCandles } from "@/lib/terminal";
import { scopedKey } from "@/lib/scoped-storage";
import { alignCloses, compareSymbol, feedInterval, firstVisibleIndex, keptList, MAX_COMPARED, marketName, onMainScale, pairedSymbol, pctText, percentFrom, toggleCompared, type Close } from "@/components/chart/compare-math";
import { LineStyle } from "lightweight-charts";

/** A market shut longer than this (a long weekend and then some) is not carried across the gap. */
const MAX_GAP = 4 * 86_400_000;
const keyOf = (symbol: string) => scopedKey(`edgeline.compare.v1.${marketName(symbol)}`);
const QUICK = ["ES", "NQ", "BTC", "ETH", "SOL"];

const linesKey = scopedKey("edgeline.compare.lines.v1");

function readKept(symbol: string): string[] {
  try {
    return keptList(localStorage.getItem(keyOf(symbol)), symbol);
  } catch {
    return [];
  }
}
function keep(symbol: string, others: string[]) {
  try {
    if (others.length) localStorage.setItem(keyOf(symbol), JSON.stringify(others));
    else localStorage.removeItem(keyOf(symbol));
  } catch {
    /* Storage blocked: the compare holds for this visit. */
  }
}
function readLinesOnly(): boolean {
  try {
    return localStorage.getItem(linesKey) === "1";
  } catch {
    return false;
  }
}

/** Told apart by the stroke, not by colour: green and red are up and down, blue is for buttons. */
const STROKES = [LineStyle.Solid, LineStyle.Dashed, LineStyle.Dotted, LineStyle.LargeDashed];
const OPACITY = [0.8, 0.7, 0.7, 0.6];

type Api = MutableRefObject<{ chart: IChartApi; series: ISeriesApi<"Candlestick"> } | null>;

/** One market's line over the chart, in percent from the first bar in view. Draws nothing of its own in the DOM. */
function CompareLine({
  api,
  host,
  candles,
  interval,
  epoch,
  other,
  slot,
  onFailed,
}: {
  api: Api;
  host: MutableRefObject<HTMLDivElement | null>;
  candles: Candle[];
  interval: string;
  epoch: number;
  other: string;
  /** Its place in the list: which stroke it is drawn with. */
  slot: number;
  onFailed: (other: string, failed: boolean) => void;
}) {
  const hl = useHlSymbols(true);
  const feed = useMemo(() => sheetFeed(other, hl.data, !hl.isFetched), [other, hl.data, !hl.isFetched]);
  const tf = feedInterval(interval);

  // The latest bars when the chart reaches the present (the cache the terminal's charts share); else the page
  // that ends where the chart does, for a trade from months ago.
  const n = candles.length;
  const lastT = n ? candles[n - 1].t : null;
  const step = n >= 2 ? candles[n - 1].t - candles[n - 2].t : 0;
  const recent = lastT == null || !(step > 0) || lastT >= Date.now() - 300 * step;
  const before = !recent && lastT != null ? Math.ceil((lastT + step) / step) * step : 0;
  useOnScreen(feed?.symbol ?? null, tf, feed?.feed ?? "binance", "beside");
  const live = useTerminalCandles(feed && recent ? feed.symbol : null, tf, feed?.feed);
  const past = useQuery({
    queryKey: ["compare-page", feed?.symbol, tf, feed?.feed, before],
    queryFn: () => fetchTerminalPage(feed!.symbol, tf, before, feed!.feed),
    enabled: !!feed && !recent && before > 0,
    staleTime: Infinity,
  });
  const q = recent ? live : past;
  // Bars kept up from the market compared before are not this one's.
  const data = recent && live.isPlaceholderData ? undefined : q.data;
  const bars: Close[] = useMemo(() => data?.candles ?? [], [data]);
  const barsRef = useRef(bars);
  barsRef.current = bars;
  const failed = !q.isFetching && (q.isError || (q.isSuccess && bars.length === 0));
  useEffect(() => onFailed(other, failed), [other, failed]); // eslint-disable-line react-hooks/exhaustive-deps

  const lineRef = useRef<ISeriesApi<"Line"> | null>(null);
  /** The candles' close at the bar the move is measured from: the label's percent is read against it. */
  const baseRef = useRef<number | null>(null);
  const sigRef = useRef("");
  const drawRef = useRef<() => void>(() => {});
  drawRef.current = () => {
    const a = api.current;
    const s = lineRef.current;
    if (!a || !s) return;
    const rows = a.series.data() as readonly { time: unknown; close?: number }[];
    const range = a.chart.timeScale().getVisibleLogicalRange();
    const from = firstVisibleIndex(range?.from, rows.length);
    const ob = barsRef.current;
    const sig = `${rows.length}|${rows[0]?.time}|${rows[rows.length - 1]?.time}|${from}|${ob.length}|${ob[ob.length - 1]?.t}|${ob[ob.length - 1]?.c}`;
    if (sig === sigRef.current) return;
    sigRef.current = sig;
    const times = rows.map((r) => Number(r.time) * 1000);
    const p = percentFrom(alignCloses(times, ob, MAX_GAP), from);
    const mainBase = p.baseIndex >= 0 ? rows[p.baseIndex]?.close : undefined;
    if (p.base == null || mainBase == null || !Number.isFinite(mainBase)) {
      baseRef.current = null;
      s.setData([]);
      return;
    }
    baseRef.current = mainBase;
    const vals = onMainScale(p.pct, mainBase);
    s.setData(rows.map((r, i) => (vals[i] == null ? { time: r.time as UTCTimestamp } : { time: r.time as UTCTimestamp, value: vals[i] as number })));
  };

  /* The line, on each chart while the market is compared. */
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const fg = host.current ? getComputedStyle(host.current).getPropertyValue("--foreground").trim() : "";
    const line = a.chart.addSeries(LineSeries, {
      color: fg ? `hsl(${fg} / ${OPACITY[slot % OPACITY.length]})` : "#D1D4DC",
      lineWidth: 2,
      lineStyle: STROKES[slot % STROKES.length],
      priceScaleId: a.series.options().priceScaleId ?? "right",
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: false,
      title: other,
      priceFormat: { type: "custom", minMove: 0.01, formatter: (v: number) => (baseRef.current ? pctText((v / baseRef.current - 1) * 100) : "") },
    });
    lineRef.current = line;
    sigRef.current = "";
    let raf = 0;
    const soon = () => {
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        drawRef.current();
      });
    };
    a.chart.timeScale().subscribeVisibleLogicalRangeChange(soon);
    a.series.subscribeDataChanged(soon);
    soon();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      lineRef.current = null;
      baseRef.current = null;
      try {
        a.chart.timeScale().unsubscribeVisibleLogicalRangeChange(soon);
        a.series.unsubscribeDataChanged(soon);
        a.chart.removeSeries(line);
      } catch {
        /* The chart went first, and took the line with it. */
      }
    };
  }, [epoch, other, slot]); // eslint-disable-line react-hooks/exhaustive-deps

  /* New bars of the other market. */
  useEffect(() => {
    sigRef.current = "";
    drawRef.current();
  }, [bars]);
  return null;
}

/**
 * Lines only: the chart's own market as a line in percent from the first bar in view, with the candles faded to
 * nothing, so it reads like the markets laid over it. The candles come back as they were when it is turned off.
 */
function OwnLine({ api, host, epoch, symbol }: { api: Api; host: MutableRefObject<HTMLDivElement | null>; epoch: number; symbol: string }) {
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const fg = host.current ? getComputedStyle(host.current).getPropertyValue("--foreground").trim() : "";
    const o = a.series.options();
    const was = { upColor: o.upColor, downColor: o.downColor, borderUpColor: o.borderUpColor, borderDownColor: o.borderDownColor, wickUpColor: o.wickUpColor, wickDownColor: o.wickDownColor };
    const clear = "rgba(0,0,0,0)";
    a.series.applyOptions({ upColor: clear, downColor: clear, borderUpColor: clear, borderDownColor: clear, wickUpColor: clear, wickDownColor: clear });
    let base: number | null = null;
    const line = a.chart.addSeries(LineSeries, {
      color: fg ? `hsl(${fg})` : "#FFFFFF",
      lineWidth: 2,
      priceScaleId: o.priceScaleId ?? "right",
      priceLineVisible: false,
      lastValueVisible: true,
      crosshairMarkerVisible: false,
      title: marketName(symbol),
      priceFormat: { type: "custom", minMove: 0.01, formatter: (v: number) => (base ? pctText((v / base - 1) * 100) : "") },
    });
    let raf = 0;
    const draw = () => {
      const rows = a.series.data() as readonly { time: unknown; close?: number }[];
      const from = firstVisibleIndex(a.chart.timeScale().getVisibleLogicalRange()?.from, rows.length);
      base = rows[from]?.close ?? null;
      line.setData(rows.map((r) => (Number.isFinite(r.close) ? { time: r.time as UTCTimestamp, value: r.close as number } : { time: r.time as UTCTimestamp })));
    };
    const soon = () => {
      if (!raf) raf = requestAnimationFrame(() => {
        raf = 0;
        draw();
      });
    };
    a.chart.timeScale().subscribeVisibleLogicalRangeChange(soon);
    a.series.subscribeDataChanged(soon);
    soon();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      try {
        a.chart.timeScale().unsubscribeVisibleLogicalRangeChange(soon);
        a.series.unsubscribeDataChanged(soon);
        a.chart.removeSeries(line);
        a.series.applyOptions(was);
      } catch {
        /* The chart went first. */
      }
    };
  }, [epoch, symbol]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export function Compare({
  api,
  host,
  candles,
  symbol,
  interval,
  epoch,
}: {
  api: Api;
  host: MutableRefObject<HTMLDivElement | null>;
  candles: Candle[];
  /** The chart's market. */
  symbol: string;
  interval: string;
  /** Bumped with every new chart: the lines are added to each. */
  epoch: number;
}) {
  const [others, setOthers] = useState<string[]>(() => readKept(symbol));
  useEffect(() => setOthers(readKept(symbol)), [symbol]);
  const [linesOnly, setLinesOnly] = useState(readLinesOnly);
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [right, setRight] = useState(64);
  const tf = feedInterval(interval);

  // Kept clear of the price scale, however wide its labels are.
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const w = a.chart.priceScale(a.series.options().priceScaleId ?? "right").width();
    if (w > 0) setRight((x) => (x === w + 6 ? x : w + 6));
  });

  const set = (next: string[]) => {
    setOthers(next);
    keep(symbol, next);
  };
  const choose = (raw: string) => {
    const s = compareSymbol(raw);
    if (!s || marketName(s) === marketName(symbol)) return;
    set(toggleCompared(others, s));
    setTyped("");
    if (others.length + 1 >= MAX_COMPARED) setOpen(false);
  };
  const remove = (s: string) => set(others.filter((o) => o !== s));
  const flipLines = () => {
    const v = !linesOnly;
    setLinesOnly(v);
    try {
      localStorage.setItem(linesKey, v ? "1" : "0");
    } catch {
      /* not kept */
    }
  };
  const onFailed = (o: string, f: boolean) => setFailed((x) => (!!x[o] === f ? x : { ...x, [o]: f }));
  const suggest = Array.from(new Set([pairedSymbol(symbol), ...QUICK])).filter((s) => (sources.futures || !SHEET_FUTURES.includes(s)) && s !== marketName(symbol) && !others.includes(s));

  return (
    <div className="absolute top-1 z-20 flex flex-col items-end gap-1" style={{ right }} onPointerDown={(e) => e.stopPropagation()} data-testid="chart-compare">
      {others.map((o, i) => (
        <CompareLine key={o} api={api} host={host} candles={candles} interval={interval} epoch={epoch} other={o} slot={i} onFailed={onFailed} />
      ))}
      {linesOnly && others.length > 0 && <OwnLine api={api} host={host} epoch={epoch} symbol={symbol} />}
      <div className="flex items-center gap-1">
        {others.map((o) => (
          <span key={o} className={`flex items-center gap-1 rounded border border-border bg-background/80 px-1.5 py-0.5 font-mono text-[11px] backdrop-blur ${failed[o] ? "text-muted-foreground line-through" : "text-foreground"}`} title={failed[o] ? `No ${tf} bars for ${o}` : `${o}: its move from the first bar in view`}>
            <button type="button" onClick={() => setOpen((x) => !x)} data-testid={`chart-compare-symbol-${o}`}>
              {o}
            </button>
            <button type="button" onClick={() => remove(o)} className="text-muted-foreground hover:text-foreground" title={`Remove ${o}`} aria-label={`Remove ${o}`} data-testid={`chart-compare-remove-${o}`}>
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
        {others.length > 0 && (
          <button type="button" onClick={flipLines} aria-pressed={linesOnly} className={`rounded p-1 hover:bg-secondary ${linesOnly ? "text-foreground" : "text-muted-foreground hover:text-foreground"}`} title={linesOnly ? "Candles back" : "Lines only: every market as its move from the first bar in view"} aria-label="Lines only" data-testid="chart-compare-lines">
            <ChartSpline className="h-3.5 w-3.5" />
          </button>
        )}
        {others.length < MAX_COMPARED && (
          <button type="button" onClick={() => setOpen((x) => !x)} className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground" title="Compare with another market" aria-label="Compare" data-testid="chart-compare-open">
            <GitCompareArrows className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {open && (
        <form
          className="flex w-44 flex-col gap-1 rounded-md border border-border bg-popover p-1.5 shadow-lg"
          onSubmit={(e) => {
            e.preventDefault();
            choose(typed || suggest[0] || "");
          }}
        >
          <input
            autoFocus
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
            placeholder={suggest[0]}
            className="h-6 rounded border border-border bg-background px-1.5 font-mono text-[11px] uppercase"
            aria-label="Market to compare"
            data-testid="chart-compare-input"
          />
          <div className="flex flex-wrap gap-1">
            {suggest.map((s) => (
              <button key={s} type="button" onClick={() => choose(s)} className="rounded border border-border px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground hover:text-foreground" data-testid={`chart-compare-pick-${s}`}>
                {s}
              </button>
            ))}
          </div>
        </form>
      )}
    </div>
  );
}
