import { useEffect, useMemo, useRef, useState } from "react";
import { CandlestickSeries, ColorType, CrosshairMode, LineSeries, LineStyle, createChart, type UTCTimestamp } from "lightweight-charts";
import type { CandleDoc } from "@shared/call-sheet";
import { useCallCandles } from "@/lib/call-sheet";
import { useTheme } from "@/components/shell";

/** A line across the chart: a coach's level, an entry, a stop. A zone when it has a second price. */
export interface ChartLevel {
  price: number;
  priceHigh?: number | null;
  /** The few characters drawn on the price scale. */
  title: string;
  color: string;
  dashed?: boolean;
}
export interface ChartMark {
  /** Seconds. */
  time: number;
  color: string;
}
type Tf = "5m" | "15m" | "1h" | "1d";
const TFS: Tf[] = ["5m", "15m", "1h", "1d"];

function palette(host: HTMLElement) {
  const cs = getComputedStyle(host);
  const tok = (name: string, alpha?: number, fallback = "#888888") => {
    const v = cs.getPropertyValue(name).trim();
    if (!v) return fallback;
    return alpha == null ? `hsl(${v})` : `hsl(${v} / ${alpha})`;
  };
  return { bg: tok("--card", undefined, "transparent"), text: tok("--muted-foreground"), grid: tok("--border", 0.45), up: "#10b981", down: "#ef4444" };
}

/**
 * A Call Sheet chart: the kept quarter-hour candles of a symbol with the
 * coaches' levels across it. Other timeframes are read when asked for. A
 * level is only ever shown here, on its price.
 */
export default function CallChart({ symbol, candles, levels, marks, height = 320, from, testId }: { symbol: string; candles: CandleDoc | null | undefined; levels: ChartLevel[]; marks?: ChartMark[]; height?: number; /** Seconds: start the view here rather than at the last few days. */ from?: number | null; testId?: string }) {
  const { theme } = useTheme();
  const [tf, setTf] = useState<Tf>("15m");
  const other = useCallCandles(tf === "15m" ? null : symbol, tf === "15m" ? null : tf);
  const doc = tf === "15m" ? candles : (other.data?.candles ?? null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const levelsKey = useMemo(() => JSON.stringify(levels), [levels]);
  const marksKey = useMemo(() => JSON.stringify(marks ?? []), [marks]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !doc?.t?.length) return;
    const colors = palette(host);
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: colors.bg }, textColor: colors.text, fontSize: 11 },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      rightPriceScale: { borderColor: colors.grid, scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { borderColor: colors.grid, timeVisible: tf !== "1d", secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const lastC = doc.c[doc.c.length - 1];
    const digits = Math.min(8, Math.max(2, 3 - Math.floor(Math.log10(Math.max(1e-12, lastC)))));
    const priceFormat = { type: "price" as const, precision: digits, minMove: 1 / 10 ** digits };
    const series =
      doc.line || !doc.o || !doc.h || !doc.l
        ? chart.addSeries(LineSeries, { color: colors.text, lineWidth: 2, priceFormat })
        : chart.addSeries(CandlestickSeries, { upColor: colors.up, downColor: colors.down, borderUpColor: colors.up, borderDownColor: colors.down, wickUpColor: colors.up, wickDownColor: colors.down, priceFormat });
    if (doc.line || !doc.o || !doc.h || !doc.l) (series as any).setData(doc.t.map((t, i) => ({ time: t as UTCTimestamp, value: doc.c[i] })));
    else (series as any).setData(doc.t.map((t, i) => ({ time: t as UTCTimestamp, open: (doc.o as number[])[i], high: (doc.h as number[])[i], low: (doc.l as number[])[i], close: doc.c[i] })));
    (JSON.parse(levelsKey) as ChartLevel[]).forEach((l) => {
      series.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: l.dashed ? LineStyle.Dashed : LineStyle.Solid, axisLabelVisible: true, title: l.title });
      if (l.priceHigh && l.priceHigh !== l.price) series.createPriceLine({ price: l.priceHigh, color: l.color, lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: "" });
    });
    const end = doc.t[doc.t.length - 1];
    const span = tf === "1d" ? 120 * 86400 : tf === "1h" ? 10 * 86400 : tf === "5m" ? 86400 : 3 * 86400;
    const start = from && from < end ? Math.max(doc.t[0], from - span / 6) : Math.max(doc.t[0], end - span);
    chart.timeScale().setVisibleRange({ from: start as UTCTimestamp, to: (end + doc.tf * 6) as UTCTimestamp });
    return () => chart.remove();
  }, [doc, levelsKey, marksKey, theme, tf, from]);

  return (
    <div data-testid={testId ?? `call-chart-${symbol}`}>
      <div className="mb-1 flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">{doc?.note ?? ""}</span>
        <div className="flex gap-0.5" role="group" aria-label={`${symbol} timeframe`}>
          {TFS.map((x) => (
            <button key={x} type="button" onClick={() => setTf(x)} aria-pressed={tf === x} className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${tf === x ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
              {x}
            </button>
          ))}
        </div>
      </div>
      {doc?.t?.length ? (
        <div ref={hostRef} style={{ height }} className="w-full overflow-hidden rounded-md border border-border" />
      ) : (
        <div style={{ height }} className="flex w-full items-center justify-center rounded-md border border-dashed border-border px-4 text-center text-xs text-muted-foreground">
          {tf !== "15m" && other.isLoading ? "Reading prices…" : (other.data?.error ?? "No price feed for this symbol yet, so its levels are not shown.")}
        </div>
      )}
    </div>
  );
}
