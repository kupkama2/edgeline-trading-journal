/**
 * The common studies on the candle chart: EMAs and Bollinger bands over the price; RSI, MACD and the stochastic each
 * in a pane under everything else. The maths is in shared/indicators; this only draws it.
 */
import { useEffect, useRef, type MutableRefObject } from "react";
import { HistogramSeries, LineSeries, LineStyle, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { bollinger, ema, macd, rsi, stochastic, type Bar } from "@shared/indicators";
import { STUDIES, type StudiesOn, type Study } from "@/lib/chart-setup";

/** Greys from the strongest: a study is read against the candles, whose colours mean up and down. */
const greys = () => (document.documentElement.classList.contains("dark") ? ["#d1d4dc", "#9598a1", "#6a6d78"] : ["#434651", "#787b86", "#b2b5be"]);
type Drawn = { s: ISeriesApi<"Line"> | ISeriesApi<"Histogram">; name: string; bar?: boolean; flow?: boolean; of: (bars: Bar[]) => number[] };

/** Draws the studies that are on, last of all panes: `under` changes when a pane made before them comes or goes. Returns what is drawn, for the hover tag. */
export function useStudies(
  api: MutableRefObject<{ chart: IChartApi; colors: { up: string; down: string } } | null>,
  on: StudiesOn | undefined,
  bars: () => Bar[],
  redraw: readonly unknown[],
  epoch: number,
  under: string,
): MutableRefObject<Drawn[]> {
  const drawn = useRef<Drawn[]>([]);
  const paint = () => {
    const a = api.current;
    if (!a || !drawn.current.length) return;
    const all = bars();
    // Several lines share one sum (the MACD's three): worked out once per set of bars.
    for (const { s, of, bar } of drawn.current) {
      const v = of(all);
      const data = all.flatMap((k, i) => (Number.isFinite(v[i]) ? [{ time: (k.t / 1000) as UTCTimestamp, value: v[i], ...(bar ? { color: v[i] >= 0 ? a.colors.up : a.colors.down } : {}) }] : []));
      s.setData(data as any);
    }
  };
  const sig = STUDIES.filter((k) => on?.[k]).join();
  useEffect(() => {
    const a = api.current;
    if (!a || !sig) return;
    const has = (k: Study) => sig.split(",").includes(k);
    const GREY = greys();
    const made: Drawn[] = [];
    const once = <T,>(f: (b: Bar[]) => T) => {
      let kept: { b: Bar[]; v: T } | null = null;
      return (b: Bar[]) => (kept?.b === b ? kept : (kept = { b, v: f(b) })).v;
    };
    const closes = once((b) => b.map((k) => k.c));
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, lineWidth: 1 as const };
    const line = (name: string, of: Drawn["of"], color: string, pane: number, more: object = {}) => {
      // Over the price a line never stretches the scale; in its own pane it is the scale.
      const s = a.chart.addSeries(LineSeries, { ...quiet, color, ...(pane === 0 ? { autoscaleInfoProvider: () => null } : { lastValueVisible: true, priceFormat: { type: "price", precision: 2, minMove: 0.01 } }), ...more }, pane);
      made.push({ s, name, of, ...(pane ? { flow: true } : {}) });
      return s;
    };
    const guide = (s: ISeriesApi<"Line">, at: number[]) => at.forEach((price) => s.createPriceLine({ price, color: "rgba(149,152,161,0.35)", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false }));
    if (has("ema")) [20, 50, 200].forEach((n, i) => line(`EMA ${n}`, (b) => ema(closes(b), n), GREY[i], 0));
    if (has("bb")) {
      const bb = once((b) => bollinger(closes(b)));
      line("Upper band", (b) => bb(b).up, GREY[1], 0);
      line("Bollinger middle", (b) => bb(b).mid, GREY[2], 0, { lineStyle: LineStyle.Dashed });
      line("Lower band", (b) => bb(b).low, GREY[1], 0);
    }
    let pane = a.chart.panes().length;
    const fit = () => a.chart.priceScale("right", pane++).applyOptions({ scaleMargins: { top: 0.1, bottom: 0.1 } });
    const bounded = { autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }) };
    if (has("rsi")) {
      guide(line("RSI", (b) => rsi(closes(b)), GREY[0], pane, { title: "RSI", ...bounded }), [30, 70]);
      fit();
    }
    if (has("macd")) {
      const m = once((b) => macd(closes(b)));
      // The prices of a coin under a cent need more places than two.
      const fine = { priceFormat: { type: "custom" as const, formatter: (x: number) => String(Number(x.toPrecision(3))), minMove: 1e-8 } };
      const h = a.chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: false, ...fine }, pane);
      made.push({ s: h, name: "Histogram", bar: true, flow: true, of: (b) => m(b).hist });
      line("MACD", (b) => m(b).macd, GREY[0], pane, { title: "MACD", ...fine });
      line("Signal", (b) => m(b).signal, GREY[2], pane, { lastValueVisible: false, ...fine });
      fit();
    }
    if (has("stoch")) {
      const st = once((b) => stochastic(b));
      guide(line("%K", (b) => st(b).k, GREY[0], pane, { title: "Stoch", ...bounded }), [20, 80]);
      line("%D", (b) => st(b).d, GREY[2], pane, { lastValueVisible: false, ...bounded });
      fit();
    }
    a.chart.panes().forEach((p, i) => p.setStretchFactor(i === 0 ? 500 : 110));
    drawn.current = made;
    paint();
    return () => {
      drawn.current = [];
      for (const { s } of made)
        try {
          a.chart.removeSeries(s);
        } catch {
          /* the chart itself is already gone */
        }
    };
  }, [epoch, sig, under]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(paint, [epoch, sig, under, ...redraw]); // eslint-disable-line react-hooks/exhaustive-deps
  return drawn;
}
