/**
 * The canvas primitives the trade chart draws with: the trend band, the liquidation heat, level zones, drawn
 * shapes, position boxes and the volume profile. Each is a lightweight-charts series primitive.
 */
import { fibLane } from "@/lib/fib-labels";
import {
  LineStyle,
  type IChartApi,
  type ISeriesApi,
  type Time,
} from "lightweight-charts";
import type { ChartDrawing } from "@shared/call-sheet-drawings";
import type { ChartPosition } from "@/components/call-sheet/call-chart";
import { boxFrom } from "@shared/call-sheet-trades";
import { tfMs } from "@/lib/timeframes";
import { lookColor, type LineDash, type LineLook } from "@/lib/indicator-styles";
import { type Profile } from "@shared/indicators";

/** The trend band as on the owner's TradingView: orange stacked up, blue stacked down, grey when choppy. */
export const BAND = { up: "#FF9800", down: "#4C8DFF", chop: "#787B86" };
/** Haven compression, as on the owner's TradingView. */
export const SQUEEZE = "#FFC107";
export const bandColor = (dir: 1 | -1 | 0) => (dir === 1 ? BAND.up : dir === -1 ? BAND.down : BAND.chop);
const DASH: Record<LineDash, LineStyle> = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };
/** A line's options from its saved look. */
export const lineOpts = (l: LineLook, withColor = true) => ({ lineWidth: l.width as 1 | 2 | 3 | 4, lineStyle: DASH[l.dash], ...(withColor ? { color: lookColor(l) } : {}) });

/** A #rrggbb colour at an opacity; anything else is left as it is. */
export const faded = (color: string, a: number): string => {
  const m = a < 1 ? /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color) : null;
  return m ? `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})` : color;
};

/**
 * Zones shaded behind the candles, edge to edge: a coach's box or range.
 * A series primitive rather than an element laid over the chart, so the
 * shading moves with the price scale in the same frame as the bars.
 */
/** The light fill between the band's fast and slow averages, bar to bar, in the colour of the stack. */
export class BandFill {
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
              // Only the bars on screen (and one either side): the rest of the history costs nothing per frame.
              const pts = this.pts;
              const range = ts.getVisibleRange();
              let i0 = 0;
              let i1 = pts.length - 1;
              if (range && pts.length) {
                const at = (t: number) => {
                  let lo = 0;
                  let hi = pts.length;
                  while (lo < hi) {
                    const mid = (lo + hi) >> 1;
                    if ((pts[mid].time as number) < t) lo = mid + 1;
                    else hi = mid;
                  }
                  return lo;
                };
                i0 = Math.max(0, at(range.from as number) - 2);
                i1 = Math.min(pts.length - 1, at(range.to as number) + 2);
              }
              for (let i = i0; i <= i1; i++) {
                const p = pts[i];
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
export class HeatShade {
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
export interface Seg {
  price: number;
  color: string;
  /** Where it starts and where price first touched it, as bar times; null = from the left edge, never touched. */
  from: Time | null;
  touch: Time | null;
  dash: number[];
  /** New since the trader last looked: drawn with a glow until the mouse passes over it. */
  glow?: string | null;
  /** Its name, small, just above the line at the right; the nearer levels (higher `rank`) win where names would touch. */
  label?: string;
  rank?: number;
  /** Inset retracement captions to clear the right-hand price and volume labels. */
  fib?: { primary: boolean; inspecting: boolean };
  /** A zone's name only: no line drawn, the name set inside the shading, at this (middle) price. */
  inside?: boolean;
  /** Half the width: a level from an earlier call, behind the ones being read. */
  thin?: boolean;
  /** Times the usual width. */
  wide?: number;
}
/** A coach's trade entry: a small arrow at the bar it was opened in, with whose it is. */
interface Mark {
  time: Time;
  price: number;
  color: string;
  up: boolean;
  text: string;
}
export class ZoneShade {
  private zones: { lo: number; hi: number; color: string; from: Time | null }[] = [];
  private segs: Seg[] = [];
  private reserved: number[] = [];
  reserve(prices: number[]) {
    this.reserved = prices;
    this.redraw?.();
  }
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
              const width = Math.max(1, Math.round(vr));
              for (const g of this.segs) {
                if (g.inside) continue;
                context.lineWidth = (g.thin ? width / 2 : width) * (g.wide ?? 1);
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
                }
                // Where it was drawn: a small tick down the line's first bar, when that bar is on screen.
                if (g.from != null && x0 > 0) {
                  context.globalAlpha = 1;
                  context.setLineDash([]);
                  context.strokeStyle = g.color;
                  context.beginPath();
                  context.moveTo(Math.round(x0) + 0.5, y - 4 * vr);
                  context.lineTo(Math.round(x0) + 0.5, y + 4 * vr);
                  context.stroke();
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
              // The levels' names: small, above their lines, right-aligned; one that would touch a nearer one is left off.
              context.font = `${Math.round(10 * vr)}px sans-serif`;
              context.textAlign = "right";
              context.textBaseline = "bottom";
              // Reproject on every draw so zooming can reveal labels again.
              const protectedY = this.reserved.flatMap(price => {
                const y = s.priceToCoordinate(price);
                return y == null ? [] : [y * vr];
              });
              const taken: number[] = [];
              const lanes: number[][] = [];
              for (const g of this.segs.filter((x) => x.label).sort((a, b) => (b.rank ?? 0) - (a.rank ?? 0))) {
                const yc = s.priceToCoordinate(g.price);
                if (yc == null) continue;
                if (g.fib) {
                  const { primary, inspecting } = g.fib;
                  const edge = W / hr - Math.min(W / hr * 0.18, 110);
                  const lane = fibLane(lanes, yc, edge, inspecting, primary);
                  if (lane == null) continue;
                  const right = (edge - lane * 38) * hr;
                  context.save();
                  context.globalAlpha = 1;
                  context.font = primary ? `bold ${Math.round(11 * vr)}px sans-serif` : `${Math.round(10 * vr)}px sans-serif`;
                  context.textBaseline = "middle";
                  const w = context.measureText(g.label!).width;
                  context.fillStyle = "rgba(16, 18, 24, 0.94)";
                  context.fillRect(right - w - 3 * hr, (yc - 7) * vr, w + 6 * hr, 14 * vr);
                  context.fillStyle = g.color;
                  if (!primary) context.globalAlpha = inspecting ? 0.88 : 0.74;
                  context.fillText(g.label!, right, yc * vr);
                  context.restore();
                  continue;
                }
                // Above a line; inside a zone, its middle.
                const y = g.inside ? yc * vr + 5 * vr : yc * vr - 2 * vr;
                if (protectedY.some(t => Math.abs(t - (y - 5 * vr)) < 18 * vr)) continue;
                if (taken.some(t => Math.abs(t - y) < (protectedY.length ? 16 : 11) * vr)) continue;
                taken.push(y);
                context.fillStyle = g.color;
                context.globalAlpha = 1;
                context.fillText(g.label!, W - 6 * hr, y);
              }
              context.textAlign = "left";
              context.textBaseline = "alphabetic";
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
export class DrawingShade {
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
                // The chart answers for whole bars only: the bar's place, then the part of a bar past it.
                const bar = Math.floor(at);
                const x = ts.logicalToCoordinate(bar as never);
                return x == null ? null : (x + (at - bar) * ts.options().barSpacing) * hr;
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
export class PositionShade {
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
              const first = pos.ahead || pos.latest ? n - 1 : t.findIndex((x) => x >= pos.from - this.step);
              if (first < 0) return;
              let last = n - 1;
              if (pos.to != null) while (last > 0 && t[last] > pos.to) last--;
              const xf = X(first);
              const xl = X(last);
              const ey = Y(pos.entry);
              if (xf == null || xl == null || ey == null) return;
              // From the left edge of the opening bar to the right edge of the last, so a trade over in one bar still shows.
              const left = pos.ahead ? xl + sp * 1.5 : Math.max(0, xf - sp / 2);
              // A running trade reaches on past the last candle, as a position tool does: never a sliver. One still waiting sits there whole.
              const wide = pos.ahead ? left + POSITION_AHEAD_BARS * sp : pos.to == null ? Math.max(left + POSITION_MIN_BARS * sp, xl + sp / 2 + POSITION_AHEAD_BARS * sp) : xl + sp / 2;
              const right = Math.min(W, wide);
              if (right <= left) return;
              const box = (price: number | null | undefined, rgb: string, x0: number, x1: number, fill: number, edge: number, dash: boolean, from?: number) => {
                const py = Y(price);
                if (py == null) return;
                const fy = Y(from ?? boxFrom(pos, price as number)) ?? ey;
                const top = Math.max(0, Math.min(fy, py));
                const bottom = Math.min(H, Math.max(fy, py));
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
                if (xg != null) box(pos.best.price, "178,181,190", left, Math.min(W, Math.max(right, xg + sp / 2)), 0.05, 0.35, true);
              }
              box(pos.target, "178,181,190", left, right, pos.ahead ? 0.08 : 0.14, 0.4, !!pos.ahead);
              const steps = pos.stops && pos.stops.length > 1 ? pos.stops : null;
              if (steps) {
                // A moved stop: each stop from its time to the next move, so the zone steps where it was moved.
                steps.forEach((st, i) => {
                  const xs = i === 0 ? left : xAt(st.from);
                  const xe = i + 1 < steps.length ? xAt(steps[i + 1].from) : right;
                  if (xs == null || xe == null) return;
                  const lastStep = i === steps.length - 1;
                  box(st.price, "41,98,255", Math.max(left, xs), Math.min(right, xe), lastStep ? 0.2 : 0.1, 0.5, !lastStep);
                });
              } else box(pos.stop, "41,98,255", left, right, pos.ahead ? 0.12 : 0.2, 0.5, !!pos.ahead);
              // The range he enters between: what the box opens from while it waits, a faint band behind the fill after.
              if (pos.range) box(pos.range.hi, "178,181,190", left, right, pos.ahead ? 0.22 : 0.12, pos.ahead ? 0.9 : 0.45, !pos.ahead, pos.range.lo);
              // The entry, across the box.
              c.setLineDash([]);
              if (!(pos.range && pos.ahead)) {
                c.strokeStyle = "rgba(178,181,190,0.9)";
                c.beginPath();
                c.moveTo(left, Math.round(ey) + 0.5);
                c.lineTo(right, Math.round(ey) + 0.5);
                c.stroke();
              }
              // The coach's management, tagged at its time and price.
              c.font = `${Math.round(10 * vr)}px sans-serif`;
              c.textBaseline = "middle";
              // What the target is worth, in the corner of its zone: the prices themselves are on the lines.
              const risk = typeof pos.stop === "number" ? Math.abs(pos.entry - pos.stop) : 0;
              const ty = Y(pos.target);
              if (risk > 0 && typeof pos.target === "number" && ty != null && right - left > 60 * hr && Math.abs(ty - ey) > 22 * vr) {
                c.fillStyle = "rgba(178,181,190,0.9)";
                c.fillText(`${(Math.abs(pos.target - pos.entry) / risk).toFixed(1)}R`, left + 6 * hr, ty + (ty < ey ? 10 : -10) * vr);
              }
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

/** How wide a running trade's box is at least, and how far it reaches past the last candle, in bars. */
const POSITION_MIN_BARS = 30;
export const POSITION_AHEAD_BARS = 16;

const BAR_MS: Record<string, number> = { "1m": 60_000, "3m": 180_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "2h": 7_200_000, "4h": 14_400_000, "6h": 21_600_000, "12h": 43_200_000, "1d": 86_400_000, "1w": 604_800_000 };
export const barMsOf = (interval: string) => BAR_MS[interval] ?? tfMs(interval) ?? 3_600_000;

/**
 * The visible range's volume profile, as the owner set his VRVP: total
 * volume in faint grey, the value area a little stronger, the POC orange and
 * VAH / VAL dashed grey. Rows sit on the right quarter of the pane.
 */
export class VolumeProfileShade {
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
