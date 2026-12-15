/**
 * Bad reads in a value history: a point, or a short run of points, far off the
 * value before it that the series then comes back to. A price feed that blinks
 * once turns a $50k account into $500k for an hour; that is not the account.
 *
 * A move that does not come back (a deposit, a withdrawal, a real crash) is a
 * step and stays, and so does a jump at the very end, which cannot be told
 * from a step yet.
 */
export function dropSpikes<T>(points: T[], value: (p: T) => number, opts: { far?: number; back?: number; run?: number } = {}): T[] {
  const far = opts.far ?? 0.5; // off by more than half the value before it
  const back = opts.back ?? 0.2; // and the series returns to within a fifth of it
  const run = opts.run ?? Math.max(3, Math.round(points.length / 20));
  const out: T[] = [];
  let i = 0;
  while (i < points.length) {
    const v = value(points[i]);
    const prev = out.length ? value(out[out.length - 1]) : null;
    if (prev == null || !(prev > 0) || !Number.isFinite(v)) {
      if (Number.isFinite(v)) out.push(points[i]);
      i++;
      continue;
    }
    if (Math.abs(v - prev) / prev <= far) {
      out.push(points[i]);
      i++;
      continue;
    }
    let j = i + 1;
    while (j < points.length && j - i <= run && Math.abs(value(points[j]) - prev) / prev > back) j++;
    if (j < points.length && j - i <= run) i = j; // came back: everything between was a bad read
    else {
      out.push(points[i]);
      i++;
    }
  }
  return out;
}
