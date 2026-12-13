/**
 * Which coach levels the trader has already looked at: a level that was not on the chart before glows until the
 * mouse passes over it once. The first visit takes everything on screen as seen, so only what comes after glows.
 * Kept per account and synced with the chart.
 */
import { useSyncExternalStore } from "react";
import { scopedKey } from "@/lib/scoped-storage";
import { CHART_STATE_EVENT } from "@/lib/chart-sync";

type Store = { init: boolean; keys: Record<string, number> };
const KEY = () => scopedKey("edgeline.terminal.seen-levels.v1");
const MAX = 4000;
const listeners = new Set<() => void>();
let cache: Store | null = null;

function read(): Store {
  if (cache) return cache;
  try {
    const v = JSON.parse(localStorage.getItem(KEY()) ?? "{}");
    cache = { init: v?.init === true, keys: v?.keys && typeof v.keys === "object" ? v.keys : {} };
  } catch {
    cache = { init: false, keys: {} };
  }
  return cache!;
}
function write(next: Store) {
  // The oldest go first once there are too many.
  const entries = Object.entries(next.keys);
  if (entries.length > MAX) next = { ...next, keys: Object.fromEntries(entries.sort((a, b) => b[1] - a[1]).slice(0, MAX)) };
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

export const useSeenLevels = (): Store => useSyncExternalStore(subscribe, read);
export const levelKey = (l: { src: string; price: number; priceHigh: number | null; about?: { instrument?: string } }) => `${l.src}|${l.about?.instrument ?? ""}|${l.price}|${l.priceHigh ?? ""}`;

/** Marks levels as seen. `first` is the first visit: everything given is taken as seen without a glow. */
export function markSeen(keys: string[], first = false): void {
  const s = read();
  const fresh = keys.filter((k) => !s.keys[k]);
  if (!fresh.length && (s.init || !first)) return;
  const now = Date.now();
  write({ init: true, keys: { ...s.keys, ...Object.fromEntries(fresh.map((k) => [k, now])) } });
}
