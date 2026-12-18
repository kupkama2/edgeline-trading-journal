import { useEffect, useRef } from "react";
import { CandlestickSeries, ColorType, CrosshairMode, LineStyle, createChart, type IChartApi, type IPriceLine, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { CANDLE_DOWN, CANDLE_UP } from "@/lib/chart-theme";
import { useTheme } from "@/components/shell";
import type { PaperBar } from "@shared/paper";

/** A price drawn across the chart: an entry, a stop or a target, of a position, a resting order or the ticket. */
export interface PaperLine {
  price: number;
  color: string;
  /** What it is, on the price axis. */
  title: string;
  /** Solid: in the market. Dashed: resting. Dotted: only on the ticket so far. */
  style: "solid" | "dashed" | "dotted";
}

const STYLE = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.SparseDotted } as const;
const digitsFor = (price: number) => Math.min(10, Math.max(2, 3 - Math.floor(Math.log10(Math.max(1e-12, price)))));
/** A price as the chart's axis writes it. */
export const roundPaperPrice = (price: number): number => Number(price.toFixed(digitsFor(price)));

function palette(host: HTMLElement) {
  const cs = getComputedStyle(host);
  const tok = (name: string, alpha?: number, fallback = "#888888") => {
    const v = cs.getPropertyValue(name).trim();
    if (!v) return fallback;
    return alpha == null ? `hsl(${v})` : `hsl(${v} / ${alpha})`;
  };
  return { bg: tok("--card", undefined, "transparent"), text: tok("--muted-foreground"), grid: tok("--border", 0.45) };
}

/**
 * The paper account's chart: the market's candles with the account's prices drawn on them. A click on it
 * hands back the price under the pointer, which the ticket puts in whichever field is waiting for one.
 */
export function PaperChart({ id, candles, lines, onPick, picking }: { id: string; candles: PaperBar[]; lines: PaperLine[]; onPick: (price: number) => void; picking: string | null }) {
  const { theme } = useTheme();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const drawn = useRef<IPriceLine[]>([]);
  const pick = useRef(onPick);
  pick.current = onPick;
  const ready = candles.length > 1;
  const lastClose = ready ? candles[candles.length - 1].c : 0;
  const digits = ready ? digitsFor(lastClose) : 2;

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !ready) return;
    const colors = palette(host);
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: colors.bg }, textColor: colors.text, fontSize: 11 },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      rightPriceScale: { borderColor: colors.grid, scaleMargins: { top: 0.14, bottom: 0.14 } },
      timeScale: { borderColor: colors.grid, timeVisible: true, secondsVisible: false, rightOffset: 6 },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: CANDLE_UP,
      downColor: CANDLE_DOWN,
      borderUpColor: CANDLE_UP,
      borderDownColor: CANDLE_DOWN,
      wickUpColor: CANDLE_UP,
      wickDownColor: CANDLE_DOWN,
      priceFormat: { type: "price", precision: digits, minMove: 1 / 10 ** digits },
    });
    /*
     * The page's own click, not the chart's: the chart reads two quick clicks as a double click and reports
     * one, and the stop and the target are set by exactly that, one click after the other. A drag that pans
     * the chart is not a click, and neither is the second half of a double click on one spot.
     */
    let pressed: { x: number; y: number } | null = null;
    let last: { y: number; at: number } | null = null;
    const down = (e: PointerEvent) => (pressed = { x: e.clientX, y: e.clientY });
    const click = (e: MouseEvent) => {
      const from = pressed;
      pressed = null;
      if (!from || Math.hypot(e.clientX - from.x, e.clientY - from.y) > 4) return;
      const box = host.getBoundingClientRect();
      const x = e.clientX - box.left;
      const y = e.clientY - box.top;
      // On the candles, not on the price or the time axis.
      if (x > chart.timeScale().width() || y > box.height - chart.timeScale().height()) return;
      const again = last && e.timeStamp - last.at < 400 && Math.abs(y - last.y) < 4;
      last = { y, at: e.timeStamp };
      if (again) return;
      const raw = series.coordinateToPrice(y);
      if (raw != null && raw > 0) pick.current(roundPaperPrice(raw as number));
    };
    host.addEventListener("pointerdown", down, true);
    host.addEventListener("click", click);
    chartRef.current = chart;
    seriesRef.current = series;
    drawn.current = [];
    return () => {
      chartRef.current = null;
      seriesRef.current = null;
      drawn.current = [];
      host.removeEventListener("pointerdown", down, true);
      host.removeEventListener("click", click);
      chart.remove();
    };
    // A new chart for another market or timeframe, not for each new bar.
  }, [id, ready, digits, theme]);

  useEffect(() => {
    seriesRef.current?.setData(candles.map((k) => ({ time: (k.t / 1000) as UTCTimestamp, open: k.o, high: k.h, low: k.l, close: k.c })));
  }, [candles, id, ready, digits, theme]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    for (const l of drawn.current) series.removePriceLine(l);
    drawn.current = lines.map((l) => series.createPriceLine({ price: l.price, color: l.color, lineWidth: 1, lineStyle: STYLE[l.style], axisLabelVisible: true, title: l.title }));
  }, [lines, id, ready, digits, theme]);

  return (
    <div className="relative h-[46vh] min-h-[300px] w-full overflow-hidden rounded-md border border-border/70 bg-card" data-testid="paper-chart">
      <div ref={hostRef} className={`h-full w-full ${picking ? "cursor-crosshair" : ""}`} title={picking ? `Click to set the ${picking}` : undefined} />
      {!ready && <div className="absolute inset-0 flex items-center justify-center text-xs text-muted-foreground">Loading prices</div>}
    </div>
  );
}
