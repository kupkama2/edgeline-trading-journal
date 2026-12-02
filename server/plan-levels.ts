/**
 * The day's plan as levels on a chart (shared/plan-levels.ts): where they
 * are kept, and the candles they are drawn on.
 *
 * The levels are the account's own, like its daily notes: every signed-in
 * account has them, and the demo's are read-only like the rest of it. The
 * candles are public market data: an hour a bar for the last ten days, from
 * Hyperliquid's perp of the coin, else Binance's.
 */
import type { Express, Request, Response } from "express";
import { planLevelsStore } from "./storage";
import { readHlCandles } from "./hyperliquid";
import { readCandlesAt } from "./candles";
import { MAX_PLAN_SYMBOLS, cleanPlanLevels, planCoin, planSymbolSchema, savePlanSchema, type DayPlan, type PlanLevel } from "@shared/plan-levels";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HOUR = 3_600_000;
const BARS_BACK = 10 * 24 * HOUR;

type Bar = { t: number; o: number; h: number; l: number; c: number };
type Venue = "hyperliquid" | "binance" | null;
const kept = new Map<string, { at: number; body: { symbol: string; venue: Venue; interval: "1h"; candles: Bar[] } }>();

function parseLevels(raw: string): PlanLevel[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? cleanPlanLevels(v as PlanLevel[]) : [];
  } catch {
    return [];
  }
}

const bar = (k: Bar): Bar => ({ t: k.t, o: k.o, h: k.h, l: k.l, c: k.c });

async function readBars(symbol: string, now: number): Promise<{ venue: Venue; candles: Bar[] }> {
  const coin = planCoin(symbol);
  const from = now - BARS_BACK;
  const hl = await readHlCandles(coin, "1h", from, now, 400).catch(() => null);
  if (hl && hl.candles.length > 1) return { venue: "hyperliquid", candles: hl.candles.map(bar) };
  const bn = await readCandlesAt({ symbol: `${coin}USDT`, market: "futures" }, "1h", from, now, 400, true).catch(() => null);
  if (bn && bn.candles.length > 1) return { venue: "binance", candles: bn.candles.map(bar) };
  return { venue: null, candles: [] };
}

export function registerPlanLevelRoutes(app: Express): void {
  const uid = (req: Request): number => {
    const id = (req as { userId?: number }).userId;
    if (!id) throw new Error("no account on request");
    return id;
  };

  app.get("/api/plan-levels/candles/:symbol", async (req: Request, res: Response) => {
    const parsed = planSymbolSchema.safeParse(req.params.symbol);
    if (!parsed.success) return res.status(400).json({ message: "Which symbol?" });
    const symbol = parsed.data;
    const now = Date.now();
    const have = kept.get(symbol);
    // Five minutes: the plan is drawn against the hour's bars, not the tick.
    if (have && now - have.at < 5 * 60_000) return res.json(have.body);
    const read = await readBars(symbol, now);
    const body = { symbol, venue: read.venue, interval: "1h" as const, candles: read.candles };
    if (read.candles.length) {
      if (kept.size > 200) kept.clear();
      kept.set(symbol, { at: now, body });
    }
    res.json(body);
  });

  app.get("/api/plan-levels/:day", async (req: Request, res: Response) => {
    const day = String(req.params.day);
    if (!DAY.test(day)) return res.status(400).json({ message: "Day must be yyyy-MM-dd" });
    const rows = await planLevelsStore.day(uid(req), day);
    const plans: DayPlan[] = rows.map((r) => ({ symbol: r.symbol, levels: parseLevels(r.levels), updatedAt: r.updatedAt }));
    res.json({ day, plans });
  });

  app.put("/api/plan-levels/:day", async (req: Request, res: Response) => {
    const day = String(req.params.day);
    if (!DAY.test(day)) return res.status(400).json({ message: "Day must be yyyy-MM-dd" });
    const parsed = savePlanSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid plan", issues: parsed.error.issues });
    const { symbol } = parsed.data;
    const levels = cleanPlanLevels(parsed.data.levels as PlanLevel[]);
    const userId = uid(req);
    const rows = await planLevelsStore.day(userId, day);
    if (!rows.some((r) => r.symbol === symbol) && rows.length >= MAX_PLAN_SYMBOLS) return res.status(400).json({ message: `A day's plan holds ${MAX_PLAN_SYMBOLS} symbols at most.` });
    const updatedAt = new Date().toISOString();
    await planLevelsStore.put(userId, day, symbol, JSON.stringify(levels), updatedAt);
    const saved: DayPlan = { symbol, levels, updatedAt };
    res.json(saved);
  });

  /** A symbol taken off the day's plan, its levels with it. */
  app.delete("/api/plan-levels/:day/:symbol", async (req: Request, res: Response) => {
    const day = String(req.params.day);
    const parsed = planSymbolSchema.safeParse(req.params.symbol);
    if (!DAY.test(day) || !parsed.success) return res.status(400).json({ message: "Which day and symbol?" });
    await planLevelsStore.remove(uid(req), day, parsed.data);
    res.status(204).end();
  });
}
