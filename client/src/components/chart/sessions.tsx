/**
 * Trading sessions behind the candles on an intraday chart: Asia, London and New York as faint grey bands, a faint
 * line where each trading day starts, and a dotted one at the New York open for futures and stocks. Windows and
 * day starts are in shared/sessions. Switched on and off in the price-scale corner (ScaleModes).
 */
import { useEffect, useRef, type MutableRefObject } from "react";
import type { IChartApi } from "lightweight-charts";
import { dayBreaks, marketOf, nyOpens, sessionSpans, type SessionKind } from "@shared/sessions";
import { logicalAt, xAtLogical } from "@/components/chart/day-strip";
import { barMsOf } from "@/components/chart/shades";
import { useChartPref } from "@/components/chart/chart-prefs";
import type { Candle } from "@/components/chart/bits";

const DAY = 86_400_000;
/** One grey, three strengths: the sessions tell apart by depth, not by a colour that means something else. */
const ALPHA: Record<SessionKind, number> = { asia: 0.03, london: 0.045, ny: 0.06 };
const LABEL: Record<SessionKind, string> = { asia: "Asia", london: "London", ny: "NY" };

export const useSessionsOn = () => useChartPref<"on" | "off">("sessions", "on", ["on", "off"]);

export function Sessions({ api, host, candles, interval, symbol, epoch }: { api: MutableRefObject<{ chart: IChartApi } | null>; host: MutableRefObject<HTMLDivElement | null>; candles: Candle[]; interval: string; symbol?: string | null; epoch: number }) {
  const [on] = useSessionsOn();
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const shown = on === "on" && barMsOf(interval) < DAY;
  const market = marketOf(symbol);
  const data = useRef(candles);
  data.current = candles;
  const first = candles[0]?.t;
  const last = candles[candles.length - 1]?.t;

  useEffect(() => {
    const chart = api.current?.chart;
    const el = host.current;
    const cv = canvas.current;
    if (!shown || !chart || !el || !cv) return;
    const ts = chart.timeScale();
    const draw = () => {
      const ks = data.current;
      const n = ks.length;
      const ctx = cv.getContext("2d");
      if (!ctx) return;
      const left = chart.priceScale("left").width();
      const w = ts.width();
      const h = chart.panes()[0]?.getHeight() ?? 0;
      const dpr = window.devicePixelRatio || 1;
      cv.style.left = `${el.offsetLeft + left}px`;
      cv.style.top = `${el.offsetTop}px`;
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr);
        cv.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const range = ts.getVisibleLogicalRange();
      if (n < 2 || !range || !w || !h) return;
      const step = ks[n - 1].t - ks[n - 2].t;
      const timeAt = (l: number) => (l <= 0 ? ks[0].t + l * step : l >= n - 1 ? ks[n - 1].t + (l - n + 1) * step : ks[Math.floor(l)].t);
      const from = timeAt(Math.floor(range.from) - 1);
      const to = timeAt(Math.ceil(range.to) + 1);
      // Zoomed out to where a day is a few pixels, the bands are noise (and the zone math a cost on every scroll).
      if (((to - from) / DAY) * 6 > w) return;
      // A bar's index is its middle: a moment inside a bar sits that far across it.
      const xOf = (ms: number) => {
        const l = logicalAt(ks, ms);
        return l == null ? null : xAtLogical(ts, l - 0.5);
      };
      const fg = getComputedStyle(el).getPropertyValue("--foreground").trim() || "0 0% 50%";
      const grey = (a: number) => `hsl(${fg} / ${a})`;
      ctx.font = "9px ui-monospace, monospace";
      // Names at the top: the bottom edge, above the dates, is the coaches' day strip.
      ctx.textBaseline = "top";
      for (const s of sessionSpans(from, to)) {
        const a = xOf(s.from);
        const b = xOf(s.to);
        if (a == null || b == null) continue;
        const x0 = Math.max(0, a);
        const x1 = Math.min(w, b);
        if (x1 - x0 < 1) continue;
        ctx.fillStyle = grey(ALPHA[s.kind]);
        ctx.fillRect(x0, 0, x1 - x0, h);
        if (x1 - x0 >= 44 && a >= 0) {
          ctx.fillStyle = grey(0.28);
          ctx.fillText(LABEL[s.kind], x0 + 3, 3);
        }
      }
      const line = (ms: number, alpha: number, dash: number[]) => {
        const x = xOf(ms);
        if (x == null || x < 0 || x > w) return;
        ctx.strokeStyle = grey(alpha);
        ctx.setLineDash(dash);
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, 0);
        ctx.lineTo(Math.round(x) + 0.5, h);
        ctx.stroke();
      };
      ctx.lineWidth = 1;
      for (const t of dayBreaks(from, to, market)) line(t, 0.22, []);
      if (market === "exchange") for (const t of nyOpens(from, to)) line(t, 0.3, [2, 3]);
      ctx.setLineDash([]);
    };
    draw();
    ts.subscribeVisibleLogicalRangeChange(draw);
    ts.subscribeSizeChange(draw);
    const ro = new ResizeObserver(draw);
    ro.observe(el);
    return () => {
      ts.unsubscribeVisibleLogicalRangeChange(draw);
      ts.unsubscribeSizeChange(draw);
      ro.disconnect();
    };
    // The bars matter by their span (and count), not by every tick of the last one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, host, shown, market, epoch, first, last, candles.length]);

  if (!shown) return null;
  return <canvas ref={canvas} className="pointer-events-none absolute z-[1]" data-testid="chart-sessions" />;
}
