/**
 * Zoom in, as on TradingView: with the magnifier picked on the bar, drag a box (or click its two corners) and the
 * chart shows just that stretch of time and price. The bar's zoom out goes back.
 */
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { IChartApi, ISeriesApi } from "lightweight-charts";
import { chartMode, forgetZooms, pushZoom, setChartMode } from "@/lib/chart-mode";
import { readPriceView, setPriceView } from "@/lib/price-view";

type Box = { x0: number; y0: number; x1: number; y1: number; held: boolean };
/** A smaller box is a slip of the hand, not a stretch to look at. */
const LEAST = 6;

export function ZoomBox({ api, host, epoch }: { api: MutableRefObject<{ chart: IChartApi; series: ISeriesApi<"Candlestick"> } | null>; host: MutableRefObject<HTMLDivElement | null>; epoch: number }) {
  const [box, setBox] = useState<Box | null>(null);
  const state = useRef(box);
  state.current = box;

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const owner = {};
    const put = (b: Box | null) => {
      state.current = b;
      setBox(b);
    };
    const at = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    const stop = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };
    const zoom = (b: Box) => {
      const a = api.current;
      if (!a) return;
      const ts = a.chart.timeScale();
      const left = a.chart.priceScale("left").width();
      const [l0, l1] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)].map((x) => ts.coordinateToLogical(x - left));
      const [hi, lo] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)].map((y) => a.series.coordinateToPrice(y));
      const was = ts.getVisibleLogicalRange();
      if (l0 == null || l1 == null || hi == null || lo == null || !was || Number(l1) - Number(l0) < 1) return;
      const scale = a.series.priceScale();
      const auto = scale.options().autoScale;
      const prices = readPriceView(a.chart, a.series);
      pushZoom(owner, () => {
        try {
          ts.setVisibleLogicalRange(was);
          if (auto || !prices) scale.setAutoScale(true);
          else setPriceView(a.chart, a.series, prices);
        } catch {
          /* the chart is gone */
        }
      });
      ts.setVisibleLogicalRange({ from: Number(l0), to: Number(l1) });
      setPriceView(a.chart, a.series, { from: Number(lo), to: Number(hi) });
    };
    const finish = (b: Box) => {
      put(null);
      setChartMode(null);
      if (Math.abs(b.x1 - b.x0) >= LEAST && Math.abs(b.y1 - b.y0) >= LEAST) zoom(b);
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || chartMode() !== "zoom") return;
      stop(e);
      const { x, y } = at(e);
      const b = state.current;
      if (b) finish({ ...b, x1: x, y1: y });
      else put({ x0: x, y0: y, x1: x, y1: y, held: true });
    };
    const move = (e: PointerEvent) => {
      const b = state.current;
      if (!b) return;
      const { x, y } = at(e);
      put({ ...b, x1: x, y1: y });
    };
    const up = () => {
      const b = state.current;
      if (!b?.held) return;
      // A press without a drag is its first corner: the next click is the other.
      if (Math.hypot(b.x1 - b.x0, b.y1 - b.y0) > LEAST) finish(b);
      else put({ ...b, held: false });
    };
    // The chart pans on mousedown and touchstart of its own.
    const block = (e: Event) => {
      if (chartMode() === "zoom" || state.current) stop(e);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (state.current) put(null);
      if (chartMode() === "zoom") setChartMode(null);
    };
    el.addEventListener("pointerdown", down, true);
    el.addEventListener("mousedown", block, true);
    el.addEventListener("touchstart", block, { capture: true, passive: false });
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("keydown", key);
    return () => {
      forgetZooms(owner);
      el.removeEventListener("pointerdown", down, true);
      el.removeEventListener("mousedown", block, true);
      el.removeEventListener("touchstart", block, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("keydown", key);
    };
  }, [api, host, epoch]);

  const el = host.current;
  if (!box || !el) return null;
  return (
    <div
      className="pointer-events-none absolute z-[6] border border-primary bg-primary/10"
      style={{ left: el.offsetLeft + Math.min(box.x0, box.x1), top: el.offsetTop + Math.min(box.y0, box.y1), width: Math.abs(box.x1 - box.x0), height: Math.abs(box.y1 - box.y0) }}
      data-testid="chart-zoom-box"
    />
  );
}
