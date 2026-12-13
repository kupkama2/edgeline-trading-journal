/**
 * Terminal rules on the server: a watcher beside the price alerts, and the routes that arm and stop rules.
 *
 * What each rule does, and every decision on it, is in shared/terminal-rules.ts; this file reads prices, bars and
 * the journal, asks those functions, and acts through server/terminal-hl.ts (the one place orders leave), which
 * logs every venue call. Each firing is also logged here ("rule-fired", "rule-stopped") in the terminal log.
 *
 * SAFETY. Nothing here places an order on its own: a pegged order is placed once, from the owner's confirm on
 * the create route, and only re-priced after that. Every route that arms a rule needs `confirm: true`. A
 * re-price the venue refuses leaves the order where it was, stops the peg, and says so on Telegram.
 *
 * ASLEEP. The watcher runs only while the server is up: on Render's free plan it sleeps after about 15 minutes
 * without a visit, and a rule then does nothing until the next visit wakes it. A Fib's bars are read back from
 * where it left off (up to a day), so following and alerts catch up; a cancel or a re-price acts on price now.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { and, desc, eq, gte, or } from "drizzle-orm";
import { z } from "zod";
import { terminalRules, type TerminalRuleRow } from "@shared/schema";
import {
  cancelDue,
  cancelText,
  fibAlertText,
  fibAt,
  newFibState,
  pegDecision,
  pegPrices,
  pegRefusedText,
  ruleLine,
  stepFib,
  vwapBar,
  vwapOf,
  vwapStart,
  type CancelIfParams,
  type FibAlertParams,
  type FibParams,
  type FibState,
  type PegSource,
  type PeggedParams,
  type PeggedState,
  type RuleKind,
  type RuleRow,
  type RuleStatus,
} from "@shared/terminal-rules";
import { alertSide } from "@shared/telegram-text";
import { hlPendingKey } from "@shared/hyperliquid";
import { db, storageFor } from "./storage";
import { fetchAllMids, readHlCandles } from "./hyperliquid";
import { tellOwner, telegramOn } from "./telegram";
import { hlMarket } from "./hl-trade";
import { cancelForRule, repriceForRule, sendPlanFor } from "./terminal-hl";

const said = (err: any) => String(err?.message ?? err).slice(0, 400);
const iso = (t = Date.now()) => new Date(t).toISOString();
const dexOf = (coin: string) => (coin.includes(":") ? coin.slice(0, coin.indexOf(":")) : "");

export type Rule = RuleRow & { userId: number; tradeId: number | null; endedAt: string | null };
export function asRule(r: TerminalRuleRow): Rule {
  const json = (s: string) => {
    try {
      return JSON.parse(s);
    } catch {
      return {};
    }
  };
  return { ...r, kind: r.kind as RuleKind, status: r.status as RuleStatus, params: json(r.params), state: json(r.state) };
}

async function setRule(id: number, patch: Partial<{ state: unknown; status: RuleStatus; note: string | null; firedAt: string; endedAt: string; params: unknown }>) {
  const out: Record<string, unknown> = { ...patch };
  if (patch.state !== undefined) out.state = JSON.stringify(patch.state);
  if (patch.params !== undefined) out.params = JSON.stringify(patch.params);
  if ((patch.status === "done" || patch.status === "stopped") && !patch.endedAt) out.endedAt = iso();
  await db.update(terminalRules).set(out).where(eq(terminalRules.id, id));
}

/** A firing in the terminal log, beside the venue calls it led to. */
async function logRule(r: Rule, action: "rule-fired" | "rule-stopped" | "rule-armed" | "rule-ended", response: string, ok = true) {
  await storageFor(r.userId)
    .logTerminal({ at: iso(), account: (r.params as any)?.account ?? "rules", action, tradeId: r.tradeId, request: JSON.stringify({ rule: r.id, kind: r.kind, coin: r.coin, line: ruleLine(r) }), response: response.slice(0, 4000), ok })
    .catch((err) => console.error("[rules] log:", said(err)));
}

/* --------------------------------- reading prices --------------------------------- */

const DAY = 86_400_000;
const BAR = 60_000;

/** The one-minute bars of a market after `after`, at most a day back. */
async function barsAfter(coin: string, after: number, now: number) {
  const from = Math.max(after + 1, now - DAY);
  const read = await readHlCandles(coin, "1m" as any, from, now, 1500);
  return read.candles.map((k) => ({ t: k.t, h: k.h, l: k.l }));
}

const vwaps = new Map<string, { at: number; v: number | null }>();
/** A VWAP now, as the chart draws it; read again at most once a minute per market and kind. */
async function vwapNow(coin: string, s: Extract<PegSource, { vwap: string }>, now: number): Promise<number | null> {
  const from = vwapStart(s.vwap, now, "from" in s ? s.from : undefined);
  const key = `${coin}|${s.vwap}|${from}`;
  const had = vwaps.get(key);
  if (had && now - had.at < 60_000) return had.v;
  const bar = vwapBar(from, now);
  const read = await readHlCandles(coin, bar.interval as any, from, now, 1100);
  const v = vwapOf(read.candles.map((k: any) => ({ t: k.t, h: k.h, l: k.l, c: k.c, v: k.v })), from);
  vwaps.set(key, { at: now, v });
  return v;
}

/* ------------------------------------ the watch ------------------------------------ */

let ticking = false;
let noneLive = false;
/** Something was armed or changed: the next tick reads the table again. */
export const rulesChanged = () => {
  noneLive = false;
};

export async function checkRules(now = Date.now()): Promise<void> {
  if (ticking || noneLive) return;
  ticking = true;
  try {
    const rules = (await db.select().from(terminalRules).where(eq(terminalRules.status, "live"))).map(asRule);
    if (!rules.length) {
      noneLive = true;
      return;
    }
    const mids: Record<string, number> = {};
    for (const dex of Array.from(new Set(rules.map((r) => dexOf(r.coin))))) Object.assign(mids, await fetchAllMids(dex || undefined).catch(() => ({})));
    const mid = (coin: string): number | null => (Number.isFinite(mids[coin]) ? mids[coin] : null);

    const fibs = new Map<number, FibState>();
    for (const f of rules.filter((r) => r.kind === "fib")) {
      const state = await stepOneFib(f, rules, mid(f.coin), now).catch((err) => {
        console.error(`[rules] fib ${f.id}:`, said(err));
        return f.state as FibState;
      });
      fibs.set(f.id, state);
    }
    for (const r of rules.filter((x) => x.kind === "cancel_if")) await checkCancel(r, mid(r.coin), now).catch((err) => console.error(`[rules] cancel ${r.id}:`, said(err)));
    for (const r of rules.filter((x) => x.kind === "pegged_order")) await checkPeg(r, fibs, mid(r.coin), now).catch((err) => console.error(`[rules] peg ${r.id}:`, said(err)));
  } catch (err: any) {
    console.error("[rules]", said(err));
  } finally {
    ticking = false;
  }
}

/** A Fib over the bars since its last pass: it follows, its alerts fire, and what changed is kept. */
async function stepOneFib(f: Rule, rules: Rule[], mid: number | null, now: number): Promise<FibState> {
  const p = f.params as FibParams;
  const s = f.state as FibState;
  const alerts = rules.filter((r) => r.kind === "fib_alert" && (r.params as FibAlertParams).fibId === f.id);
  const pegged = rules.some((r) => r.kind === "pegged_order" && "fib" in (r.params as PeggedParams).source && (r.params as any).source.fib.fibId === f.id);
  // Neither following nor watched: nothing to read.
  if (!(s.following && p.follow) && !alerts.length && !pegged) return s;
  const bars: { t: number; h: number; l: number }[] = await barsAfter(f.coin, s.through, now).catch(() => []);
  if (mid != null) bars.push({ t: now, h: mid, l: mid });
  const out = stepFib(
    s,
    p,
    alerts.map((a) => ({ id: a.id, from: (a.params as FibAlertParams).from, to: (a.params as FibAlertParams).to })),
    bars,
    now,
  );
  if (JSON.stringify(out.state) !== JSON.stringify(s)) await setRule(f.id, { state: out.state });
  for (const e of out.events) {
    if (e.kind === "retraced") await logRule(f, "rule-fired", `retraced to ${(f.params as FibParams).until} at ${e.price}; no longer following`);
    if (e.kind !== "alert") continue;
    const a = alerts.find((x) => x.id === e.id)!;
    await setRule(a.id, { status: "done", firedAt: iso(), note: `at ${e.price}`, state: { price: e.price, at: e.at } });
    await logRule(a, "rule-fired", `into the fib at ${e.price}`);
    await tellOwner(a.userId, fibAlertText(a.coin, a.params as FibAlertParams, e.price, e.at, mid, now));
  }
  return out.state;
}

async function checkCancel(r: Rule, mid: number | null, now: number) {
  const p = r.params as CancelIfParams;
  const t = await storageFor(r.userId).getTrade(p.tradeId);
  if (!t || t.status !== "pending") {
    await setRule(r.id, { status: "done", note: t?.status === "open" ? "filled first" : "no longer waiting" });
    await logRule(r, "rule-ended", t?.status === "open" ? "the order filled before the condition" : "the order is no longer waiting");
    return;
  }
  const why = cancelDue(p, mid, now);
  if (!why) return;
  try {
    const out = await cancelForRule(r.userId, p.tradeId);
    await setRule(r.id, { status: "done", firedAt: iso(), note: out === "cancelled" ? why : `${why}; the order was not on the book` });
    await logRule(r, "rule-fired", `${why}: ${out}`);
    await tellOwner(r.userId, out === "cancelled" ? cancelText(r.coin, t, why) : `${cancelText(r.coin, t, why).replace("cancelled before the fill", "to cancel")}\nThe order was not on the book: it may have filled. Look at the venue.`);
  } catch (err) {
    // A refused or unanswered cancel is tried again on the next ticks; the third time it is given up and told.
    const tries = Number(r.state?.tries ?? 0) + 1;
    await logRule(r, tries >= 3 ? "rule-stopped" : "rule-fired", `${why}: cancel failed (${tries}): ${said(err)}`, false);
    if (tries < 3) return setRule(r.id, { state: { ...r.state, tries } });
    await setRule(r.id, { status: "stopped", note: `cancel failed: ${said(err).slice(0, 200)}`, state: { ...r.state, tries } });
    await tellOwner(r.userId, `${cancelText(r.coin, t, why).replace("cancelled before the fill", "NOT cancelled")}\n${said(err).slice(0, 300)}\nLook at the venue.`);
  }
}

async function checkPeg(r: Rule, fibs: Map<number, FibState>, mid: number | null, now: number) {
  const p = r.params as PeggedParams;
  const st = r.state as PeggedState & { oid?: number };
  const s = storageFor(r.userId);
  // The order went out before the tracker had written its trade: found by its order id.
  let tradeId = st.tradeId;
  if (tradeId == null && st.oid != null) {
    tradeId = (await s.listTrades()).find((t) => t.externalId === hlPendingKey(p.account, st.oid!))?.id ?? null;
    if (tradeId != null) await db.update(terminalRules).set({ tradeId }).where(eq(terminalRules.id, r.id));
  }
  if (tradeId == null) return;
  const t = await s.getTrade(tradeId);
  if (!t || t.status !== "pending") {
    const why = t?.status === "open" ? "filled" : "no longer waiting";
    await setRule(r.id, { status: "done", note: why, state: { ...st, tradeId } });
    await logRule(r, "rule-ended", why);
    return;
  }
  const hold = async (why: string) => {
    if (st.held !== why) await setRule(r.id, { state: { ...st, tradeId, held: why } });
  };
  if ((t as any).pausedAt) return hold("paused");
  let level: number | null = null;
  let fib: FibState | null = null;
  if ("fib" in p.source) {
    fib = fibs.get(p.source.fib.fibId) ?? null;
    if (!fib) return hold("its fib is gone");
    level = fibAt(fib, p.source.fib.coeff);
  } else level = await vwapNow(r.coin, p.source, now);
  if (level == null) return hold("no level");
  const want = pegPrices(p, level, fib);
  if (!want) return hold("stop on the wrong side");
  const m = await hlMarket(r.coin);
  // What this rule last put on the venue; the journal's copy can carry a target the order does not have (the default one).
  const cur = { entry: st.entry ?? t.entryPrice, stop: st.stop ?? t.initialStop ?? want.stop, target: st.target ?? null };
  const d = pegDecision({ long: p.long, want, cur, mid, movedAt: st.movedAt, now, szDecimals: m.szDecimals });
  if (!d.move) return hold(d.why);
  try {
    const out = await repriceForRule(r.userId, tradeId, d.to, p.risk);
    await setRule(r.id, { state: { ...st, tradeId, entry: out.entry, stop: out.stop, target: out.target, size: out.size, movedAt: now, held: null } });
  } catch (err) {
    await setRule(r.id, { status: "stopped", note: `re-price refused: ${said(err).slice(0, 200)}`, state: { ...st, tradeId } });
    await logRule(r, "rule-stopped", `re-price to ${d.to.entry} refused: ${said(err)}`, false);
    await tellOwner(r.userId, pegRefusedText(r.coin, p.long, d.to.entry, said(err)));
  }
}

export function startRuleWatch(everyMs = 15_000): void {
  setInterval(() => void checkRules(), everyMs).unref();
}

/* ------------------------------------ the routes ------------------------------------ */

const httpError = (status: number, message: string): Error & { status: number } => Object.assign(new Error(message), { status });
const coinSchema = z.string().regex(/^[A-Za-z0-9:_-]{1,40}$/);
const pt = z.object({ t: z.number().finite(), p: z.number().positive() });
const coeff = z.number().min(-2).max(3);
const fibIn = z.object({
  kind: z.literal("fib"),
  coin: coinSchema,
  drawingId: z.string().max(80).nullable().optional(),
  a: pt,
  b: pt,
  follow: z.boolean().default(false),
  until: coeff.default(0.618),
  alerts: z.array(z.object({ from: coeff, to: coeff, text: z.string().max(300).default("") })).max(8).default([]),
});
const alertIn = z.object({ kind: z.literal("fib_alert"), fibId: z.number().int().positive(), from: coeff, to: coeff, text: z.string().max(300).default("") });
const cancelIn = z.object({
  kind: z.literal("cancel_if"),
  tradeId: z.number().int().positive(),
  price: z.number().positive().nullable().optional(),
  last: z.number().positive().nullable().optional(),
  at: z.string().datetime().nullable().optional(),
});
const sourceIn = z.union([
  z.object({ fib: z.object({ fibId: z.number().int().positive(), coeff }) }),
  z.object({ vwap: z.enum(["day", "week", "month"]) }),
  z.object({ vwap: z.literal("anchored"), from: z.number().finite() }),
]);
const pegIn = z.object({
  kind: z.literal("pegged_order"),
  account: z.string().min(1),
  coin: coinSchema,
  long: z.boolean(),
  risk: z.number().positive(),
  source: sourceIn,
  stopOff: z.number().positive().nullable().optional(),
  targetOff: z.number().positive().nullable().optional(),
  stopCoeff: coeff.nullable().optional(),
  targetCoeff: coeff.nullable().optional(),
  leverage: z.number().min(1).max(100).optional(),
});
const createIn = z.discriminatedUnion("kind", [fibIn, alertIn, cancelIn, pegIn]).and(z.object({ confirm: z.literal(true) }));

async function insertRule(userId: number, r: { kind: RuleKind; coin: string; tradeId?: number | null; params: unknown; state?: unknown }): Promise<Rule> {
  const at = iso();
  const [row] = await db
    .insert(terminalRules)
    .values({ userId, kind: r.kind, coin: r.coin, tradeId: r.tradeId ?? null, params: JSON.stringify(r.params), state: JSON.stringify(r.state ?? {}), status: "live", createdAt: at, armedAt: at })
    .returning();
  rulesChanged();
  const rule = asRule(row);
  await logRule(rule, "rule-armed", "armed");
  return rule;
}

/** One person's rule, or a 404. */
async function ownRule(userId: number, id: number): Promise<Rule> {
  const [row] = await db.select().from(terminalRules).where(and(eq(terminalRules.id, id), eq(terminalRules.userId, userId)));
  if (!row) throw httpError(404, "No such rule.");
  return asRule(row);
}

/** What the list shows: live rules and those that ended in the last two days, each with its line. */
export async function listRules(userId: number): Promise<(Rule & { line: string })[]> {
  const since = iso(Date.now() - 2 * DAY);
  const rows = (
    await db
      .select()
      .from(terminalRules)
      .where(and(eq(terminalRules.userId, userId), or(eq(terminalRules.status, "live"), gte(terminalRules.endedAt, since))))
      .orderBy(desc(terminalRules.id))
  ).map(asRule);
  const fibOf = (id: number) => (rows.find((x) => x.id === id && x.kind === "fib")?.state as FibState) ?? null;
  return rows.map((r) => ({ ...r, line: ruleLine(r, fibOf) }));
}

/** Arm a rule. A pegged order is placed here, once, from the confirm that armed it. */
export async function createRule(userId: number, body: unknown): Promise<Rule> {
  const c = createIn.parse(body);
  if (c.kind === "fib") {
    if (c.a.p === c.b.p) throw httpError(400, "A fib needs two different prices.");
    // One server copy per drawing: arming it again sets it afresh.
    if (c.drawingId) {
      const live = (await db.select().from(terminalRules).where(and(eq(terminalRules.userId, userId), eq(terminalRules.kind, "fib"), eq(terminalRules.status, "live")))).map(asRule);
      const existing = live.find((r) => r.params?.drawingId === c.drawingId) ?? null;
      if (existing) {
        const fib = await patchFib(userId, existing.id, { a: c.a, b: c.b, follow: c.follow, until: c.until });
        for (const al of c.alerts) await insertRule(userId, { kind: "fib_alert", coin: existing.coin, params: { fibId: existing.id, from: al.from, to: al.to, text: al.text.trim() } satisfies FibAlertParams });
        return fib;
      }
    }
    const params: FibParams = { drawingId: c.drawingId ?? null, follow: c.follow, until: c.until };
    const fib = await insertRule(userId, { kind: "fib", coin: c.coin, params, state: newFibState(c.a, c.b, c.follow, Date.now()) });
    for (const al of c.alerts) await insertRule(userId, { kind: "fib_alert", coin: c.coin, params: { fibId: fib.id, from: al.from, to: al.to, text: al.text.trim() } satisfies FibAlertParams });
    return fib;
  }
  if (c.kind === "fib_alert") {
    const fib = await ownRule(userId, c.fibId);
    if (fib.kind !== "fib" || fib.status !== "live") throw httpError(400, "That fib is not watched.");
    return insertRule(userId, { kind: "fib_alert", coin: fib.coin, params: { fibId: fib.id, from: c.from, to: c.to, text: c.text.trim() } satisfies FibAlertParams });
  }
  if (c.kind === "cancel_if") {
    const t = await storageFor(userId).getTrade(c.tradeId);
    if (!t || t.status !== "pending") throw httpError(400, "That trade is not waiting for a fill.");
    const price = c.price ?? null;
    if (price == null && !c.at) throw httpError(400, "A cancel needs a price or a time.");
    if (price != null && c.last == null) throw httpError(400, "A cancel at a price needs the price now, to know which way.");
    const { parsePricePair } = await import("@shared/price-pair");
    const pair = parsePricePair((t as any).pricePair);
    const coin = pair?.venue === "hyperliquid" ? pair.symbol : t.symbol;
    const params: CancelIfParams = { tradeId: t.id, price, side: price != null ? alertSide(price, c.last!) : null, at: c.at ?? null };
    return insertRule(userId, { kind: "cancel_if", coin, tradeId: t.id, params });
  }
  // A pegged order: where the level is now, placed there once.
  const params: PeggedParams = { account: c.account, long: c.long, risk: c.risk, source: c.source, stopOff: c.stopOff ?? null, targetOff: c.targetOff ?? null, stopCoeff: c.stopCoeff ?? null, targetCoeff: c.targetCoeff ?? null };
  const now = Date.now();
  let fib: FibState | null = null;
  let level: number | null;
  if ("fib" in c.source) {
    const f = await ownRule(userId, c.source.fib.fibId);
    if (f.kind !== "fib" || f.status !== "live") throw httpError(400, "That fib is not watched.");
    if (f.coin !== c.coin) throw httpError(400, "That fib is on another market.");
    fib = f.state as FibState;
    level = fibAt(fib, c.source.fib.coeff);
  } else level = await vwapNow(c.coin, c.source, now);
  if (level == null) throw httpError(502, "The level could not be read now.");
  const want = pegPrices(params, level, fib);
  if (!want) throw httpError(400, "The stop would be on the wrong side of the entry.");
  const m = await hlMarket(c.coin);
  const mid = (await fetchAllMids(dexOf(m.coin) || undefined).catch(() => ({}) as Record<string, number>))[m.coin] ?? null;
  const d = pegDecision({ long: c.long, want, cur: { entry: 0, stop: 0, target: null }, mid, movedAt: null, now, szDecimals: m.szDecimals });
  if (!d.move) throw httpError(400, d.why === "level is through price" ? `The ${c.long ? "long" : "short"}'s level is on the other side of price: a limit there would fill at once.` : `Not placed: ${d.why}.`);
  const sent = await sendPlanFor(userId, { account: c.account, coin: m.coin, long: c.long, entry: d.to.entry, stop: d.to.stop, target: d.to.target, risk: c.risk, leverage: c.leverage });
  const state: PeggedState & { oid: number } = { tradeId: sent.tradeId, oid: sent.oid, entry: sent.entry, stop: sent.stop, target: sent.target, size: sent.size, movedAt: now, held: null };
  return insertRule(userId, { kind: "pegged_order", coin: m.coin, tradeId: sent.tradeId, params, state });
}

/** A Fib moved by hand, or set to follow or not: it starts afresh from now, at its new ends. */
export async function patchFib(userId: number, id: number, body: unknown): Promise<Rule> {
  const r = await ownRule(userId, id);
  if (r.kind !== "fib" || r.status !== "live") throw httpError(400, "That fib is not watched.");
  const v = z.object({ a: pt.optional(), b: pt.optional(), follow: z.boolean().optional(), until: coeff.optional() }).parse(body);
  const params: FibParams = { ...(r.params as FibParams), ...(v.follow != null ? { follow: v.follow } : {}), ...(v.until != null ? { until: v.until } : {}) };
  const s = r.state as FibState;
  const a = v.a ?? s.a;
  const b = v.b ?? s.b;
  if (a.p === b.p) throw httpError(400, "A fib needs two different prices.");
  const moved = a.p !== s.a.p || b.p !== s.b.p || a.t !== s.a.t || b.t !== s.b.t;
  const turnedOn = v.follow === true && !(r.params as FibParams).follow;
  const state: FibState = moved || turnedOn ? newFibState(a, b, params.follow, Date.now()) : { ...s, following: s.following && params.follow };
  await setRule(id, { params, state });
  rulesChanged();
  await logRule({ ...r, params, state }, "rule-armed", moved ? "moved by hand" : "settings changed");
  return { ...r, params, state };
}

/** Stop a rule. A Fib takes its alerts and pegs with it; a pegged order stays on the book where it was. */
export async function stopRule(userId: number, id: number): Promise<void> {
  const r = await ownRule(userId, id);
  if (r.status !== "live") return;
  await setRule(id, { status: "stopped", note: "stopped" });
  await logRule(r, "rule-stopped", "stopped by hand");
  if (r.kind !== "fib") return;
  const live = (await db.select().from(terminalRules).where(and(eq(terminalRules.userId, userId), eq(terminalRules.status, "live")))).map(asRule);
  for (const x of live) {
    const on = x.kind === "fib_alert" ? x.params?.fibId === id : x.kind === "pegged_order" ? x.params?.source?.fib?.fibId === id : false;
    if (!on) continue;
    await setRule(x.id, { status: "stopped", note: "its fib was stopped" });
    await logRule(x, "rule-stopped", "its fib was stopped");
  }
}

/** Under /api/terminal, so behind the Terminal's own guard. */
export function registerRuleRoutes(app: Express): void {
  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, _next: NextFunction) =>
      fn(req, res).catch((err) => {
        const status = typeof err?.status === "number" ? err.status : err instanceof z.ZodError ? 400 : 502;
        if (status >= 500) console.error(`[rules] ${req.method} ${req.path}:`, said(err));
        res.status(status).json({ message: err instanceof z.ZodError ? "That rule is not complete." : said(err) });
      });
  app.get(
    "/api/terminal/rules",
    wrap(async (req, res) => res.json({ telegram: telegramOn(), rules: await listRules(req.userId!) })),
  );
  app.post(
    "/api/terminal/rules",
    wrap(async (req, res) => {
      const r = await createRule(req.userId!, req.body);
      res.json({ id: r.id });
    }),
  );
  app.patch(
    "/api/terminal/rules/:id",
    wrap(async (req, res) => {
      await patchFib(req.userId!, Number(req.params.id), req.body);
      res.json({ ok: true });
    }),
  );
  app.delete(
    "/api/terminal/rules/:id",
    wrap(async (req, res) => {
      await stopRule(req.userId!, Number(req.params.id));
      res.json({ ok: true });
    }),
  );
}
