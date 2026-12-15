/**
 * Compare, as on TradingView: another market (ES beside NQ, ETH beside BTC) as one line over the candles, moved in
 * percent from the first bar in view. The line is drawn on the chart's own prices, starting at the candles' close
 * at the left edge, so the two moves read against each other while the chart's prices, trade lines and levels stay
 * real; its label at the right edge is the market and its move. Scrolling moves the starting bar with the view.
 *
 * The other market's bars come from the same route the terminal's charts read (/api/terminal/candles), cached
 * under the same key, at the chart's timeframe where the feed has it. The market compared is kept per chart market.
 */
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { LineSeries, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { GitCompareArrows, X } from "lucide-react";
import type { Candle } from "@/components/chart/bits";
import { fetchTerminalPage, sheetFeed, useHlSymbols, useTerminalCandles } from "@/lib/terminal";
import { scopedKey } from "@/lib/scoped-storage";
import { alignCloses, compareSymbol, feedInterval, firstVisibleIndex, marketName, onMainScale, pairedSymbol, pctText, percentFrom, type Close } from "@/components/chart/compare-math";

/** A market shut longer than this (a long weekend and then some) is not carried across the gap. */
const MAX_GAP = 4 * 86_400_000;
const keyOf = (symbol: string) => scopedKey(`edgeline.compare.v1.${marketName(symbol)}`);
const QUICK = ["ES", "NQ", "BTC", "ETH", "SOL"];

function readKept(symbol: string): string | null {
  try {
    return localStorage.getItem(keyOf(symbol));
  } catch {
    return null;
  }
}
function keep(symbol: string, other: string | null) {
  try {
    if (other) localStorage.setItem(keyOf(symbol), other);
    else localStorage.removeItem(keyOf(symbol));
  } catch {
    /* Storage blocked: the compare holds for this visit. */
  }
}

export function Compare({
  api,
  host,
  candles,
  symbol,
  interval,
  epoch,
}: {
  api: MutableRefObject<{ chart: IChartApi; series: ISeriesApi<"Candlestick"> } | null>;
  host: MutableRefObject<HTMLDivElement | null>;
  candles: Candle[];
  /** The chart's market. */
  symbol: string;
  interval: string;
  /** Bumped with every new chart: the line is added to each. */
  epoch: number;
}) {
  const [other, setOther] = useState<string | null>(() => readKept(symbol));
  useEffect(() => setOther(readKept(symbol)), [symbol]);
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [right, setRight] = useState(64);

  const hl = useHlSymbols(!!other);
  const feed = useMemo(() => (other ? sheetFeed(other, hl.data, hl.isPending) : null), [other, hl.data, hl.isPending]);
  const tf = feedInterval(interval);

  // The latest bars when the chart reaches the present (the cache the terminal's charts share); else the page
  // that ends where the chart does, for a trade from months ago.
  const n = candles.length;
  const lastT = n ? candles[n - 1].t : null;
  const step = n >= 2 ? candles[n - 1].t - candles[n - 2].t : 0;
  const recent = lastT == null || !(step > 0) || lastT >= Date.now() - 300 * step;
  const before = !recent && lastT != null ? Math.ceil((lastT + step) / step) * step : 0;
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
  const failed = !!other && !q.isFetching && (q.isError || (q.isSuccess && bars.length === 0));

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
    const w = a.chart.priceScale(a.series.options().priceScaleId ?? "right").width();
    if (w > 0) setRight((x) => (x === w + 6 ? x : w + 6));
  };

  /* The line, on each chart while a market is compared. */
  useEffect(() => {
    const a = api.current;
    if (!a || !other) return;
    const fg = host.current ? getComputedStyle(host.current).getPropertyValue("--foreground").trim() : "";
    const line = a.chart.addSeries(LineSeries, {
      // Neutral: green and red are up and down, blue is for buttons.
      color: fg ? `hsl(${fg} / 0.75)` : "#D1D4DC",
      lineWidth: 2,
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
  }, [epoch, other]); // eslint-disable-line react-hooks/exhaustive-deps

  /* New bars of the other market. */
  useEffect(() => {
    sigRef.current = "";
    drawRef.current();
  }, [bars]);

  const choose = (raw: string) => {
    const s = compareSymbol(raw);
    if (!s || marketName(s) === marketName(symbol)) return;
    setOther(s);
    keep(symbol, s);
    setOpen(false);
    setTyped("");
  };
  const remove = () => {
    setOther(null);
    keep(symbol, null);
    setOpen(false);
  };
  const suggest = Array.from(new Set([pairedSymbol(symbol), ...QUICK])).filter((s) => s !== marketName(symbol) && s !== other);

  return (
    <div className="absolute top-1 z-20 flex flex-col items-end gap-1" style={{ right }} onPointerDown={(e) => e.stopPropagation()} data-testid="chart-compare">
      {other ? (
        <span className={`flex items-center gap-1 rounded border border-border bg-background/80 px-1.5 py-0.5 font-mono text-[11px] backdrop-blur ${failed ? "text-muted-foreground line-through" : "text-foreground"}`} title={failed ? `No ${tf} bars for ${other}` : undefined}>
          <button type="button" onClick={() => setOpen((o) => !o)} title="Compare with another market" data-testid="chart-compare-symbol">
            {other}
          </button>
          <button type="button" onClick={remove} className="text-muted-foreground hover:text-foreground" title={`Remove ${other}`} aria-label={`Remove ${other}`} data-testid="chart-compare-remove">
            <X className="h-3 w-3" />
          </button>
        </span>
      ) : (
        <button type="button" onClick={() => setOpen((o) => !o)} className="rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground" title="Compare with another market" aria-label="Compare" data-testid="chart-compare-open">
          <GitCompareArrows className="h-3.5 w-3.5" />
        </button>
      )}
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
