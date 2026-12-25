/**
 * What a press on the chart does when it is neither the plain cursor nor a drawing tool: measure, zoom into a box,
 * or erase the drawing under it. Picked on the drawing bar, read by the chart. One at a time, on every chart shown.
 */
import { useSyncExternalStore } from "react";

export type ChartMode = "measure" | "zoom" | "eraser" | null;
let mode: ChartMode = null;
const listeners = new Set<() => void>();
export const chartMode = (): ChartMode => mode;
export function setChartMode(next: ChartMode): void {
  if (mode === next) return;
  mode = next;
  listeners.forEach((l) => l());
}
export const useChartMode = (): ChartMode =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    chartMode,
    chartMode,
  );

/* What each zoom took the chart from, newest last: the bar's zoom out goes back one at a time. */
type Back = { owner: object; run: () => void };
let backs: Back[] = [];
export function pushZoom(owner: object, run: () => void): void {
  backs = [...backs, { owner, run }];
  listeners.forEach((l) => l());
}
export function zoomOut(): void {
  const b = backs[backs.length - 1];
  backs = backs.slice(0, -1);
  listeners.forEach((l) => l());
  b?.run();
}
/** A chart gone, or rebuilt on other bars: its zooms with it. */
export function forgetZooms(owner: object): void {
  if (!backs.some((b) => b.owner === owner)) return;
  backs = backs.filter((b) => b.owner !== owner);
  listeners.forEach((l) => l());
}
const zoomed = () => backs.length > 0;
export const useZoomed = (): boolean =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    zoomed,
    zoomed,
  );
