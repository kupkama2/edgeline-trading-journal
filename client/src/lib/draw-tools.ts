/**
 * Every drawing tool the chart offers and what stands on the bar beside it. Groups, their order and the order of the
 * tools in them are TradingView's, so a hand used to that bar finds everything where it was: a group's button is the
 * tool last used from it. Any button can be moved or taken off, and any single tool put on by itself. The choice is
 * kept per account (and synced with the other chart settings).
 */
import { useSyncExternalStore } from "react";
import type { DrawingKind } from "lightweight-charts-drawing";
import { scopedKey } from "@/lib/scoped-storage";
import { CHART_STATE_EVENT } from "@/lib/chart-sync";
import { ICONS, type ToolIcon } from "@/components/chart/tool-icons";

export type Tool = { kind: DrawingKind; label: string; Icon: ToolIcon; /** Alt and this letter. */ key?: string };
export type ToolGroup = { id: string; name: string; sections: { name: string; tools: Tool[] }[] };

const t = (kind: DrawingKind & keyof typeof ICONS, label: string, key?: string): Tool => ({ kind, label, Icon: ICONS[kind], ...(key ? { key } : {}) });

export const TOOL_GROUPS: ToolGroup[] = [
  {
    id: "g:lines",
    name: "Trend line tools",
    sections: [
      {
        name: "Lines",
        tools: [
          t("trend-line", "Trend line", "T"), t("ray", "Ray"), t("info-line", "Info line"), t("extended-line", "Extended line"), t("trend-angle", "Trend angle"),
          t("horizontal-line", "Horizontal line", "H"), t("horizontal-ray", "Horizontal ray", "J"), t("vertical-line", "Vertical line", "V"), t("cross-line", "Cross line", "C"),
        ],
      },
      { name: "Channels", tools: [t("parallel-channel", "Parallel channel"), t("regression-trend", "Regression trend"), t("flat-top-bottom", "Flat top/bottom"), t("disjoint-channel", "Disjoint channel")] },
      { name: "Pitchforks", tools: [t("pitchfork", "Pitchfork"), t("schiff-pitchfork", "Schiff pitchfork"), t("modified-schiff-pitchfork", "Modified Schiff pitchfork"), t("inside-pitchfork", "Inside pitchfork")] },
    ],
  },
  {
    id: "g:fib",
    name: "Gann and Fibonacci tools",
    sections: [
      {
        name: "Fibonacci",
        tools: [
          t("fib-retracement", "Fib retracement", "F"), t("trend-based-fib-extension", "Trend-based fib extension"), t("fib-channel", "Fib channel"), t("fib-time-zone", "Fib time zone"),
          t("fib-speed-resistance-fan", "Fib speed resistance fan"), t("trend-based-fib-time", "Trend-based fib time"), t("fib-circles", "Fib circles"), t("fib-spiral", "Fib spiral"),
          t("fib-speed-resistance-arcs", "Fib speed resistance arcs"), t("fib-wedge", "Fib wedge"), t("pitchfan", "Pitchfan"),
        ],
      },
      { name: "Gann", tools: [t("gann-box", "Gann box"), t("gann-square-fixed", "Gann square fixed"), t("gann-square", "Gann square"), t("gann-fan", "Gann fan")] },
    ],
  },
  {
    id: "g:patterns",
    name: "Patterns",
    sections: [
      {
        name: "Chart patterns",
        tools: [t("xabcd-pattern", "XABCD pattern"), t("cypher-pattern", "Cypher pattern"), t("head-and-shoulders", "Head and shoulders"), t("abcd-pattern", "ABCD pattern"), t("triangle-pattern", "Triangle pattern"), t("three-drives-pattern", "Three drives pattern")],
      },
      {
        name: "Elliott waves",
        tools: [
          t("elliott-impulse", "Impulse wave (12345)"), t("elliott-correction", "Correction wave (ABC)"), t("elliott-triangle", "Triangle wave (ABCDE)"), t("elliott-double-combo", "Double combo wave (WXY)"), t("elliott-triple-combo", "Triple combo wave (WXYXZ)"),
        ],
      },
      { name: "Cycles", tools: [t("cyclic-lines", "Cyclic lines"), t("time-cycles", "Time cycles"), t("sine-line", "Sine line")] },
    ],
  },
  {
    id: "g:forecast",
    name: "Forecasting and measurement tools",
    sections: [
      { name: "Forecasting", tools: [t("long-position", "Long position"), t("short-position", "Short position"), t("position-forecast", "Position forecast"), t("bar-pattern", "Bars pattern"), t("ghost-feed", "Ghost feed"), t("sector", "Sector")] },
      { name: "Volume-based", tools: [t("anchored-vwap", "Anchored VWAP"), t("fixed-range-volume-profile", "Fixed range volume profile"), t("anchored-volume-profile", "Anchored volume profile")] },
      { name: "Measurers", tools: [t("price-range", "Price range"), t("date-range", "Date range"), t("date-and-price-range", "Date and price range")] },
    ],
  },
  {
    id: "g:shapes",
    name: "Geometric shapes",
    sections: [
      { name: "Brushes", tools: [t("brush", "Brush"), t("highlighter", "Highlighter")] },
      { name: "Arrows", tools: [t("arrow-marker", "Arrow marker"), t("arrow", "Arrow"), t("arrow-mark-up", "Arrow mark up"), t("arrow-mark-down", "Arrow mark down")] },
      {
        name: "Shapes",
        tools: [
          t("rectangle", "Rectangle", "R"), t("rotated-rectangle", "Rotated rectangle"), t("path", "Path"), t("circle", "Circle"), t("ellipse", "Ellipse"), t("polyline", "Polyline"), t("triangle", "Triangle"), t("arc", "Arc"), t("curve", "Curve"),
          t("double-curve", "Double curve"),
        ],
      },
    ],
  },
  {
    id: "g:text",
    name: "Annotation tools",
    sections: [
      {
        name: "Text and notes",
        tools: [t("text", "Text"), t("note", "Note"), t("price-note", "Price note"), t("pin", "Pin"), t("callout", "Callout"), t("comment", "Comment"), t("price-label", "Price label"), t("signpost", "Signpost"), t("flag-mark", "Flag mark")],
      },
    ],
  },
];
/** Emoji to put on the chart: one group, picked from a grid. */
export const ICONS_GROUP = "g:icons";
export const EMOJI = ["🚀", "📈", "📉", "🎯", "🔥", "💰", "💎", "⚠️", "❗", "❓", "✅", "❌", "⭐", "🐂", "🐻", "🐋", "👀", "👍", "👎", "🙂", "😎", "🤔", "😱", "💀", "🔔", "🔒", "⏰", "📌", "🟢", "🔴"];

export const TOOLS: Tool[] = TOOL_GROUPS.flatMap((g) => g.sections.flatMap((s) => s.tools));
const BY_KIND = new Map<string, Tool>(TOOLS.map((x) => [x.kind, x]));
export const toolOf = (kind: string): Tool | undefined => BY_KIND.get(kind);
const GROUP = new Map<string, ToolGroup>(TOOL_GROUPS.map((g) => [g.id, g]));
export const groupOf = (id: string): ToolGroup | undefined => GROUP.get(id);
const HOME = new Map<string, string>(TOOL_GROUPS.flatMap((g) => g.sections.flatMap((s) => s.tools.map((x) => [x.kind, g.id] as const))));

/** The buttons that are not drawing tools. */
export const ACTIONS: { id: string; label: string; Icon: ToolIcon }[] = [
  { id: "a:cursor", label: "Cursors", Icon: ICONS.cross },
  { id: "a:measure", label: "Measure", Icon: ICONS.measure },
  { id: "a:zoom", label: "Zoom in", Icon: ICONS.zoom },
  { id: "a:magnet", label: "Magnet", Icon: ICONS.magnet },
  { id: "a:stay", label: "Keep drawing", Icon: ICONS.stay },
  { id: "a:lock", label: "Lock all drawings", Icon: ICONS.lock },
  { id: "a:hide", label: "Hide drawings", Icon: ICONS.eye },
  { id: "a:remove", label: "Remove drawings", Icon: ICONS.trash },
];

/** TradingView's order. */
export const DEFAULT_BAR: string[] = ["a:cursor", ...TOOL_GROUPS.map((g) => g.id), ICONS_GROUP, "a:measure", "a:zoom", "a:magnet", "a:stay", "a:lock", "a:hide", "a:remove"];
/** Which stretch of the bar a button belongs to: a thin line is drawn where it changes. */
export const stretchOf = (id: string): number => (id === "a:measure" || id === "a:zoom" ? 1 : id === "a:remove" ? 3 : id.startsWith("a:") && id !== "a:cursor" ? 2 : 0);

const known = (id: string): boolean => BY_KIND.has(id) || DEFAULT_BAR.includes(id);

/** A saved bar with only what exists, each once. Nothing saved, or nothing usable: the default. An empty bar is a choice, and stays. */
export function barOf(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "null");
    if (!Array.isArray(v)) return DEFAULT_BAR;
    const kept = Array.from(new Set(v.filter((k): k is string => typeof k === "string" && known(k))));
    return kept.length || !v.length ? kept : DEFAULT_BAR;
  } catch {
    return DEFAULT_BAR;
  }
}
/** `id` put where `at` stands: before it when dragged up, after it when dragged down, so it lands under the pointer. */
export function moveTool(bar: readonly string[], id: string, at: string): string[] {
  const from = bar.indexOf(id);
  const to = bar.indexOf(at);
  if (from < 0 || to < 0 || from === to) return [...bar];
  const next = bar.filter((k) => k !== id);
  next.splice(to, 0, id);
  return next;
}
/** On or off the bar. One of the bar's own buttons comes back near where it belongs, a single tool goes last of the tools. */
export function toggleTool(bar: readonly string[], id: string): string[] {
  if (bar.includes(id)) return bar.filter((k) => k !== id);
  const rank = (k: string) => (DEFAULT_BAR.includes(k) ? DEFAULT_BAR.indexOf(k) : DEFAULT_BAR.indexOf("a:measure") - 0.5);
  const at = bar.findIndex((k) => rank(k) > rank(id));
  return at < 0 ? [...bar, id] : [...bar.slice(0, at), id, ...bar.slice(at)];
}

/** Which tool a group's button is: the last one used from it, else its first. */
export function topOf(group: ToolGroup, last: Record<string, string>): Tool {
  const kind = last[group.id];
  return (kind && HOME.get(kind) === group.id ? BY_KIND.get(kind) : undefined) ?? group.sections[0].tools[0];
}

/* ---- kept per account ---- */

function kept<T>(key: string, parse: (raw: string | null) => T) {
  const at = () => scopedKey(key);
  const listeners = new Set<() => void>();
  let cache: { v: T } | null = null;
  const read = (): T => {
    if (cache) return cache.v;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(at());
    } catch {
      /* the default */
    }
    return (cache = { v: parse(raw) }).v;
  };
  const tell = () => listeners.forEach((l) => l());
  // Changed on another device: read again.
  if (typeof window !== "undefined")
    window.addEventListener(CHART_STATE_EVENT, () => {
      cache = null;
      tell();
    });
  const set = (next: T | null) => {
    cache = { v: next ?? parse(null) };
    try {
      if (next) localStorage.setItem(at(), JSON.stringify(next));
      else localStorage.removeItem(at());
    } catch {
      /* kept for this visit only */
    }
    tell();
  };
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  return { read, set, use: () => useSyncExternalStore(subscribe, read) };
}

const bar = kept<string[]>("edgeline.terminal.toolbar.v1", barOf);
/** The bar's buttons in order. Null puts the default back. */
export const setToolBar = bar.set;
export const useToolBar = bar.use;

const last = kept<Record<string, string>>("edgeline.terminal.last-tools.v1", (raw) => {
  try {
    const v = JSON.parse(raw ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
});
export const useLastTools = last.use;
/** Remembered as its group's button. */
export function noteTool(kind: string): void {
  const g = HOME.get(kind);
  if (g && last.read()[g] !== kind) last.set({ ...last.read(), [g]: kind });
}

/** How drawing goes: the magnet, and whether a tool stays in hand after a drawing. Kept between visits, as on TradingView. */
export type DrawMode = { magnet: "off" | "weak" | "strong"; stay: boolean };
export function drawModeOf(raw: string | null): DrawMode {
  let v: any = null;
  try {
    v = JSON.parse(raw ?? "null");
  } catch {
    /* the default */
  }
  return { magnet: v?.magnet === "off" || v?.magnet === "strong" ? v.magnet : "weak", stay: v?.stay === true };
}
const drawMode = kept<DrawMode>("edgeline.terminal.draw-mode.v1", drawModeOf);
export const setDrawMode = drawMode.set;
export const useDrawMode = drawMode.use;
