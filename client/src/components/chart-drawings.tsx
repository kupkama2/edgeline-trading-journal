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
import { ArrowDownRight, ArrowUpRight, Eye, EyeOff, Magnet, Minus, MousePointer2, Rows3, Square, Trash2, TrendingUp } from "lucide-react";
import { scopedKey } from "@/lib/scoped-storage";

/** His levels, strongest at 0.618 and 0.786 (his main ones), as in his "Bull Fib Area" template. */
export const FIB_LEVELS: { coeff: number; color: string }[] = [
  { coeff: 0.382, color: "rgba(255,152,0,0.45)" },
  { coeff: 0.618, color: "rgba(255,152,0,0.9)" },
  { coeff: 0.66, color: "rgba(255,152,0,0.5)" },
  { coeff: 0.7275, color: "rgba(255,152,0,0.6)" },
  { coeff: 0.757, color: "rgba(255,152,0,0.7)" },
  { coeff: 0.786, color: "rgba(255,152,0,0.95)" },
];

let defaultsSet = false;
function setDefaults({ setDefaultStyleOverride, factoryStyleFor }: DrawingLib) {
  if (defaultsSet) return;
  defaultsSet = true;
  setDefaultStyleOverride((kind) => {
    if (kind !== "fib-retracement") return undefined;
    // factoryStyleFor, not defaultStyleFor: the latter reads this override and would recurse.
    const base = factoryStyleFor("fib-retracement");
    return {
      ...base,
      width: 1,
      // No trend line between the anchors: they show on hover.
      fibTrendLine: { visible: false, color: "#787B86", width: 1, style: "dashed" },
      fillBackground: false,
      showPrices: false,
      fontSize: 10,
      horzLabelsAlign: "right",
      levels: [
        { coeff: 0, color: "#787B86", visible: false },
        ...FIB_LEVELS.map((l) => ({ ...l, visible: true, width: 1 })),
        { coeff: 1, color: "#787B86", visible: false },
      ],
    };
  });
}

const storeKey = (symbol: string) => scopedKey(`edgeline.drawings.v1.${symbol}`);

const TOOLS: { kind: DrawingKind; label: string; Icon: typeof Minus }[] = [
  { kind: "trend-line", label: "Trend line", Icon: TrendingUp },
  { kind: "horizontal-line", label: "Horizontal line", Icon: Minus },
  { kind: "fib-retracement", label: "Fib retracement", Icon: Rows3 },
  { kind: "rectangle", label: "Box", Icon: Square },
  { kind: "long-position", label: "Long position", Icon: ArrowUpRight },
  { kind: "short-position", label: "Short position", Icon: ArrowDownRight },
];

/**
 * Attach the drawing layer to a chart while `symbol` is set. Returns the
 * manager (null while detached), for the bar below.
 */
export function useChartDrawings(
  chart: { chart: IChartApi; series: ISeriesApi<"Candlestick"> } | null,
  epoch: number,
  symbol: string | undefined,
): DrawingManager | null {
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
      const m = new lib.DrawingManager(chart.chart, chart.series, { magnet: "weak", keyboard: false });
      try {
        const saved = localStorage.getItem(storeKey(symbol));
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
  const dmRef = useRef(dm);
  dmRef.current = dm;

  useEffect(() => {
    if (!dm) return;
    setTool(dm.tool());
    setHidden(!dm.drawingsVisible());
    const offs = [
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
        <button
          key={kind}
          type="button"
          title={label}
          className={btn(tool === kind)}
          onClick={() => dm?.setTool(tool === kind ? null : kind)}
          data-testid={`draw-${kind}`}
        >
          <Icon className="h-4 w-4" />
        </button>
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
