/**
 * The chat's own version of a setup it rated, per market: drawn next to the trader's on the Terminal chart
 * with the levels it named, behind the chart's AI switch. Kept per account and synced with the chart.
 */
import { useSyncExternalStore } from "react";
import { scopedKey } from "@/lib/scoped-storage";
import { CHART_STATE_EVENT } from "@/lib/chart-sync";

export type AiSetup = {
  side: "long" | "short";
  entry: number;
  stop: number;
  targets: number[];
  levels: { price: number; label: string }[];
  at: string;
  /** The trader's own trade as the chat read it off a pasted picture, to set up as it was drawn. */
  mine?: { entry: number; stop: number; target: number | null };
};
/** As chart-drawings' drawingsMarket (kept here so the chat does not load the drawing library): BTCUSDT and BTC are one market. */
const drawingsMarket = (symbol: string) => symbol.toUpperCase().replace(/^.*:/, "").replace(/(USDT|USDC)$/, "") || symbol.toUpperCase();
export const aiMarket = drawingsMarket;
type Store = { show: boolean; by: Record<string, AiSetup> };

const KEY = () => scopedKey("edgeline.terminal.ai-setup.v1");
const listeners = new Set<() => void>();
let cache: Store | null = null;

function read(): Store {
  if (cache) return cache;
  try {
    const v = JSON.parse(localStorage.getItem(KEY()) ?? "{}");
    cache = { show: v?.show !== false, by: v?.by && typeof v.by === "object" ? v.by : {} };
  } catch {
    cache = { show: true, by: {} };
  }
  return cache!;
}
function write(next: Store) {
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

export const useAiSetups = (): Store => useSyncExternalStore(subscribe, read);

/** What the chat's suggest_setup tool was called with; a stop or target on the wrong side is dropped. */
export function saveAiSetup(input: any): (AiSetup & { coin: string }) | null {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
  const side = input?.side === "short" ? "short" : input?.side === "long" ? "long" : null;
  const entry = n(input?.entry);
  const stop = n(input?.stop);
  const coin = typeof input?.coin === "string" ? input.coin : null;
  if (!side || entry == null || stop == null || !coin) return null;
  const dir = side === "long" ? 1 : -1;
  if ((entry - stop) * dir <= 0) return null;
  const targets = (Array.isArray(input.targets) ? input.targets : []).map(n).filter((t: number | null): t is number => t != null && (t - entry) * dir > 0).slice(0, 4);
  const levels = (Array.isArray(input.levels) ? input.levels : [])
    .map((l: any) => ({ price: n(l?.price), label: String(l?.label ?? "").slice(0, 32) }))
    .filter((l: { price: number | null }) => l.price != null)
    .slice(0, 10) as AiSetup["levels"];
  const dE = n(input.drawn?.entry);
  const dS = n(input.drawn?.stop);
  const dT = n(input.drawn?.target);
  const mine = dE != null && dS != null && (dE - dS) * dir > 0 ? { entry: dE, stop: dS, target: dT != null && (dT - dE) * dir > 0 ? dT : null } : undefined;
  const made: AiSetup = { side, entry, stop, targets, levels, at: new Date().toISOString(), ...(mine ? { mine } : {}) };
  const s = read();
  write({ show: true, by: { ...s.by, [drawingsMarket(coin)]: made } });
  return { ...made, coin };
}
export function showAiSetups(on: boolean): void {
  write({ ...read(), show: on });
}
export function clearAiSetup(market: string): void {
  const s = read();
  const { [drawingsMarket(market)]: _gone, ...rest } = s.by;
  write({ ...s, by: rest });
}
