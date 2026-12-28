/**
 * Which trades on different accounts are one: by the call they were sent for, or, where the owner placed them himself,
 * by the owner's own rule: opened close together, entered close together, with the same stop and target.
 */

/** A trade as it was meant, before anything was moved. */
export interface Meant {
  symbol: string;
  side: string;
  entry: number;
  stop?: number | null;
  target?: number | null;
  /** When it was given or opened (ms). */
  at: number;
}
const TOGETHER = 2 * 3600_000;
const near = (a: number, b: number, off: number) => Math.abs(a - b) <= off;
const name = (s: string) => s.replace(/^[a-z]+:/, "").trim().toUpperCase();

/** How far apart the entries are, or null when they are not one trade. `after`: how much later the second may be. */
export function sameTrade(a: Meant, b: Meant, after = TOGETHER): number | null {
  if (name(a.symbol) !== name(b.symbol) || a.side !== b.side || !(a.entry > 0) || !(b.entry > 0) || a.stop == null || b.stop == null) return null;
  if (b.at - a.at > after || a.at - b.at > TOGETHER) return null;
  const wide = Math.min(Math.abs(a.entry - a.stop), Math.abs(b.entry - b.stop));
  // Each venue rounds a price to its own step.
  const step = Math.max(a.entry * 0.0002, wide * 0.02);
  if (!near(a.stop, b.stop, step)) return null;
  if (a.target == null || b.target == null ? a.target != b.target : !near(a.target, b.target, step)) return null;
  const apart = Math.abs(a.entry - b.entry);
  return apart <= Math.max(a.entry * 0.005, wide / 4) ? apart : null;
}
