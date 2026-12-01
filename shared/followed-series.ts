/**
 * A followed position's price history: the pure parts. What an asset's
 * history is asked for under, and how daily closes become daily bars.
 */
const DAY_MS = 86400_000;

/** The chains an asset record names, as the price history spells them. */
const LLAMA_CHAIN: Record<string, string> = { sol: "solana", eth: "ethereum", base: "base", optimism: "optimism", arb: "arbitrum", matic: "polygon", bsc: "bsc", zksync: "era", hyperevm: "hyperliquid" };

/** What the price history is asked for under: a contract on its chain, or the CoinGecko id in the asset's link. */
export function llamaKeyOf(a: { slug?: string | null; ca?: string | null; link?: string | null; coinId?: string | null }): string | null {
  if (a.coinId && /^[a-z0-9-]{1,80}$/.test(a.coinId)) return `coingecko:${a.coinId}`;
  const chain = a.slug ? LLAMA_CHAIN[a.slug] : undefined;
  if (chain && a.ca && /^[A-Za-z0-9]{20,80}$/.test(a.ca)) return `${chain}:${a.ca}`;
  const m = /coingecko\.com\/(?:[a-z]{2}\/)?coins\/([a-z0-9-]{1,80})/.exec(a.link ?? "");
  return m ? `coingecko:${m[1]}` : null;
}


export interface SeriesPoint {
  t: number;
  price: number;
}

export interface SeriesBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
}

/**
 * Daily bars from daily closes, for an asset no venue here trades: each
 * day opens where the day before closed. The body is true; there is no
 * wick, since nothing says how far the day went either side of it.
 */
export function barsFromCloses(points: SeriesPoint[]): SeriesBar[] {
  const byDay = new Map<number, number>();
  for (const p of points) byDay.set(Math.floor(p.t / DAY_MS) * DAY_MS, p.price);
  const days = Array.from(byDay.entries()).sort((a, b) => a[0] - b[0]);
  return days.map(([t, c], i) => {
    const o = i ? days[i - 1][1] : c;
    return { t, o, h: Math.max(o, c), l: Math.min(o, c), c };
  });
}


/* ------------------------------ did the moves pay ------------------------------ */

export interface MoveOutcome {
  key: string;
  name: string;
  symbol: string;
  date: string;
  side: "buy" | "sell";
  /** The price on the day the move was seen. */
  price: number;
  /** The change in price since, in percent: a week on, a month on, and to the latest price. Null where that day has not come or has no price. */
  pct7: number | null;
  pct30: number | null;
  pctNow: number | null;
}

/** The price nearest a moment, if one lies within two days of it. */
function priceNear(points: SeriesPoint[], t: number): number | null {
  let best: SeriesPoint | null = null;
  for (const p of points) if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
  return best && Math.abs(best.t - t) <= 2 * DAY_MS ? best.price : null;
}

/**
 * What the price did after one move: seven days on, thirty days on, and to
 * the last price on record. Measured from the price on the day the move was
 * seen, so it is the record of FOLLOWING the move a day late, which is the
 * only way anyone outside the portfolio can.
 */
export function outcomeOf(move: { key: string; name: string; symbol: string; date: string; side: "buy" | "sell"; price: number }, points: SeriesPoint[], now: number): MoveOutcome {
  const at = new Date(`${move.date.slice(0, 10)}T12:00:00Z`).getTime();
  const pct = (later: number | null) => (later != null && move.price > 0 ? (later / move.price - 1) * 100 : null);
  const last = points.length ? points[points.length - 1] : null;
  return {
    ...move,
    pct7: at + 7 * DAY_MS <= now ? pct(priceNear(points, at + 7 * DAY_MS)) : null,
    pct30: at + 30 * DAY_MS <= now ? pct(priceNear(points, at + 30 * DAY_MS)) : null,
    // Only once a day has gone by: the move's own day is not "since".
    pctNow: last && last.t > at + DAY_MS / 2 ? pct(last.price) : null,
  };
}

export interface RecordLine {
  /** Moves with a price that far on, and how many of them went the way that makes the move look right. */
  n: number;
  right: number;
  median: number | null;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/**
 * The record over a set of moves, one side at a time. A buy looks right when
 * the price is higher later; a sale when it is lower. The median is of the
 * price change itself, so for sales a negative figure is the good one.
 */
export function recordOf(outcomes: MoveOutcome[], side: "buy" | "sell"): { d7: RecordLine; d30: RecordLine; now: RecordLine } {
  const mine = outcomes.filter((o) => o.side === side);
  const line = (pick: (o: MoveOutcome) => number | null): RecordLine => {
    const xs = mine.map(pick).filter((x): x is number => x != null);
    return { n: xs.length, right: xs.filter((x) => (side === "buy" ? x > 0 : x < 0)).length, median: median(xs) };
  };
  return { d7: line((o) => o.pct7), d30: line((o) => o.pct30), now: line((o) => o.pctNow) };
}
