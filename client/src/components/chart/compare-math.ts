/**
 * Compare, as on TradingView: another market laid over the chart in percent from the left edge of the view. The
 * pieces here are pure, so they are tested on their own: lining the other market's bars up with the chart's, its
 * move in percent from the first bar in view, and that move put onto the chart's own prices, so both lines start
 * together at the left edge and the chart's prices (entry, stop, levels) stay real.
 */

/** A bar's time (ms) and close. */
export type Close = { t: number; c: number };

/**
 * For each of the chart's bar times (ms, ascending), the other market's close then: its bar at that time, else
 * its last bar before it (a market that was shut, or a coarser feed), null before its first bar or when its last
 * bar is more than `maxGapMs` older.
 */
export function alignCloses(times: number[], other: Close[], maxGapMs = Infinity): (number | null)[] {
  const out: (number | null)[] = new Array(times.length).fill(null);
  let j = -1;
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    while (j + 1 < other.length && other[j + 1].t <= t) j++;
    if (j >= 0 && t - other[j].t <= maxGapMs && Number.isFinite(other[j].c)) out[i] = other[j].c;
  }
  return out;
}

/** The first bar in view: the visible range's left edge as a bar index, kept within the bars. */
export function firstVisibleIndex(from: number | null | undefined, n: number): number {
  if (n <= 0) return 0;
  if (from == null || !Number.isFinite(from)) return 0;
  return Math.min(n - 1, Math.max(0, Math.ceil(from)));
}

/**
 * The move in percent from the first bar at or after `from` that has a value (the base), for every bar; null
 * where there is no value. A base of zero or none at all gives nulls throughout.
 */
export function percentFrom(values: (number | null)[], from: number): { base: number | null; baseIndex: number; pct: (number | null)[] } {
  let k = Math.max(0, from);
  while (k < values.length && (values[k] == null || values[k] === 0)) k++;
  const base = k < values.length ? (values[k] as number) : null;
  if (base == null) return { base: null, baseIndex: -1, pct: values.map(() => null) };
  return { base, baseIndex: k, pct: values.map((v) => (v == null ? null : (v / base - 1) * 100)) };
}

/** A move in percent drawn on the chart's prices: as far from `mainBase` as the other market moved from its own. */
export const onMainScale = (pct: (number | null)[], mainBase: number): (number | null)[] => pct.map((p) => (p == null ? null : mainBase * (1 + p / 100)));

/** "+1.24%", "-0.50%", "0.00%". */
export function pctText(p: number): string {
  const r = Math.abs(p) < 0.005 ? 0 : p;
  return `${r > 0 ? "+" : ""}${r.toFixed(2)}%`;
}

/**
 * What was typed, as the market's short name: "nq" → "NQ", "ETHUSDT" → "ETH", "BTC-PERP" → "BTC", "SOL/USDT" →
 * "SOL", a builder book's "xyz:GOLD" as it is. Null for nothing usable.
 */
export function compareSymbol(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  if (s.includes(":")) return /^[A-Za-z0-9]{1,12}:[A-Za-z0-9_-]{1,20}$/.test(s) ? s : null;
  const u = s.toUpperCase().replace(/[-_/ ]?PERP$/, "").replace(/[-_/ ]?(USDT|USDC|USD)$/, "").replace(/[-_/ ]/g, "");
  return /^[A-Z0-9]{1,15}$/.test(u) ? u : null;
}

/** The chart's market as a short name, the way compareSymbol writes one: "BTCUSDT" → "BTC", "xyz:GOLD" → "GOLD". */
export const marketName = (symbol: string): string => compareSymbol(symbol.replace(/^.*:/, "")) ?? symbol.toUpperCase();

/** The usual pair to put beside a market: the index futures with each other, the two big coins with each other, a share with NQ. */
export function pairedSymbol(symbol: string): string {
  // The xyz book lists shares and pre-IPO names: they are held against the Nasdaq.
  if (/^xyz:/i.test(symbol)) return "NQ";
  const m = marketName(symbol);
  const pairs: Record<string, string> = { ES: "NQ", MES: "NQ", NQ: "ES", MNQ: "ES", YM: "ES", BTC: "ETH", ETH: "BTC" };
  return pairs[m] ?? "BTC";
}

const FEED_TF: [string, number][] = [["1m", 60_000], ["5m", 300_000], ["15m", 900_000], ["1h", 3_600_000], ["4h", 14_400_000], ["1d", 86_400_000]];
/** The feed's timeframe to read the other market at: the chart's own where the feed has it, else the longest it has that is not longer ("3m" → "1m", "2h" → "1h"). */
export function feedInterval(interval: string): string {
  if (FEED_TF.some(([k]) => k === interval)) return interval;
  const m = /^(\d+)([mhdw])$/.exec(interval.trim());
  if (!m) return "15m";
  const ms = Number(m[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }[m[2] as "m" | "h" | "d" | "w"];
  let best = FEED_TF[0][0];
  for (const [k, v] of FEED_TF) if (v <= ms) best = k;
  return best;
}

/** At most this many markets laid over one chart: past that the lines are a tangle, not a comparison. */
export const MAX_COMPARED = 4;

/**
 * The markets kept for a chart, from what was stored: a list, or the one market an older version kept as plain
 * text. Unusable and repeated entries are dropped, and the chart's own market.
 */
export function keptList(raw: string | null, own: string): string[] {
  if (!raw) return [];
  let v: unknown = raw;
  try {
    v = raw.trim().startsWith("[") ? JSON.parse(raw) : [raw];
  } catch {
    return [];
  }
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const x of v) {
    const s = typeof x === "string" ? compareSymbol(x) : null;
    if (s && marketName(s) !== marketName(own) && !out.some((o) => marketName(o) === marketName(s))) out.push(s);
  }
  return out.slice(0, MAX_COMPARED);
}

/** The list with this market added (or taken out again when it is there), the newest last, at most MAX_COMPARED. */
export function toggleCompared(list: string[], s: string): string[] {
  const has = list.some((o) => marketName(o) === marketName(s));
  if (has) return list.filter((o) => marketName(o) !== marketName(s));
  return [...list, s].slice(-MAX_COMPARED);
}
