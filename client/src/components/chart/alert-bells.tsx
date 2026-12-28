/**
 * Alerts on the chart: a small bell at the right end of each alert's line, and the line a right-click is on, so
 * "Add alert" takes that line's own price (a horizontal line he drew, a coach's level) instead of the pointer's.
 */
import { useEffect, useState, type MutableRefObject } from "react";
import { Bell } from "lucide-react";
import type { IChartApi, ISeriesApi } from "lightweight-charts";

type Api = MutableRefObject<{ chart: IChartApi; series: ISeriesApi<"Candlestick"> } | null>;

/** The price, of those given, whose line is nearest `y` within `px` pixels; null when none is that near. */
export function lineNear(toY: (p: number) => number | null, prices: number[], y: number, px = 7): number | null {
  let best: number | null = null;
  let bd = px;
  for (const p of prices) {
    if (!Number.isFinite(p)) continue;
    const c = toY(p);
    if (c == null) continue;
    const d = Math.abs(c - y);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}

/** Prices of the horizontal lines among the drawings. */
export const horizontalPrices = (list: { kind?: string; points?: { price: number }[] }[]): number[] =>
  list.flatMap((d) => (d.kind === "horizontal-line" && d.points?.length ? [Number(d.points[0].price)] : []));

/** A price as typed. "2,345" can be either: it is read as the one nearer the market's price. NaN when it is no price. */
export function typedPrice(text: string, near: number | null | undefined): number {
  const s = text.trim();
  const thousands = /^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(s) ? Number(s.replace(/,/g, "")) : NaN;
  const decimal = Number(s.replace(",", "."));
  const off = (n: number) => (n > 0 && Number.isFinite(n) ? Math.abs(Math.log(n / (near || n))) : Infinity);
  const n = off(thousands) <= off(decimal) ? thousands : decimal;
  return off(n) < Infinity ? n : NaN;
}

export function AlertBells({ api, host, prices }: { api: Api; host: MutableRefObject<HTMLDivElement | null>; prices: number[] }) {
  const [ys, setYs] = useState<{ x: number; y: number }[]>([]);
  const sig = prices.join(",");
  // Pinned to their prices while the chart scrolls, zooms or rescales: read each frame, kept only when moved.
  useEffect(() => {
    if (!prices.length) {
      setYs([]);
      return;
    }
    let raf = 0;
    let last = "";
    const tick = () => {
      const a = api.current;
      const el = host.current;
      if (a && el) {
        const h = a.chart.panes()[0]?.getHeight() ?? el.clientHeight;
        const x = el.offsetLeft + el.clientWidth - a.chart.priceScale("right").width() - 16;
        const out: { x: number; y: number }[] = [];
        for (const p of prices) {
          const c = a.series.priceToCoordinate(p);
          if (c != null && c >= 0 && c <= h) out.push({ x, y: el.offsetTop + c });
        }
        const s = out.map((o) => `${o.x}|${Math.round(o.y)}`).join(",");
        if (s !== last) {
          last = s;
          setYs(out);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      {ys.map((o, i) => (
        <Bell key={i} className="pointer-events-none absolute z-[6] h-3 w-3 text-muted-foreground" style={{ left: o.x, top: o.y - 13 }} data-testid="chart-alert-bell" />
      ))}
    </>
  );
}
