import { PriceScaleMode, type IChartApi, type ISeriesApi } from "lightweight-charts";
import { readPriceView, scaledView, setPriceView } from "@/lib/price-view";

/**
 * The chart's own glide runs on for about a third of a second and the owner found it too much, and its wheel
 * zoom jumps a step per notch. This replaces both: a drag let go keeps sliding and stops within a short distance,
 * and the wheel zooms smoothly around the cursor. The chart is created with `kineticScroll` off and
 * `handleScale.mouseWheel` off so the two do not run twice.
 */
export const GLIDE_SCALE = { mouseWheel: false, pinch: true, axisPressedMouseMove: true, axisDoubleClickReset: true } as const;

/** How fast a glide dies away, in ms: the distance it travels is the release speed times this. */
const TAU = 110;
/** How fast a wheel zoom closes on where it is going, in ms (a quarter of what is left each 60 Hz frame). */
const ZOOM_TAU = 51;
/** Slower than this (bars per ms) at release is a stop, not a throw. */
const MIN_SPEED = 0.004;

export function attachGlide(chart: IChartApi, host: HTMLElement, series?: ISeriesApi<"Candlestick">): () => void {
  const ts = chart.timeScale();
  /* Dragging the price scale up or down: once let go, the scaling carries on a little, as the time glide does.
     Sampled as the log of the scale's height, so a throw grows or shrinks it by a factor. */
  let axis: { t: number; v: number }[] | null = null;
  const isLog = () => series?.priceScale().options().mode === PriceScaleMode.Logarithmic;
  const priceSpan = () => (series ? readPriceView(chart, series) : null);
  /** The log of the scale's height as it is on the screen. */
  const tall = (r: { from: number; to: number }) => Math.log(isLog() && r.from > 0 ? Math.log(r.to / r.from) : r.to - r.from);
  let samples: { t: number; x: number }[] = [];
  let pressed = false;
  let raf = 0;
  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
  };
  const shift = (bars: number) => {
    const r = ts.getVisibleLogicalRange();
    if (r) ts.setVisibleLogicalRange({ from: r.from + bars, to: r.to + bars });
  };

  const down = (e: PointerEvent) => {
    if (e.button !== 0) return;
    stop();
    const box = host.getBoundingClientRect();
    const r0 = priceSpan();
    if (series && r0 && e.clientX - box.left > ts.width() && e.clientY - box.top < box.height - ts.height()) {
      axis = [{ t: e.timeStamp, v: tall(r0) }];
      return;
    }
    axis = null;
    pressed = true;
    const r = ts.getVisibleLogicalRange();
    samples = r ? [{ t: e.timeStamp, x: r.from }] : [];
  };
  const move = (e: PointerEvent) => {
    if (axis) {
      const r = priceSpan();
      if (r) axis.push({ t: e.timeStamp, v: tall(r) });
      while (axis.length > 2 && e.timeStamp - axis[0].t > 80) axis.shift();
      return;
    }
    if (!pressed) return;
    const r = ts.getVisibleLogicalRange();
    if (!r) return;
    samples.push({ t: e.timeStamp, x: r.from });
    while (samples.length > 2 && e.timeStamp - samples[0].t > 80) samples.shift();
  };
  const up = (e: PointerEvent) => {
    if (axis) {
      const samples = axis;
      axis = null;
      const r = priceSpan();
      if (!r || samples.length < 2 || e.timeStamp - samples[samples.length - 1].t > 60) return;
      const dt = e.timeStamp - samples[0].t;
      let v = dt > 0 ? (tall(r) - samples[0].v) / dt : 0;
      if (!Number.isFinite(v) || Math.abs(v) < 0.0002) return;
      // At most half again, or half as tall, however hard the throw.
      v = Math.sign(v) * Math.min(Math.abs(v), Math.log(1.5) / TAU);
      let last = performance.now();
      const step = (now: number) => {
        const t = Math.min(50, now - last);
        last = now;
        const k = Math.exp(-t / TAU);
        const cur = priceSpan();
        // Automatic again (another market opened, a double click on the scale): the throw is over, or it would pin
        // the scale to the prices left behind.
        if (!cur || series!.priceScale().options().autoScale) return;
        setPriceView(chart, series!, scaledView(cur, Math.exp(v * TAU * (1 - k)), isLog()));
        v *= k;
        raf = Math.abs(v) > 0.00005 ? requestAnimationFrame(step) : 0;
      };
      raf = requestAnimationFrame(step);
      return;
    }
    if (!pressed) return;
    pressed = false;
    const r = ts.getVisibleLogicalRange();
    if (!r || samples.length < 2) return;
    const first = samples[0];
    const dt = e.timeStamp - first.t;
    // Held still before letting go: no throw.
    if (dt <= 0 || e.timeStamp - samples[samples.length - 1].t > 60) return;
    let v = (r.from - first.x) / dt;
    if (!Number.isFinite(v) || Math.abs(v) < MIN_SPEED) return;
    const span = r.to - r.from;
    // However hard the throw, it travels at most half a screen.
    v = Math.sign(v) * Math.min(Math.abs(v), (span * 0.5) / TAU);
    let last = performance.now();
    const step = (now: number) => {
      const t = Math.min(50, now - last);
      last = now;
      const k = Math.exp(-t / TAU);
      shift(v * TAU * (1 - k));
      v *= k;
      raf = Math.abs(v) > MIN_SPEED / 4 ? requestAnimationFrame(step) : 0;
    };
    raf = requestAnimationFrame(step);
  };

  /* Wheel zoom: each notch adds to what is still to zoom, and every frame takes a quarter of what is left. */
  let pending = 0;
  let anchorX = 0;
  let zoomRaf = 0;
  let zoomAt = 0;
  const zoomStep = (now: number) => {
    // By the clock, not by the frame: the same glide at 60 Hz and at 144, and a late frame catches up instead of dragging.
    const dt = zoomAt ? Math.min(50, now - zoomAt) : 16.7;
    zoomAt = now;
    const part = pending * (1 - Math.exp(-dt / ZOOM_TAU));
    pending -= part;
    const r = ts.getVisibleLogicalRange();
    const at = ts.coordinateToLogical(anchorX);
    if (r && at != null) {
      const f = Math.exp(part);
      const from = at - (at - r.from) * f;
      const to = at + (r.to - at) * f;
      // Not narrower than a few bars, not wider than the chart can show sensibly.
      if (to - from > 4 && to - from < 20000) ts.setVisibleLogicalRange({ from, to });
      else pending = 0;
    }
    zoomRaf = Math.abs(pending) > 0.0005 ? requestAnimationFrame(zoomStep) : 0;
    if (!zoomRaf) zoomAt = 0;
  };
  const wheel = (e: WheelEvent) => {
    // Sideways scroll stays the chart's own (it pans).
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || !e.deltaY) return;
    e.preventDefault();
    stop();
    const box = host.getBoundingClientRect();
    anchorX = Math.min(e.clientX - box.left, ts.width());
    const lines = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1;
    // A pinch on a trackpad arrives as a wheel with Ctrl and small steps.
    pending += e.deltaY * lines * (e.ctrlKey ? 0.01 : 0.0014);
    pending = Math.max(-1.5, Math.min(1.5, pending));
    if (!zoomRaf) zoomRaf = requestAnimationFrame(zoomStep);
  };

  host.addEventListener("pointerdown", down);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
  host.addEventListener("wheel", wheel, { passive: false });
  return () => {
    stop();
    cancelAnimationFrame(zoomRaf);
    host.removeEventListener("pointerdown", down);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    host.removeEventListener("wheel", wheel);
  };
}
