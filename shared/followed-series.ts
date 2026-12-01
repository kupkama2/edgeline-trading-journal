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

