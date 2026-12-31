import { coachInterval } from "@shared/coach-interval";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PRICE_FONT, CANDLE_DOWN, CANDLE_UP } from "@/lib/chart-theme";
import { CandlestickSeries, ColorType, CrosshairMode, LineSeries, LineStyle, createChart, createSeriesMarkers, type AutoscaleInfo, type IChartApi, type IPriceLine, type ISeriesApi, type ISeriesMarkersPluginApi, type Time, type SeriesMarker, type SeriesType, type UTCTimestamp } from "lightweight-charts";
import type { CandleDoc } from "@shared/call-sheet";
import { aggregateBars } from "@shared/call-sheet-desk";
import { invalidateCallSheet, useCallCandles } from "@/lib/call-sheet";
import { boxFrom } from "@shared/call-sheet-trades";
import type { ChartDrawing } from "@shared/call-sheet-drawings";
import { useTheme } from "@/lib/theme";
import { copyText } from "@/lib/copy-text";
import { keptDateFormat } from "@shared/kept-format";

const updatedText = keptDateFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });

/** The clock the times are drawn in: this device's own, named, so a chart opened elsewhere says so. */
const ZONE = (() => {
  try {
    return `${Intl.DateTimeFormat().resolvedOptions().timeZone.replace(/_/g, " ")} time`;
  } catch {
    return "your local time";
  }
})();

/** A #rrggbb colour at an opacity; anything else is left as it is. */
const faded = (color: string, a: number): string => {
  const m = a < 1 ? /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color) : null;
  return m ? `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${a})` : color;
};

/** A line across the chart: a coach's level, an entry, a stop. A zone when it has a second price. */
export interface ChartLevel {
  price: number;
  priceHigh?: number | null;
  /** The few characters drawn on the price scale. */
  title: string;
  color: string;
  dashed?: boolean;
  /** Dotted: a scalp area. Wins over `dashed`. */
  dotted?: boolean;
  /** Drawn heavier: the level a line of the feed is about. */
  strong?: boolean;
  /** How strongly it is drawn, 0 to 1: levels far from the price fade, and the faintest lose their label. */
  fade?: number;
  /**
   * Shading behind the candles: a zone filled between its two prices, or the side of the level the coach leans to
   * (bullish above it, bearish below it) washed in green or red.
   */
  fill?: "zone" | "above" | "below";
  /** How strong a zone's fill is before fading: 0.18 when not given; a box the coach drew is stronger. */
  fillAlpha?: number;
  /** Always kept in view, however far from the candles: a trade's entry. */
  keep?: boolean;
  /** Only its label on the price scale, no line across: a trade's price that its position box already draws. */
  bare?: boolean;
  /** Read when the pointer is on the line: who, what, the note, and what price did there. */
  tip?: { who?: string; label?: string; note?: string; outcome?: string; tone?: "held" | "broke" | "stalled" | "testing" | "" };
}
export interface ChartMark {
  /** Seconds. */
  time: number;
  color: string;
  /** A word at the mark: "call", "held", "broke". */
  text?: string;
  /** Above the bar pointing down, or below pointing up; a plain dot above when not given. */
  from?: "above" | "below";
}
/** A line the reader places and drags: their own stop or target on a trade. */
export interface EditLine {
  id: string;
  price: number | null;
  color: string;
  title: string;
  /** The button that places it: "Place stop". */
  place: string;
  /** The reader set it, so it can be taken away again. */
  removable?: boolean;
  /** Dashed: a price worked out from the coach's words, not one they gave. */
  dashed?: boolean;
  /** Only its label and handle on the price scale: the position box draws where it is. */
  bare?: boolean;
}
/**
 * A trade drawn as a box, from the bar it opened in to where it ended (its target or stop hit, its close, or now),
 * in the candle colours darkened: white from the entry to the target, blue from the entry to the stop. A fainter box
 * behind it reaches the furthest price went its way: the most the trade could have made.
 */
export interface ChartPosition {
  frame?: "price" | "risk" | "full";
  riskUnit?: number;
  /** Venue reported the position without a fill time. Anchor on the last bar. */
  latest?: boolean;
  /** Seconds. */
  from: number;
  /** Seconds; the last bar when open. */
  to?: number | null;
  entry: number;
  /** The range the coach enters between. Waiting, the box opens from its edges; filled, it is a faint band behind the fill. */
  range?: { lo: number; hi: number } | null;
  stop?: number | null;
  target?: number | null;
  /** The furthest price went the trade's way, and when (seconds). */
  best?: { price: number; at: number } | null;
  /** The stop over time, when it was moved: each price from its time (seconds). The stop zone steps with it. */
  stops?: { from: number; price: number }[];
  /** What the coach did along the way, at its time and price: "stop → entry", "TP1 50%". */
  tags?: { at: number; price: number; text: string; color: string }[];
  /** Not filled yet: drawn past the last candle, dashed, as a position tool laid ahead of price. */
  ahead?: boolean;
  /** Our own trade: its stop and target stay in view however far from price. */
  whole?: boolean;
  /** Shown beside the chart's own orders and drafts: the view is framed on this trade's lines, not on all of them. */
  guest?: boolean;
}
export interface ChartEdit {
  lines: EditLine[];
  /** A line was placed or let go after a drag; null when taken away. */
  /** May answer whether the price was kept (false: it was not, and a dragged line goes back). */
  onSet: (id: string, price: number | null) => void | Promise<boolean | void>;
}
type Tf = "5m" | "15m" | "1h" | "4h" | "1d";
const TFS: Tf[] = ["5m", "15m", "1h", "4h", "1d"];
const TF_NAME: Record<Tf, string> = { "5m": "5-minute", "15m": "15-minute", "1h": "1-hour", "4h": "4-hour", "1d": "Daily" };
/** How many bars a timeframe opens on. */
const TF_VIEW: Record<Tf, number> = { "5m": 288, "15m": 200, "1h": 240, "4h": 180, "1d": 260 };
const TF_KEY = "edgeline.calls.tf";

function palette(host: HTMLElement) {
  const cs = getComputedStyle(host);
  const tok = (name: string, alpha?: number, fallback = "#888888") => {
    const v = cs.getPropertyValue(name).trim();
    if (!v) return fallback;
    return alpha == null ? `hsl(${v})` : `hsl(${v} / ${alpha})`;
  };
  return { bg: tok("--card", undefined, "transparent"), text: tok("--muted-foreground"), grid: tok("--border", 0.45), up: CANDLE_UP, down: CANDLE_DOWN };
}
const has = (d: CandleDoc | null | undefined): d is CandleDoc => !!d?.t?.length;
const TONE: Record<string, string> = { held: "text-bull", broke: "text-bear", stalled: "text-amber-500", testing: "text-sky-400" };

/**
 * A Call Sheet chart: the kept quarter-hour candles of a symbol with the
 * coaches' levels across it. Other timeframes are read when asked for, and
 * built from the quarter hours meanwhile. A level is only ever shown here,
 * on its price; the pointer on a line reads what it is.
 */
function CallChartNow({
  chartTimeframe,
  symbol,
  candles,
  levels,
  marks,
  height = 320,
  from,
  testId,
  slot,
  note,
  edit,
  pick,
  position,
  drawings,
  extra,
}: {
  symbol: string;
  candles: CandleDoc | null | undefined;
  levels: ChartLevel[];
  marks?: ChartMark[];
  height?: number;
  /** Seconds: start the view here rather than at the last few days. */
  from?: number | null;
  testId?: string;
  chartTimeframe?: unknown;
  /** Charts in the same slot remember their timeframe together. */
  slot?: string;
  /** Said after the chart's own line: whose levels these are. */
  note?: string;
  /** Lines the reader places with a click and moves by dragging. */
  edit?: ChartEdit;
  /** While active, a click on the chart gives back its time (seconds) and price: a partial profit being placed. */
  pick?: { active: boolean; onPick: (time: number, price: number) => void };
  position?: ChartPosition | null;
  /** What the coach drew on his own chart: trendlines, arrows, paths, timed boxes and labels. */
  drawings?: ChartDrawing[];
  /** Put at the start of the chart's own row: the copy for TradingView. */
  extra?: ReactNode;
}) {
  const { theme } = useTheme();
  const original = coachInterval(chartTimeframe);
  const [tf, setTfState] = useState<Tf>(() => {
    if (original) return original;
    if (!slot) return "15m";
    try {
      const kept = JSON.parse(localStorage.getItem(TF_KEY) ?? "{}")[slot];
      return TFS.includes(kept) ? (kept as Tf) : "15m";
    } catch {
      return "15m";
    }
  });
  const setTf = (x: Tf) => {
    setTfState(x);
    if (!slot || original) return;
    try {
      localStorage.setItem(TF_KEY, JSON.stringify({ ...JSON.parse(localStorage.getItem(TF_KEY) ?? "{}"), [slot]: x }));
    } catch {
      /* not kept */
    }
  };
  /* The longer timeframes are read from the server; four hours is the hours folded. */
  // A symbol the page has no quarter hours for yet (a trade just added) asks for them itself rather than waiting for the next price run.
  const missing = !has(candles);
  const ask = tf === "15m" ? (missing ? "15m" : null) : tf === "4h" ? "1h" : tf;
  const other = useCallCandles(ask ? symbol : null, ask);
  useEffect(() => {
    // Fetched for this chart: the page's own candles (the R figures, the other charts) are read again to include it.
    if (missing && other.data?.candles) invalidateCallSheet(true);
  }, [missing, other.data?.candles]);
  const { doc, partial } = useMemo<{ doc: CandleDoc | null; partial: boolean }>(() => {
    if (tf === "15m") return { doc: has(candles) ? candles : has(other.data?.candles) ? (other.data!.candles as CandleDoc) : null, partial: false };
    const own = other.data?.candles;
    if (has(own)) return { doc: tf === "4h" ? aggregateBars(own, 14400) : own, partial: false };
    if (tf === "5m" || !has(candles)) return { doc: null, partial: false };
    // Until the real bars come: the quarter hours folded, about ten days of them.
    return { doc: aggregateBars(candles, tf === "1h" ? 3600 : tf === "4h" ? 14400 : 86400), partial: true };
  }, [tf, candles, other.data]);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<SeriesType> | null>(null);
  const digitsRef = useRef(2);
  const baseDigitsRef = useRef(2);
  const [built, setBuilt] = useState(0);
  const [placing, setPlacing] = useState<string | null>(null);
  const placingRef = useRef<string | null>(null);
  placingRef.current = placing;
  const editRef = useRef<ChartEdit | undefined>(edit);
  editRef.current = edit;
  const pickRef = useRef(pick);
  pickRef.current = pick;
  const editKey = useMemo(() => JSON.stringify(edit?.lines ?? []), [edit]);
  // The reader's lines are always kept in view: read by the scale as it is drawn, so dragging one never rebuilds the chart.
  const keepRef = useRef<number[]>([]);
  keepRef.current = (edit?.lines ?? []).map((l) => l.price).filter((p): p is number => typeof p === "number");
  const [tip, setTip] = useState<{ x: number; y: number; level: ChartLevel } | null>(null);
  const [recenter, setRecenter] = useState(0);
  // A right-click copies the price under the pointer; a word at the pointer says so.
  const [copied, setCopied] = useState<{ x: number; y: number; text: string } | null>(null);
  const levelsKey = useMemo(() => JSON.stringify(levels), [levels]);
  // The levels as last given, read by the shading each time it is drawn.
  const levelsRef = useRef(levels);
  levelsRef.current = levels;
  // The pointer moving asks for one redraw a frame, however many moves arrive in it.
  const frameRef = useRef(0);
  const partialRef = useRef(false);
  const homeRef = useRef<() => void>(() => {});
  const marksKey = useMemo(() => JSON.stringify(marks ?? []), [marks]);
  const posRef = useRef(position);
  posRef.current = position;
  const drawRef = useRef(drawings);
  drawRef.current = drawings;
  // While a stop or target is dragged, the box follows the line, not the saved price.
  const dragRef = useRef<{ id: string; price: number } | null>(null);

  // The chart is built once for a symbol, timeframe and theme; new bars, levels and marks are laid on it in place,
  // so a price tick or a moved stop never rebuilds it or loses the reader's zoom.
  const docRef = useRef(doc);
  docRef.current = doc;
  const isLine = !!doc && (!!doc.line || !doc.o || !doc.h || !doc.l);
  const hasDoc = !!doc?.t?.length;
  const offRef = useRef(0);
  const pricesRef = useRef<{ p: number; level: ChartLevel }[]>([]);
  const linesRef = useRef<IPriceLine[]>([]);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const dataRef = useRef<CandleDoc | null>(null);
  /* Shading behind the candles, drawn on a layer over the chart from the prices the scale gives: redrawn when the view moves. */
  const bandsRef = useRef<HTMLDivElement | null>(null);
  const paintRef = useRef<() => void>(() => {});
  paintRef.current = () => {
    const layer = bandsRef.current;
    const series = seriesRef.current;
    const chart = chartRef.current;
    if (!layer || !series || !chart) return;
    const H = layer.clientHeight;
    const W = chart.timeScale().width();
    const y = (p: number) => series.priceToCoordinate(p);
    let html = "";
    for (const l of levelsRef.current) {
      if (!l.fill) continue;
      const a = y(l.price);
      if (a == null) continue;
      let top: number;
      let bottom: number;
      let bg: string;
      if (l.fill === "zone") {
        const b = typeof l.priceHigh === "number" ? y(l.priceHigh) : null;
        if (b == null || b === a) continue;
        top = Math.min(a, b);
        bottom = Math.max(a, b);
        bg = faded(l.color, (l.fillAlpha ?? 0.18) * (l.fade ?? 1));
      } else {
        top = l.fill === "above" ? 0 : a;
        bottom = l.fill === "above" ? a : H;
        bg = l.fill === "above" ? "linear-gradient(to top, rgba(38,166,154,0.2), rgba(38,166,154,0))" : "linear-gradient(to bottom, rgba(239,83,80,0.2), rgba(239,83,80,0))";
      }
      top = Math.max(0, top);
      bottom = Math.min(H, bottom);
      if (bottom - top < 1) continue;
      html += `<div style="position:absolute;left:0;width:${W}px;top:${top}px;height:${bottom - top}px;background:${bg}"></div>`;
    }
    // The trade's box: its time span across, entry to target in green and entry to stop in red.
    const pos = posRef.current;
    const d = docRef.current;
    if (pos && d?.t?.length) {
      const t = d.t;
      const n = t.length;
      const first = t.findIndex((x) => x >= pos.from - (d.tf || 0));
      let last = n - 1;
      if (pos.to != null) while (last > 0 && t[last] > pos.to) last--;
      const ts = chart.timeScale();
      const xf = first < 0 ? null : ts.logicalToCoordinate(first as never);
      // From the left edge of the opening bar to the right edge of the last, so a trade over in one bar still shows.
      const xa = xf == null ? null : xf - ts.options().barSpacing / 2;
      const xl = ts.logicalToCoordinate(last as never);
      const xb = xl == null ? null : xl + ts.options().barSpacing / 2;
      const ey = y(pos.entry);
      if (xa != null && xb != null && ey != null && xb > xa) {
        const left = Math.max(0, xa);
        const width = Math.min(W, xb) - left;
        const drag = dragRef.current;
        const at = (id: "stop" | "target") => (drag?.id === id ? drag.price : pos[id]);
        const box = (price: number | null | undefined, rgb: string, x0: number, w: number, fill: number, edge: string) => {
          const py = typeof price === "number" ? y(price) : null;
          if (py == null) return;
          const fy = y(boxFrom(pos, price as number)) ?? ey;
          const top = Math.max(0, Math.min(fy, py));
          const bottom = Math.min(H, Math.max(fy, py));
          if (bottom - top >= 1 && w > 1) html += `<div style="position:absolute;left:${x0}px;width:${w}px;top:${top}px;height:${bottom - top}px;background:rgba(${rgb},${fill});${edge}"></div>`;
        };
        // What it could have made: entry to the furthest price its way, out to when it got there.
        if (pos.best) {
          let bi = last;
          while (bi < n - 1 && t[bi] < pos.best.at) bi++;
          while (bi > 0 && t[bi] > pos.best.at) bi--;
          const xg = ts.logicalToCoordinate(bi as never);
          if (xg != null) {
            const right = Math.min(W, Math.max(xb, xg + ts.options().barSpacing / 2));
            box(pos.best.price, "178,181,190", left, right - left, 0.05, "border:1px dashed rgba(178,181,190,0.35)");
          }
        }
        box(at("target"), "178,181,190", left, width, 0.14, "box-shadow:inset 0 0 0 1px rgba(178,181,190,0.4)");
        // The bar a time falls in, as an x on the chart.
        const xAt = (sec: number): number | null => {
          let i = first < 0 ? 0 : first;
          while (i < n - 1 && t[i + 1] <= sec) i++;
          const x = ts.logicalToCoordinate(i as never);
          return x == null ? null : x - ts.options().barSpacing / 2;
        };
        const steps = pos.stops && pos.stops.length > 1 && drag?.id !== "stop" ? pos.stops : null;
        if (steps) {
          // A moved stop: each stop drawn from its time to the next move, so the zone steps up (or down) where it was moved.
          steps.forEach((s, i) => {
            const xs = i === 0 ? left : xAt(s.from);
            const xe = i + 1 < steps.length ? xAt(steps[i + 1].from) : left + width;
            if (xs == null || xe == null) return;
            const a = Math.max(left, xs);
            const b = Math.min(left + width, xe);
            const last = i === steps.length - 1;
            box(s.price, "41,98,255", a, b - a, last ? 0.2 : 0.1, last ? "box-shadow:inset 0 0 0 1px rgba(41,98,255,0.5)" : "border-bottom:1px dashed rgba(41,98,255,0.5);border-top:1px dashed rgba(41,98,255,0.5)");
          });
        } else box(at("stop"), "41,98,255", left, width, 0.2, "box-shadow:inset 0 0 0 1px rgba(41,98,255,0.5)");
        // The range he enters between.
        const r1 = pos.range ? y(pos.range.hi) : null;
        const r2 = pos.range ? y(pos.range.lo) : null;
        if (r1 != null && r2 != null) {
          const top = Math.max(0, r1);
          const h = Math.min(H, r2) - top;
          if (h >= 1 && width > 1) html += `<div style="position:absolute;left:${left}px;width:${width}px;top:${top}px;height:${h}px;background:rgba(178,181,190,${pos.ahead ? 0.22 : 0.12});border:1px ${pos.ahead ? "solid" : "dashed"} rgba(178,181,190,${pos.ahead ? 0.9 : 0.45})"></div>`;
        }
        // The coach's management, tagged at its time and price.
        for (const g of pos.tags ?? []) {
          const gx = xAt(g.at);
          const gy = y(g.price);
          if (gx == null || gy == null || gx < 0 || gx > W || gy < 0 || gy > H) continue;
          const cx = gx + ts.options().barSpacing / 2;
          const esc = g.text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
          html += `<div title="${esc}" style="position:absolute;pointer-events:auto;left:${cx - 4}px;top:${gy - 4}px;width:8px;height:8px;border-radius:9999px;background:${g.color}"></div>`;
        }
        if (!(pos.range && pos.ahead) && width > 1 && ey >= 0 && ey <= H) html += `<div style="position:absolute;left:${left}px;width:${width}px;top:${ey - 0.5}px;height:1px;background:rgba(178,181,190,0.9)"></div>`;
      }
    }
    // The coach's own drawings, at their times and prices. A time between bars falls between them; one past the
    // last bar is carried on at the bar spacing, so a projected path reaches into the space ahead.
    const dr = drawRef.current;
    if (dr?.length && d?.t?.length) {
      const t = d.t;
      const n = t.length;
      const ts = chart.timeScale();
      const sp = ts.options().barSpacing;
      const tf = d.tf || (n > 1 ? t[1] - t[0] : 900);
      const xOf = (sec: number): number | null => {
        let i: number;
        let frac: number;
        if (sec >= t[n - 1]) {
          i = n - 1;
          frac = (sec - t[n - 1]) / tf;
        } else if (sec <= t[0]) {
          i = 0;
          frac = (sec - t[0]) / tf;
        } else {
          let lo = 0;
          let hi = n - 1;
          while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (t[mid] <= sec) lo = mid;
            else hi = mid - 1;
          }
          i = lo;
          frac = (sec - t[lo]) / Math.max(1, t[lo + 1] - t[lo]);
        }
        const x = ts.logicalToCoordinate(i as never);
        return x == null ? null : x + frac * sp;
      };
      const esc = (x: string) => x.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
      let svg = "";
      let labels = "";
      for (const g of dr) {
        const pts = g.points.map((q) => ({ x: xOf(q.time), y: y(q.price) }));
        if (pts.some((q) => q.x == null || q.y == null)) continue;
        const P = pts as { x: number; y: number }[];
        const dash = g.dashed ? ' stroke-dasharray="5 4"' : "";
        if (g.kind === "box") {
          const x0 = Math.min(P[0].x, P[1].x);
          const y0 = Math.min(P[0].y, P[1].y);
          svg += `<rect x="${x0}" y="${y0}" width="${Math.abs(P[1].x - P[0].x)}" height="${Math.abs(P[1].y - P[0].y)}" fill="${g.color}" fill-opacity="0.12" stroke="${g.color}" stroke-opacity="0.7"${dash}/>`;
        } else if (g.kind === "text") {
          svg += `<circle cx="${P[0].x}" cy="${P[0].y}" r="2.5" fill="${g.color}"/>`;
        } else {
          let line = P;
          if (g.kind === "ray" && P[1].x !== P[0].x) {
            // Carried on past its second point to the right edge.
            const k = (P[1].y - P[0].y) / (P[1].x - P[0].x);
            line = [P[0], { x: W, y: P[0].y + k * (W - P[0].x) }];
          }
          svg += `<polyline points="${line.map((q) => `${q.x},${q.y}`).join(" ")}" fill="none" stroke="${g.color}" stroke-width="1.5"${dash}/>`;
          if (g.kind === "arrow" || g.kind === "path") {
            const a = line[line.length - 2];
            const b = line[line.length - 1];
            const ang = Math.atan2(b.y - a.y, b.x - a.x);
            const hd = (s: number) => `${b.x - 8 * Math.cos(ang + s)},${b.y - 8 * Math.sin(ang + s)}`;
            svg += `<polygon points="${b.x},${b.y} ${hd(0.45)} ${hd(-0.45)}" fill="${g.color}"/>`;
          }
        }
        if (g.label) {
          // The label at the drawing's last point (a box's top left), in the drawing's colour.
          const at = g.kind === "box" ? { x: Math.min(P[0].x, P[1].x), y: Math.min(P[0].y, P[1].y) } : P[P.length - 1];
          if (at.x >= 0 && at.x <= W && at.y >= 0 && at.y <= H) labels += `<div style="position:absolute;left:${at.x + 4}px;top:${at.y - 16}px;font-size:10px;line-height:14px;white-space:nowrap;color:${g.color};text-shadow:0 0 2px rgba(0,0,0,0.6)">${esc(g.label)}</div>`;
        }
      }
      if (svg) html += `<svg style="position:absolute;left:0;top:0;overflow:visible" width="${W}" height="${H}">${svg}</svg>`;
      html += labels;
    }
    if (layer.innerHTML !== html) layer.innerHTML = html;
  };
  const posKey = useMemo(() => JSON.stringify(position ?? null), [position]);
  useEffect(() => {
    dragRef.current = null;
    requestAnimationFrame(() => paintRef.current());
  }, [posKey]);
  const drawKey = useMemo(() => JSON.stringify(drawings ?? null), [drawings]);
  useEffect(() => {
    requestAnimationFrame(() => paintRef.current());
  }, [drawKey]);
  const toBars = (d: CandleDoc, line: boolean) => {
    const T = (t: number) => (t + offRef.current) as UTCTimestamp;
    return line ? d.t.map((t, i) => ({ time: T(t), value: d.c[i] })) : d.t.map((t, i) => ({ time: T(t), open: (d.o as number[])[i], high: (d.h as number[])[i], low: (d.l as number[])[i], close: d.c[i] }));
  };

  useEffect(() => {
    const host = hostRef.current;
    const doc = docRef.current;
    if (!host || !doc?.t?.length) return;
    const colors = palette(host);
    const daily = doc.tf >= 86400;
    // The reader's own clock, as on every other chart they look at.
    const off = daily ? 0 : -new Date().getTimezoneOffset() * 60;
    offRef.current = off;
    const chart = createChart(host, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: colors.bg }, textColor: colors.text, fontFamily: PRICE_FONT, fontSize: 11 },
      grid: { vertLines: { color: colors.grid }, horzLines: { color: colors.grid } },
      rightPriceScale: { borderColor: colors.grid, scaleMargins: { top: 0.12, bottom: 0.12 } },
      timeScale: { borderColor: colors.grid, timeVisible: !daily, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
    });
    chartRef.current = chart;
    const lastC = doc.c[doc.c.length - 1];
    const digits = Math.min(8, Math.max(2, 3 - Math.floor(Math.log10(Math.max(1e-12, lastC)))));
    const priceFormat = { type: "price" as const, precision: digits, minMove: 1 / 10 ** digits };
    digitsRef.current = digits;
    baseDigitsRef.current = digits;
    const line = isLine;
    const series = line
      ? chart.addSeries(LineSeries, { color: colors.text, lineWidth: 2, priceFormat })
      : chart.addSeries(CandlestickSeries, { upColor: colors.up, downColor: colors.down, borderUpColor: colors.up, borderDownColor: colors.down, wickUpColor: colors.up, wickDownColor: colors.down, priceFormat });
    seriesRef.current = series as ISeriesApi<SeriesType>;
    (series as any).setData(toBars(doc, line));
    dataRef.current = doc;
    linesRef.current = [];
    markersRef.current = line ? null : createSeriesMarkers(series as ISeriesApi<SeriesType>, []);

    // The visible candles set the scale; only levels close to them are pulled in, so a far one never squashes the view.
    series.applyOptions({
      autoscaleInfoProvider: (base: () => AutoscaleInfo | null) => {
        const r = base();
        if (!r?.priceRange) return r;
        const lo = r.priceRange.minValue;
        const hi = r.priceRange.maxValue;
        const pad = (hi - lo) * 0.6;
        const near = [...pricesRef.current.filter((x) => x.level.keep || (x.p >= lo - pad && x.p <= hi + pad)).map((x) => x.p), ...keepRef.current];
        return near.length ? { priceRange: { minValue: Math.min(lo, ...near), maxValue: Math.max(hi, ...near) }, margins: r.margins } : r;
      },
    });

    // The shading follows the view: panned, zoomed or resized.
    // Once a frame at most: a zoom reports the range several times between two frames.
    const askPaint = () => {
      if (!frameRef.current)
        frameRef.current = requestAnimationFrame(() => {
          frameRef.current = 0;
          paintRef.current();
        });
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(askPaint);
    chart.timeScale().subscribeSizeChange(askPaint);
    chart.subscribeCrosshairMove((prm) => {
      askPaint();
      const prices = pricesRef.current;
      if (!prices.some((x) => x.level.tip)) return;
      if (!prm.point) return setTip((was) => (was ? null : was));
      let best: { p: number; level: ChartLevel } | null = null;
      let bd = 7;
      prices.forEach((x) => {
        const y = series.priceToCoordinate(x.p);
        if (y == null || !x.level.tip) return;
        const d = Math.abs(y - prm.point!.y);
        if (d < bd) {
          bd = d;
          best = x;
        }
      });
      if (!best) return setTip((was) => (was ? null : was));
      const W = host.clientWidth;
      const tw = Math.min(260, W - 16);
      const x = prm.point.x + 14 + tw > W - 60 ? prm.point.x - 14 - tw : prm.point.x + 14;
      setTip({ x: Math.max(4, x), y: Math.max(4, Math.min(prm.point.y - 10, host.clientHeight - 110)), level: (best as { level: ChartLevel }).level });
    });

    // Where the chart opens: from the trade's start when there is one, else the last stretch of bars.
    homeRef.current = () => {
      const d = docRef.current;
      if (!d?.t?.length) return;
      const n = d.t.length;
      if (from && from < d.t[n - 1] && from > d.t[0]) {
        const i = Math.max(0, d.t.findIndex((t) => t >= from) - Math.round(TF_VIEW[tf] / 8));
        chart.timeScale().setVisibleLogicalRange({ from: i, to: n + 3 });
      } else if (n > TF_VIEW[tf]) chart.timeScale().setVisibleLogicalRange({ from: n - TF_VIEW[tf], to: n + 3 });
      else chart.timeScale().fitContent();
    };
    homeRef.current();
    partialRef.current = partial;
    // A click places the line being placed, at the price under the pointer.
    chart.subscribeClick((prm) => {
      if (pickRef.current?.active && prm.point && prm.time != null) {
        const p = series.coordinateToPrice(prm.point.y);
        if (p != null) pickRef.current.onPick((prm.time as number) - off, Number((p as number).toFixed(digitsRef.current)));
        return;
      }
      const id = placingRef.current;
      if (!id || !prm.point) return;
      const p = series.coordinateToPrice(prm.point.y);
      if (p == null) return;
      setPlacing(null);
      editRef.current?.onSet(id, Number((p as number).toFixed(digitsRef.current)));
    });
    setBuilt((n) => n + 1);
    return () => {
      chartRef.current = null;
      seriesRef.current = null;
      markersRef.current = null;
      linesRef.current = [];
      dataRef.current = null;
      setTip(null);
      chart.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasDoc, isLine, symbol, theme, tf, from, recenter]);

  /* New bars on the chart as it stands: the view stays where the reader left it. */
  useEffect(() => {
    const series = seriesRef.current;
    if (!series || !doc?.t?.length || dataRef.current === doc) return;
    const prev = dataRef.current;
    dataRef.current = doc;
    // Only the last bar changed or one was added: update it alone, the cheapest change there is.
    const bars = toBars(doc, isLine);
    // The series takes an update only for its last bar or a later one: anything else is drawn afresh.
    const lastDrawn = prev?.t[prev.t.length - 1];
    const before = doc.t[doc.t.length - (doc.t.length > (prev?.t.length ?? 0) ? 2 : 1)];
    if (prev && prev.t.length && doc.t.length >= prev.t.length && doc.t.length - prev.t.length <= 1 && doc.t[0] === prev.t[0] && before === lastDrawn) {
      // A bar was added: the one before it may have closed differently from what was drawn.
      try {
        if (doc.t.length > prev.t.length && bars.length >= 2) (series as any).update(bars[bars.length - 2]);
        (series as any).update(bars[bars.length - 1]);
      } catch {
        // The chart held a later bar than these: drawn whole instead.
        (series as any).setData(bars);
      }
    } else {
      (series as any).setData(bars);
      // The folded quarter hours gave way to the real bars, many more of them: the view opens on them afresh.
      if (partialRef.current && !partial) homeRef.current();
    }
    partialRef.current = partial;
    requestAnimationFrame(() => paintRef.current());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc]);

  /* The levels and the marks, redrawn on the chart as it stands. */
  useEffect(() => {
    const series = seriesRef.current;
    if (!series || !doc?.t?.length) return;
    linesRef.current.forEach((l) => {
      try {
        series.removePriceLine(l);
      } catch {
        /* gone with an old series */
      }
    });
    linesRef.current = [];
    const drawn = JSON.parse(levelsKey) as ChartLevel[];
    // Enough decimals for the levels too: a coach's 1.0835 on a chart priced to three places read as 1.084.
    // At most two places past the chart's own, and from the price rounded to ten figures, so a float's long tail is not read as precision.
    const decimals = (p: number) => (String(Number(p.toPrecision(10))).split(".")[1] ?? "").length;
    const need = Math.min(8, baseDigitsRef.current + 2, Math.max(digitsRef.current, ...drawn.flatMap((l) => [l.price, l.priceHigh]).map((p) => (typeof p === "number" ? decimals(p) : 0))));
    if (need > digitsRef.current) {
      digitsRef.current = need;
      series.applyOptions({ priceFormat: { type: "price", precision: need, minMove: 1 / 10 ** need } });
    }
    const prices: { p: number; level: ChartLevel }[] = [];
    drawn.forEach((l) => {
      const style = l.dotted ? LineStyle.Dotted : l.dashed ? LineStyle.Dashed : LineStyle.Solid;
      [l.price, l.priceHigh].forEach((p, i) => {
        if (typeof p !== "number" || (i === 1 && p === l.price)) return;
        const a = l.strong ? 1 : (l.fade ?? 1);
        linesRef.current.push(series.createPriceLine({ price: p, color: faded(l.color, a), lineWidth: l.strong ? 2 : 1, lineStyle: style, lineVisible: !l.bare, axisLabelVisible: a >= 0.45, title: i || a < 0.65 || l.bare ? "" : l.title }));
        prices.push({ p, level: l });
      });
    });
    pricesRef.current = prices;
    // After the scale has taken the new levels in.
    requestAnimationFrame(() => paintRef.current());
    /* Marks sit on the bar they fell in, one a bar and word. */
    const m = markersRef.current;
    if (m) {
      const t = doc.t;
      // The bar a time falls in: the last one that starts at or before it.
      const barAt = (ts: number): number | null => {
        let lo = 0;
        let hi = t.length - 1;
        if (ts < t[0]) return null;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (t[mid] <= ts) lo = mid;
          else hi = mid - 1;
        }
        return t[lo];
      };
      const seen = new Set<number>();
      const out: SeriesMarker<Time>[] = [];
      (JSON.parse(marksKey) as ChartMark[]).forEach((mk) => {
        const b = barAt(mk.time);
        // One mark a candle: two levels touched on the same bar would print their words over each other.
        if (b == null || seen.has(b)) return;
        seen.add(b);
        out.push({ time: (b + offRef.current) as UTCTimestamp, position: mk.from === "below" ? "belowBar" : "aboveBar", color: mk.color, shape: mk.from === "below" ? "arrowUp" : mk.from === "above" ? "arrowDown" : "circle", text: mk.text ?? "" });
      });
      m.setMarkers(out.sort((a, b) => (a.time as number) - (b.time as number)));
    }
  }, [levelsKey, marksKey, built, doc]);

  /* A right-click on the chart copies the price under the pointer, as many decimals as the chart shows. */
  useEffect(() => {
    const host = hostRef.current;
    const series = seriesRef.current;
    if (!host || !series) return;
    let timer = 0;
    const onMenu = (e: MouseEvent) => {
      const r = host.getBoundingClientRect();
      const y = e.clientY - r.top;
      const p = series.coordinateToPrice(y);
      if (p == null) return;
      e.preventDefault();
      const text = (p as number).toFixed(digitsRef.current);
      void copyText(text).then((ok) => {
        setCopied({ x: e.clientX - r.left, y, text: ok ? `Copied ${text}` : "Copy failed" });
        window.clearTimeout(timer);
        timer = window.setTimeout(() => setCopied(null), 1500);
      });
    };
    host.addEventListener("contextmenu", onMenu);
    return () => {
      host.removeEventListener("contextmenu", onMenu);
      window.clearTimeout(timer);
    };
  }, [built]);

  /* The reader's own lines: drawn on the chart as it stands, so moving one never rebuilds the chart or loses the view. */
  useEffect(() => {
    const series = seriesRef.current;
    const host = hostRef.current;
    const chart = chartRef.current;
    if (!series || !host || !chart) return;
    const lines = (JSON.parse(editKey) as EditLine[]).filter((l) => typeof l.price === "number");
    const drawn: { l: EditLine; pl: IPriceLine; price: number }[] = lines.map((l) => ({
      l,
      price: l.price as number,
      pl: series.createPriceLine({ price: l.price as number, color: l.color, lineWidth: 2, lineStyle: l.dashed ? LineStyle.Dashed : LineStyle.Solid, lineVisible: !l.bare, axisLabelVisible: true, title: l.bare ? "" : `${l.title} ↕` }),
    }));
    if (!drawn.length) return () => undefined;
    let drag: (typeof drawn)[number] | null = null;
    // The chart can be rebuilt (a new timeframe, new data) before this effect is: a handler on the old one does nothing.
    const gone = () => seriesRef.current !== series;
    const yOf = (e: PointerEvent) => e.clientY - host.getBoundingClientRect().top;
    const near = (y: number) => {
      if (gone()) return null;
      let best: (typeof drawn)[number] | null = null;
      let bd = 7;
      drawn.forEach((d) => {
        const c = series.priceToCoordinate(d.price);
        if (c != null && Math.abs(c - y) < bd) {
          bd = Math.abs(c - y);
          best = d;
        }
      });
      return best as (typeof drawn)[number] | null;
    };
    const down = (e: PointerEvent) => {
      if (placingRef.current || gone()) return;
      const hit = near(yOf(e));
      if (!hit) return;
      drag = hit;
      e.preventDefault();
      e.stopPropagation();
      host.setPointerCapture?.(e.pointerId);
      chart.applyOptions({ handleScroll: false, handleScale: false });
    };
    const move = (e: PointerEvent) => {
      if (gone()) return;
      const y = yOf(e);
      if (!drag) {
        host.style.cursor = placingRef.current ? "crosshair" : near(y) ? "ns-resize" : "";
        return;
      }
      e.stopPropagation();
      const p = series.coordinateToPrice(y);
      if (p == null) return;
      drag.price = Number((p as number).toFixed(digitsRef.current));
      drag.pl.applyOptions({ price: drag.price });
      dragRef.current = { id: drag.l.id, price: drag.price };
      paintRef.current();
    };
    const up = (e: PointerEvent) => {
      if (!drag) return;
      if (gone()) {
        drag = null;
        return;
      }
      e.stopPropagation();
      const d = drag;
      drag = null;
      chart.applyOptions({ handleScroll: true, handleScale: true });
      // The box keeps the dragged price until the saved one comes back.
      if (d.price !== d.l.price) {
        const kept = editRef.current?.onSet(d.l.id, d.price);
        // Not kept: the line and the box go back to the saved price.
        if (kept && typeof (kept as Promise<unknown>).then === "function")
          void (kept as Promise<boolean | void>).then((ok) => {
            if (ok !== false || gone()) return;
            dragRef.current = null;
            try {
              if (d.l.price != null) d.pl.applyOptions({ price: d.l.price });
            } catch {
              /* the line was already redrawn */
            }
            paintRef.current();
          });
      } else dragRef.current = null;
    };
    /** A drag the browser took away (a touch turned into a scroll, a lost pointer): the line goes back, pan and zoom come back. */
    const cancel = () => {
      if (!drag) return;
      const d = drag;
      drag = null;
      dragRef.current = null;
      if (gone()) return;
      chart.applyOptions({ handleScroll: true, handleScale: true });
      try {
        if (d.l.price != null) d.pl.applyOptions({ price: d.l.price });
      } catch {
        /* the line was already redrawn */
      }
      paintRef.current();
    };
    host.addEventListener("pointerdown", down, true);
    host.addEventListener("pointermove", move, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", cancel, true);
    return () => {
      host.removeEventListener("pointerdown", down, true);
      host.removeEventListener("pointermove", move, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", cancel, true);
      // Torn down mid-drag (the lines were redrawn under it): pan and zoom are not left off.
      if (drag && chartRef.current === chart) chart.applyOptions({ handleScroll: true, handleScale: true });
      drag = null;
      host.style.cursor = "";
      // A chart already removed takes its lines with it; touching them would queue a paint on a dead chart.
      if (chartRef.current !== chart) return;
      drawn.forEach((d) => {
        try {
          series.removePriceLine(d.pl);
        } catch {
          /* the chart went first */
        }
      });
    };
  }, [editKey, built]);

  const upd = doc ? (doc.updatedAt ?? doc.t[doc.t.length - 1] + doc.tf) : null;
  const said = doc
    ? [
        `${TF_NAME[tf]} ${doc.line ? "closes" : "candles"}${upd ? ` to ${updatedText(new Date(upd * 1000))}` : ""}${doc.tf >= 86400 ? "" : `, ${ZONE}`}.`,
        partial ? "Built from the 15-minute data, so it covers about the last 10 days." : "",
        note ?? candles?.note ?? "",
      ]
        .filter(Boolean)
        .join(" ")
    : "";

  return (
    <div data-testid={testId ?? `call-chart-${symbol}`} className="min-w-0">
      <div className="mb-1 flex flex-wrap items-center justify-end gap-0.5 max-sm:[&_button]:min-h-8 max-sm:[&_button]:min-w-8">
        {edit && (
          <span className="mr-auto flex flex-wrap items-center gap-1">
            {edit.lines.map((l) => (
              <span key={l.id} className="inline-flex items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => setPlacing(placing === l.id ? null : l.id)}
                  aria-pressed={placing === l.id}
                  className="rounded border px-1.5 py-0.5 text-[11px] font-medium hover:bg-secondary aria-pressed:bg-secondary"
                  style={{ borderColor: l.color, color: l.color }}
                  data-testid={`button-place-${l.id}`}
                >
                  {placing === l.id ? "Click the chart…" : typeof l.price === "number" ? `Move ${l.title}` : l.place}
                </button>
                {typeof l.price === "number" && l.removable && (
                  <button type="button" onClick={() => edit.onSet(l.id, null)} title={`Take your ${l.title} away`} className="rounded px-1 text-[11px] text-muted-foreground hover:text-foreground" data-testid={`button-clear-${l.id}`}>
                    ×
                  </button>
                )}
              </span>
            ))}
          </span>
        )}
        {extra && <span className="mr-auto flex min-w-0 flex-wrap items-center gap-1">{extra}</span>}
        <span className="flex max-w-full flex-wrap items-center gap-0.5" role="group" aria-label={`${symbol} chart timeframe`}>
          {TFS.map((x) => (
            <button key={x} title={original===x ? "Coach’s chart interval" : undefined} type="button" onClick={() => setTf(x)} aria-pressed={tf === x} className={`min-h-7 border-b-2 px-1 py-0.5 font-mono text-xs focus-visible:outline-ring sm:px-1.5 ${tf === x ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}>
              {x === "1d" ? "1D" : x}{x===original && <span className="text-amber-500" aria-label="Coach’s interval"> ·</span>}
            </button>
          ))}
        </span>
        <button type="button" onClick={() => setRecenter((n) => n + 1)} title="Back to the latest candles" className="ml-1 min-h-7 rounded px-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground">
          Recenter
        </button>
      </div>
      {doc?.t?.length ? (
        <div className="relative">
          <div ref={hostRef} style={{ height }} className="w-full overflow-hidden rounded-md border border-border" />
          <div ref={bandsRef} aria-hidden className="pointer-events-none absolute inset-x-0 top-0 z-[2] overflow-hidden rounded-md" style={{ height }} />
          {copied && (
            <div className="pointer-events-none absolute z-10 rounded bg-primary px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-primary-foreground" style={{ left: copied.x + 8, top: Math.max(0, copied.y - 24) }} data-testid="chart-copied">
              {copied.text}
            </div>
          )}
          {tip?.level.tip && (
            <div className="pointer-events-none absolute z-10 flex max-w-[260px] flex-col gap-0.5 rounded-md border border-border bg-popover px-2 py-1.5 text-[11px] shadow-md" style={{ left: tip.x, top: tip.y }}>
              {tip.level.tip.who && (
                <span className="flex items-center gap-1.5 font-medium">
                  <span className="h-2 w-2 rounded-full" style={{ background: tip.level.color }} />
                  {tip.level.tip.who}
                </span>
              )}
              <span className="text-foreground">{tip.level.tip.label ?? tip.level.title}</span>
              {tip.level.tip.note && <span className="text-muted-foreground">{tip.level.tip.note}</span>}
              {tip.level.tip.outcome && <span className={TONE[tip.level.tip.tone ?? ""] ?? "text-muted-foreground"}>{tip.level.tip.outcome}</span>}
            </div>
          )}
        </div>
      ) : (
        <div style={{ height }} className="flex w-full items-center justify-center rounded-md border border-dashed border-border px-4 text-center text-xs text-muted-foreground">
          {tf !== "15m" && other.isLoading ? `Loading ${TF_NAME[tf].toLowerCase()} candles…` : (other.data?.error ?? `No price feed for ${symbol} yet, so its levels are not shown.`)}
        </div>
      )}
      {said && <p className="mt-1 text-[11px] text-muted-foreground">{said}</p>}
    </div>
  );
}

/**
 * A chart is built when it comes near the screen, not before: the desk can hold a dozen of them, and building
 * every one at once, most of them below the fold, held up the first paint. Once built it stays.
 */
export default function CallChart(props: Parameters<typeof CallChartNow>[0]) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (near || !ref.current) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), { rootMargin: "400px 0px" });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [near]);
  if (near) return <CallChartNow {...props} />;
  return <div ref={ref} data-testid={props.testId ?? `call-chart-${props.symbol}`} className="min-w-0" style={{ height: (props.height ?? 300) + 48 }} aria-busy="true" />;
}
