import { cn } from "@/lib/utils";
import { levelKey, markSeen, useSeenLevels } from "@/lib/seen-levels";
import { AiSetupShade } from "@/components/ai-setup-shade";
import { rowBars, TradeBoxShade, type TradeBox } from "@/components/trade-box-shade";
import type { AiSetup } from "@/lib/ai-setup";
import { positionOf } from "@shared/setup-facts";
import { attachGlide, GLIDE_SCALE } from "@/lib/chart-glide";
import { useEffect, useMemo, useRef, useState } from "react";
import { CANDLE_DOWN, CANDLE_UP, downColor, upColor } from "@/lib/chart-theme";
import { useToast } from "@/hooks/use-toast";
import {
  CandlestickSeries,
  HistogramSeries,
  LineSeries,
  ColorType,
  CrosshairMode,
  LineStyle,
  MismatchDirection,
  createChart,
  createSeriesMarkers,
  type AutoscaleInfo,
  type CandlestickData,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { Card } from "@/components/ui/card";
import { useTheme } from "@/components/shell";
import { fetchCandlePage, useTradeCandles } from "@/lib/data";
import { num } from "@/components/trade-shared";
import type { TradeWithTags } from "@shared/schema";
import { chartLevels, type Level, type LevelDraft, type LevelField } from "@/components/chart-levels";
import { eventsInBar, levelsAt, replayEvents, type ReplayEvent } from "@shared/replay";
import { parseTerminalRef } from "@shared/terminal";
import { Pause, Play, SkipForward, StepForward, X } from "lucide-react";
import { DrawingBar, drawingExtras, useChartDrawings, useFibActions, type DrawnPosition } from "@/components/chart-drawings";
import { FIB_BANDS, sameBand } from "@/lib/terminal-rules";
import type { ContextLevel } from "@shared/terminal-levels";
import { bandSignals, trendBand, type BandPoint } from "@shared/indicators";
import { compression } from "@shared/haven";
import type { ChartDrawing } from "@shared/call-sheet-drawings";
import type { ChartPosition } from "@/components/call-sheet/call-chart";
import { barDelta, cvd, FUNDING_CROWDED, fundingOnBars, liqOnBars, oiOnBars, type FlowData, type LiqEvent, type OiState } from "@shared/terminal-flow";
import { heatRects, heatStep, hlLiqHeat, modelLiqHeat, type Heat } from "@shared/liq-heatmap";
import { tfMs } from "@/lib/timeframes";
import { lookColor, useLineLooks, type LineDash, type LineLook, type LineLooks } from "@/lib/indicator-styles";
import { styleCandles, type CandleStyle } from "@/lib/candle-style";
import { sessionVwap, VWAP_MAX_BAR, type VwapFrom, structureMAs, stepOnto, volumeProfile, type Profile, type StructurePoint } from "@shared/indicators";

/** The trend band as on the owner's TradingView: orange stacked up, blue stacked down, grey when choppy. */
const BAND = { up: "#FF9800", down: "#4C8DFF", chop: "#787B86" };
/** Haven compression, as on the owner's TradingView. */
const SQUEEZE = "#FFC107";
const bandColor = (dir: 1 | -1 | 0) => (dir === 1 ? BAND.up : dir === -1 ? BAND.down : BAND.chop);
const DASH: Record<LineDash, LineStyle> = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };
/** A line's options from its saved look. */
const lineOpts = (l: LineLook, withColor = true) => ({ lineWidth: l.width as 1 | 2 | 3 | 4, lineStyle: DASH[l.dash], ...(withColor ? { color: lookColor(l) } : {}) });

/** A #rrggbb colour at an opacity; anything else is left as it is. */
const faded = (color: string, a: number): string => {
  const m = a < 1 ? /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color) : null;
  return m ? `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})` : color;
};

/**
 * Zones shaded behind the candles, edge to edge: a coach's box or range.
 * A series primitive rather than an element laid over the chart, so the
 * shading moves with the price scale in the same frame as the bars.
 */
/** The light fill between the band's fast and slow averages, bar to bar, in the colour of the stack. */
class BandFill {
  private pts: { time: Time; a: number; b: number; color: string }[] = [];
  private series: ISeriesApi<"Candlestick"> | null = null;
  private chart: IChartApi | null = null;
  private redraw: (() => void) | null = null;
  attached(p: { series: unknown; chart: unknown; requestUpdate: () => void }) {
    this.series = p.series as ISeriesApi<"Candlestick">;
    this.chart = p.chart as IChartApi;
    this.redraw = p.requestUpdate;
  }
  detached() {
    this.series = null;
    this.chart = null;
    this.redraw = null;
  }
  set(pts: { time: Time; a: number; b: number; color: string }[]) {
    this.pts = pts;
    this.redraw?.();
  }
  paneViews() {
    return [
      {
        zOrder: () => "bottom" as const,
        renderer: () => ({
          draw: (target: any) =>
            target.useBitmapCoordinateSpace(({ context, horizontalPixelRatio: hr, verticalPixelRatio: vr }: { context: CanvasRenderingContext2D; horizontalPixelRatio: number; verticalPixelRatio: number }) => {
              const s = this.series;
              const ts = this.chart?.timeScale();
              if (!s || !ts) return;
              let prev: { x: number; a: number; b: number } | null = null;
              for (const p of this.pts) {
                const x = ts.timeToCoordinate(p.time);
                const a = s.priceToCoordinate(p.a);
                const b = s.priceToCoordinate(p.b);
                if (x == null || a == null || b == null) {
                  prev = null;
                  continue;
                }
                if (prev) {
                  context.fillStyle = p.color;
                  context.beginPath();
                  context.moveTo(prev.x * hr, prev.a * vr);
                  context.lineTo(x * hr, a * vr);
                  context.lineTo(x * hr, b * vr);
                  context.lineTo(prev.x * hr, prev.b * vr);
                  context.closePath();
                  context.fill();
                }
                prev = { x, a, b };
              }
            }),
        }),
      },
    ];
  }
}

/**
 * A liquidation heatmap on the price pane: rectangles of one colour whose
 * strength says how much would be liquidated there (shared/liq-heatmap.ts).
 * Each runs from its first bar's left edge to its last bar's (null = the
 * chart's right edge), one price bin tall.
 */
class HeatShade {
  private rects: { t0: Time; t1: Time | null; lo: number; hi: number; a: number }[] = [];
  private rgb = "179,157,219";
  private series: ISeriesApi<"Candlestick"> | null = null;
  private chart: IChartApi | null = null;
  private redraw: (() => void) | null = null;
  attached(p: { series: unknown; chart: unknown; requestUpdate: () => void }) {
    this.series = p.series as ISeriesApi<"Candlestick">;
    this.chart = p.chart as IChartApi;
    this.redraw = p.requestUpdate;
  }
  detached() {
    this.series = null;
    this.chart = null;
    this.redraw = null;
  }
  set(rects: { t0: Time; t1: Time | null; lo: number; hi: number; a: number }[], rgb: string) {
    this.rects = rects;
    this.rgb = rgb;
    this.redraw?.();
  }
  paneViews() {
    return [
      {
        zOrder: () => "bottom" as const,
        renderer: () => ({
          draw: (target: any) =>
            target.useBitmapCoordinateSpace(({ context, bitmapSize, verticalPixelRatio: vr, horizontalPixelRatio: hr }: { context: CanvasRenderingContext2D; bitmapSize: { width: number; height: number }; verticalPixelRatio: number; horizontalPixelRatio: number }) => {
              const s = this.series;
              const ts = this.chart?.timeScale();
              if (!s || !ts || !this.rects.length) return;
              const half = (ts.options().barSpacing / 2) * hr;
              const W = bitmapSize.width;
              const H = bitmapSize.height;
              let style = "";
              for (const r of this.rects) {
                const x0c = ts.timeToCoordinate(r.t0);
                if (x0c == null) continue;
                const x0 = Math.max(0, x0c * hr - half);
                const x1c = r.t1 == null ? null : ts.timeToCoordinate(r.t1);
                const x1 = r.t1 == null ? W : x1c == null ? null : Math.min(W, x1c * hr - half);
                if (x1 == null || x1 <= 0 || x0 >= W) continue;
                const ya = s.priceToCoordinate(r.hi);
                const yb = s.priceToCoordinate(r.lo);
                if (ya == null || yb == null) continue;
                const y0 = Math.round(ya * vr);
                const y1 = Math.round(yb * vr);
                if (y1 < 0 || y0 > H) continue;
                const st = `rgba(${this.rgb},${r.a.toFixed(3)})`;
                if (st !== style) context.fillStyle = style = st;
                context.fillRect(Math.round(x0), y0, Math.max(1, Math.round(x1 - x0)), Math.max(1, y1 - y0));
              }
            }),
        }),
      },
    ];
  }
}

/** A level drawn from where it was posted: solid until price first reaches it, fainter after, a dot at that touch. */
interface Seg {
  price: number;
  color: string;
  /** Where it starts and where price first touched it, as bar times; null = from the left edge, never touched. */
  from: Time | null;
  touch: Time | null;
  dash: number[];
  /** New since the trader last looked: drawn with a glow until the mouse passes over it. */
  glow?: string | null;
}
/** A coach's trade entry: a small arrow at the bar it was opened in, with whose it is. */
interface Mark {
  time: Time;
  price: number;
  color: string;
  up: boolean;
  text: string;
}
class ZoneShade {
  private zones: { lo: number; hi: number; color: string; from: Time | null }[] = [];
  private segs: Seg[] = [];
  private marks: Mark[] = [];
  private series: ISeriesApi<"Candlestick"> | null = null;
  private chart: IChartApi | null = null;
  private redraw: (() => void) | null = null;
  attached(p: { series: unknown; chart: unknown; requestUpdate: () => void }) {
    this.series = p.series as ISeriesApi<"Candlestick">;
    this.chart = p.chart as IChartApi;
    this.redraw = p.requestUpdate;
  }
  detached() {
    this.series = null;
    this.chart = null;
    this.redraw = null;
  }
  set(zones: { lo: number; hi: number; color: string; from: Time | null }[], segs: Seg[] = [], marks: Mark[] = []) {
    this.zones = zones;
    this.segs = segs;
    this.marks = marks;
    this.redraw?.();
  }
  paneViews() {
    return [
      {
        zOrder: () => "bottom" as const,
        renderer: () => ({
          draw: (target: any) =>
            target.useBitmapCoordinateSpace(({ context, bitmapSize, verticalPixelRatio: vr, horizontalPixelRatio: hr }: { context: CanvasRenderingContext2D; bitmapSize: { width: number }; verticalPixelRatio: number; horizontalPixelRatio: number }) => {
              const s = this.series;
              const ts = this.chart?.timeScale();
              if (!s || !ts) return;
              // A start left of the view (or unknown) is the left edge.
              const xOf = (t: Time | null) => (t == null ? 0 : Math.max(0, (ts.timeToCoordinate(t) ?? 0) * hr));
              const W = bitmapSize.width;
              for (const z of this.zones) {
                const a = s.priceToCoordinate(z.hi);
                const b = s.priceToCoordinate(z.lo);
                if (a == null || b == null) continue;
                const x = xOf(z.from);
                context.fillStyle = z.color;
                context.fillRect(x, Math.round(a * vr), W - x, Math.max(1, Math.round((b - a) * vr)));
              }
              context.lineWidth = Math.max(1, Math.round(vr));
              for (const g of this.segs) {
                const yc = s.priceToCoordinate(g.price);
                if (yc == null) continue;
                const y = Math.round(yc * vr) + 0.5;
                const x0 = xOf(g.from);
                const xt = g.touch == null ? null : (ts.timeToCoordinate(g.touch) ?? null);
                const line = (a: number, b: number, alpha: number) => {
                  if (b <= a) return;
                  context.globalAlpha = alpha;
                  context.strokeStyle = g.color;
                  context.setLineDash(g.dash.map((d) => d * hr));
                  context.beginPath();
                  context.moveTo(a, y);
                  context.lineTo(b, y);
                  context.stroke();
                };
                if (g.glow) {
                  context.save();
                  context.globalAlpha = 1;
                  context.setLineDash([]);
                  context.shadowColor = g.glow;
                  context.shadowBlur = 10 * vr;
                  context.strokeStyle = g.glow;
                  context.lineWidth = 2.5 * vr;
                  context.beginPath();
                  context.moveTo(x0, y);
                  context.lineTo(W, y);
                  context.stroke();
                  context.restore();
                  context.lineWidth = Math.max(1, Math.round(vr));
                }
                if (xt == null) line(x0, W, 1);
                else {
                  const x1 = Math.max(x0, xt * hr);
                  line(x0, x1, 1);
                  // Reached: what is left of it is a tested level, drawn fainter.
                  line(x1, W, 0.4);
                  context.globalAlpha = 1;
                  context.setLineDash([]);
                  context.fillStyle = g.color;
                  context.beginPath();
                  context.arc(x1, y, 2.5 * hr, 0, Math.PI * 2);
                  context.fill();
                }
              }
              context.globalAlpha = 1;
              context.setLineDash([]);
              context.font = `${Math.round(10 * vr)}px sans-serif`;
              for (const m of this.marks) {
                const yc = s.priceToCoordinate(m.price);
                const xc = ts.timeToCoordinate(m.time);
                if (yc == null || xc == null) continue;
                const x = xc * hr;
                const y = yc * vr;
                const h = 5 * vr;
                context.fillStyle = m.color;
                context.beginPath();
                context.moveTo(x, y);
                context.lineTo(x - h, y + (m.up ? h * 1.6 : -h * 1.6));
                context.lineTo(x + h, y + (m.up ? h * 1.6 : -h * 1.6));
                context.closePath();
                context.fill();
                context.fillText(m.text, x + h + 3 * hr, y + (m.up ? h * 2.4 : -h * 1.2));
              }
            }),
        }),
      },
    ];
  }
}

/**
 * What a coach drew on his own chart, at its times and prices: lines, rays, arrows, projected paths, timed boxes
 * and his labels. A time between bars falls between them; one past the last bar is carried on at the bar
 * spacing, so a projected path reaches into the space ahead.
 */
class DrawingShade {
  private list: ChartDrawing[] = [];
  /** The bars' times in seconds, oldest first, and one bar's length. */
  private times: number[] = [];
  private step = 900;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private chart: IChartApi | null = null;
  private redraw: (() => void) | null = null;
  attached(p: { series: unknown; chart: unknown; requestUpdate: () => void }) {
    this.series = p.series as ISeriesApi<"Candlestick">;
    this.chart = p.chart as IChartApi;
    this.redraw = p.requestUpdate;
  }
  detached() {
    this.series = null;
    this.chart = null;
    this.redraw = null;
  }
  set(list: ChartDrawing[], times: number[], step: number) {
    this.list = list;
    this.times = times;
    this.step = step;
    this.redraw?.();
  }
  paneViews() {
    return [
      {
        zOrder: () => "top" as const,
        renderer: () => ({
          draw: (target: any) =>
            target.useBitmapCoordinateSpace(({ context: c, bitmapSize, verticalPixelRatio: vr, horizontalPixelRatio: hr }: { context: CanvasRenderingContext2D; bitmapSize: { width: number }; verticalPixelRatio: number; horizontalPixelRatio: number }) => {
              const s = this.series;
              const ts = this.chart?.timeScale();
              const t = this.times;
              const n = t.length;
              if (!s || !ts || !n || !this.list.length) return;
              const W = bitmapSize.width;
              const xOf = (sec: number): number | null => {
                let at: number;
                if (sec >= t[n - 1]) at = n - 1 + (sec - t[n - 1]) / this.step;
                else if (sec <= t[0]) at = (sec - t[0]) / this.step;
                else {
                  let lo = 0;
                  let hi = n - 1;
                  while (lo < hi) {
                    const mid = (lo + hi + 1) >> 1;
                    if (t[mid] <= sec) lo = mid;
                    else hi = mid - 1;
                  }
                  at = lo + (sec - t[lo]) / Math.max(1, t[lo + 1] - t[lo]);
                }
                const x = ts.logicalToCoordinate(at as never);
                return x == null ? null : x * hr;
              };
              const yOf = (price: number): number | null => {
                const y = s.priceToCoordinate(price);
                return y == null ? null : y * vr;
              };
              c.save();
              c.lineWidth = Math.max(1, Math.round(1.5 * vr));
              c.font = `${Math.round(10 * vr)}px sans-serif`;
              for (const g of this.list) {
                const raw = g.points.map((q) => ({ x: xOf(q.time), y: yOf(q.price) }));
                if (raw.some((q) => q.x == null || q.y == null)) continue;
                const P = raw as { x: number; y: number }[];
                c.strokeStyle = g.color;
                c.fillStyle = g.color;
                c.setLineDash(g.dashed ? [5 * hr, 4 * hr] : []);
                if (g.kind === "box") {
                  const x0 = Math.min(P[0].x, P[1].x);
                  const y0 = Math.min(P[0].y, P[1].y);
                  const w = Math.abs(P[1].x - P[0].x);
                  const h = Math.abs(P[1].y - P[0].y);
                  c.globalAlpha = 0.12;
                  c.fillRect(x0, y0, w, h);
                  c.globalAlpha = 0.7;
                  c.strokeRect(x0, y0, w, h);
                  c.globalAlpha = 1;
                } else if (g.kind === "text") {
                  c.beginPath();
                  c.arc(P[0].x, P[0].y, 2.5 * hr, 0, Math.PI * 2);
                  c.fill();
                } else {
                  let line = P;
                  // A ray carries on past its second point to the right edge.
                  if (g.kind === "ray" && P[1].x !== P[0].x) line = [P[0], { x: W, y: P[0].y + ((P[1].y - P[0].y) / (P[1].x - P[0].x)) * (W - P[0].x) }];
                  c.beginPath();
                  line.forEach((q, i) => (i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y)));
                  c.stroke();
                  if (g.kind === "arrow" || g.kind === "path") {
                    const a = line[line.length - 2];
                    const b = line[line.length - 1];
                    const ang = Math.atan2(b.y - a.y, b.x - a.x);
                    const head = 8 * hr;
                    c.setLineDash([]);
                    c.beginPath();
                    c.moveTo(b.x, b.y);
                    c.lineTo(b.x - head * Math.cos(ang + 0.45), b.y - head * Math.sin(ang + 0.45));
                    c.lineTo(b.x - head * Math.cos(ang - 0.45), b.y - head * Math.sin(ang - 0.45));
                    c.closePath();
                    c.fill();
                  }
                }
                if (g.label) {
                  // The label at the drawing's last point (a box's top left), in the drawing's colour.
                  const at = g.kind === "box" ? { x: Math.min(P[0].x, P[1].x), y: Math.min(P[0].y, P[1].y) } : P[P.length - 1];
                  c.fillText(g.label, at.x + 4 * hr, at.y - 5 * vr);
                }
              }
              c.restore();
            }),
        }),
      },
    ];
  }
}

/**
 * A trade drawn as a box, from the bar it opened in to where it ended: white from the entry to the target, blue
 * from the entry to the stop, the stop stepping where the coach moved it. A fainter dashed box behind reaches the
 * furthest price went its way. What he did along the way is tagged at its time and price.
 */
class PositionShade {
  private pos: ChartPosition | null = null;
  private times: number[] = [];
  private step = 900;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private chart: IChartApi | null = null;
  private redraw: (() => void) | null = null;
  attached(p: { series: unknown; chart: unknown; requestUpdate: () => void }) {
    this.series = p.series as ISeriesApi<"Candlestick">;
    this.chart = p.chart as IChartApi;
    this.redraw = p.requestUpdate;
  }
  detached() {
    this.series = null;
    this.chart = null;
    this.redraw = null;
  }
  set(pos: ChartPosition | null, times: number[], step: number) {
    this.pos = pos;
    this.times = times;
    this.step = step;
    this.redraw?.();
  }
  paneViews() {
    return [
      {
        zOrder: () => "bottom" as const,
        renderer: () => ({
          draw: (target: any) =>
            target.useBitmapCoordinateSpace(({ context: c, bitmapSize, verticalPixelRatio: vr, horizontalPixelRatio: hr }: { context: CanvasRenderingContext2D; bitmapSize: { width: number; height: number }; verticalPixelRatio: number; horizontalPixelRatio: number }) => {
              const s = this.series;
              const ts = this.chart?.timeScale();
              const pos = this.pos;
              const t = this.times;
              const n = t.length;
              if (!s || !ts || !pos || !n) return;
              const W = bitmapSize.width;
              const H = bitmapSize.height;
              const sp = ts.options().barSpacing * hr;
              const X = (i: number): number | null => {
                const x = ts.logicalToCoordinate(i as never);
                return x == null ? null : x * hr;
              };
              const Y = (price: number | null | undefined): number | null => {
                const y = typeof price === "number" ? s.priceToCoordinate(price) : null;
                return y == null ? null : y * vr;
              };
              const first = t.findIndex((x) => x >= pos.from - this.step);
              if (first < 0) return;
              let last = n - 1;
              if (pos.to != null) while (last > 0 && t[last] > pos.to) last--;
              const xf = X(first);
              const xl = X(last);
              const ey = Y(pos.entry);
              if (xf == null || xl == null || ey == null) return;
              // From the left edge of the opening bar to the right edge of the last, so a trade over in one bar still shows.
              const left = Math.max(0, xf - sp / 2);
              const right = Math.min(W, xl + sp / 2);
              if (right <= left) return;
              const box = (py: number | null, rgb: string, x0: number, x1: number, fill: number, edge: number, dash: boolean) => {
                if (py == null) return;
                const top = Math.max(0, Math.min(ey, py));
                const bottom = Math.min(H, Math.max(ey, py));
                if (bottom - top < 1 || x1 - x0 <= 1) return;
                c.fillStyle = `rgba(${rgb},${fill})`;
                c.fillRect(x0, top, x1 - x0, bottom - top);
                c.strokeStyle = `rgba(${rgb},${edge})`;
                c.lineWidth = Math.max(1, Math.round(hr));
                c.setLineDash(dash ? [4 * hr, 3 * hr] : []);
                c.strokeRect(x0 + 0.5, top + 0.5, x1 - x0 - 1, bottom - top - 1);
              };
              // The bar a time falls in, as its left edge.
              const xAt = (sec: number): number | null => {
                let i = first;
                while (i < n - 1 && t[i + 1] <= sec) i++;
                const x = X(i);
                return x == null ? null : x - sp / 2;
              };
              c.save();
              // What it could have made: entry to the furthest price its way, out to when it got there.
              if (pos.best) {
                let bi = last;
                while (bi < n - 1 && t[bi] < pos.best.at) bi++;
                while (bi > 0 && t[bi] > pos.best.at) bi--;
                const xg = X(bi);
                if (xg != null) box(Y(pos.best.price), "178,181,190", left, Math.min(W, Math.max(right, xg + sp / 2)), 0.05, 0.35, true);
              }
              box(Y(pos.target), "178,181,190", left, right, 0.14, 0.4, false);
              const steps = pos.stops && pos.stops.length > 1 ? pos.stops : null;
              if (steps) {
                // A moved stop: each stop from its time to the next move, so the zone steps where it was moved.
                steps.forEach((st, i) => {
                  const xs = i === 0 ? left : xAt(st.from);
                  const xe = i + 1 < steps.length ? xAt(steps[i + 1].from) : right;
                  if (xs == null || xe == null) return;
                  const lastStep = i === steps.length - 1;
                  box(Y(st.price), "41,98,255", Math.max(left, xs), Math.min(right, xe), lastStep ? 0.2 : 0.1, 0.5, !lastStep);
                });
              } else box(Y(pos.stop), "41,98,255", left, right, 0.2, 0.5, false);
              // The entry, across the box.
              c.setLineDash([]);
              c.strokeStyle = "rgba(178,181,190,0.9)";
              c.beginPath();
              c.moveTo(left, Math.round(ey) + 0.5);
              c.lineTo(right, Math.round(ey) + 0.5);
              c.stroke();
              // The coach's management, tagged at its time and price.
              c.font = `${Math.round(10 * vr)}px sans-serif`;
              c.textBaseline = "middle";
              for (const g of pos.tags ?? []) {
                const gx = xAt(g.at);
                const gy = Y(g.price);
                if (gx == null || gy == null || gx < 0 || gx > W || gy < 0 || gy > H) continue;
                const cx = gx + sp / 2;
                c.fillStyle = g.color;
                c.beginPath();
                c.arc(cx, gy, 3 * hr, 0, Math.PI * 2);
                c.fill();
                const w = c.measureText(g.text).width + 8 * hr;
                const h = 14 * vr;
                c.fillRect(cx + 6 * hr, gy - 18 * vr, w, h);
                c.fillStyle = "#fff";
                c.fillText(g.text, cx + 10 * hr, gy - 18 * vr + h / 2);
              }
              c.restore();
            }),
        }),
      },
    ];
  }
}

const BAR_MS: Record<string, number> = { "1m": 60_000, "3m": 180_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "2h": 7_200_000, "4h": 14_400_000, "6h": 21_600_000, "12h": 43_200_000, "1d": 86_400_000, "1w": 604_800_000 };
const barMsOf = (interval: string) => BAR_MS[interval] ?? tfMs(interval) ?? 3_600_000;

/**
 * The visible range's volume profile, as the owner set his VRVP: total
 * volume in faint grey, the value area a little stronger, the POC orange and
 * VAH / VAL dashed grey. Rows sit on the right quarter of the pane.
 */
class VolumeProfileShade {
  private p: Profile | null = null;
  private series: ISeriesApi<"Candlestick"> | null = null;
  private redraw: (() => void) | null = null;
  attached(x: { series: unknown; requestUpdate: () => void }) {
    this.series = x.series as ISeriesApi<"Candlestick">;
    this.redraw = x.requestUpdate;
  }
  detached() {
    this.series = null;
    this.redraw = null;
  }
  get(): Profile | null {
    return this.p;
  }
  set(p: Profile | null) {
    this.p = p;
    this.redraw?.();
  }
  paneViews() {
    return [
      {
        zOrder: () => "bottom" as const,
        renderer: () => ({
          draw: (target: any) =>
            target.useBitmapCoordinateSpace(({ context, bitmapSize, horizontalPixelRatio: hr, verticalPixelRatio: vr }: { context: CanvasRenderingContext2D; bitmapSize: { width: number; height: number }; horizontalPixelRatio: number; verticalPixelRatio: number }) => {
              const s = this.series;
              const p = this.p;
              if (!s || !p) return;
              const max = Math.max(...p.rows);
              if (!(max > 0)) return;
              // A thin strip at the right edge: the rows and the POC, nothing else.
              const width = bitmapSize.width * 0.12;
              const right = bitmapSize.width;
              p.rows.forEach((v, r) => {
                const top = s.priceToCoordinate(p.lo + (r + 1) * p.step);
                const bot = s.priceToCoordinate(p.lo + r * p.step);
                if (top == null || bot == null) return;
                const y = Math.round(top * vr);
                const tall = Math.round((bot - top) * vr);
                const h = Math.max(1, tall > 3 ? tall - 1 : tall);
                const w = Math.round((v / max) * width);
                context.fillStyle = "rgba(150,154,166,0.18)";
                context.fillRect(right - w, y, w, h);
              });
              const line = (price: number, color: string, dash: number[]) => {
                const y = s.priceToCoordinate(price);
                if (y == null) return;
                context.save();
                context.strokeStyle = color;
                context.lineWidth = Math.max(1, Math.round(hr));
                context.setLineDash(dash.map((d) => d * hr));
                context.beginPath();
                context.moveTo(right - width, Math.round(y * vr) + 0.5);
                context.lineTo(right, Math.round(y * vr) + 0.5);
                context.stroke();
                context.restore();
              };
              line(p.poc, "rgba(255,152,0,0.8)", []);
            }),
        }),
      },
    ];
  }
}

/** The indicators whose lines a right-click can find and hide. */
export type ChartIndicator = "band" | "ma" | "vwap";
const CHART_INDICATOR_NAMES: Record<ChartIndicator, string> = { band: "trend band", ma: "structure MAs", vwap: "VWAP" };

export type { LevelDraft, LevelField } from "@/components/chart-levels";

/**
 * The trade, on its own chart.
 *
 * Every number in this journal is an abstraction of a price path — R, capture,
 * give-back, the excursion bars. This is the path itself, with the four
 * decisions drawn on it: where you got in, where the stop was, where the
 * target was, where you actually got out. Reading "gave back 1.8R" is not the
 * same as seeing the wick that took it.
 *
 * Drawn with lightweight-charts, which is TradingView's own charting engine
 * released as a library, rather than with TradingView's embed widget. The
 * widget was the obvious first choice and is the wrong one for exactly one
 * reason: it cannot be annotated. A chart of BTCUSDT with none of your levels
 * on it is a chart of BTCUSDT, and you can already get one of those anywhere.
 * The levels ARE the feature. The engine gives the same panning, zooming and
 * crosshair, and lets the entry, stop, target and exit be drawn on it.
 *
 * The window extends PAST the exit on purpose. Half the questions this journal
 * asks are about what happened once you were out, and a chart that stops at
 * the exit cannot answer any of them — you would be looking at the version of
 * events where leaving was obviously right.
 */
/** A textarea, a select, and the command browsers have not removed yet. */
function fallbackCopy(text: string): boolean {
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.style.position = "fixed";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

const HEIGHT = 300;

/** A day, the way the chips say it: "2 Sep". */
const dayOf = (ms: number) =>
  new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });

/** What the timeframe row offers. "auto" lets the server fit the hold. */
const TIMEFRAMES = [
  { id: "auto", label: "Auto" },
  { id: "1m", label: "1m" },
  { id: "15m", label: "15m" },
  { id: "1h", label: "1h" },
  { id: "4h", label: "4h" },
  { id: "1d", label: "1D" },
] as const;

type Timeframe = (typeof TIMEFRAMES)[number]["id"];

export const pill = (on: boolean) =>
  `rounded-md border px-1.5 py-0.5 font-mono text-[11px] leading-tight transition-colors ${
    on
      ? "border-primary/60 bg-secondary text-foreground"
      : "border-border text-muted-foreground hover:border-primary/40 hover:text-foreground"
  }`;

type Candle = { t: number; o: number; h: number; l: number; c: number; v?: number };

/** A journal candle as the chart engine wants it: seconds, named fields. */
const toBar = (k: Candle) => ({
  time: (k.t / 1000) as UTCTimestamp,
  open: k.o,
  high: k.h,
  low: k.l,
  close: k.c,
});

/**
 * The chart is a canvas, so it cannot inherit a single CSS class the way the
 * rest of the app does — every colour has to be handed to it as a string. They
 * are read from the same custom properties the stylesheet uses, so a theme
 * switch moves the chart with everything else instead of leaving one dark
 * rectangle in the middle of a light page.
 */
/** A colour made see-through by a factor: hsl() with or without its own alpha, #rrggbb, or rgb(). */
export function withAlpha(c: string, a: number): string {
  if (!(a < 1)) return c;
  const hsl = /^hsl\(([^/)]+?)(?:\s*\/\s*([\d.]+))?\)$/.exec(c);
  if (hsl) return `hsl(${hsl[1].trim()} / ${+(Number(hsl[2] ?? 1) * a).toFixed(3)})`;
  const hex = /^#([0-9a-f]{6})$/i.exec(c);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const rgb = /^rgba?\(([^,]+),([^,]+),([^,)]+)(?:,([^)]+))?\)$/.exec(c);
  if (rgb) return `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${+(Number(rgb[4] ?? 1) * a).toFixed(3)})`;
  return c;
}

function palette(host: HTMLElement) {
  const cs = getComputedStyle(host);
  const tok = (name: string, alpha?: number, fallback = "#888888") => {
    const v = cs.getPropertyValue(name).trim();
    if (!v) return fallback;
    return alpha == null ? `hsl(${v})` : `hsl(${v} / ${alpha})`;
  };
  return {
    bg: tok("--card", undefined, "transparent"),
    text: tok("--muted-foreground"),
    grid: tok("--border", 0.45),
    entry: tok("--foreground", 0.65),
    // Deliberately not --primary or blue: stops are blue in the chart palette,
    // and an exit line the same colour as the stop line is the one confusion
    // this chart cannot afford.
    exit: "#ff9800",
    up: CANDLE_UP,
    down: CANDLE_DOWN,
    stop: downColor(),
    target: upColor(),
  };
}

/**
 * Ticks small enough for the instrument.
 *
 * A price scale pinned at two decimals reads a coin trading at 0.00042 as a
 * flat line at 0.00, which is worse than no chart: it looks like data.
 */
const digitsFor = (p: number) =>
  p >= 1000 ? 2 : p >= 100 ? 3 : p >= 1 ? 4 : p >= 0.01 ? 6 : 8;

/** Pixels a press must travel before it is a drag rather than a click. */
const DRAG_SLOP = 3;

export function TradeChart({
  trade,
  draft,
  onLevel,
}: {
  trade: TradeWithTags;
  /** Unsaved levels to draw in the trade's place, while a form holds them. */
  draft?: LevelDraft;
  /**
   * A line was dragged. Called continuously with `done: false` as it moves and
   * once with `done: true` on release, so a caller can preview cheaply and
   * write once. Omit it and the lines are drawings rather than handles.
   */
  onLevel?: (field: LevelField, price: number, done: boolean, tradeId?: number) => void;
}) {
  const [tf, setTf] = useState<Timeframe>("auto");
  const { data, isLoading, isFetching } = useTradeCandles(
    trade.id,
    tf === "auto" ? undefined : tf,
  );
  const replay = useReplay(trade, data?.candles ?? []);

  /* Spread into the deps rather than the object itself: a caller that builds
     its draft inline hands us a new object on every keystroke, and a memo
     keyed on the object would be no memo at all. */
  const dTps = draft?.extraTargets;
  const dTpsKey = dTps ? dTps.join(",") : "";
  // The adds and takes, for their marks on the bars they filled in.
  const fillMarks = useMemo(
    // Each fill as a share of the position the trade opened with: "took 20%".
    () => (trade.fills ?? []).map((f) => ({ kind: f.kind === "add" ? ("add" as const) : ("partial" as const), time: new Date(f.time).getTime(), size: f.size, pct: trade.size > 0 ? (f.size / trade.size) * 100 : null })),
    [trade.fills, trade.size],
  );
  const levels = useMemo<Level[]>(() => chartLevels(trade, draft), [
    trade,
    draft?.entryPrice,
    draft?.initialStop,
    draft?.initialTarget,
    draft?.exitPrice,
    dTpsKey,
  ]);

  if (isLoading) {
    return (
      <Card className="border-card-border bg-card p-4">
        <p className="text-[12px] text-muted-foreground" data-testid="chart-loading">
          Loading the price path…
        </p>
      </Card>
    );
  }

  /*
   * No chart is two different situations.
   *
   * A futures trade or a ticker Binance does not list has nothing to draw and
   * nothing to apologise for — silence is right, and an error line on every
   * NQ row would be noise. But a feed that could not be REACHED is a broken
   * thing pretending to be an empty one, and rendering nothing there is how a
   * dead price feed stays invisible for a week. So the venue's own words get
   * printed, including which host said them.
   */
  const feedProblem = data?.feed?.lastError ?? data?.error ?? null;
  if (!data?.pair) {
    /*
     * No pair, and the trade looks like it should have one.
     *
     * Silence here was right while "no pair" meant a futures trade, which has
     * nothing to draw and nothing to apologise for. It stopped being right the
     * moment a crypto ticker could fail to resolve for reasons of its own — a
     * name on two books, a name on none — because then the page simply had no
     * chart section at all, which reads as a feature that does not exist
     * rather than a question with an answer.
     *
     * The server is the authority on this: it either found a book or it did
     * not, and it is the one that knows. Saying so, with the fix attached,
     * costs a line and saves the alternative, which is asking somebody why
     * their chart is missing.
     */
    if (!feedProblem && !trade.contract?.trim() && !trade.scalp) {
      return (
        <Card className="border-amber-500/40 bg-card p-4" data-testid="chart-no-pair">
          <p className="text-[12px] leading-snug text-amber-500">
            No chart: nothing here resolves “{trade.symbol}” to a market.
          </p>
          <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
            Either no venue lists it, or more than one book does and only you know which you
            traded. Point it at a book above and the chart, the outcome and the price path all
            follow.
          </p>
        </Card>
      );
    }
    if (!feedProblem) return null;
    return (
      <Card className="border-amber-500/40 bg-card p-4" data-testid="chart-feed-error">
        <p className="text-[12px] leading-snug text-amber-500">
          No chart: the price feed did not answer.
        </p>
        <p className="mt-1 font-mono text-[11px] leading-snug text-muted-foreground">
          {feedProblem}
        </p>
        <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
          Everything else on this trade is unaffected — the journal simply cannot read prices
          until the venue is reachable from the server.
        </p>
      </Card>
    );
  }

  const candles = data.candles ?? [];
  const replaying = replay.on;

  return (
    <Card className="border-card-border bg-card p-4" data-testid="trade-chart">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
        <span className="font-mono text-foreground/80">{data.pair}</span>
        {/* Which book, because a perp and its spot pair are different prices
            and the answer to "did my stop get hit" depends on which one you
            were actually resting an order in. */}
        <span>
          {data.venue === "hyperliquid"
            ? "Hyperliquid perp"
            : data.market === "futures"
              ? "perp"
              : "spot"}
        </span>
        {/* Spot on a coin that HAS a perp is not a preference, it is a
            refusal — the perp book would not answer the server. Saying so
            here is the difference between a diagnosis and a mystery, and it
            matters: basis moves the two apart, so these candles are close to
            but not the prices your orders were resting among. */}
        {data.market !== "futures" && data.books?.futures === 0 && (
          <span className="text-amber-500" data-testid="chart-no-perp">
            perp book unreachable from the server
          </span>
        )}
        {/* The perp, but out of the published files rather than the live book.
            Worth saying: it is the right instrument, and it stops a day or so
            short of now, because the archive publishes a day at a time. */}
        {data.source === "archive" && (
          <span className="text-muted-foreground" data-testid="chart-from-archive">
            from the file archive
          </span>
        )}
        {/* The server could not read the book; this browser, on its own connection, could. */}
        {data.source === "browser" && (
          <span className="text-muted-foreground" data-testid="chart-from-browser">
            read by your browser
          </span>
        )}
        {/* The archive publishes a day at a time, so its last day is usually
            missing. Spot fills that gap when the coin has a spot pair — a
            labelled approximation within a fraction of a percent, and only
            for the bars after the archive stopped. */}
        {data.tail && (
          <span className="text-muted-foreground" data-testid="chart-spot-tail">
            spot after {dayOf(data.tail.from)}
          </span>
        )}
        {data.archiveShort && !data.tail && data.coveredTo != null && (
          <span className="text-amber-500" data-testid="chart-archive-short">
            archive ends {dayOf(data.coveredTo)}
          </span>
        )}
        {tf === "auto" && data.interval && <span>{data.interval} candles</span>}
        {isFetching && <span data-testid="chart-refetching">…</span>}

        <div className="ml-auto flex items-center gap-1" data-testid="chart-timeframes">
          {TIMEFRAMES.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setTf(f.id)}
              aria-pressed={tf === f.id}
              className={pill(tf === f.id)}
              data-testid={`chart-tf-${f.id}`}
            >
              {f.label}
            </button>
          ))}
          {/* The trade as it was lived: bar by bar, pausing on each decision. Not for a scalp, which has no path of its own. */}
          {!trade.scalp && candles.length > 0 && !replaying && (
            <button type="button" onClick={replay.start} className={`${pill(false)} ml-1 flex items-center gap-1`} data-testid="button-replay">
              <Play className="h-2.5 w-2.5" /> Replay
            </button>
          )}
        </div>
      </div>

      {replaying && <ReplayBar replay={replay} />}

      {candles.length === 0 ? (
        /* A timeframe with nothing in it must not take the buttons down with
           it — otherwise one wrong click leaves you with no way back. */
        <p className="py-8 text-center text-[12px] text-muted-foreground" data-testid="chart-empty">
          No candles at this timeframe.
        </p>
      ) : (
        <Candles
          tradeId={trade.id}
          interval={data.interval ?? "1h"}
          candles={candles}
          levels={replaying ? replay.levels : levels}
          onLevel={replaying ? undefined : onLevel}
          direction={trade.direction}
          entryMs={new Date(trade.entryTime).getTime()}
          exitMs={trade.exitTime ? new Date(trade.exitTime).getTime() : null}
          fills={fillMarks}
          // Opened closed in on the trade, with the drawings made on this market in the Terminal.
          startAt={new Date(trade.entryTime).getTime()}
          endAt={trade.exitTime ? new Date(trade.exitTime).getTime() : null}
          drawingsKey={data.pair ?? trade.symbol}
          drawingsBar={false}
          visibleUntil={replaying ? replay.untilMs : null}
          events={replaying ? replay.shown : undefined}
        />
      )}
    </Card>
  );
}

/* ------------------------------- the replay ------------------------------- */

const SPEEDS = [
  { id: 1, label: "1×", ms: 700 },
  { id: 2, label: "2×", ms: 350 },
  { id: 5, label: "5×", ms: 140 },
] as const;
/** Bars shown before the entry when the replay starts: enough context to read the setup. */
const RUNWAY = 30;

/**
 * The replay's clock. The tape is revealed one bar at a time; before a bar
 * is shown, every event that falls inside it is announced and the clock
 * stops, so the moment is read with the levels as they stood — the stop
 * before it moved, the target before it was taken — and resumes on request.
 */
function useReplay(trade: TradeWithTags, candles: Candle[]) {
  const [on, setOn] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]["id"]>(1);
  /** The events the clock stopped on, read until the trader continues. */
  const [pausedOn, setPausedOn] = useState<ReplayEvent[]>([]);
  const ref = useMemo(() => parseTerminalRef(trade.terminal), [trade.terminal]);
  const events = useMemo(() => replayEvents(trade, ref), [trade, ref]);
  const entryMs = new Date(trade.entryTime).getTime();
  const entryIndex = useMemo(() => {
    const i = candles.findIndex((k) => k.t > entryMs);
    return Math.max(0, (i === -1 ? candles.length : i) - 1);
  }, [candles, entryMs]);
  // The bar's width from the tightest gap among the first bars, so a hole at the start does not stretch every bar.
  const barMs = useMemo(() => {
    let best = Infinity;
    for (let i = 1; i < Math.min(candles.length, 50); i++) {
      const d = candles[i].t - candles[i - 1].t;
      if (d > 0 && d < best) best = d;
    }
    return Number.isFinite(best) ? best : 60_000;
  }, [candles]);
  const untilMs = candles.length ? candles[Math.min(cursor, candles.length - 1)].t + barMs - 1 : 0;
  const atEnd = cursor >= candles.length - 1;

  const start = () => {
    setCursor(Math.max(0, entryIndex - RUNWAY));
    setPausedOn([]);
    setPlaying(true);
    setOn(true);
  };
  const stop = () => {
    setOn(false);
    setPlaying(false);
    setPausedOn([]);
  };
  /** One bar on. Returns false, and stops the clock, when the next bar holds an event. */
  const step = (announce = true) => {
    if (atEnd) {
      setPlaying(false);
      return false;
    }
    const next = cursor + 1;
    const prevEnd = untilMs;
    const nextEnd = candles[next].t + barMs - 1;
    const inside = eventsInBar(events, prevEnd, nextEnd);
    setCursor(next);
    if (announce && inside.length) {
      setPausedOn(inside);
      setPlaying(false);
      return false;
    }
    setPausedOn([]);
    return true;
  };
  /** Straight to the next event, wherever it is. */
  const nextEvent = () => {
    const after = events.find((e) => e.at > untilMs);
    if (!after) {
      setCursor(candles.length - 1);
      setPlaying(false);
      return;
    }
    const i = candles.findIndex((k) => k.t + barMs - 1 >= after.at);
    const target = i === -1 ? candles.length - 1 : i;
    setCursor(target);
    setPausedOn(eventsInBar(events, untilMs, candles[target].t + barMs - 1));
    setPlaying(false);
  };
  const resume = () => {
    setPausedOn([]);
    setPlaying(true);
  };

  useEffect(() => {
    if (!on || !playing) return;
    const ms = SPEEDS.find((x) => x.id === speed)?.ms ?? 700;
    const id = window.setInterval(() => step(), ms);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, playing, speed, cursor, candles]);

  // Leaving the trade, or a new set of bars (another timeframe), ends the replay rather than
  // replaying the wrong tape. A refetch of the same window is not a new set.
  const tape = `${trade.id}:${candles[0]?.t ?? 0}:${barMs}`;
  useEffect(() => {
    setOn(false);
    setPlaying(false);
    setPausedOn([]);
  }, [tape]);

  const now = levelsAt(events, untilMs);
  const shown = useMemo(() => events.filter((e) => e.at <= untilMs), [events, untilMs]);
  const levels = useMemo<Level[]>(() => {
    const out: Level[] = [];
    const original = events[0]?.stop ?? null;
    out.push({ price: trade.entryPrice, label: "entry", color: "entry", dashed: false });
    if (now.stop != null) out.push({ price: now.stop, label: "stop", color: "stop", dashed: false });
    if (original != null && now.stop != null && Math.abs(original - now.stop) > 1e-9) out.push({ price: original, label: "stop at entry", color: "stop", dashed: true, faint: true });
    now.targets.forEach((p, i) => out.push({ price: p, label: i === 0 ? "target" : `tp${i + 1}`, color: "target", dashed: i > 0 }));
    if (now.done && trade.exitPrice != null) out.push({ price: trade.exitPrice, label: "exit", color: "exit", dashed: false });
    return out;
  }, [events, now.stop, now.targets, now.done, trade.entryPrice, trade.exitPrice]);

  const when = candles.length ? new Date(candles[Math.min(cursor, candles.length - 1)].t) : null;
  return { on, start, stop, step: () => step(false), nextEvent, resume, playing, setPlaying, speed, setSpeed, pausedOn, cursor, total: candles.length, atEnd, untilMs, when, levels, shown, events, inTrade: now.inTrade, done: now.done };
}

const kindTone: Record<ReplayEvent["kind"], string> = {
  entry: "text-sky-400",
  stop: "text-loss",
  target: "text-gain",
  partial: "text-amber-400",
  add: "text-sky-300",
  exit: "text-foreground",
  "plan-hit": "text-muted-foreground",
};

function ReplayBar({ replay }: { replay: ReturnType<typeof useReplay> }) {
  const r = replay;
  const bar = "flex h-6 w-6 items-center justify-center rounded border border-border text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-40";
  const passed = r.shown.length;
  return (
    <div className="mb-2 rounded-md border border-border/70 bg-secondary/30 px-2 py-1.5" data-testid="replay-bar">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <button type="button" onClick={() => (r.playing ? r.setPlaying(false) : r.pausedOn.length ? r.resume() : r.setPlaying(true))} className={bar} disabled={r.atEnd} title={r.playing ? "Pause" : "Play"} data-testid="button-replay-play">
          {r.playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
        </button>
        <button type="button" onClick={r.step} className={bar} disabled={r.atEnd} title="One bar" data-testid="button-replay-step">
          <StepForward className="h-3 w-3" />
        </button>
        <button type="button" onClick={r.nextEvent} className={bar} disabled={r.atEnd || passed >= r.events.length} title="Next event" data-testid="button-replay-next">
          <SkipForward className="h-3 w-3" />
        </button>
        <span className="ml-1 flex items-center gap-0.5" data-testid="replay-speeds">
          {SPEEDS.map((sp) => (
            <button key={sp.id} type="button" onClick={() => r.setSpeed(sp.id)} className={pill(r.speed === sp.id)} aria-pressed={r.speed === sp.id} data-testid={`button-replay-speed-${sp.id}`}>
              {sp.label}
            </button>
          ))}
        </span>
        <span className="ml-2 font-mono text-muted-foreground" data-testid="replay-clock">
          {r.when ? r.when.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : ""}
        </span>
        <span className="text-muted-foreground">
          {r.done ? "closed" : r.inTrade ? "in the trade" : "before the entry"} · {passed}/{r.events.length} events
        </span>
        <span className="ml-auto flex items-center gap-1">
          <span className="h-1 w-24 overflow-hidden rounded bg-border">
            <span className="block h-full bg-primary/70" style={{ width: `${r.total > 1 ? Math.round((r.cursor / (r.total - 1)) * 100) : 0}%` }} />
          </span>
          <button type="button" onClick={r.stop} className={bar} title="Leave the replay" data-testid="button-replay-exit">
            <X className="h-3 w-3" />
          </button>
        </span>
      </div>
      {r.pausedOn.length > 0 && (
        <div className="mt-1.5 space-y-0.5 border-t border-border/50 pt-1.5" data-testid="replay-paused">
          {r.pausedOn.map((e, i) => (
            <div key={i} className="flex items-baseline gap-2 text-[12px]">
              <span className={`font-mono text-[11px] uppercase tracking-wider ${kindTone[e.kind]}`}>{e.kind === "plan-hit" ? "tape" : e.kind}</span>
              <span className="text-foreground/90">{e.text}</span>
            </div>
          ))}
          <p className="text-[11px] text-muted-foreground">Paused here. Play or step to go on.</p>
        </div>
      )}
      {r.atEnd && r.pausedOn.length === 0 && <p className="mt-1 text-[11px] text-muted-foreground">End of the tape.</p>}
    </div>
  );
}

/**
 * The chart itself, kept in its own component so its lifetime is the canvas's
 * lifetime: it mounts once there is something to draw and the engine is torn
 * down when it goes, rather than a chart object outliving the element it was
 * given.
 */
export function Candles({
  tradeId,
  interval,
  candles,
  levels,
  onLevel,
  direction,
  entryMs,
  exitMs,
  loadPage,
  seriesKey,
  height = HEIGHT,
  entryActions,
  visibleUntil,
  events,
  fills,
  drawingsKey,
  drawingsBar = true,
  endAt,
  context,
  contextMarks,
  onContextPick,
  band,
  bandMarkSize = 1,
  overBand,
  labelAll,
  squeeze,
  volume,
  structure,
  profile,
  aiSetup,
  planBox,
  keptBoxes,
  onSetUp,
  coachDrawings,
  position,
  onPick,
  startAt,
  vwap,
  vwapFrom = "day",
  candleStyle = "normal",
  indicatorsMenu,
  onHideIndicator,
  alerts,
  rulesCoin,
  snapRef,
  flow,
}: {
  /** The trade whose candle route pages history. Omit it and pass `loadPage`. */
  tradeId?: number;
  interval: string;
  candles: Candle[];
  levels: Level[];
  onLevel?: (field: LevelField, price: number, done: boolean, tradeId?: number) => void;
  direction?: string;
  /** Where to mark the entry and exit. Omitted, nothing is marked. */
  entryMs?: number | null;
  exitMs?: number | null;
  /** History for a chart that is not a trade's — the terminal's, by symbol. */
  loadPage?: (before: number) => Promise<{ candles?: Candle[] }>;
  /** What "a new set of bars" means when there is no trade id: the symbol. */
  seriesKey?: string;
  height?: number;
  /**
   * Buttons that ride the entry line — "+TP" and "+SL", the way a charting
   * terminal offers them — so a bracket is added where the entry is and
   * dragged from there, rather than typed. Each is offered only until it
   * exists.
   */
  entryActions?: { price: number; hasTp: boolean; hasSl: boolean; onTp: () => void; onSl: () => void } | null;
  /** The replay: only bars up to this instant are drawn, and the view follows the last of them. */
  visibleUntil?: number | null;
  /** The replay's events so far, marked on the bars they fell in. */
  events?: ReplayEvent[];
  /** Adds and takes, marked on their bars outside the replay; several on one bar are one mark with a count. */
  fills?: { kind: "add" | "partial"; time: number; size: number; pct?: number | null }[];
  /** Turns on the drawing tools, with the drawings kept under this key (the symbol). */
  drawingsKey?: string;
  /** Lines and zones behind the trade's own: the coaches' levels. Never dragged, and never part of the vertical range. */
  context?: ContextLevel[];
  /** Coach trades on this market: an arrow at the bar each was opened in. */
  contextMarks?: { at: number; price: number; long: boolean; text: string; color: string; pick?: ContextLevel }[];
  /** A click on one of the context levels (or inside one of its zones). */
  /** A coach's level or mark clicked; with where the click was on the page, for a card beside it. */
  onContextPick?: (l: ContextLevel, at?: { x: number; y: number }) => void;
  /** Draw the trend band: EMAs 13, 25 and 32, coloured by how they are stacked. */
  band?: boolean;
  /** How big the band's flip and pullback marks are drawn: 1 is normal, 0 leaves them out. */
  bandMarkSize?: number;
  /** Another timeframe's band laid over this chart, stepped onto its bars: `ms` is that timeframe's bar length. Bolder than the chart's own. */
  overBand?: { ms: number; points: BandPoint[]; label?: string } | null;
  /** Name every level at the right edge, the far and faint ones too. */
  labelAll?: boolean;
  /** Tint the stretches where the 100, 200 and 300 averages have come together (Haven compression) and mark the way out. */
  squeeze?: boolean;
  /** Volume under the candles, coloured by the candle, where the feed gives it. */
  volume?: boolean;
  /**
   * Structure MAs: the 100, 200 (SMMA 99) and 300, and the 4h 200 from the
   * 4h chart's own points (left out at 4h and above). Omitted, none drawn.
   */
  structure?: { h4: { t: number; v: number }[] | null } | null;
  /** The volume profile of the bars on screen, on the right: grey rows, the value area stronger, an orange POC. */
  profile?: boolean;
  /** The chat's version of the setup: a box beside the trader's drawn position, and the levels it named. */
  aiSetup?: AiSetup | null;
  /** The order ticket's trade (or the trade picked to manage), drawn as a position box just past the last candle. */
  planBox?: { side: "long" | "short"; entry: number; stop: number; target: number | null; from?: number | null; was?: { entry: number; stop: number; target: number | null } | null; open?: { size: number; booked?: number | null; partials?: { price: number; pct: number }[] } | null } | null;
  /** The other trades kept on the chart (their eye on): each its own lighter box. */
  keptBoxes?: { side: "long" | "short"; entry: number; stop: number; target: number | null; from?: number | null; was?: { entry: number; stop: number; target: number | null } | null; open?: { size: number; booked?: number | null; partials?: { price: number; pct: number }[] } | null }[];
  /** The dollar button on a selected long or short: hand the drawn trade to the order ticket. */
  onSetUp?: (p: DrawnPosition) => void;
  /** What a coach drew on his own chart: trendlines, arrows, paths, timed boxes and labels. */
  coachDrawings?: ChartDrawing[];
  /** A trade as a box: entry to target and entry to stop, over the time it ran. Its prices are kept in view. */
  position?: ChartPosition | null;
  /** While given, a click on the chart hands back its time (seconds) and price: a partial profit being placed. */
  onPick?: ((time: number, price: number) => void) | null;
  /** Ms: a new set of bars opens with this instant at the left, not fitted whole. */
  startAt?: number | null;
  /** Ms, with startAt: the view opens closed in on startAt..endAt (a trade from its entry to its exit), a few bars either side. */
  endAt?: number | null;
  /** With drawingsKey: false shows the drawings without the tool column beside the chart. */
  drawingsBar?: boolean;
  /** The session VWAP (UTC day), dotted blue as on his TradingView; below the daily chart only. */
  vwap?: boolean;
  /** Where the VWAP starts again: each UTC day (the default), each week from Monday, or each month. */
  vwapFrom?: VwapFrom;
  /** Candles as they are, Heikin Ashi, or coloured by RSI. */
  candleStyle?: CandleStyle;
  /** The right-click menu's "Hide indicators": whether they are hidden, and the switch. */
  indicatorsMenu?: { hidden: boolean; toggle: () => void };
  /** Right-clicked on an indicator's line: the menu offers to hide that one indicator. */
  onHideIndicator?: (k: ChartIndicator) => void;
  /** Price alerts from the right-click menu: "Add alert" asks what it is for, "Remove alert" on an alert's line. Offered only where this is given. */
  alerts?: { add: (price: number, text: string) => Promise<void>; remove: (price: number) => void };
  /** A Hyperliquid market: a Fib on it can follow the high and alert, from its panel or the right-click menu. */
  rulesCoin?: string;
  /** Filled with a function that takes a picture of the chart and lists what was drawn on it, for the chat. */
  snapRef?: { current: null | (() => { canvas: HTMLCanvasElement | null; drawings: { kind: string; points: { time: number; price: number }[]; text?: string }[]; from: number | null; to: number | null }) };
  /**
   * Market flow in panes under the price: open interest with its change by
   * who opened or closed, and CVD with live liquidations; the liquidation map
   * as faint bands on the price. Omitted, none drawn.
   */
  flow?: { data: FlowData | null; liqs: LiqEvent[]; oi: boolean; cvd: boolean; map: boolean; est?: boolean } | null;
}) {
  const { theme } = useTheme();
  const hostRef = useRef<HTMLDivElement>(null);
  const { toast } = useToast();
  /** How many decimals this instrument is quoted to, so the copy is exact. */
  const copyPrice = (price: number) => {
    const text = price.toFixed(digitsFor(price));
    const said = () =>
      toast({ title: `Copied ${text}`, });
    /*
     * The async clipboard needs a secure context, which a LAN address is not.
     * The old execCommand path still works there, and silently copying
     * nothing would be the worst of the three outcomes.
     */
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(said, () => fallbackCopy(text) && said());
    } else if (fallbackCopy(text)) {
      said();
    }
  };
  /* Read by the autoscale provider, which is installed once and must always
     see the current levels rather than the ones that existed at mount. */
  const levelsRef = useRef(levels);
  levelsRef.current = levels;
  const positionRef = useRef(position);
  positionRef.current = position;
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const startAtRef = useRef(startAt);
  startAtRef.current = startAt;
  const endAtRef = useRef(endAt);
  endAtRef.current = endAt;
  /* Same reason: the pointer handlers are attached to a div that outlives any
     one render, and a stale handler would drag the level the trade had when
     the chart mounted. */
  const onLevelRef = useRef(onLevel);
  onLevelRef.current = onLevel;
  /** Which line is under the pointer, while a drag is in flight. */
  const dragRef = useRef<{
    field: LevelField;
    tradeId?: number;
    line: IPriceLine | null;
    /** Set once the pointer has travelled DRAG_SLOP, so a press-and-release writes nothing. */
    moved: boolean;
    /** Where the press began, to tell a drag from a hand that is not quite still. */
    startY: number;
  } | null>(null);
  /** Whether panning is currently given up in favour of a handle. */
  const armedRef = useRef(false);
  const readoutRef = useRef<HTMLSpanElement>(null);
  /*
   * History fetched by scrolling, kept out of React state on purpose: it is
   * appended to a canvas, nothing renders from it, and putting it in state
   * would re-run every effect in this component on each page.
   */
  const olderRef = useRef<Candle[]>([]);
  const loadingRef = useRef(false);
  /** Binance had nothing before the earliest bar — stop asking. */
  const exhaustedRef = useRef(false);
  const api = useRef<{
    chart: IChartApi;
    series: ISeriesApi<"Candlestick">;
    markers: ISeriesMarkersPluginApi<Time>;
    lines: IPriceLine[];
    contextLines: IPriceLine[];
    /** What each context line asks of the price scale, before the scale is thinned. */
    contextWant?: { price: number; want: boolean; rank: number }[];
    zones: ZoneShade;
    bandLines: ISeriesApi<"Line">[];
    bandFill: BandFill;
    overLines: ISeriesApi<"Line">[];
    overFill: BandFill;
    bandMarks: ISeriesMarkersPluginApi<Time>;
    squeezeTint: ISeriesApi<"Histogram">;
    squeezeMarks: ISeriesMarkersPluginApi<Time>;
    colors: ReturnType<typeof palette>;
    /** Which window is on screen, so a refetch of the same bars doesn't refit. */
    shape: string;
    /** The bars last drawn: where they began and ended, how many, and what else the marks were drawn from. */
    drawn?: { first: number; last: number; n: number; step: number; before: string; rest: unknown[] };
    /** When the indicators over the bars were last redrawn. */
    indAt?: number;
  } | null>(null);
  const indTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const redrawInd = useRef<() => void>(() => {});
  useEffect(() => () => void (indTimer.current && clearTimeout(indTimer.current)), []);
  /* Bumped when the engine is rebuilt, so the drawing pass below knows to run
     again against the new chart rather than against a removed one. */
  const [epoch, setEpoch] = useState(0);
  const drawings = useChartDrawings(api.current, epoch, drawingsKey, () => bars());
  const drawingsRef = useRef(drawings);
  drawingsRef.current = drawings;
  if (snapRef)
    snapRef.current = () => {
      const a = api.current;
      const range = a?.chart.timeScale().getVisibleRange();
      return {
        canvas: a ? a.chart.takeScreenshot() : null,
        drawings: (drawingsRef.current?.drawings() ?? []).map((d: any) => ({
          kind: String(d.kind),
          points: (d.points ?? []).map((p: any) => ({ time: Number(p.time), price: Number(p.price) })),
          ...(typeof d.style?.text === "string" && d.style.text ? { text: d.style.text } : {}),
          ...(d.style?.stopLevel != null ? { stopLevel: Number(d.style.stopLevel) } : {}),
          ...(d.style?.profitLevel != null ? { profitLevel: Number(d.style.profitLevel) } : {}),
        })),
        from: range ? Number(range.from) : null,
        to: range ? Number(range.to) : null,
      };
    };
  /*
   * Where the entry line is, in pixels, for the buttons that sit on it. The
   * engine has no event for "the price scale moved", so this is polled —
   * cheaply, a few times a second, and only while there are buttons to place.
   */
  const [actionY, setActionY] = useState<number | null>(null);
  // +TP and +SL show only while the pointer is near the entry line: the rest of the time they would sit on the chart for nothing.
  const [nearEntry, setNearEntry] = useState(false);
  const nearEntryRef = useRef(false);
  const actionYRef = useRef<number | null>(null);
  actionYRef.current = actionY;
  const markNear = (y: number | null) => {
    const on = y != null && actionYRef.current != null && Math.abs(y - actionYRef.current) < 28;
    if (on === nearEntryRef.current) return;
    nearEntryRef.current = on;
    setNearEntry(on);
  };
  const actionPrice = entryActions?.price ?? null;
  useEffect(() => {
    if (actionPrice == null) {
      setActionY(null);
      return;
    }
    const place = () => {
      const y = api.current?.series.priceToCoordinate(actionPrice);
      const next = y == null ? null : Math.round(Number(y));
      setActionY((was) => (was === next ? was : next));
    };
    place();
    const id = window.setInterval(place, 150);
    return () => window.clearInterval(id);
  }, [actionPrice, epoch]);

  /*
   * A new timeframe is a new set of bars, so the pages scrolled into on the
   * old one are meaningless — and prepending 1m history to 4h candles would
   * draw a chart that is simply wrong. Declared before the drawing effect so
   * it runs first on the commit where both change.
   */
  /** Bumped with every new set of bars, so a page fetched for the old one is dropped. */
  const generationRef = useRef(0);
  useEffect(() => {
    olderRef.current = [];
    exhaustedRef.current = false;
    generationRef.current += 1;
    // A fetch still in flight belongs to the old timeframe; it must not hold
    // the loader shut for the new one either.
    loadingRef.current = false;
  }, [tradeId, seriesKey, interval]);

  /** Everything drawn: pages scrolled into, then the trade's own window — cut at the replay's clock when there is one. */
  const bars = () => {
    const all = olderRef.current.length ? [...olderRef.current, ...candles] : candles;
    return visibleUntil == null ? all : all.filter((k) => k.t <= visibleUntil);
  };

  /** The trend band over everything drawn, or nothing when it is switched off. */
  const bandRef = useRef(band);
  bandRef.current = band;
  const markSizeRef = useRef(bandMarkSize);
  markSizeRef.current = bandMarkSize;
  const drawBand = () => {
    const a = api.current;
    if (!a) return;
    const pts = bandRef.current ? trendBand(bars()) : [];
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    a.bandLines[0].setData(pts.map((p) => ({ time: time(p.t), value: p.e13, color: faded(bandColor(p.dir), p.dir ? 0.9 : 0.5) })));
    a.bandLines[1].setData(pts.map((p) => ({ time: time(p.t), value: p.e25, color: faded(bandColor(p.dir), p.dir ? 0.45 : 0.25) })));
    a.bandLines[2].setData(pts.map((p) => ({ time: time(p.t), value: p.e32, color: faded(bandColor(p.dir), p.dir ? 0.35 : 0.2) })));
    a.bandFill.set(pts.map((p) => ({ time: time(p.t), a: p.e13, b: p.e32, color: faded(bandColor(p.dir), p.dir ? 0.12 : 0.04) })));
    // Its marks: an arrow where the trend flips, a dot where a pullback to the 13 held, a faint dot where it only touched.
    a.bandMarks.setMarkers(
      (bandRef.current && markSizeRef.current > 0 ? bandSignals(bars()) : []).map((m) => ({
        time: time(m.t),
        position: m.dir === 1 ? "belowBar" : "aboveBar",
        shape: m.kind === "flip" ? (m.dir === 1 ? "arrowUp" : "arrowDown") : "circle",
        color: faded(bandColor(m.dir), m.kind === "touch" ? 0.35 : 1),
        size: (m.kind === "flip" ? 1 : 0.5) * markSizeRef.current,
      })),
    );
  };

  /** Another timeframe's band over this chart: each bar takes that timeframe's last finished bar, the forming one for the newest bars. */
  const labelAllRef = useRef(labelAll);
  labelAllRef.current = labelAll;
  const overRef = useRef(overBand);
  overRef.current = overBand;
  // The owner's line styles; the band's colours are read by bandColor, so they are set before anything draws.
  const looks = useLineLooks();
  const looksRef = useRef<LineLooks>(looks);
  looksRef.current = looks;
  BAND.up = looks.bandUp.color;
  BAND.down = looks.bandDown.color;
  BAND.chop = looks.bandChop.color;
  const drawOver = () => {
    const a = api.current;
    if (!a) return;
    const want = overRef.current;
    const drawn = want?.points.length ? bars() : [];
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    const step = (pick: (p: BandPoint) => number) => (want ? stepOnto(drawn, barMsOf(interval), want.points.map((p) => ({ t: p.t, v: pick(p) })), want.ms) : []);
    const e13 = step((p) => p.e13);
    const e25 = step((p) => p.e25);
    const e32 = step((p) => p.e32);
    const pts = drawn
      .map((k, i) => ({ t: k.t, e13: e13[i], e25: e25[i], e32: e32[i] }))
      .filter((p) => Number.isFinite(p.e13))
      .map((p) => ({ ...p, dir: (p.e13 > p.e25 && p.e25 > p.e32 ? 1 : p.e13 < p.e25 && p.e25 < p.e32 ? -1 : 0) as 1 | -1 | 0 }));
    // Named on the price scale with its timeframe, so it is never read as this chart's own band.
    const label = want?.label ?? "";
    a.overLines[0].applyOptions({ title: label, lastValueVisible: !!label && pts.length > 0 });
    a.overLines[2].applyOptions({ title: label ? `${label} 32` : "", lastValueVisible: !!label && pts.length > 0 });
    a.overLines[0].setData(pts.map((p) => ({ time: time(p.t), value: p.e13, color: bandColor(p.dir) })));
    a.overLines[1].setData(pts.map((p) => ({ time: time(p.t), value: p.e25, color: faded(bandColor(p.dir), 0.6) })));
    a.overLines[2].setData(pts.map((p) => ({ time: time(p.t), value: p.e32, color: faded(bandColor(p.dir), 0.6) })));
    a.overFill.set(pts.map((p) => ({ time: time(p.t), a: p.e13, b: p.e32, color: faded(bandColor(p.dir), p.dir ? 0.2 : 0.08) })));
  };

  /** The compression tint and its marks: an arrow on the way out, a faint dot where a break came straight back. */
  const squeezeRef = useRef(squeeze);
  squeezeRef.current = squeeze;
  const drawSqueeze = () => {
    const a = api.current;
    if (!a) return;
    const c = squeezeRef.current ? compression(bars()) : { times: [], marks: [] };
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    a.squeezeTint.setData(c.times.map((t) => ({ time: time(t), value: 1 })));
    a.squeezeMarks.setMarkers(
      c.marks.map((m) => ({
        time: time(m.t),
        position: m.dir === 1 ? "belowBar" : "aboveBar",
        shape: m.kind === "exit" ? (m.dir === 1 ? "arrowUp" : "arrowDown") : "circle",
        color: faded(SQUEEZE, m.kind === "exit" ? 1 : 0.5),
        size: m.kind === "exit" ? 1 : 0.5,
      })),
    );
  };

  /**
   * Scrolled off the left edge — go and get the bars that were never asked for.
   *
   * The chart opens on the trade, which is right, but a chart that cannot be
   * scrolled back is a screenshot. Rather than loading every bar Binance holds
   * up front for a view nobody may look at, history arrives a page at a time,
   * and the visible range is shifted by exactly the number of bars prepended
   * so the candles under the cursor stay under the cursor.
   */
  async function loadOlder() {
    const a = api.current;
    if (!a || loadingRef.current || exhaustedRef.current) return;
    const drawn = bars();
    if (drawn.length === 0) return;
    loadingRef.current = true;
    const generation = generationRef.current;
    try {
      const page = loadPage
        ? await loadPage(drawn[0].t - 1)
        : await fetchCandlePage(tradeId ?? 0, interval, drawn[0].t - 1);
      // The timeframe (or the trade) changed while this was in flight:
      // prepending it would draw the old bars over the new series.
      if (generation !== generationRef.current) return;
      const older = (page.candles ?? []).filter((k) => k.t < drawn[0].t);
      if (older.length === 0) {
        exhaustedRef.current = true;
        return;
      }
      olderRef.current = [...older, ...olderRef.current];
      const ts = a.chart.timeScale();
      const was = ts.getVisibleLogicalRange();
      a.series.setData(styleCandles(bars(), candleStyle));
      drawBand();
      drawSqueeze();
      drawOver();
      drawVolume();
      drawStructure();
      drawVwap();
      drawFlow();
      if (was) ts.setVisibleLogicalRange({ from: was.from + older.length, to: was.to + older.length });
    } catch {
      // A failed page is a page you can ask for again by scrolling; there is
      // nothing to say and nothing to undo.
    } finally {
      if (generation === generationRef.current) loadingRef.current = false;
    }
  }

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const colors = palette(host);
    const chart = createChart(host, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: colors.bg },
        textColor: colors.text,
        fontSize: 10,
      },
      // A plain background: the levels are the lines that matter.
      grid: { vertLines: { visible: false }, horzLines: { visible: false } },
      rightPriceScale: { borderColor: colors.grid, scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { borderColor: colors.grid, timeVisible: true, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
      // The glide and the wheel zoom are our own (chart-glide), shorter and smoother than the chart's.
      kineticScroll: { mouse: false, touch: false },
      handleScale: GLIDE_SCALE,
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: colors.up,
      downColor: colors.down,
      borderUpColor: colors.up,
      borderDownColor: colors.down,
      wickUpColor: colors.up,
      wickDownColor: colors.down,
      // The series' own last-price line would land a second unlabelled line
      // among the four that mean something. The axis value stays.
      priceLineVisible: false,
      /*
       * The levels are part of the vertical range, not decoration on top of
       * it. A target that was never reached must still be on the chart, or it
       * quietly answers "how far away was it" with "off the top" — which is
       * the version of the trade where you left nothing on the table.
       */
      autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => {
        const info = base();
        const prices = levelsRef.current.map((l) => l.price);
        const box = positionRef.current;
        if (box) for (const v of [box.entry, box.stop, box.target]) if (typeof v === "number" && Number.isFinite(v)) prices.push(v);
        if (!info?.priceRange || prices.length === 0) return info;
        /* "Auto" fits the candles in view, as TradingView does: a level counts only when it is within one height
           of them, so a far stop or target cannot squash the bars into a line while the chart is scrolled. */
        const { minValue: lo, maxValue: hi } = info.priceRange;
        const reach = Math.max(hi - lo, Math.abs(hi) * 0.002);
        const near = prices.filter((v) => v >= lo - reach && v <= hi + reach);
        if (near.length === 0) return info;
        return {
          ...info,
          priceRange: {
            minValue: Math.min(lo, ...near),
            maxValue: Math.max(hi, ...near),
          },
        };
      },
    });
    const offGlide = attachGlide(chart, host, series);

    /* The OHLC readout is written straight into the DOM rather than held in
       state: it changes on every pixel of mouse movement, and re-rendering the
       whole card that often to update four numbers is a lot of work to make a
       chart feel worse. */
    chart.subscribeCrosshairMove((param) => {
      const el = readoutRef.current;
      if (!el) return;
      const bar = param.seriesData.get(series) as CandlestickData | undefined;
      el.textContent = bar
        ? `O ${num(bar.open)}  H ${num(bar.high)}  L ${num(bar.low)}  C ${num(bar.close)}`
        : "";
    });

    const zones = new ZoneShade();
    series.attachPrimitive(zones as any);
    const bandFill = new BandFill();
    series.attachPrimitive(bandFill as any);
    // The 13 leads and is drawn plainly, the 25 dotted, the 32 faint: the fill between them is the band.
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null } as const;
    const bandLines = [
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 1 }),
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 1, lineStyle: LineStyle.Dotted }),
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 1 }),
    ];
    const overFill = new BandFill();
    series.attachPrimitive(overFill as any);
    // Another timeframe's band: dashed, so it stands apart from this chart's own solid band.
    const overLines = [
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 2, lineStyle: LineStyle.Dashed }),
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 1, lineStyle: LineStyle.Dotted }),
      chart.addSeries(LineSeries, { ...quiet, lineWidth: 2, lineStyle: LineStyle.Dashed }),
    ];
    // Compression is a tint over the full height of its bars: a histogram on a scale of its own, never read as a price.
    const squeezeTint = chart.addSeries(HistogramSeries, { priceScaleId: "squeeze", priceLineVisible: false, lastValueVisible: false, color: faded(SQUEEZE, 0.07), priceFormat: { type: "volume" } });
    chart.priceScale("squeeze").applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
    api.current = {
      chart,
      series,
      markers: createSeriesMarkers(series, []),
      lines: [],
      contextLines: [],
      zones,
      bandLines,
      bandFill,
      overLines,
      overFill,
      bandMarks: createSeriesMarkers(series, []),
      squeezeTint,
      squeezeMarks: createSeriesMarkers(series, []),
      colors,
      shape: "",
    };
    armedRef.current = false;
    setEpoch((n) => n + 1);
    return () => {
      offGlide();
      chart.remove();
      api.current = null;
    };
  }, [theme]);

  /*
   * Volume: its own histogram in the bottom fifth of the pane, on a scale of
   * its own so it never moves the price axis. Bars without a volume (the
   * delayed futures source keeps none) draw nothing.
   */
  const volRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const volSig = useRef("");
  const volOf = useRef<unknown>(null);
  const volumeRef = useRef(volume);
  volumeRef.current = volume;
  const drawVolume = () => {
    const s = volRef.current;
    const a = api.current;
    if (!s || !a) return;
    const rows = volumeRef.current ? bars().filter((k) => k.v != null && Number.isFinite(k.v)) : [];
    const point = (k: Candle) => ({ time: (k.t / 1000) as UTCTimestamp, value: k.v!, color: faded(k.c >= k.o ? a.colors.up : a.colors.down, 0.35) });
    // A tick changes the last bar alone: only that bar is redrawn, the rest stay as they are.
    const sig = `${rows.length}|${rows[0]?.t}|${rows[rows.length - 1]?.t}`;
    if (rows.length && sig === volSig.current && volOf.current === s) return s.update(point(rows[rows.length - 1]));
    volSig.current = sig;
    volOf.current = s;
    s.setData(rows.map(point));
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const s = a.chart.addSeries(HistogramSeries, { priceScaleId: "vol", priceFormat: { type: "volume" }, priceLineVisible: false, lastValueVisible: false });
    a.chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    volRef.current = s;
    drawVolume();
    return () => {
      volRef.current = null;
      try {
        a.chart.removeSeries(s);
      } catch {
        /* the chart itself is already gone */
      }
    };
  }, [epoch]);
  useEffect(() => {
    drawVolume();
  }, [volume, candles, visibleUntil, epoch]);

  /*
   * Structure MAs, as on the owner's TradingView ("Always" mode): the 100
   * solid, the 200 dashed, the 300 dotted, the 4h 200 brighter and thicker,
   * all at a little over half strength. No ↗ ↘ marks: the owner wants the lines only.
   */
  const structRef = useRef(structure);
  structRef.current = structure;
  const structSeries = useRef<{ lines: ISeriesApi<"Line">[] } | null>(null);
  const structPoints = useRef<Map<number, StructurePoint>>(new Map());
  const structSig = useRef("");
  const structOf = useRef<unknown>(null);
  const drawStructure = () => {
    const s = structSeries.current;
    if (!s) return;
    const want = structRef.current;
    const drawn = want ? bars() : [];
    const barMs = barMsOf(interval);
    const h4 = want?.h4 && barMs < 4 * 3600_000 ? stepOnto(drawn, barMs, want.h4) : null;
    const points = want ? structureMAs(drawn, h4) : [];
    structPoints.current = new Map(points.map((p) => [p.t / 1000, p]));
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    const keys = ["ma100", "ma200", "ma300", "h4"] as const;
    // A tick moves the last point alone; the lines are set whole only when the bars or the 4h values change.
    const lastP = points[points.length - 1];
    const sig = `${points.length}|${points[0]?.t}|${lastP?.t}|${barMs}|${h4 ? h4[h4.length - 1] : ""}|${h4 ? h4[0] : ""}`;
    if (lastP && sig === structSig.current && structOf.current === s) {
      keys.forEach((k, i) => Number.isFinite(lastP[k]) && s.lines[i].update({ time: time(lastP.t), value: lastP[k] }));
      return;
    }
    structSig.current = sig;
    structOf.current = s;
    keys.forEach((k, i) => s.lines[i].setData(points.filter((p) => Number.isFinite(p[k])).map((p) => ({ time: time(p.t), value: p[k] }))));
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null } as const;
    const lines = [
      // Each says which it is at the right edge, on the price scale, as on TradingView.
      a.chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, title: "MA100", ...lineOpts(looksRef.current.ma100) }),
      a.chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, title: "MA200", ...lineOpts(looksRef.current.ma200) }),
      a.chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, title: "MA300", ...lineOpts(looksRef.current.ma300) }),
      a.chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, title: "4h 200", ...lineOpts(looksRef.current.h4) }),
    ];
    structSeries.current = { lines };
    drawStructure();
    return () => {
      structSeries.current = null;
      for (const l of lines)
        try {
          a.chart.removeSeries(l);
        } catch {
          /* the chart itself is already gone */
        }
    };
  }, [epoch]);
  useEffect(() => {
    drawStructure();
  }, [structure, candles, visibleUntil, epoch, interval]);

  /*
   * The chat's version of the setup, beside the trader's own position box (the last one drawn), and the levels
   * it named as dashed lines across the chart.
   */
  const aiShade = useRef<AiSetupShade | null>(null);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new AiSetupShade();
    a.series.attachPrimitive(shade as any);
    aiShade.current = shade;
    return () => {
      aiShade.current = null;
      try {
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart went first */
      }
    };
  }, [epoch]);
  useEffect(() => {
    const a = api.current;
    const shade = aiShade.current;
    if (!a || !shade) return;
    // A bar's number for a time in seconds; past the last bar, counted on at the bar spacing.
    const logicalOf = (sec: number) => {
      const all = bars();
      const ms = sec * 1000;
      if (!all.length) return 0;
      const step = all.length > 1 ? all[all.length - 1].t - all[all.length - 2].t : 60_000;
      if (ms >= all[all.length - 1].t) return all.length - 1 + (ms - all[all.length - 1].t) / step;
      let lo = 0;
      let hi = all.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (all[mid].t >= ms) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    const place = () => {
      const mine = (drawingsRef.current?.drawings() ?? []).map((d: any) => positionOf({ kind: String(d.kind), points: (d.points ?? []).map((p: any) => ({ time: Number(p.time), price: Number(p.price) })), style: d.style })).filter(Boolean).at(-1);
      return mine ? { from: logicalOf(Math.min(mine.from, mine.to)), to: logicalOf(Math.max(mine.from, mine.to)) } : null;
    };
    shade.set(aiSetup ?? null, place, () => bars().length - 1);
    const lines = (aiSetup?.levels ?? []).map((l) =>
      a.series.createPriceLine({ price: l.price, title: `AI ${l.label}`, color: "rgba(242,243,245,0.7)", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true }),
    );
    const off = drawingsRef.current?.on("change", () => shade.update());
    return () => {
      off?.();
      for (const l of lines) a.series.removePriceLine(l);
    };
  }, [aiSetup, epoch, drawings]);

  /*
   * The trades as his position tool draws them, side by side past the last candle: the one in focus (the ticket's,
   * or the trade under the mouse or opened) full, the others kept on the chart dimmer.
   */
  const boxShade = useRef<TradeBoxShade | null>(null);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new TradeBoxShade();
    a.series.attachPrimitive(shade as any);
    boxShade.current = shade;
    return () => {
      boxShade.current = null;
      try {
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart went first */
      }
    };
  }, [epoch]);
  const boxSig = [planBox, ...(keptBoxes ?? [])].map((b) => (b ? `${b.side}|${b.entry}|${b.stop}|${b.target}|${b.from ?? ""}|${JSON.stringify(b.was ?? null)}|${b.open?.size ?? ""}|${b.open?.booked ?? ""}|${JSON.stringify(b.open?.partials ?? [])}` : "")).join(",");
  useEffect(() => {
    const list = bars();
    const price = list.length ? list[list.length - 1].c : null;
    // Side by side past the last candle: the entry nearest the price next to the candles.
    const every: TradeBox[] = [...(keptBoxes ?? []).map((b) => ({ ...b, dim: true })), ...(planBox ? [{ ...planBox, dim: false }] : [])];
    // A position on is drawn across the pane, not as a box: only the waiting ones take a place in the row.
    const waiting = every
      .filter((b) => !b.open)
      .sort((x, y) => (price == null ? 0 : Math.abs(x.entry - price) - Math.abs(y.entry - price)))
      .map((b, col) => ({ ...b, col }));
    const all = [...every.filter((b) => b.open), ...waiting];
    // Room past the last candle: an open position's tags (about 210px, whatever the zoom), then the row of waiting boxes.
    const ts = api.current?.chart.timeScale();
    const openRoom = ts && every.some((b) => b.open) ? Math.ceil(210 / Math.max(1, ts.options().barSpacing)) : 0;
    boxShade.current?.set(
      all,
      () => bars().length - 1,
      () => {
        const l = bars();
        return l.length ? l[l.length - 1].c : null;
      },
      openRoom,
    );
    const room = openRoom + rowBars(waiting.length);
    if (ts && ts.options().rightOffset < room) ts.applyOptions({ rightOffset: room });
  }, [boxSig, epoch, candles.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /*
   * The visible range's volume profile, worked out again whenever the view
   * moves (at most once a frame), drawn on the right quarter of the pane.
   */
  const profileRef = useRef(profile);
  profileRef.current = profile;
  const vp = useRef<VolumeProfileShade | null>(null);
  const drawProfile = () => {
    const a = api.current;
    const shade = vp.current;
    if (!a || !shade) return;
    if (!profileRef.current) return shade.set(null);
    const range = a.chart.timeScale().getVisibleLogicalRange();
    const all = bars();
    if (!range || !all.length) return shade.set(null);
    const from = Math.max(0, Math.ceil(range.from));
    const to = Math.min(all.length - 1, Math.floor(range.to));
    shade.set(to > from ? volumeProfile(all.slice(from, to + 1), 160, 0.7) : null);
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new VolumeProfileShade();
    a.series.attachPrimitive(shade as any);
    vp.current = shade;
    let raf = 0;
    const onRange = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(drawProfile);
    };
    a.chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
    drawProfile();
    return () => {
      cancelAnimationFrame(raf);
      vp.current = null;
      try {
        a.chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
  }, [epoch]);
  useEffect(() => {
    drawProfile();
  }, [profile, candles, visibleUntil, epoch]);

  /* The coaches' own drawings, over the candles. Redrawn when they change or a bar is added, not on every tick. */
  const coachDrawKey = JSON.stringify(coachDrawings ?? null);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new DrawingShade();
    a.series.attachPrimitive(shade as any);
    shade.set(coachDrawings ?? [], bars().map((k) => Math.floor(k.t / 1000)), barMsOf(interval) / 1000);
    return () => {
      try {
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coachDrawKey, epoch, interval, candles.length, candles[0]?.t, visibleUntil]);

  /* The trade's box, behind the candles. Redrawn when it changes or a bar is added. */
  const positionKey = JSON.stringify(position ?? null);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new PositionShade();
    a.series.attachPrimitive(shade as any);
    shade.set(position ?? null, bars().map((k) => Math.floor(k.t / 1000)), barMsOf(interval) / 1000);
    return () => {
      try {
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positionKey, epoch, interval, candles.length, candles[0]?.t, visibleUntil]);

  /* The VWAP: one dotted blue line, starting again at each UTC day, week or month. */
  const vwapOn = useRef(vwap);
  vwapOn.current = vwap;
  const vwapSeries = useRef<ISeriesApi<"Line"> | null>(null);
  const vwapPoints = useRef<Map<number, number>>(new Map());
  const drawVwap = () => {
    const s = vwapSeries.current;
    if (!s) return;
    const drawn = vwapOn.current && barMsOf(interval) <= VWAP_MAX_BAR[vwapFrom] ? bars() : [];
    const v = sessionVwap(drawn, vwapFrom);
    vwapPoints.current = new Map(drawn.map((k, i) => [k.t / 1000, v[i]]));
    s.setData(drawn.map((k, i) => ({ time: (k.t / 1000) as UTCTimestamp, value: v[i] })));
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const s = a.chart.addSeries(LineSeries, { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null, ...lineOpts(looksRef.current.vwap) });
    vwapSeries.current = s;
    drawVwap();
    return () => {
      vwapSeries.current = null;
      try {
        a.chart.removeSeries(s);
      } catch {
        /* the chart itself is already gone */
      }
    };
  }, [epoch]);
  useEffect(() => {
    drawVwap();
  }, [vwap, vwapFrom, candles, visibleUntil, epoch, interval]);

  // A style changed in the settings: the lines take it at once, and the band is drawn again in its colours.
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const l = looksRef.current;
    a.bandLines.forEach((s, i) => s.applyOptions(lineOpts([l.band13, l.band25, l.band32][i], false)));
    structSeries.current?.lines.forEach((s, i) => s.applyOptions(lineOpts([l.ma100, l.ma200, l.ma300, l.h4][i])));
    vwapSeries.current?.applyOptions(lineOpts(l.vwap));
    drawBand();
    drawOver();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [looks, epoch]);

  /*
   * Market flow. Open interest gets a pane of its own: the line, and under it
   * each bar's change coloured by who moved it (opened: full colour of the
   * aggressive side, closed: the same faded). CVD and live liquidations share
   * the next pane, liquidated longs down, shorts up. The liquidation map is
   * a faint purple heat on the price pane: where the largest Hyperliquid
   * accounts would be liquidated, darker where more sits.
   */
  const flowRef = useRef(flow);
  flowRef.current = flow;
  const oiOn = !!flow?.oi;
  const cvdOn = !!flow?.cvd;
  const flowSeries = useRef<{ oiLine?: ISeriesApi<"Line">; oiDelta?: ISeriesApi<"Histogram">; fund?: ISeriesApi<"Line">; cvdLine?: ISeriesApi<"Line">; liqL?: ISeriesApi<"Histogram">; liqS?: ISeriesApi<"Histogram"> } | null>(null);
  const liqShade = useRef<ZoneShade | null>(null);
  /** Who moved open interest in each bar, for the tag under the mouse. */
  const oiStates = useRef<Map<number, OiState>>(new Map());
  const heatShades = useRef<{ est: HeatShade; real: HeatShade } | null>(null);
  const heatDrawn = useRef<{ key: string; data: unknown }>({ key: "", data: null });
  const flowDrawn = useRef<{ series: unknown; shape: string; data: unknown; liqs: unknown; cvdBefore: number }>({ series: null, shape: "", data: null, liqs: null, cvdBefore: NaN });
  const drawFlow = () => {
    const a = api.current;
    const f = flowRef.current;
    const time = (t: number) => (t / 1000) as UTCTimestamp;
    const heatKey = `${bars().length}|${bars()[0]?.t}|${bars()[bars().length - 1]?.t}|${interval}|${f?.map}|${f?.est}`;
    if (a && heatShades.current && (heatDrawn.current.key !== heatKey || heatDrawn.current.data !== f?.data)) {
      heatDrawn.current = { key: heatKey, data: f?.data };
      const drawnBars = bars();
      const ms = barMsOf(interval);
      const step = heatStep(drawnBars);
      const times = drawnBars.map((k) => k.t);
      // A time as the bar it falls in: the latest bar starting at or before it (before the first: the first).
      const snap = (t: number): Time | null => {
        if (!times.length) return null;
        let lo = 0;
        let hi = times.length - 1;
        if (t <= times[0]) return (times[0] / 1000) as UTCTimestamp;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (times[mid] <= t) lo = mid;
          else hi = mid - 1;
        }
        return (times[lo] / 1000) as UTCTimestamp;
      };
      const paint = (h: Heat, maxA: number) =>
        heatRects(h)
          // The thin spread of small amounts is noise that hides the candles: only clusters of a third of the strongest and up, rising steeply.
          .filter((r) => r.level >= 4)
          .map((r) => ({ t0: snap(r.t0)!, t1: r.t1 == null || r.t1 > times[times.length - 1] ? null : snap(r.t1), lo: r.bin * h.step, hi: (r.bin + 1) * h.step, a: Math.pow(r.level / 10, 2) * maxA }))
          .filter((r) => r.t0 != null);
      const est = f?.est && f.data?.oi.length ? modelLiqHeat(drawnBars, ms, f.data.oi, step) : null;
      const hist = f?.map ? f.data?.liqHistory ?? [] : [];
      const real = hist.length ? hlLiqHeat(hist, step, times[0] ?? -Infinity) : null;
      heatShades.current.est.set(est ? paint(est, 0.45) : [], "179,157,219");
      heatShades.current.real.set(real ? paint(real, 0.35) : [], "226,229,236");
    }
    if (a && liqShade.current) {
      // The latest read as bands, only until there is a kept history to draw as heat.
      const lv = f?.map && !f.data?.liqHistory?.length ? f.data?.liqLevels ?? [] : [];
      const max = Math.max(0, ...lv.map((l) => l.usd));
      liqShade.current.set(max > 0 ? lv.map((l) => ({ lo: l.price * 0.995, hi: l.price * 1.005, color: `rgba(179,157,219,${(0.02 + 0.13 * (l.usd / max)).toFixed(3)})`, from: null })) : []);
    }
    const s = flowSeries.current;
    if (!a || !s || !f) return;
    const drawn = bars();
    const barMs = barMsOf(interval);
    // The live tape changes the last bar several times a second: the same bars are not worked out and set again,
    // only the forming bar's CVD moves; open interest and liquidations are redrawn when they themselves change.
    const shape = `${drawn.length}|${drawn[0]?.t}|${drawn[drawn.length - 1]?.t}|${barMs}`;
    const was = flowDrawn.current;
    const sameSeries = was.series === s;
    if (s.oiLine && s.oiDelta && !(sameSeries && was.shape === shape && was.data === f.data)) {
      const ob = f.data ? oiOnBars(drawn, barMs, f.data.oi) : [];
      const col = (st: OiState) => (st === "longs-open" ? a.colors.up : st === "shorts-open" ? a.colors.down : st === "shorts-close" ? faded(a.colors.up, 0.35) : st === "longs-close" ? faded(a.colors.down, 0.35) : "rgba(0,0,0,0)");
      oiStates.current = new Map(ob.map((b) => [b.t / 1000, b.state]));
      s.oiLine.setData(ob.map((b) => ({ time: time(b.t), value: b.usd })));
      s.oiDelta.setData(ob.map((b) => ({ time: time(b.t), value: b.change, color: col(b.state) })));
      // Funding, yearly, on the same bars: grey while ordinary, the side's colour once it is crowded.
      if (s.fund) {
        const fb = f.data ? fundingOnBars(drawn, barMs, f.data.funding, f.data.fundingEveryMs) : [];
        s.fund.setData(fb.map((b) => ({ time: time(b.t), value: b.yearly * 100, color: b.yearly >= FUNDING_CROWDED ? a.colors.up : b.yearly <= -FUNDING_CROWDED ? a.colors.down : "#4F535E" })));
      }
    }
    if (s.cvdLine) {
      const last = drawn[drawn.length - 1];
      if (sameSeries && was.shape === shape && last && Number.isFinite(was.cvdBefore)) {
        const own = barDelta([last])[0];
        const d = Number.isFinite(own) ? own : 0;
        s.cvdLine.update({ time: time(last.t), value: was.cvdBefore + d });
      } else {
        const c = cvd(drawn);
        s.cvdLine.setData(drawn.map((k, i) => ({ time: time(k.t), value: c[i] })).filter((p) => Number.isFinite(p.value)));
        // The sum before the forming bar, so a tick only adds that bar's own delta.
        was.cvdBefore = drawn.length >= 2 ? c[drawn.length - 2] : NaN;
        if (drawn.length >= 2 && !Number.isFinite(was.cvdBefore) && Number.isFinite(c[drawn.length - 1])) was.cvdBefore = 0;
      }
    }
    if (s.liqL && s.liqS && !(sameSeries && was.shape === shape && was.liqs === f.liqs)) {
      // Only bars the chart has: a liquidation in a bar not drawn yet waits for that bar.
      const have = new Set(drawn.map((k) => k.t));
      const lb = liqOnBars(drawn, barMs, f.liqs).filter((b) => have.has(b.t));
      s.liqL.setData(lb.filter((b) => b.longs > 0).map((b) => ({ time: time(b.t), value: -b.longs, color: faded(a.colors.down, 0.85) })));
      s.liqS.setData(lb.filter((b) => b.shorts > 0).map((b) => ({ time: time(b.t), value: b.shorts, color: faded(a.colors.up, 0.85) })));
    }
    was.series = s;
    was.shape = shape;
    was.data = f.data;
    was.liqs = f.liqs;
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const shade = new ZoneShade();
    a.series.attachPrimitive(shade as any);
    liqShade.current = shade;
    const est = new HeatShade();
    const real = new HeatShade();
    a.series.attachPrimitive(est as any);
    a.series.attachPrimitive(real as any);
    heatShades.current = { est, real };
    heatDrawn.current = { key: "", data: null };
    drawFlow();
    return () => {
      liqShade.current = null;
      heatShades.current = null;
      try {
        a.series.detachPrimitive(est as any);
        a.series.detachPrimitive(real as any);
        a.series.detachPrimitive(shade as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
  }, [epoch]);

  /*
   * An open position over everything else: attached after every other drawing, so no level, zone or coach box
   * lies on it.
   */
  useEffect(() => {
    const a = api.current;
    const shade = boxShade.current;
    if (!a || !shade) return;
    a.series.attachPrimitive(shade.top as any);
    return () => {
      try {
        a.series.detachPrimitive(shade.top as any);
      } catch {
        /* the chart went first */
      }
    };
  }, [epoch]);
  useEffect(() => {
    const a = api.current;
    if (!a || (!oiOn && !cvdOn)) return;
    const usd = (x: number) => {
      const v = Math.abs(x);
      const t = v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(0)}K` : v.toFixed(0);
      return `${x < 0 ? "-" : ""}${t}`;
    };
    const quiet = { priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false } as const;
    const fmt = { type: "custom" as const, formatter: usd, minMove: 0.01 };
    const made: NonNullable<typeof flowSeries.current> = {};
    let pane = 1;
    if (oiOn) {
      made.oiLine = a.chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, title: "OI", color: "#A9ADB8", lineWidth: 1, priceFormat: fmt }, pane);
      made.oiDelta = a.chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: "oid", priceFormat: fmt }, pane);
      a.chart.priceScale("right", pane).applyOptions({ scaleMargins: { top: 0.08, bottom: 0.45 } });
      a.chart.priceScale("oid", pane).applyOptions({ scaleMargins: { top: 0.6, bottom: 0 }, visible: false });
      // Funding as a yearly %, a dotted step line over the OI line on its own hidden scale; its value shows in the axis tag.
      made.fund = a.chart.addSeries(
        LineSeries,
        { ...quiet, lastValueVisible: true, title: "Fund %/y", color: "#4F535E", lineWidth: 1, lineStyle: 1, lineType: 1, priceScaleId: "fund", priceFormat: { type: "custom" as const, formatter: (x: number) => `${x >= 0 ? "+" : ""}${x.toFixed(1)}`, minMove: 0.1 } },
        pane,
      );
      a.chart.priceScale("fund", pane).applyOptions({ scaleMargins: { top: 0.08, bottom: 0.45 }, visible: false });
      pane++;
    }
    if (cvdOn) {
      made.cvdLine = a.chart.addSeries(LineSeries, { ...quiet, lastValueVisible: true, title: "CVD", color: "#B39DDB", lineWidth: 1, priceFormat: fmt }, pane);
      made.liqL = a.chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: "liq", priceFormat: fmt }, pane);
      made.liqS = a.chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: "liq", priceFormat: fmt }, pane);
      a.chart.priceScale("right", pane).applyOptions({ scaleMargins: { top: 0.08, bottom: 0.08 } });
      a.chart.priceScale("liq", pane).applyOptions({ scaleMargins: { top: 0.55, bottom: 0.05 }, visible: false });
    }
    // The price keeps the room it had; each flow pane gets about 110 px of the taller chart.
    const ps = a.chart.panes();
    ps.forEach((p, i) => p.setStretchFactor(i === 0 ? 500 : 110));
    flowSeries.current = made;
    drawFlow();
    return () => {
      flowSeries.current = null;
      for (const x of Object.values(made))
        try {
          a.chart.removeSeries(x as ISeriesApi<"Line">);
        } catch {
          /* the chart itself is already gone */
        }
    };
  }, [epoch, oiOn, cvdOn]);
  useEffect(() => {
    drawFlow();
  }, [flow, candles, visibleUntil, epoch, interval]);

  /*
   * Hover a line for what it is: the nearest indicator line or level within a
   * few pixels of the cursor gets a small tag beside it with its name, price
   * and distance from the last price. Written straight into the DOM, as the
   * OHLC readout is, so moving the mouse re-renders nothing.
   */
  const hoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const onMove = (param: { point?: { x: number; y: number }; time?: Time; paneIndex?: number; seriesData?: Map<unknown, unknown> }) => {
      const el = hoverRef.current;
      if (!el) return;
      const hide = () => {
        el.style.display = "none";
      };
      if (!param.point || drawingsRef.current?.tool()) return hide();
      const y = param.point.y;
      const pane = param.paneIndex ?? 0;
      // Every line drawn as a series, by name: the one under the mouse is read from the chart at that bar.
      const big = (x: number) => {
        const v = Math.abs(x);
        return `${x < 0 ? "-" : ""}${v >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(2)}`;
      };
      const tfOf = (ms: number) => (ms >= 604_800_000 ? "1W" : ms >= 86_400_000 ? "1D" : ms >= 3_600_000 ? `${ms / 3_600_000}h` : `${ms / 60_000}m`);
      type Named = { s: ISeriesApi<any>; name: string; bar?: boolean; flow?: boolean };
      const named: Named[] = [];
      if (bandRef.current) ["EMA 13", "EMA 25", "EMA 32"].forEach((name, i) => named.push({ s: a.bandLines[i], name }));
      if (overRef.current) ["EMA 13", "EMA 25", "EMA 32"].forEach((name, i) => named.push({ s: a.overLines[i], name: `${tfOf(overRef.current!.ms)} ${name}` }));
      const fs = flowSeries.current;
      if (fs?.oiLine) named.push({ s: fs.oiLine, name: "Open interest", flow: true });
      if (fs?.cvdLine) named.push({ s: fs.cvdLine, name: "CVD", flow: true });
      if (fs?.oiDelta) named.push({ s: fs.oiDelta, name: "OI change", bar: true, flow: true });
      if (fs?.liqL) named.push({ s: fs.liqL, name: "Longs liquidated", bar: true, flow: true });
      if (fs?.liqS) named.push({ s: fs.liqS, name: "Shorts liquidated", bar: true, flow: true });
      const cands: { name: string; price: number; cy: number | null; text?: string; d?: number }[] = [];
      for (const n of named) {
        let at = 0;
        try {
          at = n.s.getPane().paneIndex();
        } catch {
          continue;
        }
        if (at !== pane) continue;
        const v = (param.seriesData?.get(n.s) as { value?: number } | undefined)?.value;
        if (v == null || !Number.isFinite(v)) continue;
        const cy = n.s.priceToCoordinate(v);
        if (cy == null) continue;
        let name = n.name;
        if (n.s === fs?.oiDelta) {
          const st = param.time != null ? oiStates.current.get(param.time as number) : undefined;
          if (st && st !== "flat") name = st === "longs-open" ? "Longs opening" : st === "shorts-open" ? "Shorts opening" : st === "longs-close" ? "Longs closing" : "Shorts closing";
        }
        const text = n.flow ? `${name}  ${big(n.s === fs?.liqL ? -v : v)}` : undefined;
        if (n.bar) {
          // A bar is under the mouse anywhere between its base and its tip.
          const base = n.s.priceToCoordinate(0);
          if (base == null) continue;
          const inside = y >= Math.min(base, cy) - 2 && y <= Math.max(base, cy) + 2;
          if (inside) cands.push({ name, price: v, cy, text, d: 5 });
        } else cands.push({ name, price: v, cy, text });
      }
      if (pane === 0) {
        const own = (name: string, price: number) => cands.push({ name, price, cy: Number.isFinite(price) ? a.series.priceToCoordinate(price) : null });
        const sp = param.time != null ? structPoints.current.get(param.time as number) : undefined;
        if (sp && structRef.current) {
          own("MA 100", sp.ma100);
          own("200", sp.ma200);
          own("MA 300", sp.ma300);
          own("4h 200", sp.h4);
        }
        const vw = param.time != null && vwapOn.current ? vwapPoints.current.get(param.time as number) : undefined;
        if (vw != null) own("VWAP", vw);
        const prof = profileRef.current ? vp.current?.get() : null;
        if (prof) own("POC", prof.poc);
        for (const l of contextRef.current ?? []) if (l.title) own(l.title, l.price);
      }
      let best: (typeof cands)[number] | null = null;
      let bd = 6;
      for (const c of cands) {
        if (c.cy == null) continue;
        const d = c.d ?? Math.abs(c.cy - y);
        if (d < bd) {
          bd = d;
          best = c;
        }
      }
      if (!best) return hide();
      const all = bars();
      const last = all.length ? all[all.length - 1].c : null;
      const pct = last ? ((best.price / last - 1) * 100).toFixed(2) : null;
      el.textContent = best.text ?? `${best.name}  ${num(best.price)}${pct != null ? `  ${Number(pct) >= 0 ? "+" : ""}${pct}%` : ""}`;
      // The pane's own top, for the panes under the price.
      let top = 0;
      try {
        const ps = a.chart.panes();
        for (let i = 0; i < pane && i < ps.length; i++) top += ps[i].getHeight() + 1;
      } catch {
        /* one pane */
      }
      el.style.display = "block";
      el.style.left = `${param.point.x + 12}px`;
      el.style.top = `${top + (best.d != null ? y : (best.cy ?? y)) - 22}px`;
    };
    a.chart.subscribeCrosshairMove(onMove as any);
    return () => {
      try {
        a.chart.unsubscribeCrosshairMove(onMove as any);
      } catch {
        /* the chart itself is already gone */
      }
    };
  }, [epoch]);

  /*
   * Levels on their own clock, apart from the bars.
   *
   * These used to be redrawn in the same pass as the candles, which was fine
   * while a level only changed when the trade was saved. Dragging one changes
   * it on every pixel of pointer movement, and calling setData over a
   * thousand-bar window that often turns a gesture into a slideshow. The bars
   * have not changed; only five lines have.
   */
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const { series, colors } = a;
    for (const line of a.lines) series.removePriceLine(line);
    /* Levels as price lines: they get an axis label too, so a target sitting
       off the top of the visible range still says what it is and how far away
       it was rather than silently vanishing. */
    a.lines = levels.map((l) =>
      series.createPriceLine({
        price: l.price,
        // One of the trade's own colours by name, or a colour given outright.
        // "stop@0.45": that colour, see-through.
        color: withAlpha((colors as any)[l.color.split("@")[0]] ?? (/^(#|rgb|hsl)/.test(l.color) ? l.color.split("@")[0] : colors.entry), l.color.includes("@") ? Number(l.color.split("@")[1]) : 1),
        lineWidth: 1,
        // A level kept for context rather than one in force — the stop a
        // trade started with, once it has been moved. Dotted and unlabelled
        // on the axis so it never competes with the live one.
        lineStyle: l.faint ? LineStyle.Dotted : l.dashed ? LineStyle.Dashed : LineStyle.Solid,
        lineVisible: !l.hidden,
        axisLabelVisible: !l.faint || !!l.hidden,
        title: l.hidden ? "" : l.label,
      }),
    );
    askThin();
  }, [levels, epoch]);

  /*
   * The coaches' levels, under the trade's own lines. Each is its own line
   * at its exact price; the far ones fade and the faintest lose their label,
   * so a crowded day stays readable around the price. A zone is shaded
   * between its two prices, and both of its edges are drawn.
   */
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const { series } = a;
    for (const line of a.contextLines) series.removePriceLine(line);
    a.contextLines = [];
    a.contextWant = [];
    axisShown.current = new WeakMap();
    const shade: { lo: number; hi: number; color: string }[] = [];
    for (const l of context ?? []) {
      const style = l.dotted ? LineStyle.Dotted : l.dashed ? LineStyle.Dashed : LineStyle.Solid;
      const edges = l.priceHigh != null ? [l.price, l.priceHigh] : [l.price];
      edges.forEach((price, i) => {
        a.contextWant!.push({ price, want: !l.box && (labelAllRef.current || l.fade >= 0.45), rank: 2 - l.fade });
        a.contextLines.push(
          series.createPriceLine({
            price,
            color: faded(l.color, l.fade * (l.box ? 0.5 : 0.85)),
            lineWidth: 1,
            lineStyle: style,
            // The line itself is drawn from where the level was posted (below); this keeps its label on the scale.
            lineVisible: false,
            axisLabelVisible: !l.box && (labelAllRef.current || l.fade >= 0.45),
            title: i || (!labelAllRef.current && l.fade < 0.65) ? "" : l.title,
          }),
        );
      });
    }
    askThin();
  }, [context, labelAll, epoch]);

  /*
   * The levels as lines that start at the bar they were posted in, so a new level reads as new and an old one as
   * old; the first bar to reach one after that marks it tested (a dot, and the line fainter from there). Coach
   * trades get an arrow at the bar they were opened in.
   */
  const contextRef = useRef(context);
  contextRef.current = context;
  const seen = useSeenLevels();
  const glowRef = useRef<{ key: string; prices: number[] }[]>([]);
  const marksRef = useRef(contextMarks);
  marksRef.current = contextMarks;
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const n = candles.length;
    const time = (i: number) => (candles[i].t / 1000) as UTCTimestamp;
    // The first bar at or after a moment; null before the first bar (the left edge), the last bar after the last.
    const barAt = (ms: number | null): number | null => {
      if (ms == null || !n || ms <= candles[0].t) return null;
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (candles[mid].t >= ms) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    const shade: { lo: number; hi: number; color: string; from: Time | null }[] = [];
    const segs: Seg[] = [];
    const glowing: { key: string; prices: number[] }[] = [];
    // The first visit: what is on the chart now is taken as seen.
    if (!seen.init && context?.length) markSeen(context.filter((l) => l.src && !["atr", "daily", "read"].includes(l.src)).map(levelKey), true);
    for (const l of context ?? []) {
      const posted = l.about?.at ? Date.parse(l.about.at) : l.about?.date ? Date.parse(`${l.about.date}T00:00:00Z`) : NaN;
      const i0 = barAt(Number.isFinite(posted) ? posted : null);
      const from = i0 == null ? null : time(i0);
      const lo = l.priceHigh != null ? Math.min(l.price, l.priceHigh) : l.price;
      const hi = l.priceHigh != null ? Math.max(l.price, l.priceHigh) : l.price;
      // The bar it was posted in does not count as reaching it: the coach drew it with that bar on screen.
      let touch: Time | null = null;
      for (let i = (i0 ?? -1) + 1; i < n; i++) {
        if (candles[i].l <= hi && candles[i].h >= lo) {
          touch = time(i);
          break;
        }
      }
      const dash = l.dotted ? [2, 3] : l.dashed ? [6, 4] : [];
      const color = faded(l.color, l.fade * (l.box ? 0.5 : 0.85));
      const coachLevel = !!l.src && !["atr", "daily", "read"].includes(l.src);
      const glow = coachLevel && seen.init && !seen.keys[levelKey(l)] ? l.color : null;
      if (glow) glowing.push({ key: levelKey(l), prices: l.priceHigh != null ? [l.price, l.priceHigh] : [l.price] });
      (l.priceHigh != null ? [l.price, l.priceHigh] : [l.price]).forEach((price) => segs.push({ price, color, from, touch, dash, glow }));
      if (l.zone && l.priceHigh != null) shade.push({ lo, hi, from, color: faded(l.color, (l.box ? 0.22 : 0.1) * l.fade) });
    }
    const marks = (contextMarks ?? []).flatMap((m) => {
      const i = barAt(m.at);
      // Opened before the bars on screen: its arrow would sit on the wrong candle.
      return i == null ? [] : [{ time: time(i) as Time, price: m.price, color: m.color, up: m.long, text: m.text }];
    });
    a.zones.set(shade, segs, marks);
    glowRef.current = glowing;
    // The last bar's time and range are all a tick can change here.
  }, [context, contextMarks, epoch, candles.length, candles[candles.length - 1]?.h, candles[candles.length - 1]?.l, seen]);
  /* A glowing level loses its glow once the mouse passes within a few pixels of it. */
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const onMove = (param: { point?: { x: number; y: number } }) => {
      const y = param.point?.y;
      if (y == null || !glowRef.current.length) return;
      const hit = glowRef.current.filter((g) => g.prices.some((p) => {
        const py = a.series.priceToCoordinate(p);
        return py != null && Math.abs(py - y) <= 6;
      }));
      if (hit.length) markSeen(hit.map((g) => g.key));
    };
    a.chart.subscribeCrosshairMove(onMove as any);
    return () => {
      try {
        a.chart.unsubscribeCrosshairMove(onMove as any);
      } catch {
        /* the chart went first */
      }
    };
  }, [epoch]);

  // Switched on or off between ticks: drawn at once, not at the next bar.
  useEffect(() => {
    drawBand();
  }, [band, bandMarkSize, epoch]);
  useEffect(() => {
    drawSqueeze();
  }, [squeeze, epoch]);
  useEffect(() => {
    drawOver();
  }, [overBand, epoch]);

  useEffect(() => {
    const a = api.current;
    if (!a || candles.length === 0) return;
    const { series, colors } = a;

    const digits = digitsFor(candles[candles.length - 1].c);
    /*
     * A tick: the same bars with only the last one moved. That one bar is
     * updated in place, and the indicators over it are redrawn at most every
     * second and a half; the marks and the view are left as they are.
     */
    const lastK = candles[candles.length - 1];
    const prevK = candles[candles.length - 2];
    const before = prevK ? `${prevK.t}|${prevK.o}|${prevK.h}|${prevK.l}|${prevK.c}` : "";
    const rest: unknown[] = [a, direction, entryMs, exitMs, epoch, events, fills, seriesKey ?? tradeId, interval, digits, candleStyle];
    const was = a.drawn;
    const step = candles.length > 1 ? candles[1].t - candles[0].t : 0;
    a.drawn = { first: candles[0].t, last: lastK.t, n: candles.length, step, before, rest };
    redrawInd.current = () => {
      if (api.current !== a) return;
      a.indAt = Date.now();
      drawBand();
      drawSqueeze();
      drawOver();
    };
    if (visibleUntil == null && was && was.n === candles.length && was.first === candles[0].t && was.last === lastK.t && was.before === before && was.rest.every((x, i) => x === rest[i])) {
      if (candleStyle === "normal") series.update(toBar(lastK));
      else series.update(styleCandles(bars(), candleStyle).at(-1)!);
      if (Date.now() - (a.indAt ?? 0) > 1500) redrawInd.current();
      else if (!indTimer.current)
        indTimer.current = setTimeout(() => {
          indTimer.current = null;
          redrawInd.current();
        }, 1500);
      return;
    }
    series.applyOptions({
      priceFormat: { type: "price", precision: digits, minMove: 10 ** -digits },
    });
    series.setData(styleCandles(bars(), candleStyle));
    redrawInd.current();

    /* And the two instants, because a level line says at what price and these
       say when — the difference between "the stop was there" and "the stop was
       there for two days before it went". */
    const snap = (ms: number) => {
      let best = candles[0];
      for (const k of candles) {
        if (k.t > ms) break;
        best = k;
      }
      return (best.t / 1000) as UTCTimestamp;
    };
    const long = direction === "long";
    const shownBars = bars();
    let barWidth = Infinity;
    for (let i = 1; i < Math.min(candles.length, 50); i++) {
      const d = candles[i].t - candles[i - 1].t;
      if (d > 0 && d < barWidth) barWidth = d;
    }
    if (!Number.isFinite(barWidth)) barWidth = 60_000;
    const drawnUntil = shownBars.length ? shownBars[shownBars.length - 1].t + barWidth - 1 : -Infinity;
    const marks: SeriesMarker<Time>[] = [];
    if (events) {
      /* The replay: each thing that happened, on the bar it happened in, as
         it happens — a stop moved, a piece off, an add, the exit. */
      const tone = (k: ReplayEvent["kind"]) => (k === "stop" ? colors.stop : k === "target" || k === "partial" ? colors.target : k === "exit" ? colors.exit : k === "plan-hit" ? colors.text : colors.entry);
      const label = (e: ReplayEvent) =>
        e.kind === "entry" ? "in" : e.kind === "exit" ? "out" : e.kind === "stop" ? `SL ${e.stop != null ? num(e.stop) : ""}` : e.kind === "target" ? `TP ${e.targets[0] != null ? num(e.targets[0]) : ""}` : e.kind === "partial" || e.kind === "add" ? "" : "tape";
      for (const e of events) {
        if (e.at > drawnUntil) continue;
        const above = e.kind === "stop" ? !long : e.kind === "entry" ? !long : e.kind === "add" ? !long : long;
        marks.push({
          time: snap(e.at),
          position: above ? "aboveBar" : "belowBar",
          shape: e.kind === "entry" ? (long ? "arrowUp" : "arrowDown") : e.kind === "exit" ? "circle" : e.kind === "partial" || e.kind === "add" ? ((e.kind === "add") === long ? "arrowUp" : "arrowDown") : "square",
          // Fills as on the live chart: a buy green, a sell red.
          color: e.kind === "partial" || e.kind === "add" ? ((e.kind === "add") === long ? "#22c55e" : "#ef4444") : tone(e.kind),
          text: label(e),
          size: e.kind === "plan-hit" ? 0 : 1,
        });
      }
    } else if (entryMs != null && entryMs <= drawnUntil) {
      marks.push({
        time: snap(entryMs),
        position: long ? "belowBar" : "aboveBar",
        shape: long ? "arrowUp" : "arrowDown",
        color: colors.entry,
        text: "in",
      });
      if (exitMs != null && exitMs <= drawnUntil) {
        marks.push({
          time: snap(exitMs),
          position: long ? "aboveBar" : "belowBar",
          shape: "circle",
          color: colors.exit,
          text: "out",
        });
      }
      /*
       * The adds and the takes, on the bars they filled in. One order often
       * fills in many pieces, so a bar's fills of one kind are one mark with
       * a count; takes on the exit's own bar are the exit's pieces, already
       * marked "out".
       */
      const exitBar = exitMs != null ? snap(exitMs) : null;
      const byBar = new Map<string, { time: Time; kind: "add" | "partial"; pct: number | null }>();
      for (const f of fills ?? []) {
        if (f.time > drawnUntil) continue;
        const time = snap(f.time);
        if (f.kind === "partial" && exitBar != null && time === exitBar) continue;
        const key = `${time}:${f.kind}`;
        const had = byBar.get(key);
        const pct = f.pct ?? null;
        if (had) had.pct = had.pct != null && pct != null ? had.pct + pct : null;
        else byBar.set(key, { time, kind: f.kind, pct });
      }
      const pctText = (p: number | null) => (p == null ? "" : p < 1 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`);
      for (const m of Array.from(byBar.values())) {
        // A buy is green and points up, a sell red and points down: a take on a long is a sell, an add a buy.
        const buy = (m.kind === "add") === long;
        marks.push({
          time: m.time,
          position: buy ? "belowBar" : "aboveBar",
          shape: buy ? "arrowUp" : "arrowDown",
          color: buy ? "#22c55e" : "#ef4444",
          text: pctText(m.pct),
        });
      }
      // The engine wants its marks in time order.
      marks.sort((x, y) => (x.time as number) - (y.time as number));
    }
    a.markers.setMarkers(marks);
    // The replay's view follows the newest bar, as a live chart would, with room on the right for its marks.
    if (visibleUntil != null) a.chart.timeScale().scrollToPosition(6, false);

    /*
     * Fit only when the window itself changed — a new trade, a new timeframe.
     * A background refetch returns the same bars in a new array, and fitting
     * on that would yank the view back to the default every few minutes,
     * undoing whatever the trader had just zoomed into.
     */
    // Keyed on where the window begins, not how many bars it holds: a live
    // bar appended every minute must not yank the view back to the default.
    // The server's window slides forward a bar at a time: bars that overlap the ones drawn before are the same
    // window, and only a market, a timeframe or a stretch of time not seen before fits the view again.
    const shape = `${seriesKey ?? tradeId}:${interval}`;
    const slid = !!was && was.step === step && candles[0].t >= was.first && candles[0].t <= was.last && lastK.t >= was.last;
    if (shape !== a.shape || !slid) {
      a.shape = shape;
      // Another market or timeframe: the price scale goes back to automatic, or the new bars could sit off screen.
      a.series.priceScale().setAutoScale(true);
      setFreeScale(null);
      a.chart.timeScale().fitContent();
      // A trade's chart opens on the trade: from a few bars before it began to now.
      const from = startAtRef.current;
      const until = endAtRef.current;
      if (from != null && until !== undefined) {
        // Closed in on the trade, as the Terminal opens: a few bars before the entry to a few after the exit (or
        // now), never fewer than 60 bars wide nor more than 250.
        const n = candles.length;
        const i = Math.max(0, candles.findIndex((k) => k.t >= from));
        const j = until == null ? n - 1 : (() => {
          const at = candles.findIndex((k) => k.t >= until);
          return at < 0 ? n - 1 : at;
        })();
        let hi = until == null ? n + 3 : Math.min(n + 3, j + 20);
        let lo = Math.max(0, i - 20);
        if (hi - lo < 60) lo = Math.max(0, hi - 60);
        if (hi - lo < 60) hi = lo + 60;
        if (hi - lo > 250) lo = hi - 250;
        a.chart.timeScale().setVisibleLogicalRange({ from: lo, to: hi });
      } else if (from != null) {
        const i = candles.findIndex((k) => k.t >= from);
        if (i > 12) a.chart.timeScale().setVisibleLogicalRange({ from: i - 12, to: candles.length + 3 });
      }
    }
  }, [candles, direction, entryMs, exitMs, epoch, visibleUntil, events, fills, candleStyle]);

  const loadOlderRef = useRef(loadOlder);
  loadOlderRef.current = loadOlder;
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const ts = a.chart.timeScale();
    /* Twelve bars of runway before the edge: enough that the page lands
       before you reach the end of the data, not so much that a small nudge
       fetches history nobody wanted. */
    const onRange = (range: { from: number; to: number } | null) => {
      if (range && range.from < 12) void loadOlderRef.current();
    };
    ts.subscribeVisibleLogicalRangeChange(onRange);
    return () => ts.unsubscribeVisibleLogicalRangeChange(onRange);
    // Listened to once for a chart: the loader reads the bars as they stand through its ref.
  }, [epoch, tradeId, seriesKey, interval]);

  /** How close the pointer has to be to a line to mean it. */
  const GRAB_PX = 7;

  /** The y of a pointer event within the canvas, or null if we cannot say. */
  const yOf = (e: { clientY: number }) => {
    const host = hostRef.current;
    return host ? e.clientY - host.getBoundingClientRect().top : null;
  };

  /**
   * The draggable level nearest the pointer, if one is within reach.
   *
   * Nearest rather than first, because entry and stop sit on top of each other
   * on a tight setup and grabbing whichever happened to be drawn first is how
   * you rewrite the wrong number.
   */
  /*
   * The price scale kept readable. Every level puts a tag on the scale, and
   * around the price they used to pile into one block that hid the scale's
   * own numbers. The trade's own lines and the last price always keep theirs;
   * a coach's or a daily level, then a moving average, keeps its tag only
   * where it does not land on one already shown. Worked out again, at most
   * once a frame, whenever the view moves.
   */
  const axisShown = useRef<WeakMap<object, boolean>>(new WeakMap());
  const thinFrame = useRef(0);
  const thinAxis = () => {
    const a = api.current;
    if (!a) return;
    const y = (p: number) => a.series.priceToCoordinate(p);
    const kept: number[] = [];
    const room = (v: number | null) => v == null || !kept.some((k) => Math.abs(k - v) < 15);
    levels.forEach((l, i) => {
      const v = l.faint ? null : y(l.price);
      if (v != null && a.lines[i]) kept.push(v);
    });
    const last = candles.length ? y(candles[candles.length - 1].c) : null;
    if (last != null) kept.push(last);
    const set = (key: object, on: boolean, apply: (on: boolean) => void) => {
      if (axisShown.current.get(key) === on) return;
      axisShown.current.set(key, on);
      apply(on);
    };
    const want = a.contextWant ?? [];
    const order = want.map((w, i) => ({ ...w, i })).sort((p, q) => p.rank - q.rank);
    for (const w of order) {
      const line = a.contextLines[w.i];
      if (!line) continue;
      const v = y(w.price);
      const on = w.want && room(v);
      if (on && v != null) kept.push(v);
      set(line, on, (x) => line.applyOptions({ axisLabelVisible: x }));
    }
    for (const s of structSeries.current?.lines ?? []) {
      const d = s.dataByIndex(1e9, MismatchDirection.NearestLeft) as { value?: number } | null;
      const v = d?.value != null ? y(d.value) : null;
      const on = room(v);
      if (on && v != null) kept.push(v);
      set(s, on, (x) => s.applyOptions({ lastValueVisible: x }));
    }
  };
  const askThin = () => {
    if (thinFrame.current) return;
    thinFrame.current = requestAnimationFrame(() => {
      thinFrame.current = 0;
      thinAxis();
    });
  };
  useEffect(() => {
    const a = api.current;
    if (!a) return;
    const ts = a.chart.timeScale();
    ts.subscribeVisibleLogicalRangeChange(askThin);
    ts.subscribeSizeChange(askThin);
    a.chart.subscribeCrosshairMove(askThin);
    askThin();
    return () => {
      ts.unsubscribeVisibleLogicalRangeChange(askThin);
      ts.unsubscribeSizeChange(askThin);
      a.chart.unsubscribeCrosshairMove(askThin);
      cancelAnimationFrame(thinFrame.current);
      thinFrame.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch]);
  useEffect(() => askThin(), [candles, structure]);

  /*
   * The price scale, as on TradingView: on "auto" it fits the candles in view, so dragging the chart sideways
   * zooms in and out with them and a drag never moves it up or down. Dragging the price scale (or a wheel on it)
   * takes it off auto, and the chart then pans both ways; the "auto" toggle in the corner switches either way.
   */
  const [scaleBox, setScaleBox] = useState<{ x: number; y: number; auto: boolean } | null>(null);
  const readFree = () => {
    const a = api.current;
    if (!a) return;
    const auto = a.series.priceScale().options().autoScale !== false;
    const x = a.chart.timeScale().width();
    const y = a.chart.panes()[0]?.getHeight() ?? 0;
    if (!x || !y) return;
    setScaleBox((was) => (was && was.x === x && was.y === y && was.auto === auto ? was : { x, y, auto }));
  };
  const setFreeScale = (_: null) => requestAnimationFrame(readFree);
  /* The right-click menu, and what it switches. */
  const [menu, setMenu] = useState<{ x: number; y: number; price: number | null; alert: number | null; fib?: string | null; ind?: ChartIndicator | null } | null>(null);
  /** The indicator whose line is under the pointer (within a few pixels), on the price pane. */
  function indicatorAt(x: number, y: number): ChartIndicator | null {
    const a = api.current;
    if (!a) return null;
    const logical = a.chart.timeScale().coordinateToLogical(x);
    if (logical == null) return null;
    const i = Math.round(logical);
    const groups: [ChartIndicator, ISeriesApi<"Line">[]][] = [
      ["band", a.bandLines],
      ["ma", (structSeries.current?.lines ?? []) as ISeriesApi<"Line">[]],
      ["vwap", vwapSeries.current ? [vwapSeries.current as ISeriesApi<"Line">] : []],
    ];
    let best: ChartIndicator | null = null;
    let bd = 7;
    for (const [k, list] of groups)
      for (const s of list) {
        const d = s.dataByIndex(i, MismatchDirection.None) as { value?: number } | null;
        if (d?.value == null) continue;
        const c = s.priceToCoordinate(d.value);
        if (c != null && Math.abs(c - y) < bd) {
          bd = Math.abs(c - y);
          best = k;
        }
      }
    return best;
  }
  const fibActs = useFibActions(drawings, rulesCoin);
  /* A new alert being written: where, at what price, and the words. */
  const [alertDraft, setAlertDraft] = useState<{ x: number; y: number; price: number; text: string; busy: boolean } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", key);
    };
  }, [menu]);
  const [drawingsShown, setDrawingsShown] = useState(true);
  useEffect(() => {
    if (!drawings) return;
    setDrawingsShown(drawings.drawingsVisible());
    return drawings.on("visibility", (v: boolean) => setDrawingsShown(v));
  }, [drawings]);
  /** Back to the opening view: the price scale automatic, the last 200 bars with a little room on the right. */
  const resetView = () => {
    const a = api.current;
    if (!a) return;
    a.series.priceScale().setAutoScale(true);
    setFreeScale(null);
    const n = bars().length;
    if (n > 0) a.chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 200), to: n + 5 });
    askThin();
  };
  /* Keys while the chart is the last thing clicked: R resets the view, F a fib, L and S a long or short position,
     Ctrl+Z (Cmd+Z) takes back the last drawing change, Ctrl+Shift+Z or Ctrl+Y brings it again. Typing in a field never reaches them. */
  const resetRef = useRef(resetView);
  resetRef.current = resetView;
  useEffect(() => {
    let active = false;
    const press = (e: PointerEvent) => {
      const host = hostRef.current;
      active = !!host && e.target instanceof Node && (host.parentElement?.parentElement ?? host).contains(e.target);
    };
    const key = (e: KeyboardEvent) => {
      if (!active) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      const dm = drawingsRef.current;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && !e.altKey && ((k === "z" && e.shiftKey) || (k === "y" && !e.shiftKey))) {
        if (drawingExtras(dm)?.redo()) e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && k === "z") {
        if (drawingExtras(dm)?.undo()) e.preventDefault();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
      const tool = k === "f" ? "fib-retracement" : k === "l" ? "long-position" : k === "s" ? "short-position" : null;
      if (k === "r") resetRef.current();
      else if (tool && dm) dm.setTool(dm.tool() === tool ? null : (tool as any));
      else return;
      e.preventDefault();
    };
    document.addEventListener("pointerdown", press, true);
    window.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", press, true);
      window.removeEventListener("keydown", key);
    };
  }, []);
  const autoScale = () => {
    const ps = api.current?.series.priceScale();
    if (!ps) return;
    ps.setAutoScale(ps.options().autoScale === false);
    readFree();
    askThin();
  };
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // A drag or a wheel on the scale, or a double click on it, changes it: read back whether it is automatic.
    const after = () => requestAnimationFrame(() => {
      readFree();
      askThin();
    });
    host.addEventListener("dblclick", after);
    host.addEventListener("wheel", after, { passive: true });
    window.addEventListener("pointerup", after);
    // The toggle sits in the main pane's corner, wherever a resize or another pane puts it.
    const ro = new ResizeObserver(after);
    ro.observe(host);
    after();
    return () => {
      ro.disconnect();
      host.removeEventListener("dblclick", after);
      host.removeEventListener("wheel", after);
      window.removeEventListener("pointerup", after);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch]);
  useEffect(() => {
    api.current?.series.priceScale().setAutoScale(true);
    setFreeScale(null);
  }, [seriesKey, tradeId, interval, epoch]);

  function grabAt(y: number): { field: LevelField; index: number; tradeId?: number } | null {
    const a = api.current;
    if (!a || !onLevelRef.current) return null;
    let field: LevelField | null = null;
    let index = -1;
    let near = GRAB_PX;
    const all = levelsRef.current;
    for (let i = 0; i < all.length; i++) {
      const l = all[i];
      if (!l.field) continue;
      const ly = a.series.priceToCoordinate(l.price);
      if (ly == null) continue;
      const d = Math.abs(ly - y);
      if (d <= near) {
        near = d;
        field = l.field;
        index = i;
      }
    }
    return field ? { field, index, tradeId: all[index].tradeId } : null;
  }

  /**
   * The price at a pointer position, rounded the way the instrument is quoted.
   *
   * Without the rounding a dragged stop lands on 4.1234567890123 — a number
   * that is not wrong so much as unsayable, and that reads in the field as
   * though the journal had invented precision nobody has.
   */
  function priceAt(y: number): number | null {
    const a = api.current;
    const raw = a?.series.coordinateToPrice(y);
    if (raw == null || !isFinite(raw as number)) return null;
    const v = Number(raw);
    return Number(v.toFixed(digitsFor(Math.abs(v))));
  }

  /*
   * Panning is turned OFF while the pointer is over a handle, not while a drag
   * is running.
   *
   * The engine listens on its own canvas, so by the time a React handler sees
   * the mousedown the chart has already decided it is being panned — there is
   * nothing left to prevent. Disabling it on approach means the press that
   * starts a drag never reaches a live pan in the first place. It comes
   * straight back on as soon as the pointer leaves the line.
   */
  function armFor(y: number | null) {
    const a = api.current;
    const host = hostRef.current;
    if (!a || !host) return;
    // While a drawing tool is armed the press belongs to the drawing, not to a level.
    const on = y != null && !drawingsRef.current?.tool() && grabAt(y) != null;
    // Every pointer move comes through here, including on a chart with no
    // handles at all. Reconfiguring the engine sixty times a second to tell it
    // the same thing it already knows is the kind of cost that only shows up
    // on somebody else's laptop.
    if (on === armedRef.current) return;
    armedRef.current = on;
    host.style.cursor = on ? "ns-resize" : "";
    a.chart.applyOptions({ handleScroll: !on, handleScale: on ? false : GLIDE_SCALE });
  }

  const body = (
    <div className="relative min-w-0 flex-1">
      <div
        ref={hostRef}
        style={{ height }}
        data-testid="chart-canvas"
        /*
         * Drag a level to where it belongs.
         *
         * Reading a price off the chart and typing it into a field is most of
         * what filling a trade in after the fact actually is, and the chart is
         * where the answer is. Pointer events rather than mouse: the same
         * handful of lines then works under a finger on a phone, where typing
         * a price to four decimals is worst.
         */
        onPointerDown={(e) => {
          if (!onLevelRef.current || e.button !== 0 || drawingsRef.current?.tool()) return;
          const y = yOf(e);
          const hit = y == null ? null : grabAt(y);
          if (!hit || y == null) return;
          e.preventDefault();
          const a = api.current;
          dragRef.current = { field: hit.field, tradeId: hit.tradeId, line: a?.lines[hit.index] ?? null, moved: false, startY: y };
          e.currentTarget.setPointerCapture(e.pointerId);
          /* Nothing is reported yet. The price under a pointer NEAR a line is
             not that line's price, so emitting here would let a stray click
             nudge a stop from 4.2 to 4.1993 without anybody moving anything.
             The first actual move says what it means. */
        }}
        onPointerMove={(e) => {
          const y = yOf(e);
          markNear(y);
          const drag = dragRef.current;
          if (!drag) return armFor(y);
          if (y == null) return;
          /* A few pixels of jitter, or a touch landing, is not a drag. Any
             pointermove used to count, so a click could still save a stop
             snapped to wherever the pointer twitched. */
          if (!drag.moved && Math.abs(y - drag.startY) < DRAG_SLOP) return;
          const price = priceAt(y);
          if (price == null) return;
          /* Moved here as well as through the caller: a parent that only
             writes on release would otherwise leave the line pinned where it
             started while the pointer walked away from it. */
          drag.moved = true;
          /* A trade's own line is drawn by its box and kept invisible; while it is held it shows, or the stop or target would vanish under the pointer. */
          drag.line?.applyOptions({ price, lineVisible: true, axisLabelVisible: true, lineWidth: 2, title: drag.field === "initialStop" ? "SL" : drag.field === "initialTarget" ? "TP" : "entry" });
          onLevelRef.current?.(drag.field, price, false, drag.tradeId);
        }}
        onPointerUp={(e) => {
          const drag = dragRef.current;
          if (!drag) return;
          dragRef.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            e.currentTarget.releasePointerCapture(e.pointerId);
          const y = yOf(e);
          const price = y == null ? null : priceAt(y);
          // Only where the pointer actually went somewhere. A press and a
          // release on the same pixel is a click, and a click is not an edit.
          if (price != null && drag.moved) onLevelRef.current?.(drag.field, price, true, drag.tradeId);
          armFor(y);
        }}
        /* A cancelled gesture — the browser took the pointer, or the window
           lost focus mid-drag. Whatever the last preview said stands; there is
           no release price to commit, and inventing one from a pointer that is
           gone is worse than leaving the form holding it. */
        onPointerCancel={() => {
          dragRef.current = null;
          armFor(null);
        }}
        onPointerLeave={() => {
          markNear(null);
          if (!dragRef.current) armFor(null);
        }}
        /*
         * Right-click copies the price under the cursor.
         *
         * Reading a level off a chart and typing it somewhere else is most of
         * what filling in MAE, MFE and a corrected stop actually is, and doing
         * it by eye off the axis loses a digit about as often as not. The
         * browser menu is no loss here — there is nothing in it for a canvas.
         */
        onClick={(e) => {
          // A click on a coach's level (or inside its zone) says what it is; a level being dragged or a drawing tool keeps the click.
          const a = api.current;
          const picking = onPickRef.current;
          if (picking && a && hostRef.current && !drawingsRef.current?.tool()) {
            // A price being placed: the click's own time and price.
            const py = yOf(e);
            const at = a.chart.timeScale().coordinateToTime(e.clientX - hostRef.current.getBoundingClientRect().left);
            const price = py == null ? null : priceAt(py);
            if (typeof at === "number" && price != null) picking(at, price);
            return;
          }
          const list = contextRef.current ?? [];
          if (!onContextPick || !a || drawingsRef.current?.tool()) return;
          const y = yOf(e);
          if (y == null || grabAt(y) != null) return;
          // A coach's entry mark first: the arrow sits on its candle, so the click has to be near it both ways.
          const host = hostRef.current;
          if (host) {
            const x = e.clientX - host.getBoundingClientRect().left;
            let near: ContextLevel | null = null;
            let nd = 14;
            for (const m of marksRef.current ?? []) {
              if (!m.pick) continue;
              const k = m.at > (candles[0]?.t ?? Infinity) ? candles.find((c) => c.t >= m.at) : undefined;
              const mx = k ? a.chart.timeScale().timeToCoordinate((k.t / 1000) as Time) : null;
              const my = a.series.priceToCoordinate(m.price);
              if (mx == null || my == null) continue;
              const d = Math.hypot(mx - x, my - y);
              if (d < nd) {
                nd = d;
                near = m.pick;
              }
            }
            if (near) return onContextPick(near, { x: e.clientX, y: e.clientY });
          }
          if (!list.length) return;
          let best: ContextLevel | null = null;
          let bd = 7;
          for (const l of list) {
            for (const p of l.priceHigh != null ? [l.price, l.priceHigh] : [l.price]) {
              const c = a.series.priceToCoordinate(p);
              if (c != null && Math.abs(c - y) < bd) {
                bd = Math.abs(c - y);
                best = l;
              }
            }
          }
          if (!best) {
            const price = a.series.coordinateToPrice(y);
            if (price != null) best = list.find((l) => l.priceHigh != null && price >= Math.min(l.price, l.priceHigh) && price <= Math.max(l.price, l.priceHigh)) ?? null;
          }
          if (best) onContextPick(best, { x: e.clientX, y: e.clientY });
        }}
        onContextMenu={(e) => {
          const a = api.current;
          const host = hostRef.current;
          if (!a || !host) return;
          const r = host.getBoundingClientRect();
          const price = a.series.coordinateToPrice(e.clientY - r.top);
          e.preventDefault();
          // A Fib under the mouse: picked, so its panel opens, and its server options lead the menu.
          const hov = drawings?.hoveredId?.() ?? null;
          const fib = hov && fibActs && (drawings!.drawings().find((d) => d.id === hov) as any)?.kind === "fib-retracement" ? hov : null;
          if (fib) drawings!.select([fib]);
                    // Right-clicked on an alert's line: the menu offers to remove it.
          let alert: number | null = null;
          let ad = 7;
          for (const l of contextRef.current ?? []) {
            if (l.src !== "alert") continue;
            const c = a.series.priceToCoordinate(l.price);
            if (c != null && Math.abs(c - (e.clientY - r.top)) < ad) {
              ad = Math.abs(c - (e.clientY - r.top));
              alert = l.price;
            }
          }
          setAlertDraft(null);
          setMenu({ x: e.clientX - r.left, y: e.clientY - r.top, price: price != null && isFinite(price as number) ? Number(price) : null, alert, fib, ind: onHideIndicator ? indicatorAt(e.clientX - r.left, e.clientY - r.top) : null });
        }}
      />
      {menu && (
        <div
          className="absolute z-30 min-w-[170px] rounded-md border border-border bg-popover py-1 text-[12px] shadow-lg"
          style={{ left: Math.min(menu.x, (hostRef.current?.clientWidth ?? 9999) - 180), top: Math.min(menu.y, (hostRef.current?.clientHeight ?? 9999) - 130) }}
          onPointerDown={(e) => e.stopPropagation()}
          data-testid="chart-menu"
        >
          {(
            [
              menu.ind && onHideIndicator && ["hide-ind", `Hide ${CHART_INDICATOR_NAMES[menu.ind]}`, () => onHideIndicator(menu.ind!)],
              menu.price != null && ["copy", `Copy price ${menu.price.toFixed(digitsFor(menu.price))}`, () => copyPrice(menu.price!)],
              menu.alert != null && alerts && ["alert-remove", `Remove alert ${menu.alert}`, () => alerts.remove(menu.alert!)],
              menu.price != null && alerts && ["alert", `Add alert at ${menu.price.toFixed(digitsFor(menu.price))}`, () => setAlertDraft({ x: menu.x, y: menu.y, price: Number(menu.price!.toFixed(digitsFor(menu.price!))), text: "", busy: false })],
              ...(menu.fib && fibActs
                ? (() => {
                    const id = menu.fib;
                    const d = drawings?.drawings().find((x) => x.id === id) as any;
                    const bear = d?.points?.length >= 2 && Number(d.points[1].price) < Number(d.points[0].price);
                    const alerts = fibActs.alertsOf(id);
                    return [
                      ["fib-follow", fibActs.following(id) ? `Stop following the ${bear ? "low" : "high"}` : `Follow the ${bear ? "low" : "high"}`, () => fibActs.follow(id, !fibActs.following(id))],
                      ...FIB_BANDS.slice(0, 2).map((b) => [`fib-alert-${b.name}`, `${alerts.some((x) => sameBand(x, b)) ? "✓ " : ""}Alert: ${b.name}`, () => fibActs.toggleAlert(id, b)]),
                    ];
                  })()
                : []),
              drawings && ["drawings", drawingsShown ? "Hide drawings" : "Show drawings", () => drawings.setDrawingsVisible(!drawingsShown)],
              indicatorsMenu && ["indicators", indicatorsMenu.hidden ? "Show indicators" : "Hide indicators", indicatorsMenu.toggle],
              ["reset", "Reset view", resetView],
            ].filter(Boolean) as [string, string, () => void][]
          ).map(([k, label, run]) => (
            <button
              key={k}
              type="button"
              className="block w-full px-3 py-1 text-left hover:bg-secondary"
              onClick={() => {
                run();
                setMenu(null);
              }}
              data-testid={`chart-menu-${k}`}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {alertDraft && alerts && (
        <form
          className="absolute z-30 flex w-[260px] items-center gap-1.5 rounded-md border border-border bg-popover p-1.5 shadow-lg"
          style={{ left: Math.max(0, Math.min(alertDraft.x, (hostRef.current?.clientWidth ?? 9999) - 266)), top: Math.max(0, Math.min(alertDraft.y, (hostRef.current?.clientHeight ?? 9999) - 44)) }}
          onPointerDown={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            if (alertDraft.busy) return;
            setAlertDraft({ ...alertDraft, busy: true });
            alerts.add(alertDraft.price, alertDraft.text.trim()).then(
              () => setAlertDraft(null),
              () => setAlertDraft((d) => (d ? { ...d, busy: false } : d)),
            );
          }}
          data-testid="chart-alert-draft"
        >
          <span className="shrink-0 font-mono text-[12px]">{alertDraft.price}</span>
          <input
            autoFocus
            value={alertDraft.text}
            onChange={(e) => setAlertDraft({ ...alertDraft, text: e.target.value })}
            onKeyDown={(e) => e.key === "Escape" && setAlertDraft(null)}
            onBlur={(e) => {
              if (!e.currentTarget.form?.contains(e.relatedTarget as Node | null) && !alertDraft.text.trim() && !alertDraft.busy) setAlertDraft(null);
            }}
            placeholder="what is it for"
            maxLength={300}
            className="min-w-0 flex-1 rounded border border-border/60 bg-background px-2 py-1 text-[12px] outline-none focus:border-primary"
            data-testid="chart-alert-text"
          />
          <button type="submit" disabled={alertDraft.busy} className="shrink-0 rounded bg-primary px-2 py-1 text-[12px] font-medium text-primary-foreground disabled:opacity-40" data-testid="chart-alert-save">
            Set
          </button>
        </form>
      )}
      {scaleBox && (
        <button
          type="button"
          onClick={autoScale}
          className={cn(
            "absolute z-10 -translate-x-full -translate-y-full rounded border px-1.5 py-0.5 font-mono text-[11px] shadow-sm",
            scaleBox.auto ? "border-primary/50 bg-primary/15 text-primary" : "border-border bg-background/90 text-muted-foreground hover:text-foreground",
          )}
          style={{ left: scaleBox.x - 4, top: scaleBox.y - 4 }}
          title={scaleBox.auto ? "Auto: the price scale fits the candles in view. Click to fix it." : "Back to the automatic price scale"}
          aria-pressed={scaleBox.auto}
          data-testid="button-chart-auto-scale"
        >
          auto
        </button>
      )}
      <div
        ref={hoverRef}
        className="pointer-events-none absolute z-20 hidden whitespace-nowrap rounded border border-border bg-popover/95 px-1.5 py-0.5 font-mono text-[11px] text-foreground shadow"
        style={{ display: "none" }}
        data-testid="chart-hover-tag"
      />
      <span
        ref={readoutRef}
        className="pointer-events-none absolute left-1 top-1 z-10 font-mono text-[11px] text-muted-foreground"
        data-testid="chart-ohlc"
      />
      {entryActions && nearEntry && actionY != null && actionY > 8 && actionY < height - 8 && (!entryActions.hasTp || !entryActions.hasSl) && (
        <div
          onPointerEnter={() => {
            nearEntryRef.current = true;
            setNearEntry(true);
          }}
          className="absolute left-2 z-10 flex -translate-y-1/2 gap-1"
          style={{ top: actionY }}
          data-testid="chart-entry-actions"
        >
          {!entryActions.hasTp && (
            <button
              type="button"
              onClick={entryActions.onTp}
              className="rounded border border-gain/50 bg-background/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-gain shadow-sm backdrop-blur transition-colors hover:bg-gain/15"
              data-testid="button-chart-add-tp"
            >
              +TP
            </button>
          )}
          {!entryActions.hasSl && (
            <button
              type="button"
              onClick={entryActions.onSl}
              className="rounded border border-loss/50 bg-background/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-loss shadow-sm backdrop-blur transition-colors hover:bg-loss/15"
              data-testid="button-chart-add-sl"
            >
              +SL
            </button>
          )}
        </div>
      )}
    </div>
  );
  if (!drawingsKey || !drawingsBar) return body;
  return (
    <div className="relative flex">
      <DrawingBar dm={drawings} onSetUp={onSetUp} rulesCoin={rulesCoin} />
      {body}
    </div>
  );
}
