import { useSyncExternalStore } from "react";

/**
 * Where a ticket sends a trade, and the risk on each, kept in this browser: the Terminal's ticket and the Call
 * Sheet's read and write the same keys, so a risk set in one is the risk in the other.
 */
const HL_RISK_KEY = "edgeline.terminal.hl-risk.v1";
const OWNIT_RISK_KEY = "edgeline.terminal.ownit-risk.v1";
export const VENUE_TICK_KEY = "edgeline.terminal.ticket-venues.v1";

export type VenueId = "hl" | "ownit";
export const VENUE_NAME: Record<VenueId, string> = { hl: "Hyperliquid", ownit: "Ownit" };
const RISK_KEY: Record<VenueId, string> = { hl: HL_RISK_KEY, ownit: OWNIT_RISK_KEY };
const RISK_DEFAULT: Record<VenueId, string> = { hl: "100", ownit: "700" };

export function readRisk(v: VenueId): string {
  try {
    return localStorage.getItem(RISK_KEY[v]) ?? RISK_DEFAULT[v];
  } catch {
    return RISK_DEFAULT[v];
  }
}
export function saveRisk(v: VenueId, risk: string): void {
  try {
    localStorage.setItem(RISK_KEY[v], risk);
  } catch {
    /* not kept */
  }
  told.forEach((l) => l());
}

const told = new Set<() => void>();
const elsewhere = (e: StorageEvent) => {
  // No key: the other tab cleared everything.
  if (e.key == null || e.key === HL_RISK_KEY || e.key === OWNIT_RISK_KEY) told.forEach((l) => l());
};
/** Calls back when a risk was set: by `saveRisk` on this page (nothing else may write the keys), or in another tab. */
export function onRisk(l: () => void): () => void {
  if (!told.size) window.addEventListener("storage", elsewhere);
  told.add(l);
  return () => {
    told.delete(l);
    if (!told.size) window.removeEventListener("storage", elsewhere);
  };
}
/** The risk as it is now, drawn again whenever it is set, wherever it is set. */
export function useRisk(v: VenueId): string {
  const now = () => readRisk(v);
  return useSyncExternalStore(onRisk, now, now);
}
export function readTicks(): Record<VenueId, boolean> {
  try {
    const v = JSON.parse(localStorage.getItem(VENUE_TICK_KEY) ?? "{}");
    return { hl: v.hl !== false, ownit: v.ownit !== false };
  } catch {
    return { hl: true, ownit: true };
  }
}
export function saveTicks(t: Record<VenueId, boolean>): void {
  try {
    localStorage.setItem(VENUE_TICK_KEY, JSON.stringify(t));
  } catch {
    /* not kept */
  }
}
