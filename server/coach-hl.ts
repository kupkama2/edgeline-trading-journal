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
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { ownOf, postedAtSec } from "@shared/call-sheet-trades";
import type { CoachTrade } from "@shared/call-sheet-view";
import { HL_COACHES, HL_DAY_LOSSES, HL_LEAST, HL_RISK_MAX, HL_RISK_MIN, HL_SUB_NAME, besideCrypto, emptyHlCoach, heldOf, heldPast, hlLeverage, hlFits, hlMissing, hlTarget, pastTarget, pxOrder, pxPosition, sentAs, wholeOf, type HlCoachDoc, type HlHeld, type HlOp, type HlTrade } from "@shared/coach-hl";
import { hlOwnNow, seeHlOwn } from "@shared/hl-own";
import { hlCancelAction, hlCloseOrder, hlExitOrder, hlLeverageAction, hlOrderAction, hlPlanOrders, hlPrice, hlSize, hlStatusWord, hlWire, type HlOrderWire } from "@shared/hl-orders";
import { parseClearinghouseState, type HlOpenOrder } from "@shared/hyperliquid";
import type { DeskAct, DeskCheck } from "@shared/propr-desk";
import { shiftCall, OTHER } from "@shared/propr-other";
import { CLOSE_MS, closeStop, closesTf, ladderZone, movedClose, twoTargets, type CloseTf, NO_PLAN, PROPR_FEE, PROPR_LIMITS, RAN, clearCall, endedSince, gotInAt, hisEntry, proprCall, proprHeld, proprJudge, proprLater, saidSec, takeNow, takeSide, tooOld, triggerOf, waitsFar, withDecision, type ProprBook, type ProprMarket, type ProprTicket } from "@shared/propr";
import { putBack, standing, FIRST_TRIES, cutWaits, livePositions, liveSteps, mineProblem, num, partRisk, stopRisk, zoneWorked, type LiveTest, type PxOrder, type PxPosition } from "@shared/propr-live";
import { firstOf, pilotPlan } from "@shared/pilot";
import { sql } from "./db";
import { fetchAllMidsNow, fetchFrontendOpenOrders, fetchUserFillsSince, hlInfo } from "./hyperliquid";
import { HlExchangeError, HlNoAnswerError, HlNotTakenError, hlAgentApproved, hlExchange, hlMarket } from "./hl-trade";
import { finished, lastWords } from "./last-words";
import { ANEW, FINAL_MS, barsSince, closedSince, closesOf, countedTo, placed, stopWithout, wideStop } from "./propr-live";
import { otherReader } from "./propr-other";
import { open as unseal } from "./secrets";
import { accounts, callSheetStore, storageFor } from "./storage";
import { sendTelegram } from "./telegram";
import { LINE, type AlertChart } from "./alert-chart";
import { marketChart, tradeOn } from "./propr-told";

const LOCK = 7_205_513;
export const coachHlOn = () => process.env.COACH_HL !== "off";
const said = (err: unknown) => String((err as Error)?.message ?? err).slice(0, 200);
const usd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
const tell = (text: string, chart?: AlertChart): void => void sendTelegram(`Hyperliquid coaches: ${text}`, { chart }).catch(() => false);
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
/** What the owner opened there himself, only to be shown: nothing in it holds up a pass. */
function ownOn(doc: HlCoachDoc, acct: Parameters<typeof seeHlOwn>[1], now: number): HlCoachDoc["own"] {
  try {
    return seeHlOwn(doc.own, acct, doc.trades, now, doc.readAt);
  } catch (err) {
    console.error("[coach-hl] own positions:", said(err));
    return doc.own;
  }
}
/** The database session the lock of the work under way hangs on: each knows its own, so none passes on another's. */
const held = new AsyncLocalStorage<number>();
/** Throws once the lock is gone: its connection dropped, and another pass may have acted and saved since. */
const holds = async () => {
  const pid = held.getStore();
  if (pid == null) throw new Error("nothing is done without the lock");
  // Asked on another connection: a query on one that has dropped can bring the whole server down.
  const [row] = await sql<{ mine: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND granted AND classid = 0 AND objid = ${LOCK} AND pid = ${pid}) AS mine`;
  if (!row?.mine) throw new Error("the lock is gone");
};
const save = async (d: HlCoachDoc) => {
  await holds();
  await callSheetStore.set("meta", "hlCoach", JSON.stringify(d), new Date().toISOString());
};

let leaving = false;
const working = new Set<Promise<unknown>>();
/** Run `fn` as the only one doing so, here or on another server; null when another is at it. It goes with the connection, so a server that dies lets go. */
async function alone<T>(fn: () => Promise<T>): Promise<T | null> {
  // One whose connection dropped may still be ending, with its lock free for the taking.
  if (working.size) return null;
  let mine: Promise<unknown> | null = null;
  let dropped = false;
  const work = sql.begin(async (tx) => {
    const [row] = await tx<{ got: boolean; pid: number }[]>`SELECT pg_try_advisory_xact_lock(${LOCK}) AS got, pg_backend_pid() AS pid`;
    if (!row?.got || leaving) return null;
    try {
      return await (mine = held.run(row.pid, fn));
    } finally {
      // The client writes the end of this to the connection, which on one that has dropped throws where nothing can catch it: it is never ended.
      if (dropped) await new Promise(() => {});
    }
  })
    // The connection drops and this is refused at once, while the work goes on: it is let end before another begins here.
    .catch(async (err) => {
      dropped = true;
      await mine?.catch(() => undefined);
      throw err;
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
  /** `total` is the balance as the venue shows it; the others are what new trades may count on. */
  equity: { crypto: number; other: number; one: boolean; total: number };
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
      // An open gain is not money to lose again: it may be gone by the time the others are at their stops.
      const whole = num(raw?.marginSummary?.accountValue);
      return { orders, positions, whole, value: whole - positions.reduce((x, p) => x + Math.max(0, num(p.unrealizedPnl)), 0) };
    }),
  );
  const positions = books.flatMap((b) => b.positions);
  // One balance: the spot side holds it, and the books' own sums mean nothing. An open loss counts, an open gain does not.
  const whole = spot + Math.min(0, positions.reduce((x, p) => x + num(p.unrealizedPnl), 0));
  return { orders: books.flatMap((b) => b.orders), positions, spot: one ? 0 : spot, equity: one ? { crypto: whole, other: whole, one, total: spot + positions.reduce((x, p) => x + num(p.unrealizedPnl), 0) } : { crypto: books[0].value, other: books[1].value, one, total: books[0].whole + books[1].whole } };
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
const namesOf = (sub: string, t: HlTrade): Set<string> => new Set([...["entry", "stop", "target", ...Array.from({ length: t.n }, (_, i) => `more${i + 1}`)].map((p) => cloidOf(sub, t.id, t.at, p)), ...(t.rungs ?? []).flatMap((r) => [r.id, r.stop, ...(r.target ? [r.target] : [])])]);
const named = (o: HlOrderWire, c: string): HlOrderWire => ({ ...o, c });

interface Ctx {
  doc: HlCoachDoc;
  sub: string;
  key: string;
  acct: Account;
  now: number;
}
/** Actions sent by this server: an account read before one of them is not the account now. */
let writes = 0;
/** The one way out: always signed for the sub-account, always with a time it is good for, never without the lock. */
async function send(x: Pick<Ctx, "sub" | "key">, action: unknown, until = Date.now() + good): Promise<any> {
  if (!/^0x[0-9a-f]{40}$/i.test(x.sub)) throw new Error("no sub-account to send to");
  await holds();
  writes++;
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
  // A stop refused while another holds the position is not one refused with none there: only those in a row close it.
  const kind = op.kind === "stop" && !op.bare ? "move" : op.kind;
  const no = ((t.hl.no ??= {})[kind] = ok ? 0 : (t.hl.no![kind] ?? 0) + 1);
  if (!ok) console.error(`[coach-hl] ${name}: ${op.kind} refused, ${why}`);
  if (op.kind === "entry") {
    // Refused is final for this order; one at the price of then that found nobody there is tried again at the price now.
    if (!ok) {
      const how = /immediately match|iocCancel/i.test(why) ? UNFILLED : `refused: ${why}`;
      Object.assign(t, { state: "done", how, closedAt: now, pnl: 0 });
      if (how !== UNFILLED) tell(`${name} was refused: ${why}`, marketChart(t));
    } else if (t.hl.full) tell(`${name} goes out at ${usd(t.ticket.risk)} risk, not ${usd(t.hl.full)}: the money in Coaches covers no more.`, marketChart(t));
    return;
  }
  if (op.kind === "part") {
    if (ok) return;
    // Never there: sent again. Refused: the rest of the zone stands without it.
    if (why === NEVER) t.rungs = t.rungs?.filter((r) => r.id !== op.cloid);
    else {
      (t.hl.parts ??= {})[op.cloid] = { filled: false, cum: 0 };
      tell(`${name}: one of the orders in the zone was refused (${why}). The rest stands.`, marketChart(t));
    }
    return;
  }
  if (op.kind === "stop") {
    if (ok) {
      Object.assign(t, { stop: op.price, stopSent: now, stopQty: op.qty });
      return;
    }
    delete t.stopSent;
    if (!op.bare) {
      if (no < 3) return;
      // Not tried for ever: the one on the book stands, and is the one shown.
      t.hl.stopNo = op.price;
      t.hl.no!.move = 0;
      if (t.mine?.stop != null) {
        const { stop: _, ...rest } = t.mine;
        t.mine = rest;
      }
      tell(`${name}: Hyperliquid refused a stop at ${hlWire(op.price!)} (${why}). It stays at ${hlWire(t.stop)}.`, marketChart(t));
      return;
    }
    if (no === 1) tell(`${name}: its stop was refused (${why}). Trying again.`, marketChart(t));
    // Three times, and nothing holds it: it is closed.
    if (no >= 3) t.how = "its stop was refused";
  } else if (op.kind === "target") {
    if (ok) Object.assign(t, { targetSent: now, hl: { ...t.hl, tp: op.price } });
    else if (no >= 3) {
      t.hl.tpNo = op.price;
      t.hl.no!.target = 0;
      tell(`${name}: Hyperliquid refused the target at ${hlWire(op.price!)}. Its stop stays.`, marketChart(t));
    }
  } else if (op.kind === "reduce") {
    if (ok || no >= FIRST_TRIES) {
      t.took.push(op.at!);
      t.tookAt = now;
      if (ok && op.even != null) t.even = op.even;
      if (!ok) tell(`${name}: a part could not be taken off (${why}). All of it stays on.`, marketChart(t));
      t.hl.no!.reduce = 0;
    }
  } else if (op.kind === "close") {
    if (ok) t.closeSent = { at: now };
    else if (no === 3) tell(`${name}: it cannot be closed (${why}). Close it by hand in Hyperliquid, sub-account Coaches.`, marketChart(t));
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
    const status = ((res?.data?.statuses ?? []) as unknown[])[0];
    const first = hlStatusWord(status);
    // Neither taken nor refused in so many words: asked for by name, like an answer that was lost.
    if (!first.ok && !(status as { error?: unknown } | undefined)?.error) return false;
    settle(x, t, first.ok, first.text);
  } catch (err) {
    if (notTaken(err)) {
      // No connection, or too many requests: no word on the order itself. It is made anew on a later pass.
      console.error(`[coach-hl] ${t.ticket.coin} ${op.kind}: ${said(err)}`);
      delete t.hl.op;
      if (op.kind === "part") t.rungs = t.rungs?.filter((r) => r.id !== op.cloid);
      if (op.kind === "entry") Object.assign(t, { state: "done", how: UNSENT, closedAt: x.now, pnl: 0 });
      await save(x.doc);
      return false;
    }
    if (err instanceof HlNoAnswerError || !(err instanceof HlExchangeError)) {
      console.error(`[coach-hl] ${t.ticket.coin} ${op.kind}: ${said(err)}`);
      return false;
    }
    settle(x, t, false, said(err));
  }
  await save(x.doc);
  return true;
}
/** Whether the venue did nothing with it, for a reason that is not the order's. */
const notTaken = (err: unknown): boolean => err instanceof HlNotTakenError || (err instanceof HlExchangeError && !(err instanceof HlNoAnswerError) && /too many|rate limit|expires ?after|action.*expired/i.test(err.message));
/** Whether what was sent last is known by now, asked where it is not. */
async function known(x: Ctx, t: HlTrade): Promise<boolean> {
  const op = t.hl.op;
  if (!op) return true;
  const got = await orderByName(x.sub, op.cloid);
  if (!got && Date.now() <= op.until + late) return false;
  settle(x, t, !!got && !(/rejected|iocCancel/i.test(got.status) && !(got.cum > 0)), got ? got.status : NEVER);
  await save(x.doc);
  return true;
}

/* ------------------------------- one running trade --------------------------- */

const NEVER = "it never arrived";
const QUIT = "closed by you";
const AWAY = "price went away";
const JOINED = "the coach is in";
const TRIGGER = "waits for his trigger";
const UNFILLED = "did not fill";
/** An order taken back for one of these says nothing of the call: it is looked at afresh. */
const UNSENT = "it could not be sent";
const OFF = "switched off";
const AGAIN = [AWAY, JOINED, TRIGGER, UNFILLED, UNSENT, "the coach changed it"];
/** Of those, the ones that say nothing against the trade: an order that filled while it was being taken back is kept. */
const FOREIGN = "a position of yours is on";
const KEPT_IF_FILLED = [AWAY, JOINED, UNFILLED, OFF, FOREIGN];
/** Passes a position must be missing for before it is taken as closed, and how far apart they count (ms). */
let goneEvery = 10_000;
export const setGoneEvery = (ms: number): void => void (goneEvery = ms);

const unsure = (doc: HlCoachDoc, c: CoachTrade | null | undefined): boolean => !!c && c.status === "planned" && (!!c.condBad || proprHeld(c) || (!!triggerOf(c) && !doc.triggered?.[c.id]) || (!!firstOf(c) && doc.first?.[c.id]?.at == null));

/** `his` is the call as he gave it, `call` in this market's prices. */
async function follow(x: Ctx, t: HlTrade, his: CoachTrade | null, call: CoachTrade | null, px: number): Promise<void> {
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
  const own = [cloidOf(sub, t.id, t.at, "stop"), cloidOf(sub, t.id, t.at, "target")];
  const asleep = new Set(t.hl.end?.filled ? [] : own);
  /** Of those, the ones whose order is gone: the venue's to drop, and in the way if it has not. */
  const spare = new Set(t.hl.end && !t.hl.end.filled ? own : []);
  // The further orders of a zone, each with a stop and target of its own, by the same rule.
  const parts: HlOpenOrder[] = [];
  /** All of them, those gone with what had filled of them: what is on may be theirs alone. */
  const partly: PxOrder[] = [];
  const crowd = t.state === "resting" && x.acct.positions.some((p) => p.base === coin);
  const waits: NonNullable<HlTrade["hl"]["left"]> = [];
  let [rest, added] = [0, 0];
  for (const [i, r] of (t.rungs ?? []).entries()) {
    const kids = [r.stop, ...(r.target ? [r.target] : [])];
    const o = live.find((v) => v.cloid === r.id);
    if (!o && !t.hl.parts?.[r.id]) {
      const got = await orderByName(sub, r.id);
      if (got && ["open", "triggered"].includes(got.status)) return;
      (t.hl.parts ??= {})[r.id] = got ? { filled: got.status === "filled" && got.cum >= got.size * (1 - 1e-9), cum: got.cum } : { filled: false, cum: 0 };
    }
    const was = o ? null : t.hl.parts![r.id];
    let cum = o ? num(pxOrder(o).cumulativeQuantity) : was!.cum;
    // Listed unfilled a moment before a position was seen: asked for by name.
    if (o && crowd && !(cum > 0)) cum = (await orderByName(sub, r.id))?.cum ?? 0;
    if (o) {
      parts.push(o);
      waits.push({ n: i + 1, price: t.ticket.rungs![i].entry, size: o.sz });
      rest += partRisk(t, i) * (o.sz / t.ticket.rungs![i].size);
      partly.push({ ...pxOrder(o), cumulativeQuantity: String(cum) });
    } else partly.push({ orderId: "", intentId: r.id, positionId: null, base: coin, type: "limit", side: long ? "buy" : "sell", positionSide: side, status: was!.filled ? "filled" : "cancelled", quantity: String(t.ticket.rungs![i].size), triggerPrice: null, cumulativeQuantity: String(cum) });
    if (!was?.filled) for (const c of kids) (asleep.add(c), was && spare.add(c));
    if (cum > 0) added++;
  }
  if (t.rungs) {
    if (added > (t.added ?? 0) && t.state === "open") tell(`${name} added to, ${added + 1} of ${t.ticket.rungs!.length + 1} parts in`, tradeOn(t));
    t.added = Math.max(t.added ?? 0, added);
  }
  let pos = x.acct.positions.find((p) => p.base === coin && p.positionSide === side) ?? null;
  if (x.acct.positions.some((p) => p.base === coin) && t.state === "resting" && !(num(entry.cumulativeQuantity) > 0) && !added) {
    // Its order was listed unfilled a moment before: it filled since, or the position is not of its making.
    const got = t.hl.end ? null : await orderByName(sub, first);
    if (got && got.cum > 0) entry = { ...entry, cumulativeQuantity: String(got.cum), status: got.cum >= got.size * (1 - 1e-9) ? "filled" : entry.status };
    else {
      pos = null;
      if (!t.how) tell(`${name}: a position is on in Coaches that no coach's order made. His order is taken back.`, marketChart(t));
      t.how = FOREIGN;
    }
  }
  const qty = num(pos?.quantity);
  // Price at his target is not his exit. What of the entry still waits is another matter: it is for a move that is over.
  const ended = !!call && call.status !== "planned" && call.status !== "open";
  if (call && pos) call = heldPast(call);

  const exits = live.filter((o) => o.isTrigger && o.reduceOnly && o.side === (long ? "A" : "B"));
  const ours = exits.filter((o) => o.cloid && names.has(o.cloid) && !asleep.has(o.cloid));
  // One for all of it that we did not send is the owner's, put there in Hyperliquid's own app: it stands from then on, as one set on the page does.
  // Under a position that is not his trade they are none of its business, and are never touched.
  const theirs = t.state === "resting" && !pos ? [] : exits.filter((o) => !(o.cloid && names.has(o.cloid)) && o.triggerPx != null && (o.isPositionTpsl || o.sz >= qty * (1 - 1e-9)));
  if (pos) {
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
  // The parts of a zone, which the shared rules tell by name. What came with one still waiting goes with it.
  listed.push(...partly);

  if (pos || t.state !== "open") delete t.gone;
  else if (now - (t.hl.goneAt ?? 0) >= goneEvery) {
    t.gone = (t.gone ?? 0) + 1;
    t.hl.goneAt = now;
  }
  // He asked for its order to be cancelled, and it has filled: it is a trade now, kept with its stop. What still rests of it goes.
  if (t.cancelOnly && (pos || added || num(entry.cumulativeQuantity) > 0)) {
    delete t.cancelOnly;
    delete t.quit;
    delete t.how;
    t.noMore = true;
    tell(`${name} filled before it could be cancelled. It is on, with its stop.`, marketChart(t, true));
  }
  if (t.quit && t.state === "open") t.how ??= QUIT;
  if (t.state === "resting" && pos && KEPT_IF_FILLED.includes(t.how ?? "")) delete t.how;
  // Still on the book: the reason it was to be taken back for is asked anew.
  if (t.state === "resting" && !pos && entry.status === "open" && t.how !== FOREIGN) delete t.how;
  const joined = t.state === "resting" && call?.status === "open" && !t.ticket.market && !t.ticket.rungs && now - t.at > 60_000 ? JOINED : null;
  const away = px > 0 && !t.ticket.market && Math.abs(px - t.ticket.entry) > PROPR_LIMITS.leave * px ? AWAY : null;
  const off = (t.quit || t.noMore ? QUIT : null) ?? (t.how === FOREIGN ? FOREIGN : null) ?? (doc.on ? null : OFF) ?? (ended && call?.status === "open" ? "the coach is out" : null) ?? (t.state === "resting" ? (call && call.status !== "planned" && call.status !== "open" ? "the coach is out" : null) ?? (!t.forced && unsure(doc, his) ? TRIGGER : null) ?? joined ?? away : null);
  // What of its orders may still fill, to the stop in force: the rest of the first, the parts waiting, and those yet to be sent.
  const left = entry.status === "open" ? Math.max(0, num(entry.quantity) - num(entry.cumulativeQuantity)) : 0;
  const unsent = off || t.how || t.hl.noParts ? [] : (t.ticket.rungs ?? []).slice(t.rungs?.length ?? 0);
  t.rest = Math.round((rest + left * (Math.abs(t.ticket.entry - t.stop) + t.ticket.entry * 2 * PROPR_FEE) + unsent.reduce((v, r) => v + r.size * (Math.abs(r.entry - t.stop) + r.entry * 2 * PROPR_FEE), 0)) * 100) / 100;
  t.hl.left = [
    ...(left > 0 ? [{ n: 0, price: t.ticket.entry, size: left }] : []),
    ...waits,
    ...unsent.map((r, i) => ({ n: (t.rungs?.length ?? 0) + i + 1, price: r.entry, size: r.size })),
  ];
  const oids = (list: string[]) => list.filter(Boolean).map(Number);
  const make = () => cloidOf(sub, t.id, t.at, `more${++t.n}`);
  const close = async (why: string) => {
    t.how = why;
    if (!pos || now - (t.closeSent?.at ?? 0) < 5_000) return;
    const c = make();
    await go(x, t, { cloid: c, kind: "close", qty }, [named(hlCloseOrder(asset, long, qty, num(pos.markPrice) || px, sz), c)]);
  };

  /* The coach who is out on a candle's close: the book holds the wider stop, and his rule is watched here. */
  if (call && !t.soft && t.state === "open" && t.mine?.stop == null) {
    const wide = wideStop(call, t.ticket, t.gap, sz);
    if (wide) {
      t.soft = wide;
      // One brought nearer than his price already stays where it is.
      if (same(t.stop, hlPrice(wide.price, sz))) t.stop = wide.hard;
    }
  }
  const moved = t.soft && call ? movedClose(call, t.soft, t.mine?.stop == null ? t.stop : null, now) : null;
  if (moved) t.soft = { ...moved, hard: hlPrice(moved.hard, sz) };
  if (t.soft && t.state === "open" && !t.how && t.mine?.stop == null) {
    const tf = t.soft.tf as CloseTf;
    const last = (await closesOf(coin, tf, 1, now)).at(-1);
    if (last != null && closedSince(coin, tf, 1, Math.max(t.filledAt ?? now, t.soft.from ?? 0)) >= 1 && (long ? last < t.soft.price : last > t.soft.price)) t.how = `${tf} close ${long ? "below" : "above"} ${hlWire(t.soft.price)}`;
  }

  /* The rest of a zone, once its first order is in: each part with its own stop and target, so none is ever on without. */
  const more = t.hl.noParts ? [] : t.ticket.rungs ?? [];
  if ((t.rungs?.length ?? 0) < more.length && ([OFF, QUIT, FOREIGN].includes(off ?? "") || (pos && (off || t.how)))) t.hl.noParts = true;
  const begun = t.state === "resting" && !pos ? entry.status === "open" : !!pos && (!!t.hl.end?.filled || !!t.stopSent);
  if ((t.rungs?.length ?? 0) < more.length && begun && !off && !t.how && !t.cancelOnly && px > 0 && (long ? px > t.stop : px < t.stop)) {
    for (const r of more.slice(t.rungs?.length ?? 0)) {
      const [id, stop, target] = [make(), make(), make()];
      (t.rungs ??= []).push({ id, stop, ...(t.ticket.target != null ? { target } : {}) });
      const wires = hlPlanOrders(asset, long, { entry: r.entry, size: r.size, stop: t.stop, target: t.ticket.target }, sz);
      if (!(await go(x, t, { cloid: id, kind: "part" }, wires.map((o, i) => named(o, (t.ticket.target != null ? [id, target, stop] : [id, stop])[i])), "normalTpsl"))) return;
    }
    // Looked at again with them on the book.
    again = true;
    return;
  }

  // The target is looked after below, so the shared rules are asked without one.
  const asked = { ...t, sends: [], mine: t.mine?.stop != null ? { stop: t.mine.stop } : undefined, noTarget: undefined };
  const steps = liveSteps(asked, call, entry, listed, pos, sz, now, off, new Set(), call ? gotInAt(call, now) ?? undefined : undefined);
  let out = false;
  // Sold already while the rest of its order still waited: that must not buy it back.
  if (t.state === "open" && !pos && t.qty) await cancelAll(x, asset, [...oids(entry.status === "open" ? [entry.orderId] : []), ...parts.map((o) => o.oid)]);
  for (const s of steps) {
    if (s.do === "cancel") {
      if (s.why) t.how = s.why;
      await cancelAll(x, asset, oids(s.orders));
    } else if (s.do === "opened") {
      Object.assign(t, { state: "open", filledAt: now, positionId: coin, how: t.quit ? QUIT : undefined, qty: qty || undefined, fill: num(pos?.entryPrice) || undefined });
      tell(`${name} filled at ${hlWire(Number((t.fill ?? t.ticket.entry).toPrecision(6)))}, stop ${hlWire(t.stop)}`, tradeOn(t));
      if (t.quit) return void (await save(doc));
    } else if (s.do === "stop") {
      // One that covers only some of it is none for the rest.
      const covered = [...ours, ...theirs].filter((o) => !/take/i.test(o.orderType)).reduce((v, o) => v + (o.isPositionTpsl ? qty : o.sz), 0);
      const bare = s.bare || covered < qty * (1 - 1e-9);
      if (!bare && s.price === t.hl.stopNo) continue;
      // Refused where it was moved to, with some of it held by nothing: where it stood before, for all of it.
      const price = bare && !s.bare && (t.hl.no?.stop ?? 0) > 0 ? t.stop : s.price;
      const c = make();
      const sent = await go(x, t, { cloid: c, kind: "stop", price, qty: s.qty, bare }, [named(hlExitOrder(asset, long, price, s.qty, "sl", sz), c)]);
      if (bare && !t.stopSent) soonAgain = true;
      if (!sent) return;
      if (t.how) return close(t.how);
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
      if (t.filledAt) tell(`${name} closed, ${usd(pnl)}${s.how === "stop or target" ? "" : ` (${s.how})`}`, tradeOn(t));
    }
  }
  if (out || !pos || t.state !== "open" || t.how || t.hl.op) return;
  // Those that came with an entry which did not fill whole are the venue's to drop. Left on the book, they are for another size.
  if (spare.size) await cancelAll(x, asset, live.filter((o) => o.cloid && spare.has(o.cloid)).map((o) => o.oid));

  /* Its target: the owner's, or the coach's as he has it now. */
  const plan = call && (call.status === "open" || call.status === "planned") ? pilotPlan({ ...call, own: undefined }) : null;
  // The owner took his own away and the coach has none: there is none.
  // With two targets some comes off at the first (the shared rules do that), and what is on the book is for the last.
  const his2 = t.ticket.part == null ? plan?.target : (call && twoTargets(call)?.last) ?? t.ticket.target;
  const past = pastTarget(t.source);
  const to = past ? t.mine?.target ?? null : t.noTarget && t.mine?.target == null && plan?.target == null ? null : hlTarget(t, his2);
  const want = to == null ? null : hlPrice(to, sz);
  const tps = [...ours, ...theirs].filter((o) => /take/i.test(o.orderType));
  if (past && t.mine?.target == null && t.ticket.target != null) t.ticket = { ...t.ticket, target: null };
  if (want == null) return past || t.noTarget ? cancelAll(x, asset, tps.map((o) => o.oid)) : undefined;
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
  await go(x, t, { cloid: c, kind: "target", price: want, qty }, [named(hlExitOrder(asset, long, want, qty, "tp", sz), c)]);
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

/** What a call is sent as, at `share` of the coach's dollars, or why it is not. */
async function judge(x: Ctx, his: CoachTrade, c: CoachTrade, m: ProprMarket | null, book: ProprBook, gap?: number, share = 1): Promise<{ ticket: ProprTicket | null; why: string | null; wide?: ReturnType<typeof wideStop> }> {
  const { doc, now } = x;
  // The owner's dollars, whatever the market: the shared rules take a smaller share on some, which is undone here. Half when a price was worked out stands.
  const rate = m?.other && !clearCall(c) ? OTHER.risk : PROPR_LIMITS.risk;
  const size = ((doc.risk[String(his.source)] ?? 0) * share) / rate;
  const posted = saidSec(his) ?? 0;
  // Through its entry after his first step, in or not: from there the stop ends it.
  const step = doc.first?.[his.id];
  const given = pilotPlan(his);
  const asked = given ? `${given.side} ${given.entry}` : "";
  const at = (beyond = false) => proprJudge(c, m, size, book, now, 1, brokeFor(doc, his), 1, { beyond, inAt: gotInAt(his, now) ?? undefined, through: !!step?.through && step.through === asked });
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
  if (step?.at != null && (long ? m.mid > plan.entry : m.mid < plan.entry)) step.through = asked;
  if (!j.ticket) return j;
  // Out on a candle's close: its stop on the book is the wider one, so what it may lose is counted to there.
  const wide = m.other ? null : wideStop(c, j.ticket, gap, m.szDecimals);
  const gaveAt = postedAtSec(his) == null ? (posted + 86_400) * 1000 : posted * 1000;
  if (c.status === "open") {
    // He is in, and it is read only now, hours later perhaps: over if price has been to its stop or its target since.
    const own = gotInAt(his, now);
    const since = Math.min(now, own ?? Math.max(gaveAt, Date.parse(String(his.openedAt ?? "")) || 0));
    const bars = await barsSince(m.coin, since, now);
    if (!bars) return no("no live price");
    const after = bars.filter((b) => (own != null ? b.t + CLOSE_MS["15m"] : b.t) > since);
    const soft = wide && closeStop(c);
    const out = (b: (typeof after)[number]) => {
      const hard = soft ? soft.hard : plan.stop;
      const end = b.t + CLOSE_MS["15m"];
      return (long ? b.l <= hard : b.h >= hard) || (!!soft && end <= now - FINAL_MS && closesTf(end, soft.tf) && (long ? b.c < soft.price : b.c > soft.price));
    };
    if (after.some(out)) return no("price has been to the stop");
    if (plan.target != null && after.some((b) => (long ? b.h >= plan.target! : b.l <= plan.target!))) return no("price has been to the target");
  } else if (now - posted * 1000 > 20 * 60_000) {
    // It may be read hours after he gave it: over if price has been to its entry and then to its stop or target.
    const since = Math.max(gaveAt, Date.parse(String(ownOf(his).editedAt ?? "")) || 0);
    if (now - since > 50 * 86_400_000) return no("seen too late");
    const bars = await barsSince(m.coin, since, now);
    if (!bars) return no("no live price");
    const ended = endedSince(bars.filter((b) => b.t + CLOSE_MS["15m"] > since), plan, triggerOf(c));
    if (ended) return no(`price has been to the ${ended}`);
  }
  return wide ? { ...j, ticket: { ...j.ticket, risk: countedTo(j.ticket, wide.hard) }, wide } : j;
}

/** What the trades on or waiting hold of the money a market draws on. */
const heldBy = (x: Pick<Ctx, "doc" | "acct">, coin: string) =>
  x.doc.trades
    .filter((t) => t.state !== "done" && (x.acct.equity.one || besideCrypto(t.ticket.coin) === besideCrypto(coin)))
    .map((t) => {
      const on = num(x.acct.positions.find((p) => p.base === t.ticket.coin)?.quantity);
      // Resting, it counts whole; on, what is on, to the stop in force.
      const now = (on || t.ticket.size) * t.ticket.entry;
      return t.state === "open" ? heldOf(t, stopRisk(t, on || null) + (t.rest ?? 0), t.rest ? Math.max(now, wholeOf(t.ticket)) : now) : heldOf(t, t.ticket.risk, wholeOf(t.ticket));
    });

/** Whether a market is taken on the margin all trades share. */
const sharedOn = (doc: HlCoachDoc, venue: { onlyIsolated?: boolean }, coin: string, now: number): boolean => !venue.onlyIsolated && !(now - (doc.alone?.[coin] ?? 0) < 7 * 86_400_000);
/** The largest part of a trade the money covers, no less than half of it; null when not even that. */
async function cutToFit<T extends { ticket: ProprTicket | null }>(equity: number, held: HlHeld[], asks: (k: ProprTicket) => HlHeld, ticket: ProprTicket, size: (of: number) => T | Promise<T>): Promise<T | null> {
  for (let of = Math.round(hlFits(equity, held, asks(ticket)) * 100); of >= HL_LEAST * 100; of--) {
    const at = await size(of / 100);
    // Few lots, rounded down: under the least it is taken at. A cent is the rounding of the dollars.
    if (!at.ticket || at.ticket.risk < ticket.risk * HL_LEAST - 0.01) return null;
    if (hlMissing(equity, held, asks(at.ticket)) === 0) return at;
  }
  return null;
}
/** What is on or rests on each coin, whoever put it there: one trade a coin. */
function takenOn(x: Pick<Ctx, "doc" | "acct">): ProprBook {
  const book: ProprBook = { openRisk: 0, margin: 0, day: 0, sides: new Map() };
  for (const p of x.acct.positions) takeSide(book, p.base, p.positionSide === "short" ? "short" : "long");
  for (const o of x.acct.orders) if (!o.reduceOnly) takeSide(book, o.coin, o.side === "B" ? "long" : "short");
  for (const t of x.doc.trades) if (t.state !== "done") takeSide(book, t.ticket.coin, t.ticket.side);
  return book;
}

let again = false;
/** A position has no stop that is known to be on: looked at again in seconds, a few times in a row, then at the loop's pace. */
let soonAgain = false;
let hurried = 0;
async function pass(now: number, force?: Forced): Promise<void> {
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
    doc.test = { ...doc.test!, state: "failed", coin: clean ? undefined : coin, steps: [...doc.test!.steps, { what: "Server restarted", ok: false }] };
    if (!clean) tell("the test could not close its order. Close it by hand in Hyperliquid, sub-account Coaches.", { coin });
    await save(doc);
    if (!doc.on && !running().length) return;
  }
  let before = JSON.stringify(doc);
  let readAs = -1;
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
    if ((doc.risk[String(c.source)] ?? 0) > 0 || followed.has(r.id) || r.id === force?.id) calls.set(r.id, proprCall(c));
  }
  upkeep(doc, calls, now);

  const read = otherReader(now);
  let all: Promise<Record<string, number>> | null = null;
  const mid = async (coin: string) => (await (all ??= fetchAllMidsNow()))[coin];
  const priceOf = (coin: string) => (besideCrypto(coin) ? read.mid(coin) : mid(coin)).catch(() => 0);

  const readNow = async () => {
    x.acct = await readAccount(x.sub);
    readAs = writes;
    doc.positions = livePositions(x.acct.positions);
    doc.own = ownOn(doc, x.acct, now);
    doc.equity = x.acct.equity;
    doc.readAt = now;
  };
  // With nothing running too, now and then: the page shows what is there.
  if (running().length || now - (doc.readAt ?? 0) > 5 * 60_000) await readNow();
  if (running().length) {
    for (const t of running()) {
      const c = calls.get(t.id);
      try {
        await follow(x, t, c ?? null, c ? shiftCall(c, t.gap ?? 0) : null, (await priceOf(t.ticket.coin)) || 0);
        delete t.hl.blind;
      } catch (err) {
        // One trade's trouble must not leave the others unwatched.
        console.error(`[coach-hl] ${t.ticket.coin}: ${said(err)}`);
        await holds();
        if ((t.hl.blind = (t.hl.blind ?? 0) + 1) === 15) tell(`${t.ticket.coin} ${t.ticket.side} could not be looked after for five minutes (${said(err)}). Its stop on the book stays.`, marketChart(t));
      }
    }
    await keep();
  }
  // Taken back for a reason that passes: the call is looked at afresh.
  // A refusal was told as it came.
  for (const t of putBack(doc, (t) => AGAIN.includes(t.how ?? ""))) if (!t.how?.startsWith("refused: ")) tell(`${t.ticket.coin} ${t.ticket.side}, sent by you, is off: ${t.how}`, marketChart(t));
  const back = doc.trades.filter((t) => t.state === "done" && !t.forced && !t.filledAt && !t.quit && AGAIN.includes(t.how ?? ""));
  for (const t of back) if (t.how === UNFILLED) (doc.unfilled ??= {})[t.id] = (doc.unfilled[t.id] ?? 0) + 1;
  if (back.length) {
    doc.trades = doc.trades.filter((t) => !back.includes(t));
    doc.decisions = doc.decisions.filter((d) => !back.some((t) => t.id === d.id));
  }
  if (doc.on) await take(x, calls, mid, read, keep, async () => {
      // As read for this pass, unless something was sent since.
      if (!x.acct || readAs !== writes) await readNow();
    }, force);
  else doc.waiting = [];
  // Finished trades are kept to a length; a running one always is.
  let done = 0;
  doc.trades = doc.trades.filter((t) => t.state !== "done" || ++done <= 300);
  await keep();
}

/** One call the owner pushes through, whatever kept it out, for this pass alone. `no` says in the end why it was not sent. */
interface Forced {
  id: string;
  risk: number;
  key: string;
  no?: string;
}
/** The farthest a call may go in from the stop the book will hold, as a share of the price: `from` its entries, or those given. */
function stopAway(his: CoachTrade, from?: number[]): number {
  const plan = pilotPlan(his)!;
  const hard = closeStop(his)?.hard ?? plan.stop;
  return Math.max(...(from ?? [plan.entry, ladderZone(his)?.near ?? plan.entry]).map((p) => Math.abs(p - hard) / p));
}
/** The same for one pushed through at the price now. */
const takeAway = (his: CoachTrade, mid: number) => (mid > 0 ? Math.max(stopAway(his), stopAway(his, [mid])) : stopAway(his));

/** The new calls: each sent, put aside with its reason, or left waiting. With `force` that one call and no other. */
async function take(x: Ctx, calls: Map<string, CoachTrade>, mid: (coin: string) => Promise<number>, read: ReturnType<typeof otherReader>, keep: () => Promise<void>, account: () => Promise<void>, force?: Forced): Promise<void> {
  const { doc, now } = x;
  // Put aside, and it says enough now, or the coach has got in since: looked at once more.
  if (!force) doc.decisions = doc.decisions.filter((d) => {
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
  const all = Array.from(calls.values()).map((c) => ({ c, posted: saidSec(c) }));
  const fresh = force ? all.filter((v): v is { c: CoachTrade; posted: number } => v.c.id === force.id && v.posted != null) : all
    // Only what he says from when it was switched on: a new call, or an entry into a plan of before.
    .filter((v): v is { c: CoachTrade; posted: number } => v.posted != null && !seen.has(v.c.id) && v.c.wallet !== true && (doc.risk[String(v.c.source)] ?? 0) > 0 && (v.posted >= doc.from || (hisEntry(v.c, now) && gotInAt(v.c, now)! >= doc.from * 1000)) && !tooOld(v.c, v.posted * 1000, now, gotInAt(v.c, now) ?? undefined))
    .sort((a, b) => b.posted - a.posted);
  const waiting: NonNullable<HlCoachDoc["waiting"]> = force ? [] : (doc.waiting = []);
  for (const { c: his } of fresh) {
    try {
      const plan0 = pilotPlan(his);
      const wait = (cond?: string, offBy?: number) => {
        if (force) return void (force.no = cond ?? "no live price");
        if (plan0) waiting.push({ id: his.id, source: String(his.source ?? ""), instrument: his.instrument, side: plan0.side, entry: plan0.entry, ...(offBy == null ? {} : { off: Math.round(offBy * 1000) / 1000 }), ...(cond ? { cond } : {}) });
      };
      const aside = (why: string | null, ticket: ProprTicket | null = null) => {
        // The call stays as it was.
        if (force && !ticket) return void (force.no = why ?? "not a call to trade");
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
      // From the first price it may be in at to the stop the book will hold.
      const away = stopAway(his);
      const market = async (coin: string, price: (coin: string) => Promise<number>, fee?: number): Promise<ProprMarket | null> => {
        try {
          const m = await hlMarket(coin);
          const mid = await price(m.coin);
          // Pushed through, it goes in at the price now, which may be farther from the stop than any entry of his.
          return { coin: m.coin, szDecimals: m.szDecimals, mid, leverage: hlLeverage(m.maxLeverage, force ? takeAway(his, mid) : away), ...(fee == null ? {} : { other: { fee } }) };
        } catch (err) {
          if (err instanceof HlExchangeError) return null;
          throw err;
        }
      };
      const on = await placed(doc, his, mid, read, now, { market, other: !!doc.other, ...(force ? { now: true as const } : {}) });
      if ("waits" in on) {
        wait(on.cond ?? (doc.other || on.off != null ? undefined : "its market is not switched on"), on.off);
        continue;
      }
      const { c, market: m, gap } = on;
      if (!force && m && waitsFar(c, m.mid)) {
        wait(undefined, Math.abs((c.entry as number) - m.mid) / m.mid);
        continue;
      }
      await account();
      /** What it goes out as at `of` of its dollars: by the rules, or as the owner pushes it through. */
      const size = async (of = 1): Promise<Awaited<ReturnType<typeof judge>>> => {
        if (!force) return judge(x, his, c, m, book, gap, of);
        const j = takeNow(c, m, force.risk * of, book, now);
        return j.ticket && m && !m.other ? { ...j, wide: wideStop(c, j.ticket, gap, m.szDecimals) } : j;
      };
      // One trade a coin: whatever is on or rests there keeps another out, whoever put it there.
      const book = takenOn(x);
      const full = await size();
      const { why } = full;
      let { ticket, wide } = full;
      if (!force && why === "waits for a breakout" && !triggerOf(c) && !firstOf(c) && !brokeFor(doc, his)) (doc.broke ??= {})[his.id] = { side: plan0.side, entry: plan0.entry };
      if (proprLater(why)) {
        wait(why!);
        continue;
      }
      if (!force && ticket?.market && (doc.unfilled?.[his.id] ?? 0) >= 5) {
        aside(UNFILLED);
        continue;
      }
      if (!ticket || !m) {
        aside(why);
        continue;
      }
      // The same zone told again is not worked a second time once the first is over.
      const zone = ticket.rungs && ownOf(his).hold !== false ? ladderZone(c) : null;
      if (zone && zoneWorked(doc, { id: his.id, source: String(his.source ?? ""), posted: saidSec(his)! * 1000, coin: ticket.coin, side: ticket.side, zone }, (id) => calls.has(id))) {
        wait("held: this zone was worked already");
        continue;
      }
      const midnight = Math.floor(now / 86_400_000) * 86_400_000;
      const lost = doc.trades.reduce((v, t) => v + (t.state === "done" && (t.closedAt ?? 0) >= midnight ? t.pnl ?? 0 : 0), 0);
      // With every coach at nothing a call still goes by the owner's own press: the usual sizes say what a day may lose.
      if (lost <= -HL_DAY_LOSSES * (Math.max(0, ...Object.values(doc.risk)) || Math.max(...Object.values(HL_COACHES)))) {
        wait(`${usd(lost)} today: nothing new until midnight UTC`);
        continue;
      }
      const venue = await hlMarket(m.coin);
      // Shared margin at the most the market gives, so that little is tied up: what stands behind a position is the whole
      // balance, and that every stop can be hit is reckoned below. On its own margin it has to reach its own stop.
      const cross = sharedOn(doc, venue, m.coin, now);
      const levered = () => (cross ? venue.maxLeverage : m.leverage ?? 1);
      const equity = besideCrypto(m.coin) ? x.acct.equity.other : x.acct.equity.crypto;
      const held = heldBy(x, m.coin);
      const asks = (k: ProprTicket): HlHeld => ({ coin: m.coin, notional: wholeOf(k), risk: k.risk, leverage: levered(), max: venue.maxLeverage, own: !cross });
      const missing = hlMissing(equity, held, asks(ticket));
      let whole: number | undefined;
      if (missing > 0) {
        // The size that fits, by the owner's choice: a smaller trade now, not a full one that is missed. Rounded to the
        // market's lots it can come out a little over its share: a hundredth less then.
        const fits = await cutToFit(equity, held, asks, ticket, size);
        if (!fits?.ticket) {
          // A lot and a hundredth over half: rounded down it has to be half still, so that what is told is enough.
          const lot = 10 ** -venue.szDecimals / Math.min(ticket.size, ...(ticket.rungs ?? []).map((r) => r.size));
          const half = Math.min(1, Math.ceil((HL_LEAST + lot) * 100) / 100 + 0.01);
          const least = hlMissing(equity, held, { ...asks(ticket), notional: wholeOf(ticket) * half, risk: ticket.risk * half });
          wait(`needs $${missing} more in Coaches${least && least < missing ? `, $${least} for half` : ""}`);
          if (!force && !doc.short?.includes(his.id)) {
            const { entry } = ticket;
            const planned = () => ({ lines: [{ price: entry, color: LINE.waiting, label: "PLAN", dashed: true }] });
            doc.short = [his.id, ...(doc.short ?? [])].slice(0, 50);
            tell(`${ticket.coin} ${ticket.side} waits: it needs $${missing} more in the sub-account Coaches${least && least < missing ? `, or $${least} for half of it` : ""}.`, { coin: ticket.coin, draw: planned });
          }
          continue;
        }
        whole = ticket.risk;
        ticket = fits.ticket;
        wide = fits.wide;
      }
      // Set while nothing is on the coin. Said twice it is the same, so a lost answer only means the next pass says it again.
      try {
        await send(x, hlLeverageAction(venue.asset, cross, levered()));
      } catch (err) {
        if (notTaken(err) || err instanceof HlNoAnswerError || !(err instanceof HlExchangeError)) throw err;
        // Some markets take no shared margin, whatever their listing says: reckoned anew on its own, on the next pass.
        if (cross && /cross|isolated/i.test(said(err))) {
          (doc.alone ??= {})[m.coin] = now;
          again = true;
          wait(force ? "its margin is its own. Press again" : "its margin is its own");
          continue;
        }
        // No word on the trade itself: asked again on the next pass.
        console.error(`[coach-hl] ${ticket.coin} leverage: ${said(err)}`);
        wait(`refused: ${said(err)}`);
        continue;
      }
      ticket = sentAs(his, ticket);
      const at = Date.now();
      const id = (part: string) => cloidOf(x.sub, his.id, at, part);
      const t: HlTrade = { id: his.id, source: String(his.source ?? ""), instrument: his.instrument, ticket, leverage: levered(), sz: m.szDecimals, ...(gap ? { gap } : {}), at, posted: saidSec(his)! * 1000, plan: { entry: pilotPlan(c)!.entry, stop: pilotPlan(c)!.stop }, state: "resting", stop: wide ? wide.hard : ticket.stop, ...(wide ? { soft: wide } : {}), took: [], sends: [], n: 0, hl: { asset: venue.asset, max: venue.maxLeverage, ...(cross ? {} : { own: true as const }), ...(whole ? { full: whole } : {}) } };
      const mine = { ...(his.stopBy === "you" ? { stop: ticket.stop } : {}), ...(his.targetBy === "you" && ticket.target != null ? { target: ticket.target } : {}) };
      if (Object.keys(mine).length) t.mine = mine;
      if (force) {
        t.forced = { key: force.key, ...standing(doc, his.id) };
        // An order of it that never filled gives way: one record a call.
        doc.trades = doc.trades.filter((v) => v.id !== his.id);
        if (doc.waiting) doc.waiting = doc.waiting.filter((w) => w.id !== his.id);
      }
      const wires = hlPlanOrders(venue.asset, ticket.side === "long", { ...ticket, stop: t.stop }, m.szDecimals);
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
      if (force) force.no = said(err);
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
    const [entry, target, stop] = hlPlanOrders(asset, true, { entry: px(1.01), stop: px(0.93), target: px(1.07), size }, szDecimals);
    const went = await one([named({ ...entry, t: { limit: { tif: "Ioc" } } }, id("entry")), named(target, id("target")), named(stop, id("stop"))], "normalTpsl");
    step(`${coin} order in`, went.ok, went.ok ? undefined : went.text);
    const on = await until(async () => (await readAccount(x.sub)).positions.find((p) => p.base === coin));
    step(`${coin} filled`, !!on);
    const book = async () => (await readAccount(x.sub)).orders.filter((o) => o.coin === coin);
    const stopIn = await until(async () => (await book()).find((o) => o.cloid === id("stop") && o.isTrigger));
    step(`${coin} stop on the book`, !!stopIn);
    step(`${coin} target on the book`, !!(await until(async () => (await book()).find((o) => o.cloid === id("target") && o.isTrigger))));
    const moved = await one([named(hlExitOrder(asset, true, px(0.94), num(on!.quantity), "sl", szDecimals), id("moved"))]);
    step(`${coin} stop moved`, moved.ok && !!(await until(async () => (await book()).find((o) => o.cloid === id("moved")))), moved.ok ? undefined : moved.text);
    await cancelAll(x, asset, [stopIn!.oid]);
    step(`${coin} order found by name`, (await orderByName(x.sub, id("entry")))?.status === "filled");
    const out = await one([named(hlCloseOrder(asset, true, num(on!.quantity), num(on!.markPrice) || mid, szDecimals), id("out"))]);
    step(`${coin} closed`, out.ok && !!(await until(async () => !(await readAccount(x.sub)).positions.some((p) => p.base === coin))), out.ok ? undefined : out.text);
    step(`${coin} nothing left`, await clear(x, coin));
    delete test.coin;
  };
  /** Take off what a failed round left. False when it is still there: the next test begins with it. */
  const undo = async (): Promise<boolean> => {
    if (!test.coin || (await clear(x, test.coin))) return (delete test.coin, true);
    test.steps.push({ what: `${test.coin} is still on the account`, ok: false });
    tell(`the test could not close its ${test.coin} order. Close it by hand in Hyperliquid, sub-account Coaches.`, { coin: test.coin });
    return false;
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
    // Left on by a test before this one.
    test.coin = doc.test?.coin;
    if (!(await undo())) throw new Error("not clear");
    doc.account = hit!.name;
    doc.other = false;
    const a = await readAccount(x.sub);
    doc.equity = a.equity;
    const inSpot = !a.equity.one && a.spot >= 1 ? `${usd(a.spot)} is in its spot balance, move it to perps` : undefined;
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
      if (!(await undo())) throw err;
    }
    test.state = "passed";
  } catch (err) {
    if (test.steps.every((s) => s.ok)) test.steps.push({ what: "Hyperliquid", ok: false, note: said(err) });
    if (!test.steps.some((s) => / is still on /.test(s.what))) await undo();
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
  if (!coachHlOn()) return false;
  again = soonAgain = false;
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
      hurried = soonAgain ? hurried + 1 : 0;
      if (again) wakeCoachHl(1_000);
      else if (soonAgain && hurried <= 6) wakeCoachHl(3_000);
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
  return { stop: await stopWithout(t), target: pastTarget(t.source) ? null : (his && pilotPlan({ ...his, own: undefined })?.target) ?? null };
}

const press = z.object({
  do: z.enum(["test", "start", "stop", "size", "close", "edit", "cut", "take"]),
  id: z.string().max(200).optional(),
  risk: z.number().optional(),
  pct: z.number().min(5).max(95).optional(),
  key: z.string().min(8).max(64).optional(),
  stop: z.number().positive().nullish(),
  target: z.number().positive().nullish(),
  was: z.enum(["resting", "open"]).optional(),
});
/** The risk one pushed-through call goes at: what the owner said, or what its coach is set to. */
const takeRisk = (doc: HlCoachDoc, c: CoachTrade, risk?: number): number | string => {
  const at = risk ?? (doc.risk[String(c.source)] || HL_COACHES[String(c.source)]);
  if (at == null) return "Say how many dollars to risk.";
  return at >= HL_RISK_MIN && at <= HL_RISK_MAX ? at : `Between ${usd(HL_RISK_MIN)} and ${usd(HL_RISK_MAX)}.`;
};
/** The call, where it can be pushed through at all; or why not. */
async function takeable(doc: HlCoachDoc, id: string): Promise<CoachTrade | string> {
  if (!doc.on) return "Hyperliquid is off. Start it on its page first.";
  const row = await callSheetStore.get("trades", id, true);
  const c = row ? (JSON.parse(row.body) as CoachTrade) : null;
  if (!c || c.wallet === true) return "That is not a coach's call.";
  const had = doc.trades.find((t) => t.id === id);
  if (had && had.state !== "done") return had.state === "open" ? "It is on already." : "Its order is out already. Cancel that first.";
  if (had?.filledAt) return "It has been traded already.";
  return proprCall({ ...c, id });
}
/** One call through at the price now, in a pass of its own under the lock the press holds. */
async function takeOne(doc: HlCoachDoc, p: z.infer<typeof press>): Promise<{ message?: string }> {
  if (!p.id || !p.key) return { message: "That cannot be read." };
  const end = (t: HlTrade) => (t.state === "done" && !t.filledAt ? { message: t.how === UNFILLED ? "It did not fill at the price now. Try again." : `Not sent: ${t.how}` } : {});
  // The same press again, after an answer that was lost.
  const had = doc.trades.find((t) => t.forced?.key === p.key);
  if (had) return end(had);
  const spent = doc.spent?.find((v) => v.key === p.key);
  if (spent) return { message: `That order is off (${spent.how}), and that press is too old now. Press again.` };
  const c = await takeable(doc, p.id);
  if (typeof c === "string") return { message: c };
  const risk = takeRisk(doc, c, p.risk);
  if (typeof risk === "string") return { message: risk };
  const force: Forced = { id: p.id, risk, key: p.key };
  await pass(Date.now(), force);
  const t = (await readHl(true))?.trades.find((v) => v.forced?.key === p.key);
  return t ? end(t) : { message: `Not sent: ${force.no ?? "it could not be looked at"}` };
}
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
  if (p.do === "take") return takeOne(doc, p);
  if (p.do === "start") {
    if (doc.on) return {};
    const [acc] = doc.account ? await keyed(doc.account) : [];
    const sub = acc && doc.test?.state === "passed" ? await subOf(acc.wallet) : null;
    if (!sub || sub !== doc.sub) return { message: "The test has to pass on this account first." };
    // The test may be from days ago.
    const known = await hlAgentApproved(acc.wallet, acc.key);
    if (!known.ok || (known.validUntil != null && known.validUntil <= Date.now())) return { message: "Hyperliquid no longer knows the trading key." };
    const a = await readAccount(sub);
    if (Math.max(a.equity.crypto, a.equity.other) < TEST_SIZE) return { message: "There is no money in Coaches." };
    Object.assign(doc, { equity: a.equity, positions: livePositions(a.positions), own: ownOn(doc, a, Date.now()), readAt: Date.now() });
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
    const problem = mineProblem(t, p.stop === undefined ? { target: mine.target } : mine, mark);
    if (problem) return { message: problem };
    const his = p.stop === null || p.target === null ? await coachLevels(t) : null;
    if (t.state === "open" && p.stop === null) {
      const to = his!.stop;
      if (mark && (t.ticket.side === "long" ? mark <= to : mark >= to)) return { message: "The stop it would go back to is past the price now. Use Close trade." };
      t.stop = to;
    }
    // Asked for by hand: it goes out on the next pass, not after the wait for the one before.
    if (p.stop !== undefined) {
      delete t.stopSent;
      delete t.hl.stopNo;
    }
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
  if (act === "take") {
    if (!id) return "Say which call.";
    const his = await takeable(d, id);
    if (typeof his === "string") return his;
    if (!pilotPlan(his)) return `Not sent: ${NO_PLAN}.`;
    const dollars = takeRisk(d, his, risk);
    if (typeof dollars === "string") return dollars;
    const now = Date.now();
    const all = fetchAllMidsNow();
    all.catch(() => undefined);
    const market = async (coin: string, price: (coin: string) => Promise<number>, fee?: number): Promise<ProprMarket | null> => {
      try {
        const m = await hlMarket(coin);
        const mid = await price(m.coin);
        return { coin: m.coin, szDecimals: m.szDecimals, mid, leverage: hlLeverage(m.maxLeverage, takeAway(his, mid)), ...(fee == null ? {} : { other: { fee } }) };
      } catch (err) {
        if (err instanceof HlExchangeError) return null;
        throw err;
      }
    };
    const on = await placed(d, his, async (coin) => (await all)[coin], otherReader(now), now, { market, other: !!d.other, now: true });
    if ("waits" in on) return d.other ? `There is no live price for ${his.instrument}.` : "Its market is not switched on.";
    const m = on.market;
    const x = { doc: d, acct: await readAccount(d.sub!) };
    const book = takenOn(x);
    const size = (of: number) => takeNow(on.c, m, dollars * of, book, now);
    let { ticket: k, why } = size(1);
    if (!k || !m) return `Not sent: ${why}.`;
    // The line says what the money covers, as the press would send it.
    const venue = await hlMarket(m.coin);
    const cross = sharedOn(d, venue, m.coin, now);
    const asks = (v: ProprTicket): HlHeld => ({ coin: m.coin, notional: wholeOf(v), risk: v.risk, leverage: cross ? venue.maxLeverage : m.leverage ?? 1, max: venue.maxLeverage, own: !cross });
    const [equity, held] = [besideCrypto(m.coin) ? x.acct.equity.other : x.acct.equity.crypto, heldBy(x, m.coin)];
    const missing = hlMissing(equity, held, asks(k));
    if (missing > 0) {
      k = (await cutToFit(equity, held, asks, k, size))?.ticket ?? null;
      if (!k) return `Not sent: needs $${missing} more in Coaches.`;
    }
    k = sentAs(his, k);
    const stop = (m.other ? null : wideStop(on.c, k, on.gap, m.szDecimals))?.hard ?? k.stop;
    return { line: `${k.coin.replace(/^[a-z]+:/, "")} ${k.side} ${hlWire(k.size)} at the market · stop ${hlWire(stop)}${k.target == null ? "" : ` · target ${hlWire(k.target)}`} · risk ${usd(k.risk)}`, button: "Take now", hl: { do: "take", id, risk: dollars } };
  }
  const t = d.trades.find((x) => x.id === id && x.state !== "done");
  if (!t) return "No running trade has that id.";
  const name = `${t.ticket.coin} ${t.ticket.side} on Hyperliquid`;
  if (act === "close") return { line: t.state === "open" ? `Close ${name} at the market` : `Cancel the order for ${name}`, button: t.state === "open" ? "Close trade" : "Cancel order", hl: { do: "close", id, was: t.state === "open" ? "open" : "resting" } };
  if (act === "cut") return t.state !== "open" ? "It has not filled yet." : { line: `Take ${pct ?? 50}% off ${name} at the market`, button: "Take off", hl: { do: "cut", id, pct: pct ?? 50 } };
  if (stop === undefined && target === undefined) return "Give a stop or a target.";
  const problem = mineProblem(t, { ...(stop != null ? { stop } : {}), ...(target != null ? { target } : {}) }, t.state === "open" ? d.positions?.find((x) => x.coin === t.ticket.coin)?.mark ?? null : null);
  if (problem) return problem;
  const says = (k: string, v: number | null | undefined) => (v === undefined ? [] : [v === null ? (k === "target" && pastTarget(t.source) ? "no target" : `${k} back to the coach's`) : `${k} ${hlWire(v)}`]);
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
    res.json({ enabled: coachHlOn(), on: d.on, test: d.test ?? null, other: !!d.other, equity: d.equity ?? null, at: d.readAt ?? null, sub: d.sub, risk: { ...HL_COACHES, ...d.risk }, positions: (d.on && coachHlOn()) || d.trades.some((t) => t.state === "open") ? d.positions ?? [] : [], own: hlOwnNow(d, coachHlOn()), trades: d.trades, decisions: d.decisions.filter((x) => !x.ticket), waiting: d.on ? d.waiting ?? [] : [] });
  });
  app.post("/api/call-sheet/hl-coach", async (req: Request, res: Response) => {
    const want = press.safeParse(req.body);
    if (!want.success) return res.status(400).json({ message: "That cannot be read." });
    if (!coachHlOn()) return res.status(409).json({ message: "Switched off on the server." });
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
