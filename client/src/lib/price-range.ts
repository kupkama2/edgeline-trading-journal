export interface PriceRange {
  entry?: number | null;
  stop?: number | null;
  target?: number | null;
  mark?: number | null;
  order?: number | null;
}

/** High prices stay at the top even on a short. Include moves beyond a bracket. */
export function priceRange(levels: PriceRange) {
  const values = Object.values(levels).filter((v): v is number => v != null && Number.isFinite(v));
  const high = Math.max(...values);
  const low = Math.min(...values);
  if (!(high > low)) return null;
  const y = (price?: number | null) => price == null || !Number.isFinite(price) ? null : (high - price) / (high - low);
  return { entry:y(levels.entry), stop:y(levels.stop), target:y(levels.target), mark:y(levels.mark), order:y(levels.order) };
}
