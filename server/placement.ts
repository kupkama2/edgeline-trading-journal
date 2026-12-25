/**
 * Every closed trade played again on the candles, once, and the answer kept
 * on the trade (shared/placement.ts): what the Stats page reads its stop,
 * target and entry placement from.
 *
 * Five-minute bars wherever a venue still has them. Hyperliquid keeps its
 * five-minute history for about a fortnight, so an older Hyperliquid trade is
 * read on Binance's book of the same coin when there is one (its archive
 * goes back years), and failing that on the finest bars Hyperliquid kept.
 * A trade no venue has bars for is marked so, and asked again a day later.
 */
import type { Express, Request, Response } from "express";
import type { PairRef } from "@shared/binance";
import { pairForTradeWithFallback } from "@shared/binance";
import { venueOfAccount } from "@shared/hyperliquid";
import { REPLAY_BEFORE_MS, REPLAY_VERSION, parseReplay, replayPlan, replayTrade } from "@shared/placement";
import type { Replayed } from "@shared/trade-patch";
import type { TradeWithTags } from "@shared/schema";
import { BAR_MS, type Interval } from "./binance";
import { pairForTradeAt, readCandlesAt } from "./candles";
import { hyperliquidAssets } from "./hyperliquid";
import { ensureCatalogue } from "./outcomes";
import { storageFor } from "./storage";

const DAY = 86_400_000;
const RETRY_MS = DAY;

export const wanted = (t: TradeWithTags, now: number): boolean => {
  if (t.status !== "closed" || t.paper || t.exitPrice == null || t.initialStop == null || !(t.entryPrice > 0) || t.contract?.trim()) return false;
  if (parseReplay(t.replay)) return false;
  // Asked before and no venue had the bars: not again for a day.
  try {
    const none = t.replay ? (JSON.parse(t.replay) as { v?: number; none?: string }) : null;
    if (none?.v === REPLAY_VERSION && none.none && now - Date.parse(none.none) < RETRY_MS) return false;
  } catch {
    /* unreadable: worked out afresh */
  }
  return true;
};

/** What a sweep did: how many trades it replayed, how many still wait, and what it wrote on each, for a page to put into the list it holds. */
export interface SweepResult {
  done: number;
  pending: number;
  replays: Replayed[];
}

/**
 * The sweep each account has running, by account. An answer names trades and says what was written on them, so it is
 * only ever shared with a second ask from the same account: another account's ask starts, or joins, its own.
 */
const running = new Map<number, Promise<SweepResult>>();
/** Replay up to `max` of the account's trades that have not been. One run at a time for an account: its second ask shares the first. */
export function replaySweep(userId: number, max = 4, now = Date.now()): Promise<SweepResult> {
  const mine = running.get(userId);
  if (mine) return mine;
  const replays: Replayed[] = [];
  const run = (async () => {
    const store = storageFor(userId);
    const due = (await store.listTradesToReplay(new Date(now - RETRY_MS).toISOString())).filter((t) => wanted(t, now)).sort((a, b) => b.entryTime.localeCompare(a.entryTime));
    if (!due.length) return { done: 0, pending: 0 };
    const cat = await ensureCatalogue().catch(() => []);
    const hlNames = due.some((t) => venueOfAccount(t.account) === "hyperliquid") ? await hyperliquidAssets().catch(() => []) : [];
    let done = 0;
    for (const t of due.slice(0, max)) {
      const t0 = Date.parse(t.entryTime);
      const exit = t.exitTime ? Date.parse(t.exitTime) : t0;
      const start = t0 - REPLAY_BEFORE_MS;
      // Three days past the exit, to see what price did after a stop-out; never more than a month in all.
      const end = Math.min(now, Math.max(t0, Number.isFinite(exit) ? exit : t0) + 3 * DAY, t0 + 30 * DAY);
      const span = end - start;
      const first: Interval = span <= 9 * DAY ? "5m" : span <= 31 * DAY ? "15m" : "1h";
      const own = pairForTradeAt(t, cat, hlNames);
      // The same coin on Binance, for a Hyperliquid trade older than Hyperliquid's fine bars.
      const other = own?.venue === "hyperliquid" ? pairForTradeWithFallback({ symbol: t.symbol, contract: t.contract }, cat) : null;
      const tries: [PairRef, Interval][] = [];
      if (own) tries.push([own, first]);
      if (other) tries.push([other, first]);
      if (own?.venue === "hyperliquid") for (const iv of ["15m", "1h"] as Interval[]) if (BAR_MS[iv] > BAR_MS[first]) tries.push([own, iv]);
      let facts = null;
      for (const [pair, iv] of tries) {
        try {
          const read = await readCandlesAt(pair, iv, start, end, 9000);
          // The bars must reach back to the entry: a run that begins after it is another stretch of tape.
          if (!read.candles.length || read.candles[0].t > t0 + BAR_MS[iv]) continue;
          facts = replayTrade(t, read.candles, BAR_MS[iv] / 1000);
          if (facts) break;
        } catch {
          /* the next venue or bar size */
        }
      }
      const replay = JSON.stringify(facts ?? { v: REPLAY_VERSION, none: new Date(now).toISOString() });
      await store.setReplay(t.id, replay);
      replays.push({ id: t.id, replay, plan: replayPlan(t) });
      done++;
    }
    return { done, pending: Math.max(0, due.length - done) };
  })()
    .then((r) => ({ ...r, replays }))
    .finally(() => {
      if (running.get(userId) === run) running.delete(userId);
    });
  running.set(userId, run);
  return run;
}

export function registerPlacementRoutes(app: Express): void {
  /** Replay a few more trades now: asked by the Stats page while some are still to do. */
  app.post("/api/placement/replay", async (req: Request, res: Response) => {
    try {
      res.json(await replaySweep((req as any).userId, 5));
    } catch (err: any) {
      res.status(502).json({ message: String(err?.message ?? err).slice(0, 200) });
    }
  });
}
