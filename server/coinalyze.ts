/**
 * GET /api/terminal/positioning: aggregated CVD, taker delta, the OI-weighted
 * long/short ratio and net longs/shorts under the Terminal's chart, from
 * Coinalyze's free API (the maths is in shared/positioning.ts).
 *
 * - The key is COINALYZE_API_KEY. Without one the feature is off: the route
 *   answers `on: false` and the panes draw nothing.
 * - Coinalyze allows 40 calls a minute per key, each symbol in a request
 *   counting as one. Edgeline spends at most CZ_BUDGET_PER_MIN, waits out a
 *   429's Retry-After, keeps each (coin, interval) answer about a minute and
 *   hands back the last good one when a read fails.
 * - The free API is for personal use: owner only (the /api/terminal guard,
 *   and the check here again).
 */
import type { Express, Request, Response } from "express";
import { fetch as undiciFetch } from "undici";
import { egressFor } from "./egress";
import { metered, noteEgress, registerCache } from "./meter";
import { isAdmin } from "./admin";
import {
  coinOfChart,
  CZ_BUDGET_PER_MIN,
  czIntervalFor,
  czWaitMs,
  czWindow,
  EMPTY_POSITIONING,
  pickMarkets,
  type CzMarket,
  type PositioningData,
  type PosSeries,
} from "@shared/positioning";

const BASE = "https://api.coinalyze.net/v1";
const DAY = 86_400_000;
/** The exchanges read, by the names Coinalyze gives them; the codes are the fallback if /exchanges cannot be read. */
const MAIN: [RegExp, string][] = [
  [/^binance$/i, "A"],
  [/^bybit$/i, "6"],
  [/^okx$/i, "3"],
];
/** A chart interval ("3m", "2h", "1d", "1w") in ms, or null. */
function barMsOf(iv: string): number | null {
  const m = /^(\d{1,3})([mhdw])$/.exec(iv);
  if (!m) return null;
  const ms = Number(m[1]) * { m: 60_000, h: 3_600_000, d: DAY, w: 7 * DAY }[m[2] as "m" | "h" | "d" | "w"];
  return ms > 0 ? ms : null;
}

const keyOf = () => (process.env.COINALYZE_API_KEY ?? "").trim();

/* -------------------------------- the pacer -------------------------------- */

let spent: { at: number; n: number }[] = [];
let blockedUntil = 0;
let queue: Promise<unknown> = Promise.resolve();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Waits until `n` calls fit in the minute's budget, then books them. One caller at a time. */
function pace(n: number): Promise<void> {
  const turn = queue.then(async () => {
    for (;;) {
      const now = Date.now();
      spent = spent.filter((s) => now - s.at < 60_000);
      const wait = czWaitMs(spent, now, n, CZ_BUDGET_PER_MIN, blockedUntil);
      if (wait <= 0) {
        spent.push({ at: now, n });
        return;
      }
      // A chart asks once a minute: a read that would wait longer than that is dropped and the last answer stands.
      if (wait > 45_000) throw new Error("Coinalyze: over the minute's budget");
      await sleep(wait + 20);
    }
  });
  queue = turn.catch(() => undefined);
  return turn;
}

async function czGet<T>(path: string, params: Record<string, string | number>, calls: number): Promise<T> {
  await pace(calls);
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const url = `${BASE}${path}${qs ? `?${qs}` : ""}`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 15_000);
  try {
    const kind = `coinalyze:${path}`;
    const res = metered(kind, await undiciFetch(url, { headers: { accept: "application/json", api_key: keyOf() }, signal: ctl.signal, dispatcher: egressFor(BASE) } as any));
    // Coinalyze counts each symbol as a call: the meter counts them the same way.
    if (calls > 1) noteEgress(kind, 0, calls - 1);
    if (res.status === 429) {
      const after = Number(res.headers.get("retry-after"));
      blockedUntil = Date.now() + (Number.isFinite(after) && after > 0 ? after * 1000 : 60_000);
      throw new Error(`Coinalyze ${path} → 429`);
    }
    if (!res.ok) throw new Error(`Coinalyze ${path} → HTTP ${res.status}`);
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

/* --------------------------- the market list, daily --------------------------- */

let marketsKept: { at: number; markets: CzMarket[]; exchanges: string[] } | null = null;
async function marketList(): Promise<{ markets: CzMarket[]; exchanges: string[] }> {
  if (marketsKept && Date.now() - marketsKept.at < DAY) return marketsKept;
  try {
    const [raw, ex] = await Promise.all([
      czGet<any[]>("/future-markets", {}, 1),
      czGet<{ name: string; code: string }[]>("/exchanges", {}, 1).catch(() => [] as { name: string; code: string }[]),
    ]);
    const markets: CzMarket[] = (Array.isArray(raw) ? raw : [])
      .filter((m) => m && typeof m.symbol === "string")
      .map((m) => ({
        symbol: m.symbol,
        exchange: String(m.exchange ?? m.symbol.split(".").pop() ?? ""),
        base: String(m.base_asset ?? ""),
        quote: String(m.quote_asset ?? ""),
        perp: m.is_perpetual === true,
        denom: String(m.oi_lq_vol_denominated_in ?? "BASE_ASSET").toUpperCase().startsWith("QUOTE") ? "quote" : "base",
        hasLs: m.has_long_short_ratio_data === true,
        hasOhlcv: m.has_ohlcv_data === true,
        hasBuySell: m.has_buy_sell_data === true,
      }));
    // /future-markets names the exchange by its code (the symbol's suffix); /exchanges says which code is which.
    const exchanges = MAIN.map(([name, code]) => (Array.isArray(ex) ? ex.find((e) => name.test(String(e?.name ?? "").trim()))?.code : undefined) ?? code);
    marketsKept = { at: Date.now(), markets, exchanges };
    return marketsKept;
  } catch (e) {
    if (marketsKept) return marketsKept;
    throw e;
  }
}

/* ------------------------------ the answers, kept ------------------------------ */

const kept = new Map<string, { at: number; body: PositioningData }>();
const inFlight = new Map<string, Promise<PositioningData>>();
registerCache("coinalyze", () => kept.size);

type Hist<P> = { symbol: string; history: P[] }[];

async function read(coin: string, barMs: number): Promise<PositioningData> {
  const { markets, exchanges } = await marketList();
  const picked = pickMarkets(markets, coin, exchanges);
  if (!picked.length) return { on: true, stepMs: 0, series: [] };
  const { interval, ms } = czIntervalFor(barMs);
  const win = czWindow(Date.now(), barMs, ms);
  const base = { interval, from: Math.floor(win.from / 1000), to: Math.ceil(win.to / 1000) };
  const syms = picked.map((m) => m.symbol);
  const lsSyms = picked.filter((m) => m.hasLs).map((m) => m.symbol);
  const [ohlcv, oi, ls] = await Promise.all([
    czGet<Hist<{ t: number; o: number; c: number; v: number; bv: number }>>("/ohlcv-history", { ...base, symbols: syms.join(",") }, syms.length),
    czGet<Hist<{ t: number; c: number }>>("/open-interest-history", { ...base, symbols: syms.join(","), convert_to_usd: "true" }, syms.length),
    lsSyms.length ? czGet<Hist<{ t: number; r: number }>>("/long-short-ratio-history", { ...base, symbols: lsSyms.join(",") }, lsSyms.length) : Promise.resolve([] as Hist<{ t: number; r: number }>),
  ]);
  const of = <P>(h: Hist<P>, s: string): P[] => (Array.isArray(h) ? h.find((x) => x?.symbol === s)?.history ?? [] : []);
  const n = (x: unknown) => Number(x);
  const series: PosSeries[] = picked.map((m) => ({
    symbol: m.symbol,
    exchange: m.exchange,
    denom: m.denom,
    candles: of(ohlcv, m.symbol)
      .map((p) => ({ t: n(p.t) * 1000, o: n(p.o), c: n(p.c), v: n(p.v), bv: n(p.bv) }))
      .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.c)),
    oi: of(oi, m.symbol)
      .map((p) => ({ t: n(p.t) * 1000, usd: n(p.c) }))
      .filter((p) => Number.isFinite(p.t) && p.usd > 0),
    ls: of(ls, m.symbol)
      .map((p) => ({ t: n(p.t) * 1000, r: n(p.r) }))
      .filter((p) => Number.isFinite(p.t) && p.r > 0),
  }));
  return { on: true, stepMs: ms, series };
}

/** The answer for a coin and bar, kept a minute (longer on longer bars); on failure the last one, when there is one. */
export async function positioningFor(coin: string, barMs: number): Promise<PositioningData> {
  if (!keyOf()) return EMPTY_POSITIONING;
  const key = `${coin}|${barMs}`;
  const ttl = barMs >= 4 * 3_600_000 ? 300_000 : barMs >= 3_600_000 ? 120_000 : 55_000;
  const hit = kept.get(key);
  if (hit && Date.now() - hit.at < ttl) return hit.body;
  const running = inFlight.get(key);
  if (running) return running;
  const job = read(coin, barMs)
    .then((body) => {
      if (kept.size > 50 && !kept.has(key)) kept.clear();
      kept.set(key, { at: Date.now(), body });
      return body;
    })
    .catch((e) => {
      if (hit) return hit.body;
      throw e;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, job);
  return job;
}

export function registerCoinalyzeRoutes(app: Express): void {
  app.get("/api/terminal/positioning", async (req: Request, res: Response) => {
    if (!isAdmin(req)) return res.status(404).json({ message: "Not found" });
    const venue = req.query.venue === "hyperliquid" ? "hyperliquid" : "binance";
    const raw = String(req.query.symbol ?? "").trim();
    if (!/^[A-Za-z0-9:_-]{1,40}$/.test(raw)) return res.status(400).json({ message: "Which symbol?" });
    const barMs = barMsOf(String(req.query.interval ?? "1h"));
    if (!barMs) return res.status(400).json({ message: "Which interval?" });
    const coin = coinOfChart(raw, venue);
    if (!coin || !keyOf()) return res.json(keyOf() ? { on: true, stepMs: 0, series: [] } : EMPTY_POSITIONING);
    try {
      res.json(await positioningFor(coin, barMs));
    } catch (err: any) {
      // The panes stay empty; the reason goes to the log, not the chart.
      console.warn(`[coinalyze] ${coin} ${barMs}: ${String(err?.message ?? err)}`);
      res.json({ on: true, stepMs: 0, series: [] });
    }
  });
}
