/**
 * Drawing templates, as on TradingView: a named style per tool, picked from the selected drawing's panel. The fib
 * comes with his Bull and Bear templates; anything else can be saved from a drawing as it is. Kept per account
 * (and synced with the other chart settings). Beside them, one style per tool can be the one new drawings start in.
 */
import { useSyncExternalStore } from "react";
import { scopedKey } from "@/lib/scoped-storage";
import { CHART_STATE_EVENT } from "@/lib/chart-sync";
import { templateOf } from "@/lib/drawing-style";

export type Template = { name: string; style: Record<string, unknown> };
const KEY = () => scopedKey("edgeline.terminal.drawing-templates.v1");
const listeners = new Set<() => void>();
let cache: Record<string, Template[]> | null = null;

function read(): Record<string, Template[]> {
  if (cache) return cache;
  try {
    const v = JSON.parse(localStorage.getItem(KEY()) ?? "{}");
    cache = v && typeof v === "object" ? v : {};
  } catch {
    cache = {};
  }
  return cache!;
}
function write(next: Record<string, Template[]>) {
  cache = next;
  try {
    localStorage.setItem(KEY(), JSON.stringify(next));
  } catch {
    /* kept for this visit only */
  }
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
if (typeof window !== "undefined")
  window.addEventListener(CHART_STATE_EVENT, () => {
    cache = null;
    defaults = null;
    listeners.forEach((l) => l());
  });

export const useTemplates = (): Record<string, Template[]> => useSyncExternalStore(subscribe, read);
export function saveTemplate(kind: string, name: string, style: Record<string, unknown>): void {
  const all = { ...read() };
  all[kind] = [...(all[kind] ?? []).filter((t) => t.name !== name), { name, style: templateOf(style) }];
  write(all);
}
export function deleteTemplate(kind: string, name: string): void {
  const all = { ...read() };
  all[kind] = (all[kind] ?? []).filter((t) => t.name !== name);
  if (!all[kind].length) delete all[kind];
  write(all);
}

/* ---- the style new drawings start in ---- */

const DEFAULTS_KEY = () => scopedKey("edgeline.terminal.drawing-defaults.v1");
let defaults: Record<string, Record<string, unknown>> | null = null;
function readDefaults(): Record<string, Record<string, unknown>> {
  if (defaults) return defaults;
  try {
    const v = JSON.parse(localStorage.getItem(DEFAULTS_KEY()) ?? "{}");
    defaults = v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    defaults = {};
  }
  return defaults!;
}
export const useDefaultStyles = (): Record<string, Record<string, unknown>> => useSyncExternalStore(subscribe, readDefaults);
/** The style chosen for a tool's new drawings, a copy; undefined when none was. */
export const defaultStyleOf = (kind: string): Record<string, unknown> | undefined => {
  const d = readDefaults()[kind];
  return d ? structuredClone(d) : undefined;
};
/** `style` null: new drawings start as they always did. A fib keeps its template's name, so it is not recoloured by its direction. */
export function setDefaultStyle(kind: string, style: Record<string, unknown> | null): void {
  const all = { ...readDefaults() };
  if (style) all[kind] = { ...templateOf(style), ...(style.edgelineTemplate ? { edgelineTemplate: style.edgelineTemplate } : {}), ...(style.edgelineFade === false ? { edgelineFade: false } : {}) };
  else delete all[kind];
  defaults = all;
  try {
    localStorage.setItem(DEFAULTS_KEY(), JSON.stringify(all));
  } catch {
    /* kept for this visit only */
  }
  listeners.forEach((l) => l());
}
