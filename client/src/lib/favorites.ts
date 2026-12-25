/**
 * The owner's favourites, starred in the indicator list and the drawing bar: each shows on the floating bar over
 * the chart, one click to switch an indicator or pick a drawing tool. Kept per account in this browser. The
 * drawing bar on screen registers its manager here so the floating bar can pick its tools.
 */
import { useSyncExternalStore } from "react";
import { scopedKey } from "@/lib/scoped-storage";
import { CHART_STATE_EVENT } from "@/lib/chart-sync";

const KEY = () => scopedKey("edgeline.terminal.favourites.v1");
const listeners = new Set<() => void>();
let cache: string[] | null = null;

function read(): string[] {
  if (cache) return cache;
  try {
    const v = JSON.parse(localStorage.getItem(KEY()) ?? "[]");
    cache = Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    cache = [];
  }
  return cache;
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

/** "ind:vwap", "tool:rectangle", "tf:2h": in the order they were starred. */
export function useFavourites(): { list: string[]; has: (id: string) => boolean; toggle: (id: string) => void } {
  const list = useSyncExternalStore(subscribe, read);
  return {
    list,
    has: (id) => list.includes(id),
    toggle: (id) => {
      const next = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
      cache = next;
      try {
        localStorage.setItem(KEY(), JSON.stringify(next));
      } catch {
        /* kept for this visit only */
      }
      listeners.forEach((l) => l());
    },
  };
}

/* The drawing manager on screen, for the floating bar's tools. */
type ToolHost = { tool: () => string | null; setTool: (k: any) => void; on: (ev: "tool", f: (k: string | null) => void) => () => void; undo?: () => void; redo?: () => void };
let host: ToolHost | null = null;
const hostListeners = new Set<() => void>();
export function setToolHost(h: ToolHost | null): void {
  host = h;
  hostListeners.forEach((l) => l());
}
export function useToolHost(): ToolHost | null {
  return useSyncExternalStore(
    (l) => {
      hostListeners.add(l);
      return () => hostListeners.delete(l);
    },
    () => host,
  );
}
