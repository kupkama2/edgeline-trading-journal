/** One setting kept in this browser per account (and synced where its key is), read by any part of the page through a hook. */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { CHART_STATE_EVENT } from "@/lib/chart-sync";
import { scopedKey } from "@/lib/scoped-storage";

/** Runs `take` when another device changed this setting, for what is read from storage once, when its part of the page opens. */
export function useTakenIn(key: string, take: () => void): void {
  const now = useRef(take);
  now.current = take;
  useEffect(() => {
    const on = (e: Event) => {
      const keys: string[] = (e as CustomEvent).detail?.keys ?? [];
      if (keys.includes(key.replace(/^edgeline\./, ""))) now.current();
    };
    window.addEventListener(CHART_STATE_EVENT, on);
    return () => window.removeEventListener(CHART_STATE_EVENT, on);
  }, [key]);
}

export function kept<T>(key: string, parse: (raw: string | null) => T) {
  const at = () => scopedKey(key);
  const listeners = new Set<() => void>();
  /** With the key it was read under: another account's is read again. */
  let cache: { k: string; v: T } | null = null;
  const read = (): T => {
    const k = at();
    if (cache?.k === k) return cache.v;
    let raw: string | null = null;
    try {
      raw = localStorage.getItem(k);
    } catch {
      /* the default */
    }
    return (cache = { k, v: parse(raw) }).v;
  };
  const tell = () => listeners.forEach((l) => l());
  // Changed on another device: read again.
  if (typeof window !== "undefined")
    window.addEventListener(CHART_STATE_EVENT, () => {
      cache = null;
      tell();
    });
  const set = (next: T | null) => {
    cache = { k: at(), v: next ?? parse(null) };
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
