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
import { ensureHyperliquid, readHlCandles } from "./hyperliquid";
import { barsFromCloses, llamaKeyOf, outcomeOf, recordOf, type MoveOutcome, type SeriesBar, type SeriesPoint } from "@shared/followed-series";
import { astekzChanges, type AstekzSnapshot } from "@shared/astekz";
import type { SigilChange } from "@shared/sigil";
import { astekzUpdates, followedMarks, managedMarks, moveEvents, positionMoves, sigilUpdates, type FollowedMark, type MoveEvent } from "@shared/position-moves";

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

/** Both portfolios' changes over the window, as they are kept. */
async function recentChanges(now: number) {
  const since = new Date(now - WINDOW_DAYS * 86400_000).toISOString().slice(0, 10);
  // Only the window's days are read, not every change ever kept.
  const sigil = (await sigilStore.changes(since)).map((b) => parse<SigilChange>(b)).filter((c): c is SigilChange => !!c && c.date >= since);
  const days = (await astekzStore.all(WINDOW_DAYS + 1))
    .map((r) => {
      const snap = parse<AstekzSnapshot>(r.body);
      return snap ? { day: r.day, snap } : null;
    })
    .filter((d): d is { day: string; snap: AstekzSnapshot } => !!d);
  return { sigil, astekz: astekzChanges(days).filter((c) => c.date >= since) };
}

/** How far back a move still marks a coin on the screener, from each portfolio's own latest update. */
const MARK_DAYS = 30;

/**
 * Everything either portfolio is managing, for the screener to mark: what
 * each holds now, what it has been doing with it lately, and what it closed
 * in the period.
 */
export async function followedPositions(now = Date.now()): Promise<FollowedMark[]> {
  const { sigil, astekz } = await recentChanges(now);
  const from = (dates: string[]) => {
    const latest = dates.reduce((m, d) => (d > m ? d : m), "");
    return latest ? new Date(new Date(`${latest}T12:00:00Z`).getTime() - MARK_DAYS * 86400_000).toISOString().slice(0, 10) : "9999";
  };
  const sigilRow = await sigilStore.latest();
  const sigilSnap = sigilRow ? parse<{ portfolioValueUsd: number; positions: { name: string; symbol: string; totalUsd: number }[] }>(sigilRow.body) : null;
  const sigilHeld = (sigilSnap?.positions ?? []).map((p) => ({ name: p.name, symbol: p.symbol, valueUsd: p.totalUsd, weight: sigilSnap!.portfolioValueUsd > 0 ? (p.totalUsd / sigilSnap!.portfolioValueUsd) * 100 : null }));
  const astekzRow = (await astekzStore.all(1))[0];
  const astekzSnap = astekzRow ? parse<AstekzSnapshot>(astekzRow.body) : null;
  // Astekz is keyed by ticker, so the name a move carries is matched on the ticker alone.
  const astekzHeld = (astekzSnap?.holdings ?? []).filter((h) => !h.cash).map((h) => ({ name: h.name, symbol: h.ticker, valueUsd: h.valueUsd, weight: h.weight }));
  return [
    ...managedMarks("sigil", sigilHeld, followedMarks("sigil", sigilUpdates(sigil), from(sigil.map((c) => c.date))), sigilRow?.day ?? ""),
    ...managedMarks("astekz", astekzHeld, followedMarks("astekz", astekzUpdates(astekz), from(astekz.map((c) => c.date))), astekzRow?.day ?? ""),
  ];
}

export async function followedEvents(now = Date.now()): Promise<MoveEvent[]> {
  const { sigil, astekz } = await recentChanges(now);
  return [...moveEvents("sigil", sigilUpdates(sigil)), ...moveEvents("astekz", astekzUpdates(astekz))]
    .sort((a, b) => b.date.localeCompare(a.date) || a.portfolio.localeCompare(b.portfolio))
    .slice(0, MAX_EVENTS);
}

/* ------------------------------ one position's price over time ------------------------------ */

const LLAMA = (process.env.LLAMA_BASE || "https://coins.llama.fi").replace(/\/+$/, "");
const DAY_MS = 86400_000;
const HISTORY_DAYS = 120;

const venueBars = new Map<string, { at: number; bars: SeriesBar[] }>();
/**
 * Real daily candles from Hyperliquid, when it lists a perp under the same
 * ticker AND that perp trades near the price the portfolio's asset does: a
 * ticker is not a name, and two different coins share one often enough.
 */
async function hyperliquidBars(symbol: string, near: number | null, now: number): Promise<SeriesBar[]> {
  const have = venueBars.get(symbol);
  if (have && now - have.at < 3600_000) return have.bars;
  let bars: SeriesBar[] = [];
  try {
    const listed = (await ensureHyperliquid()).find((p) => !p.dex && !p.delisted && p.name.toUpperCase() === symbol.toUpperCase());
    if (listed && near != null && near > 0) {
      const read = await readHlCandles(listed.name, "1d", now - HISTORY_DAYS * DAY_MS, now, HISTORY_DAYS + 2);
      const last = read.candles[read.candles.length - 1];
      if (last && Math.abs(last.c / near - 1) <= 0.15) bars = read.candles.map((k) => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c }));
    }
  } catch {
    /* the closes stand in */
  }
  if (venueBars.size > 300) venueBars.clear();
  venueBars.set(symbol, { at: now, bars });
  return bars;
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
/** A position's daily prices alone: the market's where the asset can be named to it, the portfolio's own records otherwise. */
async function followedPoints(portfolio: "sigil" | "astekz", key: string, now: number): Promise<{ points: SeriesPoint[]; source: "market" | "records" }> {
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
  return { points: market.length >= 5 ? market : own, source: market.length >= 5 ? "market" : "records" };
}

export async function followedSeries(
  portfolio: "sigil" | "astekz",
  key: string,
  now = Date.now(),
): Promise<{ points: SeriesPoint[]; bars: SeriesBar[]; barsFrom: "venue" | "closes"; source: "market" | "records"; price: number | null }> {
  const { points, source } = await followedPoints(portfolio, key, now);
  const market = source === "market" ? points : [];
  const price = points.length ? points[points.length - 1].price : null;
  const symbol = portfolio === "sigil" ? (key.split("|")[1] ?? "") : key;
  const venue = symbol ? await hyperliquidBars(symbol, price, now) : [];
  return { points, bars: venue.length >= 5 ? venue : barsFromCloses(points), barsFrom: venue.length >= 5 ? "venue" : "closes", source: market.length >= 5 ? "market" : "records", price };
}

/* ------------------------------ did the moves pay ------------------------------ */

/** How many positions a record reads prices for: the largest, since each is a request to the price history. */
const RECORD_POSITIONS = 40;
const recordCache = new Map<string, { at: number; body: Awaited<ReturnType<typeof followedRecord>> }>();

/**
 * What the price did after each buy and each sale a portfolio made, and the
 * tally: how often a buy was higher a week and a month on, how often a sale
 * was lower. Over the positions that were ever worth a quarter of a percent
 * of the portfolio, the largest forty, for the days the price history
 * covers. Kept an hour.
 */
export async function followedRecord(portfolio: "sigil" | "astekz", now = Date.now()) {
  const updates =
    portfolio === "sigil"
      ? sigilUpdates((await sigilStore.changes()).map((b) => parse<SigilChange>(b)).filter((c): c is SigilChange => !!c))
      : astekzUpdates(
          astekzChanges(
            (await astekzStore.all())
              .map((r) => {
                const snap = parse<AstekzSnapshot>(r.body);
                return snap ? { day: r.day, snap } : null;
              })
              .filter((d): d is { day: string; snap: AstekzSnapshot } => !!d),
          ),
        );
  let total = 0;
  if (portfolio === "sigil") total = parse<{ portfolioValueUsd: number }>((await sigilStore.latest())?.body ?? "")?.portfolioValueUsd ?? 0;
  else total = parse<AstekzSnapshot>((await astekzStore.all(1))[0]?.body ?? "")?.totalUsd ?? 0;
  const since = new Date(now - HISTORY_DAYS * DAY_MS).toISOString().slice(0, 10);
  const worth = (p: { steps: { valueUsd: number | null }[] }) => p.steps.reduce((m, s) => Math.max(m, s.valueUsd ?? 0), 0);
  /*
   * Cash is not a bet. Moving into a stablecoin or a currency says the fund
   * raised cash, and "the price was higher a week on" means nothing for a
   * dollar. Told by the asset's own record where it has one, and by a price
   * that never leaves a dollar where it does not.
   */
  const records = portfolio === "sigil" ? await sigilStore.assets() : {};
  const isCash = (p: { symbol: string; steps: { price: number | null }[] }) => {
    const a = parse<{ kind?: string | null; segment?: string | null }>(records[p.symbol] ?? "");
    if (a && (a.kind === "stable" || a.kind === "fiat" || a.segment === "Stablecoin" || a.segment === "Fiat")) return true;
    const prices = p.steps.map((x) => x.price).filter((x): x is number => x != null);
    return prices.length > 0 && prices.every((x) => x > 0.97 && x < 1.03);
  };
  const positions = positionMoves(updates)
    .filter((p) => !isCash(p) && worth(p) >= total * 0.0025 && p.steps.some((s) => s.price != null && s.date >= since))
    .sort((a, b) => worth(b) - worth(a))
    .slice(0, RECORD_POSITIONS);
  const outcomes: MoveOutcome[] = [];
  // A few at a time: each is a request to the price history, and it is not ours to flood.
  for (let i = 0; i < positions.length; i += 4) {
    await Promise.all(
      positions.slice(i, i + 4).map(async (p) => {
        const { points } = await followedPoints(portfolio, p.key, now).catch(() => ({ points: [] as SeriesPoint[] }));
        if (points.length < 2) return;
        for (const s of p.steps) {
          if (s.price == null || s.date < since) continue;
          outcomes.push(outcomeOf({ key: p.key, name: p.name, symbol: p.symbol, date: s.date, side: s.kind === "open" || s.kind === "add" ? "buy" : "sell", price: s.price }, points, now));
        }
      }),
    );
  }
  outcomes.sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol));
  return { portfolio, positions: positions.length, buys: recordOf(outcomes, "buy"), sells: recordOf(outcomes, "sell"), outcomes };
}

export function registerFollowedRoutes(app: Express): void {
  app.use("/api/followed", adminOnly);
  app.get("/api/followed/moves", async (_req: Request, res: Response) => {
    res.json({ events: await followedEvents() });
  });
  app.get("/api/followed/positions", async (_req: Request, res: Response) => {
    res.json({ positions: await followedPositions() });
  });
  app.get("/api/followed/record", async (req: Request, res: Response) => {
    const portfolio = req.query.portfolio === "astekz" ? "astekz" : req.query.portfolio === "sigil" ? "sigil" : null;
    if (!portfolio) return res.status(400).json({ message: "Which portfolio?" });
    const have = recordCache.get(portfolio);
    if (have && Date.now() - have.at < 3600_000) return res.json(have.body);
    const body = await followedRecord(portfolio);
    recordCache.set(portfolio, { at: Date.now(), body });
    res.json(body);
  });
  app.get("/api/followed/series", async (req: Request, res: Response) => {
    const portfolio = req.query.portfolio === "astekz" ? "astekz" : req.query.portfolio === "sigil" ? "sigil" : null;
    const key = typeof req.query.key === "string" ? req.query.key.slice(0, 200) : "";
    if (!portfolio || !key) return res.status(400).json({ message: "Which position?" });
    res.json(await followedSeries(portfolio, key));
  });
}
