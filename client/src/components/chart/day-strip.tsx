/**
 * The strip just above the dates: each day the coaches called, in its lean's colour (green bullish, red bearish,
 * purple two-sided). A day still to come (tomorrow's call) is drawn ahead of the last candle. Hover a day for who
 * called it.
 */
import { useEffect, useState, type MutableRefObject } from "react";
import type { IChartApi, Logical } from "lightweight-charts";
import type { DayMark } from "@shared/chart-events";
import type { Candle } from "@/components/chart/bits";

const COLOR: Record<DayMark["side"], string> = { bullish: "#22c55e", bearish: "#ef4444", "two-sided": "#a855f7" };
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

export function DayStrip({ api, host, candles, days, epoch }: { api: MutableRefObject<{ chart: IChartApi } | null>; host: MutableRefObject<HTMLDivElement | null>; candles: Candle[]; days: DayMark[]; epoch: number }) {
  const [segs, setSegs] = useState<{ x: number; w: number; d: DayMark }[]>([]);
  const [top, setTop] = useState<number | null>(null);
  const first = candles[0]?.t;
  const last = candles[candles.length - 1]?.t;
  useEffect(() => {
    const chart = api.current?.chart;
    if (!chart || !days.length) return setSegs([]);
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
        const x0 = ts.logicalToCoordinate((a - 0.5) as Logical);
        const x1 = ts.logicalToCoordinate((b - 0.5) as Logical);
        if (x0 == null || x1 == null) continue;
        const l = Math.max(0, x0);
        const r = Math.min(width, x1);
        if (r - l >= 1) out.push({ x: l, w: r - l, d });
      }
      setSegs(out);
      // Just above the dates, under the last pane: the chart's own box, less its time axis.
      const h = host.current;
      setTop(h ? h.offsetTop + h.clientHeight - ts.height() - 11 : null);
    };
    draw();
    ts.subscribeVisibleLogicalRangeChange(draw);
    ts.subscribeSizeChange(draw);
    return () => {
      ts.unsubscribeVisibleLogicalRangeChange(draw);
      ts.unsubscribeSizeChange(draw);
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
          title={d.title}
          className="pointer-events-auto absolute bottom-0 flex items-end justify-center"
          style={{ left: x + 1, width: Math.max(1, w - 2), height: 10 }}
          data-testid={`day-strip-${d.date}`}
        >
          <div className="absolute inset-x-0 bottom-0 rounded-sm" style={{ height: 3, background: COLOR[d.side], opacity: 0.75 }} />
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
