/**
 * What the chart on screen shows, for the chat: the page with a chart (the Terminal) registers a function that
 * describes it — the market, the timeframe, the price, the read, the coaches' levels, what was drawn, the order
 * ticket — and takes a picture of it. The chat asks for it when a question is sent with the chart switched on.
 */
import { useSyncExternalStore } from "react";

export type ChartScreen = { title: string; text: string; image: { media: "image/jpeg" | "image/png"; data: string } | null };
type Provider = () => ChartScreen | null;

let provider: Provider | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

/** Registers the chart on screen; the function returned takes it off again (only if it is still this one). */
export function setChartScreen(p: Provider): () => void {
  provider = p;
  tell();
  return () => {
    if (provider !== p) return;
    provider = null;
    tell();
  };
}

/** The chart on screen now, or null on a page without one. */
export function readChartScreen(): ChartScreen | null {
  try {
    return provider?.() ?? null;
  } catch {
    return null;
  }
}

/** Whether a page has a chart to send, for the chat's switch. */
export function useHasChartScreen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => provider != null,
  );
}

/** A canvas as a JPEG at most `max` pixels wide and 2000 high (the API's limit once a request holds many pictures), base64 without its data-URL prefix. */
export function canvasJpeg(c: HTMLCanvasElement, max = 1400): string | null {
  try {
    const k = Math.min(1, max / Math.max(1, c.width), 2000 / Math.max(1, c.height));
    const out = document.createElement("canvas");
    out.width = Math.round(c.width * k);
    out.height = Math.round(c.height * k);
    const g = out.getContext("2d");
    if (!g) return null;
    g.fillStyle = "#131722";
    g.fillRect(0, 0, out.width, out.height);
    g.drawImage(c, 0, 0, out.width, out.height);
    return out.toDataURL("image/jpeg", 0.82).split(",")[1] ?? null;
  } catch {
    return null;
  }
}
