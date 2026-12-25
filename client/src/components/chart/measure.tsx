/**
 * Measure, as on TradingView: hold Shift and drag (or Shift-click, move, click) to see the move between two points:
 * the price change, the change in percent, the bars and the time between them. Green up, red down. It stays until
 * the next click or Escape, pinned to its bars and prices while the chart is scrolled or zoomed. With the drawings'
 * magnet on, a point near a bar's open, high, low or close snaps to it; with Ctrl (Cmd) held, it always does.
 */
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { IChartApi, ISeriesApi, Logical } from "lightweight-charts";
import type { Candle } from "@/components/chart/bits";
import { snapPoint } from "@/lib/chart-keys";
import { chartMode, setChartMode } from "@/lib/chart-mode";

type Pt = { l: number; p: number };
type Mode = "drag" | "follow" | "done";

/** "45m", "3h 30m", "2d 4h". */
export function spanText(ms: number): string {
  const m = Math.round(Math.abs(ms) / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

/** The move from a to b: change, percent, bars and the time those bars cover. */
export function measureOf(a: Pt, b: Pt, barMs: number): { change: number; pct: number | null; bars: number; ms: number } {
  const bars = Math.round(b.l - a.l);
  return { change: b.p - a.p, pct: a.p !== 0 ? ((b.p - a.p) / Math.abs(a.p)) * 100 : null, bars, ms: bars * barMs };
}

/** How far the magnet reaches when it is on but Ctrl is not held, in pixels. */
const WEAK_PX = 24;

export function Measure({ api, host, candles, magnet, busy }: { api: MutableRefObject<{ chart: IChartApi; series: ISeriesApi<"Candlestick"> } | null>; host: MutableRefObject<HTMLDivElement | null>; candles: Candle[]; /** The drawings' magnet is on. */ magnet?: () => boolean; /** A tool is in hand, or a picked drawing is under the pointer: Shift is theirs (a line kept to 45 degrees). */ busy?: () => boolean }) {
  const [m, setM] = useState<{ a: Pt; b: Pt; mode: Mode } | null>(null);
  const state = useRef(m);
  state.current = m;
  const [, redraw] = useState(0);
  const snap = useRef({ candles, magnet, busy });
  snap.current = { candles, magnet, busy };
  const n = candles.length;
  const barMs = n >= 2 ? candles[n - 1].t - candles[n - 2].t : 0;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    /** The pointer as a bar (fractional) and a price, or null off the price pane. */
    const at = (e: PointerEvent | MouseEvent): Pt | null => {
      const a = api.current;
      if (!a) return null;
      const r = el.getBoundingClientRect();
      const left = a.chart.priceScale("left").width();
      const x = e.clientX - r.left - left;
      const y = e.clientY - r.top;
      const l = a.chart.timeScale().coordinateToLogical(x);
      const p = a.series.coordinateToPrice(y);
      if (l == null || p == null) return null;
      const pt = { l: Number(l), p: Number(p) };
      if (e.ctrlKey || e.metaKey) return snapPoint(snap.current.candles, pt);
      if (!snap.current.magnet?.()) return pt;
      const near = a.series.coordinateToPrice(y + WEAK_PX);
      return snapPoint(snap.current.candles, pt, near == null ? 0 : Math.abs(Number(near) - pt.p));
    };
    const stop = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    let downX = 0;
    let downY = 0;
    // Between our press and its release: the bar's ruler is put down at the press, before the chart hears of it.
    let pressed = false;
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const s = state.current;
      if (s?.mode === "follow") {
        const p = at(e);
        stop(e);
        setM({ ...s, b: p ?? s.b, mode: "done" });
        return;
      }
      // The ruler on the drawing bar is one measure without Shift.
      const armed = chartMode() === "measure";
      if (!e.shiftKey && !armed) {
        if (s) setM(null);
        return;
      }
      if (!armed && snap.current.busy?.()) return;
      const p = at(e);
      if (!p) return;
      stop(e);
      downX = e.clientX;
      downY = e.clientY;
      setM({ a: p, b: p, mode: "drag" });
      pressed = true;
      if (armed) setChartMode(null);
    };
    // The chart pans on mousedown and touchstart of its own: a Shift press, or the click that ends a measure, is ours.
    const block = (e: MouseEvent) => {
      if (e.button === 0 && ((e.shiftKey && !snap.current.busy?.()) || pressed || state.current?.mode === "follow")) stop(e);
    };
    const touch = (e: TouchEvent) => {
      if (pressed || state.current?.mode === "follow") stop(e);
    };
    const move = (e: PointerEvent) => {
      const s = state.current;
      if (!s || s.mode === "done") return;
      const p = at(e);
      if (p) setM({ ...s, b: p });
    };
    const up = (e: PointerEvent) => {
      const s = state.current;
      pressed = false;
      if (s?.mode !== "drag") return;
      // A press without a drag is TradingView's click-move-click.
      const moved = Math.hypot(e.clientX - downX, e.clientY - downY) > 4;
      setM({ ...s, mode: moved ? "done" : "follow" });
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (state.current) setM(null);
      if (chartMode() === "measure") setChartMode(null);
    };
    el.addEventListener("pointerdown", down, true);
    el.addEventListener("mousedown", block, true);
    el.addEventListener("touchstart", touch, { capture: true, passive: false });
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key);
    return () => {
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("mousedown", block, true);
      el.removeEventListener("touchstart", touch, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key);
    };
  }, [api, host]);

  // Pinned to its bars and prices: drawn again as the chart scrolls, zooms or rescales.
  useEffect(() => {
    if (!m) return;
    let raf = 0;
    const tick = () => {
      redraw((x) => x + 1);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [m]);

  const a = api.current;
  const el = host.current;
  if (!m || !a || !el) return null;
  const left = a.chart.priceScale("left").width();
  const ts = a.chart.timeScale();
  const xa = ts.logicalToCoordinate(m.a.l as Logical);
  const xb = ts.logicalToCoordinate(m.b.l as Logical);
  const ya = a.series.priceToCoordinate(m.a.p);
  const yb = a.series.priceToCoordinate(m.b.p);
  if (xa == null || xb == null || ya == null || yb == null) return null;
  const r = measureOf(m.a, m.b, barMs);
  const up = r.change >= 0;
  const fmt = a.series.priceFormatter();
  const x0 = el.offsetLeft + left + Math.min(xa, xb);
  const y0 = el.offsetTop + Math.min(ya, yb);
  const w = Math.max(1, Math.abs(xb - xa));
  const h = Math.max(1, Math.abs(yb - ya));
  const sign = up ? "+" : "−";
  const text = `${sign}${fmt.format(Math.abs(r.change))} (${r.pct == null ? "—" : `${sign}${Math.abs(r.pct).toFixed(2)}%`}) · ${Math.abs(r.bars)} bars${barMs > 0 ? `, ${spanText(r.ms)}` : ""}`;
  return (
    <div className="pointer-events-none absolute z-[6]" style={{ left: x0, top: y0, width: w, height: h }} data-testid="chart-measure">
      {/* Grey and quiet: a measure is a glance, not a mark on the chart. */}
      <div className="absolute inset-0 rounded-[2px] border border-muted-foreground/30 bg-muted-foreground/[0.06]" />
      <div
        className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-background/80 px-1 font-mono text-[10px] leading-4 text-muted-foreground"
        style={{ [up ? "bottom" : "top"]: "100%", margin: "4px 0" } as React.CSSProperties}
      >
        {text}
      </div>
    </div>
  );
}
