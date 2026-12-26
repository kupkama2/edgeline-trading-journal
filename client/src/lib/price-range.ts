export interface PriceRange {
  entry?: number | null;
  stop?: number | null;
  target?: number | null;
  mark?: number | null;
  order?: number | null;
}

/** Favourable moves go right for either side. Include moves beyond a bracket. */
export function priceRange(levels: PriceRange, short = false) {
  const values = Object.values(levels).filter((v): v is number => v != null && Number.isFinite(v));
  const high = Math.max(...values);
  const low = Math.min(...values);
  if (!(high > low)) return null;
  const x = (price?: number | null) => price == null || !Number.isFinite(price) ? null : (short ? high - price : price - low) / (high - low);
  return { entry:x(levels.entry), stop:x(levels.stop), target:x(levels.target), mark:x(levels.mark), order:x(levels.order) };
}

export function distance(level?: number | null, mark?: number | null) {
  if (level == null || mark == null || mark <= 0 || !Number.isFinite(level + mark)) return null;
  const pct = Math.abs(level - mark) / mark * 100;
  return pct > 0 && pct < 0.01 ? "<0.01%" : pct.toFixed(2) + "%";
}
