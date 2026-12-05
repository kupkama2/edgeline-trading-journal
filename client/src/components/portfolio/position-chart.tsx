import { useEffect, useRef, useState } from "react";
import { CANDLE_DOWN, CANDLE_UP } from "@/lib/chart-theme";
import { useQuery } from "@tanstack/react-query";
import { CandlestickSeries, ColorType, CrosshairMode, LineStyle, createChart, createSeriesMarkers, type SeriesMarker, type UTCTimestamp } from "lightweight-charts";
import { useTheme } from "@/components/shell";
import type { PositionMoves } from "@shared/position-moves";

/**
 * A followed position's daily candles, drawn the way a trade's chart is:
 * the same library, the same colours. Every step the portfolio took is an
 * arrow on its day (up under the bar where it bought, down over it where
 * it sold) and the average entry is a dashed line across.
 */
interface Series {
  bars: { t: number; o: number; h: number; l: number; c: number }[];
  /** Real candles from a venue, or bars built from daily closes (a body, no wick). */
  barsFrom: "venue" | "closes";
  source: "market" | "records";
  price: number | null;
}

const price = (n: number) => (n >= 1 ? n.toLocaleString(undefined, { maximumFractionDigits: 2 }) : n.toLocaleString(undefined, { maximumSignificantDigits: 4 }));
const pct = (n: number | null) => (n == null ? "" : `${n >= 0 ? "+" : "−"}${Math.abs(n) >= 100 ? Math.round(Math.abs(n)) : Math.abs(n).toFixed(1)}%`);
const DAY = 86400_000;

/** The chart is a canvas: its colours are read off the theme's own properties, as the trade chart reads them. */
function palette(host: HTMLElement) {
  const cs = getComputedStyle(host);
  const tok = (name: string, alpha?: number, fallback = "#888888") => {
    const v = cs.getPropertyValue(name).trim();
    if (!v) return fallback;
    return alpha == null ? `hsl(${v})` : `hsl(${v} / ${alpha})`;
  };
  return { bg: tok("--card", undefined, "transparent"), text: tok("--muted-foreground"), grid: tok("--border", 0.45), up: CANDLE_UP, down: CANDLE_DOWN, entry: "#38bdf8" };
}

export default function PositionChart({ portfolio, p, avgEntry }: { portfolio: "sigil" | "astekz"; p: PositionMoves; avgEntry: number | null }) {
  const { theme } = useTheme();
  const q = useQuery<Series>({
    queryKey: ["/api/followed/series", portfolio, p.key],
    queryFn: async () => {
      const r = await fetch(`/api/followed/series?portfolio=${portfolio}&key=${encodeURIComponent(p.key)}`, { credentials: "include" });
      if (!r.ok) throw new Error(String(r.status));
      return r.json();
    },
    staleTime: 30 * 60_000,
    retry: false,
  });
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [read, setRead] = useState<string | null>(null);
  const bars = q.data?.bars ?? [];

  useEffect(() => {
    const host = hostRef.current;
    if (!host || bars.length < 2) return;
    const colors = palette(host);
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: colors.bg }, textColor: colors.text, fontSize: 10 },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      rightPriceScale: { borderColor: colors.grid, scaleMargins: { top: 0.16, bottom: 0.16 } },
      timeScale: { borderColor: colors.grid, timeVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const digits = Math.min(10, Math.max(2, 3 - Math.floor(Math.log10(Math.max(1e-12, bars[bars.length - 1].c)))));
    const series = chart.addSeries(CandlestickSeries, {
      upColor: colors.up,
      downColor: colors.down,
      borderUpColor: colors.up,
      borderDownColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
      priceLineVisible: false,
      priceFormat: { type: "price", precision: digits, minMove: 1 / 10 ** digits },
    });
    series.setData(bars.map((k) => ({ time: (k.t / 1000) as UTCTimestamp, open: k.o, high: k.h, low: k.l, close: k.c })));
    if (avgEntry != null) series.createPriceLine({ price: avgEntry, color: colors.entry, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "avg entry" });

    // Each step on the bar of its day: the nearest bar, since a step is dated by day and a bar by its open.
    const nearest = (t: number) => bars.reduce((best, k) => (Math.abs(k.t - t) < Math.abs(best.t - t) ? k : best), bars[0]).t;
    const marks: SeriesMarker<UTCTimestamp>[] = p.steps
      .map((s) => {
        const buy = s.kind === "open" || s.kind === "add";
        const t = nearest(new Date(`${s.date.slice(0, 10)}T00:00:00Z`).getTime());
        return {
          time: (t / 1000) as UTCTimestamp,
          position: buy ? ("belowBar" as const) : ("aboveBar" as const),
          shape: buy ? ("arrowUp" as const) : ("arrowDown" as const),
          // Blue and orange for what they did; green and red stay with the candles.
          color: buy ? "#38bdf8" : "#fb923c",
          // Only the ends are named: adds on days in a row would write their percentages over each other, and the list below has them.
          text: s.kind === "open" ? "open" : s.kind === "close" ? "closed" : "",
        };
      })
      .sort((a, b) => (a.time as number) - (b.time as number));
    createSeriesMarkers(series, marks);

    // From a month before the first step to the last bar: the run-up, the steps, and what price has done since.
    const first = Math.min(...p.steps.map((s) => new Date(`${s.date.slice(0, 10)}T00:00:00Z`).getTime()));
    // Never past the last bar: a history that ends before the first step would otherwise ask for a range that runs backwards.
    const from = Math.min(bars[bars.length - 1].t - DAY, Math.max(bars[0].t, first - 30 * DAY));
    chart.timeScale().setVisibleRange({ from: (from / 1000) as UTCTimestamp, to: (bars[bars.length - 1].t / 1000) as UTCTimestamp });

    chart.subscribeCrosshairMove((param) => {
      const k = param.time != null ? (param.seriesData.get(series) as { open: number; high: number; low: number; close: number } | undefined) : undefined;
      if (!k) return setRead(null);
      const when = new Date((param.time as number) * 1000).toLocaleDateString([], { day: "numeric", month: "short" });
      setRead(`${when} · O ${price(k.open)} H ${price(k.high)} L ${price(k.low)} C ${price(k.close)}${avgEntry ? ` · ${pct((k.close / avgEntry - 1) * 100)} vs avg entry` : ""}`);
    });
    return () => chart.remove();
    // The theme is a dependency so the canvas is redrawn in the new colours.
  }, [bars, avgEntry, p.steps, theme]);

  if (q.isLoading) return <p className="py-6 text-center text-[12px] text-muted-foreground">Loading the price history…</p>;
  if (q.isError) return <p className="py-4 text-center text-[12px] text-amber-500">The price history could not be read just now. Close the card and open it again to retry.</p>;
  if (bars.length < 2) return <p className="py-4 text-center text-[12px] text-muted-foreground">Not enough price history on record to draw this one yet.</p>;
  const last = bars[bars.length - 1];
  return (
    <div className="mt-2" data-testid={`moves-chart-${p.symbol}`}>
      <p className="mb-1 min-h-4 font-mono text-[12px] text-muted-foreground" data-testid={`moves-chart-read-${p.symbol}`}>
        {read ?? `Last ${price(last.c)}${avgEntry ? ` · ${pct((last.c / avgEntry - 1) * 100)} vs avg entry` : ""}`}
      </p>
      <div ref={hostRef} className="h-56 w-full" />
      <p className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-muted-foreground">
        <span>
          <span className="text-sky-400">▲</span> opened or added
        </span>
        <span>
          <span className="text-orange-400">▼</span> cut or closed
        </span>
        <span>
          {q.data?.barsFrom === "venue"
            ? "Daily candles from Hyperliquid's perp of the same coin."
            : q.data?.source === "market"
              ? "Daily bars from closing prices: a body with no wick, since no venue here trades it."
              : "Bars from the portfolio's own daily records."}{" "}
          Steps are marked on the day the change was seen.
        </span>
      </p>
    </div>
  );
}
