/**
 * The setup watchlist on the server: the routes that make, change and stop a watch, and the pass that follows it.
 *
 * What a watch is and every decision on it is in shared/setup-watch.ts. The pass runs inside the Terminal rules'
 * watch (server/terminal-rules.ts, `startRuleWatch`), after the rules, at most every 30 seconds: it reads the
 * one-minute bars since the last pass, moves the level with the leg, tells the owner on Telegram when price is near
 * and when it touches, and records what the setup paid.
 *
 * SAFETY. Nothing here places, moves or cancels an order. A watch is a limit written down, not sent: the Terminal's
 * ticket is where one becomes an order, from his own click.
 *
 * ASLEEP. As the rules: on the free plan the server sleeps without a visit; a watch then catches up on waking from
 * the bars of the last day.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { and, desc, eq, gte, or } from "drizzle-orm";
import { z } from "zod";
import { setupWatches, terminalRules, type SetupWatchRow } from "@shared/schema";
import {
  DEFAULT_HOURS,
  DEFAULT_NEAR_R,
  DEFAULT_RATIO,
  DEFAULT_STOP_COEFF,
  DEFAULT_TARGET_COEFF,
  legFits,
  missedR,
  nearText,
  newWatchState,
  resultText,
  stepWatch,
  tookIt,
  touchText,
  watchName,
  watchPrices,
  type WatchParams,
  type WatchState,
  type WatchStatus,
} from "@shared/setup-watch";
import { newFibState, type FibState, type Pt } from "@shared/terminal-rules";
import { splitHlAsset } from "@shared/hyperliquid";
import { db, storageFor } from "./storage";
import { fetchAllMids, readHlCandles } from "./hyperliquid";
import { tellOwner, telegramOn } from "./telegram";
import { planLines, type AlertChart } from "./alert-chart";
import { hlMarket } from "./hl-trade";
import { extremeSince } from "./terminal-rules";
import { said as saidIn } from "./words";

const said = (err: unknown) => saidIn(err, 400);
const iso = (t = Date.now()) => new Date(t).toISOString();
const dexOf = (coin: string) => splitHlAsset(coin).dex ?? "";
const DAY = 86_400_000;
const H = 3_600_000;

export type Watch = Omit<SetupWatchRow, "params" | "state" | "status"> & { params: WatchParams; state: WatchState; status: WatchStatus };
function asWatch(r: SetupWatchRow): Watch {
  const json = (s: string) => {
    try {
      return JSON.parse(s);
    } catch {
      return {};
    }
  };
  return { ...r, status: r.status as WatchStatus, params: json(r.params), state: json(r.state) };
}

/* ------------------------------------ the pass ------------------------------------ */

let ticking = false;
let noneLive = false;
let changes = 0;
let lastPass = 0;
const changed = () => {
  changes++;
  noneLive = false;
};

/** The one-minute bars of a market after `after`, at most a day back. */
async function barsAfter(coin: string, after: number, now: number) {
  const from = Math.max(after + 1, now - DAY);
  const read = await readHlCandles(coin, "1m" as any, from, now, 1500);
  return read.candles.map((k) => ({ t: k.t, h: k.h, l: k.l }));
}
const readFrom = (w: Watch) => (w.state.phase === "waiting" && w.params.kind === "fib" && w.state.leg ? w.state.leg.through : w.state.through);

export async function checkWatches(now = Date.now(), everyMs = 30_000): Promise<void> {
  if (ticking || noneLive || now - lastPass < everyMs) return;
  ticking = true;
  lastPass = now;
  const seen = changes;
  try {
    const live = (await db.select().from(setupWatches).where(eq(setupWatches.status, "live"))).map(asWatch);
    if (!live.length) {
      if (changes === seen) noneLive = true;
      return;
    }
    const mids: Record<string, number> = {};
    for (const dex of Array.from(new Set(live.map((w) => dexOf(w.coin))))) Object.assign(mids, await fetchAllMids(dex || undefined).catch(() => ({})));
    // One read per market, from the earliest bar any of its watches still needs.
    const bars = new Map<string, { t: number; h: number; l: number }[]>();
    for (const coin of Array.from(new Set(live.map((w) => w.coin)))) {
      const from = Math.min(...live.filter((w) => w.coin === coin).map(readFrom));
      bars.set(coin, await barsAfter(coin, from, now).catch(() => []));
    }
    for (const w of live) await passOne(w, bars.get(w.coin) ?? [], Number.isFinite(mids[w.coin]) ? mids[w.coin] : null, now).catch((err) => console.error(`[watch] ${w.id}:`, said(err)));
  } catch (err) {
    console.error("[watch]", said(err));
  } finally {
    ticking = false;
  }
}

async function passOne(w: Watch, read: { t: number; h: number; l: number }[], mid: number | null, now: number) {
  const bars = mid != null ? [...read, { t: now, h: mid, l: mid }] : read;
  const out = stepWatch(w.params, w.state, bars, mid, now);
  let state = out.state;
  for (const e of out.events) {
    if (e.kind === "touched") {
      // Whether he had a trade on it, from his journal: what decides if a result counts as missed.
      const trades = await storageFor(w.userId)
        .entriesOf(w.params.long ? "long" : "short")
        .catch(() => null);
      if (trades && state.entry != null && state.stop != null) state = { ...state, taken: tookIt(trades, { coin: w.coin, long: w.params.long, entry: state.entry, stop: state.stop, from: Date.parse(w.createdAt), touchedAt: e.at }) };
    }
  }
  const status = out.status;
  const ended = status !== "live";
  // Nothing moved: nothing written (the database is not kept awake for nothing).
  if (!ended && !out.events.length && JSON.stringify(state) === JSON.stringify(w.state)) return;
  // Stopped by him while this pass was busy: his word stands.
  const done = await db
    .update(setupWatches)
    .set({ state: JSON.stringify(state), status, ...(ended ? { endedAt: iso(now) } : {}) })
    .where(and(eq(setupWatches.id, w.id), eq(setupWatches.status, "live")))
    .returning({ id: setupWatches.id });
  if (!done.length) return;
  const chart: AlertChart = { coin: w.coin, draw: () => ({ lines: planLines(state), since: state.touchedAt ?? (Date.parse(w.createdAt) || null), entryAt: state.touchedAt, now: mid }) };
  for (const e of out.events) {
    if (e.kind === "near") await tellOwner(w.userId, nearText(w.coin, w.params, state, e.dist, mid), chart);
    else if (e.kind === "touched") await tellOwner(w.userId, touchText(w.coin, w.params, e.price), chart);
    else if (e.kind === "won" || e.kind === "lost" || e.kind === "closed") await tellOwner(w.userId, resultText(w.coin, w.params, state), chart);
  }
}

/* ------------------------------------ the routes ------------------------------------ */

const httpError = (status: number, message: string): Error & { status: number } => Object.assign(new Error(message), { status });
const coinSchema = z.string().regex(/^[A-Za-z0-9:_-]{1,40}$/);
const pt = z.object({ t: z.number().finite(), p: z.number().positive() });
const coeff = z.number().min(-2).max(3);
const createIn = z.object({
  coin: coinSchema,
  long: z.boolean(),
  kind: z.enum(["fib", "level"]),
  ratio: coeff.default(DEFAULT_RATIO),
  /** fib: the leg, from a watched Fib… */
  fibId: z.number().int().positive().nullable().optional(),
  /** …or its two ends as read off the chart. */
  a: pt.nullable().optional(),
  b: pt.nullable().optional(),
  stopCoeff: coeff.nullable().optional(),
  targetCoeff: coeff.nullable().optional(),
  /** level: the price, and the stop and target as prices. */
  price: z.number().positive().nullable().optional(),
  stop: z.number().positive().nullable().optional(),
  target: z.number().positive().nullable().optional(),
  nearR: z.number().min(0.05).max(10).default(DEFAULT_NEAR_R),
  hours: z.number().min(0.25).max(24 * 30).default(DEFAULT_HOURS),
  note: z.string().max(300).default(""),
});
const patchIn = z.object({ hours: z.number().min(0.25).max(24 * 30).optional(), nearR: z.number().min(0.05).max(10).optional(), note: z.string().max(300).optional() });

async function ownWatch(userId: number, id: number): Promise<Watch> {
  const [row] = await db.select().from(setupWatches).where(and(eq(setupWatches.id, id), eq(setupWatches.userId, userId)));
  if (!row) throw httpError(404, "No such watch.");
  return asWatch(row);
}

/** Live watches and those that ended in the last three days; the missed total over thirty. */
export async function listWatches(userId: number) {
  const now = Date.now();
  const rows = (
    await db
      .select()
      .from(setupWatches)
      .where(and(eq(setupWatches.userId, userId), or(eq(setupWatches.status, "live"), gte(setupWatches.endedAt, iso(now - 30 * DAY)))))
      .orderBy(desc(setupWatches.id))
  ).map(asWatch);
  const recent = rows.filter((w) => w.status === "live" || (w.endedAt != null && Date.parse(w.endedAt) >= now - 3 * DAY));
  // Price now on each market still watched, for the distance in the list.
  const mids: Record<string, number> = {};
  const coins = Array.from(new Set(recent.filter((w) => w.status === "live").map((w) => w.coin)));
  for (const dex of Array.from(new Set(coins.map(dexOf)))) {
    const all = await fetchAllMids(dex || undefined).catch(() => ({}) as Record<string, number>);
    for (const c of coins) if (dexOf(c) === dex && Number.isFinite(all[c])) mids[c] = all[c];
  }
  return { watches: recent.map((w) => ({ ...w, name: watchName(w.params) })), missed: missedR(rows), mids };
}

export async function createWatch(userId: number, body: unknown): Promise<Watch> {
  const c = createIn.parse(body);
  const now = Date.now();
  const m = await hlMarket(c.coin);
  const coin = m.coin;
  let leg: FibState | null = null;
  let params: WatchParams;
  if (c.kind === "fib") {
    let a: Pt | null = c.a ?? null;
    let b: Pt | null = c.b ?? null;
    if (c.fibId != null) {
      const [f] = await db.select().from(terminalRules).where(and(eq(terminalRules.id, c.fibId), eq(terminalRules.userId, userId)));
      if (!f || f.kind !== "fib" || f.status !== "live") throw httpError(400, "That fib is not watched.");
      if (f.coin !== coin) throw httpError(400, "That fib is on another market.");
      const s = JSON.parse(f.state) as FibState;
      a = s.a;
      b = s.b;
    }
    if (!a || !b || a.p === b.p) throw httpError(400, "A fib setup needs a leg.");
    if (!legFits({ a, b }, c.long)) throw httpError(400, c.long ? "A long retests an upward leg." : "A short retests a downward leg.");
    // The leg's extreme as it is now: the highest high since its start (the lowest low for a short).
    const ext = await extremeSince(coin, a, b, now).catch(() => b!);
    leg = newFibState(a, ext, true, now);
    params = { long: c.long, kind: "fib", ratio: c.ratio, price: null, stopCoeff: c.stopCoeff ?? DEFAULT_STOP_COEFF, targetCoeff: c.targetCoeff ?? DEFAULT_TARGET_COEFF, stopOff: null, targetOff: null, nearR: c.nearR, expires: now + c.hours * H };
  } else {
    if (c.price == null) throw httpError(400, "A price setup needs its price.");
    const stopOff = c.stop != null ? Math.abs(c.price - c.stop) : c.price * 0.01;
    const targetOff = c.target != null ? Math.abs(c.target - c.price) : stopOff * 3;
    params = { long: c.long, kind: "level", ratio: null, price: c.price, stopCoeff: null, targetCoeff: null, stopOff, targetOff, nearR: c.nearR, expires: now + c.hours * H };
  }
  const at = watchPrices(params, leg);
  if (!at) throw httpError(400, "The stop would be on the wrong side of the entry.");
  const mid = (await fetchAllMids(dexOf(coin) || undefined).catch(() => ({}) as Record<string, number>))[coin] ?? null;
  if (mid != null && (c.long ? at.entry >= mid : at.entry <= mid)) throw httpError(400, `The ${c.long ? "long" : "short"}'s level is already through price.`);
  const state = newWatchState(params, leg);
  if (c.kind === "level") state.through = Math.floor(now / 60_000) * 60_000;
  const [row] = await db
    .insert(setupWatches)
    .values({ userId, coin, params: JSON.stringify(params), state: JSON.stringify(state), status: "live", note: c.note.trim(), createdAt: iso(now) })
    .returning();
  changed();
  return asWatch(row);
}

export async function patchWatch(userId: number, id: number, body: unknown): Promise<void> {
  const w = await ownWatch(userId, id);
  const v = patchIn.parse(body);
  const params: WatchParams = { ...w.params, ...(v.hours != null ? { expires: Date.now() + v.hours * H } : {}), ...(v.nearR != null ? { nearR: v.nearR } : {}) };
  // A nearer distance can be told again.
  const state: WatchState = v.nearR != null && v.nearR !== w.params.nearR ? { ...w.state, near: false } : w.state;
  await db
    .update(setupWatches)
    .set({ params: JSON.stringify(params), state: JSON.stringify(state), ...(v.note != null ? { note: v.note.trim() } : {}) })
    .where(eq(setupWatches.id, id));
  changed();
}

export async function stopWatch(userId: number, id: number): Promise<void> {
  const w = await ownWatch(userId, id);
  if (w.status !== "live") return;
  await db.update(setupWatches).set({ status: "stopped", endedAt: iso() }).where(and(eq(setupWatches.id, id), eq(setupWatches.status, "live")));
}

/** Under /api/terminal, so behind the Terminal's own guard. */
export function registerWatchRoutes(app: Express): void {
  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, _next: NextFunction) =>
      fn(req, res).catch((err) => {
        const status = typeof err?.status === "number" ? err.status : err instanceof z.ZodError ? 400 : 502;
        if (status >= 500) console.error(`[watch] ${req.method} ${req.path}:`, said(err));
        res.status(status).json({ message: err instanceof z.ZodError ? "That setup is not complete." : said(err) });
      });
  app.get(
    "/api/terminal/watches",
    wrap(async (req, res) => res.json({ telegram: telegramOn(), ...(await listWatches(req.userId!)) })),
  );
  app.post(
    "/api/terminal/watches",
    wrap(async (req, res) => res.json({ id: (await createWatch(req.userId!, req.body)).id })),
  );
  app.patch(
    "/api/terminal/watches/:id",
    wrap(async (req, res) => {
      await patchWatch(req.userId!, Number(req.params.id), req.body);
      res.json({ ok: true });
    }),
  );
  app.delete(
    "/api/terminal/watches/:id",
    wrap(async (req, res) => {
      await stopWatch(req.userId!, Number(req.params.id));
      res.json({ ok: true });
    }),
  );
}
