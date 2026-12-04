/**
 * A Hyperliquid vault's performance figures, for the Portfolio page: the
 * vault's own published history against BTC's daily closes, worked through
 * shared/vault-stats.ts. Public data, read with no key; owner-only like the
 * rest of the portfolio. Kept an hour: the history gains a point a week.
 */
import type { Express, Request, Response } from "express";
import { adminOnly } from "./admin";
import { hlInfo, readHlCandles } from "./hyperliquid";
import { indexOf, priceAt, spliceFiner, vaultEvents, vaultPeriods, vaultStats, withBtc, type Sample } from "@shared/vault-stats";

const samples = (raw: unknown): Sample[] =>
  (Array.isArray(raw) ? raw : [])
    .map((row: any) => ({ t: Number(row?.[0]), value: Number(row?.[1]) }))
    .filter((s) => Number.isFinite(s.t) && Number.isFinite(s.value));

const kept = new Map<string, { at: number; body: Awaited<ReturnType<typeof readVaultStats>> }>();

export async function readVaultStats(address: string, now = Date.now()) {
  const d = (await hlInfo({ type: "vaultDetails", vaultAddress: address }, 20_000, { lane: "background" })) as { name?: string; portfolio?: [string, { accountValueHistory?: unknown; pnlHistory?: unknown }][] } | null;
  const series = (name: string) => (d?.portfolio ?? []).find((p) => p?.[0] === name)?.[1];
  const all = series("allTime");
  const month = series("month");
  // A point a week for the whole record, several a day for the last month: the finer one wherever it reaches.
  const raw = spliceFiner(vaultPeriods(samples(all?.accountValueHistory), samples(all?.pnlHistory)), vaultPeriods(samples(month?.accountValueHistory), samples(month?.pnlHistory)));
  let closes: Sample[] = [];
  if (raw.length) {
    const read = await readHlCandles("BTC", "1d", raw[0].from - 5 * 86400_000, now, 5000).catch(() => null);
    closes = (read?.candles ?? []).map((k) => ({ t: k.t, value: k.c }));
  }
  const periods = withBtc(raw, closes);
  const index = indexOf(periods);
  // BTC over the same stamps, set to one where the vault's index starts.
  const base = index.length ? priceAt(closes, index[0].t) : null;
  const btcIndex = base
    ? index.map((p) => ({ t: p.t, value: priceAt(closes, p.t) })).filter((p): p is Sample => p.value != null).map((p) => ({ t: p.t, value: p.value / base }))
    : [];
  return { address, name: typeof d?.name === "string" ? d.name : address, at: new Date(now).toISOString(), stats: vaultStats(periods), events: vaultEvents(periods, closes), index, btcIndex, periods };
}

export function registerVaultStatsRoutes(app: Express): void {
  app.get("/api/portfolio/vault-stats", adminOnly, async (req: Request, res: Response) => {
    const address = String(req.query.address ?? "").toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(address)) return res.status(400).json({ message: "Which vault?" });
    const have = kept.get(address);
    if (have && Date.now() - have.at < 3600_000) return res.json(have.body);
    try {
      const body = await readVaultStats(address);
      if (kept.size > 200) kept.clear();
      kept.set(address, { at: Date.now(), body });
      res.json(body);
    } catch (err: any) {
      res.status(502).json({ message: `The vault's history could not be read: ${String(err?.message ?? err).slice(0, 200)}` });
    }
  });
}
