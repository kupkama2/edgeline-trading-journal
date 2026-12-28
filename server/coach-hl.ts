/**
 * Chosen coaches' calls traded for real on a Hyperliquid sub-account of the owner's. Off until the owner presses Start,
 * and Start asks for a Test that passed on the same sub-account first.
 *
 * A SUB-ACCOUNT, because Hyperliquid keeps one position a coin: on the owner's own account a coach's short would close
 * the owner's long. Everything here is signed for the sub-account (`vault`), and nothing is ever sent without one, so
 * the owner's own trades cannot be touched, netted against or closed, and what is moved there is the most it can lose.
 * The key is the API wallet's the journal holds already: it can trade and cannot withdraw.
 *
 * WHAT IS THE SAME AS ON PROPR: which calls may be taken and what a running one needs (shared/propr.ts and
 * shared/propr-live.ts). WHAT IS NOT: the account, its record (`meta/hlCoach`), its lock, its orders.
 *
 * AN ORDER GOES OUT ONCE. It gets its name, is saved, and only then is sent, good for half a minute. When the answer is
 * lost the venue is asked for that name: there, it arrived; not there once its time is up, it never will. Until that is
 * known the trade is left alone. Every pass reads the account anew and puts right what is not as it should be, so a
 * fill in part, a missing stop or a server that died in between are all the same case.
 *
 * `COACH_HL=off` stops the passes altogether.
 */
import { createHash } from "node:crypto";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { ownOf, postedAtSec } from "@shared/call-sheet-trades";
import type { CoachTrade } from "@shared/call-sheet-view";
import { HL_COACHES, HL_DAY_LOSSES, HL_RISK_MAX, HL_RISK_MIN, HL_SUB_NAME, besideCrypto, emptyHlCoach, heldOf, hlLeverage, hlMissing, hlTarget, pxOrder, pxPosition, type HlCoachDoc, type HlOp, type HlTrade } from "@shared/coach-hl";
import { hlCancelAction, hlCloseOrder, hlExitOrder, hlLeverageAction, hlOrderAction, hlPlanOrders, hlPrice, hlSize, hlStatusWord, hlWire, type HlOrderWire } from "@shared/hl-orders";
import { parseClearinghouseState, type HlOpenOrder } from "@shared/hyperliquid";
import type { DeskAct, DeskCheck } from "@shared/propr-desk";
import { shiftCall, OTHER } from "@shared/propr-other";
import { CLOSE_MS, NO_PLAN, PROPR_LIMITS, RAN, clearCall, endedSince, gotInAt, hisEntry, proprCall, proprHeld, proprJudge, proprLater, saidSec, takeSide, tooOld, triggerOf, waitsFar, withDecision, type ProprBook, type ProprMarket, type ProprTicket } from "@shared/propr";
import { FIRST_TRIES, cutWaits, livePositions, liveSteps, mineProblem, num, stopRisk, wantedStop, type LiveTest, type PxPosition } from "@shared/propr-live";
import { firstOf, pilotPlan } from "@shared/pilot";
import { sql } from "./db";
import { fetchAllMidsNow, fetchFrontendOpenOrders, fetchUserFillsSince, hlInfo } from "./hyperliquid";
import { HlExchangeError, HlNoAnswerError, hlAgentApproved, hlExchange, hlMarket } from "./hl-trade";
import { finished, lastWords } from "./last-words";
import { ANEW, barsSince, placed } from "./propr-live";
import { otherReader } from "./propr-other";
import { open as unseal } from "./secrets";
import { accounts, callSheetStore, storageFor } from "./storage";
import { sendTelegram } from "./telegram";

const LOCK = 7_205_513;
const enabled = () => process.env.COACH_HL !== "off";
const said = (err: unknown) => String((err as Error)?.message ?? err).slice(0, 200);
const usd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
const tell = (text: string): void => void sendTelegram(`Hyperliquid coaches: ${text}`).catch(() => false);
const same = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9;

/* --------------------------------- the record -------------------------------- */

/** `fresh` reads it from the database: whoever holds the lock may have taken it over from another server. */
export async function readHl(fresh = false): Promise<HlCoachDoc | null> {
  const row = await callSheetStore.get("meta", "hlCoach", fresh);
  if (!row) {
    // A read can end empty though it never ran, as the database's connections drop: a record of real orders is not started over for it.
    const [says] = await sql<{ there: boolean }[]>`SELECT EXISTS (SELECT 1 FROM call_sheet_docs WHERE collection = 'meta' AND id = 'hlCoach') AS there`;
    if (says?.there !== false) throw new Error("meta/hlCoach could not be read");
    return null;
  }
  const d = JSON.parse(row.body) as HlCoachDoc;
  if (!Array.isArray(d.trades) || !Array.isArray(d.decisions)) throw new Error("meta/hlCoach is not readable");
  return d;
}
const save = (d: HlCoachDoc) => callSheetStore.set("meta", "hlCoach", JSON.stringify(d), new Date().toISOString());

let leaving = false;
const working = new Set<Promise<unknown>>();
/** Run `fn` as the only server doing so; null when another holds the lock. It goes with the connection, so a server that dies lets go. */
async function alone<T>(fn: () => Promise<T>): Promise<T | null> {
  const work = sql.begin(async (tx) => {
    const [row] = await tx<{ got: boolean }[]>`SELECT pg_try_advisory_xact_lock(${LOCK}) AS got`;
    return row?.got && !leaving ? await fn() : null;
  }) as Promise<T | null>;
  working.add(work);
  try {
    return await work;
  } finally {
    working.delete(work);
  }
}

/* --------------------------------- the account ------------------------------- */

interface Keyed {
  name: string;
  wallet: string;
  key: string;
}
/** The owner's journal accounts that name a wallet and hold its trading key; or the one named. */
async function keyed(name?: string | null): Promise<Keyed[]> {
  const owner = await accounts.owner();
  if (!owner) return [];
  return (await storageFor(owner.id).listAccountSettings()).flatMap((a) => {
    const key = a.wallet && a.hlAgentKey && (name == null || a.name === name) ? unseal(a.hlAgentKey) : null;
    return key ? [{ name: a.name, wallet: a.wallet!, key }] : [];
  });
}
/** The sub-account of a wallet that is named for the coaches. */
async function subOf(wallet: string): Promise<string | null> {
  const list = await hlInfo({ type: "subAccounts", user: wallet });
  const hits = (Array.isArray(list) ? list : []).filter((s: any) => HL_SUB_NAME.test(String(s?.name ?? "")) && /^0x[0-9a-f]{40}$/i.test(String(s?.subAccountUser ?? "")));
  // Never the account itself, whatever the venue says: everything sent is signed for what this gives.
  const sub = hits.length === 1 ? String((hits[0] as any).subAccountUser) : null;
  return sub && sub.toLowerCase() !== wallet.toLowerCase() ? sub : null;
}

interface Account {
  orders: HlOpenOrder[];
  positions: PxPosition[];
  equity: { crypto: number; other: number };
  /** Both balances are the same money. */
  one: boolean;
  /** Dollars that sit where these trades cannot use them. */
  spot: number;
}
/** The sub-account as it is now, both books. The orders first: a fill in between shows as a position then, never as neither. */
async function readAccount(sub: string): Promise<Account> {
  const [mode, spotState] = await Promise.all([hlInfo({ type: "userAbstraction", user: sub }), hlInfo({ type: "spotClearinghouseState", user: sub })]);
  if (!["unifiedAccount", "portfolioMargin", "default", "disabled"].includes(String(mode))) throw new Error(`the account's mode is not one known here (${String(mode).slice(0, 40)})`);
  const one = mode === "unifiedAccount" || mode === "portfolioMargin";
  const usdc = ((spotState as any)?.balances ?? []).find((b: any) => b?.coin === "USDC");
  const spot = num(usdc?.total);
  const books = await Promise.all(
    [null, "xyz"].map(async (dex) => {
      const orders = await fetchFrontendOpenOrders(sub, dex);
      const raw = (await hlInfo({ type: "clearinghouseState", user: sub, ...(dex ? { dex } : {}) })) as any;
      if (!Array.isArray(raw?.assetPositions)) throw new Error("the positions could not be read");
      const positions = parseClearinghouseState(raw).map((p) => pxPosition({ ...p, coin: dex && !p.coin.includes(":") ? `${dex}:${p.coin}` : p.coin }));
      return { orders, positions, value: num(raw?.marginSummary?.accountValue) };
    }),
  );
  const positions = books.flatMap((b) => b.positions);
  // One balance: the spot side holds it, and the books' own sums mean nothing. An open loss counts, an open gain does not.
  const whole = spot + Math.min(0, positions.reduce((x, p) => x + num(p.unrealizedPnl), 0));
  return { orders: books.flatMap((b) => b.orders), positions, one, spot: one ? 0 : spot, equity: one ? { crypto: whole, other: whole } : { crypto: books[0].value, other: books[1].value } };
}

/** An order asked for by our own name for it; null when the venue does not know it. */
async function orderByName(sub: string, cloid: string): Promise<{ status: string; cum: number; size: number } | null> {
  const got = (await hlInfo({ type: "orderStatus", user: sub, oid: cloid })) as any;
  if (got?.status === "unknownOid") return null;
  const o = got?.order?.order;
  if (got?.status !== "order" || !o) throw new Error("an order's state could not be read");
  const size = num(o.origSz) || num(o.sz);
  const status = String(got.order.status ?? "");
  // `sz` is what is left of it. All of it filled is said by the status, whatever is written there.
  return { status, size, cum: status === "filled" && !(num(o.sz) > 0) ? size : Math.max(0, Number((size - num(o.sz)).toFixed(8))) };
}

/* ----------------------------------- sending --------------------------------- */

/** How long an order may take to arrive (ms); past it the venue refuses it. And how long after that it is still asked about. */
let good = 30_000;
let late = 5_000;
/** For tests. */
export const setGood = (ms: number, after = late): void => void ([good, late] = [ms, after]);

/** Every order of a trade has a name made of the sub-account, the call, the moment it was taken and its part. */
export const cloidOf = (sub: string, id: string, ms: number, part: string): string => `0x${createHash("sha256").update(`${sub.toLowerCase()}:${id}:${ms}:${part}`).digest("hex").slice(0, 32)}`;
const namesOf = (sub: string, t: HlTrade): Set<string> => new Set(["entry", "stop", "target", ...Array.from({ length: t.n }, (_, i) => `more${i + 1}`)].map((p) => cloidOf(sub, t.id, t.at, p)));
const named = (o: HlOrderWire, c: string): HlOrderWire => ({ ...o, c });

interface Ctx {
  doc: HlCoachDoc;
  sub: string;
  key: string;
  acct: Account;
  now: number;
}
/** The one way out: always signed for the sub-account, always with a time it is good for. */
function send(x: Pick<Ctx, "sub" | "key">, action: unknown, until = Date.now() + good): Promise<any> {
  if (!/^0x[0-9a-f]{40}$/i.test(x.sub)) throw new Error("no sub-account to send to");
  return hlExchange(x.key, action, 12_000, { vault: x.sub, expiresAfter: until });
}
const cancelAll = async (x: Pick<Ctx, "sub" | "key">, asset: number, oids: number[]): Promise<void> => {
  // One that is gone already is refused, and that is well: the next pass reads what is there.
  if (oids.length) await send(x, hlCancelAction(oids.map((oid) => ({ asset, oid })))).catch((err) => console.error(`[coach-hl] cancel: ${said(err)}`));
};

/** What came of an order, put into the trade. */
function settle(x: Ctx, t: HlTrade, ok: boolean, why = ""): void {
  const op = t.hl.op!;
  const { now } = x;
  const name = `${t.ticket.coin} ${t.ticket.side}`;
  delete t.hl.op;
  const no = ((t.hl.no ??= {})[op.kind] = ok ? 0 : (t.hl.no![op.kind] ?? 0) + 1);
  if (!ok) console.error(`[coach-hl] ${name}: ${op.kind} refused, ${why}`);
  if (op.kind === "entry") {
    // Refused is final for this order; one at the price of then that found nobody there is tried again at the price now.
    if (!ok) {
      const how = /immediately match|iocCancel/i.test(why) ? UNFILLED : `refused: ${why}`;
      Object.assign(t, { state: "done", how, closedAt: now, pnl: 0 });
      if (how !== UNFILLED) tell(`${name} was refused: ${why}`);
    }
    return;
  }
  if (op.kind === "stop") {
    if (ok) {
      Object.assign(t, { stop: op.price, stopSent: now, stopQty: op.qty });
      return;
    }
    delete t.stopSent;
    if (!op.bare) return;
    if (no === 1) tell(`${name}: its stop was refused (${why}). Trying again.`);
    // Three times, and nothing holds it: it is closed.
    if (no >= 3) t.how = "its stop was refused";
  } else if (op.kind === "target") {
    if (ok) Object.assign(t, { targetSent: now, hl: { ...t.hl, tp: op.price } });
    else if (no >= 3) {
      t.hl.tpNo = op.price;
      t.hl.no!.target = 0;
      tell(`${name}: Hyperliquid refused the target at ${hlWire(op.price!)}. Its stop stays.`);
    }
  } else if (op.kind === "reduce") {
    if (ok || no >= FIRST_TRIES) {
      t.took.push(op.at!);
      t.tookAt = now;
      if (ok && op.even != null) t.even = op.even;
      if (!ok) tell(`${name}: a part could not be taken off (${why}). All of it stays on.`);
      t.hl.no!.reduce = 0;
    }
  } else if (op.kind === "close") {
    if (ok) t.closeSent = { at: now };
    else if (no === 3) tell(`${name}: it cannot be closed (${why}). Close it by hand in Hyperliquid, sub-account Coaches.`);
  }
}

/**
 * Send orders for a trade, saved first; the first of them is the one it is about. False while it is not known whether
 * they arrived: nothing more is done with the trade then.
 */
async function go(x: Ctx, t: HlTrade, op: Omit<HlOp, "until">, orders: HlOrderWire[], grouping: "na" | "normalTpsl" = "na"): Promise<boolean> {
  const until = Date.now() + good;
  t.hl.op = { ...op, until };
  await save(x.doc);
  try {
    const res = await send(x, hlOrderAction(orders, grouping), until);
    const first = hlStatusWord(((res?.data?.statuses ?? []) as unknown[])[0]);
    settle(x, t, first.ok, first.text);
  } catch (err) {
    if (err instanceof HlNoAnswerError || !(err instanceof HlExchangeError)) {
      console.error(`[coach-hl] ${t.ticket.coin} ${op.kind}: ${said(err)}`);
      return false;
    }
    settle(x, t, false, said(err));
  }
  await save(x.doc);
  return true;
}
/** Whether what was sent last is known by now, asked where it is not. */
async function known(x: Ctx, t: HlTrade): Promise<boolean> {
  const op = t.hl.op;
  if (!op) return true;
  const got = await orderByName(x.sub, op.cloid);
  if (!got && Date.now() <= op.until + late) return false;
  settle(x, t, !!got && !(/rejected|iocCancel/i.test(got.status) && !(got.cum > 0)), got ? got.status : "it never arrived");
  await save(x.doc);
  return true;
}

/* ------------------------------- one running trade --------------------------- */

const QUIT = "closed by you";
const AWAY = "price went away";
const JOINED = "the coach is in";
const TRIGGER = "waits for his trigger";
const UNFILLED = "did not fill";
/** An order taken back for one of these says nothing of the call: it is looked at afresh. */
const AGAIN = [AWAY, JOINED, TRIGGER, UNFILLED, "the coach changed it"];
/** Of those, the ones that say nothing against the trade: an order that filled while it was being taken back is kept. */
const KEPT_IF_FILLED = [AWAY, JOINED, UNFILLED];
/** Passes a position must be missing for before it is taken as closed, and how far apart they count (ms). */
let goneEvery = 10_000;
export const setGoneEvery = (ms: number): void => void (goneEvery = ms);

const unsure = (doc: HlCoachDoc, c: CoachTrade | null | undefined): boolean => !!c && c.status === "planned" && (!!c.condBad || proprHeld(c) || (!!triggerOf(c) && !doc.triggered?.[c.id]) || (!!firstOf(c) && doc.first?.[c.id]?.at == null));

async function follow(x: Ctx, t: HlTrade, call: CoachTrade | null, px: number): Promise<void> {
  const { doc, sub, now } = x;
  if (!(await known(x, t)) || t.state === "done") return;
  const { asset } = t.hl;
  const { coin, side } = t.ticket;
  const long = side === "long";
  const name = `${coin} ${side}`;
  const sz = t.sz!;
  const names = namesOf(sub, t);
  const live = x.acct.orders.filter((o) => o.coin === coin);
  const first = cloidOf(sub, t.id, t.at, "entry");
  let entry = live.map(pxOrder).find((o) => o.intentId === first) ?? null;
  if (!entry) {
    if (!t.hl.end) {
      const got = await orderByName(sub, first);
      // Listed nowhere: it may be a moment old. After a minute it is not there.
      if (!got && Date.now() - t.at < 60_000) return;
      if (got && ["open", "triggered"].includes(got.status)) return;
      t.hl.end = got ? { filled: got.status === "filled" && got.cum >= got.size * (1 - 1e-9), cum: got.cum } : { filled: false, cum: 0 };
    }
    entry = { orderId: "", intentId: first, positionId: null, base: coin, type: "limit", side: long ? "buy" : "sell", positionSide: side, status: t.hl.end.filled ? "filled" : "cancelled", quantity: String(t.ticket.size), triggerPrice: null, cumulativeQuantity: String(t.hl.end.cum) };
  }
  // The stop and target that came with the entry work only once all of it has filled, and go when it is taken back.
  const asleep = new Set(t.hl.end?.filled ? [] : [cloidOf(sub, t.id, t.at, "stop"), cloidOf(sub, t.id, t.at, "target")]);
  const pos = x.acct.positions.find((p) => p.base === coin && p.positionSide === side) ?? null;
  const qty = num(pos?.quantity);

  const exits = live.filter((o) => o.isTrigger && o.reduceOnly && o.side === (long ? "A" : "B"));
  const ours = exits.filter((o) => o.cloid && names.has(o.cloid) && !asleep.has(o.cloid));
  // One for all of it that we did not send is the owner's, put there in Hyperliquid's own app: it stands from then on, as one set on the page does.
  const theirs = exits.filter((o) => !(o.cloid && names.has(o.cloid)) && o.triggerPx != null && (o.isPositionTpsl || o.sz >= qty * (1 - 1e-9)));
  if (pos && t.state === "open") {
    for (const o of theirs) {
      if (t.hl.seen?.includes(o.oid)) continue;
      (t.hl.seen ??= []).push(o.oid);
      t.mine = { ...t.mine, [/take/i.test(o.orderType) ? "target" : "stop"]: o.triggerPx! };
    }
    t.qty = Math.max(t.qty ?? 0, qty);
    t.fill ??= num(pos.entryPrice) || undefined;
  }
  // One tied to the position is as large as it.
  const listed = [...ours, ...theirs].map((o) => ({ ...pxOrder(o), ...(o.isPositionTpsl ? { quantity: String(Math.max(o.sz, qty)) } : {}) }));
  if (entry.status === "open") listed.push(entry);

  if (pos || t.state !== "open") delete t.gone;
  else if (now - (t.hl.goneAt ?? 0) >= goneEvery) {
    t.gone = (t.gone ?? 0) + 1;
    t.hl.goneAt = now;
  }
  // He asked for its order to be cancelled, and it has filled: it is a trade now, kept with its stop. What still rests of it goes.
  if (t.cancelOnly && (pos || num(entry.cumulativeQuantity) > 0)) {
    delete t.cancelOnly;
    delete t.quit;
    delete t.how;
    t.noMore = true;
    tell(`${name} filled before it could be cancelled. It is on, with its stop.`);
  }
  if (t.quit && t.state === "open") t.how ??= QUIT;
  if (t.state === "resting" && pos && KEPT_IF_FILLED.includes(t.how ?? "")) delete t.how;
  const joined = t.state === "resting" && call?.status === "open" && !t.ticket.market && now - t.at > 60_000 ? JOINED : null;
  const away = px > 0 && !t.ticket.market && Math.abs(px - t.ticket.entry) > PROPR_LIMITS.leave * px ? AWAY : null;
  const off = (t.quit || t.noMore ? QUIT : null) ?? (doc.on ? null : "switched off") ?? (t.state === "resting" ? (call && call.status !== "planned" && call.status !== "open" ? "the coach is out" : null) ?? (unsure(doc, call) ? TRIGGER : null) ?? joined ?? away : null);
  const oids = (list: string[]) => list.filter(Boolean).map(Number);
  const make = () => cloidOf(sub, t.id, t.at, `more${++t.n}`);
  const close = async (why: string) => {
    t.how = why;
    if (!pos || now - (t.closeSent?.at ?? 0) < 5_000) return;
    const c = make();
    await go(x, t, { cloid: c, kind: "close", qty }, [named(hlCloseOrder(asset, long, qty, num(pos.markPrice) || px, sz), c)]);
  };

  // The target is looked after below, so the shared rules are asked without one.
  const asked = { ...t, sends: [], mine: t.mine?.stop != null ? { stop: t.mine.stop } : undefined, noTarget: undefined };
  const steps = liveSteps(asked, call, entry, listed, pos, sz, now, off, new Set(), call ? gotInAt(call, now) ?? undefined : undefined);
  let out = false;
  for (const s of steps) {
    if (s.do === "cancel") {
      if (s.why) t.how = s.why;
      await cancelAll(x, asset, oids(s.orders));
    } else if (s.do === "opened") {
      Object.assign(t, { state: "open", filledAt: now, positionId: coin, how: t.quit ? QUIT : undefined, qty: qty || undefined, fill: num(pos?.entryPrice) || undefined });
      tell(`${name} filled at ${hlWire(Number((t.fill ?? t.ticket.entry).toPrecision(6)))}, stop ${hlWire(t.stop)}`);
      if (t.quit) return void (await save(doc));
    } else if (s.do === "stop") {
      const c = make();
      if (!(await go(x, t, { cloid: c, kind: "stop", price: s.price, qty: s.qty, bare: s.bare }, [named(hlExitOrder(asset, long, s.price, s.qty, "sl"), c)]))) return;
    } else if (s.do === "reduce") {
      const part = hlSize(Math.min(s.qty, qty), sz);
      if (!(part > 0)) {
        t.took.push(s.at);
        continue;
      }
      const c = make();
      if (!(await go(x, t, { cloid: c, kind: "reduce", qty: part, at: s.at, ...(s.even != null ? { even: s.even } : {}) }, [named(hlCloseOrder(asset, long, part, num(pos!.markPrice) || px, sz), c)]))) return;
    } else if (s.do === "close") {
      out = true;
      await close(s.why);
    } else if (s.do === "ended") {
      out = true;
      // Everything of its on the coin goes, those asleep too: nothing of a trade outlives it.
      const left = live.filter((o) => o.cloid && names.has(o.cloid));
      if (left.length) {
        await cancelAll(x, asset, left.map((o) => o.oid));
        return;
      }
      let pnl = 0;
      if (t.filledAt) {
        const fills = (await fetchUserFillsSince(sub, t.at - 1000)).filter((f) => f.coin === coin);
        // Its way out may be a moment behind the position.
        if (!fills.some((f) => f.side === (long ? "A" : "B")) && (t.gone ?? 0) < 10) break;
        pnl = Math.round(fills.reduce((v, f) => v + f.closedPnl - f.fee, 0) * 100) / 100;
      }
      Object.assign(t, { state: "done", how: s.how, closedAt: now, pnl });
      if (t.filledAt) tell(`${name} closed, ${usd(pnl)}${s.how === "stop or target" ? "" : ` (${s.how})`}`);
    }
  }
  if (out || !pos || t.state !== "open" || t.how || t.hl.op) return;
  // Those that came with an entry which did not fill whole are the venue's to drop. Left on the book, they are for another size.
  if (t.hl.end && !t.hl.end.filled) await cancelAll(x, asset, live.filter((o) => o.cloid && asleep.has(o.cloid)).map((o) => o.oid));

  /* Its target: the owner's, or the coach's as he has it now. */
  const plan = call && (call.status === "open" || call.status === "planned") ? pilotPlan({ ...call, own: undefined }) : null;
  // The owner took his own away and the coach has none: there is none.
  const to = t.noTarget && t.mine?.target == null && plan?.target == null ? null : hlTarget(t, plan?.target);
  const want = to == null ? null : hlPrice(to, sz);
  const tps = [...ours, ...theirs].filter((o) => /take/i.test(o.orderType));
  if (want == null) return t.noTarget ? cancelAll(x, asset, tps.map((o) => o.oid)) : undefined;
  // The record says what is in force: the coach may have moved his since.
  if (t.mine?.target == null && t.ticket.target !== want) t.ticket = { ...t.ticket, target: want };
  if (want === t.hl.tpNo) return;
  const mark = num(pos.markPrice);
  const there = tps.find((o) => o.triggerPx != null && same(o.triggerPx, want) && (o.isPositionTpsl || o.sz >= qty * (1 - 1e-9)));
  if (there) return cancelAll(x, asset, tps.filter((o) => o !== there).map((o) => o.oid));
  // One just sent is given a moment to show.
  if (t.hl.tp === want && now - (t.targetSent ?? 0) < 60_000) return;
  // Moved to where price has been already: that is the way out, at the price now.
  if (mark > 0 && (long ? mark >= want : mark <= want)) return close("at its target");
  const c = make();
  await go(x, t, { cloid: c, kind: "target", price: want, qty }, [named(hlExitOrder(asset, long, want, qty, "tp"), c)]);
}

/* ------------------------------------ a pass --------------------------------- */

/** What is known of the waiting calls' own conditions, kept in step with the calls: one that changes is checked anew. */
function upkeep(doc: HlCoachDoc, calls: Map<string, CoachTrade>, now: number): void {
  for (const c of calls.values()) {
    if (c.status !== "planned") continue;
    const as = (JSON.stringify(triggerOf(c)) ?? "null") + (c.condBy === "you" ? ` ${ownOf(c).cond?.at ?? ""}` : c.condBad ? " unread" : "");
    const was = doc.condAs?.[c.id];
    (doc.condAs ??= {})[c.id] = as;
    if (was != null && was !== as) {
      delete doc.triggered?.[c.id];
      (doc.metAs ??= {})[c.id] = ANEW;
    }
    const f = JSON.stringify(firstOf(c));
    if (f === "null") delete doc.first?.[c.id];
    // Counted from when he gave the call; a step added to it or changed since, from now.
    else if (doc.first?.[c.id]?.as !== f) (doc.first ??= {})[c.id] = { as: f, since: was != null ? now : Math.min(now, postedAtSec(c) == null ? ((saidSec(c) ?? 0) + 86_400) * 1000 : postedAtSec(c)! * 1000) };
    const b = doc.broke?.[c.id];
    if (b && !brokeFor(doc, c)) delete doc.broke![c.id];
  }
  const gone = (id: string) => calls.get(id)?.status !== "planned";
  for (const k of ["condAs", "first", "triggered", "metAs", "broke"] as const) for (const id of Object.keys(doc[k] ?? {})) if (gone(id)) delete (doc[k] as Record<string, unknown>)[id];
  for (const id of Object.keys(doc.taken ?? {})) if (!calls.has(id)) delete doc.taken![id];
  for (const id of Object.keys(doc.unfilled ?? {})) if (!calls.has(id)) delete doc.unfilled![id];
}
const brokeFor = (doc: HlCoachDoc, c: CoachTrade): boolean => {
  const b = doc.broke?.[c.id];
  const plan = b && pilotPlan(c);
  return !!plan && plan.side === b.side && plan.entry === b.entry && !triggerOf(c) && !firstOf(c);
};

/** What a call is sent as, or why it is not. `sure` is false where the reason is only that something could not be read. */
async function judge(x: Ctx, his: CoachTrade, c: CoachTrade, m: ProprMarket | null, book: ProprBook): Promise<{ ticket: ProprTicket | null; why: string | null }> {
  const { doc, now } = x;
  // The owner's dollars, whatever the market: the shared rules take a smaller share on some, which is undone here. Half when a price was worked out stands.
  const rate = m?.other && !clearCall(c) ? OTHER.risk : PROPR_LIMITS.risk;
  const size = (doc.risk[String(his.source)] ?? 0) / rate;
  const posted = saidSec(his) ?? 0;
  const at = (beyond = false) => proprJudge(c, m, size, book, now, 1, brokeFor(doc, his), 1, { beyond, inAt: gotInAt(his, now) ?? undefined });
  let j = at();
  const plan = pilotPlan(c);
  if (!m || !plan) return j;
  const long = plan.side === "long";
  const no = (why: string) => ({ ticket: null, why });
  if (j.why === RAN && postedAtSec(his) != null) {
    // Past its target already when he said it, and not back at the entry since: he waits for it to come back.
    const bars = await barsSince(m.coin, posted * 1000, now);
    if (!bars?.length) return no("no live price");
    if ((long ? bars[0].c >= plan.target! : bars[0].c <= plan.target!) && !bars.slice(1).some((b) => (long ? b.l <= plan.entry : b.h >= plan.entry))) j = at(true);
  }
  if (!j.ticket) return j;
  if (j.ticket.rungs) return no("not worked in parts here");
  const gaveAt = postedAtSec(his) == null ? (posted + 86_400) * 1000 : posted * 1000;
  if (c.status === "open") {
    // He is in, and it is read only now, hours later perhaps: over if price has been to its stop or its target since.
    const own = gotInAt(his, now);
    const since = Math.min(now, own ?? Math.max(gaveAt, Date.parse(String(his.openedAt ?? "")) || 0));
    const bars = await barsSince(m.coin, since, now);
    if (!bars) return no("no live price");
    const after = bars.filter((b) => (own != null ? b.t + CLOSE_MS["15m"] : b.t) > since);
    if (after.some((b) => (long ? b.l <= plan.stop : b.h >= plan.stop))) return no("price has been to the stop");
    if (plan.target != null && after.some((b) => (long ? b.h >= plan.target! : b.l <= plan.target!))) return no("price has been to the target");
  } else if (now - posted * 1000 > PROPR_LIMITS.staleWaitMs) {
    const since = Math.max(gaveAt, Date.parse(String(ownOf(his).editedAt ?? "")) || 0);
    if (now - since > 50 * 86_400_000) return no("seen too late");
    const bars = await barsSince(m.coin, since, now);
    if (!bars) return no("no live price");
    const ended = endedSince(bars.filter((b) => b.t + CLOSE_MS["15m"] > since), plan, triggerOf(c));
    if (ended) return no(`price has been to the ${ended}`);
  }
  return j;
}

/** What the trades on or waiting hold of the money a market draws on. */
const heldBy = (x: Ctx, coin: string) =>
  x.doc.trades
    .filter((t) => t.state !== "done" && (x.acct.one || besideCrypto(t.ticket.coin) === besideCrypto(coin)))
    .map((t) => {
      const on = num(x.acct.positions.find((p) => p.base === t.ticket.coin)?.quantity);
      // Resting, it counts whole; on, what is on, to the stop in force.
      return t.state === "open" ? heldOf(t, stopRisk(t, on || null), on || t.ticket.size) : heldOf(t, t.ticket.risk, t.ticket.size);
    });

let again = false;
async function pass(now: number): Promise<void> {
  const doc = await readHl(true);
  if (!doc?.sub) return;
  const running = () => doc.trades.filter((t) => t.state !== "done");
  const testing = doc.test?.state === "running";
  if (!doc.on && !running().length && !testing) return;
  const [acc] = await keyed(doc.account);
  if (!acc) throw new Error("the account's trading key is not there");
  const x: Ctx = { doc, sub: doc.sub, key: acc.key, now, acct: null as unknown as Account };
  if (testing) {
    // The lock is ours, so whoever ran the test is gone: what it left is cleared.
    const coin = doc.test!.coin;
    const clean = !coin || (await clear(x, coin));
    doc.test = { ...doc.test!, state: "failed", coin: undefined, steps: [...doc.test!.steps, { what: "Server restarted", ok: false }] };
    if (!clean) tell("the test could not close its order. Close it by hand in Hyperliquid, sub-account Coaches.");
    await save(doc);
    if (!doc.on && !running().length) return;
  }
  let before = JSON.stringify(doc);
  const keep = async () => {
    const is = JSON.stringify(doc);
    if (is !== before) await save(doc);
    before = is;
  };
  const calls = new Map<string, CoachTrade>();
  const sheet = await callSheetStore.list("trades");
  // An empty answer is a read that failed, not a sheet without trades: orders would be taken back for it.
  if (!sheet.length && running().length) throw new Error("the coaches' trades could not be read");
  const followed = new Set(running().map((t) => t.id));
  for (const r of sheet) {
    let c: CoachTrade;
    try {
      c = { ...(JSON.parse(r.body) as CoachTrade), id: r.id };
    } catch {
      continue;
    }
    if ((doc.risk[String(c.source)] ?? 0) > 0 || followed.has(r.id)) calls.set(r.id, proprCall(c));
  }
  upkeep(doc, calls, now);

  const read = otherReader(now);
  let all: Promise<Record<string, number>> | null = null;
  const mid = async (coin: string) => (await (all ??= fetchAllMidsNow()))[coin];
  const priceOf = (coin: string) => (besideCrypto(coin) ? read.mid(coin) : mid(coin)).catch(() => 0);

  if (running().length) {
    x.acct = await readAccount(x.sub);
    doc.positions = livePositions(x.acct.positions);
    doc.equity = x.acct.equity;
    doc.readAt = now;
    for (const t of running()) {
      const c = calls.get(t.id);
      try {
        await follow(x, t, c ? shiftCall(c, t.gap ?? 0) : null, (await priceOf(t.ticket.coin)) || 0);
      } catch (err) {
        // One trade's trouble must not leave the others unwatched.
        console.error(`[coach-hl] ${t.ticket.coin}: ${said(err)}`);
      }
    }
    await keep();
  }
  // Taken back for a reason that passes: the call is looked at afresh.
  const back = doc.trades.filter((t) => t.state === "done" && !t.filledAt && !t.quit && AGAIN.includes(t.how ?? ""));
  for (const t of back) if (t.how === UNFILLED) (doc.unfilled ??= {})[t.id] = (doc.unfilled[t.id] ?? 0) + 1;
  if (back.length) {
    doc.trades = doc.trades.filter((t) => !back.includes(t));
    doc.decisions = doc.decisions.filter((d) => !back.some((t) => t.id === d.id));
  }
  if (doc.on) await take(x, calls, mid, read, keep);
  else doc.waiting = [];
  // Finished trades are kept to a length; a running one always is.
  let done = 0;
  doc.trades = doc.trades.filter((t) => t.state !== "done" || ++done <= 300);
  await keep();
}

/** The new calls: each sent, put aside with its reason, or left waiting. */
async function take(x: Ctx, calls: Map<string, CoachTrade>, mid: (coin: string) => Promise<number>, read: ReturnType<typeof otherReader>, keep: () => Promise<void>): Promise<void> {
  const { doc, now } = x;
  // Put aside, and it says enough now, or the coach has got in since: looked at once more.
  doc.decisions = doc.decisions.filter((d) => {
    const c = d.ticket ? null : calls.get(d.id);
    if (!c) return true;
    if (hisEntry(c, now) && gotInAt(c, now)! >= doc.from * 1000 && Date.parse(d.at) < now && doc.taken?.[d.id] !== c.openedAt) {
      (doc.taken ??= {})[d.id] = String(c.openedAt);
      return false;
    }
    if (d.why === NO_PLAN && pilotPlan(c) && (c.status === "planned" || now - (saidSec(c) ?? 0) * 1000 < 24 * 3600_000)) return false;
    return !(c.status === "planned" && Date.parse(String(ownOf(c).editedAt ?? "")) > Date.parse(d.at));
  });
  const seen = new Set([...doc.decisions, ...doc.trades].map((d) => d.id));
  const fresh = Array.from(calls.values())
    .map((c) => ({ c, posted: saidSec(c) }))
    // Only what he says from when it was switched on: a new call, or an entry into a plan of before.
    .filter((v): v is { c: CoachTrade; posted: number } => v.posted != null && !seen.has(v.c.id) && v.c.wallet !== true && (doc.risk[String(v.c.source)] ?? 0) > 0 && (v.posted >= doc.from || (hisEntry(v.c, now) && gotInAt(v.c, now)! >= doc.from * 1000)) && !tooOld(v.c, v.posted * 1000, now, gotInAt(v.c, now) ?? undefined))
    .sort((a, b) => b.posted - a.posted);
  const waiting: NonNullable<HlCoachDoc["waiting"]> = (doc.waiting = []);
  let ready = false;
  for (const { c: his } of fresh) {
    try {
      const plan0 = pilotPlan(his);
      const wait = (cond?: string, offBy?: number) => {
        if (plan0) waiting.push({ id: his.id, source: String(his.source ?? ""), instrument: his.instrument, side: plan0.side, entry: plan0.entry, ...(offBy == null ? {} : { off: Math.round(offBy * 1000) / 1000 }), ...(cond ? { cond } : {}) });
      };
      const aside = (why: string | null, ticket: ProprTicket | null = null) => {
        doc.decisions = withDecision({ size: 0, from: doc.from, decisions: doc.decisions }, { id: his.id, at: new Date(now).toISOString(), source: String(his.source ?? ""), instrument: his.instrument, side: String(his.side ?? ""), ticket, why }).decisions;
      };
      if (his.status !== "planned" && his.status !== "open") {
        aside("over before it was seen");
        continue;
      }
      if (!plan0) {
        aside(NO_PLAN);
        continue;
      }
      const market = async (coin: string, price: (coin: string) => Promise<number>, fee?: number): Promise<ProprMarket | null> => {
        try {
          const m = await hlMarket(coin);
          return { coin: m.coin, szDecimals: m.szDecimals, mid: await price(m.coin), leverage: hlLeverage(m.maxLeverage, Math.abs(plan0.entry - plan0.stop) / plan0.entry), ...(fee == null ? {} : { other: { fee } }) };
        } catch (err) {
          if (err instanceof HlExchangeError) return null;
          throw err;
        }
      };
      const on = await placed(doc, his, mid, read, now, { market, other: !!doc.other });
      if ("waits" in on) {
        wait(on.cond ?? (doc.other || on.off != null ? undefined : "its market is not switched on"), on.off);
        continue;
      }
      const { c, market: m, gap } = on;
      if (m && waitsFar(c, m.mid)) {
        wait(undefined, Math.abs((c.entry as number) - m.mid) / m.mid);
        continue;
      }
      if (!ready) {
        x.acct = await readAccount(x.sub);
        doc.equity = x.acct.equity;
        doc.positions = livePositions(x.acct.positions);
        doc.readAt = now;
        ready = true;
      }
      // One trade a coin: whatever is on or rests there keeps another out, whoever put it there.
      const book: ProprBook = { openRisk: 0, margin: 0, day: 0, sides: new Map() };
      for (const p of x.acct.positions) takeSide(book, p.base, p.positionSide === "short" ? "short" : "long");
      for (const o of x.acct.orders) if (!o.reduceOnly) takeSide(book, o.coin, o.side === "B" ? "long" : "short");
      for (const t of doc.trades) if (t.state !== "done") takeSide(book, t.ticket.coin, t.ticket.side);
      const { ticket, why } = await judge(x, his, c, m, book);
      if (why === "waits for a breakout" && !triggerOf(c) && !firstOf(c) && !brokeFor(doc, his)) (doc.broke ??= {})[his.id] = { side: plan0.side, entry: plan0.entry };
      if (proprLater(why)) {
        wait(why!);
        continue;
      }
      if (ticket?.market && (doc.unfilled?.[his.id] ?? 0) >= 5) {
        aside(UNFILLED);
        continue;
      }
      if (!ticket || !m) {
        aside(why);
        continue;
      }
      const midnight = Math.floor(now / 86_400_000) * 86_400_000;
      const lost = doc.trades.reduce((v, t) => v + (t.state === "done" && (t.closedAt ?? 0) >= midnight ? t.pnl ?? 0 : 0), 0);
      if (lost <= -HL_DAY_LOSSES * Math.max(...Object.values(doc.risk))) {
        wait(`${usd(lost)} today: nothing new until midnight UTC`);
        continue;
      }
      const venue = await hlMarket(m.coin);
      const missing = hlMissing(besideCrypto(m.coin) ? x.acct.equity.other : x.acct.equity.crypto, heldBy(x, m.coin), { coin: m.coin, notional: ticket.size * ticket.entry, risk: ticket.risk, leverage: m.leverage ?? 1, max: venue.maxLeverage });
      if (missing > 0) {
        wait(`needs $${missing} more in Coaches`);
        if (!doc.short?.includes(his.id)) {
          doc.short = [his.id, ...(doc.short ?? [])].slice(0, 50);
          tell(`${ticket.coin} ${ticket.side} waits: it needs $${missing} more in the sub-account Coaches.`);
        }
        continue;
      }
      // Set while nothing is on the coin. Said twice it is the same, so a lost answer only means the next pass says it again.
      const lever = (cross: boolean) => send(x, hlLeverageAction(venue.asset, cross, m.leverage ?? 1));
      try {
        await lever(!venue.onlyIsolated).catch((err) => {
          // Some markets take no shared margin, whatever their listing says.
          if (venue.onlyIsolated || err instanceof HlNoAnswerError || !(err instanceof HlExchangeError)) throw err;
          return lever(false);
        });
      } catch (err) {
        if (err instanceof HlNoAnswerError || !(err instanceof HlExchangeError)) throw err;
        aside(`refused: ${said(err)}`);
        tell(`${ticket.coin} ${ticket.side} was refused: ${said(err)}`);
        continue;
      }
      const at = Date.now();
      const id = (part: string) => cloidOf(x.sub, his.id, at, part);
      const t: HlTrade = { id: his.id, source: String(his.source ?? ""), instrument: his.instrument, ticket, leverage: m.leverage ?? 1, sz: m.szDecimals, ...(gap ? { gap } : {}), at, posted: saidSec(his)! * 1000, plan: { entry: pilotPlan(c)!.entry, stop: pilotPlan(c)!.stop }, state: "resting", stop: ticket.stop, took: [], sends: [], n: 0, hl: { asset: venue.asset, max: venue.maxLeverage } };
      const mine = { ...(his.stopBy === "you" ? { stop: ticket.stop } : {}), ...(his.targetBy === "you" && ticket.target != null ? { target: ticket.target } : {}) };
      if (Object.keys(mine).length) t.mine = mine;
      const wires = hlPlanOrders(venue.asset, ticket.side === "long", ticket);
      // At the price now it fills at once or not at all: what is left of it does not stay behind to fill later.
      if (ticket.market) wires[0] = { ...wires[0], t: { limit: { tif: "Ioc" } } };
      const parts = ticket.target != null ? ["entry", "target", "stop"] : ["entry", "stop"];
      aside(null, ticket);
      doc.trades = [t, ...doc.trades];
      await go(x, t, { cloid: id("entry"), kind: "entry" }, wires.map((o, i) => named(o, id(parts[i]))), "normalTpsl");
      // Looked at again in a moment: one that filled in part has no stop until then.
      if (ticket.market) again = true;
    } catch (err) {
      console.error(`[coach-hl] ${his.instrument}: ${said(err)}`);
    }
  }
  if (doc.short) doc.short = doc.short.filter((id) => calls.has(id));
  await keep();
}

/* ----------------------------------- the test -------------------------------- */

const TEST_COIN = "BTC";
/** Gold trades around the clock. */
const TEST_OTHER = "xyz:GOLD";
/** Dollars: the venue takes nothing under ten. */
const TEST_SIZE = 15;
let testWait = 1_500;
/** For tests. */
export const setTestWait = (ms: number): void => void (testWait = ms);
const until = async <T>(read: () => Promise<T | null | undefined | false>, tries = 8): Promise<T | null> => {
  for (let i = 0; i < tries; i++) {
    const got = await read();
    if (got) return got;
    await new Promise((r) => setTimeout(r, testWait));
  }
  return null;
};

/** Take everything of a coin off the sub-account. True once nothing is left, looked at twice. */
async function clear(x: Pick<Ctx, "sub" | "key">, coin: string): Promise<boolean> {
  let empty = 0;
  return !!(await until(async () => {
    try {
      const { asset, szDecimals } = await hlMarket(coin);
      const a = await readAccount(x.sub);
      const pos = a.positions.find((p) => p.base === coin);
      const orders = a.orders.filter((o) => o.coin === coin);
      if (!pos && !orders.length) return ++empty >= 2;
      empty = 0;
      // The position first: its stop is the last thing to go.
      if (pos) await send(x, hlOrderAction([hlCloseOrder(asset, pos.positionSide === "long", num(pos.quantity), num(pos.markPrice), szDecimals)], "na"));
      else await cancelAll(x, asset, orders.map((o) => o.oid));
    } catch (err) {
      console.error(`[coach-hl] clearing ${coin}: ${said(err)}`);
    }
    return false;
  }));
}

/** The whole way of a trade on the smallest order there is: in with its stop and target, the stop moved, out. Presses of the owner's only. */
async function runTest(): Promise<LiveTest> {
  const doc = (await readHl(true)) ?? emptyHlCoach();
  const test: LiveTest = { at: new Date().toISOString(), state: "running", steps: [] };
  const step = (what: string, ok: boolean, note?: string) => {
    test.steps.push({ what, ok, ...(note ? { note } : {}) });
    if (!ok) throw new Error(what);
  };
  const keep = () => save({ ...doc, test });
  const x = { sub: "", key: "" };

  const round = async (coin: string, mid: number) => {
    const { asset, szDecimals, maxLeverage, onlyIsolated } = await hlMarket(coin);
    step(`${coin} price`, mid > 0);
    const a = await readAccount(x.sub);
    step(`${coin} is free`, !a.positions.some((p) => p.base === coin) && !a.orders.some((o) => o.coin === coin));
    // Kept before anything is sent: a server that takes over clears this coin.
    test.coin = coin;
    test.ms = Date.now();
    await keep();
    const id = (part: string) => cloidOf(x.sub, `test ${coin}`, test.ms!, part);
    const px = (k: number) => hlPrice(mid * k, szDecimals);
    const k = 10 ** szDecimals;
    const size = Math.ceil((TEST_SIZE / mid) * k) / k;
    const one = async (orders: HlOrderWire[], grouping: "na" | "normalTpsl" = "na") => {
      const res = await send(x, hlOrderAction(orders, grouping));
      return hlStatusWord((res?.data?.statuses ?? [])[0]);
    };
    await send(x, hlLeverageAction(asset, !onlyIsolated, Math.min(5, maxLeverage)));
    const [entry, target, stop] = hlPlanOrders(asset, true, { entry: px(1.01), stop: px(0.93), target: px(1.07), size });
    const went = await one([named({ ...entry, t: { limit: { tif: "Ioc" } } }, id("entry")), named(target, id("target")), named(stop, id("stop"))], "normalTpsl");
    step(`${coin} order in`, went.ok, went.ok ? undefined : went.text);
    const on = await until(async () => (await readAccount(x.sub)).positions.find((p) => p.base === coin));
    step(`${coin} filled`, !!on);
    const book = async () => (await readAccount(x.sub)).orders.filter((o) => o.coin === coin);
    const stopIn = await until(async () => (await book()).find((o) => o.cloid === id("stop") && o.isTrigger));
    step(`${coin} stop on the book`, !!stopIn);
    step(`${coin} target on the book`, !!(await until(async () => (await book()).find((o) => o.cloid === id("target") && o.isTrigger))));
    const moved = await one([named(hlExitOrder(asset, true, px(0.94), num(on!.quantity), "sl"), id("moved"))]);
    step(`${coin} stop moved`, moved.ok && !!(await until(async () => (await book()).find((o) => o.cloid === id("moved")))), moved.ok ? undefined : moved.text);
    await cancelAll(x, asset, [stopIn!.oid]);
    step(`${coin} order found by name`, (await orderByName(x.sub, id("entry")))?.status === "filled");
    const out = await one([named(hlCloseOrder(asset, true, num(on!.quantity), num(on!.markPrice) || mid, szDecimals), id("out"))]);
    step(`${coin} closed`, out.ok && !!(await until(async () => !(await readAccount(x.sub)).positions.some((p) => p.base === coin))), out.ok ? undefined : out.text);
    step(`${coin} nothing left`, await clear(x, coin));
    delete test.coin;
  };
  const undo = async () => {
    if (!test.coin) return;
    if (!(await clear(x, test.coin))) {
      test.steps.push({ what: `${test.coin} is still on the account`, ok: false });
      tell(`the test could not close its ${test.coin} order. Close it by hand in Hyperliquid, sub-account Coaches.`);
    }
    delete test.coin;
  };

  try {
    const list = await keyed();
    step("Trading key", list.length > 0, list.length ? undefined : "save the API wallet key on the Hyperliquid account in Settings");
    let hit: Keyed | null = null;
    let approved = false;
    for (const k of list) {
      if (!(await hlAgentApproved(k.wallet, k.key)).ok) continue;
      approved = true;
      const sub = await subOf(k.wallet);
      if (!sub) continue;
      hit = k;
      Object.assign(x, { sub, key: k.key });
      break;
    }
    step("Key approved", approved, approved ? undefined : "Hyperliquid no longer knows it");
    step("Sub-account Coaches", !!hit, hit ? undefined : "make one named Coaches in Hyperliquid");
    if (doc.sub !== x.sub) Object.assign(doc, { ...emptyHlCoach(), risk: doc.risk, sub: x.sub });
    doc.account = hit!.name;
    doc.other = false;
    const a = await readAccount(x.sub);
    doc.equity = a.equity;
    const inSpot = !a.one && a.spot >= 1 ? `${usd(a.spot)} is in its spot balance, move it to perps` : undefined;
    step("Money in Coaches", a.equity.crypto >= TEST_SIZE, a.equity.crypto >= TEST_SIZE ? undefined : inSpot ?? "move USDC there");
    await keep();
    await round(TEST_COIN, (await fetchAllMidsNow())[TEST_COIN]);
    // Stocks, metals and indices stand apart: without them crypto trades all the same.
    try {
      step("Money for stocks and metals", a.equity.other >= TEST_SIZE, a.equity.other >= TEST_SIZE ? undefined : "move USDC to xyz perps in Coaches");
      await round(TEST_OTHER, await otherReader(Date.now()).mid(TEST_OTHER));
      doc.other = true;
    } catch (err) {
      if (test.steps.every((s) => s.ok)) test.steps.push({ what: TEST_OTHER, ok: false, note: said(err) });
      await undo();
    }
    test.state = "passed";
  } catch (err) {
    if (test.steps.every((s) => s.ok)) test.steps.push({ what: "Hyperliquid", ok: false, note: said(err) });
    await undo();
    test.state = "failed";
  }
  await keep();
  return test;
}

/* ---------------------------------- when it runs ----------------------------- */

let loop: ReturnType<typeof setInterval> | null = null;
let soon: ReturnType<typeof setTimeout> | null = null;
let looping = false;
let busy = false;
let failing = 0;
/** One pass. True when it was made, false when another server was in one. */
export async function coachHlTick(now = Date.now()): Promise<boolean> {
  if (!enabled()) return false;
  again = false;
  return (await alone(async () => (await pass(now), true))) === true;
}
function run(): void {
  if (busy) return void wakeCoachHl(1_000);
  busy = true;
  coachHlTick()
    .then(
      () => {
        failing = 0;
      },
      (err) => {
        console.error(`[coach-hl] ${said(err)}`);
        // Five minutes blind with something running is worth a message; every pass is not.
        if (++failing === 15) tell("cannot be read for five minutes. Stops already on the book stay there.");
      },
    )
    .finally(() => {
      busy = false;
      if (again) wakeCoachHl(1_000);
    });
}
/** A pass soon, not at the next of the twenty seconds: a coach's trade was written, or the owner pressed something. Several at once make one. */
export function wakeCoachHl(inMs = 2_000): void {
  if (!looping || soon) return;
  soon = setTimeout(() => {
    soon = null;
    run();
  }, inMs);
  soon.unref();
}
/** On the way out: no new pass, and the one under way is waited for, as it may be sending an order. */
async function sayLeft(): Promise<void> {
  leaving = true;
  stopCoachHl();
  await finished(working);
}
export function startCoachHl(everyMs = 20_000): void {
  if (!lastWords.includes(sayLeft)) lastWords.push(sayLeft);
  looping = true;
  if (loop) clearInterval(loop);
  loop = setInterval(run, everyMs);
  loop.unref();
}
export function stopCoachHl(): void {
  looping = false;
  if (loop) clearInterval(loop);
  if (soon) clearTimeout(soon);
  loop = soon = null;
}

/* ---------------------------------- the page --------------------------------- */

/** The stop and target a trade has without the owner's own: the coach's as they stand, the stop never farther than the one it was sized to. */
async function coachLevels(t: HlTrade): Promise<{ stop: number; target: number | null }> {
  const row = await callSheetStore.get("trades", t.id);
  const c = row ? proprCall({ ...(JSON.parse(row.body) as CoachTrade), id: t.id }) : null;
  const his = c ? shiftCall(c, t.gap ?? 0) : null;
  return { stop: wantedStop({ ...t, mine: undefined, stop: t.ticket.stop }, his, Math.floor(Date.now() / 1000), t.sz!), target: (his && pilotPlan({ ...his, own: undefined })?.target) ?? null };
}

const press = z.object({
  do: z.enum(["test", "start", "stop", "size", "close", "edit", "cut"]),
  id: z.string().max(200).optional(),
  risk: z.number().optional(),
  pct: z.number().min(5).max(95).optional(),
  key: z.string().min(8).max(64).optional(),
  stop: z.number().positive().nullish(),
  target: z.number().positive().nullish(),
  was: z.enum(["resting", "open"]).optional(),
});
/** What the owner pressed, put in the record; the next pass carries it out. A message says why not. */
async function pressed(p: z.infer<typeof press>): Promise<{ message?: string }> {
  const doc = (await readHl(true)) ?? emptyHlCoach();
  const running = doc.trades.some((t) => t.state !== "done");
  const find = (state?: "open") => doc.trades.find((t) => t.id === p.id && t.state !== "done" && (!state || t.state === state));
  if (p.do === "test") {
    if (doc.on || running) return { message: doc.on ? "Stop it first." : "A trade is still running." };
    const t = await runTest();
    return t.state === "passed" ? {} : { message: `Test failed: ${t.steps.filter((s) => !s.ok).map((s) => (s.note ? `${s.what} (${s.note})` : s.what)).join(", ")}` };
  }
  if (p.do === "start") {
    if (doc.on) return {};
    const [acc] = doc.account ? await keyed(doc.account) : [];
    const sub = acc && doc.test?.state === "passed" ? await subOf(acc.wallet) : null;
    if (!sub || sub !== doc.sub) return { message: "The test has to pass on this account first." };
    Object.assign(doc, { on: true, from: Math.floor(Date.now() / 1000) });
  } else if (p.do === "stop") {
    doc.on = false;
  } else if (p.do === "size") {
    if (!p.id || !(p.id in HL_COACHES) || p.risk == null) return { message: "That coach is not traded here." };
    if (p.risk !== 0 && (p.risk < HL_RISK_MIN || p.risk > HL_RISK_MAX)) return { message: `Between ${usd(HL_RISK_MIN)} and ${usd(HL_RISK_MAX)}, or 0 for none.` };
    // For what is sent from here on: an order that is out stays as it is.
    doc.risk = { ...doc.risk, [p.id]: p.risk };
  } else if (p.do === "close") {
    const t = find();
    if (!t) return { message: "That trade is not running." };
    if (p.was && t.state !== p.was) return { message: t.state === "open" ? "It has filled since. Look again." : "Its fill is just being read. Try again in a moment." };
    t.quit = true;
    if (p.was === "resting") t.cancelOnly = true;
  } else if (p.do === "cut") {
    const t = find("open");
    if (!t) return { message: "That trade is not on." };
    if (p.key && t.cuts?.some((k) => k.key === p.key)) return {};
    if (cutWaits(t) || Date.now() - (t.tookAt ?? 0) < 30_000) return { message: "One part is being taken off already." };
    t.cuts = [...(t.cuts ?? []), { at: new Date().toISOString(), pct: p.pct ?? 50, ...(p.key ? { key: p.key } : {}) }];
  } else {
    const t = find();
    if (!t) return { message: "That trade is not running." };
    const mine = { ...t.mine };
    for (const k of ["stop", "target"] as const) {
      if (p[k] === null) delete mine[k];
      else if (p[k] !== undefined) mine[k] = p[k]!;
    }
    const mark = t.state === "open" ? doc.positions?.find((x) => x.coin === t.ticket.coin)?.mark ?? null : null;
    const problem = mineProblem(t, mine, mark);
    if (problem) return { message: problem };
    const his = p.stop === null || p.target === null ? await coachLevels(t) : null;
    if (t.state === "open" && p.stop === null) {
      const to = his!.stop;
      if (mark && (t.ticket.side === "long" ? mark <= to : mark >= to)) return { message: "The stop it would go back to is past the price now. Use Close trade." };
      t.stop = to;
    }
    // Asked for by hand: it goes out on the next pass, not after the wait for the one before.
    if (p.stop !== undefined) delete t.stopSent;
    if (p.target !== undefined) {
      delete t.targetSent;
      delete t.hl.tpNo;
      if (p.target === null && his!.target == null) t.noTarget = "clear";
      else delete t.noTarget;
    }
    if (Object.keys(mine).length) t.mine = mine;
    else delete t.mine;
  }
  await save(doc);
  return {};
}

/** What an act of the chat's would do, for the card the owner presses; or why it cannot be done. */
export async function hlCheck(a: Extract<DeskAct, { do: "hl" }>): Promise<DeskCheck | string> {
  const d = (await readHl()) ?? emptyHlCoach();
  const { act, id, risk, pct, stop, target } = a;
  if (act === "stop") return d.on ? { line: "Coaches on Hyperliquid: no new trades, waiting orders cancelled, open ones keep their stops", button: "Stop", hl: { do: "stop" } } : "It is off already.";
  if (act === "size") {
    if (!id || !(id in HL_COACHES)) return `Traded there are only ${Object.keys(HL_COACHES).join(" and ")}.`;
    if (risk == null || (risk !== 0 && (risk < HL_RISK_MIN || risk > HL_RISK_MAX))) return `Between ${usd(HL_RISK_MIN)} and ${usd(HL_RISK_MAX)}, or 0 for none.`;
    return { line: `${id}: ${usd(risk)} a trade on Hyperliquid, now ${usd(d.risk[id] ?? HL_COACHES[id])}`, button: "Set size", hl: { do: "size", id, risk } };
  }
  const t = d.trades.find((x) => x.id === id && x.state !== "done");
  if (!t) return "No running trade has that id.";
  const name = `${t.ticket.coin} ${t.ticket.side} on Hyperliquid`;
  if (act === "close") return { line: t.state === "open" ? `Close ${name} at the market` : `Cancel the order for ${name}`, button: t.state === "open" ? "Close trade" : "Cancel order", hl: { do: "close", id, was: t.state === "open" ? "open" : "resting" } };
  if (act === "cut") return t.state !== "open" ? "It has not filled yet." : { line: `Take ${pct ?? 50}% off ${name} at the market`, button: "Take off", hl: { do: "cut", id, pct: pct ?? 50 } };
  if (stop === undefined && target === undefined) return "Give a stop or a target.";
  const problem = mineProblem(t, { ...(stop != null ? { stop } : {}), ...(target != null ? { target } : {}) }, t.state === "open" ? d.positions?.find((x) => x.coin === t.ticket.coin)?.mark ?? null : null);
  if (problem) return problem;
  const says = (k: string, v: number | null | undefined) => (v === undefined ? [] : [v === null ? `${k} back to the coach's` : `${k} ${hlWire(v)}`]);
  return { line: `${name}: ${[...says("stop", stop), ...says("target", target)].join(", ")}`, button: "Set", hl: { do: "edit", id, ...(stop === undefined ? {} : { stop }), ...(target === undefined ? {} : { target }) } };
}

/** How it stands, for the chat. */
export async function hlForChat(): Promise<unknown> {
  const d = (await readHl()) ?? emptyHlCoach();
  const row = (t: HlTrade) => {
    const p = t.state === "open" ? d.positions?.find((x) => x.coin === t.ticket.coin) : undefined;
    return { id: t.id, coach: t.source, market: t.ticket.coin, side: t.ticket.side, state: t.state, entry: t.fill ?? t.ticket.entry, stop: t.mine?.stop ?? t.stop, target: t.noTarget ? null : t.mine?.target ?? t.ticket.target, size: p?.qty ?? t.ticket.size, riskDollars: t.ticket.risk, pnlDollars: p?.pnl ?? t.pnl ?? null, ...(t.how ? { how: t.how } : {}) };
  };
  return {
    on: d.on,
    test: d.test?.state ?? "not run",
    stocksAndMetals: !!d.other,
    readAt: d.readAt ? new Date(d.readAt).toISOString() : null,
    moneyDollars: d.equity ?? null,
    riskPerTradeDollars: { ...HL_COACHES, ...d.risk },
    running: d.trades.filter((t) => t.state !== "done").map(row),
    waiting: d.on ? d.waiting ?? [] : [],
    skipped: d.decisions.filter((x) => !x.ticket).slice(0, 10).map(({ id, at, source, instrument, side, why }) => ({ id, at, source, instrument, side, why })),
    closed: d.trades.filter((t) => t.state === "done" && t.filledAt).slice(0, 10).map(row),
  };
}

/** Behind the Call Sheet's door. */
export function registerCoachHlRoutes(app: Express): void {
  app.get("/api/call-sheet/hl-coach", async (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "private, no-cache");
    const d = (await readHl()) ?? emptyHlCoach();
    res.json({ enabled: enabled(), on: d.on, test: d.test ?? null, other: !!d.other, equity: d.equity ?? null, at: d.readAt ?? null, risk: { ...HL_COACHES, ...d.risk }, positions: d.trades.some((t) => t.state === "open") ? d.positions ?? [] : [], trades: d.trades, decisions: d.decisions.filter((x) => !x.ticket), waiting: d.on ? d.waiting ?? [] : [] });
  });
  app.post("/api/call-sheet/hl-coach", async (req: Request, res: Response) => {
    const want = press.safeParse(req.body);
    if (!want.success) return res.status(400).json({ message: "That cannot be read." });
    if (!enabled()) return res.status(409).json({ message: "Switched off on the server." });
    try {
      const done = await until(() => alone(() => pressed(want.data)));
      if (!done) return res.status(409).json({ message: "Busy. Try again." });
      if (done.message) return res.status(409).json(done);
      if (want.data.do !== "test") wakeCoachHl(0);
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ message: said(err) });
    }
  });
}
