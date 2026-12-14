/**
 * Entries spread across a zone: one total risk split over several limit orders between the zone's two ends, all
 * with the same stop and target.
 *
 * "equal": every bit is the same size. "skewed": the size grows bit by bit toward the better price (deeper in the
 * zone, nearer the stop), so the average entry is better and less is filled if price only tags the near edge.
 * Either way the bits' losses at the stop add up to the total risk.
 */
export type LadderMode = "equal" | "skewed";
export interface LadderIn {
  long: boolean;
  /** The zone's two ends, either order. */
  lo: number;
  hi: number;
  stop: number;
  /** How many orders: 1 to 10. */
  bits: number;
  mode: LadderMode;
  /** Dollars lost if every bit fills and the stop is hit. */
  risk: number;
}
export interface LadderBit {
  entry: number;
  /** This bit's share of the risk: what sizes it. */
  risk: number;
  /** Units, before the venue's rounding. */
  size: number;
}
export const LADDER_MAX_BITS = 10;

export function ladder(p: LadderIn): { bits: LadderBit[]; avg: number | null; problems: string[] } {
  const problems: string[] = [];
  const n = Math.max(1, Math.min(LADDER_MAX_BITS, Math.round(p.bits)));
  const lo = Math.min(p.lo, p.hi);
  const hi = Math.max(p.lo, p.hi);
  if (!(lo > 0) || !(p.stop > 0)) problems.push("the zone and the stop are needed");
  else if (p.long ? p.stop >= lo : p.stop <= hi) problems.push(`the stop has to be ${p.long ? "below" : "above"} the whole zone`);
  if (!(p.risk > 0)) problems.push("risk is needed");
  if (problems.length) return { bits: [], avg: null, problems };
  // From the near edge (first reached) to the far one, the better price last.
  const near = p.long ? hi : lo;
  const far = p.long ? lo : hi;
  const prices = n === 1 || lo === hi ? [near] : Array.from({ length: n }, (_, i) => near + ((far - near) * i) / (n - 1));
  const weights = prices.map((_, i) => (p.mode === "skewed" ? i + 1 : 1));
  // Size k·w at each price; the losses k·w·|entry − stop| add up to the risk.
  const perUnit = prices.reduce((a, x, i) => a + weights[i] * Math.abs(x - p.stop), 0);
  const k = p.risk / perUnit;
  const bits = prices.map((entry, i) => {
    const size = k * weights[i];
    return { entry, size, risk: size * Math.abs(entry - p.stop) };
  });
  const units = bits.reduce((a, b) => a + b.size, 0);
  return { bits, avg: bits.reduce((a, b) => a + b.entry * b.size, 0) / units, problems };
}
