/**
 * Which trades on different accounts are one: by the call they were sent for, or, where the owner placed them himself,
 * by the owner's own rule: opened close together, entered close together, with the same stop and target.
 */

/** A trade as it was meant. What was moved since is given beside it: two are the same by either. */
export interface Meant {
  symbol: string;
  /** The market it is traded on, where that has a name of its own: the prices are of it. */
  coin?: string;
  side: string;
  entry: number;
  stop?: number | null;
  target?: number | null;
  /** When it was given, sent or opened (ms), 0 where only the latest it can have been is known, and until when it could be got into: its fill, or now for one that waits. */
  at: number;
  to?: number;
  /** The stop and target it has now, where they are not those. */
  moved?: { stop?: number | null; target?: number | null };
}
const TOGETHER = 2 * 3600_000;
/** Got into this close together, a price that has run is still the same trade: the stop says so. By how many of the nearer stop's distance. */
const CHASED = { within: 30 * 60_000, by: 1.5 };
const near = (a: number, b: number, off: number) => Math.abs(a - b) <= off;
const name = (s: string) => s.replace(/^[a-z]+:/, "").trim().toUpperCase();

const names = (m: Meant) => [m.symbol, ...(m.coin ? [m.coin] : [])].map(name);

/** How far apart the entries are, or null when they are not one trade. One whose target is the same too is always the nearer. */
export function sameTrade(a: Meant, b: Meant): number | null {
  if (!names(a).some((x) => names(b).includes(x)) || a.side !== b.side || !(a.entry > 0) || !(b.entry > 0) || a.stop == null || b.stop == null) return null;
  const later = Math.max(b.at - (a.to ?? a.at), a.at - (b.to ?? b.at));
  if (later > TOGETHER) return null;
  const wide = Math.min(Math.abs(a.entry - a.stop), Math.abs(b.entry - b.stop));
  // Each venue rounds a price to its own step.
  const step = Math.max(a.entry * 0.0002, wide * 0.02);
  const was = (m: Meant, k: "stop" | "target") => [m[k] ?? null, ...(m.moved && k in m.moved ? [m.moved[k] ?? null] : [])];
  // Of one whose time is not known, only that the other was still to be had when it was first seen.
  const seen = (x: Meant, y: Meant) => (y.to ?? Infinity) >= (x.to ?? 0) - TOGETHER;
  const soon = a.at && b.at ? Math.abs(a.at - b.at) <= CHASED.within : (!!a.at || seen(a, b)) && (!!b.at || seen(b, a));
  const same = (k: "stop" | "target") => was(a, k).some((x) => was(b, k).some((y) => (x == null || y == null ? x === y : near(x, y, step))));
  // One with no target says nothing against the other's: a coach may give none, and some venues will not take an order without.
  const untold = soon && [a, b].some((m) => was(m, "target").every((x) => x == null));
  const told = same("target");
  if (!same("stop") || (!told && !untold)) return null;
  const apart = Math.abs(a.entry - b.entry);
  const right = (a.entry - a.stop) * (b.entry - b.stop) > 0;
  return apart <= Math.max(a.entry * 0.005, wide / 4) || (right && soon && apart <= wide * CHASED.by) ? apart + (told ? 0 : b.entry) : null;
}
