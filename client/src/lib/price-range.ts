export interface PriceRange {
  entry?: number | null;
  stop?: number | null;
  target?: number | null;
  mark?: number | null;
  order?: number | null;
}

/** Favourable moves go right for either side. Include moves beyond a bracket. */
export function priceRange(levels: PriceRange, short = false, entries: (number|null)[] = []) {
  const values = [...Object.values(levels), ...entries].filter((v): v is number => v != null && Number.isFinite(v));
  const high = Math.max(...values);
  const low = Math.min(...values);
  if (!(high > low)) return null;
  const x = (price?: number | null) => price == null || !Number.isFinite(price) ? null : (short ? high - price : price - low) / (high - low);
  return { ...(entries.length ? { entries:entries.map(x) } : {}), entry:x(levels.entry), stop:x(levels.stop), target:x(levels.target), mark:x(levels.mark), order:x(levels.order) };
}

export function distance(level?: number | null, mark?: number | null) {
  if (level == null || mark == null || mark <= 0 || !Number.isFinite(level + mark)) return null;
  const pct = Math.abs(level - mark) / mark * 100;
  return pct > 0 && pct < 0.01 ? "<0.01%" : pct.toFixed(2) + "%";
}

/** Direction is the price move needed from market, independent of long/short. */
export function entryGap(entry?: number | null, mark?: number | null, zone?: { lo: number; hi: number } | null) {
  const edge = zone && mark != null ? Math.min(zone.hi, Math.max(zone.lo, mark)) : entry;
  const pct = distance(edge, mark);
  if (!pct || edge == null || edge <= 0 || mark == null) return { text: "—", title: "Entry or quote unavailable" };
  if (edge === mark) return { text: zone ? "In zone" : "At entry", title: "Price reached the entry. Fill unconfirmed." };
  return {
    text: (edge > mark ? "↑ " : "↓ ") + pct,
    title: `Price must ${edge > mark ? "rise" : "fall"} ${pct} to reach ${zone ? "the entry zone" : "entry"}`,
  };
}
