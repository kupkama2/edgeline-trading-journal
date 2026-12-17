/**
 * What he took off a chart with the eye on its hover card: a level, or the day strip. Kept per market in this
 * browser, listed on the chart so each comes back with one click.
 */
import { useCallback, useEffect, useState } from "react";
import { scopedKey } from "@/lib/scoped-storage";

const KEY = "edgeline.chart.hidden.v1";
const EVENT = "edgeline:chart-hidden";
export interface HiddenItem {
  id: string;
  label: string;
}
type Store = Record<string, HiddenItem[]>;

/** The day strip's id in the hidden list. */
export const DAYS_ID = "days";
/** Lines worked out again every day (or a watched setup that moves with its leg) keep their id as the price moves; a coach's level is that price. */
const MOVING = ["atr", "daily", "alert", "watch"];

/** A level's id in the hidden list. */
export function levelId(l: { src: string; title: string; price: number; about?: { label?: string } | null }): string {
  const name = (l.about?.label || l.title).replace(/\s*✓$/, "");
  return MOVING.includes(l.src) ? `${l.src}|${name}` : `${l.src}|${name}|${l.price}`;
}

const read = (): Store => {
  try {
    const v = JSON.parse(localStorage.getItem(scopedKey(KEY)) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
};

export function useChartHidden(market: string | null | undefined) {
  const [all, setAll] = useState<Store>(read);
  useEffect(() => {
    const on = () => setAll(read());
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const m = market ?? "";
  const list = all[m] ?? [];
  const write = useCallback(
    (next: HiddenItem[]) => {
      const store = read();
      if (next.length) store[m] = next.slice(-80);
      else delete store[m];
      try {
        localStorage.setItem(scopedKey(KEY), JSON.stringify(store));
      } catch {
        /* kept for this visit only */
      }
      setAll(store);
      window.dispatchEvent(new Event(EVENT));
    },
    [m],
  );
  const hide = useCallback((item: HiddenItem) => write([...(read()[m] ?? []).filter((x) => x.id !== item.id), item]), [m, write]);
  const show = useCallback((id: string) => write((read()[m] ?? []).filter((x) => x.id !== id)), [m, write]);
  const showAll = useCallback(() => write([]), [write]);
  return { list, has: (id: string) => list.some((x) => x.id === id), hide, show, showAll };
}
