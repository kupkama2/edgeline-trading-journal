/**
 * How the chart's own indicator lines are drawn: colour, opacity, width and solid / dashed / dotted, as in
 * TradingView's style tab. The defaults are the owner's TradingView template; anything changed is kept per account
 * in this browser and can be put back, one line or all.
 */
import { useSyncExternalStore } from "react";
import { scopedKey } from "@/lib/scoped-storage";
import { CHART_STATE_EVENT } from "@/lib/chart-sync";

export type LineDash = "solid" | "dashed" | "dotted";
export interface LineLook {
  color: string;
  opacity: number;
  width: number;
  dash: LineDash;
}
type Def = LineLook & { label: string; group: string; /** Only its width and dash: its colour follows the band's direction. */ noColor?: boolean; /** Only a colour. */ colorOnly?: boolean };

export const LINE_DEFAULTS = {
  bandUp: { label: "Up", group: "Band", color: "#FF9800", opacity: 1, width: 1, dash: "solid", colorOnly: true },
  bandDown: { label: "Down", group: "Band", color: "#4C8DFF", opacity: 1, width: 1, dash: "solid", colorOnly: true },
  bandChop: { label: "Choppy", group: "Band", color: "#787B86", opacity: 1, width: 1, dash: "solid", colorOnly: true },
  band13: { label: "EMA 13", group: "Band", color: "", opacity: 1, width: 1, dash: "solid", noColor: true },
  band25: { label: "EMA 25", group: "Band", color: "", opacity: 1, width: 1, dash: "dotted", noColor: true },
  band32: { label: "EMA 32", group: "Band", color: "", opacity: 1, width: 1, dash: "solid", noColor: true },
  ma100: { label: "MA100", group: "Structure MAs", color: "#C5C8D0", opacity: 0.55, width: 1, dash: "solid" },
  ma200: { label: "MA200", group: "Structure MAs", color: "#A3A6AF", opacity: 0.55, width: 1, dash: "dashed" },
  ma300: { label: "MA300", group: "Structure MAs", color: "#82858F", opacity: 0.55, width: 1, dash: "dotted" },
  h4: { label: "4h 200", group: "Structure MAs", color: "#E8EAED", opacity: 0.55, width: 2, dash: "solid" },
  vwap: { label: "VWAP", group: "VWAP", color: "#2962FF", opacity: 1, width: 2, dash: "dotted" },
} satisfies Record<string, Def>;
export type LineId = keyof typeof LINE_DEFAULTS;
export type LineLooks = Record<LineId, LineLook>;
export const LINE_IDS = Object.keys(LINE_DEFAULTS) as LineId[];

const KEY = () => scopedKey("edgeline.terminal.line-styles.v1");
const listeners = new Set<() => void>();
let cache: { saved: Partial<Record<LineId, Partial<LineLook>>>; merged: LineLooks } | null = null;

const clean = (v: any): Partial<LineLook> => {
  const out: Partial<LineLook> = {};
  if (typeof v?.color === "string" && /^#[0-9a-f]{6}$/i.test(v.color)) out.color = v.color;
  if (Number.isFinite(v?.opacity)) out.opacity = Math.max(0.05, Math.min(1, v.opacity));
  if (Number.isFinite(v?.width)) out.width = Math.max(1, Math.min(4, Math.round(v.width)));
  if (v?.dash === "solid" || v?.dash === "dashed" || v?.dash === "dotted") out.dash = v.dash;
  return out;
};
const merge = (saved: Partial<Record<LineId, Partial<LineLook>>>): LineLooks =>
  Object.fromEntries(LINE_IDS.map((id) => {
    const d = LINE_DEFAULTS[id];
    return [id, { color: d.color, opacity: d.opacity, width: d.width, dash: d.dash as LineDash, ...saved[id] }];
  })) as LineLooks;

function read() {
  if (cache) return cache;
  let saved: Partial<Record<LineId, Partial<LineLook>>> = {};
  try {
    const v = JSON.parse(localStorage.getItem(KEY()) ?? "{}");
    for (const id of LINE_IDS) if (v?.[id]) saved[id] = clean(v[id]);
  } catch {
    saved = {};
  }
  cache = { saved, merged: merge(saved) };
  return cache;
}
function write(saved: Partial<Record<LineId, Partial<LineLook>>>) {
  cache = { saved, merged: merge(saved) };
  try {
    localStorage.setItem(KEY(), JSON.stringify(saved));
  } catch {
    /* kept for this visit only */
  }
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
// Changed on another device: read again.
if (typeof window !== "undefined")
  window.addEventListener(CHART_STATE_EVENT, () => {
    cache = null;
    listeners.forEach((l) => l());
  });

export const useLineLooks = (): LineLooks => useSyncExternalStore(subscribe, () => read().merged);
/** Lines changed from the default. */
export const useChangedLines = (): LineId[] => Object.keys(useSyncExternalStore(subscribe, () => read().saved)) as LineId[];
export function setLineLook(id: LineId, change: Partial<LineLook>): void {
  const saved = { ...read().saved };
  const next = { ...saved[id], ...clean(change) };
  const d = LINE_DEFAULTS[id];
  // Keep only what differs from the default.
  for (const k of Object.keys(next) as (keyof LineLook)[]) if (next[k] === (d as LineLook)[k]) delete next[k];
  if (Object.keys(next).length) saved[id] = next;
  else delete saved[id];
  write(saved);
}
/** Back to the template: one line, or every line. */
export function resetLineLooks(id?: LineId): void {
  if (!id) return write({});
  const saved = { ...read().saved };
  delete saved[id];
  write(saved);
}

/** A colour at its opacity, for the chart. */
export const lookColor = (l: Pick<LineLook, "color" | "opacity">): string => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(l.color);
  return m && l.opacity < 1 ? `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${l.opacity})` : l.color;
};
