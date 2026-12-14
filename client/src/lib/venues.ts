/**
 * Where a ticket sends a trade, and the risk on each, kept in this browser: the Terminal's ticket and the Call
 * Sheet's read and write the same keys, so a risk set in one is the risk in the other.
 */
export const HL_RISK_KEY = "edgeline.terminal.hl-risk.v1";
export const OWNIT_RISK_KEY = "edgeline.terminal.ownit-risk.v1";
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
