/**
 * The Terminal on Hyperliquid: send a plan with a set risk, and manage what waits or runs there.
 *
 * WHAT IS WRITTEN WHERE. The tracker (server/tracker.ts) already turns a resting limit into a waiting trade, a
 * fill into an open one and a moved stop into a stop move, for any order however it was placed. So these routes
 * only talk to the venue and then ask the tracker for a pass; the journal's copy is the tracker's, the same for
 * an order sent from here as for one placed in Hyperliquid's own app.
 *
 * The exception is a pause: the entry order is taken off the book and the trade is kept waiting, marked
 * `pausedAt`, which the tracker respects. Putting it back rests the same order again under a new id.
 *
 * SAFETY. Every route that sends needs `confirm: true` in its body (the page's confirm click), the risk of one
 * order is capped (HL_MAX_RISK_USD, 2000 unless set), and every call to the venue is written to the terminal
 * log with what was asked and what came back. The key is an API wallet's: it cannot withdraw.
 */
import { originSchema, sameMarket } from "@shared/call-venues";
import { saveVenueReceipt } from "./call-venues";
import { ladder, LADDER_MAX_BITS, LADDER_MAX_FIRST, LADDER_MAX_RATIO } from "@shared/ladder";
import type { Express, NextFunction, Request, Response } from "express";
import { z } from "zod";
import type { AccountSettings, TradeWithTags } from "@shared/schema";
import { HL_MIN_NOTIONAL, hlCancelAction, hlCloseOrder, hlExitOrder, hlLeverageAction, hlModifyAction, hlOrderAction, hlPlanOrders, hlPrice, hlSize, hlStatusWord, sizeHlPlan, type HlOrderWire, type HlSized } from "@shared/hl-orders";
import { positionLedger } from "@shared/fills";
import { exitTriggersFor, hlPendingKey, splitStops, splitTakeProfits, type HlOpenOrder } from "@shared/hyperliquid";
import { parsePricePair } from "@shared/price-pair";
import { cleanEntryContext, contextPatch, type EntryContext } from "@shared/entry-context";
import { parseTerminalRef } from "@shared/terminal";
import { setHlAgentKey, storageFor, type DatabaseStorage } from "./storage";
import { open, seal } from "./secrets";
import { oneAtATime } from "./venue-sync";
import { trackUser } from "./tracker";
import { fetchAllMidsNow as fetchAllMids, fetchClearinghouseState, fetchFrontendOpenOrders, shownOpenOrders, fetchUserFills, fetchUserFillsSince } from "./hyperliquid";
import { HlNoAnswerError, hlAgentApproved, hlExchange, hlMarket, type HlMarket } from "./hl-trade";
import { hlAddressOf } from "./hl-sign";

const MAX_RISK = Number(process.env.HL_MAX_RISK_USD ?? "2000") || 2000;

const httpError = (status: number, message: string): Error & { status: number } => Object.assign(new Error(message), { status });
const said = (err: any) => String(err?.message ?? err).slice(0, 400);
const store = (req: Request) => {
  if (!req.userId) throw new Error("no account on request");
  return storageFor(req.userId);
};

interface Armed {
  acct: AccountSettings;
  wallet: string;
  key: string;
}

/** The account's wallet and its API wallet key, opened for the length of one request. */
async function arm(s: DatabaseStorage, accountName: string): Promise<Armed> {
  const acct = (await s.listAccountSettings()).find((a) => a.name === accountName);
  if (!acct) throw httpError(404, `No account called ${accountName}.`);
  if (!acct.wallet) throw httpError(400, `${acct.name} names no Hyperliquid wallet.`);
  if (!acct.hlAgentKey) throw httpError(400, `${acct.name} holds no Hyperliquid API wallet key. Save one in the Terminal.`);
  const key = open(acct.hlAgentKey);
  if (!key) throw httpError(500, "The stored key could not be opened: SESSION_SECRET changed since it was saved. Save the key again.");
  return { acct, wallet: acct.wallet, key };
}

/** One call that could move money, logged whatever it answers. */
async function logged<T>(s: DatabaseStorage, account: string, action: string, tradeId: number | null, request: unknown, fn: () => Promise<T>): Promise<T> {
  const at = new Date().toISOString();
  try {
    const out = await fn();
    // The venue says "ok" for an action whose orders it refused one by one: those are written down as refused.
    const statuses: unknown[] = Array.isArray((out as any)?.data?.statuses) ? (out as any).data.statuses : [];
    const ok = !statuses.some((x) => !hlStatusWord(x).ok);
    await s.logTerminal({ at, account, action, tradeId, request: JSON.stringify(request), response: JSON.stringify(out ?? null).slice(0, 4000), ok });
    return out;
  } catch (err) {
    await s.logTerminal({ at, account, action, tradeId, request: JSON.stringify(request), response: said(err), ok: false });
    throw err;
  }
}

/** The venue's name of a journal trade's market: the builder book's from its price pair, else the symbol. */
export function coinOf(t: TradeWithTags): string {
  const pair = parsePricePair((t as any).pricePair);
  return pair?.venue === "hyperliquid" ? pair.symbol : t.symbol;
}
const oidOf = (t: TradeWithTags): number | null => {
  const m = /^hl-order:.*:(\d+)$/.exec(t.externalId ?? "");
  return m ? Number(m[1]) : null;
};

/** Every resting order of the wallet on the book `coin` lives in. */
const openOrdersFor = (wallet: string, coin: string): Promise<HlOpenOrder[]> => fetchFrontendOpenOrders(wallet, coin.includes(":") ? coin.slice(0, coin.indexOf(":")) : null);

/** Send entry, target and stop together; refuse the whole thing in words when any part was refused. */
/**
 * A send that got no answer may still have been placed. Until the book has been read back, the same market takes
 * no second order: a click on "send" again must not double the position.
 */
const unsure = new Map<string, number>();
const UNSURE_MS = 2 * 60_000;
const unsureKey = (a: Armed, coin: string) => `${a.wallet.toLowerCase()}:${coin}`;

/** The entry order a send that got no answer may have left: resting at its price, its side and size. */
async function sentAnyway(a: Armed, m: HlMarket, long: boolean, sized: Pick<HlSized, "entry" | "size">): Promise<number | null> {
  const book = await openOrdersFor(a.wallet, m.coin).catch(() => null);
  if (!book) return null;
  const hit = book.find((o) => o.coin === m.coin && !o.isTrigger && o.side === (long ? "B" : "A") && o.limitPx != null && Math.abs(o.limitPx - sized.entry) <= sized.entry * 1e-9 + 1e-12 && Math.abs(o.sz - sized.size) <= sized.size * 1e-6);
  return hit ? hit.oid : null;
}

/** How long the answer waits for the note of which call an order was for. */
const LINK_MS = 1_500;

async function placePlan(a: Armed, s: DatabaseStorage, m: HlMarket, long: boolean, sized: Pick<HlSized, "entry" | "stop" | "target" | "size">, tradeId: number | null): Promise<{ oid: number; statuses: string[]; recovered?: true }> {
  const key = unsureKey(a, m.coin);
  const since = unsure.get(key);
  if (since && Date.now() - since < UNSURE_MS) {
    const oid = await sentAnyway(a, m, long, sized);
    if (oid != null) {
      unsure.delete(key);
      return { oid, statuses: ["resting"], recovered: true };
    }
    throw httpError(409, `The last ${m.coin} order got no answer from Hyperliquid and may have filled. Look at the venue; another can be sent in ${Math.ceil((UNSURE_MS - (Date.now() - since)) / 1000)} s.`);
  }
  // The same order already resting (a second press after another venue failed, a double click): not sent twice.
  const twin = await sentAnyway(a, m, long, sized);
  if (twin != null) throw httpError(409, `This order is already resting on Hyperliquid (order ${twin}): not sent again.`);
  const action = hlOrderAction(hlPlanOrders(m.asset, long, sized, m.szDecimals), "normalTpsl");
  let res: any;
  try {
    res = await logged(s, a.acct.name, "hl-order", tradeId, action, () => hlExchange(a.key, action));
  } catch (err) {
    if (!(err instanceof HlNoAnswerError)) throw err;
    // Placed or not? The book says: a resting entry at these prices is this order.
    const oid = await sentAnyway(a, m, long, sized);
    if (oid != null) return { oid, statuses: ["resting"], recovered: true };
    unsure.set(key, Date.now());
    throw httpError(504, `Hyperliquid did not answer, and the order is not resting on the book. It may have filled at once: look at the venue before sending again.`);
  }
  unsure.delete(key);
  const words = ((res?.data?.statuses ?? []) as unknown[]).map(hlStatusWord);
  const bad = words.find((w) => !w.ok);
  if (bad) throw httpError(400, `Hyperliquid refused: ${bad.text}`);
  const oid = words[0]?.oid;
  if (oid == null) throw httpError(502, "Hyperliquid accepted the order and named no order id. Look at the venue before sending again.");
  return { oid, statuses: words.map((w) => w.text) };
}

/** One venue change at a time per person: the tracker cannot read the book between a cancel and the order that replaces it. */
const lockedFor = <T>(userId: number, fn: () => Promise<T>): Promise<T> => oneAtATime(`terminal:${userId}`, fn);
/** A tracker pass after the venue changed, so the journal says so at once. Its failure is not the order's. */
const readBackFor = (userId: number) => trackUser(userId).then(() => undefined, (err) => console.error("[terminal-hl] read back:", said(err)));

/** The waiting trade and its market, armed: what cancel, pause, put back and re-price all start from. */
async function waitingFor(userId: number, tradeId: number) {
  const s = storageFor(userId);
  const t = await s.getTrade(tradeId);
  if (!t || !t.account) throw httpError(404, "No such trade.");
  if (t.status !== "pending") throw httpError(400, "That trade is not waiting for a fill.");
  const a = await arm(s, t.account);
  const m = await hlMarket(coinOf(t));
  return { s, t, a, m };
}
type Waiting = Awaited<ReturnType<typeof waitingFor>>;

/** Take the trade's entry order (its stop and target go with it) off the book. True when one was resting. */
async function pull(x: Waiting, action_ = "hl-cancel"): Promise<boolean> {
  const oid = oidOf(x.t);
  if (oid == null) return false;
  const resting = (await openOrdersFor(x.a.wallet, x.m.coin)).some((o) => o.oid === oid);
  if (!resting) return false;
  const action = hlCancelAction([{ asset: x.m.asset, oid }]);
  const res = await logged(x.s, x.a.acct.name, action_, x.t.id, action, () => hlExchange(x.a.key, action));
  const word = hlStatusWord(res?.data?.statuses?.[0]);
  if (!word.ok) throw httpError(400, `Hyperliquid refused the cancel: ${word.text}`);
  return true;
}

/**
 * Take the order off, or refuse. An order that is not on the book has filled or was pulled at the venue: putting
 * one back in its place would open a second position, so nothing is sent and the tracker's next pass says what
 * became of it.
 */
async function pullOrRefuse(x: Waiting, action_ = "hl-cancel"): Promise<void> {
  if (await pull(x, action_)) return;
  throw httpError(409, "The order is no longer on Hyperliquid's book: it filled or was cancelled there. Nothing was sent.");
}

/** A 1R target the journal filled in (targetSource "default") is the journal's own: never sent to the venue. */
const venueTarget = (t: TradeWithTags): number | null => ((t as any).targetSource === "default" ? null : (t.initialTarget ?? null));
/** The journal's target after a write: the venue's when there is one, else a default is left to follow the stop. */
const targetPatch = (t: TradeWithTags, target: number | null) => (target != null ? { initialTarget: target } : (t as any).targetSource === "default" ? {} : { initialTarget: null });

/** What the waiting order risks now: its size times the distance to its stop, as the journal holds it. */
function riskOf(t: TradeWithTags): number {
  const size = Number(t.size);
  if (t.initialStop != null && size > 0) return size * Math.abs(t.entryPrice - t.initialStop);
  return Number((t as any).riskAmount) || 0;
}

/**
 * Rest the waiting trade's order again at these prices, sized to the dollars it risked before (never above the
 * cap), and tie the trade to the new order. A wider stop means a smaller size, not a bigger loss.
 */
async function rest(x: Waiting, levels: { entry: number; stop: number | null; target: number | null }) {
  if (levels.stop == null) throw httpError(400, "A stop is needed to put the order back.");
  const risk = Math.min(riskOf(x.t), MAX_RISK);
  const sized = sizeHlPlan({ asset: x.m.asset, szDecimals: x.m.szDecimals, long: x.t.direction === "long", entry: levels.entry, stop: levels.stop, target: levels.target, risk });
  if (sized.problems.length) throw httpError(400, `Not sent: ${sized.problems.join("; ")}.`);
  const out = await placePlan(x.a, x.s, x.m, x.t.direction === "long", sized, x.t.id);
  await x.s.updateTrade(x.t.id, { externalId: hlPendingKey(x.a.acct.name, out.oid), pausedAt: null, entryPrice: sized.entry, initialStop: sized.stop, ...targetPatch(x.t, sized.target), size: sized.size, riskAmount: sized.loss } as any);
  return { ...out, size: sized.size, risk: sized.loss };
}

export type LevelChange = Partial<Record<"entry" | "stop" | "target", number>>;

/** Pause: the order comes off the book, the trade stays waiting. Marked first, so no pass in between cancels it. */
export async function pauseFor(userId: number, tradeId: number): Promise<void> {
  await lockedFor(userId, async () => {
    const x = await waitingFor(userId, tradeId);
    if ((x.t as any).pausedAt) return;
    await x.s.updateTrade(x.t.id, { pausedAt: new Date().toISOString() } as any);
    try {
      await pullOrRefuse(x);
    } catch (err) {
      await x.s.updateTrade(x.t.id, { pausedAt: null } as any);
      throw err;
    }
  });
}

/** Put a paused trade's order back at its prices, sized to what it risked. */
export async function resumeFor(userId: number, tradeId: number) {
  return lockedFor(userId, async () => {
    const x = await waitingFor(userId, tradeId);
    if (!(x.t as any).pausedAt) throw httpError(400, "That trade is not paused.");
    return rest(x, { entry: x.t.entryPrice, stop: x.t.initialStop ?? null, target: venueTarget(x.t) });
  });
}

/**
 * Move a waiting order's entry, stop and target together: one cancel and one new order, whatever changed.
 * Paused: only the journal's prices change. Should the venue refuse the new order, the trade is left paused at
 * the new prices, never half on the book. Returns what each level was, for the log.
 */
async function moveWaiting(userId: number, tradeId: number, change: LevelChange) {
  return lockedFor(userId, async () => {
    const x = await waitingFor(userId, tradeId);
    const long = x.t.direction === "long";
    const was = { entry: x.t.entryPrice as number | null, stop: x.t.initialStop ?? null, target: venueTarget(x.t) };
    const levels = { ...was, entry: x.t.entryPrice };
    for (const k of Object.keys(change) as (keyof LevelChange)[]) levels[k] = hlPrice(change[k]!, x.m.szDecimals);
    if (levels.stop != null && (long ? levels.stop >= levels.entry : levels.stop <= levels.entry)) throw httpError(400, "The stop would be on the wrong side of the entry.");
    if (levels.target != null && (long ? levels.target <= levels.entry : levels.target >= levels.entry)) throw httpError(400, "The target would be on the wrong side of the entry.");
    if ((x.t as any).pausedAt) {
      await x.s.updateTrade(x.t.id, { entryPrice: levels.entry, initialStop: levels.stop, ...targetPatch(x.t, levels.target) } as any);
      return { was, now: levels, out: { paused: true } as Record<string, unknown> };
    }
    await x.s.updateTrade(x.t.id, { pausedAt: new Date().toISOString() } as any);
    try {
      await pullOrRefuse(x);
    } catch (err) {
      await x.s.updateTrade(x.t.id, { pausedAt: null } as any);
      throw err;
    }
    try {
      return { was, now: levels, out: (await rest(x, levels)) as Record<string, unknown> };
    } catch (err: any) {
      await x.s.updateTrade(x.t.id, { entryPrice: levels.entry, initialStop: levels.stop, ...targetPatch(x.t, levels.target) } as any);
      if (err?.status === 504) throw httpError(504, `The old order is off the book and the trade is paused. ${said(err)}`);
      throw httpError(400, `The old order is off the book and the new one was refused, so the trade is paused: ${said(err)}`);
    }
  });
}

/**
 * Move a running position's stop or target. Refused when price is already past the new level: a stop above a
 * long's price (or a target below it) would trigger at once and close the position at market.
 */
async function moveRunning(userId: number, t0: TradeWithTags, kind: "stop" | "target", price: number) {
  const s = storageFor(userId);
  const long = t0.direction === "long";
  const a = await arm(s, t0.account!);
  const m = await hlMarket(coinOf(t0));
  return lockedFor(userId, async () => {
    const dex = m.coin.includes(":") ? m.coin.slice(0, m.coin.indexOf(":")) : null;
    const pos = (await fetchClearinghouseState(a.wallet, dex)).find((p) => p.coin === m.coin);
    if (!pos || pos.szi === 0 || pos.szi > 0 !== long) throw httpError(400, `Hyperliquid holds no ${t0.direction} ${m.coin} position.`);
    const px = hlPrice(price, m.szDecimals);
    const mid = (await fetchAllMids(dex ?? undefined).catch(() => ({}) as Record<string, number>))[m.coin];
    if (!Number.isFinite(mid)) throw httpError(502, "Hyperliquid gave no price for it: nothing was moved.");
    const through = kind === "stop" ? (long ? px >= mid : px <= mid) : long ? px <= mid : px >= mid;
    if (through) throw httpError(400, kind === "stop" ? `Price ${mid} is already through ${px}: the stop would close the position at once. Close at market instead.` : `Price ${mid} is already past ${px}: close at market instead.`);
    const size = Math.abs(pos.szi);
    const want = kind === "stop" ? "sl" : "tp";
    const book = await openOrdersFor(a.wallet, m.coin);
    // A set (limits placed together) keeps one stop and one target: whatever its fills brought becomes one
    // whole-position order at the new price. That one goes on (or is moved) first, then the rest come off.
    if ((t0 as any).setId) {
      const all = exitTriggersFor(book, m.coin, long, want);
      const whole = all.filter((o) => o.isPositionTpsl).pop() ?? null;
      const put = whole
        ? hlModifyAction([{ oid: whole.oid, order: hlExitOrder(m.asset, long, px, whole.sz || size, want, m.szDecimals) }])
        : hlOrderAction([hlExitOrder(m.asset, long, px, size, want, m.szDecimals)], "positionTpsl");
      statusesOf(await logged(s, a.acct.name, whole ? "hl-modify" : "hl-exit-order", t0.id, put, () => hlExchange(a.key, put)), 1);
      const rest = all.filter((o) => o.oid !== whole?.oid);
      if (rest.length) {
        const off = hlCancelAction(rest.map((o) => ({ asset: m.asset, oid: o.oid })));
        // The new one holds the position already: one that would not come off is merged on the next pass.
        await logged(s, a.acct.name, "hl-cancel", t0.id, off, () => hlExchange(a.key, off)).catch((err) => console.error("[one-exit]", err?.message ?? err));
      }
      return { price: px, replaced: all.length > 0, was: (whole ?? all[0])?.triggerPx ?? null };
    }
    // The stop or target moves the master only: partial stops and partial targets keep their own prices.
    const have = want === "sl" ? splitStops(book, m.coin, long, size).master : splitTakeProfits(book, m.coin, long, size).master;
    // Every master stop (or target) moves, each keeping its own size: none is left at the old price.
    const action = have.length
      ? hlModifyAction(have.map((o) => ({ oid: o.oid, order: hlExitOrder(m.asset, long, px, o.sz || size, want, m.szDecimals) })))
      : hlOrderAction([hlExitOrder(m.asset, long, px, size, want, m.szDecimals)], "positionTpsl");
    const res2 = await logged(s, a.acct.name, have.length ? "hl-modify" : "hl-exit-order", t0.id, action, () => hlExchange(a.key, action));
    const statuses: unknown[] = Array.isArray(res2?.data?.statuses) ? res2.data.statuses : [];
    if (statuses.length < Math.max(1, have.length)) throw httpError(502, "Hyperliquid answered without saying whether the order moved. Look at the venue.");
    const bad = statuses.map(hlStatusWord).find((w) => !w.ok);
    if (bad) throw httpError(400, `Hyperliquid refused: ${bad.text}`);
    return { price: px, replaced: have.length > 0, was: have[0]?.triggerPx ?? null };
  });
}

/**
 * Move the entry, the stop or the target, any of them at once. Waiting: one cancel and one new order, sized to
 * the same dollars at risk. Running: the stop first, then the target, each moved in place (or placed when there
 * was none). Every change is written to the terminal log.
 */
export async function moveFor(userId: number, tradeId: number, change: LevelChange) {
  const s = storageFor(userId);
  const t0 = await s.getTrade(tradeId);
  if (!t0 || !t0.account) throw httpError(404, "No such trade.");
  const kinds = (["stop", "target", "entry"] as const).filter((k) => change[k] != null);
  if (!kinds.length) throw httpError(400, "Nothing to move.");
  // Which market and side, so the page can make the same change on Ownit.
  const who = { coin: coinOf(t0), long: t0.direction === "long" };
  const logChanged = (kind: string, from: number | null, to: number) =>
    s
      .logTerminal({ at: new Date().toISOString(), account: t0.account!, action: "trade-changed", tradeId: t0.id, request: JSON.stringify({ coin: coinOf(t0), side: t0.direction, entry: t0.entryPrice, kind, from, to }), response: null, ok: true })
      .catch(() => {});
  if (t0.status === "pending") {
    const r = await moveWaiting(userId, tradeId, change);
    for (const k of kinds) await logChanged(k, r.was[k], r.now[k]!);
    // A set's stop and target are the set's: the other limits waiting with it move too (each its own entry).
    const setId = (t0 as any).setId as string | null;
    if (setId && change.entry == null) {
      const others = (await s.listTrades()).filter((t) => t.id !== t0.id && (t as any).setId === setId && t.status === "pending");
      const failed: string[] = [];
      for (const o of others) {
        try {
          const ro = await moveWaiting(userId, o.id, change);
          for (const k of kinds) await logChange(s, o, coinOf(o), k, ro.was[k], ro.now[k]!);
        } catch (err: any) {
          failed.push(`${o.entryPrice}: ${String(err?.message ?? err).slice(0, 120)}`);
        }
      }
      if (failed.length) throw httpError(400, `Moved on ${others.length - failed.length + 1} of ${others.length + 1} limits. Not moved: ${failed.join("; ")}`);
      return { ...r.out, ...who, set: others.length + 1 };
    }
    // The entry it had, so the page can find the same limit on Ownit.
    return { ...r.out, ...who, ...(change.entry != null ? { wasEntry: r.was.entry } : {}) };
  }
  if (t0.status !== "open") throw httpError(400, "That trade is not on.");
  if (change.entry != null) throw httpError(400, "A running trade's entry cannot be moved.");
  const out: Record<string, unknown> = {};
  for (const k of kinds as ("stop" | "target")[]) {
    const r = await moveRunning(userId, t0, k, change[k]!);
    await logChanged(k, r.was ?? (k === "stop" ? (t0.initialStop ?? null) : (t0.initialTarget ?? null)), r.price);
    out[k] = r.price;
    Object.assign(out, { price: r.price, replaced: r.replaced, was: r.was });
  }
  return { ...out, ...who };
}

export interface PlanIn {
  account: string;
  coin: string;
  long: boolean;
  entry: number;
  stop: number;
  target?: number | null;
  risk: number;
  leverage?: number;
}

/** Rest a plan on the book for this person: a limit with its stop and target. The caller holds the confirm. */
export async function sendPlanFor(userId: number, p: PlanIn, context?: EntryContext | null) {
  const s = storageFor(userId);
  const a = await arm(s, p.account);
  const m = await hlMarket(p.coin);
  const sized = sizeHlPlan({ asset: m.asset, szDecimals: m.szDecimals, long: p.long, entry: p.entry, stop: p.stop, target: p.target ?? null, risk: p.risk });
  if (p.risk > MAX_RISK) throw httpError(400, `Risk is over the $${MAX_RISK} cap.`);
  if (sized.problems.length) throw httpError(400, `Not sent: ${sized.problems.join("; ")}.`);
  const out = await lockedFor(userId, async () => {
    if (p.leverage) {
      const lev = hlLeverageAction(m.asset, !m.onlyIsolated, Math.min(p.leverage, m.maxLeverage));
      await logged(s, a.acct.name, "hl-leverage", null, lev, () => hlExchange(a.key, lev));
    }
    return placePlan(a, s, m, p.long, sized, null);
  });
  await readBackFor(userId);
  const all = await s.listTrades();
  // Resting, it is the waiting trade written for the order; filled at once, the position its order opened.
  const trade =
    all.find((t) => t.externalId === hlPendingKey(a.acct.name, out.oid)) ??
    (context ? all.find((t) => t.account === a.acct.name && t.status === "open" && parseTerminalRef(t.terminal)?.entryOrderId === out.oid) : undefined) ??
    null;
  if (trade && context) await stampContext(s, trade, context);
  return { ...out, coin: m.coin, ...sized, tradeId: trade?.id ?? null };
}

/** What the ticket knew when the order went out, kept on its trade; its failure is not the order's. */
async function stampContext(s: DatabaseStorage, t: TradeWithTags, c: EntryContext): Promise<void> {
  const patch = contextPatch(t as any, c);
  if (Object.keys(patch).length) await s.updateTrade(t.id, patch as any).catch((err) => console.error("[terminal-hl] context:", said(err)));
}

/** Limits sent together marked as one set, found by the trade each was written as or else by its order. */
export async function stampSet(userId: number, account: string, sent: { tradeId: number | null; oid: number }[]): Promise<string> {
  const s = storageFor(userId);
  const setId = `set:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  const all = sent.some((x) => x.tradeId == null) ? await s.listTrades() : [];
  for (const x of sent) {
    const id = x.tradeId ?? all.find((t) => t.externalId === hlPendingKey(account, x.oid))?.id ?? null;
    if (id != null) await s.updateTrade(id, { setId } as any);
  }
  return setId;
}

const statusesOf = (res2: any, want: number) => {
  const statuses: unknown[] = Array.isArray(res2?.data?.statuses) ? res2.data.statuses : [];
  if (statuses.length < want) throw httpError(502, "Hyperliquid answered without saying what it did. Look at the venue.");
  const bad = statuses.map(hlStatusWord).find((w) => !w.ok);
  if (bad) throw httpError(400, `Hyperliquid refused: ${bad.text}`);
  return statuses.map(hlStatusWord);
};
const logChange = (s: DatabaseStorage, t: { account: string | null; id: number; direction: string; entryPrice: number }, coin: string, kind: string, from: number | null, to: number) =>
  s.logTerminal({ at: new Date().toISOString(), account: t.account!, action: "trade-changed", tradeId: t.id, request: JSON.stringify({ coin, side: t.direction, entry: t.entryPrice, kind, from, to }), response: null, ok: true }).catch(() => {});

/** An open trade and the position Hyperliquid holds for it, armed: what closing and the exits start from. */
async function onVenueFor(userId: number, tradeId: number) {
  const s = storageFor(userId);
  const t = await s.getTrade(tradeId);
  if (!t || !t.account) throw httpError(404, "No such trade.");
  if (t.status !== "open") throw httpError(400, "That trade is not on.");
  const long = t.direction === "long";
  const a = await arm(s, t.account);
  const m = await hlMarket(coinOf(t));
  const dex = m.coin.includes(":") ? m.coin.slice(0, m.coin.indexOf(":")) : null;
  const pos = (await fetchClearinghouseState(a.wallet, dex)).find((p) => p.coin === m.coin);
  if (!pos || pos.szi === 0 || pos.szi > 0 !== long) throw httpError(400, `Hyperliquid holds no ${t.direction} ${m.coin} position.`);
  const mid = (await fetchAllMids(dex ?? undefined))[m.coin];
  // A share is of the position as it was opened, not of what is left: 25% and 25% leave half for the main target.
  const opened = positionLedger(t).initialQty;
  const size = Math.abs(pos.szi);
  return { s, t, a, m, long, size, base: Number.isFinite(opened) && opened > 0 ? Math.max(opened, size) : size, dex, mid: Number.isFinite(mid) ? mid : null };
}

/** Close a share of an open trade's position at market (100: all of it). `readBack`: read the venue after. */
export async function closeFor(userId: number, tradeId: number, pct: number, readBack = true) {
  const out = await lockedFor(userId, async () => {
    const v = await onVenueFor(userId, tradeId);
    if (v.mid == null) throw httpError(502, "Hyperliquid gave no price for it: nothing was sent.");
    const sz = pct >= 100 ? v.size : hlSize((v.size * pct) / 100, v.m.szDecimals);
    if (!(sz > 0)) throw httpError(400, "That is less than one step of size.");
    if (sz < v.size && sz * v.mid < HL_MIN_NOTIONAL) throw httpError(400, `That part is under the ${HL_MIN_NOTIONAL} dollar minimum.`);
    const action = hlOrderAction([hlCloseOrder(v.m.asset, v.long, sz, v.mid, v.m.szDecimals)], "na");
    const res2 = await logged(v.s, v.a.acct.name, "hl-close", v.t.id, action, () => hlExchange(v.a.key, action));
    const [w] = statusesOf(res2, 1);
    if (!/filled/.test(w.text)) throw httpError(400, `Hyperliquid did not fill it: ${w.text}.`);
    const px = Number(w.text.replace(/^filled at /, ""));
    await logChange(v.s, v.t, v.m.coin, `closed ${pct >= 100 ? 100 : Math.round(pct)}%`, null, Number.isFinite(px) ? px : v.mid);
    // Which market and side, so the page can take the same share off on Ownit.
    return { size: sz, price: Number.isFinite(px) ? px : null, coin: coinOf(v.t), long: v.long };
    });
  if (readBack) await readBackFor(userId);
  return out;
}

/**
 * The person cancels a waiting order. One that already filled is refused and left for the tracker's pass, which
 * opens the trade with its notes; marked cancelled, the position would come back as a new trade without them.
 * A paused order, and one the venue pulled unfilled, is only marked.
 */
export async function cancelFor(userId: number, tradeId: number): Promise<void> {
  const filled = await lockedFor(userId, async () => {
    const x = await waitingFor(userId, tradeId);
    const oid = oidOf(x.t);
    const pulled = await pull(x);
    if (!pulled && oid != null && !(x.t as any).pausedAt && (await orderStateFor(userId, x.a.acct.name, coinOf(x.t), oid)) !== "gone") return true;
    await x.s.updateTrade(x.t.id, { status: "cancelled", pausedAt: null } as any);
    return false;
  });
  await readBackFor(userId);
  if (filled) throw httpError(409, "Not cancelled: the order has already filled, you are in the trade.");
}

/**
 * A rule pulls a waiting order (server/terminal-rules.ts). "cancelled" when it was taken off the book (or was
 * paused, so only marked); "gone" when it was no longer resting: filled, or pulled at the venue, which the
 * tracker's pass then writes. A gone order's trade is left as the tracker finds it, never marked cancelled.
 */
export async function cancelForRule(userId: number, tradeId: number): Promise<"cancelled" | "gone"> {
  const out = await lockedFor(userId, async () => {
    const x = await waitingFor(userId, tradeId);
    const paused = !!(x.t as any).pausedAt;
    const pulled = await pull(x, "rule-cancel");
    if (!pulled && !paused) return "gone" as const;
    await x.s.updateTrade(x.t.id, { status: "cancelled", pausedAt: null } as any);
    return "cancelled" as const;
  });
  await readBackFor(userId);
  return out;
}

/**
 * Where an order stands at the venue, for a rule whose trade the journal no longer has (deleted once it filled and
 * closed between two passes) or has not written yet: still resting, filled (in part or whole), or gone without a
 * fill. Needs no key: the wallet's book and fills are public. Throws when the venue does not answer.
 */
export async function orderStateFor(userId: number, account: string, coin: string, oid: number, since?: number): Promise<"resting" | "filled" | "gone"> {
  const acct = (await storageFor(userId).listAccountSettings()).find((a) => a.name === account);
  if (!acct?.wallet) throw httpError(400, `${account} names no Hyperliquid wallet.`);
  const m = await hlMarket(coin);
  if ((await openOrdersFor(acct.wallet, m.coin)).some((o) => o.oid === oid)) return "resting";
  // From the rule's start when known: the latest-fills list stops at two thousand, and an older fill would read as none.
  const fills = since != null && Number.isFinite(since) ? await fetchUserFillsSince(acct.wallet, since) : await fetchUserFills(acct.wallet);
  return fills.some((f) => f.oid === oid) ? "filled" : "gone";
}

/**
 * A rule pulls an order the journal has not written yet, by the venue's order id. "gone" when it is not resting.
 */
export async function cancelOidFor(userId: number, account: string, coin: string, oid: number): Promise<"cancelled" | "gone"> {
  return lockedFor(userId, async () => {
    const s = storageFor(userId);
    const a = await arm(s, account);
    const m = await hlMarket(coin);
    if (!(await openOrdersFor(a.wallet, m.coin)).some((o) => o.oid === oid)) return "gone" as const;
    const action = hlCancelAction([{ asset: m.asset, oid }]);
    const res = await logged(s, a.acct.name, "rule-cancel", null, action, () => hlExchange(a.key, action));
    const word = hlStatusWord(res?.data?.statuses?.[0]);
    if (!word.ok) throw httpError(400, `Hyperliquid refused the cancel: ${word.text}`);
    return "cancelled" as const;
  });
}

/**
 * A pegged order moved in place (batchModify): its entry, and the stop and target resting with it, to new
 * prices, sized again to the same dollars at risk. A refusal throws and leaves the order as it was on the book;
 * the journal is only written once the venue said yes. The venue may give the moved order a new id: the trade
 * follows it.
 */
export async function repriceForRule(userId: number, tradeId: number, to: { entry: number; stop: number; target: number | null }, risk: number) {
  return lockedFor(userId, async () => {
    const x = await waitingFor(userId, tradeId);
    if ((x.t as any).pausedAt) throw httpError(400, "The order is paused.");
    const oid = oidOf(x.t);
    const parent = oid == null ? null : (await openOrdersFor(x.a.wallet, x.m.coin)).find((o) => o.oid === oid) ?? null;
    if (!parent) throw httpError(400, "The order is not resting on the book.");
    const long = x.t.direction === "long";
    const sized = sizeHlPlan({ asset: x.m.asset, szDecimals: x.m.szDecimals, long, entry: to.entry, stop: to.stop, target: to.target, risk: Math.min(risk, MAX_RISK) });
    if (sized.problems.length) throw httpError(400, `Not moved: ${sized.problems.join("; ")}.`);
    const wires = hlPlanOrders(x.m.asset, long, sized, x.m.szDecimals);
    const wireOf = (tpsl: "tp" | "sl") => wires.find((w) => "trigger" in w.t && w.t.trigger.tpsl === tpsl) ?? null;
    const modifies: { oid: number; order: HlOrderWire }[] = [{ oid: parent.oid, order: wires[0] }];
    for (const c of parent.children ?? []) {
      const type = c.orderType.toLowerCase();
      const w = type.includes("stop") ? wireOf("sl") : type.includes("take profit") ? wireOf("tp") : null;
      if (w) modifies.push({ oid: c.oid, order: w });
    }
    const action = hlModifyAction(modifies);
    const res = await logged(x.s, x.a.acct.name, "rule-reprice", x.t.id, action, () => hlExchange(x.a.key, action));
    const statuses: unknown[] = Array.isArray(res?.data?.statuses) ? res.data.statuses : [];
    if (statuses.length < modifies.length) throw httpError(502, "Hyperliquid answered without saying whether the order moved. Look at the venue.");
    const words = statuses.map(hlStatusWord);
    const bad = words.find((w) => !w.ok);
    if (bad) throw httpError(400, `Hyperliquid refused: ${bad.text}`);
    const newOid = words[0].oid ?? parent.oid;
    await x.s.updateTrade(x.t.id, {
      ...(newOid !== parent.oid ? { externalId: hlPendingKey(x.a.acct.name, newOid) } : {}),
      entryPrice: sized.entry,
      initialStop: sized.stop,
      // No target on the order: the journal keeps its own (a default one), as for any order without one.
      ...(sized.target != null ? { initialTarget: sized.target } : {}),
      size: sized.size,
      riskAmount: sized.loss,
    } as any);
    return { oid: newOid, ...sized };
  });
}

const planBody = z.object({
  account: z.string().min(1),
  coin: z.string().min(1).max(40),
  long: z.boolean(),
  entry: z.number().positive(),
  stop: z.number().positive(),
  target: z.number().positive().nullable().optional(),
  risk: z.number().positive(),
  leverage: z.number().min(1).max(100).optional(),
});
const tradeBody = z.object({ tradeId: z.number().int().positive(), confirm: z.literal(true) });

export function registerTerminalHlRoutes(app: Express): void {
  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, _next: NextFunction) =>
      fn(req, res).catch((err) => {
        const status = typeof err?.status === "number" ? err.status : err instanceof z.ZodError ? 400 : 502;
        if (status >= 500) console.error(`[terminal-hl] ${req.method} ${req.path}:`, said(err));
        res.status(status).json({ message: err instanceof z.ZodError ? "That request is not complete." : said(err) });
      });
  const locked = <T>(req: Request, fn: () => Promise<T>): Promise<T> => lockedFor(req.userId!, fn);
  const readBack = (req: Request) => readBackFor(req.userId!);

  /** The accounts that are a Hyperliquid wallet, and whether each can trade from here. */
  app.get(
    "/api/terminal/hl/status",
    wrap(async (req, res) => {
      const accounts = (await store(req).listAccountSettings())
        .filter((a) => a.wallet)
        .map((a) => {
          const key = a.hlAgentKey ? open(a.hlAgentKey) : null;
          return { name: a.name, wallet: `${a.wallet!.slice(0, 6)}…${a.wallet!.slice(-4)}`, canTrade: !!key, agent: key ? hlAddressOf(key) : null, sealedButUnreadable: !!a.hlAgentKey && !key };
        });
      res.json({ maxRisk: MAX_RISK, accounts });
    }),
  );

  /** Keep an API wallet's key for an account, once its wallet says it approved that address. Null clears it. */
  app.post(
    "/api/terminal/hl/key",
    wrap(async (req, res) => {
      const { account, key } = z.object({ account: z.string().min(1), key: z.string().nullable() }).parse(req.body);
      const s = store(req);
      const acct = (await s.listAccountSettings()).find((a) => a.name === account);
      if (!acct?.wallet) throw httpError(400, `${account} names no Hyperliquid wallet.`);
      if (key == null) {
        await setHlAgentKey(acct.id, null);
        await s.logTerminal({ at: new Date().toISOString(), account, action: "hl-key-cleared", tradeId: null, request: null, response: null, ok: true });
        return res.json({ canTrade: false });
      }
      const hex = key.trim().startsWith("0x") ? key.trim() : `0x${key.trim()}`;
      if (!/^0x[0-9a-fA-F]{64}$/.test(hex)) throw httpError(400, "An API wallet's private key is 64 hex characters.");
      if (hlAddressOf(hex).toLowerCase() === acct.wallet.toLowerCase()) throw httpError(400, "That is the main wallet's own key, which can withdraw. Make an API wallet in Hyperliquid (More, API) and save its key instead.");
      const verdict = await hlAgentApproved(acct.wallet, hex);
      if (!verdict.ok) throw httpError(400, `The wallet has not approved ${verdict.address} as an API wallet. Make one in Hyperliquid (More, API), approve it, and save the key it shows.`);
      await setHlAgentKey(acct.id, seal(hex));
      await s.logTerminal({ at: new Date().toISOString(), account, action: "hl-key-saved", tradeId: null, request: JSON.stringify({ agent: verdict.address }), response: null, ok: true });
      res.json({ canTrade: true, agent: verdict.address, validUntil: verdict.validUntil });
    }),
  );

  /** What a plan would send: the venue's rounding, the size the risk buys, and why it cannot go. Sends nothing. */
  app.post(
    "/api/terminal/hl/preview",
    wrap(async (req, res) => {
      const p = planBody.parse(req.body);
      const m = await hlMarket(p.coin);
      const sized = sizeHlPlan({ asset: m.asset, szDecimals: m.szDecimals, long: p.long, entry: p.entry, stop: p.stop, target: p.target ?? null, risk: p.risk });
      if (p.risk > MAX_RISK) sized.problems.push(`risk is over the $${MAX_RISK} cap`);
      res.json({ coin: m.coin, maxLeverage: m.maxLeverage, ...sized });
    }),
  );

  /** Rest the plan on the book: a limit with its stop and target. */
  app.post(
    "/api/terminal/hl/send",
    wrap(async (req, res) => {
      const { confirm: _c, context, ...p } = planBody.extend({ confirm: z.literal(true), context: z.unknown().optional() }).parse(req.body);
      res.json(await sendPlanFor(req.userId!, p, cleanEntryContext(context)));
    }),
  );

  /*
   * Entries spread across a zone (shared/ladder.ts): one total risk split over several limits, each with the same
   * stop and target. Preview sends nothing; send places them one after another and says how far it got.
   */
  const ladderBody = z.object({
    account: z.string().min(1),
    coin: z.string().min(1).max(40),
    long: z.boolean(),
    lo: z.number().positive(),
    hi: z.number().positive(),
    stop: z.number().positive(),
    target: z.number().positive().nullable().optional(),
    bits: z.number().int().min(1).max(LADDER_MAX_BITS),
    mode: z.enum(["equal", "skewed"]),
    risk: z.number().positive(),
    first: z.number().min(0).max(LADDER_MAX_FIRST).nullable().optional(),
    ratio: z.number().min(1).max(LADDER_MAX_RATIO).nullable().optional(),
  });
  const ladderPlan = async (p: z.infer<typeof ladderBody>) => {
    const m = await hlMarket(p.coin);
    const lad = ladder(p);
    const bits = lad.bits.map((b) => sizeHlPlan({ asset: m.asset, szDecimals: m.szDecimals, long: p.long, entry: b.entry, stop: p.stop, target: p.target ?? null, risk: b.risk }));
    const problems = [...lad.problems, ...Array.from(new Set(bits.flatMap((b) => b.problems)))];
    if (p.risk > MAX_RISK) problems.push(`risk is over the $${MAX_RISK} cap`);
    const units = bits.reduce((a, b) => a + b.size, 0);
    return {
      m,
      bits,
      problems,
      loss: bits.reduce((a, b) => a + b.loss, 0),
      gain: p.target == null ? null : bits.reduce((a, b) => a + (b.gain ?? 0), 0),
      avg: units > 0 ? bits.reduce((a, b) => a + b.entry * b.size, 0) / units : null,
    };
  };
  app.post(
    "/api/terminal/hl/ladder-preview",
    wrap(async (req, res) => {
      const { m, ...out } = await ladderPlan(ladderBody.parse(req.body));
      res.json({ coin: m.coin, ...out });
    }),
  );
  app.post(
    "/api/terminal/hl/ladder-send",
    wrap(async (req, res) => {
      const { confirm: _c, stream, origin, ...p } = ladderBody.extend({ origin: z.unknown().optional(), confirm: z.literal(true), stream: z.boolean().optional() }).parse(req.body);
      const plan = await ladderPlan(p);
      if (plan.problems.length) throw httpError(400, `Not sent: ${plan.problems.join("; ")}.`);
      // Asked to: a line per order placed ("3 of 15"), then the answer, so the page can show it going.
      const tell = (x: object) => {
        if (!stream) return;
        res.write(`${JSON.stringify(x)}\n`);
        (res as any).flush?.();
      };
      if (stream) res.status(200).type("application/x-ndjson");
      tell({ placed: 0, of: plan.bits.length });
      const linked = async (): Promise<boolean> => {
        const o = originSchema.safeParse(origin).data;
        if (!o || !confirmed.length || o.side !== (p.long ? "long" : "short") || !sameMarket(o.instrument, p.coin)) return false;
        const saved = saveVenueReceipt(req.userId!, o, { kind: "hl", account: p.account, coin: p.coin, orders: confirmed, total: plan.bits.length }).catch(() => false);
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<boolean>((done) => { timer = setTimeout(() => done(false), LINK_MS); });
        return (await Promise.race([saved, late]).finally(() => clearTimeout(timer))) && confirmed.length === sent.length;
      };
      const sent: { entry: number; size: number; tradeId: number | null; oid: number }[] = [];
      const confirmed: {oid: number; tradeId: number | null}[] = [];
      let failed: string | null = null;
      for (const b of plan.bits) {
        try {
          const r = await sendPlanFor(req.userId!, { account: p.account, coin: p.coin, long: p.long, entry: b.entry, stop: p.stop, target: p.target ?? null, risk: b.loss });
          if (!r.recovered) confirmed.push({ oid: r.oid, tradeId: r.tradeId });
          sent.push({ entry: r.entry, size: r.size, tradeId: r.tradeId, oid: r.oid });
          tell({ placed: sent.length, of: plan.bits.length });
        } catch (err: any) {
          // The ones placed stay placed, as one trade; the rest are not sent.
          failed = String(err?.message ?? err).slice(0, 300);
          break;
        }
      }
      // Placed together, they are one trade: waiting, they are listed as one, and filled they build one position.
      if (sent.length > 1) await stampSet(req.userId!, p.account, sent).catch((err) => console.error("[ladder-set]", err?.message ?? err));
      // Only once all is sent: which call it was for. Whatever is wrong with that never refuses, repeats or holds up an order.
      const linkWarning = origin != null && sent.length > 0 && !(await linked());
      const out = { sent: sent.map(({ oid: _o, ...x }) => x), of: plan.bits.length, failed, ...(linkWarning && {linkWarning}) };
      if (stream) {
        tell({ done: true, ...out });
        res.end();
      } else res.json(out);
    }),
  );

  const waiting = (req: Request, tradeId: number) => waitingFor(req.userId!, tradeId);

  /** Cancel a waiting trade's order for good. A paused one has nothing on the book and is only marked. */
  app.post(
    "/api/terminal/hl/cancel",
    wrap(async (req, res) => {
      const { tradeId } = tradeBody.parse(req.body);
      await cancelFor(req.userId!, tradeId);
      res.json({ ok: true });
    }),
  );

  /** Pause: the order comes off the book, the trade stays waiting. Refused when the order is no longer there. */
  app.post(
    "/api/terminal/hl/pause",
    wrap(async (req, res) => {
      const { tradeId } = tradeBody.parse(req.body);
      await pauseFor(req.userId!, tradeId);
      await readBack(req);
      res.json({ ok: true, paused: true });
    }),
  );

  /** Put a paused trade's order back, same prices, sized to the same dollars at risk. */
  app.post(
    "/api/terminal/hl/resume",
    wrap(async (req, res) => {
      const { tradeId } = tradeBody.parse(req.body);
      const out = await resumeFor(req.userId!, tradeId);
      await readBack(req);
      res.json({ ok: true, ...out });
    }),
  );

  /**
   * Move the entry, the stop or the target: `levels` with any of the three at once, or one `kind` and `price`.
   * See moveFor.
   */
  const level = z.number().positive();
  app.post(
    "/api/terminal/hl/move",
    wrap(async (req, res) => {
      const body = tradeBody
        .extend({ kind: z.enum(["entry", "stop", "target"]).optional(), price: level.optional(), levels: z.object({ entry: level.optional(), stop: level.optional(), target: level.optional() }).optional() })
        .parse(req.body);
      const change: LevelChange = { ...(body.levels ?? {}), ...(body.kind && body.price != null ? { [body.kind]: body.price } : {}) };
      try {
        res.json({ ok: true, ...(await moveFor(req.userId!, body.tradeId, change)) });
      } finally {
        await readBack(req);
      }
    }),
  );

  /** An open trade's position on the venue, its book and the mid: what a partial close or a partial TP works from. */
  const onVenue = (req: Request, tradeId: number) => onVenueFor(req.userId!, tradeId);
  const pctBody = z.number().positive().max(100);
  /**
   * A partial's size: its share of the position as opened. The other partials of its kind (all but the one being
   * changed) and this one must leave something for the main order, which takes the rest.
   */
  const partSize = (v: { size: number; base: number; m: { szDecimals: number } }, pct: number, others: HlOpenOrder[], oid: number | undefined, what: string) => {
    const sz = hlSize((v.base * pct) / 100, v.m.szDecimals);
    if (!(sz > 0)) throw httpError(400, "That is less than one step of size.");
    const rest = v.size - others.filter((o) => o.oid !== oid).reduce((a, o) => a + o.sz, 0) - sz;
    if (rest <= v.size * 1e-6) throw httpError(400, `With the other ${what} that is the whole position: move the main one instead.`);
    return sz;
  };
  /** A set keeps one stop and one target (server/stop-guard.ts merges whatever else is on the book), so a partial would be pulled or grow to the whole position. */
  const refuseOnSet = (t: TradeWithTags) => {
    if ((t as any).setId) throw httpError(400, "A ladder keeps one stop and one target for the whole position, so a partial can't rest on it. Close part of it at market instead.");
  };
  /** The take-profits of the open position on a coin: the master (takes the rest) and each partial, with its share of the size now. */
  app.get(
    "/api/terminal/hl/exits",
    wrap(async (req, res) => {
      const { account, coin } = z.object({ account: z.string().min(1), coin: z.string().min(1) }).parse(req.query);
      const acct = (await store(req).listAccountSettings()).find((x) => x.name === account);
      if (!acct?.wallet) throw httpError(404, `No Hyperliquid wallet called ${account}.`);
      const m = await hlMarket(coin);
      const dex = m.coin.includes(":") ? m.coin.slice(0, m.coin.indexOf(":")) : null;
      const pos = (await fetchClearinghouseState(acct.wallet, dex)).find((p) => p.coin === m.coin);
      if (!pos || pos.szi === 0) return res.json({ size: 0, master: null, partials: [] });
      const long = pos.szi > 0;
      const size = Math.abs(pos.szi);
      const book = await shownOpenOrders(acct.wallet, dex);
      const { master, partials } = splitTakeProfits(book, m.coin, long, size);
      const part = (o: HlOpenOrder) => ({ oid: o.oid, price: o.triggerPx, size: o.sz, pct: Math.round((o.sz / size) * 1000) / 10 });
      res.json({
        long,
        size,
        master: master[0]?.triggerPx ?? null,
        partials: partials.map(part),
        stops: splitStops(book, m.coin, long, size).partials.map(part),
      });
    }),
  );

  /** Part of the position (or all of it) closed now, at market. */
  app.post(
    "/api/terminal/hl/close",
    wrap(async (req, res) => {
      const { tradeId, pct } = tradeBody.extend({ pct: pctBody }).parse(req.body);
      const out = await closeFor(req.userId!, tradeId, pct, false);
      await readBack(req);
      res.json({ ok: true, ...out });
    }),
  );

  /** A partial take-profit: a share of the size now at a price. With an id, that partial changed (price, share or both). */
  app.post(
    "/api/terminal/hl/tp",
    wrap(async (req, res) => {
      const { tradeId, price, pct, oid } = tradeBody.extend({ price: z.number().positive(), pct: z.number().positive().max(99), oid: z.number().int().positive().optional() }).parse(req.body);
      const out = await locked(req, async () => {
        const v = await onVenue(req, tradeId);
        refuseOnSet(v.t);
        const px = hlPrice(price, v.m.szDecimals);
        if (v.mid != null && (v.long ? px <= v.mid : px >= v.mid)) throw httpError(400, "Price is already past that: close at market instead.");
        const book = await openOrdersFor(v.a.wallet, v.m.coin);
        const sz = partSize(v, pct, splitTakeProfits(book, v.m.coin, v.long, v.size).partials, oid, "take-profits");
        if (sz * px < HL_MIN_NOTIONAL) throw httpError(400, `That part is under the ${HL_MIN_NOTIONAL} dollar minimum.`);
        const order = hlExitOrder(v.m.asset, v.long, px, sz, "tp", v.m.szDecimals);
        let was: number | null = null;
        let action: unknown;
        if (oid != null) {
          const it = splitTakeProfits(book, v.m.coin, v.long, v.size).partials.find((o) => o.oid === oid);
          if (!it) throw httpError(404, "That take-profit is no longer on the book.");
          was = it.triggerPx;
          action = hlModifyAction([{ oid, order }]);
        } else action = hlOrderAction([order], "na");
        const res2 = await logged(v.s, v.a.acct.name, oid != null ? "hl-modify" : "hl-exit-order", v.t.id, action, () => hlExchange(v.a.key, action as any));
        statusesOf(res2, 1);
        await logChange(v.s, v.t, v.m.coin, `tp ${Math.round(pct)}%`, was, px);
        return { price: px, size: sz, coin: coinOf(v.t), long: v.long };
      });
      await readBack(req);
      res.json({ ok: true, ...out });
    }),
  );

  /** A partial stop: a share of the size closed if price comes back to this price, the rest kept on the main stop (half secured, half trailing). With an id, that one moved. */
  app.post(
    "/api/terminal/hl/sl",
    wrap(async (req, res) => {
      const { tradeId, price, pct, oid } = tradeBody.extend({ price: z.number().positive(), pct: z.number().positive().max(99), oid: z.number().int().positive().optional() }).parse(req.body);
      const out = await locked(req, async () => {
        const v = await onVenue(req, tradeId);
        refuseOnSet(v.t);
        const px = hlPrice(price, v.m.szDecimals);
        if (v.mid != null && (v.long ? px >= v.mid : px <= v.mid)) throw httpError(400, `Price ${v.mid} is already through ${px}: close that part at market instead.`);
        const book = await openOrdersFor(v.a.wallet, v.m.coin);
        const sz = partSize(v, pct, splitStops(book, v.m.coin, v.long, v.size).partials, oid, "stops");
        if (sz * px < HL_MIN_NOTIONAL) throw httpError(400, `That part is under the ${HL_MIN_NOTIONAL} dollar minimum.`);
        const order = hlExitOrder(v.m.asset, v.long, px, sz, "sl", v.m.szDecimals);
        let was: number | null = null;
        let action: unknown;
        if (oid != null) {
          const it = splitStops(book, v.m.coin, v.long, v.size).partials.find((o) => o.oid === oid);
          if (!it) throw httpError(404, "That stop is no longer on the book.");
          was = it.triggerPx;
          action = hlModifyAction([{ oid, order }]);
        } else action = hlOrderAction([order], "na");
        const res2 = await logged(v.s, v.a.acct.name, oid != null ? "hl-modify" : "hl-exit-order", v.t.id, action, () => hlExchange(v.a.key, action as any));
        statusesOf(res2, 1);
        await logChange(v.s, v.t, v.m.coin, `sl ${Math.round(pct)}%`, was, px);
        return { price: px, size: sz };
      });
      await readBack(req);
      res.json({ ok: true, ...out });
    }),
  );

  /** A partial stop taken off; the main stop stays. */
  app.post(
    "/api/terminal/hl/sl-cancel",
    wrap(async (req, res) => {
      const { tradeId, oid } = tradeBody.extend({ oid: z.number().int().positive() }).parse(req.body);
      await locked(req, async () => {
        const v = await onVenue(req, tradeId);
        const it = splitStops(await openOrdersFor(v.a.wallet, v.m.coin), v.m.coin, v.long, v.size).partials.find((o) => o.oid === oid);
        if (!it) throw httpError(404, "That stop is no longer on the book.");
        const action = hlCancelAction([{ asset: v.m.asset, oid }]);
        const res2 = await logged(v.s, v.a.acct.name, "hl-cancel", v.t.id, action, () => hlExchange(v.a.key, action));
        statusesOf(res2, 1);
        await logChange(v.s, v.t, v.m.coin, `sl ${Math.round((it.sz / v.size) * 100)}% removed`, it.triggerPx, it.triggerPx ?? 0);
      });
      await readBack(req);
      res.json({ ok: true });
    }),
  );

  /** A partial take-profit taken off; the master and the rest stay. */
  app.post(
    "/api/terminal/hl/tp-cancel",
    wrap(async (req, res) => {
      const { tradeId, oid } = tradeBody.extend({ oid: z.number().int().positive() }).parse(req.body);
      await locked(req, async () => {
        const v = await onVenue(req, tradeId);
        const it = splitTakeProfits(await openOrdersFor(v.a.wallet, v.m.coin), v.m.coin, v.long, v.size).partials.find((o) => o.oid === oid);
        if (!it) throw httpError(404, "That take-profit is no longer on the book.");
        const action = hlCancelAction([{ asset: v.m.asset, oid }]);
        const res2 = await logged(v.s, v.a.acct.name, "hl-cancel", v.t.id, action, () => hlExchange(v.a.key, action));
        statusesOf(res2, 1);
        await logChange(v.s, v.t, v.m.coin, `tp ${Math.round((it.sz / v.size) * 100)}% removed`, it.triggerPx, it.triggerPx ?? 0);
      });
      await readBack(req);
      res.json({ ok: true });
    }),
  );

}
