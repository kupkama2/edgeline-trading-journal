/**
 * Drawing templates, as on TradingView: a named style per tool, picked from the selected drawing's panel. The fib
 * comes with his Bull and Bear templates; anything else can be saved from a drawing as it is. Kept per account
 * (and synced with the other chart settings).
 */
import { useSyncExternalStore } from "react";
import { scopedKey } from "@/lib/scoped-storage";
import { CHART_STATE_EVENT } from "@/lib/chart-sync";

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
    listeners.forEach((l) => l());
  });

export const useTemplates = (): Record<string, Template[]> => useSyncExternalStore(subscribe, read);
export function saveTemplate(kind: string, name: string, style: Record<string, unknown>): void {
  const all = { ...read() };
  const { edgelineTemplate: _drop, ...clean } = style;
  all[kind] = [...(all[kind] ?? []).filter((t) => t.name !== name), { name, style: clean }];
  write(all);
}
export function deleteTemplate(kind: string, name: string): void {
  const all = { ...read() };
  all[kind] = (all[kind] ?? []).filter((t) => t.name !== name);
  if (!all[kind].length) delete all[kind];
  write(all);
}
