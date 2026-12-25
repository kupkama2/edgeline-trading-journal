/**
 * What the selected drawing's panel can change, as plain functions: a drawing's style in, the changed style out.
 * The tools keep their colours in different places (a fib in its levels, a position in its two zones, a profile in
 * its rows), and here is the one place that knows which.
 */
export type Dash = "solid" | "dashed" | "dotted";
export type Style = Record<string, any>;

/* ---- colours ---- */

const two = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
/** "#rgb", "#rrggbb", "#rrggbbaa", "rgb()" or "rgba()" as "#rrggbb" and an opacity. Null for anything else. */
export function parseColor(c: unknown): { hex: string; a: number } | null {
  if (typeof c !== "string") return null;
  const s = c.replace(/\s+/g, "").toLowerCase();
  const h3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  if (h3) return { hex: `#${h3[1]}${h3[1]}${h3[2]}${h3[2]}${h3[3]}${h3[3]}`, a: 1 };
  const h = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
  if (h) return { hex: `#${h[1]}`, a: h[2] ? parseInt(h[2], 16) / 255 : 1 };
  const m = /^rgba?\(([\d.]+),([\d.]+),([\d.]+)(?:,([\d.]+))?\)$/.exec(s);
  return m ? { hex: `#${two(+m[1])}${two(+m[2])}${two(+m[3])}`, a: m[4] == null ? 1 : Math.max(0, Math.min(1, +m[4])) } : null;
}
export function toColor(hex: string, a: number): string {
  if (a >= 1) return hex;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${+a.toFixed(3)})`;
}
/** Another colour at the opacity the old one had. */
const tint = (old: unknown, hex: string): string => toColor(hex, parseColor(old)?.a ?? 1);

/* ---- which tool keeps what where ---- */

const POSITIONS = new Set(["long-position", "short-position"]);
const PROFILES = new Set(["fixed-range-volume-profile", "anchored-volume-profile"]);
/** Tools with words of their own (`text` on the drawing). */
export const TEXT_KINDS = new Set(["text", "note", "price-note", "pin", "signpost", "callout", "comment"]);
/** Lines that can carry a label (`style.text`). */
export const LABEL_KINDS = new Set(["trend-line", "ray", "extended-line", "info-line", "arrow", "horizontal-line", "horizontal-ray", "vertical-line", "parallel-channel", "rectangle"]);
const NO_STROKE = new Set(["text", "comment", "price-label", "flag-mark", "arrow-mark-up", "arrow-mark-down", "position-forecast", "bar-pattern", "ghost-feed", "note", "price-note", "pin", "signpost", "font-icon", "arrow-marker", ...PROFILES]);
/** Tools whose levels carry the colours. The VWAP has levels too, but they are its bands. */
export const leveled = (kind: string, s: Style): boolean => Array.isArray(s.levels) && s.levels.length > 0 && kind !== "anchored-vwap" && kind !== "regression-trend";
/** A level drawn as a line, not one of the hair-thin steps that only shade the band under them. */
export const isLine = (l: Style): boolean => (l.width ?? 1) >= 0.5;

/* ---- colour ---- */

export type Swatch = { id: string; label: string; color: string; /** Whether its opacity can be set too. */ alpha: boolean };
const VP: Record<string, [string, string[]]> = { volume: ["Volume", ["upColor", "downColor"]], area: ["Value area", ["vaUpColor", "vaDownColor"]] };

/** The colours a drawing shows, for its panel: the line first, then the fill, the zones, the text. */
export function swatches(kind: string, s: Style): Swatch[] {
  if (PROFILES.has(kind))
    return [
      { id: "volume", label: "Volume", color: s.vp?.upColor ?? "#787b86", alpha: true },
      { id: "area", label: "Value area", color: s.vp?.vaUpColor ?? "#787b86", alpha: true },
      { id: "poc", label: "POC", color: s.vp?.poc?.color ?? "#ff9800", alpha: true },
    ];
  if (POSITIONS.has(kind))
    return [
      { id: "target", label: "Target", color: toColor(parseColor(s.targetColor)?.hex ?? "#787b86", 1 - (s.targetTransparency ?? 80) / 100), alpha: true },
      { id: "stop", label: "Stop", color: toColor(parseColor(s.stopColor)?.hex ?? "#787b86", 1 - (s.stopTransparency ?? 80) / 100), alpha: true },
    ];
  if (kind === "regression-trend") return [{ id: "line", label: "Line", color: s.regressionLines?.base?.color ?? s.color, alpha: true }];
  const many = leveled(kind, s);
  const out: Swatch[] = [{ id: "line", label: TEXT_KINDS.has(kind) && kind !== "callout" && kind !== "note" ? "Text" : "Line", color: many ? s.levels.find((l: Style) => l.visible && isLine(l))?.color ?? s.color : s.color, alpha: !many }];
  if (typeof s.fillBackground === "boolean" && (!many || s.backgroundColor)) out.push({ id: "fill", label: "Fill", color: toColor(parseColor(s.backgroundColor ?? s.color)?.hex ?? "#787b86", s.fillBackground ? 1 - (s.transparency ?? 80) / 100 : 0), alpha: true });
  if (kind === "note" || kind === "callout" || kind === "price-label") out.push({ id: "text", label: "Text", color: s.textColor ?? "#ffffff", alpha: true });
  return out;
}

/** One of those colours changed. `a`: the opacity asked for. */
export function setSwatch(kind: string, s: Style, id: string, hex: string, a: number): Style {
  const c = toColor(hex, a);
  if (VP[id] && PROFILES.has(kind)) return { ...s, vp: { ...s.vp, ...Object.fromEntries(VP[id][1].map((k) => [k, c])) } };
  if (id === "poc") return { ...s, vp: { ...s.vp, poc: { ...s.vp?.poc, visible: a > 0, color: c } } };
  const see = Math.round((1 - a) * 100);
  if (id === "target") return { ...s, targetColor: hex, targetTransparency: see };
  if (id === "stop") return { ...s, stopColor: hex, stopTransparency: see };
  if (id === "fill") return { ...s, backgroundColor: hex, transparency: see, fillBackground: a > 0 };
  if (id === "text") return { ...s, textColor: c };
  if (kind === "regression-trend" && s.regressionLines) return { ...s, color: c, regressionLines: Object.fromEntries(Object.entries(s.regressionLines as Style).map(([k, l]) => [k, { ...l, color: c }])) };
  // Every level in the one colour, each as strong as it was: the shading of his fib stays a gradient.
  if (leveled(kind, s)) return { ...s, color: tint(s.color, hex), levels: s.levels.map((l: Style) => ({ ...l, color: tint(l.color, hex) })) };
  return { ...s, color: c, ...(kind === "price-label" ? { backgroundColor: hex, borderColor: hex } : kind === "note" || kind === "callout" ? {} : { textColor: c }) };
}

/* ---- the line ---- */

export const hasStroke = (kind: string): boolean => !NO_STROKE.has(kind) && !POSITIONS.has(kind);
/** The widths offered. A highlighter is a broad stroke. */
export const widthsOf = (kind: string): number[] => (kind === "highlighter" ? [10, 20, 30, 40] : [1, 2, 3, 4]);
export const widthOf = (kind: string, s: Style): number => (leveled(kind, s) ? s.levels.find((l: Style) => l.visible && isLine(l))?.width : kind === "regression-trend" ? s.regressionLines?.base?.width : undefined) ?? s.width ?? 1;
export const dashOf = (kind: string, s: Style): Dash => (leveled(kind, s) ? s.levels.find((l: Style) => l.visible && isLine(l))?.style : kind === "regression-trend" ? s.regressionLines?.base?.style : undefined) ?? s.lineStyle ?? "solid";
function setLine(kind: string, s: Style, own: Style, level: Style): Style {
  const next: Style = { ...s, ...own };
  if (leveled(kind, s)) next.levels = s.levels.map((l: Style) => (isLine(l) ? { ...l, ...level } : l));
  if (kind === "regression-trend" && s.regressionLines) next.regressionLines = Object.fromEntries(Object.entries(s.regressionLines as Style).map(([k, l]) => [k, { ...l, ...level }]));
  return next;
}
export const setWidth = (kind: string, s: Style, width: number): Style => setLine(kind, s, { width }, { width });
export const setDash = (kind: string, s: Style, dash: Dash): Style => setLine(kind, s, { lineStyle: dash }, { style: dash });

/* ---- levels ---- */

export type LevelRow = { i: number; coeff: number; color: string; visible: boolean };
/** The levels drawn as lines, in order, each with its place in the style's own list. */
export const levelRows = (s: Style): LevelRow[] =>
  (s.levels ?? []).flatMap((l: Style, i: number) => (isLine(l) ? [{ i, coeff: l.coeff, color: l.color, visible: l.visible !== false }] : [])).sort((a: LevelRow, b: LevelRow) => a.coeff - b.coeff);
export const setLevel = (s: Style, i: number, change: Style): Style => ({ ...s, levels: s.levels.map((l: Style, j: number) => (j === i ? { ...l, ...change } : l)) });
/**
 * A level added, in the colour of the others. The band under a level is filled in its colour, so on a fib shaded by
 * hair-thin steps (fibLevels in chart-drawings) the new line gets a clear step under it and spills nothing.
 */
export function addLevel(s: Style, coeff: number): Style {
  const levels: Style[] = s.levels ?? [];
  if (!Number.isFinite(coeff)) return s;
  const have = levels.findIndex((l) => isLine(l) && Math.abs(l.coeff - coeff) < 1e-6);
  if (have >= 0) return setLevel(s, have, { visible: true });
  const like = levels.find((l) => l.visible && isLine(l));
  const color = like?.color ?? s.color ?? "#9598a1";
  const add: Style[] = [{ coeff, color, visible: true, width: like?.width ?? 1, ...(like?.style ? { style: like.style } : {}) }];
  if (levels.some((l) => !isLine(l))) add.unshift({ coeff: coeff - 0.0001, color: toColor(parseColor(color)?.hex ?? "#9598a1", 0), visible: true, width: 0.01 });
  return { ...s, levels: [...levels, ...add].sort((a, b) => a.coeff - b.coeff) };
}

/* ---- switches ---- */

const LINES = new Set(["trend-line", "ray", "extended-line", "info-line", "arrow"]);
/** The yes-or-no settings a tool has: the style's own field, and what it is called. */
export function switches(kind: string): [string, string][] {
  const extend: [string, string][] = [["extendLeft", "Extend left"], ["extendRight", "Extend right"]];
  if (LINES.has(kind)) return [...extend, ["showPriceLabels", "Prices on the scale"], ["showStats", "Stats"], ["showMiddlePoint", "Middle point"]];
  if (kind === "parallel-channel" || kind === "rectangle" || kind === "flat-top-bottom" || kind === "disjoint-channel") return extend;
  if (kind === "fib-retracement") return [["showPrices", "Prices"], ["reverse", "Reverse"]];
  if (kind === "trend-based-fib-extension" || kind === "fib-channel") return [...extend, ["showPrices", "Prices"], ["reverse", "Reverse"]];
  if (kind === "horizontal-line" || kind === "horizontal-ray" || POSITIONS.has(kind)) return [["showPriceLabels", "Price on the scale"]];
  if (kind === "cross-line") return [["showPriceLabels", "Price on the scale"], ["showTime", "Time on the scale"]];
  if (kind === "vertical-line") return [["showTime", "Time on the scale"]];
  return [];
}

/* ---- templates ---- */

/** What belongs to one drawing and never to a template: a position's distances in price, an angle, its own words. */
const OWN = ["stopLevel", "profitLevel", "angle", "text", "edgelineTemplate", "edgelineFade"];
export const templateOf = (s: Style): Style => Object.fromEntries(Object.entries(s).filter(([k]) => !OWN.includes(k)));
/** A template put on a drawing, which keeps what is its own. */
export const applyTemplate = (s: Style, t: Style): Style => ({ ...templateOf(t), ...Object.fromEntries(OWN.filter((k) => k !== "edgelineTemplate" && s[k] !== undefined).map((k) => [k, s[k]])) });
