import { useEffect, useMemo, useRef, useState } from "react";
import { CANDLE_DOWN, CANDLE_UP } from "@/lib/chart-theme";
import { CandlestickSeries, ColorType, CrosshairMode, LineSeries, LineStyle, createChart, createSeriesMarkers, type AutoscaleInfo, type IChartApi, type SeriesMarker, type UTCTimestamp } from "lightweight-charts";
import type { CandleDoc } from "@shared/call-sheet";
import { aggregateBars } from "@shared/call-sheet-desk";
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
  /** Dotted: a scalp area. Wins over `dashed`. */
  dotted?: boolean;
  /** Drawn heavier: the level a line of the feed is about. */
  strong?: boolean;
  /** Read when the pointer is on the line: who, what, the note, and what price did there. */
  tip?: { who?: string; label?: string; note?: string; outcome?: string; tone?: "held" | "broke" | "stalled" | "testing" | "" };
}
export interface ChartMark {
  /** Seconds. */
  time: number;
  color: string;
  /** A word at the mark: "call", "held", "broke". */
  text?: string;
  /** Above the bar pointing down, or below pointing up; a plain dot above when not given. */
  from?: "above" | "below";
}
type Tf = "5m" | "15m" | "1h" | "4h" | "1d";
const TFS: Tf[] = ["5m", "15m", "1h", "4h", "1d"];
const TF_NAME: Record<Tf, string> = { "5m": "5-minute", "15m": "15-minute", "1h": "1-hour", "4h": "4-hour", "1d": "Daily" };
/** How many bars a timeframe opens on. */
const TF_VIEW: Record<Tf, number> = { "5m": 288, "15m": 200, "1h": 240, "4h": 180, "1d": 260 };
const TF_KEY = "edgeline.calls.tf";

function palette(host: HTMLElement) {
  const cs = getComputedStyle(host);
  const tok = (name: string, alpha?: number, fallback = "#888888") => {
    const v = cs.getPropertyValue(name).trim();
    if (!v) return fallback;
    return alpha == null ? `hsl(${v})` : `hsl(${v} / ${alpha})`;
  };
  return { bg: tok("--card", undefined, "transparent"), text: tok("--muted-foreground"), grid: tok("--border", 0.45), up: CANDLE_UP, down: CANDLE_DOWN };
}
const has = (d: CandleDoc | null | undefined): d is CandleDoc => !!d?.t?.length;
const TONE: Record<string, string> = { held: "text-[#f5c542]", broke: "text-[#9aa0ac]", stalled: "text-amber-500", testing: "text-sky-400" };

/**
 * A Call Sheet chart: the kept quarter-hour candles of a symbol with the
 * coaches' levels across it. Other timeframes are read when asked for, and
 * built from the quarter hours meanwhile. A level is only ever shown here,
 * on its price; the pointer on a line reads what it is.
 */
export default function CallChart({
  symbol,
  candles,
  levels,
  marks,
  height = 320,
  from,
  testId,
  slot,
  note,
}: {
  symbol: string;
  candles: CandleDoc | null | undefined;
  levels: ChartLevel[];
  marks?: ChartMark[];
  height?: number;
  /** Seconds: start the view here rather than at the last few days. */
  from?: number | null;
  testId?: string;
  /** Charts in the same slot remember their timeframe together. */
  slot?: string;
  /** Said after the chart's own line: whose levels these are. */
  note?: string;
}) {
  const { theme } = useTheme();
  const [tf, setTfState] = useState<Tf>(() => {
    if (!slot) return "15m";
    try {
      const kept = JSON.parse(localStorage.getItem(TF_KEY) ?? "{}")[slot];
      return TFS.includes(kept) ? (kept as Tf) : "15m";
    } catch {
      return "15m";
    }
  });
  const setTf = (x: Tf) => {
    setTfState(x);
    if (!slot) return;
    try {
      localStorage.setItem(TF_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(TF_KEY) ?? "{}"), [slot]: x }));
    } catch {
      /* not kept */
    }
  };
  /* The longer timeframes are read from the server; four hours is the hours folded. */
  const ask = tf === "15m" ? null : tf === "4h" ? "1h" : tf;
  const other = useCallCandles(ask ? symbol : null, ask);
  const { doc, partial } = useMemo<{ doc: CandleDoc | null; partial: boolean }>(() => {
    if (tf === "15m") return { doc: has(candles) ? candles : null, partial: false };
    const own = other.data?.candles;
    if (has(own)) return { doc: tf === "4h" ? aggregateBars(own, 14400) : own, partial: false };
    if (tf === "5m" || !has(candles)) return { doc: null, partial: false };
    // Until the real bars come: the quarter hours folded, about ten days of them.
    return { doc: aggregateBars(candles, tf === "1h" ? 3600 : tf === "4h" ? 14400 : 86400), partial: true };
  }, [tf, candles, other.data]);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number; level: ChartLevel } | null>(null);
  const [recenter, setRecenter] = useState(0);
  const levelsKey = useMemo(() => JSON.stringify(levels), [levels]);
  const marksKey = useMemo(() => JSON.stringify(marks ?? []), [marks]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !doc?.t?.length) return;
    const colors = palette(host);
    const daily = doc.tf >= 86400;
    // The reader's own clock, as on every other chart they look at.
    const off = daily ? 0 : -new Date().getTimezoneOffset() * 60;
    const T = (t: number) => (t + off) as UTCTimestamp;
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: colors.bg }, textColor: colors.text, fontSize: 11 },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      rightPriceScale: { borderColor: colors.grid, scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { borderColor: colors.grid, timeVisible: !daily, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
    });
    chartRef.current = chart;
    const lastC = doc.c[doc.c.length - 1];
    const digits = Math.min(8, Math.max(2, 3 - Math.floor(Math.log10(Math.max(1e-12, lastC)))));
    const priceFormat = { type: "price" as const, precision: digits, minMove: 1 / 10 ** digits };
    const line = !!doc.line || !doc.o || !doc.h || !doc.l;
    const series = line
      ? chart.addSeries(LineSeries, { color: colors.text, lineWidth: 2, priceFormat })
      : chart.addSeries(CandlestickSeries, { upColor: colors.up, downColor: colors.down, borderUpColor: colors.up, borderDownColor: colors.down, wickUpColor: colors.up, wickDownColor: colors.down, priceFormat });
    if (line) (series as any).setData(doc.t.map((t, i) => ({ time: T(t), value: doc.c[i] })));
    else (series as any).setData(doc.t.map((t, i) => ({ time: T(t), open: (doc.o as number[])[i], high: (doc.h as number[])[i], low: (doc.l as number[])[i], close: doc.c[i] })));

    const drawn = JSON.parse(levelsKey) as ChartLevel[];
    const prices: { p: number; level: ChartLevel }[] = [];
    drawn.forEach((l) => {
      const style = l.dotted ? LineStyle.Dotted : l.dashed ? LineStyle.Dashed : LineStyle.Solid;
      [l.price, l.priceHigh].forEach((p, i) => {
        if (typeof p !== "number" || (i === 1 && p === l.price)) return;
        series.createPriceLine({ price: p, color: l.color, lineWidth: l.strong ? 2 : 1, lineStyle: style, axisLabelVisible: true, title: i ? "" : l.title });
        prices.push({ p, level: l });
      });
    });
    // The visible candles set the scale; only levels close to them are pulled in, so a far one never squashes the view.
    if (prices.length) {
      series.applyOptions({
        autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => {
          const r = base();
          if (!r?.priceRange) return r;
          const lo = r.priceRange.minValue;
          const hi = r.priceRange.maxValue;
          const pad = (hi - lo) * 0.6;
          const near = prices.map((x) => x.p).filter((p) => p >= lo - pad && p <= hi + pad);
          return near.length ? { priceRange: { minValue: Math.min(lo, ...near), maxValue: Math.max(hi, ...near) }, margins: r.margins } : r;
        },
      });
    }

    /* Marks sit on the bar they fell in, one a bar and word. */
    if (!line) {
      const barAt = (ts: number): number | null => {
        let b: number | null = null;
        for (let i = 0; i < doc.t.length; i++) {
          if (doc.t[i] <= ts) b = doc.t[i];
          else break;
        }
        return b;
      };
      const seen = new Set<string>();
      const out: SeriesMarker<UTCTimestamp>[] = [];
      (JSON.parse(marksKey) as ChartMark[]).forEach((m) => {
        if (m.time < doc.t[0]) return;
        const b = barAt(m.time);
        if (b == null) return;
        const key = `${b}${m.text ?? ""}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ time: T(b), position: m.from === "below" ? "belowBar" : "aboveBar", color: m.color, shape: m.from === "below" ? "arrowUp" : m.from === "above" ? "arrowDown" : "circle", text: m.text ?? "" });
      });
      if (out.length) createSeriesMarkers(series, out.sort((a, b) => (a.time as number) - (b.time as number)));
    }

    if (prices.some((x) => x.level.tip)) {
      chart.subscribeCrosshairMove((prm) => {
        if (!prm.point) return setTip(null);
        let best: { p: number; level: ChartLevel } | null = null;
        let bd = 7;
        prices.forEach((x) => {
          const y = series.priceToCoordinate(x.p);
          if (y == null || !x.level.tip) return;
          const d = Math.abs(y - prm.point!.y);
          if (d < bd) {
            bd = d;
            best = x;
          }
        });
        if (!best) return setTip(null);
        const W = host.clientWidth;
        const tw = Math.min(260, W - 16);
        const x = prm.point.x + 14 + tw > W - 60 ? prm.point.x - 14 - tw : prm.point.x + 14;
        setTip({ x: Math.max(4, x), y: Math.max(4, Math.min(prm.point.y - 10, host.clientHeight - 110)), level: (best as { level: ChartLevel }).level });
      });
    }

    const n = doc.t.length;
    if (from && from < doc.t[n - 1] && from > doc.t[0]) {
      const i = Math.max(0, doc.t.findIndex((t) => t >= from) - Math.round(TF_VIEW[tf] / 8));
      chart.timeScale().setVisibleLogicalRange({ from: i, to: n + 3 });
    } else if (n > TF_VIEW[tf]) chart.timeScale().setVisibleLogicalRange({ from: n - TF_VIEW[tf], to: n + 3 });
    else chart.timeScale().fitContent();
    return () => {
      chartRef.current = null;
      setTip(null);
      chart.remove();
    };
  }, [doc, levelsKey, marksKey, theme, tf, from, recenter]);

  const upd = doc ? (doc.updatedAt ?? doc.t[doc.t.length - 1] + doc.tf) : null;
  const said = doc
    ? [
        `${TF_NAME[tf]} ${doc.line ? "closes" : "candles"}${upd ? ` to ${new Date(upd * 1000).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : ""}${doc.tf >= 86400 ? "" : ", your local time"}.`,
        partial ? "Built from the 15-minute data, so it covers about the last 10 days." : "",
        note ?? candles?.note ?? "",
      ]
        .filter(Boolean)
        .join(" ")
    : "";

  return (
    <div data-testid={testId ?? `call-chart-${symbol}`} className="min-w-0">
      <div className="mb-1 flex items-center justify-end gap-0.5" role="group" aria-label={`${symbol} chart timeframe`}>
        {TFS.map((x) => (
          <button key={x} type="button" onClick={() => setTf(x)} aria-pressed={tf === x} className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${tf === x ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}>
            {x === "1d" ? "1D" : x}
          </button>
        ))}
        <button type="button" onClick={() => setRecenter((n) => n + 1)} title="Back to the latest candles" className="ml-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:text-foreground">
          Recenter
        </button>
      </div>
      {doc?.t?.length ? (
        <div className="relative">
          <div ref={hostRef} style={{ height }} className="w-full overflow-hidden rounded-md border border-border" />
          {tip?.level.tip && (
            <div className="pointer-events-none absolute z-10 flex max-w-[260px] flex-col gap-0.5 rounded-md border border-border bg-popover px-2 py-1.5 text-[11px] shadow-md" style={{ left: tip.x, top: tip.y }}>
              {tip.level.tip.who && (
                <span className="flex items-center gap-1.5 font-medium">
                  <span className="h-2 w-2 rounded-full" style={{ background: tip.level.color }} />
                  {tip.level.tip.who}
                </span>
              )}
              <span className="text-foreground">{tip.level.tip.label ?? tip.level.title}</span>
              {tip.level.tip.note && <span className="text-muted-foreground">{tip.level.tip.note}</span>}
              {tip.level.tip.outcome && <span className={TONE[tip.level.tip.tone ?? ""] ?? "text-muted-foreground"}>{tip.level.tip.outcome}</span>}
            </div>
          )}
        </div>
      ) : (
        <div style={{ height }} className="flex w-full items-center justify-center rounded-md border border-dashed border-border px-4 text-center text-xs text-muted-foreground">
          {tf !== "15m" && other.isLoading ? `Loading ${TF_NAME[tf].toLowerCase()} candles…` : (other.data?.error ?? `No price feed for ${symbol} yet, so its levels are not shown.`)}
        </div>
      )}
      {said && <p className="mt-1 text-[11px] text-muted-foreground">{said}</p>}
    </div>
  );
}
