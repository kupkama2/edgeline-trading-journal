/**
 * The pilot's crypto calls on a real Propr account. Off until the owner presses Start, and Start asks for a Test
 * that passed on the same account first: one small order in, its stop seen on the book, moved, and out again.
 *
 * Every twenty seconds: read the account, bring each running trade in line with what the coach has said since, then
 * take what is new. Three things keep an order from going out twice: only one server at a time makes a pass (a lock
 * in the database, for the minute a deploy has two running); what is about to be sent is saved first; and its ids
 * never change, so sending it again after a lost answer is the same order to Propr.
 *
 * Stop, or a loss limit (shared/propr-live.ts), cancels what is waiting. Positions keep their stops and are followed
 * to their end. `PROPR_LIVE=off` stops the passes altogether.
 *
 * Markets beside crypto (shared/propr-other.ts) are sent once a test of their own passed;
 * `PROPR_OTHER=off` takes nothing new on them.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Express, Request, Response } from "express";
import { z } from "zod";
import { HL_TRADFI } from "@shared/call-sheet";
import { ownOf, postedAtSec } from "@shared/call-sheet-trades";
import type { CoachTrade } from "@shared/call-sheet-view";
import { hlPrice, hlSize, hlWire } from "@shared/hl-orders";
import { OTHER, otherMarket, shiftCall } from "@shared/propr-other";
import { BAND_BARS, CLOSE_FROM, CLOSE_MS, COACH_MAX, COACH_MIN, NO_PLAN, RAN, clearCall, coachShare, closesTf, endedSince, gotInAt, hisEntry, trendBand, reclaimMet, reclaimSays, type CloseTf, PROPR_FEE, PROPR_LIMITS, SCALE_MAX, SCALE_MIN, closeStop, ladderZone, movedClose, proprCall, proprHeld, proprJudge, proprLater, proprLeverage, proprOrders, saidSec, tooOld, triggerHit, triggerOf, ulidMs, ulidOf, waitsFar, withDecision, type ProprBook, type ProprMarket, type ProprTicket } from "@shared/propr";
import { AT_FIRST, FIRST_TRIES, ROOM_TRIES, TIMED_OUT, emptyLive, isLive, liveBook, livePositions, liveSteps, lossHolds, lossOut, mineProblem, movedBy, noRoom, num, orderSide, outOrder, partRisk, partsAgain, results, stillOn, stopOrder, targetOrder, wantedStop, type LivePosition, type LiveSend, type LiveTest, type LiveTrade, type PaperTrade, type ProprLive, type PxOrder, zoneWorked, putBack } from "@shared/propr-live";
import { deskNonce, handCall, isHand } from "@shared/propr-desk";
import { callConfidence, firstOf, pilotPlan, voidOf, wasFilled, type PilotDoc } from "@shared/pilot";
import { callSheetStore } from "./storage";
import { sql } from "./db";
import { fetchAllMids, fetchAllMidsNow, readHlCandles } from "./hyperliquid";
import { hlMarket, HlExchangeError } from "./hl-trade";
import { levelCalls, otherReader, type OtherReader } from "./propr-other";
import { ProprNoAnswer, ProprRefused, propr, proprKey, proprWrites, saveProprKey } from "./propr-api";
import { tellPropr as tell } from "./propr-told";
import { finished, lastWords } from "./last-words";
import { GONE_PASSES, TEST_TELLS, leftOf, sellsOn, joinsOf, markShared, missing, noteFills, ownQty, ownResult, partOf, severalOn, sideOn, type PxFill, type PxPosition } from "@shared/propr-live";

/** Passes in a row that the account must hold less than its trades say before one of them is taken to have been sold by somebody else. */
const GUESS_PASSES = 9;
const LOCK = 7_205_512;
/** Only for an account whose size Propr does not say: it is read from the account otherwise. */
const SIZE = () => Number(process.env.PROPR_SIZE) || 0;
const enabled = async () => process.env.PROPR_LIVE !== "off" && !!(await proprKey());
export const otherOn = (d: Pick<ProprLive, "testOther">) => d.testOther?.state === "passed" && process.env.PROPR_OTHER !== "off";
const said = (err: unknown) => String((err as Error)?.message ?? err).slice(0, 200);
const usd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;

/**
 * Asked when a read came back with no rows: a question put in the moment the database's connections drop can end as a
 * success with none, though it never ran. This one always has a row to answer with, and only its word is taken: a
 * press starts a new record over a missing one, and a pass takes back the orders of calls that are gone.
 */
async function reallyNone(collection: string, id?: string): Promise<null> {
  const [says] = await sql<{ there: boolean }[]>`SELECT EXISTS (SELECT 1 FROM call_sheet_docs WHERE collection = ${collection} ${id ? sql`AND id = ${id}` : sql``}) AS there`;
  if (says?.there !== false) throw new Error(`${collection}${id ? `/${id}` : ""} could not be read`);
  return null;
}
/**
 * The record. `fresh` reads it from the database, not from what this server kept of it for up to a minute: during a
 * deploy two servers take turns at the lock, and the one that acted on its own copy wrote over what the other had
 * just saved (a Stop, a trade taken). Whoever holds the lock reads it fresh; the page's own read does not need to.
 */
export async function readLive(fresh = false): Promise<ProprLive | null> {
  const row = await callSheetStore.get("meta", "proprLive", fresh);
  if (!row) return reallyNone("meta", "proprLive");
  // Left to throw: a record of real orders that cannot be read must not be started over.
  const d = JSON.parse(row.body) as ProprLive;
  if (!Array.isArray(d.trades) || !Array.isArray(d.decisions)) throw new Error("meta/proprLive is not readable");
  return d;
}
const save = (d: ProprLive) => callSheetStore.set("meta", "proprLive", JSON.stringify(d), new Date().toISOString());

/** This server is on its way out: it starts no more work on the account. */
let leaving = false;
/** What this server is doing under the lock, or asking for it: a pass, a press of the owner's. */
const working = new Set<Promise<unknown>>();
/** Work that has the lock, or had it until its connection dropped, has not ended. */
let underWay = false;
/**
 * Run `fn` as the only server doing so; null when another holds the lock, or when this one is on its way out. The lock
 * goes with the connection, so a server that dies lets go.
 */
export async function alone<T>(fn: () => Promise<T>): Promise<T | null> {
  // One whose connection dropped may still be ending, with its lock free for the taking.
  if (underWay) return null;
  let mine: Promise<T> | null = null;
  let dropped = false;
  const work = sql
    .begin(async (tx) => {
      // The driver writes the end of this to its connection, and on one that has dropped that throws where nothing can
      // catch it and ends the server: such a one is never ended.
      try {
        const [row] = await tx<{ got: boolean }[]>`SELECT pg_try_advisory_xact_lock(${LOCK}) AS got`;
        if (!row?.got || leaving || underWay) return null;
        underWay = true;
        mine = (async () => {
          try {
            return await fn();
          } finally {
            underWay = false;
          }
        })();
        return await mine;
      } catch (err) {
        // It may be the drop itself, heard here a moment before `dropped` is set.
        await new Promise((r) => setTimeout(r, 100));
        throw err;
      } finally {
        if (dropped) await new Promise(() => {});
      }
    })
    // The connection drops and this is refused at once, while the work goes on: how that ends is what the caller hears.
    .catch((err) => {
      dropped = true;
      if (mine) return mine;
      throw err;
    }) as Promise<T | null>;
  working.add(work);
  try {
    return await work;
  } finally {
    working.delete(work);
  }
}

export const idOf = (account: string, ms: number, id: string, part: string) => ulidOf(ms, createHash("sha256").update(`${account}:${id}:${part}`).digest());

/** Send what is waiting to go, saved beforehand. A refusal is kept for the next pass to check against the list. */
export async function deliver(account: string, s: LiveSend, rush = false): Promise<void> {
  const first = !s.sent;
  // Already sent, it is the loop's to send again: a woken pass waits for it like any other, so a burst sends nothing twice.
  // Not the close at a loss limit (`rush`): that goes again under its one id, and the loop's own sends are what is counted.
  if (!counts && !first && !rush) return;
  // Sent first by a woken pass: the loop looks at it, and sends it again, only once it has been out for an interval (`settled`).
  if (!counts && first) s.woken = true;
  if (counts || first) s.sent++;
  try {
    await propr.send(account, s.orders, s.orderGroupId);
  } catch (err) {
    if (err instanceof ProprRefused) s.refused = said(err);
    else if (!(err instanceof ProprNoAnswer)) throw err;
  } finally {
    // Once Propr has answered, or has not: from here on its list may be asked about the order.
    if (first) s.at = Date.now();
  }
}
/**
 * Whether Propr's list can be believed about an order that is not in it. One the loop sent first is looked at by the
 * loop's next pass, an interval later. One a woken pass sent first may be looked at by a pass of the loop's a moment
 * later (the one made right after the woken pass, or one that came due then), before Propr lists it: that pass
 * concludes nothing from the list, and the loop does only once the order has been out for an interval, which is when
 * it would have looked had it sent the order itself. A record kept before sends had a time is read as it always was.
 */
const settled = (s: LiveSend, now: number) => !s.woken || s.at == null || now - s.at >= every;
const queue = (t: LiveTrade, s: Omit<LiveSend, "sent">) => t.sends.push({ ...s, sent: 0 });

/** What part `i` of a zone goes out as: under a new name each time it is sent again. */
const partName = (p: string, i: number, again = 0) => `${p}${i + 2}${again ? `r${again}` : ""}`;
/** Queue part `i` of a zone, with the stop in force and its target. */
function sendPart(account: string, t: LiveTrade, i: number): NonNullable<LiveTrade["rungs"]>[number] {
  const r = t.ticket.rungs![i];
  const part = (p: string) => idOf(account, t.at, t.id, partName(p, i, t.again));
  const { orderGroupId, orders } = proprOrders(account, { ...t.ticket, entry: r.entry, size: r.size, stop: t.stop }, part);
  queue(t, { orderGroupId, orders });
  return { id: part("entry"), stop: part("stop"), ...(t.ticket.target != null ? { target: part("target") } : {}) };
}
/** Every name the entry orders of a call may have gone out under. */
const ENTRY_NAMES = ["entry", ...Array.from({ length: ROOM_TRIES + 1 }, (_, n) => [0, 1, 2].map((i) => partName("entry", i, n))).flat()];

/** Every name an order of a trade may have gone out under, as ids. */
export function idsOf(account: string, t: LiveTrade): Set<string> {
  const names = ["entry", "stop", "target", ...Array.from({ length: t.n }, (_, i) => `more${i + 1}`)];
  return new Set([...names.map((p) => idOf(account, t.at, t.id, p)), ...(t.rungs ?? []).flatMap((r) => [r.id, r.stop, r.target ?? ""]), ...t.sends.flatMap((s) => s.orders.map((o) => o.intentId))]);
}

/**
 * What one trade holds. Alone on its side of a coin it is the whole position, as Propr has it. Sharing it, it is what
 * its own orders have taken in and not sold yet. When the account has held less than its trades say for several of the
 * loop's passes in a row, some went without an order of ours, and is taken from one of them.
 */
async function holding(doc: ProprLive, account: string, t: LiveTrade, listing: PxOrder[], positions: PxPosition[], fills: PxFill[], writes: number): Promise<{ pos: PxPosition | null; spent: boolean }> {
  const { coin, side } = t.ticket;
  const listed = positions.find((p) => p.base === coin && p.positionSide === side) ?? null;
  // While all is closed at a loss limit, a new one here is the owner's, opened since: not the one the trade was on, nor,
  // for an order still waiting, one that was there as the limit was reached. Unless an order of the trade's own got it,
  // a part that filled as it was being taken back, say; one that went out and was never listed counts as such.
  const ours = () => {
    const ids = idsOf(account, t);
    const its = new Set(listing.filter((o) => ids.has(o.intentId)).map((o) => o.orderId));
    const entry = idOf(account, t.at, t.id, "entry");
    // An order to open that is not the trade's got it. The owner may have sold some of ours.
    const another = fills.some((f) => f.positionId === listed!.positionId && listing.some((o) => !o.reduceOnly && o.orderId === f.orderId && !ids.has(o.intentId)));
    return (
      fills.some((f) => f.positionId === listed!.positionId && !!f.orderId && its.has(f.orderId)) ||
      (t.state === "resting" && (listing.some((o) => ids.has(o.intentId) && !o.reduceOnly && num(o.cumulativeQuantity) > 0) || (!listing.some((o) => o.intentId === entry) && t.sends.some((s) => s.sent > 0 && !s.refused && s.orders[0].intentId === entry) && !another)))
    );
  };
  const his = lossHalted(doc) && !!listed && (t.state === "open" ? !!t.positionId && listed.positionId !== t.positionId : !doc.pull?.positions[listed.positionId]) && !ours();
  const whole = his ? null : listed;
  const all = sideOn(doc.trades, coin, side);
  for (const x of all) noteFills(x, idsOf(account, x), listing, fills);
  if (!t.shared) return { pos: whole, spent: false };
  // Something was sent since the positions were read: they are not held against orders that are newer.
  if (writes !== proprWrites()) return { pos: partOf(t, whole), spent: ownQty(t) === 0 };
  const gap = missing(all, whole).find((x) => x.t === t);
  if (!gap) delete t.short;
  // A sale of its own that never showed was this. Anything else is a guess, which waits longer: a list may be late.
  else if (counts && (t.short = (t.short ?? 0) + 1) >= (sellsOn(t) ? GONE_PASSES : GUESS_PASSES)) {
    delete t.short;
    t.off = (t.off ?? 0) + gap.q;
    const sold = sellsOn(t);
    t.sends = t.sends.filter((s) => s.orders[0].type !== "market");
    await save(doc);
    if (!sold) tell(`${coin} ${side}: Propr holds ${hlWire(gap.q)} less than its trades here. Counted as sold from ${t.source}'s.`);
  }
  return { pos: partOf(t, whole), spent: ownQty(t) === 0 };
}

export const coachTrade = (body: string, id: string): CoachTrade | null => {
  try {
    return { ...(JSON.parse(body) as CoachTrade), id };
  } catch {
    return null;
  }
};

/** The book, with where another trade may join those on. */
export const bookOf = (doc: ProprLive, positions: PxPosition[], orders: PxOrder[], fills: PxFill[], now: number): ProprBook => ({ ...liveBook(doc, positions, orders, fills, now), joins: joinsOf(doc, positions, orders, (t) => idsOf(doc.account!, t)) });

/** Bring one trade in line. `orders` are its coin's, on its side, `pos` is what it holds; `spent` says that its own orders have sold all of it. */
async function follow(doc: ProprLive, t: LiveTrade, c: CoachTrade | null, orders: PxOrder[], pos: PxPosition | null, spent: boolean, now: number, off: string | null, fills: PxFill[]): Promise<void> {
  const account = doc.account!;
  const k = t.ticket;
  const name = `${k.coin} ${k.side}`;
  const first = idOf(account, t.at, t.id, "entry");
  const known = new Set(orders.map((o) => o.intentId));
  // Filled as everything was being closed at a loss limit: closed with the rest, not kept for having come late.
  if (lossHalted(doc) && t.state === "resting" && pos) t.how = LOSS;
  // Being closed at a loss limit. Woken passes act on this one's close too: no waiting for the loop's next.
  const rush = lossHalted(doc) && (t.state === "open" || t.how === LOSS);
  const entry = orders.find((o) => o.intentId === first) ?? null;
  // The stops that come with parts of a zone still resting: not this position's, and not a sign that it has one.
  const notYet = new Set((t.rungs ?? []).filter((r) => orders.some((o) => o.intentId === r.id && isLive(o))).map((r) => r.stop));

  /** Whether the account holds what its trades on this side say, and how much that is: null when it is less, as something was sold that no order explains yet. */
  const agreed = async (): Promise<number | null> => {
    const side = sideOn(doc.trades, k.coin, k.side);
    // All of them on their way out: none is there to be spared, and a loss limit does not wait.
    const all = side.every((x) => x.how || x.quit || (x.state === "resting" && !doc.on));
    const whole = num((await propr.positions(account)).find((p) => p.base === k.coin && p.positionSide === k.side)?.quantity);
    return all || side.reduce((x, y) => x + (ownQty(y) ?? 0), 0) <= whole * (1 + 1e-6) ? whole : null;
  };
  /** The half at his first target did not come off: the record says so, and what he then says he took is not counted as done. */
  const notOff = (tries: number, why: string) => {
    t.took = t.took.filter((x) => x !== AT_FIRST);
    delete t.even;
    if ((t.firstNo = tries) >= FIRST_TRIES) tell(`${name}: half did not come off at the first target (${why}). All of it stays on.`);
  };
  /** That sale went through all the same, its answer lost: less is on than before it. */
  const cameOff = (s: LiveSend) => s.had != null && num(pos?.quantity) < s.had * (1 - 1e-6);

  // Only the close still matters. An entry whose position is there, a stop, target or part on its way is not waited for: listed later, it goes with the rest.
  if (rush) t.sends = t.sends.filter((s) => s.out || (!pos && s.orders[0].intentId === first) || t.rungs?.some((r) => r.id === s.orders[0].intentId));
  // What was sent and is in Propr's list has arrived. A refusal that is not there was one.
  for (const s of [...t.sends]) {
    // Neither listed nor refused, and the position still on: that close is given up, and another sent.
    if (rush && s.out && pos && !s.refused && s.at != null && now - s.at >= CLOSE_LOST_MS && !known.has(s.orders[0].intentId)) {
      t.sends = t.sends.filter((x) => x !== s);
      delete t.closeSent;
      continue;
    }
    // Told once: it is still waited for, and nothing else is done with the trade meanwhile.
    if (counts && t.shared && s.sent === 10 && s.orders[0].type === "market" && !known.has(s.orders[0].intentId)) tell(`${name}: Propr took an order to sell but does not show it. Look at the account.`);
    const arrived = known.has(s.orders[0].intentId);
    const isStop = s.orders[0].type === "stop_market";
    if (!arrived && !s.refused) {
      // Sent several times and still not in the list (an order done at once may never be listed): no longer waited for,
      // so the trade is looked at again. Its stop has its own brake, a part taken off is not taken twice.
      // The loop's to decide, on its own sends: woken a moment after the fourth, it is still waited for until the loop's next pass.
      // Nor a sale of a trade that shares its position: sent as another order it would sell what is not its own. If it went
      // through, the account holds less than its trades do, and that is taken from this one (`missing`), or nothing at all.
      if (counts && s.sent >= STALE_SENDS && s.orders[0].intentId !== first && !(t.shared && s.orders[0].type === "market" && (t.gone ?? 0) < GONE_PASSES)) {
        t.sends = t.sends.filter((x) => x !== s);
        // Not tried again: it may be on its way still.
        if (s.first && !cameOff(s)) notOff(FIRST_TRIES, "no answer from Propr");
        // A stop that never showed is not the one in force: the record goes back to the one before.
        if (isStop && s.was != null) t.stop = s.was;
        // No answer either way, though the entry shows the list is being read, and nothing on it could be its stop:
        // said once, so the owner can look. It is not closed for it: a list read badly must not take a trade off.
        const exit = k.side === "long" ? "sell" : "buy";
        if (isStop && s.bare && entry && !t.noStopTold && !orders.some((o) => isLive(o) && !notYet.has(o.intentId) && o.side === exit && num(o.triggerPrice) > 0 && !/take/i.test(o.type))) {
          t.noStopTold = true;
          tell(`${name}: no stop shows on Propr for it. Check the order book.`);
        }
      }
      continue;
    }
    // A refusal is the loop's to act on: refusals in a row close a position, and woken passes must not bring that sooner by the clock.
    // Nor one a woken pass got a moment ago: it is acted on when one the loop got would be.
    // The close at a loss limit is the exception: a clear no to it is followed by another at once.
    if (!arrived && !(rush && s.out) && (!counts || !settled(s, now))) continue;
    // A no may be the answer to the same sale sent twice, the first gone through. Sharing its position, it is kept while
    // the account holds less than its trades say: what is missing is then this one's.
    if (!arrived && s.first && t.shared && (t.gone ?? 0) < GONE_PASSES && (await agreed()) == null) continue;
    t.sends = t.sends.filter((x) => x !== s);
    if (arrived || (s.first && cameOff(s))) {
      t.bad = 0;
      if (isStop) t.badStop = 0;
      continue;
    }
    if (isStop) {
      t.badStop = (t.badStop ?? 0) + 1;
      // The stop on the book is still the one before: the record says so, and the risk is counted to it.
      if (s.was != null) t.stop = s.was;
      // Its last one went off the book for this: that goes back on, and this price is not tried again.
      const no = num(s.orders[0].triggerPrice);
      if (t.shared && s.was != null && Math.abs(s.was - no) > no * 1e-9) {
        t.stopNo = no;
        t.badStop = 0;
        tell(`${name}: Propr refused a stop at ${hlWire(no)}. It stays at ${hlWire(s.was)}.`);
      }
    }
    if (rush && s.out) delete t.closeSent;
    // Said once: the next pass may well try the same again.
    if (!t.bad) console.error(`[propr-live] ${name}: order refused, ${s.refused}`);
    // A part of a zone Propr will not take is not sent again: the owner hears of it, what is on keeps its stop.
    if (t.rungs?.some((r) => r.id === s.orders[0].intentId)) tell(`${name}: Propr refused one of the orders in the zone (${s.refused}). The rest stands.`);
    // A refused stop is not one to wait for when the position has none; with one on the book, the next try keeps its brake.
    if (!isStop || s.bare) delete t.stopSent;
    t.bad = (t.bad ?? 0) + 1;
    if (s.first) notOff((t.firstNo ?? 0) + 1, s.refused!);
    if (t.shared && !rush && t.bad === 3 && s.orders[0].type === "market") tell(`${name}: Propr refuses to sell it (${s.refused}). Close it by hand in the Propr app.`);
    if (s.orders[0].intentId === first) {
      Object.assign(t, { state: "done", how: `refused: ${s.refused}`, closedAt: now, pnl: 0 });
      return;
    }
  }
  // An order that was sent may be on Propr before its list shows it: it is given a minute to show, so that it can be
  // taken back there, before the record lets go of it. Let go of at once, it stayed on the book with nobody following it.
  // The loop's passes only, and never on an order a woken pass sent a moment ago.
  if (counts && t.state === "resting" && !entry && t.sends.length && t.sends[0].sent && settled(t.sends[0], now) && now - t.at > (off ? 60_000 : 5 * 60_000)) {
    // Never arrived and no longer wanted. It is not in the list, so there is nothing to cancel.
    t.sends = [];
    Object.assign(t, { state: "done", how: off ?? "never reached Propr", closedAt: now, pnl: 0 });
    return;
  }

  // A fill a woken pass saw may not have its position listed a moment later: the loop counts from an interval on, as
  // when it saw the fill itself. Taken as closed too soon, a position that is on would lose its stop.
  const early = t.filledWoken && t.filledAt != null && now - t.filledAt < every;
  t.gone = spent ? GONE_PASSES : pos || t.state !== "open" ? 0 : (t.gone ?? 0) + (counts && !early ? 1 : 0);
  // An order that filled while it was being taken back only to be sent again is a trade like any other: kept, with its stop.
  if (t.state === "resting" && pos && KEEP_IF_FILLED.includes(t.how ?? "")) delete t.how;
  // Taken back too late: it is a trade now, not one he asked to sell. What still rests of it is taken back all the same.
  if (t.cancelOnly && (pos || orders.some((o) => num(o.cumulativeQuantity) > 0 && (o === entry || t.rungs?.some((r) => r.id === o.intentId))))) {
    delete t.cancelOnly;
    delete t.quit;
    t.noMore = true;
    if (t.how === QUIT) delete t.how;
    tell(`${name} filled before it could be cancelled. It is on, with its stop.`);
  }
  if (t.noMore) off ??= QUIT;
  // A stop on the book ends any count of refused ones: only refusals in a row, with none there, close a position.
  if (orders.some((o) => isLive(o) && !notYet.has(o.intentId) && o.side === (k.side === "long" ? "sell" : "buy") && num(o.triggerPrice) > 0 && /stop/i.test(o.type))) {
    t.badStop = 0;
    // And should it go missing again, the owner hears of it again.
    delete t.noStopTold;
  }
  if (pos) t.qty = Math.max(t.qty ?? 0, num(pos.quantity));
  // A zone worked in parts: the rest goes out once the first order is seen on Propr, and not while that one is being
  // taken back. Each part carries its own stop and target, so none of it is ever on without one.
  if (k.rungs?.length && !t.rungs && entry && (isLive(entry) || entry.status === "filled") && !off && !t.how && !t.sends.length && (t.state === "resting" || pos)) {
    t.rungs = [];
    k.rungs.forEach((_, i) => {
      t.rungs!.push(sendPart(account, t, i));
    });
  }
  if (t.rungs) {
    const at = (id: string) => orders.find((o) => o.intentId === id);
    // What still rests of it, to the stop in force: counted with what is on. One on its way counts whole.
    t.rest = Math.round(t.rungs.reduce((x, r, i) => {
      const o = at(r.id);
      const size = k.rungs![i].size;
      const left = o ? (isLive(o) ? num(o.quantity) - num(o.cumulativeQuantity) : 0) : t.sends.some((s) => s.orders[0].intentId === r.id) ? size : 0;
      return x + partRisk(t, i) * (left / size);
    }, 0) * 100) / 100;
    const added = t.rungs.filter((r) => num(at(r.id)?.cumulativeQuantity) > 0).length;
    if (added > (t.added ?? 0) && t.state === "open") tell(`${name} added to, ${added + 1} of ${t.rungs.length + 1} parts in`, t);
    t.added = Math.max(t.added ?? 0, added);
  }
  if (!k.rungs) {
    // One order, filled in part: what is left of it rests on, to the stop in force. Counted with what is on, as the
    // parts of a zone are, and nothing to lose once the stop is past its entry: left out, a call was taken, or an order kept, beside it that the day had no room for.
    const left = entry && isLive(entry) && num(entry.cumulativeQuantity) > 0 ? Math.max(0, num(entry.quantity) - num(entry.cumulativeQuantity)) : 0;
    const rest = Math.round(left * (Math.max(0, (k.side === "long" ? 1 : -1) * (k.entry - t.stop)) + k.entry * 2 * PROPR_FEE) * 100) / 100;
    if (rest > 0) t.rest = rest;
    else delete t.rest;
  }
  // How finely its size and prices are cut, kept on the trade once read: a market's does not change, and Hyperliquid's
  // list is not always to be had (too many requests just after a start) while the trade needs its stop, or closing.
  const szDecimals = (t.sz ??= (await hlMarket(k.coin)).szDecimals);
  // Parts of a zone no longer wanted, their first send without an answer: not sent again, only looked for a while longer.
  // Being taken back counts too, also when what it was for has passed.
  const unwanted = (s: LiveSend) => (!!off || !!t.how) && !!t.rungs?.some((r) => r.id === s.orders[0].intentId);
  // A close that went out and is listed may be ahead of the list of positions. It is closed again only by the loop, an
  // interval later: each close is an order of its own, which Propr cannot tell from the one before.
  // At a loss limit a woken pass closes again after a few seconds: with everything going, one close too many takes nothing it should not.
  const closing = t.closeSent != null && (rush ? t.closeSent.of === pos?.positionId && now - t.closeSent.at < CLOSE_AGAIN_MS && (!counts || !!t.closeSent.woken) : !counts || (t.closeSent.woken && now - t.closeSent.at < every));
  const close = (positionId: string, qty: number, id: string, all = true) => {
    // Refused, lost or without effect: the third close of one is a trouble the owner hears of, once.
    if (rush && (t.outs = (t.outs ?? 0) + 1) === 3) tell(`${name}: it does not close on Propr. Close it by hand in the Propr app.`);
    t.closeSent = { at: now, of: positionId, ...(counts ? {} : { woken: true }) };
    queue(t, { orders: [outOrder(account, k.coin, k.side, positionId, qty, all, id)], out: true });
  };
  /**
   * For one that shares its position: take exits of its own off the book (`exits`, and any other of that kind Propr
   * still has as live), and only once it shows each as over look at what the trade still holds. A stop that fills
   * while a sale goes out beside it would sell another trade's. Null when one may still be live: nothing is sold or
   * put on then, and the next pass looks again. `onBook` is then what those of `beside` could still sell.
   */
  let onBook = 0;
  const lift = async (exits: string[], kind: "stop" | "target" | "all" | null, beside?: "stop" | "target"): Promise<number | null> => {
    const asked = new Set<string>();
    const off = async (o: string) => {
      asked.add(o);
      resend = true;
      await propr.cancel(account, o);
    };
    for (const o of exits) await off(o);
    for (let i = 0; i < 4; i++) {
      if (i) await new Promise((r) => setTimeout(r, Math.min(testWait, 500)));
      const now = (await propr.orders(account, k.coin, true)).filter((o) => o.base === k.coin);
      const own = idsOf(account, t);
      noteFills(t, own, now, fills);
      const asleep = new Set((t.rungs ?? []).filter((r) => now.some((o) => o.intentId === r.id && isLive(o))).flatMap((r) => [r.stop, r.target ?? ""]));
      const its = now.filter((o) => own.has(o.intentId) && !asleep.has(o.intentId) && isLive(o) && num(o.triggerPrice) > 0);
      const of = (what: "stop" | "target") => its.filter((o) => (what === "target") === /take/i.test(o.type));
      const left = kind === "all" ? its : kind ? of(kind) : [];
      onBook = beside ? of(beside).reduce((x, o) => x + leftOf(o), 0) : 0;
      for (const o of left) if (!asked.has(o.orderId)) await off(o.orderId);
      if (!left.length && exits.every((x) => now.some((o) => o.orderId === x && !isLive(o)))) return ownQty(t) ?? 0;
    }
    return null;
  };
  /**
   * Close one that shares its position: its exits off, then what it holds sold. Not while the account holds less than
   * its trades do: its own stop may have gone, and the sale would be of another trade's. Its stop stays on till then.
   */
  const closeOwn = async (positionId: string): Promise<void> => {
    if (rush) {
      // All of them are going: nobody's part is spared, and a stop that will not come off must not hold up the sale.
      const mine = closing ? 0 : ownQty(t);
      if (mine) close(positionId, mine, idOf(account, t.at, t.id, `more${++t.n}`), !!pos && mine >= num(pos.quantity) * (1 - 1e-6) && sideOn(doc.trades, k.coin, k.side).length === 1);
      return;
    }
    if (closing || (await agreed()) == null) return;
    const has = await lift(exitsOn(), "all");
    const whole = has ? await agreed() : null;
    // The last of the position goes whole: a rest too small to be an order would stay. Not while another waits on that
    // side: filled by the time this is carried out, or sent again, it would go with it.
    if (has && whole != null) close(positionId, has, idOf(account, t.at, t.id, `more${++t.n}`), whole <= has * (1 + 1e-6) && sideOn(doc.trades, k.coin, k.side).length === 1);
  };
  /** Its stops and targets on the book as last read, not those of parts still waiting whole. */
  const exitsOn = () => orders.filter((o) => isLive(o) && num(o.triggerPrice) > 0 && o.side === (k.side === "long" ? "sell" : "buy") && !notYet.has(o.intentId)).map((o) => o.orderId);
  // An order still on its way is waited for before another is thought of.
  if (t.sends.every(unwanted)) {
    const looking = t.sends.length > 0;
    const steps = liveSteps(t, c, entry, orders, pos, szDecimals, now, off, propr.leaving(), doc.inAt?.[t.id]);
    const closes = rush && steps.some((s) => s.do === "close");
    for (const s of steps) {
      const id = () => idOf(account, t.at, t.id, `more${++t.n}`);
      // One of them may still show, and is taken back then: the trade is not let go of before.
      if (s.do === "ended" && looking) break;
      if (s.do === "cancel") {
        // Taken back only to go out again as it stands now: the pass that sends it is not left to the loop, an interval away.
        if (s.why && t.how !== s.why && t.state === "resting" && RESENT.includes(s.why)) resend = true;
        if (s.why) t.how = s.why;
        // Parts of a zone taken back for room alone are remembered, before they are: they go out again once there is some.
        if (off === FULL && t.state === "open") {
          const gone = (t.rungs ?? []).filter((r) => orders.some((o) => o.intentId === r.id && isLive(o) && s.orders.includes(o.orderId))).map((r) => r.id);
          if (gone.length) {
            t.room = Array.from(new Set([...(t.room ?? []), ...gone]));
            await save(doc);
          }
        }
        // At a loss limit the closes go first, of every trade; a cancel that fails must not hold one up.
        if (closes) afterCloses.push(...s.orders);
        else for (const o of s.orders) await propr.cancel(account, o);
      } else if (s.do === "opened") {
        Object.assign(t, { state: "open", filledAt: now, positionId: s.positionId ?? undefined, how: undefined, ...(counts ? {} : { filledWoken: true }) });
        tell(`${name} filled at ${hlWire(k.entry)}, stop ${hlWire(t.stop)}`, t);
      } else if (s.do === "stop") {
        if (s.bare && (t.badStop ?? 0) >= 3) {
          t.how = "its stop was refused";
          if (!closing) close(s.positionId, s.qty, id());
          break;
        }
        // What Propr lists for the coin, when none of it reads as this trade's stop.
        console.error(`[propr-live] ${name}: no stop found at ${hlWire(s.price)} among ${JSON.stringify(orders.filter((o) => isLive(o)).slice(0, 6).map((o) => [o.type, o.side, o.positionSide, o.status, o.quantity, o.triggerPrice, o.reduceOnly]))}`);
        // Refusals count toward closing only while the position has no stop at all.
        if (!s.bare) t.badStop = 0;
        const was = t.stop;
        t.stop = s.price;
        t.stopSent = now;
        t.stopQty = s.qty;
        queue(t, { orders: [stopOrder(account, k.coin, k.side, s.positionId, s.qty, s.price, id())], was, bare: s.bare });
      } else if (s.do === "target") {
        if ((t.bad ?? 0) >= 3) {
          // Refused three times: his target is let go, the one on the book stays.
          delete t.mine?.target;
          const there = orders.some((o) => isLive(o) && /take/i.test(o.type) && !t.rungs?.some((r) => r.target === o.intentId));
          // None on the book: the record does not go back to the one it was sent with.
          if (!there) t.noTarget = "none";
          tell(`${name}: Propr refused your target, ${there ? "the old one stays" : "it has none"}`);
        } else {
          t.targetSent = now;
          queue(t, { orders: [targetOrder(account, k.coin, k.side, s.positionId, s.qty, s.price, id())] });
        }
      } else if (s.do === "reduce") {
        let most = Infinity;
        if (s.exits) {
          // Its stop goes back on for what is left, together with the sale: never more of either than it holds.
          if ((await agreed()) == null) break;
          const has = await lift(s.exits, "all");
          if (!has) break;
          most = has;
          const rest = Number((has - hlSize(Math.min(s.qty, has), szDecimals)).toFixed(8));
          if (rest > 0) {
            const was = t.stop;
            Object.assign(t, { stop: s.stop!, stopSent: now, stopQty: rest, stopAs: `${hlWire(s.stop!)} ${hlWire(rest)}` });
            queue(t, { orders: [stopOrder(account, k.coin, k.side, s.positionId, rest, s.stop!, id())], was, bare: true });
          }
        }
        t.took.push(s.at);
        if (s.even != null) t.even = s.even;
        t.tookAt = now;
        const qty = hlSize(Math.min(s.qty, most), szDecimals);
        if (qty > 0) queue(t, { orders: [outOrder(account, k.coin, k.side, s.positionId, qty, false, id())], ...(s.at === AT_FIRST ? { first: true as const, had: num(pos?.quantity) } : {}) });
      } else if (s.do === "close") {
        t.how = s.why;
        if (t.shared) await closeOwn(s.positionId);
        else if (!closing) close(s.positionId, s.qty, id());
      } else if (s.do === "swap") {
        if (s.what === "stop" && s.bare && (t.badStop ?? 0) >= 3) {
          t.how = "its stop was refused";
          await closeOwn(s.positionId);
          break;
        }
        if (s.what === "target" && (t.bad ?? 0) >= 3) {
          tell(`${name}: Propr refused ${t.mine?.target != null ? "your" : "its"} target${s.qty < s.have * (1 - 1e-6) ? ` for ${hlWire(s.qty)} of it, the rest has one` : ", it has none"}`);
          t.targetNo = t.targetAs;
          t.bad = 0;
          continue;
        }
        const has = await lift(s.orders, s.orders.length ? s.what : null, s.what);
        // Some of it sold meanwhile, or one still there: looked at again.
        if (has !== s.have) break;
        if (s.price == null) continue;
        // One that was being taken off, by an answer that was lost, is there still.
        if (onBook + s.qty > has * (1 + 1e-6)) break;
        const as = `${hlWire(s.price)} ${hlWire(s.qty)}`;
        if (s.what === "stop") {
          const was = t.stop;
          Object.assign(t, { stop: s.price, stopSent: now, stopQty: s.have, stopAs: as });
          queue(t, { orders: [stopOrder(account, k.coin, k.side, s.positionId, s.qty, s.price, id())], was, bare: s.bare });
        } else {
          Object.assign(t, { targetSent: now, targetAs: as });
          queue(t, { orders: [targetOrder(account, k.coin, k.side, s.positionId, s.qty, s.price, id())] });
        }
      } else {
        // Its last word on the book from Propr's own list: a stop left there would sell what another trade holds.
        if (t.shared && (await lift([], "all")) == null) break;
        // The fills this pass began with: the position has been gone for several passes, so its last fill is among them.
        // Read again here, every trade that ended walked the whole list, a hundred rows a request, a second time.
        const its = t.filledAt ? fills.filter((f) => f.positionId === t.positionId) : [];
        Object.assign(t, { state: "done", how: s.how, closedAt: now, pnl: Math.round((t.shared && t.filledAt ? ownResult(t, fills) : its.reduce((x, f) => x + num(f.realizedPnl) - num(f.fee), 0)) * 100) / 100 });
        // Only what happened to a trade that was on: stopped, target, or closed and why.
        if (t.filledAt) tell(s.how === "stop or target" ? `${name} ${(t.pnl ?? 0) < 0 ? "stopped" : "target hit"}, ${usd(t.pnl ?? 0)}` : `${name} closed, ${usd(t.pnl ?? 0)} (${s.how})`, t);
      }
    }
    if (pos && t.state === "open") t.positionId = pos.positionId;
    // Where it got in, once Propr says: kept to hold against the coach's entry and the paper pilot's.
    if (pos && t.state === "open" && t.fill == null && num(pos.entryPrice) > 0) t.fill = num(pos.entryPrice);
  }
  if (!t.sends.length) return;
  await save(doc);
  // The parts no longer wanted only age, by the loop's passes, until they are given up.
  if (counts) for (const s of t.sends) if (unwanted(s) && settled(s, now)) s.sent++;
  // An entry no longer wanted is not sent a second time while it is waited for. Nor is one a woken pass sent a moment
  // ago: its answer may be lost with the order still on its way, and the loop never sent again sooner than an interval.
  const go = t.sends.filter((s) => !unwanted(s) && !s.refused && (!s.sent || settled(s, now) || (rush && s.out)) && !(off && t.state === "resting" && s.sent && s.orders[0].intentId === first));
  for (const s of go) await deliver(account, s, rush && s.out);
  // That it went out is kept at once: should the pass fail further on, a woken one after it would send it anew.
  if (go.length) await save(doc);
}

/** The market of a call as Hyperliquid and Propr list it, or null when either does not. `fee` is set for one beside crypto. */
const levers = new Map<string, { leverage: number; at: number }>();
export async function marketOf(account: string, coin: string, mid: (coin: string) => Promise<number>, fee?: number): Promise<ProprMarket | null> {
  try {
    const m = await hlMarket(coin);
    // Asked once in a while: a call that waits for room is looked at on every pass.
    const key = `${account} ${m.coin}`;
    const had = levers.get(key);
    const leverage = had && Date.now() - had.at < 10 * 60_000 ? had.leverage : await propr.leverage(account, m.coin, fee == null ? proprLeverage(m.coin) : OTHER.leverage);
    if (leverage != null) levers.set(key, { leverage, at: had && Date.now() - had.at < 10 * 60_000 ? had.at : Date.now() });
    return leverage == null ? null : { coin: m.coin, szDecimals: m.szDecimals, mid: await mid(m.coin), leverage, ...(fee == null ? {} : { other: { fee } }) };
  } catch (err) {
    if (err instanceof HlExchangeError) return null;
    throw err;
  }
}

/**
 * A call with the market it is traded on. Null when it cannot be told yet (its price is far off, the futures are
 * closed, its market is not switched on): it is looked at again on the next pass.
 */
export async function placed(
  doc: Pick<ProprLive, "account" | "first" | "triggered" | "metAs" | "testOther">,
  c: CoachTrade,
  mid: (coin: string) => Promise<number>,
  read: OtherReader,
  now: number,
  /** The account it is for: how its markets are read, and whether those beside crypto are on. Propr, unless said. */
  on: { market: (coin: string, mid: (coin: string) => Promise<number>, fee?: number) => Promise<ProprMarket | null>; other: boolean; /** Pushed through by the owner: nothing is waited for. */ now?: true } = { market: (coin, mid, fee) => marketOf(doc.account!, coin, mid, fee), other: otherOn(doc) },
): Promise<{ c: CoachTrade; market: ProprMarket | null; gap?: number } | Waits> {
  /** Not yet: its own condition is unmet (and remembered once met), or price is far from the entry. `x` is the call in this market's prices. */
  const waits = async (x: CoachTrade, px: number, coin: string): Promise<Waits | null> => {
    if (on.now) return null;
    if (proprHeld(c)) return { waits: true, cond: "held for your plan" };
    if (x.status === "planned" && x.condBad) return { waits: true, cond: "your condition does not read: say it again" };
    const f = x.status === "planned" ? firstOf(x) : null;
    const step = f ? doc.first?.[c.id] : null;
    const end = f ? voidOf(x) : null;
    // Kept in his own prices: the gap to another market moves.
    const his = voidOf(c)?.price;
    if (end && step && step.at == null) {
      // The price that ends the plan if it comes first: in a candle since he gave it, or now.
      if (step.off !== his) {
        const past = (y: number) => y > 0 && (end.dir === "above" ? y >= end.price : y <= end.price);
        const there = (y: number) => y > 0 && (f!.dir === "above" ? y >= f!.price : y <= f!.price);
        const bars = (await barsSince(coin, step.since, now))?.filter((b) => b.t > step.since);
        const went = bars?.findIndex((b) => past(end.dir === "above" ? b.h : b.l)) ?? -1;
        const got = bars?.findIndex((b) => there(f!.dir === "above" ? b.h : b.l)) ?? -1;
        // Both in one candle: which came first is not known, and it counts as ended.
        if (went >= 0 ? got < 0 || went <= got : !!bars && got < 0 && past(px)) step.off = his;
        // At either price, and not known whether the other came before: looked at again.
        else if (!bars && (there(px) || past(px))) return { waits: true, cond: "no candles to check it by" };
      }
      if (step.off === his) return { waits: true, cond: `off: ${hlWire(Number(end.price.toPrecision(5)))} came first` };
    }
    if (f && step?.at == null) {
      const there = (y: number) => (f.dir === "above" ? y >= f.price : y <= f.price);
      // Now, or in a candle since he gave it: price may have been there between two looks.
      const bar = px > 0 && there(px) ? null : step && (await barsSince(coin, step.since, now))?.find((b) => b.t > step.since && there(f.dir === "above" ? b.h : b.l));
      if (!step || bar === undefined) return { waits: true, cond: `first ${f.dir} ${hlWire(Number(f.price.toPrecision(5)))}` };
      step.at = bar ? Math.min(now, bar.t + CLOSE_MS["15m"]) : now;
      // A condition met before it does not count, here or on the paper pilot.
      delete doc.triggered?.[c.id];
      (doc.metAs ??= {})[c.id] = ANEW;
    }
    const g = x.status === "planned" ? triggerOf(x) : null;
    if (g && !doc.triggered?.[c.id]) {
      // A reclaim is a finished candle beyond the price, or beyond his trend where it is now; anything else, the price getting there.
      const bars = g.close ? await closesOf(coin, g.close.tf, g.close.band ? BAND_BARS : g.close.closes, now) : [];
      // His own rule counts from when he set it: a candle that had closed before is not the one he waits for.
      const mine = x.condBy === "you";
      // Nor is one that had closed before price got to the first of his two steps.
      const setAt = Math.max(mine ? Date.parse(String(ownOf(c).cond?.at ?? ownOf(c).editedAt ?? "")) : 0, step?.at ?? 0);
      const fresh = !g.close || (!mine && !f) || (setAt > 0 && closedSince(coin, g.close.tf, g.close.band ? BAND_BARS : g.close.closes, setAt) >= g.close.closes);
      const met = g.close ? fresh && reclaimMet(g.close, g.price, g.dir, bars, g.close.ema ? await closesOf(coin, g.close.ema, 420, now) : []) : px > 0 && triggerHit(x, px);
      // Where the level stands now: his trend as of the last candle, or the price he gave when it cannot be worked out.
      const at = hlWire(Number(((g.close?.band ? trendBand(bars, g.dir) : null) ?? g.price).toPrecision(5)));
      if (!met) return { waits: true, cond: g.close ? reclaimSays(g.close, g.close.band && trendBand(bars, g.dir) == null ? `${at}, too little history` : at, g.dir) : `${g.dir} ${at}` };
      (doc.triggered ??= {})[c.id] = now;
      (doc.metAs ??= {})[c.id] = JSON.stringify(triggerOf(c));
    }
    return waitsFar(x, px) ? { waits: true, off: typeof x.entry === "number" && px > 0 ? Math.abs(x.entry - px) / px : undefined } : null;
  };
  let other = otherMarket(c.instrument);
  if (!other) {
    // The price first: most calls wait, and asking Propr about each on every pass would be a hundred requests a minute.
    const far = await waits(c, await mid(c.instrument), c.instrument);
    if (far) return far;
    const market = HL_TRADFI[c.instrument] ? null : await on.market(c.instrument, mid);
    // Not a coin: a stock no list here names. Its price says whether it is the same one.
    if (market || !/^[A-Z]{1,5}$/.test(c.instrument)) return { c, market };
    other = { coin: `xyz:${c.instrument}` };
  }
  if (!on.other) return { waits: true };
  const fee = doc.testOther?.fee ?? PROPR_FEE;
  // A level comes in the market's own prices.
  if (c.id.startsWith("lv:")) return { c, market: await on.market(other.coin, read.mid, fee) };
  const gap = await read.gap(other);
  if (gap == null) return { waits: true };
  const far = await waits(shiftCall(c, gap), await read.mid(other.coin), other.coin);
  if (far) return far;
  return { c: shiftCall(c, gap), market: await on.market(other.coin, read.mid, fee), ...(gap ? { gap } : {}) };
}

/** A candle's close is taken for final this long after it ended: a read made in the same moment may have a trade less in it. */
export const FINAL_MS = 2_000;
/** A candle that has just ended may be missing from the list for a moment: until this long after, two passes at least, the next one reads it again. */
const FRESH_MS = 45_000;
/** The longest a list that has its newest candle is kept: finished candles do not change, and this is only in case one was sent wrong. */
const CLOSES_KEPT_MS = 15 * 60_000;
/** `whole`: it had the candle that last ended when it was read. */
const closes = new Map<string, { at: number; bars: number[]; ends: number[]; whole: boolean }>();
/**
 * The closes of a market's finished candles, oldest first. Nothing new can be in them until the next candle ends, so a
 * list that has its newest one is kept until then; any other is read again after a minute. And again on the first pass
 * after one of its candles has ended: what was read up to a minute before that does not have the close a trade is out
 * on, or goes in on, and it was acted on that much later. So does one made just after, that found the list without it. Empty when they cannot be read: nothing is met by them.
 */
export async function closesOf(coin: string, tf: CloseTf, n: number, now: number): Promise<number[]> {
  const key = `${coin} ${tf} ${n}`;
  const had = closes.get(key);
  const step = CLOSE_MS[CLOSE_FROM[tf] ?? tf];
  if (had && now >= had.at && now - had.at < (had.whole ? CLOSES_KEPT_MS : 60_000) && Math.floor(now / step) === Math.floor(had.at / step) && (now === had.at || had.at % step >= FRESH_MS)) return had.bars;
  let bars: number[] = [];
  let ends: number[] = [];
  let whole = false;
  try {
    const { coin: name } = await hlMarket(coin);
    // A timeframe the feed has no candles of is read from the ones it is made of: its close is the close of the last of them.
    const from = CLOSE_FROM[tf] ?? tf;
    const got = (await readHlCandles(name, from as "15m" | "1h" | "4h" | "1d", now - (n + 2) * CLOSE_MS[tf], now)).candles.filter((b) => b.t + CLOSE_MS[from] <= now - FINAL_MS);
    const newest = got.at(-1);
    whole = !!newest && newest.t + step === Math.floor(now / step) * step;
    const kept = from === tf ? got : got.filter((b) => closesTf(b.t + CLOSE_MS[from], tf));
    bars = kept.map((b) => b.c);
    ends = kept.map((b) => b.t + CLOSE_MS[from]);
  } catch (err) {
    console.error(`[propr-live] ${coin} ${tf} candles: ${said(err)}`);
  }
  closes.set(key, { at: now, bars, ends, whole });
  return bars;
}
/** How many of the last closes just read ended after `since`: a rule the owner set counts only candles that closed after he set it. */
export const closedSince = (coin: string, tf: CloseTf, n: number, since: number): number => {
  const ends = closes.get(`${coin} ${tf} ${n}`)?.ends ?? [];
  let k = 0;
  while (k < ends.length && ends[ends.length - 1 - k] > since) k++;
  return k;
};

type Bar15 = { t: number; h: number; l: number; c: number };
const since15 = new Map<string, { at: number; bars: Bar15[] | null }>();
/** The moments a market's candles were lately asked from, and when: one read, from the earliest, serves them all. */
const wanted15 = new Map<string, Map<number, number>>();
/** A moment nobody asked from for this long is left out of the next read. */
const WANTED_MS = 3 * 60_000;
/** Moments within the last candle or older than this are read on their own: the first are a new one on every pass, the others near the most one answer holds. */
const TOGETHER_MS = 40 * 86_400_000;
/**
 * A market's 15-minute candles from the one `since` (ms) falls in, or null when they cannot be read or none has come
 * yet that should have. Kept a minute: a call that then waits for room is looked at on every pass. Several calls on one
 * market each count from their own moment; the read made for one renews what the others have, so they share one a minute.
 */
export async function barsSince(coin: string, since: number, now: number): Promise<Bar15[] | null> {
  const key = `${coin} ${since}`;
  for (const [k, x] of since15) if (Math.abs(now - x.at) >= 60_000 || Math.floor(now / CLOSE_MS["15m"]) !== Math.floor(x.at / CLOSE_MS["15m"])) since15.delete(k);
  for (const [c, froms] of wanted15) {
    for (const [from, asked] of froms) if (Math.abs(now - asked) >= WANTED_MS) froms.delete(from);
    if (!froms.size) wanted15.delete(c);
  }
  const froms = wanted15.get(coin) ?? new Map<number, number>();
  const shares = now - since >= CLOSE_MS["15m"] && now - since < TOGETHER_MS;
  if (shares) wanted15.set(coin, froms.set(since, now));
  const had = since15.get(key);
  if (had) return had.bars;
  const all = shares ? Array.from(froms.keys()).filter((from) => now - from < TOGETHER_MS) : [since];
  const got = await read15(coin, Math.min(...all), now);
  // A read that failed says nothing about what the others already have.
  for (const from of got ? all : [since]) {
    const bars = got?.filter((b) => b.t >= quarterOf(from)) ?? null;
    since15.set(`${coin} ${from}`, { at: now, bars: bars?.length || now - from < 2 * CLOSE_MS["15m"] ? bars : null });
  }
  return since15.get(key)!.bars;
}
const quarterOf = (ms: number) => Math.floor(ms / CLOSE_MS["15m"]) * CLOSE_MS["15m"];
async function read15(coin: string, since: number, now: number): Promise<Bar15[] | null> {
  try {
    const { coin: name } = await hlMarket(coin);
    return (await readHlCandles(name, "15m", quarterOf(since), now)).candles;
  } catch (err) {
    console.error(`[propr-live] ${coin} candles: ${said(err)}`);
    return null;
  }
}

/** Orders in the whole list from which a trade does not have it read again (ten pages). */
const LONG_LIST = 1000;
/**
 * The account's orders for one pass: the whole list read once, however many trades ask for their coin's. Every
 * read of it was the whole list for a market beside crypto and for the book, so each trade's own read came on top.
 * Read again once the pass has sent or cancelled something, so nobody decides on a list older than that. A read
 * that failed is asked again by the next trade, so one lost answer does not leave them all unwatched; a list with
 * more pages than are walked is no shorter the second time, and is not walked again in the pass.
 * When the whole list cannot be read, a coin's own orders are asked for, as each trade did before there was one
 * read for all: one coin's trade is still managed. A market beside crypto has no read of its own.
 */
function ordersOnce(account: string) {
  let got: { read: Promise<PxOrder[]>; writes: number } | null = null;
  let endless: unknown = null;
  let long = false;
  const all = (): Promise<PxOrder[]> => {
    if (endless) return Promise.reject(endless);
    if (got && got.writes !== proprWrites()) got = null;
    const mine = (got ??= { read: propr.orders(account), writes: proprWrites() });
    mine.read.then((rows) => (long ||= rows.length > LONG_LIST)).catch((err) => {
      if (err instanceof ProprNoAnswer && err.endless) endless = err;
      if (got === mine) got = null;
    });
    return mine.read;
  };
  const of = async (coin: string): Promise<PxOrder[]> => {
    // A long list is not walked again for every trade that had something sent: the coin's own orders do.
    if (long && got?.writes !== proprWrites() && !coin.includes(":")) return propr.orders(account, coin);
    let whole: PxOrder[];
    try {
      whole = await all();
    } catch (err) {
      if (coin.includes(":")) throw err;
      return propr.orders(account, coin);
    }
    return whole.filter((o) => o.base === coin);
  };
  return { all, of, warm: () => void all().catch(() => undefined) };
}

export interface Waits {
  waits: true;
  off?: number;
  cond?: string;
}
const QUIT = "closed by you";
const LOSS = "loss limit";
/** Switched off by its own loss limit: everything that was on is being closed, or has been. */
const lossHalted = (doc: ProprLive) => !doc.on && !!doc.halted?.startsWith(LOSS);
/** Orders to take back once the closes of a pass at a loss limit have gone out. */
let afterCloses: string[] = [];
/** How long a close at a loss limit that Propr neither lists nor refuses is waited for (ms). */
const CLOSE_LOST_MS = 15_000;
/** How long everything is looked at every two seconds while it is being closed; after that, by the loop alone (ms). */
const CLOSING_FAST_MS = 5 * 60_000;
/** How soon a close at a loss limit is sent anew when the position is still listed (ms). */
const CLOSE_AGAIN_MS = 5_000;
const AWAY = "price went away";
const FULL = "too much is on";
/** The trades whose resting orders had no room on the loop's last pass. */
let tightBefore = new Set<string>();
/** A resting order taken back for one of these is not a decision: the call is looked at afresh on the next pass. */
const AGAIN = [AWAY, "the coach is in", "waits for his trigger", FULL, "resized", "the day's loss limit is reached", "did not fill", "the coach changed it", "sent again with its wider stop", "a nearer level"];
/** Of those, the ones that say nothing against the trade itself: an order that filled while being taken back for one is kept. */
const KEEP_IF_FILLED = [AWAY, "the coach is in", "resized", "did not fill", "sent again with its wider stop", "a nearer level"];
/** How many times an order is sent before it is no longer waited for (a pass every 20 s). */
const STALE_SENDS = 4;
/** Passes in a row the account must be missing from Propr's list before the challenge is taken as ended. */
const ACCOUNT_GONE_PASSES = 5;
let accountGone = 0;
/**
 * Of those, the ones that go straight out again, at the price or the size of now: the coach got in while ours waited, an
 * order at the price did not fill, another size or stop, or a level nearer to price takes its place. Until the next pass
 * nothing of the call is on the book.
 */
const RESENT = [AGAIN[1], AGAIN[4], AGAIN[6], AGAIN[7], AGAIN[8], AGAIN[9]];
/** A pass took such an order back: one more is asked for when it ends. Once for each order, not again while its cancel is still to show. */
let resend = false;
/** In place of a met condition's wording: the coach changed it, and only this record's own check may mark it met again. */
export const ANEW = "anew";
/** Orders for one breakout that may go unfilled before it is put aside. */
const BREAK_TRIES = 5;
/** Whether a call's first step is still to come. */
const firstOpen = (doc: ProprLive, c: CoachTrade): boolean => {
  const f = firstOf(c);
  return !!f && doc.first?.[c.id]?.at == null;
};
/** Whether a call was seen short of its entry, as it stands now: a changed side or entry is a new call. */
const brokeFor = (doc: ProprLive, c: CoachTrade): boolean => {
  const b = doc.broke?.[c.id];
  const plan = b && pilotPlan(c);
  // A condition or a first step he has added since makes the entry the pullback after it.
  return !!plan && plan.side === b.side && plan.entry === b.entry && !triggerOf(c) && !firstOf(c);
};
/**
 * The wider stop a trade of the coach who is out on a candle's close holds on the book, when the trade is sized to
 * his price: on this market, not one beside crypto, and not with the owner's own stop.
 */
export const wideStop = (c: CoachTrade | undefined | null, k: { coin: string; stop: number }, gap: number | undefined, szDecimals: number): { tf: string; price: number; hard: number } | null => {
  const cs = c && !gap && !k.coin.includes(":") && c.stopBy !== "you" ? closeStop(c) : null;
  return cs && Math.abs(cs.price - k.stop) <= cs.price * 1e-6 ? { tf: cs.tf, price: cs.price, hard: hlPrice(cs.hard, szDecimals) } : null;
};
/** Hold a call to the size by its coach that the order out now went at: one sent again may have gone at the usual size for want of room. */
const keepSize = (doc: ProprLive, t: LiveTrade): void => void ((doc.sized ??= {})[t.id] = { coach: t.source, share: t.ticket.share ?? 1 });
/** What an order and its parts lose with the stop at `stop`, fees in and out. */
export const countedTo = (k: ProprTicket, stop: number): number => Math.round([{ entry: k.entry, size: k.size }, ...(k.rungs ?? [])].reduce((x, r) => x + r.size * (Math.abs(r.entry - stop) + r.entry * 2 * PROPR_FEE), 0) * 100) / 100;
/** Before this, a condition could be marked met on a touch alone. */
const SEEDED_BEFORE = Date.UTC(2026, 11, 25, 18, 35);
/** How long after a part went off the owner can take another. */
const CUT_WAIT_MS = 30_000;
/** How often an order nobody follows was asked to be cancelled, by its id. */
const strayTries = new Map<string, number>();
/** How old an order must be before it counts as one nobody follows. */
const STRAY_AGE_MS = 3 * 60_000;
/** And how old it may be: a waiting call is good for weeks at most. */
const STRAY_MS = 60 * 86_400_000;
/** When this server began (ms). For its first minutes the one it replaces may still be making passes. */
let began = Date.now();
export const setBegan = (ms: number): void => void (began = ms);
/** No new trade is sent this soon after the start; what is on is followed as ever. */
const SETTLE_MS = 3 * 60_000;
/**
 * Whether the server this one replaces is gone: three minutes after the start, or sooner when that server has said
 * so itself. Render starts the new server, then stops the old one with SIGTERM: on its way out the old one makes no
 * more passes and leaves its name (`sayLeft`). A deploy kept every new call, and the owner's own order, waiting the
 * whole three minutes, however soon the old server was gone: dozens of times on a day with many of them.
 * Without that word (a server that crashed, or one from before this was built) it is three minutes, as it was.
 */
export const oldGone = (now: number): boolean => now - began > SETTLE_MS || beforeLeft;
/** This server's own name: no two starts share one. */
const BOOT = `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
/** The server that made passes before this one, by the name it left; null when none did. Not asked yet when undefined. */
let before: string | null | undefined;
/** That server has said it left, and that no server before it was still about. */
let beforeLeft = false;
const serverWord = async (id: string): Promise<{ boot?: string; settled?: boolean; at?: number } | null> => {
  const [row] = await sql<{ body: string }[]>`SELECT body FROM call_sheet_docs WHERE collection = 'server' AND id = ${id}`;
  try {
    return row ? JSON.parse(row.body) : null;
  } catch {
    return null;
  }
};
// Not through the Call Sheet's store: these are no documents of the page's, and no page is told of them.
const sayWord = (id: string, word: object) =>
  sql`INSERT INTO call_sheet_docs (collection, id, body, version, updated_at) VALUES ('server', ${id}, ${JSON.stringify(word)}, 1, ${new Date().toISOString()})
    ON CONFLICT (collection, id) DO UPDATE SET body = EXCLUDED.body, version = call_sheet_docs.version + 1, updated_at = EXCLUDED.updated_at`;
/**
 * Under the lock, at the start of a pass: who made passes before this server (asked once, and this one's name put in
 * its place), and, while new trades still wait for it to be gone, whether it has said so.
 */
async function whoElse(now: number): Promise<void> {
  if (before === undefined) {
    const was = (await serverWord("propr"))?.boot;
    await sayWord("propr", { boot: BOOT });
    before = typeof was === "string" && was !== BOOT ? was : null;
  }
  if (before == null || oldGone(now)) return;
  // Another has made a pass since this one took its name down: it is not gone because the one before is.
  if ((await serverWord("propr"))?.boot !== BOOT) return;
  const left = await serverWord("proprLeft");
  // One that left while it was itself still waiting for the server before it says nothing of that one. Nor does one that
  // left before this one started: it was not what Render replaced (a deploy that failed, a rollback), and that is about still.
  if (left?.boot === before && left.settled === true && Number(left.at) > began) beforeLeft = true;
}
/**
 * This server's last word, on SIGTERM: no new pass or press from here on, and what is under way is finished: an order cut
 * off while Propr answers would be sent again by the next server, and a press cut off between two steps left half done.
 * Then its name, for the server that replaces it. Nothing is said by one that never made a pass, nor by one whose work
 * will not end (the next server waits its three minutes then).
 */
export async function sayLeft(now = Date.now(), ms?: number): Promise<void> {
  leaving = true;
  stopProprLive();
  if (!(await finished(working, ms))) return;
  if (before === undefined) return;
  await sayWord("proprLeft", { boot: BOOT, settled: oldGone(now), at: now });
  console.log("[propr-live] said that this server left");
}
/** The lost ladder waits longer: it is sent again only once. */
const LOST_MS = 6 * 60_000;
/**
 * Trades whose resting order the server being replaced at a deploy took back by mistake (26 Dec 2026), by the call
 * and the moment it was sent: sent again, once, when that server is surely gone.
 */
const LOST: Record<string, number> = { "2026-12-25-loma-zec-1": 1798246185198 };
/** A zone whose parts were taken back for want of room before that was remembered (26 Dec 2026), by call and moment sent. */
const NO_ROOM: Record<string, number> = { "2026-12-25-loma-zec-1": 1798247408109 };
/** When the account was last read (ms). */
let readAt = 0;
/** Whether the pass before this one asked for Hyperliquid's prices: then this one will too. */
let pricesAsked = false;
/** How old prices asked for at the start of a pass may be when they are first used (ms): older, they are read anew. */
let aheadMs = 1_500;
/** For tests. */
export const setAhead = (ms: number): void => void (aheadMs = ms);
export const proprReadAt = (): number => readAt;
/** A call without the target of the owner's that he has since taken away on its trade. */
export const untargeted = (doc: ProprLive, c: CoachTrade): CoachTrade => {
  const when = doc.untarget?.[c.id];
  const own = ownOf(c);
  return when != null && own.target != null && !(Date.parse(own.at?.target ?? "") > when) ? { ...c, own: { ...own, target: undefined } } : c;
};
/**
 * At a loss limit, what was on the account beside the trades here: its positions closed, its orders to open taken
 * back, then the stops and targets of what is gone. Only what was there as the limit was reached, and what those
 * orders filled: what the owner does afterwards is his own.
 */
async function pullRest(doc: ProprLive, positions: PxPosition[], all: () => Promise<PxOrder[]>, now: number): Promise<void> {
  const account = doc.account!;
  const pull = doc.pull!;
  const running = doc.trades.filter((t) => t.state !== "done");
  const on = (id: string) => positions.find((p) => p.positionId === id && num(p.quantity) > 0);
  for (const [id, x] of Object.entries(pull.positions)) {
    const p = on(id);
    if (!p) {
      // Gone once several of the loop's passes say so.
      if (counts && (x.gone = (x.gone ?? 0) + 1) >= GONE_PASSES) delete pull.positions[id];
      continue;
    }
    delete x.gone;
    // Trades here are on it: they close what is theirs, and what is left of it then goes here.
    if (running.some((t) => t.ticket.coin === p.base && t.ticket.side === p.positionSide) || now - x.at < CLOSE_AGAIN_MS) continue;
    x.n++;
    x.at = now;
    const side = p.positionSide === "short" ? "short" : "long";
    if (x.n === 3) tell(`${p.base} ${side}: it does not close on Propr. Close it by hand in the Propr app.`);
    // Kept before it is sent. Should its answer be lost, another closes only what is left of the same position.
    await save(doc);
    try {
      await propr.send(account, [outOrder(account, p.base, side, id, num(p.quantity), true, idOf(account, now, id, `pull${x.n}`))]);
    } catch (err) {
      console.error(`[propr-live] ${p.base} ${side}, on beside the trades here: ${said(err)}`);
      if (err instanceof ProprRefused) x.at = 0;
    }
  }
  const list = !pull.orders || Object.keys(pull.orders).length ? await all().catch(() => null) : null;
  if (list && !pull.orders) {
    const own = new Set(doc.trades.flatMap((t) => Array.from(idsOf(account, t))));
    pull.orders = {};
    for (const o of list) {
      // Read late, one he has put in since is his own.
      if (!isLive(o) || own.has(o.intentId) || (ulidMs(o.intentId) ?? 0) > pull.at) continue;
      // One that does not say whether it only takes off is told by its kind: a stop is not taken for one that gets in.
      const opens = o.reduceOnly === false || (o.reduceOnly == null && !/take|stop/i.test(o.type));
      if (opens) pull.orders[o.orderId] = {};
      else {
        const its = Object.keys(pull.positions).find((id) => (o.positionId ? o.positionId === id : on(id)?.base === o.base));
        if (its) pull.orders[o.orderId] = { exit: its };
      }
    }
  }
  for (const [id, x] of list ? Object.entries(pull.orders!) : []) {
    const o = list!.find((y) => y.orderId === id);
    // A stop or target stays while what it guards does.
    if (x.exit && pull.positions[x.exit]) continue;
    if (!x.exit && o && num(o.cumulativeQuantity) > 0) {
      // Filled, or in part, before it could be taken back: what it got goes too.
      const got = o.positionId ?? positions.find((p) => p.base === o.base && p.positionSide === orderSide(o))?.positionId;
      if (got) pull.positions[got] ??= { n: 0, at: 0 };
      else if (!counts || (x.gone = (x.gone ?? 0) + 1) < GONE_PASSES) continue;
    }
    if (o && isLive(o)) await propr.cancel(account, id).catch((err) => console.error(`[propr-live] an order beside the trades here: ${said(err)}`));
    // Let go of once the list has it as over, or for several passes not at all.
    else if (o || (counts && (x.gone = (x.gone ?? 0) + 1) >= GONE_PASSES)) delete pull.orders![id];
  }
  if (!running.length && !Object.keys(pull.positions).length && pull.orders && !Object.keys(pull.orders).length) delete doc.pull;
}

/** Why it cannot be started now: past a loss limit it would close, on its first pass, whatever the owner has opened since. */
async function whyNotYet(doc: ProprLive): Promise<string | null> {
  if (lossHalted(doc) && (doc.pull || doc.trades.some((t) => t.state !== "done"))) return "Still closing everything. Try again when nothing is on.";
  const now = Date.now();
  const fills = await propr.fills(doc.account!);
  const { day, total } = results(fills, stillOn(fills, await propr.positions(doc.account!), now), now);
  return !lossOut(doc.size, day, total) ? null : lossOut(doc.size, 0, total) ? "The account is at its loss limit in all." : "Today's loss limit is reached. Start again after midnight UTC.";
}
/** One pass. Call it only through `proprLiveTick`, which holds the lock. */
async function pass(now: number): Promise<void> {
  const kept = await readLive(true);
  if (!kept) return;
  // Asked for all the same when it fails: it is three minutes then, as without it.
  await whoElse(now).catch((err) => console.error(`[propr-live] the server before: ${said(err)}`));
  let doc = kept;
  for (const which of ["test", "testOther", "testBoth"] as const) {
    const was = doc[which];
    if (was?.state !== "running") continue;
    // The lock is ours, so whoever ran the test is gone: what it left is cleared.
    const coin = which === "test" ? TEST_COIN : which === "testOther" ? TEST_OTHER : was.coin;
    const gone = !doc.account || !coin || (await clear(doc.account, coin, CLEAR_LOOKS));
    doc[which] = { ...was, state: "failed", steps: [...was.steps, { what: "Server restarted", ok: false }, ...(gone ? [] : [{ what: `${coin} is still on the account`, ok: false }])] };
    if (!gone) tell(`the test could not close its ${coin} order. Close it by hand in the Propr app.`);
    await save(doc);
  }
  const running = () => doc.trades.filter((t) => t.state !== "done");
  if (!doc.account) return void (onNow = null);
  const writes = proprWrites();
  // Off with nothing of its own on, the account is only looked at, once a minute, for the page.
  const idle = !doc.on && !running().length && !doc.pull;
  if (idle) onNow = null;
  if (idle && now - readAt < 60_000) return;
  let before = JSON.stringify(doc);
  const account = doc.account;
  // Asked for together, not one after the other: the pass is as long as the slowest of them. Whether the challenge
  // still runs is looked at first all the same, and the rest is not used when it does not.
  const later = <T>(p: Promise<T>) => (p.catch(() => undefined), p);
  const asked = { fills: later(propr.fills(account)), positions: later(propr.positions(account)) };
  let listed = ordersOnce(account);
  if (running().length) listed.warm();
  // Hyperliquid's prices too, when the last pass needed them: they were asked for only once Propr's lists were in,
  // so every pass with an order resting or a call waiting was one more answer long, and so was a new call's order.
  const ahead = !idle && pricesAsked ? { at: 0, failed: false, read: fetchAllMidsNow() } : null;
  ahead?.read.then(() => (ahead.at = Date.now()), () => (ahead.failed = true));
  pricesAsked = false;
  if (!idle && !(await propr.accounts()).some((a) => a.id === account)) {
    // One read without it is not the end: nothing is touched, stops stay on the book, until several in a row agree.
    if (counts) accountGone++;
    if (accountGone < ACCOUNT_GONE_PASSES) {
      console.error(`[propr-live] the account was not in Propr's list (${accountGone} of ${ACCOUNT_GONE_PASSES})`);
      return;
    }
    if (doc.on) tell("the challenge is no longer active. Switched off.");
    doc.on = false;
    doc.halted = "the challenge is no longer active";
    delete doc.pull;
    onNow = null;
    for (const t of running()) Object.assign(t, { state: "done", how: "the challenge ended", closedAt: now, sends: [] });
    await save(doc);
    return;
  }
  accountGone = 0;
  let [fills, positions] = await Promise.all([asked.fills, asked.positions]);
  let { day, total } = results(fills, positions, now);
  if (lossOut(doc.size, day, total) && !lossHalted(doc) && !idle) {
    // Everything goes on this, so it is read twice, the fills before the positions: a stop hit between the two reads
    // counts as lost and as still on. When the second read fails, the first stands.
    await new Promise((r) => setTimeout(r, Math.min(testWait, 1_500)));
    try {
      const again = await propr.fills(account);
      positions = await propr.positions(account);
      fills = again;
      listed = ordersOnce(account);
    } catch (err) {
      console.error(`[propr-live] the loss, read again: ${said(err)}`);
    }
    ({ day, total } = results(fills, stillOn(fills, positions, now), now));
  }
  doc.day = Math.round(day * 100) / 100;
  doc.total = Math.round(total * 100) / 100;
  doc.positions = livePositions(positions);
  readAt = now;
  if (idle) {
    if (JSON.stringify(doc) !== before) await save(doc);
    return;
  }
  const calls = new Map<string, CoachTrade>();
  const sheet = await callSheetStore.list("trades");
  if (!sheet.length) await reallyNone("trades");
  for (const r of sheet) {
    const c = coachTrade(r.body, r.id);
    // Traded as the owner set it, where he corrected a price or said what it waits for.
    if (c) calls.set(r.id, proprCall(untargeted(doc, c)));
  }
  const out = lossOut(doc.size, day, total);
  // Also after Stop, while trades of its own are still on.
  if (out && !lossHalted(doc)) {
    doc.on = false;
    doc.halted = `${LOSS}: ${usd(day)} today, ${usd(total)} in all`;
    // What the owner has on the account beside the trades here counts to the loss too, and goes with them. Only what is there now.
    doc.pull = { at: now, positions: Object.fromEntries(positions.filter((p) => num(p.quantity) > 0).map((p) => [p.positionId, { n: 0, at: 0 }])), orders: null };
    tell(`${doc.halted}. Closing everything and switched off.`);
  }
  if (doc.on) delete doc.pull;
  const halted = lossHalted(doc);
  // Closing, it is looked at again every two seconds until nothing is left. Not for ever: a market that is shut, say, refuses for hours.
  const going = running();
  const left = halted && !!doc.pull && now - doc.pull.at < CLOSING_FAST_MS && (!doc.pull.orders || Object.values(doc.pull.orders).some((o) => !o.exit) || going.some((t) => t.state === "resting") || positions.some((p) => doc.pull!.positions[p.positionId] || going.some((t) => t.ticket.coin === p.base && t.ticket.side === p.positionSide)));
  onNow = { size: doc.size, day, total, positions: halted ? [] : doc.positions, left };
  const off = !doc.on ? doc.halted ?? "switched off" : day <= -PROPR_LIMITS.dayLoss * doc.size ? "the day's loss limit is reached" : null;
  const read = otherReader(now);
  let all: Promise<Record<string, number>> | null = null;
  // Those asked for at the start when they are still on their way or came a moment ago (Propr was no slower than
  // Hyperliquid by much); read now, as they always were, when they are older than that or had failed by then. Not when
  // they fail while waited for: that read has tried three times, and three more would hold the pass as long again.
  const prices = () => {
    pricesAsked = true;
    return ahead && !ahead.failed && (!ahead.at || Date.now() - ahead.at < aheadMs) ? ahead.read : fetchAllMidsNow();
  };
  const mid = async (coin: string) => (await (all ??= prices()))[coin];
  const levels = await levelCalls(doc, !off && otherOn(doc), now, read).catch((err) => {
    console.error(`[propr-live] levels: ${said(err)}`);
    return null;
  });
  // Every waiting call's condition as it was first seen: one that changes is checked anew, whoever saw the old one met.
  for (const c of calls.values()) {
    if (c.status !== "planned") continue;
    // His own rule with when he set it: said again, even the same, it is met anew.
    const as = (JSON.stringify(triggerOf(c)) ?? "null") + (c.condBy === "you" ? ` ${ownOf(c).cond?.at ?? ""}` : c.condBad ? " unread" : "");
    const plan = pilotPlan(c);
    const nowAs = plan ? `${plan.side} ${plan.entry} ${plan.stop}` : "";
    const wasAs = doc.planAs?.[c.id];
    // Changed at some moment since the last look, which may be long ago: Propr was off, or the server.
    if (wasAs?.as !== nowAs) (doc.planAs ??= {})[c.id] = { as: nowAs, at: wasAs ? doc.lookedAt ?? 0 : 0 };
    const was = doc.condAs?.[c.id];
    (doc.condAs ??= {})[c.id] = as;
    if (was != null && was !== as) {
      delete doc.triggered?.[c.id];
      (doc.metAs ??= {})[c.id] = ANEW;
    }
    const f = JSON.stringify(firstOf(c));
    if (f === "null") delete doc.first?.[c.id];
    // Counted from when he gave the call; a step added to it or changed since, from now. From the day after, where only the day is known.
    else if (doc.first?.[c.id]?.as !== f) (doc.first ??= {})[c.id] = { as: f, since: was != null ? now : Math.min(now, postedAtSec(c) == null ? ((saidSec(c) ?? 0) + 86_400) * 1000 : postedAtSec(c)! * 1000) };
  }
  // Not after a while without a look: when he got in is not known then, and it counts from when he gave the plan.
  const watched = now - (doc.lookedAt ?? 0) < 15 * 60_000;
  if (calls.size) doc.lookedAt = Math.floor(now / 300_000) * 300_000;
  // The coach got into a plan of his: that is his word over the conditions it was saved with. Not one a price replay
  // marked open, nor one from long ago or that does not say when: price may have been to his stop since, and nothing here would know.
  const gotIn = new Set<string>();
  for (const id of calls.size ? Object.keys(doc.condAs ?? {}) : []) {
    if (calls.get(id)?.status === "planned") continue;
    if (calls.has(id) && hisEntry(calls.get(id)!, now)) gotIn.add(id);
    if (watched && calls.get(id)?.status === "open") (doc.inAt ??= {})[id] = now;
    delete doc.condAs![id];
    delete doc.planAs?.[id];
  }
  for (const id of calls.size ? Object.keys(doc.first ?? {}) : []) if (calls.get(id)?.status !== "planned") delete doc.first![id];
  for (const id of calls.size ? Object.keys(doc.inAt ?? {}) : []) if (calls.get(id)?.status !== "open") delete doc.inAt![id];
  for (const id of calls.size ? Object.keys(doc.metAs ?? {}) : []) if (!calls.has(id) || (doc.metAs![id] === ANEW && calls.get(id)!.status !== "planned")) delete doc.metAs![id];
  // The owner changed a price or the condition of a call that was put aside: looked at again.
  doc.decisions = doc.decisions.filter((d) => {
    const c = d.ticket ? null : calls.get(d.id);
    // Put aside while it waited, and he is in now: judged as a trade he is in.
    if (c && gotIn.has(d.id)) {
      (doc.taken ??= {})[d.id] = { openedAt: String(c.openedAt), was: d };
      return false;
    }
    // A call saved before its stop was known, and it has one now: judged as any other. One the coach is in only for a
    // day after he said it: price may have been through that stop since, and nothing here would know.
    if (c && d.why === NO_PLAN && pilotPlan(c) && (c.status === "planned" || now - (saidSec(c) ?? 0) * 1000 < 24 * 3600_000)) return false;
    // Put aside for its target before it was asked where price was when he said it.
    if (c?.status === "planned" && d.why === "price is past the target") return false;
    const at = c?.status === "planned" ? Date.parse(String(ownOf(c).editedAt ?? "")) : NaN;
    return !(at > Date.parse(d.at));
  });
  // A condition that was met is met as it stood: changed by the coach since, it is checked anew, here on prices
  // and candles only, as the paper pilot does not look again when a condition changes.
  for (const id of calls.size ? Object.keys(doc.triggered ?? {}) : []) {
    const c = calls.get(id);
    if (!c) {
      delete doc.metAs?.[id];
      continue;
    }
    const as = JSON.stringify(triggerOf(c));
    if (doc.metAs?.[id] == null) (doc.metAs ??= {})[id] = as;
    else if (doc.metAs[id] !== as && c.status === "planned") {
      delete doc.triggered![id];
      doc.metAs[id] = ANEW;
    }
  }
  // What the paper pilot has seen of a waiting call's condition, for the calls this record does not know it of yet.
  // The owner's condition that does not read is never met: an order resting for such a call is taken back.
  const unsure = (c: CoachTrade | undefined) => !!c && c.status === "planned" && (!!c.condBad || proprHeld(c) || (!!triggerOf(c) && !doc.triggered?.[c.id]) || firstOpen(doc, c));
  if (Array.from(calls.values()).some((c) => unsure(c) && now - (saidSec(c) ?? 0) * 1000 < PROPR_LIMITS.staleWaitMs)) {
    const row = await callSheetStore.get("meta", "pilot");
    const paper = row ? (JSON.parse(row.body) as PilotDoc) : null;
    // The paper pilot counts a touch: its word is not taken for a call that waits for a candle to close.
    for (const p of paper?.positions ?? []) if (unsure(calls.get(p.id)) && now - (saidSec(calls.get(p.id)!) ?? 0) * 1000 < PROPR_LIMITS.staleWaitMs && doc.metAs?.[p.id] !== ANEW && calls.get(p.id)!.condBy !== "you" && !calls.get(p.id)!.condBad && !proprHeld(calls.get(p.id)!) && !triggerOf(calls.get(p.id)!)?.close && (wasFilled(p) || (p.state === "waiting" && p.via && p.via !== "trigger"))) (doc.triggered ??= {})[p.id] = now;
  }
  // What is on, to the stops in force: a resting order that could with it end the day past its limit is pulled.
  // Only when two of the loop's passes in a row say so: as an order fills or a trade is stopped, Propr's lists and the
  // record may count it twice for a pass, and an order taken back loses its place (the owner's own does not return).
  const tight = noRoom(doc.size, liveBook(doc, positions, [], fills, now), doc.trades);
  const crowded = new Set(Array.from(tight).filter((id) => counts && tightBefore.has(id)));
  if (counts) tightBefore = tight;
  /** A call's size by its coach: the one its order went out at, where that was kept, or what he is set to now. */
  const shareOf = (id: string, source: string) => doc.sized?.[id]?.share ?? coachShare(doc.coach, source, doc.size);
  /** Whether a resting order, taken back now, would be sent again at another size: its market read, price near, and room for it. */
  const otherSize = async (t: LiveTrade, call: CoachTrade): Promise<boolean> => {
    if (!counts || !oldGone(now)) return false;
    const on = await placed(doc, call, mid, read, now).catch(() => null);
    if (!on || "waits" in on || !on.market) return false;
    const book = bookOf({ ...doc, trades: doc.trades.filter((x) => x !== t) }, positions, [], fills, now);
    const { ticket } = proprJudge(on.c, on.market, doc.size, book, now, doc.scale?.[t.id] ?? 1, brokeFor(doc, call), shareOf(t.id, t.source));
    return !!ticket && lossHolds(doc.size, book, ticket.risk) && Math.abs(ticket.risk - t.ticket.risk) > 0.1 * t.ticket.risk;
  };
  /**
   * Whether another coach's level, clearly nearer to price, would go out now if this level's order did not hold the
   * market: one order a market, and the level price is at was missed for one it had long left behind.
   */
  const nearerLevel = async (t: LiveTrade): Promise<boolean> => {
    if (!counts || off || !oldGone(now) || !levels) return false;
    const px = await read.mid(t.ticket.coin).catch(() => 0);
    if (!(px > 0)) return false;
    const book = liveBook({ ...doc, trades: doc.trades.filter((x) => x !== t) }, positions, [], fills, now);
    for (const c of levels.fresh) {
      if (!c.id.startsWith("lv:limit:") || otherMarket(c.instrument)?.coin !== t.ticket.coin) continue;
      if (!(Math.abs(px - t.ticket.entry) - Math.abs(px - c.entry!) > OTHER.nearer * px)) continue;
      const on = await placed(doc, c, mid, read, now).catch(() => null);
      if (!on || "waits" in on || !on.market) continue;
      const share = shareOf(c.id, String(c.source ?? ""));
      // As it would be sent: at the usual size where the day has no room for its coach's larger one.
      for (const at of share > 1 ? [share, 1] : [share]) {
        const { ticket } = proprJudge(on.c, on.market, doc.size, book, now, doc.scale?.[c.id] ?? 1, brokeFor(doc, c), at);
        if (ticket && lossHolds(doc.size, book, ticket.risk)) return true;
      }
    }
    return false;
  };
  // Whether any running trade's orders were read: a pass that read none of them is one that failed, said at its end.
  const sight = { read: 0, unread: null as unknown };
  markShared(doc);
  if (halted) for (const t of running()) if (t.state === "open") t.how ??= LOSS;
  afterCloses = [];
  // At a loss limit what is on goes first: what only rests loses nothing meanwhile.
  for (const t of halted ? running().sort((a, b) => Number(b.state === "open") - Number(a.state === "open")) : running()) {
    if (t.quit && t.state === "open") t.how ??= QUIT;
    const level = t.id.startsWith("lv:");
    // A level whose prices could not be read is left as it stands, its stop on the book.
    if (level && !levels && !t.how) continue;
    // The owner's own trade has no coach behind it: his numbers stand, and it waits where he put it.
    const hand = isHand(t.id);
    const call = hand ? handCall(t) : level ? levels?.running.get(t.id) : calls.get(t.id);
    try {
      // The coach who is out on a candle's close: once ours is on, sized to his stop, the book's stop goes to the wider
      // one and his rule is watched here, on candles that ended after the fill. The owner's own stop stands over it.
      const wide = !level && !t.soft && t.mine?.stop == null ? wideStop(call, t.ticket, t.gap, (t.sz ??= (await hlMarket(t.ticket.coin)).szDecimals)) : null;
      // One on before this was built takes the wider stop now; one still resting whole is sent again with it.
      if (wide && t.state === "open") {
        t.soft = wide;
        // Counted to there from now; a stop already brought nearer than his price stays where it is.
        if (Math.abs(t.stop - hlPrice(wide.price, (t.sz ??= (await hlMarket(t.ticket.coin)).szDecimals))) <= wide.price * 1e-6) t.stop = wide.hard;
      }
      const widen = wide && t.state === "resting" ? AGAIN[8] : null;
      // Moved by him since to another candle's close: that one is watched from his post on, and the book's stop comes nearer with it.
      // One still waiting too: it may fill in this very pass, and its stop is then put where he has it now.
      const moved = t.soft && call ? movedClose(call, t.soft, t.mine?.stop == null ? t.stop : null, now) : null;
      if (moved) t.soft = { ...moved, hard: hlPrice(moved.hard, (t.sz ??= (await hlMarket(t.ticket.coin)).szDecimals)) };
      if (t.soft && t.state === "open" && !t.how && t.mine?.stop == null) {
        const long = t.ticket.side === "long";
        const last = (await closesOf(t.ticket.coin, t.soft.tf as CloseTf, 1, now)).at(-1);
        if (last != null && closedSince(t.ticket.coin, t.soft.tf as CloseTf, 1, Math.max(t.filledAt ?? now, t.soft.from ?? 0)) >= 1 && (long ? last < t.soft.price : last > t.soft.price)) t.how = `${t.soft.tf} close ${long ? "below" : "above"} ${hlWire(t.soft.price)}`;
      }
      // A price that cannot be read is not known, and nothing is done on it: the order is still taken back when it
      // is to be, and a fill still gets its stop.
      const px = t.state !== "resting" ? 0 : await (t.ticket.coin.includes(":") ? read.mid : mid)(t.ticket.coin).catch(() => 0);
      const away = !hand && !level && px > 0 && !t.ticket.market && Math.abs(px - t.ticket.entry) > PROPR_LIMITS.leave * px ? AWAY : null;
      // The coach got in while ours waited, or an order at the price did not fill: looked at again, at the price now.
      // Not a zone worked in parts: its first order rests at the zone's edge whether or not he is in.
      const late = t.state === "resting" && !level && !t.forced && !t.ticket.rungs && call?.status === "open" && now - t.at > 60_000 ? AGAIN[1] : null;
      // A breakout's order at the price of a minute ago that did not fill: looked at again, at the price now.
      const unfilled = t.state === "resting" && !level && t.ticket.market && (call?.status === "planned" || t.forced) && now - t.at > 60_000 ? "did not fill" : null;
      const full = crowded.has(t.id) ? FULL : null;
      // Another size by the owner's word, or for how clear the call reads now: that one only when it goes straight out again.
      // Not for a new size of its coach: that counts from the next call on.
      const resized = t.state === "resting" && !level && !hand && !t.forced && ((doc.scale?.[t.id] ?? 1) !== (t.scale ?? 1) || (t.ticket.coin.includes(":") && call != null && clearCall(call) !== !!t.clear && (await otherSize(t, call)))) ? AGAIN[4] : null;
      const early = t.state === "resting" && !level && !t.forced && unsure(call) ? AGAIN[2] : null;
      // Closing at a loss limit does not wait for the list of orders: the position is known, and that is enough. Asked
      // for once: every trade's own try would hold up the next one's close.
      const known = halted && t.state === "open" && positions.some((p) => p.positionId === t.positionId);
      const listing = await (known && sight.unread ? Promise.resolve([] as PxOrder[]) : listed.of(t.ticket.coin)).catch((err) => {
        sight.unread = err;
        if (known) return [] as PxOrder[];
        throw err;
      });
      // Its own by their ids, and what else is on its side of the coin. Never another trade's.
      const own = idsOf(account, t);
      const others = new Set(running().filter((x) => x !== t && x.ticket.coin === t.ticket.coin).flatMap((x) => Array.from(idsOf(account, x))));
      const orders = listing.filter((o) => own.has(o.intentId) || (!t.shared && !others.has(o.intentId) && orderSide(o) === t.ticket.side));
      const { pos, spent } = await holding(doc, account, t, listing, positions, fills, writes);
      sight.read++;
      // A level's order is taken back to go out again only once Propr lists it: before that there is nothing to cancel.
      // Not one the owner gave a stop or target of his own, which a new order would lose, nor beside an order not ours.
      const swaps = t.state === "resting" && t.id.startsWith("lv:limit:") && !t.mine && orders.some((o) => o.intentId === idOf(account, t.at, t.id, "entry") && isLive(o));
      const left = swaps && px > 0 && Math.abs(t.plan.entry - px) / px > OTHER.leave ? AWAY : null;
      const ours = ["entry", "stop", "target"].map((x) => idOf(account, t.at, t.id, x));
      const alone = !listing.some((o) => isLive(o) && !ours.includes(o.intentId));
      const nearer = swaps && alone && !left && !t.quit && (await nearerLevel(t)) ? AGAIN[9] : null;
      const his = call ? shiftCall(call, t.gap ?? 0) : null;
      const why = (t.quit ? QUIT : null) ?? off ?? early ?? late ?? unfilled ?? resized ?? widen ?? away ?? left ?? full ?? nearer;
      await follow(doc, t, his, orders, pos, spent, now, why, fills);
      // Parts of its zone taken back for want of room: out again, the nearest first, as far as there is room now. The
      // loop's passes only, and not while the server this one replaces may still act on a record without them.
      if (NO_ROOM[t.id] === t.at && !t.room && t.rungs) t.room = t.rungs.map((r) => r.id);
      if (!why && counts && oldGone(now) && t.room?.length) {
        const book = liveBook(doc, positions, [], fills, now);
        // One whose cancel never got through still rests: it was not taken back.
        t.room = t.room.filter((id) => !orders.some((o) => o.intentId === id && isLive(o)));
        const fits: number[] = [];
        let risk = t.rest ?? 0;
        for (const i of partsAgain(t, his, orders.find((o) => o.intentId === idOf(account, t.at, t.id, "entry")) ?? null, orders, pos, t.sz ?? 0, now, doc.inAt?.[t.id])) {
          const more = partRisk(t, i);
          if (!lossHolds(doc.size, book, risk + more + 0.01)) break;
          fits.push(i);
          risk += more;
        }
        if (fits.length) {
          t.again = (t.again ?? 0) + 1;
          for (const i of fits) {
            t.room = t.room.filter((id) => id !== t.rungs![i].id);
            t.rungs![i] = sendPart(account, t, i);
          }
          t.rest = Math.round(risk * 100) / 100;
          await save(doc);
          for (const s of t.sends) await deliver(account, s);
          await save(doc);
        }
      }
      // No other pass takes his order up again, so he hears that it is gone.
      if (hand && (t.state as LiveTrade["state"]) === "done" && !t.filledAt && !t.quit) tell(`your ${t.ticket.coin} ${t.ticket.side} order is off: ${t.how}`);
    } catch (err) {
      // One trade's trouble must not leave the others unwatched.
      console.error(`[propr-live] ${t.ticket.coin}: ${said(err)}`);
    }
  }
  for (const o of afterCloses) await propr.cancel(account, o).catch((err) => console.error(`[propr-live] an order to take back: ${said(err)}`));
  if (halted && doc.pull) await pullRest(doc, positions, listed.all, now);
  // Again with what filled in this pass, so that the next, which reads the lists anew, is the second to say so.
  // Not while the list lacks the position of a trade that is on: what filled of it in part would count beside its whole.
  if (counts && doc.trades.every((t) => t.state !== "open" || positions.some((p) => p.positionId === t.positionId))) tightBefore = noRoom(doc.size, liveBook(doc, positions, [], fills, now), doc.trades);

  const today = new Date(now).toISOString().slice(0, 10);
  if (doc.reported !== today) {
    if (doc.reported) {
      const ended = doc.trades.filter((t) => t.state === "done" && t.filledAt && t.closedAt && new Date(t.closedAt).toISOString().slice(0, 10) === doc.reported);
      tell(`${doc.reported}: ${usd(ended.reduce((s, t) => s + (t.pnl ?? 0), 0))} from ${ended.length} closed, ${running().filter((t) => t.state === "open").length} open, ${usd(total)} in all`);
    }
    doc.reported = today;
  }

  // What was seen and done for the running trades is saved before new calls are looked at: when Hyperliquid's prices or
  // markets cannot be read the pass ends there, and the next would find and tell the same fill again, and never close it.
  if (JSON.stringify(doc) !== before) await save(doc);
  before = JSON.stringify(doc);

  // An entry of ours that no trade follows (its record was lost between two servers at a deploy, say) is taken back:
  // left there it would fill with nobody watching, and it keeps its coin taken. Ours is told by its id, which is
  // made of the account, a call and the moment it was decided; anyone else's order is never touched. Only an order
  // that opens a position is: its stop and target go with it on Propr, and one that has filled keeps them.
  const short = (x: string | undefined) => String(x ?? "").split(":").pop()!;
  const followed = running().map((t) => ({ coin: short(t.ticket.coin), side: t.ticket.side }));
  // By side: a trade the other way does not follow it, and it would close that one when it fills.
  // Where a coin takes several, by its name alone: another trade on its side does not follow it.
  const named = severalOn(doc) ? running().map((t) => idsOf(account, t)) : null;
  const has = (o: PxOrder) => named ? named.some((s) => s.has(o.intentId)) : followed.some((t) => [short(o.base), short(o.asset)].includes(t.coin) && orderSide(o) === t.side) || positions.some((p) => short(p.base) === short(o.base) && orderSide(o) === p.positionSide);
  // The loop's passes only: three tries are three of its looks, not three woken a moment apart.
  const strays = (calls.size && counts ? await listed.all().catch(() => [] as PxOrder[]) : []).filter((o) => isLive(o) && /^limit$/i.test(o.type) && !(num(o.triggerPrice) > 0) && !(num(o.cumulativeQuantity) > 0) && !has(o) && (strayTries.get(o.orderId) ?? 0) < 3);
  for (const o of strays) {
    const ms = ulidMs(o.intentId);
    // One just sent may be followed by the other server of a deploy, whose record is newer: left alone at first.
    if (ms == null || now - ms < STRAY_AGE_MS || now - ms > STRAY_MS) continue;
    if (!Array.from(calls.keys()).some((id) => ENTRY_NAMES.some((part) => idOf(account, ms, id, part) === o.intentId))) continue;
    strayTries.set(o.orderId, (strayTries.get(o.orderId) ?? 0) + 1);
    try {
      // Said only when it was taken back, and tried three times at most.
      if (await propr.cancel(account, o.orderId)) tell(`took back an order on ${o.base} that no trade here followed`);
    } catch (err) {
      console.error(`[propr-live] stray ${o.base}: ${said(err)}`);
    }
  }

  // The test of several on one coin failed a moment ago, and an order of its that was not listed then is there now.
  const tried = doc.testBoth;
  if (counts && tried?.state === "failed" && tried.coin && tried.ms && now - tried.ms < TEST_LATE_MS && !running().some((t) => t.ticket.coin === tried.coin)) {
    const its = new Set(["a", "b", "c", "d"].map((n) => idOf(account, tried.ms!, TEST_BOTH_ID, `${n} entry`)));
    // Taken back while it rests. One that has filled may share its position with something of the owner's: he is told, once.
    for (const o of (await listed.all().catch(() => [] as PxOrder[])).filter((x) => its.has(x.intentId))) {
      if (isLive(o)) await propr.cancel(account, o.orderId).catch((err) => console.error(`[propr-live] late test order: ${said(err)}`));
      else if (!tried.told && num(o.cumulativeQuantity) > 0 && positions.some((x) => x.base === tried.coin && (o.positionId ? x.positionId === o.positionId : x.positionSide === orderSide(o)))) {
        tried.told = true;
        // Kept first: a pass that fails further on would say it again every time.
        await save(doc);
        tell(`an order of the failed test filled late: ${hlWire(num(o.cumulativeQuantity))} ${tried.coin} ${orderSide(o)} is on, with its stop. Close it.`);
      }
    }
  }

  // Trades that shared a position, and Propr holds more of it than they do: the owner's own, or a guess of ours that was
  // wrong. Nobody here looks after that part, so he is told, once it has been so for a while.
  const extra: Record<string, number> = {};
  for (const p of counts ? positions : []) {
    const its = doc.trades.filter((t) => t.shared && t.positionId === p.positionId);
    if (!its.length || running().some((t) => !t.shared && t.ticket.coin === p.base && t.ticket.side === p.positionSide)) continue;
    const more = num(p.quantity) - sideOn(doc.trades, p.base, p.positionSide).reduce((x, t) => x + (ownQty(t) ?? 0), 0);
    if (!(more > num(p.quantity) * 1e-6)) continue;
    const n = (doc.extra?.[p.positionId] ?? 0) + 1;
    extra[p.positionId] = Math.min(n, GUESS_PASSES + 1);
    if (n === GUESS_PASSES) tell(`${p.base} ${p.positionSide}: Propr holds ${hlWire(Number(more.toFixed(8)))} that no trade here follows. Look whether it has a stop.`);
  }
  if (counts) {
    if (Object.keys(extra).length) doc.extra = extra;
    else delete doc.extra;
  }

  // Taken back only because price left: the call still stands, and goes out again when price is near.
  const lost = (t: LiveTrade) => now - began > LOST_MS && t.how === "cancelled" && LOST[t.id] === t.at;
  for (const t of putBack(doc, (t) => AGAIN.includes(t.how ?? "") || lost(t))) tell(`${t.ticket.coin} ${t.ticket.side}, sent by you, is off: ${t.how}`);
  const back = new Set(doc.trades.filter((t) => t.state === "done" && !t.forced && AGAIN.includes(t.how ?? "") && !t.filledAt && !t.quit && !isHand(t.id)).map((t) => t.id));
  for (const t of doc.trades) if (t.state === "done" && !t.forced && !t.filledAt && lost(t)) back.add(t.id);
  // Taken back for its age, and still good by its own time: the coach gave it longer since, or it went by its age alone.
  for (const t of doc.trades) if (t.state === "done" && t.how === TIMED_OUT && !t.filledAt && !t.quit && calls.get(t.id)?.status === "planned" && !tooOld(calls.get(t.id)!, t.posted, now)) back.add(t.id);
  // Or the coach got in after its time was up.
  for (const t of doc.trades) if (gotIn.has(t.id) && t.state === "done" && t.how === TIMED_OUT && !t.filledAt && !t.quit) {
    back.add(t.id);
    (doc.taken ??= {})[t.id] = { openedAt: String(calls.get(t.id)!.openedAt), was: { id: t.id, at: new Date(now).toISOString(), source: t.source, instrument: t.instrument, side: t.ticket.side, ticket: null, why: TIMED_OUT } };
  }
  if (back.size) {
    for (const t of doc.trades) if (back.has(t.id) && t.how === "did not fill") (doc.unfilled ??= {})[t.id] = (doc.unfilled[t.id] ?? 0) + 1;
    doc.trades = doc.trades.filter((t) => !back.has(t.id));
    doc.decisions = doc.decisions.filter((d) => !back.has(d.id));
  }
  // Put aside as a breakout before those were traded: looked at again. How it stood then is not known, so it is
  // not taken as one that was seen short of its entry.
  if (doc.decisions.some((d) => !d.ticket && d.why === "waits for a breakout" && !d.id.startsWith("lv:") && calls.has(d.id))) doc.decisions = doc.decisions.filter((d) => d.ticket || d.why !== "waits for a breakout" || d.id.startsWith("lv:") || !calls.has(d.id));
  // A call that is over, or no longer the one that was seen: its breakout is forgotten.
  for (const id of calls.size ? Object.keys(doc.broke ?? {}) : []) {
    const c = calls.get(id);
    if (!c || c.status !== "planned" || !brokeFor(doc, c)) delete doc.broke![id];
  }
  // The size a call's order was kept at goes with the call: until then an order taken back goes out again at it.
  for (const id of calls.size ? Object.keys(doc.sized ?? {}) : []) {
    const stands = id.startsWith("lv:") ? doc.levels?.[id.replace("lv:confirm:", "lv:limit:")] != null : ["planned", "open"].includes(calls.get(id)?.status ?? "");
    if (!stands && !doc.trades.some((t) => t.id === id && t.state !== "done")) delete doc.sized![id];
  }
  for (const id of calls.size ? Object.keys(doc.near ?? {}) : []) if (calls.get(id)?.status !== "open") delete doc.near![id];
  for (const id of calls.size ? Object.keys(doc.unfilled ?? {}) : []) if (calls.get(id)?.status !== "planned") delete doc.unfilled![id];
  // Conditions marked as met on the paper pilot's word before closes were checked here (25 Dec 2026, 18:35 UTC): a
  // call that waits for a candle to close and has not been sent is checked again, on candles.
  for (const [id, at] of Object.entries(doc.triggered ?? {})) {
    const c = calls.get(id);
    if (at < SEEDED_BEFORE && c && c.status === "planned" && triggerOf(c)?.close && !doc.trades.some((t) => t.id === id && t.state !== "resting")) delete doc.triggered![id];
  }

  // A plan taken up again on the coach's word may wait for room, or have its order taken back to go out again. Only while
  // the call still says he lately got in, at that same time; else what was decided before he did stands again.
  for (const [id, x] of calls.size ? Object.entries(doc.taken ?? {}) : []) {
    const c = calls.get(id);
    if (c && hisEntry(c, now) && c.openedAt === x.openedAt) continue;
    const sent = doc.trades.some((t) => t.id === id);
    // Its order or trade is there: the mark stays, for an order that is taken back to go out again.
    if (sent && (c?.status === "open" || c?.status === "planned")) continue;
    if (c && !sent) doc.decisions = [x.was, ...doc.decisions.filter((d) => d.id !== id)];
    delete doc.taken![id];
  }

  // Not while the server this one replaces may still act on a record without it: it would take the order back.
  if (!off && oldGone(now)) {
    const seen = new Set(doc.decisions.map((d) => d.id));
    // The decisions kept are so many: a call good for weeks may outlast its own.
    const had = new Set(doc.trades.map((t) => t.id));
    const fresh = Array.from(calls.values())
      .map((c) => ({ c, posted: saidSec(c) }))
      .filter((x): x is { c: CoachTrade; posted: number } => x.posted != null && (x.c.status === "planned" || x.c.status === "open" || x.posted >= doc.from) && x.c.wallet !== true && !seen.has(x.c.id) && !had.has(x.c.id) && !tooOld(x.c, x.posted * 1000, now, doc.inAt?.[x.c.id]))
      // The newest first: there is room for a few at once.
      .sort((a, b) => b.posted - a.posted);
    for (const c of levels?.fresh ?? []) fresh.push({ c, posted: postedAtSec(c)! });
    const waiting: NonNullable<ProprLive["waiting"]> = (doc.waiting = []);
    if (fresh.length) {
      let seenNow: PxOrder[] | null = null;
      for (const { c: his, posted } of fresh) {
        const over = his.status !== "planned" && his.status !== "open";
        let on = over ? { c: his, market: null } : await placed(doc, his, mid, read, now);
        // A level comes with its market: far from it, it waits like the rest.
        if (!("waits" in on) && on.market && waitsFar(on.c, on.market.mid)) on = { waits: true, off: typeof on.c.entry === "number" ? Math.abs(on.c.entry - on.market.mid) / on.market.mid : undefined };
        if ("waits" in on) {
          const plan = pilotPlan(his);
          if (plan) waiting.push({ id: his.id, source: String(his.source ?? ""), instrument: his.instrument, side: plan.side, entry: plan.entry, ...(on.off == null ? {} : { off: Math.round(on.off * 1000) / 1000 }), ...(on.cond ? { cond: on.cond } : {}) });
          continue;
        }
        const { c, market, gap } = on as { c: CoachTrade; market: ProprMarket | null; gap?: number };
        // As read for this pass: what is sent in it is in the record.
        seenNow ??= await listed.all();
        const book = bookOf(doc, positions, seenNow, fills, now);
        const level = his.id.startsWith("lv:");
        const step = doc.first?.[his.id];
        // Of the entry as it stands: one he moved since has not been broken.
        const [way, own] = [pilotPlan(c), pilotPlan(his)];
        const asked = own ? `${own.side} ${own.entry}` : "";
        const judged = (share: number, beyond = false) => {
          const j = proprJudge(c, market, doc.size, book, now, doc.scale?.[his.id] ?? 1, brokeFor(doc, his), share, { beyond, inAt: doc.inAt?.[his.id], through: !!step?.through && step.through === asked });
          // The coach who is out on a candle's close: on, its stop on the book is the wider one, so what it may lose
          // is counted to there from the start.
          const wide = j.ticket && market && !market.other ? wideStop(c, j.ticket, gap, market.szDecimals) : null;
          const ticket = j.ticket && wide ? { ...j.ticket, risk: countedTo(j.ticket, wide.hard) } : j.ticket;
          return ticket && !lossHolds(doc.size, book, ticket.risk) ? { ticket: null, why: "could pass the loss limit", wide: null } : { ticket, why: j.why, wide };
        };
        const share = shareOf(his.id, String(his.source ?? ""));
        let first: { ticket: ProprTicket | null; why: string | null; wide: ReturnType<typeof wideStop> } = over ? { ticket: null, why: "over before it was seen", wide: null } : judged(share);
        // At its target while it waits: the move ran without us, or he said it with price up there and waits for it to come back.
        // Back at his entry since, the plan has had its turn. One with no minute to it is not known to have been said up there.
        let beyond = false;
        if (first.why === RAN && market && !level && postedAtSec(his) != null) {
          const bars = await barsSince(market.coin, posted * 1000, now);
          const { side, entry, target } = pilotPlan(c)!;
          const long = side === "long";
          if (!bars?.length) first = { ...first, why: "no live price" };
          else if ((long ? bars[0].c >= target! : bars[0].c <= target!) && !bars.slice(1).some((b) => (long ? b.l <= entry : b.h >= entry))) first = judged(share, (beyond = true));
        }
        // No room in the day for a coach's larger size: the usual one, as he had before, not none.
        if (!over && share > 1 && first.why === "could pass the loss limit") first = judged(1, beyond);
        // Through the entry after his first step, in or not: from here the stop ends it.
        if (step?.at != null && market && way && (way.side === "long" ? market.mid > way.entry : market.mid < way.entry)) step.through = asked;
        const { wide } = first;
        let { ticket, why } = first;
        // He is in, and it is seen only now: over if price has been to its stop or its target since, whatever the call
        // still says. For one who is out on a candle's close, that close or the wider stop.
        if (ticket && market && c.status === "open" && !level) {
          // From when he got in, where that was after he gave the plan; from the day after, where only the day is known.
          const gaveAt = postedAtSec(his) == null ? (posted + 86_400) * 1000 : posted * 1000;
          // His post may be read long after it went up: his own time counts, not when it was seen here.
          const own = gotInAt(his, now);
          // One that has waited, for price to come back from near his stop, say: from then on, with the candle it was in.
          // Where he has got in anew since, from then. A time still to come is a mistake.
          const waited = doc.near?.[his.id] ?? Infinity;
          const anew = Date.parse(String(his.openedAt ?? ""));
          const near = anew > waited && anew <= now ? anew : waited;
          const got = own ?? Math.max(gaveAt, Date.parse(String(his.openedAt ?? "")) || 0, doc.inAt?.[his.id] ?? 0);
          const since = Math.min(now, got, near);
          const [bars, plan] = [await barsSince(market.coin, since, now), pilotPlan(c)!];
          const long = plan.side === "long";
          // With his own time, the candle he got in during counts too: what it did before him cannot be told from what it
          // did after, and a trade missed for that is the lesser fault.
          const after = (bars ?? []).filter((b) => (own != null ? b.t + CLOSE_MS["15m"] : b.t) > since || b.t + CLOSE_MS["15m"] > near);
          // His close is the last of the candles that make up his timeframe's; the stop we would have on the book is touched.
          const soft = closeStop(c);
          const out = (b: Bar15) => {
            const hard = soft?.hard ?? plan.stop;
            if (long ? b.l <= hard : b.h >= hard) return true;
            const end = b.t + CLOSE_MS["15m"];
            return !!soft && end <= now - FINAL_MS && closesTf(end, soft.tf) && (long ? b.c < soft.price : b.c > soft.price);
          };
          if (!bars || (near < Infinity && !bars.length)) [ticket, why] = [null, "no live price"];
          else if (after.some(out)) [ticket, why] = [null, "price has been to the stop"];
          else if (plan.target != null && after.some((b) => (long ? b.h >= plan.target! : b.l <= plan.target!))) [ticket, why] = [null, "price has been to the target"];
        }
        // Waiting for longer than a week: the move may have come and gone before this order is sent. Counted from his
        // first step, where it has one, and from a change to its entry or stop; from the day after, where only the day is known.
        if (ticket && market && c.status === "planned" && !level && now - posted * 1000 > PROPR_LIMITS.staleWaitMs) {
          const since = Math.max(postedAtSec(his) == null ? (posted + 86_400) * 1000 : posted * 1000, step?.at ?? 0, doc.planAs?.[his.id]?.at ?? 0, Date.parse(String(ownOf(his).editedAt ?? "")) || 0);
          const bars = await barsSince(market.coin, since, now);
          const ended = bars && endedSince(bars.filter((b) => b.t + CLOSE_MS["15m"] > since), pilotPlan(c)!, triggerOf(c));
          // The list of candles goes back about 52 days: what came before is not known.
          if (now - since > 50 * 86_400_000) [ticket, why] = [null, "seen too late"];
          else if (!bars) [ticket, why] = [null, "no live price"];
          else if (ended) [ticket, why] = [null, `price has been to the ${ended}`];
        }
        // Seen short of its entry: remembered, so that it is taken as price goes through, not on a pullback after.
        // Not one whose condition is beyond its entry: there the entry is the pullback he wants, and stays a resting order.
        // A level is a limit only: one that price went through is put aside, as it always was.
        // Kept in the coach's own prices: the gap to another market moves.
        const plan0 = pilotPlan(his);
        if (why === "waits for a breakout" && !level && !triggerOf(c) && !firstOf(c) && plan0 && !brokeFor(doc, his)) (doc.broke ??= {})[his.id] = { side: plan0.side, entry: plan0.entry };
        // Tried enough: the market does not let it in near the price.
        if (ticket?.market && c.status === "planned" && (doc.unfilled?.[his.id] ?? 0) >= BREAK_TRIES) [ticket, why] = [null, "the breakout did not fill"];
        // The same zone told again is not worked a second time once the first is over: it waits for the owner's word.
        const zone = ticket?.rungs && ownOf(his).hold !== false ? ladderZone(c) : null;
        if (ticket && zone && zoneWorked(doc, { id: his.id, source: String(his.source ?? ""), posted: posted * 1000, coin: ticket.coin, side: ticket.side, zone }, (id) => calls.has(id))) {
          waiting.push({ id: his.id, source: String(his.source ?? ""), instrument: his.instrument, side: ticket.side, entry: pilotPlan(his)?.entry ?? 0, cond: "held: this zone was worked already" });
          continue;
        }
        // Room for it may come: it waits, and is looked at again.
        if (proprLater(why) && !(level && /breakout/.test(why!))) {
          if (his.status === "open" && !level) (doc.near ??= {})[his.id] ??= now;
          waiting.push({ id: his.id, source: String(his.source ?? ""), instrument: his.instrument, side: String(c.side ?? ""), entry: pilotPlan(his)?.entry ?? 0, cond: why! });
          continue;
        }
        doc = withDecision(doc, { id: c.id, at: new Date(now).toISOString(), source: String(c.source ?? ""), instrument: c.instrument, side: String(c.side ?? ""), ticket, why }) as ProprLive;
        if (!ticket || !market) continue;
        const plan = pilotPlan(c)!;
        // Sent with the wider stop from the start: the book never shows one that would take it out on a touch of his price.
        const { orderGroupId, orders } = proprOrders(account, wide ? { ...ticket, stop: wide.hard } : ticket, (part) => idOf(account, now, c.id, part));
        const t: LiveTrade = { id: c.id, source: String(c.source ?? ""), instrument: c.instrument, ticket, leverage: market.leverage ?? 1, sz: market.szDecimals, ...(gap ? { gap } : {}), ...(market.other && clearCall(his) ? { clear: true } : {}), at: now, posted: posted * 1000, plan: { entry: plan.entry, stop: plan.stop }, conf: callConfidence(c), ...(doc.scale?.[his.id] ? { scale: doc.scale[his.id] } : {}), state: "resting", stop: wide ? wide.hard : ticket.stop, ...(wide ? { soft: wide } : {}), took: [], sends: [{ orderGroupId, orders, sent: 0 }], n: 0 };
        // Sent with the owner's own stop or target: they stand, as ones set on the trade do, when the coach gets in.
        const mine = { ...(his.stopBy === "you" ? { stop: ticket.stop } : {}), ...(his.targetBy === "you" && ticket.target != null ? { target: ticket.target } : {}) };
        if (Object.keys(mine).length) t.mine = mine;
        doc.trades = [t, ...doc.trades];
        markShared(doc);
        await save(doc);
        await deliver(account, t.sends[0]);
        await save(doc);
      }
    }
  }
  // Finished trades are kept to a length; a running one always is.
  let done = 0;
  doc.trades = doc.trades.filter((t) => t.state !== "done" || ++done <= 300);
  if (JSON.stringify(doc) !== before) await save(doc);
  // Trades are on and not one of them could be looked at: the pass counts as failed, for the message after five
  // minutes of those. Everything else in it was done as ever.
  if (sight.unread && !sight.read) throw new ProprNoAnswer(`the running trades' orders could not be read: ${said(sight.unread)}`);
}

/** For the owner's own hand on the account (server/propr-desk.ts). */
export { enabled as proprLiveOn, save as saveLive };

let busy = false;
/** How far apart the loop's own passes are (ms). */
let every = 20_000;
/**
 * Whether this pass counts toward "so many in a row" (a position missing, the account missing, an order sent and not
 * listed, an order refused). Those are the loop's own passes, twenty seconds apart. A pass that was woken in between
 * looks and acts like any other and counts nothing, so what waits for several passes still waits as long by the clock.
 */
let counts = true;
/** A pass was asked for while one was running: one more follows it. Who asked. */
let wanted: Waker | null = null;
/** When the last pass ended (ms), whoever asked for it. */
let endedAt = 0;
/** False when another server held the lock, so no pass was made: one of two, for the minute a deploy has both running. */
export async function proprLiveTick(now = Date.now(), woken = false): Promise<boolean> {
  if (busy || leaving) return true;
  busy = true;
  try {
    counts = !woken;
    return !(await enabled()) || (await alone(async () => (await pass(now), true))) === true;
  } finally {
    counts = true;
    busy = false;
    endedAt = Date.now();
    // Woken as a write to the sheet is: no sooner than a moment after this pass, and within the same few a minute.
    if (resend) {
      resend = false;
      wakeProprLive();
    }
  }
}
let failing = 0;
/** One of the loop's passes came due while a woken one was running: it is made when that one ends. One, however many came due. */
let owed = false;
function run(woken: boolean, by: Waker = "write", tries = 0): void {
  // Nothing was read, so nothing is said of whether Propr can be: the count of failed passes stands.
  if (!woken && busy) return void (owed ||= !counts);
  let again = 0;
  proprLiveTick(Date.now(), woken)
    .then(
      (made) => {
        if (made) failing = 0;
        // The other server was in its pass: asked again shortly, a few times, then left to the loop.
        else if (woken && tries < LOCK_TRIES) [wanted, again] = [wanted ?? by, tries + 1];
      },
      (err) => {
        console.error(`[propr-live] ${said(err)}`);
        // Five minutes blind with something running is worth a message; every pass is not.
        if (!woken && ++failing === 15) tell("cannot be read for five minutes. Stops already on the book stay there.");
      },
    )
    .finally(() => {
      // What only the loop's passes do (send again, act on a refusal, count what is missing) is not put off twenty seconds.
      // The loop's next is an interval after this one, not where it was due: two of its passes are never closer than
      // that, so what waits for several of them waits no shorter by the clock.
      if (owed) {
        owed = false;
        if (loop) loopAnew();
        run(false);
      }
      if (!wanted) return;
      const who = wanted;
      wanted = null;
      wakeProprLive(again ? 1_000 : 250, who, again);
    });
}
let looping = false;
let soon: ReturnType<typeof setTimeout> | null = null;
/** When the pass that waits in `soon` is due (ms). */
let soonAt = 0;
/** The least time between the end of one pass and one woken by a write to the sheet: writes come in bursts. */
let wakeGap = 2_000;
/** The most woken passes in a minute, by what woke them, so that a burst cannot hammer Propr and cannot use up the owner's. */
const WAKES_A_MIN = { write: 6, press: 10, loss: 12, closing: 20 } as const;
type Waker = keyof typeof WAKES_A_MIN;
/** How often a woken pass is asked again when the other server holds the lock. */
const LOCK_TRIES = 5;
const woke: Record<Waker, number[]> = { write: [], press: [], loss: [], closing: [] };
/** For tests. */
export const setWakeGap = (ms: number) => ((wakeGap = ms), (woke.write.length = 0), (woke.press.length = 0), (woke.loss.length = 0), (woke.closing.length = 0), (endedAt = 0));
/**
 * A pass now, not at the next of the twenty seconds: the owner pressed something (`press`), or a coach's trade was
 * written (`write`), or prices say the loss is where everything is closed (`loss`), or that is being done (`closing`). Several at once make one pass; asked for during a pass, one more follows it. One woken by a write
 * is never sooner than `wakeGap` after the pass before, and there are six of those a minute at most, ten for what
 * the owner presses, twelve for a loss, twenty while closing: past that it is the loop's own pass, twenty seconds away at most. Nothing before the loop is started.
 */
export function wakeProprLive(inMs = 250, by: Waker = "write", tries = 0): void {
  if (!looping) return;
  const now = Date.now();
  const at = now + Math.max(inMs, by === "write" ? endedAt + wakeGap - now : 0);
  // One already waits: what the owner pressed may bring it forward.
  if (soon && at >= soonAt) return;
  const list = woke[by];
  while (list.length && now - list[0] >= 60_000) list.shift();
  if (list.length >= WAKES_A_MIN[by]) return;
  if (soon) clearTimeout(soon);
  soonAt = at;
  soon = setTimeout(() => {
    soon = null;
    if (busy) return void (wanted = wanted === "press" ? wanted : by);
    list.push(Date.now());
    run(true, by, tries);
  }, at - now);
  soon.unref();
}
/** What was on when the account was last read, and what it stood at then; `left`: it is being closed at a loss limit, and not done. Null while nothing is to be watched. */
let onNow: { size: number; day: number; total: number; positions: LivePosition[]; left: boolean } | null = null;
let looking = false;
/**
 * Between two passes, whether Hyperliquid's prices have taken the open trades to the loss at which everything is closed.
 * They are pushed to this server; a market is asked for only while that line is down. It only wakes a pass: that one
 * reads the account, and goes by what Propr says. While everything is being closed it wakes one every time.
 */
export async function lossWatch(): Promise<void> {
  const was = onNow;
  if (looking || busy) return;
  if (was?.left) return wakeProprLive(0, "closing");
  if (!was?.positions.length) return;
  looking = true;
  try {
    const books = Array.from(new Set(was.positions.map((p) => (p.coin.includes(":") ? p.coin.split(":")[0] : ""))));
    const mids: Record<string, number> = Object.assign({}, ...(await Promise.all(books.map((b) => fetchAllMids(b || undefined).catch(() => ({}))))));
    if (was !== onNow) return;
    const moved = movedBy(was.positions, mids);
    if (lossOut(was.size, was.day + moved, was.total + moved)) wakeProprLive(0, "loss");
  } finally {
    looking = false;
  }
}
const LOSS_EVERY_MS = 2_000;
let lossLoop: ReturnType<typeof setInterval> | null = null;
/** The loop's own passes, `every` ms apart. */
let loop: ReturnType<typeof setInterval> | null = null;
const loopAnew = () => {
  if (loop) clearInterval(loop);
  loop = setInterval(() => run(false), every);
  loop.unref();
};
export function startProprLive(everyMs = 20_000): void {
  if (!lastWords.includes(sayLeft)) lastWords.push(sayLeft);
  looping = true;
  every = everyMs;
  loopAnew();
  if (lossLoop) clearInterval(lossLoop);
  lossLoop = setInterval(() => void lossWatch(), LOSS_EVERY_MS);
  lossLoop.unref();
}
/** For tests. */
export const stopProprLive = () => {
  looping = false;
  if (loop) clearInterval(loop);
  if (lossLoop) clearInterval(lossLoop);
  loop = lossLoop = null;
};

/* ---------------------------------- the test --------------------------------- */

const TEST_COIN = "BTC";
/** Propr's smallest BTC order. */
const TEST_QTY = 0.001;
/** The test of the markets beside crypto: gold trades around the clock. About $50 of it, in one round step. */
const TEST_OTHER = "xyz:GOLD";
const roundQty = (dollars: number, price: number, szDecimals: number) => {
  const step = Math.max(10 ** Math.floor(Math.log10(dollars / price)), 10 ** -szDecimals);
  return Number((Math.ceil(dollars / price / step) * step).toFixed(szDecimals));
};
let testWait = 1_500;
/** For tests. */
export const setTestWait = (ms: number) => (testWait = ms);
/**
 * The stop a trade has without the owner's own: the coach's as it stands now, never farther than the one it was sized
 * to, or than the wider one of a coach who is out on a candle's close. His own trade's is the one he opened it with.
 */
export async function stopWithout(t: LiveTrade): Promise<number> {
  const row = isHand(t.id) || t.id.startsWith("lv:") ? null : await callSheetStore.get("trades", t.id);
  const c = row && coachTrade(row.body, t.id);
  const szDecimals = t.sz ?? (await hlMarket(t.ticket.coin)).szDecimals;
  const call = c ? proprCall(c) : null;
  // Not on the record yet for one that has had his own stop since: the next pass would put it there.
  const first = t.soft ?? wideStop(call, t.ticket, t.gap, szDecimals) ?? undefined;
  const moved = first && call ? movedClose(call, first, null, Date.now()) : null;
  const soft = moved ? { ...moved, hard: hlPrice(moved.hard, szDecimals) } : first;
  return wantedStop({ ...t, soft, mine: undefined, stop: soft?.hard ?? t.ticket.stop }, call ? shiftCall(call, t.gap ?? 0) : null, Math.floor(Date.now() / 1000), szDecimals);
}

/** The target a trade has without the owner's own: the coach's as it stands, null when he gives none. His own trade's is the one he opened it with. */
export async function targetWithout(t: LiveTrade): Promise<number | null> {
  const row = isHand(t.id) || t.id.startsWith("lv:") ? null : await callSheetStore.get("trades", t.id);
  const c = row && coachTrade(row.body, t.id);
  const plan = c && pilotPlan(shiftCall({ ...c, own: undefined }, t.gap ?? 0));
  // Some came off at his first target already: the rest is for the second.
  if (!plan || t.took.includes(AT_FIRST)) return t.ticket.target;
  return plan.target == null ? null : hlPrice(plan.target, t.sz ?? (await hlMarket(t.ticket.coin)).szDecimals);
}

export const until = async <T>(read: () => Promise<T | null | undefined | false>): Promise<T | null> => {
  for (let i = 0; i < 12; i++) {
    const got = await read();
    if (got) return got;
    await new Promise((r) => setTimeout(r, testWait));
  }
  return null;
};

/** Looks in a row a coin must be empty for after something went wrong: an order whose answer was lost shows, and fills, a moment later. */
const CLEAR_LOOKS = 5;
/** Take everything of a coin off the account. True when nothing is left, `looks` times in a row. */
async function clear(account: string, coin: string, looks = 1): Promise<boolean> {
  let empty = 0;
  return !!(await until(async () => {
    try {
      const orders = (await propr.orders(account, coin, true)).filter(isLive);
      // Under its short name too: a test that failed because Propr calls it that must still close it.
      const pos = (await propr.positions(account)).filter((p) => p.base === coin || (coin.includes(":") && p.base === coin.split(":")[1]));
      if (!orders.length && !pos.length) return ++empty >= looks;
      empty = 0;
      // The position first: its stop is the last thing to go.
      const each = (x: string, p: Promise<unknown>) => p.catch((err) => console.error(`[propr-live] clearing ${coin} ${x}: ${said(err)}`));
      for (const p of pos) {
        const side = p.positionSide === "short" ? "short" : "long";
        await each(side, propr.send(account, [outOrder(account, coin, side, p.positionId, num(p.quantity), true, idOf(account, Date.now(), coin, `clear ${p.positionId}`))]));
      }
      if (!pos.length) for (const o of orders) await each(o.type, propr.cancel(account, o.orderId));
    } catch (err) {
      console.error(`[propr-live] clearing ${coin}: ${said(err)}`);
    }
    return false;
  }));
}

/** The whole way of a trade on the smallest order there is: in with its stop and target, the stop moved, out. */
async function runTest(which: "test" | "testOther"): Promise<LiveTest> {
  const TEST = which === "test" ? TEST_COIN : TEST_OTHER;
  const doc = (await readLive(true)) ?? emptyLive(SIZE());
  const test: LiveTest = { at: new Date().toISOString(), state: "running", steps: [] };
  const step = (what: string, ok: boolean, note?: string) => {
    test.steps.push({ what, ok, ...(note ? { note } : {}) });
    if (!ok) throw new Error(what);
  };
  const end = async (state: LiveTest["state"]) => {
    test.state = state;
    await save({ ...doc, [which]: test });
    return test;
  };
  let account = "";
  let started = false;
  try {
    const accounts = await propr.accounts();
    step("Account found", accounts.length === 1, accounts.length > 1 ? "more than one is active" : undefined);
    account = accounts[0].id;
    const size = (await propr.size(accounts[0])) ?? SIZE();
    step("Account size read", size > 0);
    if (which === "testOther") step("Crypto is tested", doc.test?.state === "passed" && doc.account === account);
    if (doc.account !== account) Object.assign(doc, { account, trades: [], decisions: [], day: undefined, total: undefined, testOther: undefined, testBoth: undefined, levels: undefined, halted: undefined, pull: undefined });
    doc.size = size;
    const busyCoin = (await propr.positions(account)).some((p) => p.base === TEST) || (await propr.orders(account, TEST, true)).some(isLive);
    step(`${TEST} is free`, !busyCoin);
    const { szDecimals } = await hlMarket(TEST);
    const mid = which === "test" ? (await fetchAllMidsNow())[TEST] : await otherReader(Date.now()).mid(TEST);
    step("Price read", mid > 0);
    const qty = which === "test" ? TEST_QTY : roundQty(50, mid, szDecimals);
    await save({ ...doc, [which]: test });
    started = true;
    const ms = Date.now();
    const id = (part: string) => idOf(account, ms, "test", part);
    const px = (x: number) => hlPrice(mid * x, szDecimals);
    const ticket = { coin: TEST, side: "long" as const, entry: px(1.002), stop: px(0.97), target: px(1.03), size: qty, risk: 0 };
    const { orderGroupId, orders } = proprOrders(account, ticket, id);
    await propr.send(account, orders, orderGroupId);
    const pos = await until(async () => (await propr.positions(account)).find((p) => p.base === TEST));
    step("Order filled", !!pos);
    const live = async () => (await propr.orders(account, TEST, true)).filter(isLive);
    const stopIn = await until(async () => (await live()).find((o) => o.intentId === id("stop") && num(o.quantity) >= qty));
    step("Stop attached", !!stopIn);
    step("Target attached", !!(await until(async () => (await live()).find((o) => o.intentId === id("target")))));
    await propr.send(account, [stopOrder(account, TEST, "long", pos!.positionId, qty, px(0.975), id("moved"))]);
    const moved = await until(async () => (await live()).find((o) => o.intentId === id("moved")));
    step("Stop moved", !!moved && (await propr.cancel(account, stopIn!.orderId)));
    await propr.send(account, [outOrder(account, TEST, "long", pos!.positionId, qty, true, id("out"))]);
    step("Closed", !!(await until(async () => !(await propr.positions(account)).some((p) => p.base === TEST))));
    step("Nothing left", await clear(account, TEST));
    const fills = await until(async () => {
      const mine = (await propr.fills(account)).filter((f) => f.positionId === pos!.positionId);
      return mine.length >= 2 && mine;
    });
    // Both ways, a share of the size each. Not told, the dearest known one stands in.
    const fee = fills ? fills.reduce((s, f) => s + num(f.fee), 0) / (2 * qty * mid) : 0;
    if (fee > 0) test.fee = fee;
    return await end("passed");
  } catch (err) {
    if (test.steps.every((s) => s.ok)) test.steps.push({ what: "Propr", ok: false, note: said(err) });
    if (started && !(await clear(account, TEST, CLEAR_LOOKS))) {
      test.steps.push({ what: `${TEST} is still on the account`, ok: false });
      tell(`the test could not close its ${TEST} order. Close it by hand in the Propr app.`);
    }
    return await end("failed");
  }
}

/** Coins a test of several trades at once may be made on: the first with nothing on it. */
const TEST_BOTH = ["SOL", "XRP", "DOGE", "LTC", "AVAX"];
/** About this much a time, a little over the smallest order Propr takes. */
const TEST_BOTH_USD = 20;
const TEST_BOTH_ID = "test both";
/** For this long after that test failed an order of it is still looked for: one whose answer was lost may show late. */
const TEST_LATE_MS = 10 * 60_000;
/**
 * That the account does what its documents say with several trades of one coin the same way: a second long joins the
 * first with its own stop beside the first's, and one of the two is closed without touching the other. The two ways at
 * once are not tried: Propr nets them (seen on 26 December 2026: the short closed the long).
 */
async function runTestBoth(): Promise<LiveTest> {
  const doc = await readLive(true);
  const test: LiveTest = { at: new Date().toISOString(), state: "running", steps: [] };
  if (!doc?.account || doc.test?.state !== "passed") return { ...test, state: "failed", steps: [{ what: "The first test has to pass before it", ok: false }] };
  const account = doc.account;
  const step = (what: string, ok: boolean) => {
    test.steps.push({ what, ok });
    if (!ok) throw new Error(what);
  };
  const end = async (state: LiveTest["state"]) => {
    test.state = state;
    await save({ ...doc, testBoth: test });
    return test;
  };
  let coin = "";
  try {
    const [positions, orders] = await Promise.all([propr.positions(account), propr.orders(account, undefined, true)]);
    const busyOn = new Set([...positions.map((p) => p.base), ...orders.filter(isLive).map((o) => o.base), ...doc.trades.filter((t) => t.state !== "done").map((t) => t.ticket.coin)]);
    const free = TEST_BOTH.find((c) => !busyOn.has(c));
    step("A coin is free", !!free);
    const mid = (await fetchAllMidsNow())[free!];
    step("Price read", mid > 0);
    const { szDecimals } = await hlMarket(free!);
    const qty = roundQty(TEST_BOTH_USD, mid, szDecimals);
    // Kept before anything is sent, with its coin: a server that dies here is cleared up after.
    coin = test.coin = free!;
    const ms = (test.ms = Date.now());
    await save({ ...doc, testBoth: test });
    const id = (part: string) => idOf(account, ms, TEST_BOTH_ID, part);
    const px = (x: number) => hlPrice(mid * x, szDecimals);
    const open = async (name: string, stop: number) => {
      // The price of now: it may have moved since the last one.
      const mid = (await fetchAllMidsNow())[coin];
      const px = (x: number) => hlPrice(mid * x, szDecimals);
      const { orderGroupId, orders } = proprOrders(account, { coin, side: "long", entry: px(1.002), stop: px(1 - stop), target: null, size: qty, risk: 0 }, (part) => id(`${name} ${part}`));
      await propr.send(account, orders, orderGroupId);
    };
    const near = (a: number, b: number) => Math.abs(a - b) <= qty * 1e-6;
    /** Whether the account holds just this much of it, and nothing the other way. */
    const holds = async (long: number) => {
      const on = (await propr.positions(account)).filter((p) => p.base === coin);
      const of = (side: string) => on.filter((p) => p.positionSide === side).reduce((x, p) => x + num(p.quantity), 0);
      return near(of("long"), long) && near(of("short"), 0);
    };
    /** Whether the stops of these are on the book, each for its own size. */
    const stops = async (...names: string[]) => {
      const live = (await propr.orders(account, coin, true)).filter(isLive);
      return names.every((n) => live.some((o) => o.intentId === id(`${n} stop`) && near(num(o.quantity), qty)));
    };
    await open("a", 0.03);
    step("Long filled", !!(await until(() => holds(qty))));
    await open("b", 0.04);
    step("Second long added", !!(await until(() => holds(2 * qty))));
    step("Two stops, each for its own size", !!(await until(() => stops("a", "b"))));
    const listed = await propr.orders(account, coin, true);
    step("Each stop is told by its side", ["a", "b"].every((n) => listed.some((o) => o.intentId === id(`${n} stop`) && orderSide(o) === "long")));
    // One still waiting, its target already past the price: it must sell nothing of what is on before it has filled.
    const far = { coin, side: "long" as const, entry: px(0.9), stop: px(0.87), target: px(0.95), size: roundQty(TEST_BOTH_USD, mid * 0.9, szDecimals), risk: 0 };
    const sent = proprOrders(account, far, (part) => id(`d ${part}`));
    // Refused for that target, there is no such order to be careful of.
    const taken = await propr.send(account, sent.orders, sent.orderGroupId).then(() => true, (err) => {
      if (err instanceof ProprRefused) return false;
      throw err;
    });
    const its = async () => (await propr.orders(account, coin, true)).filter((o) => isLive(o) && ["entry", "stop", "target"].some((x) => o.intentId === id(`d ${x}`)));
    let still = !taken || !!(await until(async () => (await its()).length === 3));
    for (let i = 0; i < 3 && still && taken; i++) {
      await new Promise((r) => setTimeout(r, testWait));
      still = (await holds(2 * qty)) && (await its()).length === 3;
    }
    step("One that waits leaves what is on alone", still);
    step("It is taken back", !!(await until(async () => {
      const left = await its();
      for (const o of left) if (o.intentId === id("d entry") || !left.some((x) => x.intentId === id("d entry"))) await propr.cancel(account, o.orderId);
      return !left.length;
    })));
    const long = (await propr.positions(account)).find((p) => p.base === coin && p.positionSide === "long");
    step("Position read", !!long);
    await propr.send(account, [outOrder(account, coin, "long", long!.positionId, qty, false, id("b out"))]);
    step("One closed, the other untouched", !!(await until(() => holds(qty))));
    step(TEST_TELLS, !!(await until(async () => {
      const [list, done] = await Promise.all([propr.orders(account, coin, true), propr.fills(account)]);
      return ["a entry", "b entry", "b out"].every((n) => {
        const o = list.find((x) => x.intentId === id(n));
        return o && near(num(o.cumulativeQuantity), qty) && num(o.averageFillPrice) > 0 && done.some((f) => f.orderId === o.orderId);
      });
    })));
    const spare = (await propr.orders(account, coin, true)).find((o) => o.intentId === id("b stop") && isLive(o));
    if (spare) await propr.cancel(account, spare.orderId);
    // Looked at for a while, not at once: what Propr takes off with a close it may take off after it.
    const stay = async (...names: string[]) => {
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, testWait));
        if (!(await holds(qty)) || !(await stops(...names))) return false;
      }
      return true;
    };
    step("The other keeps its stop", await stay("a"));
    // As every trade ends: its whole side closed at once.
    await propr.send(account, [outOrder(account, coin, "long", long!.positionId, qty, true, id("a out"))]);
    step("Closed whole", !!(await until(() => holds(0))));
    step("Nothing left", await clear(account, coin));
    return await end("passed");
  } catch (err) {
    if (test.steps.every((s) => s.ok)) test.steps.push({ what: `Propr: ${said(err)}`, ok: false });
    if (coin && !(await clear(account, coin, CLEAR_LOOKS))) {
      test.steps.push({ what: `${coin} is still on the account`, ok: false });
      tell(`the test could not close its ${coin} orders. Close them by hand in the Propr app.`);
    }
    return await end("failed");
  }
}

const failedAs = (t: LiveTest) => ({ message: `Test failed: ${t.steps.filter((s) => !s.ok).map((s) => (s.note ? `${s.what} (${s.note})` : s.what)).join(", ")}` });

/** Behind the Call Sheet's door. */
/** The paper pilot's own trade of each call taken here, to hold the real fills and results against. */
async function paperOf(trades: LiveTrade[]): Promise<Record<string, PaperTrade>> {
  const out: Record<string, PaperTrade> = {};
  if (!trades.length) return out;
  try {
    const row = await callSheetStore.get("meta", "pilot");
    const ids = new Set(trades.map((t) => t.id));
    for (const p of (row ? (JSON.parse(row.body) as PilotDoc) : null)?.positions ?? []) if (ids.has(p.id) && wasFilled(p)) out[p.id] = { entry: p.entry, state: p.state, ...(p.r == null ? {} : { r: p.r }) };
  } catch {
    /* the page does without */
  }
  return out;
}

export function registerProprLiveRoutes(app: Express): void {
  app.get("/api/call-sheet/propr/live", async (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "private, no-cache");
    if (!(await enabled())) return res.json({ enabled: false, key: !!(await proprKey()) });
    const d = (await readLive()) ?? emptyLive(SIZE());
    res.json({ enabled: true, on: d.on, halted: d.halted ?? null, size: d.size, test: d.test ?? null, testOther: d.testOther ?? null, testBoth: d.testBoth ?? null, day: d.day ?? null, total: d.total ?? null, at: readAt || null, positions: d.positions ?? [], trades: d.trades, decisions: d.decisions.filter((x) => !x.ticket), waiting: d.on ? d.waiting ?? [] : [], scale: d.scale ?? {}, coach: d.coach ?? {}, paper: await paperOf(d.trades) });
  });
  // The key goes in and never comes out. Propr has to know it, and it has to reach the account that has trades on.
  app.post("/api/call-sheet/propr/key", async (req: Request, res: Response) => {
    const want = z.object({ key: z.string().trim().regex(/^pk_\w{8,200}$/) }).safeParse(req.body);
    if (!want.success) return res.status(400).json({ message: "A Propr key starts with pk_." });
    try {
      const accounts = await propr.accounts(want.data.key);
      const doc = await readLive(true);
      if (!accounts.length) return res.status(409).json({ message: "This key has no active challenge." });
      if (doc && (doc.on || doc.trades.some((t) => t.state !== "done")) && !accounts.some((a) => a.id === doc.account)) return res.status(409).json({ message: "This key is another account's. Stop first." });
      await saveProprKey(want.data.key);
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ message: err instanceof ProprRefused ? `Propr refused the key: ${said(err)}` : said(err) });
    }
  });
  app.post("/api/call-sheet/propr/live", async (req: Request, res: Response) => {
    const want = z.object({ do: z.enum(["test", "testOther", "testBoth", "start", "stop", "close", "edit", "scale", "coach", "cut"]), risk: z.number().positive().optional(), id: z.string().max(200).optional(), x: z.number().min(SCALE_MIN).max(SCALE_MAX).optional(), pct: z.number().min(5).max(95).optional(), key: z.string().min(8).max(64).optional(), stop: z.number().positive().nullish(), target: z.number().positive().nullish(), was: z.enum(["resting", "open"]).optional(), back: z.object({ stop: z.number().nullish(), target: z.number().nullish() }).optional(), nonce: deskNonce.optional() }).safeParse(req.body);
    if (!want.success) return res.status(400).json({ message: "Send test, start or stop." });
    if (!(await enabled())) return res.status(409).json({ message: "There is no Propr key on the server." });
    try {
      const done = await until(() =>
        alone(async () => {
          let no: string | null = null;
          const doc = (await readLive(true)) ?? emptyLive(SIZE());
          if (want.data.do === "scale") {
            // The risk of one call, for an order not filled yet or a call still waiting: the order is sent again at that size.
            const id = want.data.id ?? "";
            const t = doc.trades.find((x) => x.id === id && x.state !== "done");
            if (t?.state === "open") return { message: "It is filled. Take part off instead." };
            if (t && isHand(t.id)) return { message: "Cancel it and open it again at that size." };
            if (!t && !doc.waiting?.some((w) => w.id === id)) return { message: "That call is not waiting." };
            const x = want.data.x ?? 1;
            const scale = { ...doc.scale };
            if (x === 1) delete scale[id];
            else scale[id] = x;
            doc.scale = scale;
            // Half of what this order is, not of what its coach was set to since.
            if (t) keepSize(doc, t);
            await save(doc);
          } else if (want.data.do === "coach") {
            // One coach's risk per trade, for what is sent from here on. The usual size is kept as nothing set.
            const usual = doc.size * PROPR_LIMITS.risk;
            const { id, risk } = want.data;
            if (!id || risk == null || !(usual > 0)) return { message: "The account's size is not known yet." };
            if (risk < usual * COACH_MIN || risk > usual * COACH_MAX) return { message: `Between ${usd(usual * COACH_MIN)} and ${usd(usual * COACH_MAX)}.` };
            // What is out stays as it is, also when it is taken back for another reason and sent again.
            for (const t of doc.trades) if (t.state !== "done" && t.source === id) keepSize(doc, t);
            // A call of his with nothing out has no size to keep: it goes out at what its coach is set to now, also a smaller one.
            for (const [x, kept] of Object.entries(doc.sized ?? {})) if (kept.coach === id && !doc.trades.some((t) => t.id === x && t.state !== "done")) delete doc.sized![x];
            const coach = { ...doc.coach };
            if (risk === usual) delete coach[id];
            else coach[id] = risk;
            doc.coach = coach;
            await save(doc);
          } else if (want.data.do === "cut") {
            // Part of a filled trade off at the market; the next pass does it.
            const t = doc.trades.find((x) => x.id === want.data.id && x.state === "open");
            if (!t) return { message: "That trade is not on." };
            const key = want.data.key ?? want.data.nonce;
            // The same press, sent again because its answer was lost: it is in the record already, and is not a second part.
            if (key && (t.cuts ?? []).some((k) => k.key === key)) return {};
            // Half a minute after any part went out too, his or the coach's: until Propr lists what is left, another would be worked out on what was on before.
            if ((t.cuts ?? []).some((k) => !t.took.includes(k.at)) || Date.now() - (t.tookAt ?? 0) < CUT_WAIT_MS) return { message: "One part is being taken off already." };
            t.cuts = [...(t.cuts ?? []), { at: new Date().toISOString(), pct: want.data.pct ?? 50, ...(key ? { key } : {}) }];
            await save(doc);
          } else if (want.data.do === "edit") {
            // The owner's stop and target for one trade; null takes his away. The next pass moves the orders.
            const t = doc.trades.find((x) => x.id === want.data.id && x.state !== "done");
            if (!t) return { message: "That trade is not running." };
            const mine = { ...t.mine };
            for (const k of ["stop", "target"] as const) {
              const v = want.data[k];
              if (v === null) delete mine[k];
              else if (v !== undefined) mine[k] = v;
            }
            // The target on the book is his: the coach's is put in its place, or none where he has none.
            const his = t.mine?.target;
            const back = want.data.target === null && his != null ? await targetWithout(t) : undefined;
            const moved = { message: "The coach has changed it since. Look again." };
            // Only what the card said it would go back to.
            if (back !== undefined && want.data.back?.target !== undefined && want.data.back.target !== back) return moved;
            if (back != null) mine.target = back;
            const mark = doc.positions?.find((p) => p.coin === t.ticket.coin && p.side === t.ticket.side)?.mark ?? null;
            const problem = mineProblem(t, mine, t.state === "open" ? mark : null);
            if (problem) return { message: problem };
            if (t.state === "open" && want.data.stop === null) {
              // His own taken away: back to the coach's, also where that is farther, and followed from there.
              const to = await stopWithout(t);
              if (want.data.back?.stop != null && want.data.back.stop !== to) return moved;
              if (mark != null && mark > 0 && (t.ticket.side === "long" ? mark <= to : mark >= to)) return { message: "The stop it would go back to is past the price now. Use Close trade." };
              t.stop = to;
              delete t.stopSent;
              // One of his still on its way and refused does not bring the record back to the stop before it.
              for (const s of t.sends) if (s.was != null && (t.ticket.side === "long" ? s.was > to : s.was < to)) delete s.was;
            }
            // Another stop of his goes out on the next pass too: the wait is for a stop to show before the same one is
            // sent again, and it held his new one back for up to three minutes after any stop had gone out (a part of
            // a zone filling, the coach's move, his own a moment ago). The one before stays until the new one shows.
            if (t.state === "open" && typeof want.data.stop === "number" && want.data.stop !== t.mine?.stop) delete t.stopSent;
            // A new target of his is not given up for refusals of what went before it: his stops, each tried at once, count there too.
            // Nor is the coach's, put back when he takes his away: given up unsent, his own stayed on the book and he was told Propr had refused it.
            if (want.data.target !== undefined && want.data.target !== t.mine?.target) delete t.bad;
            if (Object.keys(mine).length) t.mine = mine;
            else delete t.mine;
            // Remembered for an order sent again; not where what it goes back to is his own, nor once he gives one here.
            if (back !== undefined && back !== his) doc.untarget = { ...doc.untarget, [t.id]: Date.now() };
            else if (want.data.target != null) delete doc.untarget?.[t.id];
            if (back === null) t.noTarget = "clear";
            else if (mine.target != null) delete t.noTarget;
            // A new target of his goes out on the next pass, not after the wait for the one before.
            if (want.data.target !== undefined) {
              delete t.targetSent;
              delete t.targetNo;
            }
            await save(doc);
          } else if (want.data.do === "close") {
            // Marked here; the next pass cancels what waits or closes what is on, and the call is not taken again.
            const t = doc.trades.find((x) => x.id === want.data.id && x.state !== "done");
            if (!t) return { message: "That trade is not running." };
            // Asked for as the cancel of an order: one that has filled since is not sold for it.
            if (want.data.was && t.state !== want.data.was) return { message: t.state === "open" ? "It has filled since. Look again." : "Its fill is just being read. Try again in a moment." };
            t.quit = true;
            if (want.data.was === "resting") t.cancelOnly = true;
            await save(doc);
          } else if (want.data.do === "stop") {
            // Pressed while it is closing everything, that goes on.
            await save({ ...doc, on: false, halted: lossHalted(doc) ? doc.halted : undefined });
          } else if (want.data.do === "testOther") {
            const t = await runTest("testOther");
            return t.state === "passed" ? {} : failedAs(t);
          } else if (want.data.do === "testBoth") {
            const t = await runTestBoth();
            return t.state === "passed" ? {} : failedAs(t);
          } else if (want.data.do === "start" && !doc.on && doc.account && (no = await whyNotYet(doc))) {
            return { message: no };
          } else if (doc.on || doc.trades.some((t) => t.state !== "done")) {
            if (want.data.do === "test" || doc.on) return { message: doc.on ? "Stop it first." : "A trade is still running." };
            await save({ ...doc, on: true, halted: undefined, from: Math.floor(Date.now() / 1000) });
          } else if (want.data.do === "test") {
            const t = await runTest("test");
            return t.state === "passed" ? {} : failedAs(t);
          } else {
            const accounts = await propr.accounts();
            if (doc.test?.state !== "passed" || accounts.length !== 1 || accounts[0].id !== doc.account || !(doc.size > 0)) return { message: "The test has to pass on this account first." };
            await save({ ...doc, on: true, halted: undefined, from: Math.floor(Date.now() / 1000) });
          }
          return {};
        }),
      );
      if (!done) return res.status(409).json({ message: "Busy. Try again." });
      if ("message" in done && done.message) return res.status(409).json(done);
      // What was pressed is carried out now, not at the next pass.
      if (!want.data.do.startsWith("test")) wakeProprLive(0, "press");
      res.json({ ok: true });
    } catch (err) {
      res.status(502).json({ message: said(err) });
    }
  });
}
