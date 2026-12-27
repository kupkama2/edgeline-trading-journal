/**
 * Drawing tools on a candle chart: fib, trend line, horizontal line, box,
 * long and short position, with the TradingView feel (placement, anchors,
 * drag, magnet) from lightweight-charts-drawing.
 *
 * Drawings belong to a symbol, not to a timeframe: a fib drawn on the 4h is
 * still there on the 15m, as on TradingView. They are kept in this browser,
 * per account, and saved on every change.
 *
 * The fib starts as the owner's: his six levels (0.382, 0.618, 0.66, 0.7275,
 * 0.757, 0.786), orange, thin, ratios in the Levels menu, no 0/1 lines and no
 * trend line (the anchors show on hover). Any drawing can still be restyled.
 */
import { afterMove } from "@/lib/after-move";
import { useEffect, useRef, useState } from "react";
import { CrosshairMode, LineStyle, type IChartApi, type ISeriesApi } from "lightweight-charts";
// Types only here: the library itself (about 230 KB) is fetched when a chart with drawings opens, so the
// journal's other trade charts, which share this file, never download it.
import type { DrawingKind, DrawingManager } from "lightweight-charts-drawing";
type DrawingLib = typeof import("lightweight-charts-drawing");
import { positionOf } from "@shared/setup-facts";
import { POS_BLUE, POS_GREY, swapOldPositionColours } from "@/lib/position-colours";
import { ChevronRight, Copy, DollarSign, Ellipsis, Lock, LockOpen, Trash2 } from "lucide-react";
import { scopedKey } from "@/lib/scoped-storage";
import { DRAWINGS_EVENT } from "@/lib/chat-drawings";
import { CHART_STATE_EVENT } from "@/lib/chart-sync";
import { addToolHost, useFavourites } from "@/lib/favorites";
import { defaultStyleOf, deleteTemplate, saveTemplate, setDefaultStyle, useDefaultStyles, useTemplates, type Template } from "@/lib/drawing-templates";
import { EMOJI, groupOf, ICONS_GROUP, moveTool, noteTool, setDrawMode, setToolBar, stretchOf, toolOf, topOf, useDrawMode, useLastTools, useToolBar } from "@/lib/draw-tools";
import { chartMode, setChartMode, useChartMode, useZoomed, zoomOut } from "@/lib/chart-mode";
import { ICONS } from "@/components/chart/tool-icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { applyTemplate, dashOf, hasStroke, isLine, LABEL_KINDS, leveled, setDash, setSwatch, setWidth, swatches, switches, TEXT_KINDS, widthOf, widthsOf, type Style } from "@/lib/drawing-style";
import { GroupMenu, LevelsMenu, LineMenu, MoreMenu, SwatchMenu, TemplateMenu, TextMenu, ToolsMenu } from "@/components/chart/drawing-panel";
import { FIB_BANDS, liveAlertsOf, liveFibs, sameBand, untilOf, useCreateRule, usePatchFib, useRules, useStopRule, type RuleView } from "@/lib/terminal-rules";
import { useToast } from "@/hooks/use-toast";
import { ZoneShade, type Seg } from "@/components/chart/shades";
import { fibForward } from "@shared/fib-forward";

/**
 * His fib, as his TradingView "Bull Fib Area" / "Bear Fib Area" templates:
 * faint level lines without coefficient labels, no 0/1 lines and no trend
 * line, the golden pocket (0.618 to 0.66) shaded strongest at 0.618 and the
 * deep pocket (0.7275 to 0.786) shaded strongest at 0.786, the gap between
 * them left clear. Drawn upward it is orange (support), downward blue.
 *
 * The library fills the band under each level with that level's colour, so
 * the shading is made the way his TradingView template makes it: extra levels
 * that carry only a fill colour (a gradient in steps), and levels a hair
 * below the real ones with no colour at all, so a real line's colour does not
 * spill into the band beneath it. The six real levels stay editable in Levels.
 */
export const FIB_MAIN = [0.382, 0.618, 0.66, 0.7275, 0.757, 0.786];
const ORANGE = "255,152,0";
const BLUE = "76,141,255";

type Lvl = { coeff: number; color: string; visible: boolean; width?: number; style?: "solid" | "dashed" | "dotted" };
export function fibLevels(rgb: string): Lvl[] {
  const c = (a: number) => `rgba(${rgb},${a})`;
  // A shading step: its colour fills the band under it; its own line is too thin to see.
  const step = (coeff: number, a: number): Lvl => ({ coeff, color: c(a), visible: true, width: 0.01 });
  const clear = (coeff: number): Lvl => step(coeff, 0);
  const out: Lvl[] = [{ coeff: 0, color: "#787B86", visible: false }, { coeff: 1, color: "#787B86", visible: false }];
  const line = (coeff: number, a: number) => out.push({ coeff, color: c(a), visible: true, width: 1 });
  line(0.382, 0.4);
  // Golden pocket: 4 steps fading from 0.618 to 0.66.
  out.push(clear(0.6179));
  line(0.618, 0.6);
  [0.2, 0.15, 0.11, 0.07].forEach((a, i) => out.push(step(0.618 + (0.042 * (i + 1)) / 4 - (i === 3 ? 0.0001 : 0), a)));
  line(0.66, 0.3);
  // The gap 0.66 to 0.7275 stays clear.
  out.push(clear(0.7274));
  line(0.7275, 0.38);
  // Deep pocket: 8 steps strengthening toward 0.786, with 0.757 inside it.
  const deep = [0.05, 0.07, 0.09, 0.11, 0.14, 0.17, 0.2, 0.24];
  deep.forEach((a, i) => {
    let coeff = 0.7275 + (0.0585 * (i + 1)) / 8;
    if (Math.abs(coeff - 0.757) < 0.003) coeff = 0.7569;
    if (i === 7) coeff = 0.7859;
    out.push(step(coeff, a));
  });
  line(0.757, 0.4);
  line(0.786, 0.6);
  return out.sort((a, b) => a.coeff - b.coeff);
}

const DASHES: Record<string, number[]> = { solid: [], dashed: [5, 4], dotted: [1.5, 3] };

/** Lines and text drawn by hand: a light grey that reads on the dark chart (and the light one), as the box. */
const LINE_GREY = "#9598A1";
const TEXT_GREY = "#B2B5BE";

const GREY_LINES = new Set<string>(["ray", "arrow", "vertical-line", "extended-line", "info-line", "trend-angle", "horizontal-ray", "cross-line"]);

const isBear = (d: { points: { price: number }[] }) => d.points.length >= 2 && d.points[1].price < d.points[0].price;

let defaultsSet = false;
/*
 * The drawing library writes its numbers with toLocaleString, on every frame of a move, for every label of every
 * trade box. The same text, from one formatter kept per number of decimals.
 */
const grouped = new Map<number, Intl.NumberFormat>();
const fastNumber = (value: number, digits: number, group: boolean): string => {
  const abs = Math.abs(value);
  let text: string;
  if (group) {
    let f = grouped.get(digits);
    if (!f) grouped.set(digits, (f = new Intl.NumberFormat("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })));
    text = f.format(abs);
  } else text = abs.toFixed(digits);
  return value < 0 ? `\u2212${text}` : text;
};
const fastFormat = {
  formatNumber: fastNumber,
  formatPercent: (value: number, digits: number) => `${fastNumber(value, digits, false)}%`,
  formatVolume: (value: number) => {
    for (const [n, unit] of [[1e9, " B"], [1e6, " M"], [1e3, " K"]] as const) if (Math.abs(value) >= n) return `${Number((value / n).toFixed(2))}${unit}`;
    return String(Math.round(value));
  },
};

/**
 * The labels the library words worse than they need to be; undefined leaves its own. A drawn trade says how far the
 * target and the stop are and what it pays for its risk: the library adds an amount and a quantity worked out from an
 * account of 1000 it made up (on BTC the quantity read 0). A measured move loses its count of ticks (369047 on BTC),
 * and a regression's fit its sixteen decimals.
 */
export function plainLabel(l: { id: string; text?: string; distance?: number; percent?: number; ratio?: number; digits?: number; r?: number }): string | undefined {
  if (l.id === "position-middle") return l.ratio == null ? undefined : `${Number(l.ratio.toFixed(2))}R`;
  if (l.id === "position-target" || l.id === "position-stop") return l.distance == null || l.percent == null ? undefined : `${fastNumber(l.distance, l.digits ?? 2, true)} (${l.percent.toFixed(2)}%)`;
  if (l.id === "price-range") return l.text?.replace(/%\),? [\u2212\d,.-]+$/, "%)");
  if (l.id === "pearson") return l.r?.toFixed(2);
  return undefined;
}

function setDefaults({ setDefaultStyleOverride, factoryStyleFor, volumeProfileDefaults }: DrawingLib) {
  if (defaultsSet) return;
  defaultsSet = true;
  ownStyle = (kind) => {
    if (kind === "fixed-range-volume-profile") {
      // His "Grey VP" drawing template on TradingView: total volume in faint grey, the value area (65%) a step
      // stronger, an orange POC and blue VAH / VAL, 500 rows, the histogram 10% of the box wide from the left.
      const base = factoryStyleFor(kind);
      return {
        ...base,
        vp: {
          ...volumeProfileDefaults(kind),
          rowsLayout: "rows",
          rows: 500,
          volume: "total",
          vaVolume: 65,
          percentWidth: 10,
          placement: "left",
          upColor: "rgba(140, 144, 156, 0.14)",
          downColor: "rgba(140, 144, 156, 0.14)",
          vaUpColor: "rgba(160, 164, 176, 0.28)",
          vaDownColor: "rgba(160, 164, 176, 0.28)",
          poc: { visible: true, color: "rgba(255, 152, 0, 0.8)", width: 2, style: "solid" },
          vah: { visible: true, color: "rgba(91, 156, 246, 0.6)", width: 2, style: "solid" },
          val: { visible: true, color: "rgba(91, 156, 246, 0.6)", width: 2, style: "solid" },
          boxColor: "rgba(160, 164, 176, 0)",
        },
      };
    }
    if (kind === "anchored-vwap") {
      // His VWAP: blue #2962FF, dotted, 2 px, typical price, no bands.
      const base = factoryStyleFor(kind);
      const off = [1, 2, 3].map(() => ({ visible: false, color: "#2962FF", width: 1, style: "solid" as const }));
      return { ...base, color: "#2962FF", width: 2, lineStyle: "dotted", vwapSource: "hlc3", fillBackground: false, vwapUpper: off, vwapLower: off, levels: (base.levels ?? []).map((l: Lvl) => ({ ...l, visible: false })) };
    }
    if (kind === "long-position" || kind === "short-position") {
      // His position tool: two zones at transparency 80, grey line, white text. The target zone grey, the stop
      // zone blue, on a long and a short alike (his word: grey is where the trade should go, blue the stop).
      // No price-axis tags: the library paints those green and red whatever the zones are; the tool's own
      // labels still give the prices.
      const base = factoryStyleFor(kind);
      return { ...base, color: "#787B86", textColor: "#ffffff", targetColor: POS_GREY, stopColor: POS_BLUE, targetTransparency: 80, stopTransparency: 80, showPriceLabels: false };
    }
    if (kind === "rectangle") {
      // A grey box, see-through, no outline, with a dotted middle line.
      const grey = "#787B86";
      return { ...factoryStyleFor(kind), color: "rgba(120, 123, 134, 0)", width: 1, backgroundColor: grey, fillBackground: true, transparency: 85, rectMiddleLine: { visible: true, color: grey, width: 1, style: "dotted" } };
    }
    if (GREY_LINES.has(kind)) {
      // A light grey line, as the box: the library's blue is the app's colour for buttons and links.
      return { ...factoryStyleFor(kind), color: LINE_GREY, textColor: LINE_GREY, width: kind === "vertical-line" ? 1 : 2 };
    }
    if (kind === "parallel-channel") {
      // Grey edges, a dashed middle, a faint grey fill between them.
      const base = factoryStyleFor(kind);
      return {
        ...base,
        color: LINE_GREY,
        textColor: LINE_GREY,
        backgroundColor: "#787B86",
        transparency: 88,
        levels: (base.levels ?? []).map((l: any) => ({ ...l, color: l.coeff === 0.5 ? "rgba(149,152,161,0.6)" : LINE_GREY })),
      };
    }
    if (kind === "text") {
      // Plain light text on the chart, no box.
      return { ...factoryStyleFor(kind), color: TEXT_GREY, textColor: TEXT_GREY, fontSize: 13, fillBackground: false, drawBorder: false };
    }
    if (kind !== "fib-retracement") {
      // The tools behind the three dots: the library's blue, the app's colour for buttons and links, is grey here too.
      if (kind === "trend-line" || kind === "horizontal-line") return undefined;
      return JSON.parse(JSON.stringify(factoryStyleFor(kind)).replace(/#2962ff/gi, LINE_GREY));
    }
    // factoryStyleFor, not defaultStyleFor: the latter reads this override and would recurse.
    const base = factoryStyleFor("fib-retracement");
    return {
      ...base,
      width: 1,
      fibTrendLine: { visible: false, color: "#787B86", width: 1, style: "dashed" },
      fillBackground: true,
      transparency: 0,
      showPrices: false,
      labelFontSize: 10,
      horzLabelsAlign: "right",
      levels: fibLevels(ORANGE),
    };
  };
  setDefaultStyleOverride((kind) => (defaultStyleOf(kind) as any) ?? ownStyle(kind as DrawingKind));
}
/** A tool's style as Edgeline draws it, whatever was chosen for new drawings; undefined where the library's own is used. */
let ownStyle: (kind: DrawingKind) => any = () => undefined;

/** A market, whatever feed draws it: BTCUSDT, BTC and a venue's own prefix are one market, so its drawings are on every chart of it. */
export const drawingsMarket = (symbol: string) => symbol.toUpperCase().replace(/^.*:/, "").replace(/(USDT|USDC)$/, "") || symbol.toUpperCase();
const rawKey = (symbol: string) => scopedKey(`edgeline.drawings.v1.${symbol}`);
const storeKey = (symbol: string) => rawKey(drawingsMarket(symbol));

/* What the selected drawing's panel needs from the layer: a drawing's real style, and a way to set it. */
type Extras = { chart: IChartApi; undo: () => boolean; redo: () => boolean; styleOf: (id: string) => any; setStyle: (id: string, style: any) => void; /** Edgeline's own style for a tool, and the library's. */ ownStyle: (kind: string) => any; factoryStyle: (kind: string) => any; clone: (id: string) => void };
const extras = new WeakMap<object, Extras>();
export const drawingExtras = (dm: DrawingManager | null): Extras | null => (dm ? extras.get(dm) ?? null : null);

/* The magnet button's state per chart, for what snaps beside the drawings (the measure). On until turned off, as the layer starts. */
const magnets = new WeakMap<object, boolean>();
export const magnetOn = (dm: DrawingManager | null): boolean => (dm ? magnets.get(dm) ?? true : false);

/** Shift is the drawings' own now: a tool is in hand, or the pointer is on a picked drawing. */
export const drawingBusy = (dm: DrawingManager | null): boolean => {
  if (!dm) return false;
  const on = dm.hoveredId();
  return dm.tool() != null || (on != null && dm.selection().includes(on));
};

/** A fib's level price: 1 where it was drawn from, 0 where it was drawn to, as on TradingView. */
const fibPrice = (d: { points: { price: number }[] }, coeff: number) => d.points[1].price + (d.points[0].price - d.points[1].price) * coeff;
/** A colour's alpha times k ("rgba(…,a)" or "#rrggbb"). */
const alphaTimes = (c: string, k: number): string => {
  const m = /^rgba\(([^)]*),\s*([\d.]+)\)$/.exec(c.replace(/\s+/g, ""));
  if (m) return `rgba(${m[1]},${(Number(m[2]) * k).toFixed(3)})`;
  const h = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(c);
  return h ? `rgba(${parseInt(h[1], 16)},${parseInt(h[2], 16)},${parseInt(h[3], 16)},${k.toFixed(3)})` : c;
};
/** Under the mouse or selected: where it was drawn from and to, 0 and 1 lit, and the line between them. */
/** Under the mouse or picked: every level at full strength, none faded or hidden by the fade. */
/** The bars as the drawing library reads them. It asks on every frame of a move, for every drawing: converted once per set of bars. */
let libKept: { from: readonly any[]; out: any[] } | null = null;
function libBars(from: readonly { t: number; o: number; h: number; l: number; c: number; v?: number | null }[]): any[] {
  if (libKept?.from === from) return libKept.out;
  const one = (k: (typeof from)[number]) => ({ time: (k.t / 1000) as any, open: k.o, high: k.h, low: k.l, close: k.c, volume: k.v });
  // A tick replaces the forming bar alone: the bars before it are taken as they were.
  const was = libKept;
  const n = from.length;
  if (was && was.from.length === n && n > 8 && was.from[0] === from[0] && was.from[n - 8] === from[n - 8]) {
    const out = was.out.slice();
    for (let i = n - 1; i >= 0 && was.from[i] !== from[i]; i--) out[i] = one(from[i]);
    libKept = { from, out };
    return out;
  }
  const out = from.map(one);
  libKept = { from, out };
  return out;
}

// Hide redundant ratios only for the default pockets. Leave the saved style
// untouched, including price labels, percentages and custom sets of levels.
export function quietFib(base: any): boolean {
  if (base.showPrices || base.reverse || base.fibLevelsAsPercents || base.horzLabelsAlign !== "right") return false;
  const lines: Lvl[] = (base.levels ?? []).filter((l: Lvl) => l.visible && isLine(l));
  return lines.length === FIB_MAIN.length && lines.every((l, i) => l.coeff === FIB_MAIN[i]);
}

export function fibLit(base: any): any {
  // Found by the mouse on its levels drawn forward, so it reaches there while lit too: a lit fib that ended at
  // its own high would no longer be under the mouse, go back to a ghost, be found again, and flicker.
  // And it says where it was drawn from: a dotted line from its first point to its second.
  return { ...base, extendRight: true, fibTrendLine: { color: "rgba(242,243,245,0.7)", width: 1, ...(base.fibTrendLine ?? {}), visible: true, style: "dotted" } };
}
/**
 * Away from the mouse: each level as strong as it is near price, full within 15% of the pane's height, gone past
 * half of it, so a fib drawn far back does not cover the chart. The fade moves in tenths, so price ticks redraw
 * it only when a level's step changes.
 */
/** How strong a level is for its distance from price: 1 near, 0 past half the pane. With the fade off, always 1. */
function nearness(price: number, chart: { chart: IChartApi; series: ISeriesApi<"Candlestick"> }, last: number | undefined): number {
  const h = chart.chart.panes()[0]?.getHeight() ?? 0;
  const yNow = last != null ? chart.series.priceToCoordinate(last) : null;
  const y = chart.series.priceToCoordinate(price);
  if (yNow == null || y == null || !h) return 1;
  return Math.round(Math.max(0, Math.min(1, 1 - (Math.abs(y - yNow) / h - 0.15) / 0.35)) * 10) / 10;
}
/** Away from the mouse the fib itself is a ghost (there to be found by the mouse): its levels are drawn forward instead. */
export function fibGhost(base: any): any {
  return { ...base, fillBackground: false, showText: false, extendRight: true, levels: (base.levels ?? []).map((l: Lvl) => ({ ...l, color: alphaTimes(l.color, 0.12) })) };
}
const solid = (c: string, a: number) => {
  const m = /^rgba\(([^)]*),\s*[\d.]+\)$/.exec(c.replace(/\s+/g, ""));
  return m ? `rgba(${m[1]},${a})` : alphaTimes(c, a);
};

/**
 * Attach the drawing layer to a chart while `symbol` is set. Returns the
 * manager (null while detached), for the bar below.
 */
export function useChartDrawings(
  chart: { chart: IChartApi; series: ISeriesApi<"Candlestick"> } | null,
  epoch: number,
  symbol: string | undefined,
  /** The chart's bars with their volume, for the volume profile and VWAP tools (the series itself keeps no volume). */
  bars?: () => { t: number; o: number; h: number; l: number; c: number; v?: number }[],
  onSnapshot?: (symbol:string, json:string) => void,
): DrawingManager | null {
  const snapshot = useRef(onSnapshot);
  snapshot.current = onSnapshot;
  const barsRef = useRef(bars);
  barsRef.current = bars;
  const [dm, setDm] = useState<DrawingManager | null>(null);
  useEffect(() => {
    if (!chart || !symbol) return;
    let gone = false;
    let cleanup = () => {};
    void import("lightweight-charts-drawing").then((lib) => {
      if (gone) return;
      setDefaults(lib);
      (lib as any).setNumberFormat?.(fastFormat);
      /* keyboard off: the window-wide Delete/Backspace of the library would
         delete a selected drawing while someone types in the order form. The
         bar below handles the keys, and only when no field has focus. */
      const m = new lib.DrawingManager(chart.chart, chart.series, {
        magnet: "weak",
        keyboard: false,
        // Press, drag, release draws a line in one go, as on TradingView; two clicks still do. A point let go past the edge lands on it.
        dragToPlace: true,
        clampToPane: true,
        // A fingertip is wider than a mouse's point.
        touchHitTolerance: 16,
        // A shading step of a fib is a level to the library, but not one to name: its line is too thin to see.
        formatLabel: ((l: { id: string; text: string; coeff?: number; drawingId?: string; kind?: string; r?: number; distance?: number; percent?: number; ratio?: number; digits?: number }) => {
          const said = plainLabel(l);
          if (said != null) return said;
          if (l.id !== "fib-level" || l.kind !== "fib-retracement" || l.coeff == null) return undefined;
          const d = m.get(l.drawingId ?? "");
          // Kept out of the style: a copy made by Ctrl+drag keeps the style it was seen in, also once its levels are edited.
          // One still being placed has the style a new one gets.
          const style = d ? baseOf(d) : l.drawingId === "__preview__" ? lib.defaultStyleFor("fib-retracement") : null;
          if (style && quietFib(style)) return "";
          if (FIB_MAIN.includes(l.coeff)) return undefined;
          const lv = (d ? baseOf(d).levels : null)?.find((x: Lvl) => Math.abs(x.coeff - l.coeff!) < 1e-6 && isLine(x));
          return d && !lv ? "" : undefined;
        }) as any,
        ...(barsRef.current
          ? { bars: () => libBars(barsRef.current?.() ?? []) }
          : {}),
      });
      /*
       * What a fib looks like now is not always what it is: away from the mouse its far levels fade, and under the
       * mouse its 0 and 1 and the line it was drawn along light up. `canon` holds the real style of each drawing
       * dressed that way; only the real style is ever saved.
       */
      const canon = new Map<string, any>();
      let quiet = false;
      const baseOf = (d: any) => canon.get(d.id) ?? d.style;
      const market = drawingsMarket(symbol);
      let telling: ReturnType<typeof setTimeout> | null = null;
      const save = () => {
        try {
          if (!m.drawings().length) localStorage.removeItem(storeKey(symbol));
          else localStorage.setItem(storeKey(symbol), snap());
        } catch {
          /* Storage full or blocked: the drawings stay on screen for this visit. */
        }
        // Another chart of the same market on the page takes them in, once a drag rests.
        if (telling) clearTimeout(telling);
        telling = setTimeout(tell, 60);
      };
      const tell = () => {
        telling = null;
        if (!gone) publish();
        window.dispatchEvent(new CustomEvent(DRAWINGS_EVENT, { detail: { market } }));
      };
      /* While a fib is lit its 0 and 1 run across the whole chart, so the range's top and bottom can be lined up
         with the candles it was drawn from. */
      const edgeLines = new Map<string, { at: string; lines: any[] }>();
      const edges = (d: any, lit: boolean) => {
        const had = edgeLines.get(d.id);
        const p0 = fibPrice(d, 0);
        const p1 = fibPrice(d, 1);
        const at = `${p0}|${p1}|${quietFib(baseOf(d))}`;
        if (had && (!lit || had.at !== at)) {
          for (const l of had.lines) chart.series.removePriceLine(l);
          edgeLines.delete(d.id);
        }
        if (!lit || edgeLines.get(d.id)) return;
        const line = (price: number, title: string) =>
          chart.series.createPriceLine({ price, title, color: "rgba(242,243,245,0.85)", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true });
        const quietLabels = quietFib(baseOf(d));
        edgeLines.set(d.id, { at, lines: [line(p1, quietLabels ? "" : "1"), line(p0, quietLabels ? "" : "0")] });
      };
      /* A fib's levels where they matter: from the price forward while untouched since its newer end, from that
         end and fading once reached. The whole fib, from its bottom to its high, shows under the mouse. */
      const forward = new ZoneShade();
      chart.series.attachPrimitive(forward as any);
      let forwardSig = "";
      const drawForward = () => {
        const all = barsRef.current?.() ?? [];
        const last = all.at(-1)?.c;
        const zones: { lo: number; hi: number; color: string; from: any }[] = [];
        const segs: Seg[] = [];
        for (const d of m.drawings() as any[]) {
          if (d.kind !== "fib-retracement" || d.points.length < 2) continue;
          if (m.hoveredId() === d.id || m.selection().includes(d.id)) continue;
          const base = baseOf(d);
          const quietLabels = quietFib(base);
          const lines: Lvl[] = (base.levels ?? []).filter((l: Lvl) => l.visible && (l.width ?? 1) >= 0.5);
          const out = fibForward(d.points, lines.map((l) => l.coeff), all);
          const at = new Map<number, (typeof out)[number] & { color: string; k: number }>();
          out.forEach((f, i) => {
            const k = base.edgelineFade !== false ? nearness(f.price, chart, last) : 1;
            if (k <= 0) return;
            at.set(f.coeff, { ...f, color: lines[i].color, k });
            segs.push({ price: f.price, color: solid(lines[i].color, 0.9 * k), from: (f.from / 1000) as any, touch: f.touch != null ? ((f.touch / 1000) as any) : null, dash: DASHES[lines[i].style ?? "solid"], wide: lines[i].width, label: quietLabels ? undefined : String(f.coeff), rank: k });
          });
          // His two pockets, shaded between their lines.
          for (const [a, b] of [[0.618, 0.66], [0.7275, 0.786]]) {
            const x = at.get(a);
            const y = at.get(b);
            if (x && y) zones.push({ lo: Math.min(x.price, y.price), hi: Math.max(x.price, y.price), color: solid(x.color, 0.14 * Math.min(x.k, y.k) * (x.touch != null && y.touch != null ? 0.5 : 1)), from: (Math.min(x.from, y.from) / 1000) as any });
          }
        }
        const sig = JSON.stringify([zones, segs]);
        if (sig === forwardSig) return;
        forwardSig = sig;
        forward.set(zones, segs);
      };
      const dressOne = (d: any) => {
        if (d.kind !== "fib-retracement" || d.points.length < 2) return;
        const base = baseOf(d);
        const lit = m.hoveredId() === d.id || m.selection().includes(d.id);
        edges(d, lit);
        const want = lit ? fibLit(base) : fibGhost(base);
        if (JSON.stringify(want) === JSON.stringify(d.style)) return;
        if (!canon.has(d.id)) canon.set(d.id, base);
        quiet = true;
        m.update({ ...d, style: want });
        quiet = false;
      };
      let raf = 0;
      const dress = () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          for (const d of m.drawings()) dressOne(d);
          drawForward();
        });
      };
      /* Orange when drawn up, blue when drawn down, as his two templates; it follows when an anchor is dragged
         past the other. Only fibs that still carry his shading and no template picked by hand are recoloured. */
      const recolour = (d: any) => {
        if (quiet || d.kind !== "fib-retracement") return;
        const base = baseOf(d);
        if (base.edgelineTemplate || (base.levels?.length ?? 0) < 15) return;
        const want = isBear(d) ? BLUE : ORANGE;
        if (String(base.levels.find((l: Lvl) => l.coeff === 0.618)?.color ?? "").includes(want)) return;
        canon.set(d.id, { ...base, levels: fibLevels(want) });
        m.update({ ...d, style: canon.get(d.id) });
      };
      const offAdd = m.on("add", recolour);
      /* A volume profile covers a wide box and takes every click inside it: kept behind the other drawings, so a
         line drawn across it (an anchored VWAP, a level) is the one a click finds. */
      const behind = (d: any) => {
        if (d?.kind === "fixed-range-volume-profile" || d?.kind === "anchored-volume-profile") m.sendToBack(d.id);
      };
      const offBehind = m.on("add", behind);
      const offUpd = m.on("update", recolour);
      const offRemove = m.on("remove", (d: any) => {
        const id = d?.id ?? d;
        canon.delete(id);
        for (const l of edgeLines.get(id)?.lines ?? []) chart.series.removePriceLine(l);
        edgeLines.delete(id);
      });
      try {
        // Drawings kept before markets shared one key are under the symbol as it was written.
        const saved = localStorage.getItem(storeKey(symbol)) ?? localStorage.getItem(rawKey(symbol));
        if (saved) m.importJSON(swapOldPositionColours(saved));
        for (const d of m.drawings()) behind(d);
      } catch {
        /* A broken entry is dropped rather than blocking the chart. */
      }
      /* Ctrl+Z: the drawings as they were before each change. A drag sends many changes; one pause of half a
         second between them makes a new step, so an undo takes back the whole drag. One drawn or removed is a step
         of its own however soon it follows; many removed at once are one. */
      const snap = () => {
        try {
          return JSON.stringify(JSON.parse(m.exportJSON()).map((d: any) => (canon.has(d.id) ? { ...d, style: canon.get(d.id) } : d)));
        } catch {
          return "[]";
        }
      };
      const history: string[] = [];
      /* What Ctrl+Z took back, for Ctrl+Shift+Z (or Ctrl+Y) to bring again, until something new is drawn. */
      const future: string[] = [];
      let last = snap();
      let lastAt = 0;
      // The chart is built anew for another theme or market: back on this one, its steps are still there to take back.
      const kept = steps.get(storeKey(symbol));
      if (kept?.last === last) {
        history.push(...kept.history);
        future.push(...kept.future);
      }
      let count = m.drawings().length;
      const off = m.on("change", () => {
        if (quiet) return;
        const now = Date.now();
        const cur = snap();
        if (cur !== last) {
          const n = m.drawings().length;
          if (now - lastAt > (n === count ? 500 : 30)) history.push(last);
          count = n;
          future.length = 0;
          if (history.length > 100) history.shift();
          last = cur;
          lastAt = now;
        }
        save();
        dress();
      });
      const restore = (to: string) => {
        quiet = true;
        const picked = m.selection().slice();
        try {
          m.clear();
          canon.clear();
          m.importJSON(swapOldPositionColours(to));
        } finally {
          quiet = false;
        }
        // As the layer writes it, not as it came: else its own save would look like another chart's.
        last = snap();
        lastAt = 0;
        count = m.drawings().length;
        save();
        // What was picked stays picked, where it is still there: its panel does not close on an undo.
        const still = picked.filter((id) => m.get(id));
        if (still.length) m.select(still);
        dress();
      };
      const redo = () => {
        const next = future.pop();
        if (next == null) return false;
        history.push(last);
        restore(next);
        return true;
      };
      const undo = () => {
        const prev = history.pop();
        if (prev == null) return false;
        future.push(last);
        restore(prev);
        return true;
      };
      const offSel = m.on("selection", dress);
      /* A text placed, or double-clicked: the panel's text field opens. Asked after the click is done, so the
         library's own gesture ends first; a new text left empty is taken away again. */
      const offText = m.on("textEdit", (d: any) => setTimeout(() => askText(m, d.id, !d.text), 0));
      /* Drawings added from elsewhere (the chat, or another device): taken in as one step that Ctrl+Z takes back. */
      const takeIn = (e: Event) => {
        const d = (e as CustomEvent).detail ?? {};
        if (d.market !== market && !(Array.isArray(d.keys) && d.keys.includes(`drawings.v1.${market}`))) return;
        let stored = "[]";
        try {
          stored = localStorage.getItem(storeKey(symbol)) ?? "[]";
        } catch {
          return;
        }
        if (stored === last) return;
        history.push(last);
        if (history.length > 100) history.shift();
        future.length = 0;
        restore(stored);
      };
      /* Drawn in another tab or window of this browser: taken in, or the next line drawn here would be saved over it. */
      const otherTab = (e: StorageEvent) => {
        if (e.key === storeKey(symbol)) takeIn(new CustomEvent(DRAWINGS_EVENT, { detail: { market } }));
      };
      window.addEventListener("storage", otherTab);
      window.addEventListener(DRAWINGS_EVENT, takeIn);
      window.addEventListener(CHART_STATE_EVENT, takeIn);
      // Hover, pan, zoom and new prices all change how a fib is dressed.
      // A pan or zoom changes none of it until it stops: the candles get the frames, the dressing follows.
      const settle = afterMove(() => dress());
      const onMove = () => {
        if (!settle.moving()) dress();
      };
      const onRange = () => settle.moved();
      chart.chart.subscribeCrosshairMove(onMove);
      chart.chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);
      const tick = setInterval(dress, 2000);
      dress();
      extras.set(m, {
        chart: chart.chart,
        undo,
        redo,
        styleOf: (id) => {
          const d = m.drawings().find((x: any) => x.id === id) as any;
          return d ? baseOf(d) : null;
        },
        setStyle: (id, style) => {
          const d = m.drawings().find((x: any) => x.id === id) as any;
          if (!d) return;
          // Only a fib is dressed over its real style. Any other tool's style is what the library holds: a copy kept
          // here would go stale when its stop or target is dragged, and be saved in its place.
          if (d.kind === "fib-retracement") canon.set(id, style);
          m.update({ ...d, style });
          dress();
        },
        ownStyle: (kind) => ownStyle(kind as DrawingKind) ?? lib.factoryStyleFor(kind as DrawingKind),
        factoryStyle: (kind) => lib.factoryStyleFor(kind as DrawingKind),
        clone: (id) => {
          const d = m.get(id) as any;
          if (!d) return;
          // A little below the one it was copied from, so both can be seen.
          const down = (p: number) => {
            const y = chart.series.priceToCoordinate(p);
            return (y != null ? chart.series.coordinateToPrice((y + 24) as any) : null) ?? p;
          };
          const { id: _id, locked: _l, ...rest } = d;
          m.select([m.add({ ...structuredClone(rest), style: structuredClone(baseOf(d)), points: d.points.map((p: any) => ({ ...p, price: Number(down(p.price)) })) })]);
        },
      });
      // Canonical styles only. Hovering a Fib must never change its evidence.
      const publish = () => snapshot.current?.(symbol,m.drawingsVisible() ? last : "[]");
      const offVisibility = m.on("visibility",publish);
      publish();
      setDm(m);
      cleanup = () => {
        steps.set(storeKey(symbol), { last, history, future });
        if (telling) {
          clearTimeout(telling);
          tell();
        }
        window.removeEventListener("storage", otherTab);
        off();
        offAdd();
        offUpd();
        offVisibility();
        offBehind();
        offRemove();
        offSel();
        offText();
        window.removeEventListener(DRAWINGS_EVENT, takeIn);
        window.removeEventListener(CHART_STATE_EVENT, takeIn);
        clearInterval(tick);
        if (raf) cancelAnimationFrame(raf);
        try {
          chart.series.detachPrimitive(forward as any);
        } catch {
          /* The chart went first. */
        }
        try {
          for (const e of Array.from(edgeLines.values())) for (const l of e.lines) chart.series.removePriceLine(l);
        } catch {
          /* The chart went first. */
        }
        edgeLines.clear();
        try {
          chart.chart.unsubscribeCrosshairMove(onMove);
          chart.chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
          settle.stop();
        } catch {
          /* the chart is already gone */
        }
        m.destroy();
      };
    });
    return () => {
      gone = true;
      cleanup();
      setDm(null);
    };
  }, [chart, epoch, symbol]);
  return dm;
}

/* Each market's undo steps while no chart of it is up. */
const steps = new Map<string, { last: string; history: string[]; future: string[] }>();

/* The drawing whose words are being typed: the layer asks, the selected drawing's panel opens its field. */
let asking: { dm: object; id: string; fresh: boolean } | null = null;
const askers = new Set<() => void>();
function askText(dm: DrawingManager, id: string, fresh: boolean) {
  asking = { dm, id, fresh };
  dm.select([id]);
  askers.forEach((l) => l());
}

/** Tools with as many points as are clicked: a double-click, or Enter, ends them. */
const OPEN_ENDED = new Set<string>(["path", "polyline", "ghost-feed"]);
/** The selected drawings, but for the locked ones. */
const removePicked = (m: DrawingManager) => m.selection().slice().forEach((id) => !(m.get(id) as any)?.locked && m.remove(id));

/** A drawn long or short handed to the order ticket ("set it up"). */
export type DrawnPosition = { side: "long" | "short"; entry: number; stop: number; target: number };

/** The tool column beside the chart, in TradingView's order: a group's button is the tool last used from it, the arrow beside it opens the rest. Drag a button to move it; the three dots hold everything, on the bar or not. */
export function DrawingBar({ dm, onSetUp, rulesCoin, height }: { dm: DrawingManager | null; /** The chart's: with more buttons than fit beside it, they scroll. */ height?: number; onSetUp?: (p: DrawnPosition) => void; /** A Hyperliquid market: its Fibs can follow the high and alert, on the server. */ rulesCoin?: string }) {
  const [tool, setTool] = useState<DrawingKind | null>(null);
  const { magnet, stay } = useDrawMode();
  const setMagnet = (next: "off" | "weak" | "strong") => setDrawMode({ magnet: next, stay });
  const setStay = (next: boolean) => setDrawMode({ magnet, stay: next });
  const [arrow, setArrow] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [selected, setSelected] = useState(0);
  /** How many drawings there are, and whether every one is locked. */
  const [all, setAll] = useState({ n: 0, locked: false });
  const mode = useChartMode();
  const zoomed = useZoomed();
  const bar = useToolBar();
  const last = useLastTools();
  // The button being dragged along the bar, and the one it is over.
  const [drag, setDrag] = useState<{ id: string; over: string } | null>(null);
  const dmRef = useRef(dm);
  dmRef.current = dm;

  useEffect(() => {
    if (!dm) return;
    setTool(dm.tool());
    setHidden(!dm.drawingsVisible());
    const host = addToolHost({ tool: () => dm.tool(), setTool: (k, o?: { glyph?: string }) => dm.setTool(k, o), on: (_ev, f) => dm.on("tool", f), undo: () => void drawingExtras(dm)?.undo(), redo: () => void drawingExtras(dm)?.redo() });
    const count = () => {
      const list = dm.drawings() as readonly { locked?: boolean }[];
      const next = { n: list.length, locked: list.length > 0 && list.every((d) => d.locked) };
      setAll((was) => (was.n === next.n && was.locked === next.locked ? was : next));
    };
    count();
    const el = drawingExtras(dm)?.chart.chartElement();
    el?.addEventListener("pointerenter", host.use);
    const offs = [
      () => {
        el?.removeEventListener("pointerenter", host.use);
        host.off();
      },
      dm.on("tool", (k) => {
        setTool(k);
        if (!k) return;
        setChartMode(null);
        noteTool(k);
      }),
      dm.on("selection", (ids) => {
        setSelected(ids.length);
        // The eraser: what a click finds goes.
        if (ids.length && chartMode() === "eraser") setTimeout(() => removePicked(dm), 0);
      }),
      dm.on("visibility", (v) => setHidden(!v)),
      dm.on("change", count),
    ];
    return () => offs.forEach((f) => f());
  }, [dm]);
  useEffect(() => dm?.setStayInDrawingMode(stay), [dm, stay]);
  useEffect(() => {
    const line = { visible: !arrow, labelVisible: !arrow };
    drawingExtras(dm)?.chart.applyOptions({ crosshair: { vertLine: line, horzLine: line } });
  }, [dm, arrow]);
  const setMode = (next: "measure" | "zoom" | "eraser" | null) => {
    dm?.setTool(null);
    setChartMode(mode === next ? null : next);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const m = dmRef.current;
      if (!m) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      // An Escape that closed a menu has done its work: the drawing stays picked.
      if (e.key === "Escape" && e.defaultPrevented) return;
      if (e.key === "Escape") {
        if (chartMode() === "eraser") setChartMode(null);
        else if (m.tool()) m.setTool(null);
        else m.select([]);
      } else if (e.key === "Enter" && OPEN_ENDED.has(m.tool() ?? "")) {
        // Ends a path as a double-click does (which is what the library listens for).
        drawingExtras(m)?.chart.chartElement().dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      } else if ((e.key === "Delete" || e.key === "Backspace") && m.selection().length) {
        e.preventDefault();
        removePicked(m);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /* Hold Ctrl (Cmd on a Mac) to snap to the nearest candle, as on TradingView. The library turns the magnet on
     with Ctrl only while it is off, so the magnet steps aside while the key is down. */
  const magnetRef = useRef(magnet);
  magnetRef.current = magnet;
  useEffect(() => {
    if (!dm) return;
    magnets.set(dm, magnet !== "off");
    dm.setMagnet(magnet);
  }, [dm, magnet]);
  // A tap of Ctrl alone, the pointer over this chart: the magnet turns on or off for good.
  const flipRef = useRef(() => {});
  flipRef.current = () => {
    setMagnet(magnet === "off" ? "weak" : "off");
  };
  useEffect(() => {
    let held = false;
    let tapAt = 0;
    const spoil = () => {
      tapAt = 0;
    };
    const down = (e: KeyboardEvent) => {
      if (e.key !== "Control" && e.key !== "Meta") tapAt = 0;
      if ((e.key === "Control" || e.key === "Meta") && !held) {
        held = true;
        tapAt = Date.now();
        dmRef.current?.setMagnet("off");
        // The cursor itself cannot be moved by a page, so the crosshair jumps to the nearest open, high, low or close.
        drawingExtras(dmRef.current)?.chart.applyOptions({ crosshair: { mode: CrosshairMode.MagnetOHLC } });
      }
    };
    const up = (e: KeyboardEvent | FocusEvent) => {
      if (!held || (e instanceof KeyboardEvent && e.key !== "Control" && e.key !== "Meta")) return;
      held = false;
      dmRef.current?.setMagnet(magnetRef.current);
      const chart = drawingExtras(dmRef.current)?.chart;
      chart?.applyOptions({ crosshair: { mode: CrosshairMode.Normal } });
      const tapped = e instanceof KeyboardEvent && tapAt && Date.now() - tapAt < 350;
      tapAt = 0;
      if (tapped && chart?.chartElement().matches(":hover")) flipRef.current();
    };
    window.addEventListener("pointerdown", spoil, true);
    window.addEventListener("wheel", spoil, true);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", up);
    return () => {
      window.removeEventListener("pointerdown", spoil, true);
      window.removeEventListener("wheel", spoil, true);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", up);
    };
  }, []);

  const btn = (on: boolean) =>
    `flex h-8 w-9 shrink-0 items-center justify-center rounded transition-colors ${on ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-secondary hover:text-foreground"} disabled:opacity-40`;
  const row = (on: boolean) => `flex w-full items-center gap-2 rounded px-2 py-1 text-left text-[12px] ${on ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-secondary hover:text-foreground"}`;
  const glyph = "h-6 w-6";
  const pick = (kind: string) => dm?.setTool(tool === kind ? null : (kind as DrawingKind));
  /** On the bar by itself or as its group's button. */
  const onBar = (kind: string) => bar.includes(kind) || bar.some((id) => groupOf(id)?.sections.some((x) => x.tools.some((t) => t.kind === kind)) || (id === ICONS_GROUP && kind === "font-icon"));

  /** A small menu beside a button. */
  const menu = (id: string, body: React.ReactNode, wide = "w-44") => (
    <PickOnce
      className={`${wide} p-1`}
      trigger={
        <button type="button" className="absolute right-0 top-0 flex h-8 w-2.5 items-center justify-center rounded-r text-muted-foreground opacity-0 hover:bg-secondary hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-60" aria-label="More" data-testid={`draw-open-${id.slice(2)}`}>
          <ChevronRight className="h-2.5 w-2.5" />
        </button>
      }
    >
      {body}
    </PickOnce>
  );

  const button = (id: string) => {
    const group = groupOf(id);
    const single = toolOf(id);
    if (single)
      return (
        <button type="button" title={single.label} className={btn(tool === single.kind)} onClick={() => pick(single.kind)} data-testid={`draw-${single.kind}`}>
          <single.Icon className={glyph} />
        </button>
      );
    if (group) {
      const top = topOf(group, last);
      return (
        <>
          <button type="button" title={top.label} className={btn(tool === top.kind)} onClick={() => pick(top.kind)} data-testid={`draw-${top.kind}`}>
            <top.Icon className={glyph} />
          </button>
          <GroupMenu group={group} tool={tool} onPick={(kind) => dm?.setTool(kind as DrawingKind)} />
        </>
      );
    }
    switch (id) {
      case ICONS_GROUP:
        return (
          <PickOnce
            className="grid w-auto grid-cols-6 gap-0.5 p-1.5"
            trigger={
              <button type="button" title="Icons" className={btn(tool === "font-icon")} data-testid="draw-icons">
                {ICONS["font-icon"]({ className: glyph })}
              </button>
            }
          >
            {EMOJI.map((e) => (
              <button key={e} type="button" onClick={() => dm?.setTool("font-icon", { glyph: e })} className="h-8 w-8 rounded text-[18px] hover:bg-secondary" aria-label={e}>
                {e}
              </button>
            ))}
          </PickOnce>
        );
      case "a:cursor": {
        const Icon = mode === "eraser" ? ICONS.eraser : arrow ? ICONS.pointer : ICONS.cross;
        const to = (a: boolean) => {
          dm?.setTool(null);
          setChartMode(null);
          setArrow(a);
        };
        return (
          <>
            <button type="button" title={mode === "eraser" ? "Eraser" : arrow ? "Arrow" : "Cross"} className={btn(tool === null && (mode === null || mode === "eraser"))} onClick={() => { dm?.setTool(null); if (mode !== "eraser") setChartMode(null); }} data-testid="draw-cursor">
              <Icon className={glyph} />
            </button>
            {menu(id, (
              <>
                <button type="button" className={row(!arrow && mode !== "eraser")} onClick={() => to(false)}><ICONS.cross className="h-5 w-5" />Cross</button>
                <button type="button" className={row(arrow && mode !== "eraser")} onClick={() => to(true)}><ICONS.pointer className="h-5 w-5" />Arrow</button>
                <button type="button" className={row(mode === "eraser")} onClick={() => setMode("eraser")} data-testid="draw-eraser"><ICONS.eraser className="h-5 w-5" />Eraser</button>
              </>
            ), "w-32")}
          </>
        );
      }
      case "a:measure":
        return (
          <button type="button" title="Measure (Shift and drag)" className={btn(mode === "measure")} onClick={() => setMode("measure")} data-testid="draw-measure">
            <ICONS.measure className={glyph} />
          </button>
        );
      case "a:zoom":
        return (
          <>
            <button type="button" title="Zoom in" className={btn(mode === "zoom")} onClick={() => setMode("zoom")} data-testid="draw-zoom">
              <ICONS.zoom className={glyph} />
            </button>
            {zoomed && (
              <button type="button" title="Zoom out" className={btn(false)} onClick={zoomOut} data-testid="draw-zoom-out">
                {ICONS["zoom-out"]({ className: glyph })}
              </button>
            )}
          </>
        );
      case "a:magnet": {
        const Icon = magnet === "strong" ? ICONS["magnet-strong"] : ICONS.magnet;
        return (
          <>
            <button type="button" title="Magnet: snap to the candles. Hold Ctrl (Cmd on a Mac) to snap, tap it to turn this on or off" className={btn(magnet !== "off")} aria-pressed={magnet !== "off"} onClick={() => flipRef.current()} data-testid="draw-magnet">
              <Icon className={glyph} />
            </button>
            {menu(id, (
              <>
                <button type="button" className={row(magnet === "weak")} onClick={() => setMagnet("weak")}><ICONS.magnet className="h-5 w-5" />Weak magnet</button>
                <button type="button" className={row(magnet === "strong")} onClick={() => setMagnet("strong")} data-testid="draw-magnet-strong">{ICONS["magnet-strong"]({ className: "h-5 w-5" })}Strong magnet</button>
              </>
            ))}
          </>
        );
      }
      case "a:stay":
        return (
          <button type="button" title="Keep drawing" className={btn(stay)} aria-pressed={stay} onClick={() => setStay(!stay)} data-testid="draw-stay">
            <ICONS.stay className={glyph} />
          </button>
        );
      case "a:lock":
        return (
          <button
            type="button"
            title={all.locked ? "Unlock all drawings" : "Lock all drawings"}
            className={btn(all.locked)}
            aria-pressed={all.locked}
            disabled={!all.n}
            onClick={() => dm?.drawings().slice().forEach((d) => dm.update({ ...d, locked: !all.locked }))}
            data-testid="draw-lock-all"
          >
            {all.locked ? <ICONS.lock className={glyph} /> : <ICONS.unlock className={glyph} />}
          </button>
        );
      case "a:hide":
        return (
          <button type="button" title={hidden ? "Show drawings" : "Hide drawings"} className={btn(hidden)} onClick={() => dm?.setDrawingsVisible(hidden)} data-testid="draw-hide">
            {ICONS[hidden ? "eye-off" : "eye"]({ className: glyph })}
          </button>
        );
      case "a:remove":
        return selected ? (
          <button type="button" title="Delete selected" className={btn(false)} onClick={() => dm && removePicked(dm)} data-testid="draw-delete">
            <ICONS.trash className={glyph} />
          </button>
        ) : (
          <PickOnce
            align="end"
            className="w-44 p-1"
            trigger={
              <button type="button" title="Remove drawings" disabled={!all.n} className={btn(false)} data-testid="draw-delete">
                <ICONS.trash className={glyph} />
              </button>
            }
          >
            <button type="button" className={row(false)} onClick={() => dm?.clear()} data-testid="draw-remove-all">
              Remove {all.n} drawing{all.n === 1 ? "" : "s"}
            </button>
          </PickOnce>
        );
      default:
        return null;
    }
  };
  const lost = tool != null && !onBar(tool);

  return (
    <div className="flex w-10 shrink-0 flex-col items-center gap-0.5 py-1" style={{ maxHeight: height }} data-drawing={tool ?? mode ?? undefined} data-testid="drawing-bar">
      <DrawingSettings dm={dm} onSetUp={onSetUp} rulesCoin={rulesCoin} />
      {rulesCoin && <FibRuleSync dm={dm} coin={rulesCoin} />}
      <div className="flex min-h-0 flex-col items-center gap-0.5 overflow-y-auto overflow-x-hidden [scrollbar-width:none]">
        {bar.map((id, i) => (
          <div key={id} className="shrink-0">
            {i > 0 && stretchOf(id) !== stretchOf(bar[i - 1]) && <div className="mx-auto my-1 h-px w-5 bg-border" />}
            <div
              className={`group relative rounded ${drag?.id === id ? "opacity-40" : drag?.over === id ? "bg-secondary" : ""}`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", id);
                setDrag({ id, over: id });
              }}
              onDragOver={(e) => {
                if (!drag) return;
                e.preventDefault();
                if (drag.over !== id) setDrag({ ...drag, over: id });
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag) setToolBar(moveTool(bar, drag.id, id));
                setDrag(null);
              }}
              onDragEnd={() => setDrag(null)}
              data-testid={`bar-${id.replace(":", "-")}`}
            >
              {button(id)}
            </div>
          </div>
        ))}
      </div>
      {/* A tool in hand that has no button on the bar is shown here, lit. */}
      <ToolsMenu tool={tool} onPick={(kind) => dm?.setTool(kind as DrawingKind)}>
        <button type="button" title="All tools" className={btn(lost)} data-testid="draw-tools">
          {lost ? toolOf(tool!)?.Icon({ className: glyph }) ?? <Ellipsis className="h-4 w-4" /> : <Ellipsis className="h-4 w-4" />}
        </button>
      </ToolsMenu>
    </div>
  );
}

/** A bar button's menu, done once something in it is clicked: left open, it would lie over the chart while the tool is used. */
function PickOnce({ trigger, align = "start", className, children }: { trigger: React.ReactElement; align?: "start" | "end"; className: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent side="right" align={align} className={className} onClick={() => setOpen(false)} onCloseAutoFocus={(e) => e.preventDefault()}>
        {children}
      </PopoverContent>
    </Popover>
  );
}

/** Short names for the panel, where a tool's own is long. */
const SHORT: Record<string, string> = { "fib-retracement": "Fib", "long-position": "Long", "short-position": "Short", "fixed-range-volume-profile": "Volume profile", "anchored-volume-profile": "Volume profile", "font-icon": "Icon" };

/**
 * The selected drawing's panel, as TradingView's: its colours, line, words and levels, its templates (his Bull and
 * Bear fibs, "auto" by the way it was drawn, the classic levels, and any saved), and copy, lock and delete.
 */
function DrawingSettings({ dm, onSetUp, rulesCoin }: { dm: DrawingManager | null; onSetUp?: (p: DrawnPosition) => void; rulesCoin?: string }) {
  const [id, setId] = useState<string | null>(null);
  const rules = useFibActions(dm, rulesCoin);
  const [, bump] = useState(0);
  const templates = useTemplates();
  const defaults = useDefaultStyles();
  useEffect(() => {
    if (!dm) return;
    const offs = [dm.on("selection", (ids) => setId(ids.length === 1 ? ids[0] : null)), dm.on("change", () => bump((x) => x + 1))];
    return () => offs.forEach((f) => f());
  }, [dm]);
  const ex = drawingExtras(dm);
  const d = id && dm ? (dm.drawings().find((x) => x.id === id) as any) : null;
  /* A text just placed opens its field; left empty, it goes again. */
  const [typing, setTyping] = useState<{ id: string; fresh: boolean } | null>(null);
  useEffect(() => {
    const on = () => {
      if (!asking || asking.dm !== dm) return;
      setTyping({ id: asking.id, fresh: asking.fresh });
      asking = null;
    };
    askers.add(on);
    return () => void askers.delete(on);
  }, [dm]);
  // Left by a click elsewhere: the panel is gone before its field closes.
  const typingRef = useRef(typing);
  typingRef.current = typing;
  const doneTyping = () => {
    const was = typingRef.current;
    typingRef.current = null;
    setTyping(null);
    if (was?.fresh && dm && !((dm.get(was.id) as any)?.text ?? "").trim()) dm.remove(was.id);
  };
  useEffect(() => {
    if (typing && typing.id !== id) doneTyping();
  }, [id]);
  if (!d || !ex || !dm) return null;
  const base: Style = ex.styleOf(d.id) ?? d.style;
  const kind: string = d.kind;
  const fib = kind === "fib-retracement";
  const builtIns: (Template & { label: string })[] = fib
    ? [
        { name: "Bull fib", label: "Bull fib", style: { ...ex.ownStyle(kind), levels: fibLevels(ORANGE) } },
        { name: "Bear fib", label: "Bear fib", style: { ...ex.ownStyle(kind), levels: fibLevels(BLUE) } },
        { name: "Classic", label: "Classic levels", style: ex.factoryStyle(kind) },
      ]
    : [{ name: "Default", label: "Default", style: ex.ownStyle(kind) }];
  const own = templates[kind] ?? [];
  const current: string = base.edgelineTemplate ?? (fib ? "auto" : "");
  const apply = (name: string) => {
    if (name === "auto") return ex.setStyle(d.id, { ...applyTemplate(base, ex.ownStyle(kind)), levels: fibLevels(isBear(d) ? BLUE : ORANGE) });
    const t = [...builtIns, ...own].find((x) => x.name === name);
    if (t) ex.setStyle(d.id, { ...applyTemplate(base, structuredClone(t.style)), edgelineTemplate: name });
  };
  /** A change by hand: the drawing is no template's any more, and a fib is not recoloured by its direction. */
  const edit = (next: Style) => ex.setStyle(d.id, { ...next, edgelineTemplate: fib ? "custom" : undefined });
  const pos = positionOf({ kind, points: (d.points ?? []).map((p: any) => ({ time: Number(p.time), price: Number(p.price) })), style: base as any });
  const icon = "flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground";
  const words = TEXT_KINDS.has(kind);
  return (
    <div className="absolute left-12 top-5 z-30 flex max-w-[calc(100%-6rem)] flex-wrap items-center gap-0.5 rounded-md border border-border bg-popover/95 px-1.5 py-1 text-[11px] shadow-md backdrop-blur" onPointerDown={(e) => e.stopPropagation()} data-testid="drawing-settings">
      <span className="px-1 font-medium">{SHORT[kind] ?? toolOf(kind)?.label ?? kind}</span>
      {pos && onSetUp && (
        <button
          type="button"
          onClick={() => onSetUp({ side: pos.side, entry: pos.entry, stop: pos.stop, target: pos.target })}
          className="flex h-6 w-6 items-center justify-center rounded bg-primary text-white hover:bg-primary/90"
          title="Set it up: open the order ticket filled in with this trade"
          aria-label="Set up this trade"
          data-testid="drawing-set-up"
        >
          <DollarSign className="h-3.5 w-3.5" />
        </button>
      )}
      {swatches(kind, base).map((w) => (
        <SwatchMenu key={w.id} swatch={w} onChange={(hex, a) => edit(setSwatch(kind, base, w.id, hex, a))} />
      ))}
      {hasStroke(kind) && <LineMenu width={widthOf(kind, base)} dash={dashOf(kind, base)} widths={widthsOf(kind)} onWidth={(w) => edit(setWidth(kind, base, w))} onDash={(x) => edit(setDash(kind, base, x))} />}
      {(words || LABEL_KINDS.has(kind)) && (
        <TextMenu
          open={typing?.id === d.id}
          onOpen={(o) => (o ? setTyping({ id: d.id, fresh: false }) : doneTyping())}
          text={(words ? d.text : base.text) ?? ""}
          size={base.fontSize ?? 14}
          bold={!!base.bold}
          onText={(t) => (words ? dm.update({ ...d, text: t }) : ex.setStyle(d.id, { ...base, text: t }))}
          onSize={(n) => edit({ ...base, fontSize: n })}
          onBold={(b) => edit({ ...base, bold: b })}
        />
      )}
      {leveled(kind, base) && <LevelsMenu style={base} onChange={edit} />}
      <TemplateMenu
        current={current}
        builtIn={[...(fib ? [{ key: "auto", label: "Auto (by direction)" }] : []), ...builtIns.map((t) => ({ key: t.name, label: t.label }))]}
        own={own.map((t) => t.name)}
        isDefault={!!defaults[kind]}
        onApply={apply}
        onSave={(name) => {
          saveTemplate(kind, name, base);
          ex.setStyle(d.id, { ...base, edgelineTemplate: name });
        }}
        onDelete={(name) => deleteTemplate(kind, name)}
        onDefault={(on) => setDefaultStyle(kind, on ? base : null)}
      />
      <MoreMenu
        items={[
          ...switches(kind).map(([key, label]) => ({ key, label, on: !!base[key], set: (on: boolean) => ex.setStyle(d.id, { ...base, [key]: on }) })),
          ...(fib ? [{ key: "fade", label: "Fade far levels", title: "Levels far from price fade away; the whole fib shows while it is selected or under the mouse", on: base.edgelineFade !== false, set: (on: boolean) => ex.setStyle(d.id, { ...base, edgelineFade: on }) }] : []),
        ]}
        front={() => dm.bringToFront(d.id)}
        back={() => dm.sendToBack(d.id)}
      />
      <button type="button" className={icon} onClick={() => ex.clone(d.id)} title="Copy" aria-label="Copy the drawing" data-testid="drawing-clone">
        <Copy className="h-3.5 w-3.5" />
      </button>
      <button type="button" className={`${icon} ${d.locked ? "text-foreground" : ""}`} onClick={() => dm.update({ ...d, locked: !d.locked })} aria-pressed={!!d.locked} title={d.locked ? "Unlock" : "Lock"} aria-label="Lock the drawing" data-testid="drawing-lock">
        {d.locked ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />}
      </button>
      <button type="button" className={`${icon} disabled:opacity-30`} disabled={!!d.locked} onClick={() => dm.remove(d.id)} title="Delete" aria-label="Delete the drawing" data-testid="drawing-remove">
        <Trash2 className="h-3.5 w-3.5" />
      </button>
      {fib && rules && <FibRuleControls acts={rules} id={d.id} bear={isBear(d)} />}
    </div>
  );
}

/* ------------------------------ a Fib on the server ------------------------------ */

const ptOf = (p: { time: unknown; price: unknown }) => ({ t: Math.round(Number(p.time) * 1000), p: Number(p.price) });
const anchorKey = (a: { t: number; p: number }, b: { t: number; p: number }) => `${a.t}|${a.p}|${b.t}|${b.p}`;

export type FibActions = NonNullable<ReturnType<typeof useFibActions>>;
/**
 * What a Fib drawing can ask of the server on a Hyperliquid market: follow the high (the low, drawn downward)
 * while its start stays, and tell him on Telegram when price first comes into a band of its
 * levels. The first of either makes the server's copy of the drawing; null off such a market.
 */
export function useFibActions(dm: DrawingManager | null, coin: string | undefined) {
  // Only a Hyperliquid market has rules: no other chart asks the server for them.
  const q = useRules(!!coin);
  const create = useCreateRule();
  const patch = usePatchFib();
  const stop = useStopRule();
  const { toast } = useToast();
  if (!coin || !dm) return null;
  const all = q.data?.rules;
  const fibs = liveFibs(all, coin);
  const ruleOf = (id: string) => fibs.find((r) => r.params?.drawingId === id) ?? null;
  const alertsOf = (id: string): RuleView[] => {
    const r = ruleOf(id);
    return r ? liveAlertsOf(all, r.id) : [];
  };
  const anchors = (id: string) => {
    const d = dm.drawings().find((x) => x.id === id) as any;
    return d && d.points?.length >= 2 ? { a: ptOf(d.points[0]), b: ptOf(d.points[1]) } : null;
  };
  const fail = (err: any) => toast({ title: "Not armed", description: String(err?.message ?? err).slice(0, 200), variant: "destructive" });
  return {
    telegram: q.data?.telegram ?? true,
    busy: create.isPending || patch.isPending || stop.isPending,
    ruleOf,
    alertsOf,
    following: (id: string) => !!ruleOf(id)?.params?.follow,
    anchors,
    /** The server's copy of this Fib, made now when there is none: what an order pegged to one of its levels follows. */
    async ensure(id: string): Promise<number | null> {
      const r = ruleOf(id);
      if (r) return r.id;
      const at = anchors(id);
      if (!at) return null;
      try {
        return (await create.mutateAsync({ kind: "fib", coin, drawingId: id, ...at, follow: false })).id;
      } catch (err) {
        fail(err);
        return null;
      }
    },
    follow(id: string, on: boolean) {
      const r = ruleOf(id);
      const until = untilOf(alertsOf(id).map((x) => x.params));
      if (r) return patch.mutateAsync({ id: r.id, follow: on, until }).catch(fail);
      const at = anchors(id);
      if (at && on) create.mutateAsync({ kind: "fib", coin, drawingId: id, ...at, follow: true, until }).catch(fail);
    },
    toggleAlert(id: string, band: { from: number; to: number }) {
      const r = ruleOf(id);
      const have = alertsOf(id);
      const hit = have.find((x) => sameBand(x, band));
      if (hit) {
        const rest = have.filter((x) => x !== hit).map((x) => x.params);
        return stop
          .mutateAsync(hit.id)
          .then(() => r && patch.mutateAsync({ id: r.id, until: untilOf(rest) }))
          .catch(fail);
      }
      const until = untilOf([...have.map((x) => x.params), band]);
      if (r) return create.mutateAsync({ kind: "fib_alert", fibId: r.id, from: band.from, to: band.to }).then(() => patch.mutateAsync({ id: r.id, until })).catch(fail);
      const at = anchors(id);
      if (at) create.mutateAsync({ kind: "fib", coin, drawingId: id, ...at, follow: false, until, alerts: [{ from: band.from, to: band.to }] }).catch(fail);
    },
  };
}

/** In the Fib's panel: follow the high, and which levels tell him. */
function FibRuleControls({ acts, id, bear }: { acts: FibActions; id: string; bear: boolean }) {
  const alerts = acts.alertsOf(id);
  const on = (b: { from: number; to: number }) => alerts.some((x) => sameBand(x, b));
  return (
    <>
      <label className="flex cursor-pointer items-center gap-1 text-muted-foreground hover:text-foreground" title={`The ${bear ? "low" : "high"} end moves with each new ${bear ? "low" : "high"} until price touches ${untilOf(alerts.map((x) => x.params))}. Runs on the server.`}>
        <input type="checkbox" checked={acts.following(id)} disabled={acts.busy} onChange={(e) => acts.follow(id, e.target.checked)} data-testid="drawing-fib-follow" />
        follow the {bear ? "low" : "high"}
      </label>
      <select
        value=""
        disabled={acts.busy}
        onChange={(e) => {
          const b = FIB_BANDS.find((x) => x.name === e.target.value);
          if (b) acts.toggleAlert(id, b);
        }}
        className="h-6 rounded border border-border bg-background px-1 text-[11px]"
        aria-label="Alert on a level"
        title={acts.telegram ? "Told once on Telegram, the first time price comes into it, wherever the fib has moved" : "Telegram is not set up on the server"}
        data-testid="drawing-fib-alerts"
      >
        <option value="">{alerts.length ? `alerts ${alerts.length}` : "alert…"}</option>
        {FIB_BANDS.map((b) => (
          <option key={b.name} value={b.name}>
            {on(b) ? "✓ " : ""}
            {b.name}
          </option>
        ))}
      </select>
    </>
  );
}

/**
 * The drawings and the server's Fibs kept as one: a Fib the server moved (a new high) is moved on the chart, and a
 * Fib he dragged is sent to the server, which starts it afresh from there. A Fib deleted from the chart stops on
 * the server, its alerts and pegs with it; an undo puts drawings back within the same moment, so only one still
 * missing a second and a half later counts as deleted.
 */
function FibRuleSync({ dm, coin }: { dm: DrawingManager | null; coin: string }) {
  const q = useRules();
  const patch = usePatchFib();
  const stop = useStopRule();
  const seen = useRef(new Map<number, string>());
  // Drawings this browser has had on this chart: only one deleted here stops its server rules. A device whose
  // drawings have not arrived yet must not end what another device armed.
  const had = useRef(new Set<string>());
  const fibs = liveFibs(q.data?.rules, coin).filter((r) => r.params?.drawingId);
  const fibsRef = useRef(fibs);
  fibsRef.current = fibs;
  const sig = fibs.map((r) => `${r.id}:${anchorKey(r.state.a, r.state.b)}`).join(",");
  useEffect(() => {
    if (!dm) return;
    for (const r of fibs) {
      // Noted as soon as the rules arrive, so a delete that is the next change still counts.
      if (dm.drawings().some((x: any) => x.id === r.params.drawingId)) had.current.add(r.params.drawingId);
      const key = anchorKey(r.state.a, r.state.b);
      if (seen.current.get(r.id) === key) continue;
      seen.current.set(r.id, key);
      const d = dm.drawings().find((x) => x.id === r.params.drawingId) as any;
      if (!d || d.points?.length < 2 || anchorKey(ptOf(d.points[0]), ptOf(d.points[1])) === key) continue;
      dm.update({ ...d, points: [{ ...d.points[0], time: r.state.a.t / 1000, price: r.state.a.p }, { ...d.points[1], time: r.state.b.t / 1000, price: r.state.b.p }] });
    }
  }, [dm, sig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!dm) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gone = new Map<number, ReturnType<typeof setTimeout>>();
    const check = () => {
      const have = dm.drawings() as any[];
      for (const r of fibsRef.current) {
        const d = have.find((x) => x.id === r.params.drawingId);
        if (d) had.current.add(r.params.drawingId);
        if (!d) {
          if (!had.current.has(r.params.drawingId)) continue;
          if (!gone.has(r.id))
            gone.set(
              r.id,
              setTimeout(() => {
                gone.delete(r.id);
                if (!(dm.drawings() as any[]).some((x) => x.id === r.params.drawingId)) stop.mutate(r.id);
              }, 1500),
            );
          continue;
        }
        if (d.points?.length < 2) continue;
        const a = ptOf(d.points[0]);
        const b = ptOf(d.points[1]);
        const key = anchorKey(a, b);
        if (seen.current.get(r.id) === key) continue;
        seen.current.set(r.id, key);
        patch.mutate({ id: r.id, a, b });
      }
    };
    const off = dm.on("change", () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(check, 800);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
      gone.forEach((t) => clearTimeout(t));
    };
  }, [dm]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}
