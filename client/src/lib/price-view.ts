/**
 * The price scale's visible range, read and set in prices whatever the scale's mode. The engine's own pair do not
 * match: on "log" it reads prices but takes logarithms, and on "%" it reads and takes percents of the first bar in
 * view. A price range set as it was read sent a log chart's candles far off the screen.
 */
import { MismatchDirection, PriceScaleMode, type IChartApi, type ISeriesApi } from "lightweight-charts";

export type PriceView = { from: number; to: number };
type Series = Pick<ISeriesApi<"Candlestick">, "priceScale" | "dataByIndex">;
type Chart = Pick<IChartApi, "timeScale">;

/** What "%" counts from: the close of the first bar in view. */
function percentBase(chart: Chart, series: Series): number | null {
  const r = chart.timeScale().getVisibleLogicalRange();
  const bar = r && (series.dataByIndex(Math.max(0, Math.floor(r.from)), MismatchDirection.NearestRight) as { close?: number } | null);
  return bar?.close ? bar.close : null;
}

export function readPriceView(chart: Chart, series: Series): PriceView | null {
  const scale = series.priceScale();
  const r = scale.getVisibleRange();
  if (!r || !(r.to > r.from)) return null;
  if (scale.options().mode !== PriceScaleMode.Percentage) return { from: r.from, to: r.to };
  const base = percentBase(chart, series);
  return base == null ? null : { from: base * (1 + r.from / 100), to: base * (1 + r.to / 100) };
}

/** Shows `from` to `to` and takes the scale off automatic. A range the mode cannot show changes nothing. */
export function setPriceView(chart: Chart, series: Series, { from, to }: PriceView): void {
  if (!Number.isFinite(from) || !Number.isFinite(to) || !(to > from)) return;
  const scale = series.priceScale();
  const mode = scale.options().mode;
  if (mode === PriceScaleMode.Logarithmic) {
    if (from <= 0) return;
    /* The engine's own logarithm: log10(price + 10^-d) + d, with d 4 and one more for each decimal of a range under
       1. It does not say which d it is using, so each is tried until the range reads back as asked. */
    for (let d = 4; d <= 16; d++) {
      const log = (p: number) => Math.log10(p + 10 ** -d) + d;
      scale.setVisibleRange({ from: log(from), to: log(to) });
      const r = scale.getVisibleRange();
      if (r && Math.abs(r.to / to - 1) < 0.01) return;
    }
    scale.setAutoScale(true);
  } else if (mode === PriceScaleMode.Percentage) {
    const base = percentBase(chart, series);
    if (base != null) scale.setVisibleRange({ from: (from / base - 1) * 100, to: (to / base - 1) * 100 });
  } else scale.setVisibleRange({ from, to });
}

/** The range made `f` times as tall around its middle: the middle on the screen, which on "log" is the geometric one. */
export function scaledView(v: PriceView, f: number, log: boolean): PriceView {
  if (log && v.from > 0) {
    const mid = (Math.log(v.from) + Math.log(v.to)) / 2;
    const half = ((Math.log(v.to) - Math.log(v.from)) / 2) * f;
    return { from: Math.exp(mid - half), to: Math.exp(mid + half) };
  }
  const mid = (v.from + v.to) / 2;
  const half = ((v.to - v.from) / 2) * f;
  return { from: mid - half, to: mid + half };
}

/** The newest bars that fit a chart this wide at 6 pixels each (TradingView's own), never fewer than 60, and 5 bars of room. */
export function latestBars(n: number, width: number): { from: number; to: number } {
  return { from: Math.max(0, n - Math.max(60, Math.round(width / 6))), to: n + 5 };
}
