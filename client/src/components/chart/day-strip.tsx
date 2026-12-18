/**
 * The strip just above the dates: each day the coaches called, in its lean's colour, the candles' own (light bullish, blue
 * bearish, grey two-sided). A day still to come (tomorrow's call) is drawn ahead of the last candle. Hover a day for who
 * called it.
 */
import { oncePerFrame } from "@/lib/after-move";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { IChartApi, ITimeScaleApi, Logical, Time } from "lightweight-charts";
import type { DayMark } from "@shared/chart-events";
import type { Candle } from "@/components/chart/bits";
import { CANDLE_DOWN } from "@/lib/chart-theme";
import { Eye } from "lucide-react";

// The chart's own colours: up as an up candle (light), down as a down candle (blue), two-sided grey.
const COLOR: Record<DayMark["side"], string> = { bullish: "#e6e8ee", bearish: CANDLE_DOWN, "two-sided": "#787b86" };
const GLYPH: Record<DayMark["side"], string> = { bullish: "▲", bearish: "▼", "two-sided": "↕" };
const DAY = 86_400_000;

/** A moment as a fractional bar index: between two bars by time, and on past the last at the bars' own pace. */
export function logicalAt(candles: { t: number }[], ms: number): number | null {
  const n = candles.length;
  if (n < 2) return null;
  const step = candles[n - 1].t - candles[n - 2].t;
  if (!(step > 0)) return null;
  if (ms >= candles[n - 1].t) return n - 1 + (ms - candles[n - 1].t) / step;
  if (ms <= candles[0].t) return (ms - candles[0].t) / step;
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].t <= ms) lo = mid;
    else hi = mid;
  }
  return lo + (ms - candles[lo].t) / (candles[hi].t - candles[lo].t);
}

/**
 * Where a fractional bar number falls across the chart. The library answers whole bars only (a fraction reads 0),
 * so this goes from the whole bar below by the bars' spacing.
 */
export function xAtLogical(ts: Pick<ITimeScaleApi<Time>, "logicalToCoordinate">, l: number): number | null {
  const i = Math.floor(l);
  const a = ts.logicalToCoordinate(i as Logical);
  const b = ts.logicalToCoordinate((i + 1) as Logical);
  if (a == null || b == null) return null;
  return a + (l - i) * (b - a);
}

export function DayStrip({ api, host, candles, days, epoch, onHide }: { onHide?: () => void; api: MutableRefObject<{ chart: IChartApi } | null>; host: MutableRefObject<HTMLDivElement | null>; candles: Candle[]; days: DayMark[]; epoch: number }) {
  const [segs, setSegs] = useState<{ x: number; w: number; d: DayMark }[]>([]);
  const drawnSig = useRef("");
  const [top, setTop] = useState<number | null>(null);
  // Where the time scale's x = 0 is inside the box: past the chart's left edge and its left price scale.
  const [left, setLeft] = useState(0);
  const first = candles[0]?.t;
  const last = candles[candles.length - 1]?.t;
  useEffect(() => {
    const chart = api.current?.chart;
    if (!chart || !days.length) {
      drawnSig.current = "";
      return setSegs([]);
    }
    const ts = chart.timeScale();
    const draw = () => {
      const width = ts.width();
      const out: { x: number; w: number; d: DayMark }[] = [];
      for (const d of days) {
        const start = Date.parse(`${d.date}T00:00:00Z`);
        const a = logicalAt(candles, start);
        const b = logicalAt(candles, start + DAY);
        if (a == null || b == null) continue;
        // A bar's index is its middle: a day starts half a bar before its first bar.
        const x0 = xAtLogical(ts, a - 0.5);
        const x1 = xAtLogical(ts, b - 0.5);
        if (x0 == null || x1 == null) continue;
        const l = Math.max(0, x0);
        const r = Math.min(width, x1);
        if (r - l >= 1) out.push({ x: l, w: r - l, d });
      }
      // Only when a segment has moved: a frame that changes nothing costs no render.
      const sig = out.map((o) => `${o.d.date}:${o.x.toFixed(1)}:${o.w.toFixed(1)}`).join("|");
      if (sig !== drawnSig.current) {
        drawnSig.current = sig;
        setSegs(out);
      }
      // Just above the dates, under the last pane: the chart's own box, less its time axis.
      const h = host.current;
      setTop(h ? h.offsetTop + h.clientHeight - ts.height() - 11 : null);
      setLeft((h?.offsetLeft ?? 0) + chart.priceScale("left").width());
    };
    draw();
    // Straight after new bars the scale has not laid them out yet (every bar reads x 0): again once it has.
    const raf = requestAnimationFrame(() => requestAnimationFrame(draw));
    const frame = oncePerFrame(draw);
    ts.subscribeVisibleLogicalRangeChange(frame.ask);
    ts.subscribeSizeChange(frame.ask);
    return () => {
      cancelAnimationFrame(raf);
      frame.stop();
      ts.unsubscribeVisibleLogicalRangeChange(frame.ask);
      ts.unsubscribeSizeChange(frame.ask);
    };
    // The bars matter by their span (and count), not by every tick of the last one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, host, days, epoch, first, last, candles.length]);
  if (!segs.length || top == null) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 z-[5]" style={{ top, height: 10 }} data-testid="chart-day-strip">
      {segs.map(({ x, w, d }) => (
        <div
          key={d.date}
          className="group pointer-events-auto absolute bottom-0 flex items-end justify-center"
          style={{ left: left + x + 1, width: Math.max(1, w - 2), height: 10 }}
          data-testid={`day-strip-${d.date}`}
        >
          <div className="absolute inset-x-0 bottom-0 rounded-sm" style={{ height: 3, background: COLOR[d.side], opacity: 0.85 }} />
          {/* At once on hover: the day, its lean and who called it, and the eye that takes the strip off. */}
          <div className="absolute bottom-full left-1/2 z-20 hidden -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded border border-border bg-card/95 px-1.5 py-0.5 text-[11px] shadow-md group-hover:flex" data-testid="day-strip-hover">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: COLOR[d.side] }} />
            <span>{d.title}</span>
            <span className="text-muted-foreground">Daily bias</span>
            {onHide && (
              <button type="button" onClick={onHide} title="Hide the daily bias on this chart" className="text-muted-foreground hover:text-foreground">
                <Eye className="h-3 w-3" />
              </button>
            )}
          </div>
          {w >= 28 && (
            <span className="relative -top-[3px] text-[8px] leading-none" style={{ color: COLOR[d.side] }}>
              {GLYPH[d.side]}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
