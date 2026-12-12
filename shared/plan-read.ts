/** What the day's plan says, read into its parts: the positions to get into, out of, to watch, and the rest. */
export interface PlanItem {
  symbol: string;
  note: string;
  /** Prices the plan gives for it, to draw on its chart. */
  levels: number[];
}
export interface PlanRead {
  /** The plan text it was read from, so a later edit is known to need a new reading. */
  from: string;
  enter: (PlanItem & { side: "long" | "short" })[];
  exit: PlanItem[];
  watch: PlanItem[];
  general: string[];
}

export function parsePlanRead(raw: string | null | undefined, body: string): PlanRead | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as PlanRead;
    return p && p.from === body ? p : null;
  } catch {
    return null;
  }
}
