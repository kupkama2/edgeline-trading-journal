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
 * 0.757, 0.786), orange, thin, coefficient labels only, no 0/1 lines and no
 * trend line (the anchors show on hover). Any drawing can still be restyled.
 */
import { useEffect, useRef, useState } from "react";
import type { IChartApi, ISeriesApi } from "lightweight-charts";
// Types only here: the library itself (about 230 KB) is fetched when a chart with drawings opens, so the
// journal's other trade charts, which share this file, never download it.
import type { DrawingKind, DrawingManager } from "lightweight-charts-drawing";
type DrawingLib = typeof import("lightweight-charts-drawing");
import { Anchor, ArrowDownRight, ArrowUpRight, ChartBarBig, Eye, EyeOff, Magnet, Minus, MousePointer2, Rows3, Square, Star, Trash2, TrendingUp } from "lucide-react";
import { scopedKey } from "@/lib/scoped-storage";
import { setToolHost, useFavourites } from "@/lib/favorites";

/**
 * His fib, as his TradingView "Bull Fib Area" / "Bear Fib Area" templates:
 * faint level lines with small coefficient labels, no 0/1 lines and no trend
 * line, the golden pocket (0.618 to 0.66) shaded strongest at 0.618 and the
 * deep pocket (0.7275 to 0.786) shaded strongest at 0.786, the gap between
 * them left clear. Drawn upward it is orange (support), downward blue.
 *
 * The library fills the band under each level with that level's colour, so
 * the shading is made the way his TradingView template makes it: extra levels
 * that carry only a fill colour (a gradient in steps), and levels a hair
 * below the real ones with no colour at all, so a real line's colour does not
 * spill into the band beneath it. Only the six real levels get a label.
 */
export const FIB_MAIN = [0.382, 0.618, 0.66, 0.7275, 0.757, 0.786];
const ORANGE = "255,152,0";
const BLUE = "76,141,255";

type Lvl = { coeff: number; color: string; visible: boolean; width?: number };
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

const isBear = (d: { points: { price: number }[] }) => d.points.length >= 2 && d.points[1].price < d.points[0].price;

let defaultsSet = false;
function setDefaults({ setDefaultStyleOverride, factoryStyleFor, volumeProfileDefaults }: DrawingLib) {
  if (defaultsSet) return;
  defaultsSet = true;
  setDefaultStyleOverride((kind) => {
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
      // His position tool on TradingView: zones by which way price goes, as his candles: up grey, down blue,
      // at transparency 80; grey line, white text. A long's target is up (grey), a short's is down (blue).
      // No price-axis tags: the library paints those green and red whatever the zones are; the tool's own
      // labels still give the prices.
      const base = factoryStyleFor(kind);
      const grey = "#636363";
      const blue = "#0C3299";
      const long = kind === "long-position";
      return { ...base, color: "#787B86", textColor: "#ffffff", targetColor: long ? grey : blue, stopColor: long ? blue : grey, targetTransparency: 80, stopTransparency: 80, showPriceLabels: false };
    }
    if (kind === "rectangle") {
      // A grey box, see-through, no outline, with a dotted middle line.
      const grey = "#787B86";
      return { ...factoryStyleFor(kind), color: "rgba(120, 123, 134, 0)", width: 1, backgroundColor: grey, fillBackground: true, transparency: 85, rectMiddleLine: { visible: true, color: grey, width: 1, style: "dotted" } };
    }
    if (kind !== "fib-retracement") return undefined;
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
  });
}

/** Labels only on his six levels; the shading steps stay unlabelled. */
const formatLabel = (l: { id: string; coeff?: number }) =>
  l.id === "fib-level" && l.coeff != null && !FIB_MAIN.some((m) => Math.abs(m - l.coeff!) < 1e-6) ? "" : undefined;

/** A market, whatever feed draws it: BTCUSDT, BTC and a venue's own prefix are one market, so its drawings are on every chart of it. */
export const drawingsMarket = (symbol: string) => symbol.toUpperCase().replace(/^.*:/, "").replace(/(USDT|USDC)$/, "") || symbol.toUpperCase();
const rawKey = (symbol: string) => scopedKey(`edgeline.drawings.v1.${symbol}`);
const storeKey = (symbol: string) => rawKey(drawingsMarket(symbol));

export const TOOLS: { kind: DrawingKind; label: string; Icon: typeof Minus }[] = [
  { kind: "trend-line", label: "Trend line", Icon: TrendingUp },
  { kind: "horizontal-line", label: "Horizontal line", Icon: Minus },
  { kind: "fib-retracement", label: "Fib retracement", Icon: Rows3 },
  { kind: "rectangle", label: "Box", Icon: Square },
  { kind: "long-position", label: "Long position", Icon: ArrowUpRight },
  { kind: "short-position", label: "Short position", Icon: ArrowDownRight },
  { kind: "fixed-range-volume-profile", label: "Fixed range volume profile", Icon: ChartBarBig },
  { kind: "anchored-vwap", label: "Anchored VWAP", Icon: Anchor },
];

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
): DrawingManager | null {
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
      /* keyboard off: the window-wide Delete/Backspace of the library would
         delete a selected drawing while someone types in the order form. The
         bar below handles the keys, and only when no field has focus. */
      const m = new lib.DrawingManager(chart.chart, chart.series, {
        magnet: "weak",
        keyboard: false,
        formatLabel: formatLabel as any,
        ...(barsRef.current
          ? { bars: () => (barsRef.current?.() ?? []).map((k) => ({ time: (k.t / 1000) as any, open: k.o, high: k.h, low: k.l, close: k.c, volume: k.v })) }
          : {}),
      });
      /* Orange when drawn up, blue when drawn down, as his two templates; it
         follows when an anchor is dragged past the other. Only fibs that still
         carry his shading are recoloured, so a restyled one is left alone. */
      const recolour = (d: any) => {
        if (d.kind !== "fib-retracement" || (d.style.levels?.length ?? 0) < 15) return;
        const want = isBear(d) ? BLUE : ORANGE;
        if (String(d.style.levels.find((l: Lvl) => l.coeff === 0.618)?.color ?? "").includes(want)) return;
        m.update({ ...d, style: { ...d.style, levels: fibLevels(want) } });
      };
      const offAdd = m.on("add", recolour);
      const offUpd = m.on("update", recolour);
      try {
        // Drawings kept before markets shared one key are under the symbol as it was written.
        const saved = localStorage.getItem(storeKey(symbol)) ?? localStorage.getItem(rawKey(symbol));
        if (saved) m.importJSON(saved);
      } catch {
        /* A broken entry is dropped rather than blocking the chart. */
      }
      const off = m.on("change", () => {
        try {
          const json = m.exportJSON();
          if (m.drawings().length) localStorage.setItem(storeKey(symbol), json);
          else localStorage.removeItem(storeKey(symbol));
        } catch {
          /* Storage full or blocked: the drawings stay on screen for this visit. */
        }
      });
      setDm(m);
      cleanup = () => {
        off();
        offAdd();
        offUpd();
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

/** The tool column beside the chart. */
export function DrawingBar({ dm }: { dm: DrawingManager | null }) {
  const [tool, setTool] = useState<DrawingKind | null>(null);
  const [magnet, setMagnet] = useState(true);
  const [hidden, setHidden] = useState(false);
  const [selected, setSelected] = useState(0);
  const fav = useFavourites();
  const dmRef = useRef(dm);
  dmRef.current = dm;

  useEffect(() => {
    if (!dm) return;
    setTool(dm.tool());
    setHidden(!dm.drawingsVisible());
    setToolHost(dm as any);
    const offs = [
      () => setToolHost(null),
      dm.on("tool", (k) => setTool(k)),
      dm.on("selection", (ids) => setSelected(ids.length)),
      dm.on("visibility", (v) => setHidden(!v)),
    ];
    return () => offs.forEach((f) => f());
  }, [dm]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const m = dmRef.current;
      if (!m) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) return;
      if (e.key === "Escape") {
        if (m.tool()) m.setTool(null);
        else m.select([]);
      } else if ((e.key === "Delete" || e.key === "Backspace") && m.selection().length) {
        e.preventDefault();
        for (const id of m.selection()) m.remove(id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const btn = (on: boolean) =>
    `flex h-7 w-7 items-center justify-center rounded transition-colors ${on ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-secondary hover:text-foreground"} disabled:opacity-40`;

  return (
    <div className="flex w-8 flex-col items-center gap-0.5 py-1" data-testid="drawing-bar">
      <button type="button" title="Cursor" className={btn(tool == null)} onClick={() => dm?.setTool(null)} data-testid="draw-cursor">
        <MousePointer2 className="h-4 w-4" />
      </button>
      {TOOLS.map(({ kind, label, Icon }) => (
        <div key={kind} className="group relative">
          <button type="button" title={label} className={btn(tool === kind)} onClick={() => dm?.setTool(tool === kind ? null : kind)} data-testid={`draw-${kind}`}>
            <Icon className="h-4 w-4" />
          </button>
          {/* A star on hover, as on TradingView: a starred tool is on the floating bar over the chart. */}
          <button
            type="button"
            onClick={() => fav.toggle(`tool:${kind}`)}
            title={fav.has(`tool:${kind}`) ? "Remove from the floating bar" : "Add to the floating bar"}
            className={`absolute -right-1 -top-1 rounded-full bg-card p-px ${fav.has(`tool:${kind}`) ? "text-foreground" : "hidden text-muted-foreground group-hover:block"}`}
            data-testid={`fav-tool-${kind}`}
          >
            <Star className="h-2.5 w-2.5" fill={fav.has(`tool:${kind}`) ? "currentColor" : "none"} />
          </button>
        </div>
      ))}
      <div className="my-1 h-px w-5 bg-border" />
      <button
        type="button"
        title={magnet ? "Magnet on" : "Magnet off"}
        className={btn(magnet)}
        onClick={() => {
          dm?.setMagnet(magnet ? "off" : "weak");
          setMagnet(!magnet);
        }}
        data-testid="draw-magnet"
      >
        <Magnet className="h-4 w-4" />
      </button>
      <button type="button" title={hidden ? "Show drawings" : "Hide drawings"} className={btn(hidden)} onClick={() => dm?.setDrawingsVisible(hidden)} data-testid="draw-hide">
        {hidden ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
      <button
        type="button"
        title="Delete selected"
        disabled={selected === 0}
        className={btn(false)}
        onClick={() => dm?.selection().forEach((id) => dm.remove(id))}
        data-testid="draw-delete"
      >
        <Trash2 className="h-4 w-4" />
      </button>
    </div>
  );
}
