/**
 * GET /api/terminal/flow: open interest, funding and the liquidation map for
 * the market on the Terminal's chart. What each source does and does not
 * give is set out in shared/terminal-flow.ts.
 *
 * Binance's public reads go through the owner's relay when one is connected
 * (Binance has banned the server's shared IP before) and otherwise through
 * the server's egress, as the ticker strip does. Hyperliquid's OI is the
 * screener's hourly snapshots; its funding is the venue's own history.
 */
import type { Express, Request, Response } from "express";
import { fetch as undiciFetch } from "undici";
import { egressFor } from "./egress";
import { publicRelayFor, relayPublic } from "./relay";
import { fetchHlFunding } from "./hyperliquid";
import { screenerStore } from "./storage";
import { latestScreenerRun } from "./screener";
import { oiPeriodFor, type FlowData, type LiqLevel } from "@shared/terminal-flow";
import { kindOf, metered } from "./meter";
import { shortMemo } from "./short-memo";

const FAPI = "https://fapi.binance.com";
const HOUR = 3_600_000;
const PERIOD_MS: Record<string, number> = { "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": HOUR, "2h": 2 * HOUR, "4h": 4 * HOUR, "6h": 6 * HOUR, "12h": 12 * HOUR, "1d": 24 * HOUR };

async function binanceGet(userId: number | undefined, path: string, params: Record<string, string | number>): Promise<unknown> {
  const relay = userId != null ? publicRelayFor(userId) : { account: null };
  if (userId != null && relay.account) {
    const r = await relayPublic(userId, relay.account, path, params);
    if (r.status !== 200) throw new Error(`Binance ${path} → HTTP ${r.status}`);
    return JSON.parse(r.body);
  }
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 10_000);
  try {
    const res = metered(kindOf("binance", FAPI + path), await undiciFetch(`${FAPI}${path}?${qs}`, { headers: { accept: "application/json" }, signal: ctl.signal, dispatcher: egressFor(FAPI) } as any));
    if (!res.ok) throw new Error(`Binance ${path} → HTTP ${res.status}`);
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Binance's answers kept for a short while: every open chart asks once a
 * minute, and the server's address has been banned before. Two charts asking
 * at once share one read, and when the map is full the oldest answer goes.
 */
const kept = shortMemo<unknown>({ ttlMs: 60_000, max: 500 });
function binanceKept(userId: number | undefined, path: string, params: Record<string, string | number>, ttlMs: number): Promise<unknown> {
  return kept.get(`${path}|${JSON.stringify(params)}`, () => binanceGet(userId, path, params), ttlMs);
}

/** The screener's name for a market: Hyperliquid's coin, or a Binance pair's base ("1000PEPEUSDT" → "kPEPE"). */
function coinFor(venue: "binance" | "hyperliquid", symbol: string): string[] {
  if (venue === "hyperliquid") return [symbol];
  const base = symbol.toUpperCase().replace(/USDT$|USDC$/, "");
  return base.startsWith("1000") ? [`k${base.slice(4)}`, base.slice(4), base] : [base];
}

/** Past this a run's map is of another moment, as in shared/liq-heatmap.ts: nothing is drawn. */
const LIQ_FRESH_MS = 3 * HOUR;
async function liqLevelsFor(coins: string[]): Promise<{ levels: LiqLevel[]; at: string | null }> {
  const run = await latestScreenerRun().catch(() => null);
  if (!run || Date.now() - Date.parse(run.at) > LIQ_FRESH_MS) return { levels: [], at: null };
  const row = run.rows.find((r) => coins.includes(r.coin));
  const liq = row?.liq;
  if (!liq?.bands?.length) return { levels: [], at: null };
  return {
    levels: liq.bands.filter((b) => b.usd > 0).map((b) => ({ price: b.price, usd: b.usd, side: b.price < liq.mark ? "long" : "short" })),
    at: (run as { at?: string } | null)?.at ?? null,
  };
}

/**
 * A coin's fine liquidation maps, kept here and topped up with only the
 * newer runs: they change once an hour, every open chart asks once a minute,
 * and each byte read from the database counts against the host's allowance.
 */
const LIQ_DAYS = 14;
const liqKept = new Map<string, { checked: number; reads: { at: number; cells: [number, number][]; accounts: number }[] }>();
async function liqHistoryFor(coins: string[]): Promise<{ at: number; cells: [number, number][]; accounts: number }[]> {
  const key = coins.join("|");
  const now = Date.now();
  const hit = liqKept.get(key);
  if (hit && now - hit.checked < 5 * 60_000) return hit.reads;
  const floor = now - LIQ_DAYS * 24 * HOUR;
  const have = (hit?.reads ?? []).filter((r) => r.at >= floor);
  const since = new Date(have.length ? have[have.length - 1].at : floor).toISOString();
  let fresh: { at: number; cells: [number, number][]; accounts: number }[] = [];
  for (const c of coins) {
    const rows = await screenerStore.liqHistory(c, since).catch(() => []);
    if (!rows.length) continue;
    fresh = rows.map((r) => {
      let cells: [number, number][] = [];
      try {
        const j = JSON.parse(r.body);
        if (Array.isArray(j)) cells = j.filter((x) => Array.isArray(x) && x.length === 2 && Number.isFinite(x[0]) && Number.isFinite(x[1]));
      } catch {
        /* a broken row is an empty read */
      }
      return { at: Date.parse(r.at), cells, accounts: r.accounts };
    });
    break;
  }
  const reads = [...have, ...fresh];
  // Two weeks of one coin is a few megabytes here: only the last few coins looked at are kept.
  if (liqKept.size >= 12 && !liqKept.has(key)) liqKept.clear();
  liqKept.set(key, { checked: now, reads });
  return reads;
}

export function registerTerminalFlowRoutes(app: Express): void {
  app.get("/api/terminal/flow", async (req: Request, res: Response) => {
    try {
      const venue = req.query.venue === "hyperliquid" ? "hyperliquid" : "binance";
      const raw = String(req.query.symbol ?? "").trim();
      if (!/^[A-Za-z0-9:_-]{1,40}$/.test(raw)) return res.status(400).json({ message: "Which symbol?" });
      const interval = String(req.query.interval ?? "1h");
      const now = Date.now();
      const out: FlowData = { venue, oi: [], oiStepMs: HOUR, funding: [], fundingEveryMs: venue === "hyperliquid" ? HOUR : 8 * HOUR, liqLevels: [], liqAt: null, notes: [] };
      const coins = coinFor(venue, raw);

      if (venue === "binance") {
        const symbol = raw.toUpperCase();
        const period = oiPeriodFor(interval);
        out.oiStepMs = PERIOD_MS[period];
        const [oi, fund] = await Promise.all([
          binanceKept(req.userId, "/futures/data/openInterestHist", { symbol, period, limit: 500 }, 50_000).catch((e) => {
            out.notes.push(`OI: ${String(e?.message ?? e)}`);
            return [];
          }),
          binanceKept(req.userId, "/fapi/v1/fundingRate", { symbol, limit: 200 }, 900_000).catch((e) => {
            out.notes.push(`Funding: ${String(e?.message ?? e)}`);
            return [];
          }),
        ]);
        out.oi = (Array.isArray(oi) ? oi : [])
          .map((r: any) => ({ t: Number(r.timestamp), usd: Number(r.sumOpenInterestValue) }))
          .filter((p) => Number.isFinite(p.t) && p.usd > 0);
        out.funding = (Array.isArray(fund) ? fund : []).map((r: any) => ({ t: Number(r.fundingTime), rate: Number(r.fundingRate) })).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.rate));
        if (out.funding.length >= 2) out.fundingEveryMs = Math.max(HOUR, Math.round((out.funding[out.funding.length - 1].t - out.funding[0].t) / (out.funding.length - 1) / HOUR) * HOUR);
      } else {
        const since = new Date(now - 30 * 24 * HOUR).toISOString();
        const [snaps, fund] = await Promise.all([
          screenerStore.snapshotsFor(raw, since).catch(() => []),
          fetchHlFunding(raw, now - 21 * 24 * HOUR, now).catch((e) => {
            out.notes.push(`Funding: ${String(e?.message ?? e)}`);
            return [];
          }),
        ]);
        // Hyperliquid states OI in coins; the snapshot's mark makes it dollars.
        out.oi = snaps
          .map((s) => ({ t: Date.parse(s.at), usd: (s.openInterest ?? NaN) * (s.mark ?? NaN) }))
          .filter((p) => Number.isFinite(p.t) && p.usd > 0);
        if (!out.oi.length) out.notes.push("OI: no hourly snapshots for this market yet");
        out.funding = fund.map((f) => ({ t: f.time, rate: f.rate }));
      }
      const liq = await liqLevelsFor(coins);
      out.liqLevels = liq.levels;
      out.liqAt = liq.at;
      const hist = await liqHistoryFor(coins);
      // Only as far back as the chart's 500 bars reach (and the read standing at its left edge).
      const back = now - 500 * (PERIOD_MS[interval] ?? (interval === "1m" ? 60_000 : interval === "3m" ? 180_000 : interval === "1w" ? 7 * 24 * HOUR : HOUR)) - HOUR;
      out.liqHistory = hist.filter((r) => r.at >= back).map(({ at, cells }) => ({ at, cells }));
      out.liqAccounts = hist.length ? hist[hist.length - 1].accounts : 0;
      res.json(out);
    } catch (err: any) {
      res.status(502).json({ message: String(err?.message ?? err) });
    }
  });
}
