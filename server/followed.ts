/**
 * The followed portfolios' positions opened and closed, for the header's
 * bell: one short list for both, so a page that is not the portfolio does
 * not have to load either portfolio whole to know something happened.
 *
 * Owner-only, like the portfolios themselves.
 */
import type { Express, Request, Response } from "express";
import { adminOnly } from "./admin";
import { astekzStore, sigilStore } from "./storage";
import { astekzChanges, type AstekzSnapshot } from "@shared/astekz";
import type { SigilChange } from "@shared/sigil";
import { astekzUpdates, moveEvents, sigilUpdates, type MoveEvent } from "@shared/position-moves";

/** How far back the list goes, and how long it may be. */
const WINDOW_DAYS = 45;
const MAX_EVENTS = 80;

const parse = <T,>(raw: string): T | null => {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};

export async function followedEvents(now = Date.now()): Promise<MoveEvent[]> {
  const since = new Date(now - WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);
  const sigil = (await sigilStore.changes()).map((b) => parse<SigilChange>(b)).filter((c): c is SigilChange => !!c && c.date >= since);
  const days = (await astekzStore.all(WINDOW_DAYS + 1))
    .map((r) => {
      const snap = parse<AstekzSnapshot>(r.body);
      return snap ? { day: r.day, snap } : null;
    })
    .filter((d): d is { day: string; snap: AstekzSnapshot } => !!d);
  const astekz = astekzChanges(days).filter((c) => c.date >= since);
  return [...moveEvents("sigil", sigilUpdates(sigil)), ...moveEvents("astekz", astekzUpdates(astekz))]
    .sort((a, b) => b.date.localeCompare(a.date) || a.portfolio.localeCompare(b.portfolio))
    .slice(0, MAX_EVENTS);
}

/* ------------------------------ one position's price over time ------------------------------ */

const LLAMA = (process.env.LLAMA_BASE || "https://coins.llama.fi").replace(/\/+$/, "");
/** The chains an asset record names, as the price history spells them. */
const LLAMA_CHAIN: Record<string, string> = { sol: "solana", eth: "ethereum", base: "base", optimism: "optimism", arb: "arbitrum", matic: "polygon", bsc: "bsc", zksync: "era", hyperevm: "hyperliquid" };
const DAY_MS = 86400_000;
const HISTORY_DAYS = 120;

export interface SeriesPoint {
  t: number;
  price: number;
}

/** What the price history is asked for under: a contract on its chain, or the CoinGecko id in the asset's link. */
export function llamaKeyOf(a: { slug?: string | null; ca?: string | null; link?: string | null; coinId?: string | null }): string | null {
  if (a.coinId && /^[a-z0-9-]{1,80}$/.test(a.coinId)) return `coingecko:${a.coinId}`;
  const chain = a.slug ? LLAMA_CHAIN[a.slug] : undefined;
  if (chain && a.ca && /^[A-Za-z0-9]{20,80}$/.test(a.ca)) return `${chain}:${a.ca}`;
  const m = /coingecko\.com\/(?:[a-z]{2}\/)?coins\/([a-z0-9-]{1,80})/.exec(a.link ?? "");
  return m ? `coingecko:${m[1]}` : null;
}

const history = new Map<string, { at: number; points: SeriesPoint[] }>();
/** Daily prices for an asset from DefiLlama, kept an hour. Empty when it has none or cannot be reached. */
async function llamaHistory(key: string, now: number): Promise<SeriesPoint[]> {
  const have = history.get(key);
  if (have && now - have.at < 3600_000) return have.points;
  let points: SeriesPoint[] = [];
  try {
    const start = Math.floor((now - HISTORY_DAYS * DAY_MS) / 1000);
    const r = await fetch(`${LLAMA}/chart/${encodeURIComponent(key)}?start=${start}&span=${HISTORY_DAYS}&period=1d`, { signal: AbortSignal.timeout(12_000) });
    if (r.ok) {
      const j = (await r.json()) as { coins?: Record<string, { prices?: { timestamp: number; price: number }[] }> };
      const rows = Object.values(j.coins ?? {})[0]?.prices ?? [];
      points = rows.filter((x) => Number.isFinite(x.timestamp) && x.price > 0).map((x) => ({ t: x.timestamp * 1000, price: x.price }));
    }
  } catch {
    /* the portfolio's own records stand in */
  }
  if (history.size > 300) history.clear();
  history.set(key, { at: now, points });
  return points;
}

const noon = (day: string) => new Date(`${day.slice(0, 10)}T12:00:00Z`).getTime();

/**
 * A position's price over time, for its chart. A market history where the
 * asset can be named to one; otherwise what the portfolio's own records
 * say: the price in each day's snapshot, which is as many points as there
 * are days on record.
 */
export async function followedSeries(portfolio: "sigil" | "astekz", key: string, now = Date.now()): Promise<{ points: SeriesPoint[]; source: "market" | "records"; price: number | null }> {
  const own: SeriesPoint[] = [];
  let ask: string | null = null;
  if (portfolio === "sigil") {
    const [name, symbol] = key.split("|");
    for (const row of await sigilStore.snapshots()) {
      const snap = parse<{ positions?: { name: string; symbol: string; priceUsd: number | null; amount: number; totalUsd: number }[] }>(row.body);
      const p = snap?.positions?.find((x) => x.symbol === symbol && x.name === name);
      const price = p ? (p.priceUsd ?? (p.amount > 0 ? p.totalUsd / p.amount : null)) : null;
      if (price != null && price > 0) own.push({ t: noon(row.day), price });
    }
    const record = symbol ? parse<{ slug?: string | null; ca?: string | null; link?: string | null }>((await sigilStore.assets())[symbol] ?? "") : null;
    ask = record ? llamaKeyOf(record) : null;
  } else {
    for (const row of await astekzStore.all()) {
      const h = parse<AstekzSnapshot>(row.body)?.holdings.find((x) => x.ticker === key);
      if (!h || h.cash) continue;
      if (h.priceUsd > 0) own.push({ t: noon(row.day), price: h.priceUsd });
      if (h.coinId) ask = llamaKeyOf({ coinId: h.coinId });
    }
  }
  const market = ask ? await llamaHistory(ask, now) : [];
  const points = market.length >= 5 ? market : own;
  return { points, source: market.length >= 5 ? "market" : "records", price: points.length ? points[points.length - 1].price : null };
}

export function registerFollowedRoutes(app: Express): void {
  app.use("/api/followed", adminOnly);
  app.get("/api/followed/moves", async (_req: Request, res: Response) => {
    res.json({ events: await followedEvents() });
  });
  app.get("/api/followed/series", async (req: Request, res: Response) => {
    const portfolio = req.query.portfolio === "astekz" ? "astekz" : req.query.portfolio === "sigil" ? "sigil" : null;
    const key = typeof req.query.key === "string" ? req.query.key.slice(0, 200) : "";
    if (!portfolio || !key) return res.status(400).json({ message: "Which position?" });
    res.json(await followedSeries(portfolio, key));
  });
}
