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

type Size = { width: number; height: number };

/** A saved position always wins. Otherwise leave space for the drawing panel,
 * and for the compact Market Read table (336px wide, 84px from the right).
 * Reserve it while starred so toggling it never moves the button. */
export function barPosition(chart: Size, bar: Size, saved: { x: number; y: number } | null, readStarred: boolean) {
  const x = saved?.x ?? 56;
  const room = chart.width - x - bar.width;
  const y = saved?.y ?? (readStarred && room < 336 + 84 + 8 ? 116 : 60);
  return {
    x: Math.max(0, Math.min(chart.width - bar.width, x)),
    y: Math.max(0, Math.min(chart.height - bar.height, y)),
  };
}

/* The drawing manager on screen, for the floating bar's tools. */
type ToolHost = { tool: () => string | null; setTool: (k: any) => void; on: (ev: "tool", f: (k: string | null) => void) => () => void; undo?: () => void; redo?: () => void };
/* Every chart with drawings on the page; the first is the one last under the pointer, else the first opened. */
let hosts: ToolHost[] = [];
const hostListeners = new Set<() => void>();
const setHosts = (next: ToolHost[]) => {
  const was = hosts[0];
  hosts = next;
  if (next[0] !== was) hostListeners.forEach((l) => l());
};
/** A chart whose tools the floating bar and the undo buttons can work: `use` when the pointer comes to it, `off` when it goes. */
export function addToolHost(h: ToolHost): { use: () => void; off: () => void } {
  setHosts([...hosts, h]);
  return { use: () => hosts.includes(h) && setHosts([h, ...hosts.filter((x) => x !== h)]), off: () => setHosts(hosts.filter((x) => x !== h)) };
}
export const firstToolHost = (): ToolHost | null => hosts[0] ?? null;
export function useToolHost(): ToolHost | null {
  return useSyncExternalStore(
    (l) => {
      hostListeners.add(l);
      return () => hostListeners.delete(l);
    },
    firstToolHost,
  );
}
