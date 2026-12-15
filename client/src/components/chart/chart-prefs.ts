/**
 * Small chart settings kept per account in this browser (sessions on or off, the price-scale mode), shared live
 * between every chart on the page: switching one switches them all.
 */
import { useSyncExternalStore } from "react";
import { scopedKey } from "@/lib/scoped-storage";

const listeners = new Set<() => void>();
/** The choices of this page, for when storage is unavailable. */
const memory = new Map<string, string>();
const keyOf = (name: string) => scopedKey(`edgeline.chart.${name}`);

function read(name: string): string | null {
  try {
    return localStorage.getItem(keyOf(name)) ?? memory.get(name) ?? null;
  } catch {
    return memory.get(name) ?? null;
  }
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useChartPref<T extends string>(name: string, fallback: T, valid: readonly T[]): [T, (v: T) => void] {
  const raw = useSyncExternalStore(subscribe, () => read(name), () => null);
  const value = valid.includes(raw as T) ? (raw as T) : fallback;
  const set = (v: T) => {
    memory.set(name, v);
    try {
      localStorage.setItem(keyOf(name), v);
    } catch {
      // Private mode or full storage: the choice holds until the page is left.
    }
    listeners.forEach((f) => f());
  };
  return [value, set];
}
