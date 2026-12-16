/**
 * How much of a pair trade is the pair. The two sides are matched by value at entry: the smaller side is hedged
 * whole, and what the bigger side holds beyond it is a trade of its own, on its one leg when it has one.
 */
export interface PairLeg {
  id: number;
  direction: string;
  size: number | null;
  entryPrice: number | null;
}
export interface PairSplit {
  /** The value on each side that is hedged by the other. */
  hedged: number;
  /** The leg that holds more than the pair needs, with the value beyond it; null when the sides about match. */
  own: { id: number; direction: string; usd: number; share: number } | null;
}

/** A side within this share of the other counts as matched. */
const MATCHED = 0.1;

export function pairSplit(legs: PairLeg[]): PairSplit {
  const usd = (l: PairLeg) => Math.abs((l.size ?? 0) * (l.entryPrice ?? 0));
  const longs = legs.filter((l) => l.direction === "long");
  const shorts = legs.filter((l) => l.direction !== "long");
  const sum = (ls: PairLeg[]) => ls.reduce((a, l) => a + usd(l), 0);
  const L = sum(longs);
  const S = sum(shorts);
  const hedged = Math.min(L, S);
  const big = L >= S ? longs : shorts;
  const over = Math.abs(L - S);
  // The surplus is a leg's own only where one leg on that side carries it.
  const lead = big.slice().sort((a, b) => usd(b) - usd(a))[0];
  if (!lead || !(hedged > 0) || over <= MATCHED * Math.max(L, S) || usd(lead) < over) return { hedged, own: null };
  return { hedged, own: { id: lead.id, direction: lead.direction, usd: over, share: over / usd(lead) } };
}
