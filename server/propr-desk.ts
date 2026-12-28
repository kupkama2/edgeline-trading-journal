/**
 * The owner's hand on the Propr account, from the page and from the chat's card: see everything on it, cancel, close,
 * move a stop or target, open a trade. The chat never sends anything itself: it shows what it would do, and the
 * owner's press carries that out here.
 *
 * What Edgeline follows is changed on the trade (server/propr-live.ts), so its record never disagrees with the book.
 * What it does not follow is changed on Propr at once. Two things hold for both: a position is never left without a
 * stop, and a trade opened here answers to the same limits as a coach's.
 */
import type { Express, Request, Response } from "express";
import type { CoachTrade } from "@shared/call-sheet-view";
import { hlPrice, hlSize, hlWire } from "@shared/hl-orders";
import { callConfidence, pilotPlan } from "@shared/pilot";
import { OTHER, otherMarket } from "@shared/propr-other";
import { COACH_MAX, COACH_MIN, PROPR_FEE, PROPR_LIMITS, coachShare, SCALE_MAX, SCALE_MIN, proprJudge, proprLeverage, proprOrders, proprCall, saidSec, TAKE_MIN, takeNow, withDecision, type ProprBook, type ProprMarket, type ProprTicket } from "@shared/propr";
import { standing, dayHolds, isLive, liveBook, markShared, mineProblem, num, outOrder, sideOn, stopOrder, targetOrder, type LiveOrder, type LiveTrade, type ProprLive, type PxPosition } from "@shared/propr-live";
import { cameWith, waitingOn, waitsFor, deskAct, deskNonce, deskOf, exitsOf, handId, kindOf, opens, orderSays, shortCoin, sideOf, type Desk, type DeskAct, type DeskCheck, type DeskPx } from "@shared/propr-desk";
import { fetchAllMidsNow } from "./hyperliquid";
import { hlMarket, HlExchangeError } from "./hl-trade";
import { otherReader } from "./propr-other";
import { ProprNoAnswer, ProprRefused, propr } from "./propr-api";
import { alone, bookOf, coachTrade, deliver, idOf, idsOf, marketOf, otherOn, placed, proprLiveOn, readLive, saveLive, oldGone, stopWithout, targetWithout, untargeted, until, wideStop } from "./propr-live";
import { callSheetStore } from "./storage";
import { coachesKnown } from "./coach-size-chat";

/** It cannot be done, and nothing was: said to the owner. */
export class DeskNo extends Error {}
/** Something was sent and its end is not known: not to be sent anew without looking. */
class DeskUnsure extends Error {}
const unsure = (why: string): never => {
  throw new DeskUnsure(why);
};
const no = (why: string): never => {
  throw new DeskNo(why);
};
const usd = (n: number) => `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;

interface Now {
  doc: ProprLive;
  account: string;
  orders: DeskPx[];
  /** The same as Propr gives it: one whose cancel got no answer a moment ago may be on it still. */
  raw: DeskPx[];
  positions: PxPosition[];
}
/** `fresh` for whoever holds the lock and will save the record: read from the database, not from what this server kept of it. */
async function look(fresh = false): Promise<Now> {
  if (!(await proprLiveOn())) no("There is no Propr key on the server.");
  const doc = await readLive(fresh);
  if (!doc?.account) return no("The Propr account is not known yet. Run the test on the Propr page first.");
  const [raw, positions] = await Promise.all([propr.orders(doc.account, undefined, true) as Promise<DeskPx[]>, propr.positions(doc.account)]);
  return { doc, account: doc.account, orders: propr.believed(raw) as DeskPx[], raw, positions };
}

const running = (doc: ProprLive) => doc.trades.filter((t) => t.state !== "done");
/** The followed trade a position is. */
const tradeOf = (n: Now, p: PxPosition): LiveTrade | null => running(n.doc).find((t) => t.positionId === p.positionId) ?? running(n.doc).find((t) => t.ticket.coin === p.base && t.ticket.side === sideOf(p)) ?? null;
/** The followed trade an order belongs to: by the ids that trade's orders have, and any exit on its coin and side. */
function ownerOf(n: Now, o: DeskPx): LiveTrade | null {
  for (const t of running(n.doc)) {
    if (t.ticket.coin !== o.base || t.ticket.side !== sideOf(o)) continue;
    if (t.shared ? idsOf(n.account, t).has(o.intentId) : !opens(o)) return t;
    if (o.intentId === idOf(n.account, t.at, t.id, "entry") || t.rungs?.some((r) => r.id === o.intentId)) return t;
  }
  return null;
}

export async function readDesk(): Promise<Desk & { on: boolean; halted: string | null; size: number; day: number | null; total: number | null }> {
  const n = await look();
  return { on: n.doc.on, halted: n.doc.halted ?? null, size: n.doc.size, day: n.doc.day ?? null, total: n.doc.total ?? null, ...deskOf(n.positions, n.orders, (o) => ownerOf(n, o)?.id ?? null, (p) => tradeOf(n, p)?.id ?? null) };
}

const crypto = async (coin: string) => (await fetchAllMidsNow())[coin];
/** A market as the account has it. `ask` reads without setting the leverage. */
const marketsAt = (account: string, ask: boolean) => async (coin: string, mid: (coin: string) => Promise<number>, fee?: number): Promise<ProprMarket | null> => {
  if (!ask) return marketOf(account, coin, mid, fee);
  try {
    const m = await hlMarket(coin);
    const want = fee == null ? proprLeverage(m.coin) : OTHER.leverage;
    const got = await propr.leverage(account, m.coin, 0);
    return got == null ? null : { coin: m.coin, szDecimals: m.szDecimals, mid: await mid(m.coin), leverage: Math.max(got, want), ...(fee == null ? {} : { other: { fee } }) };
  } catch (err) {
    if (err instanceof HlExchangeError) return null;
    throw err;
  }
};
/** The book, with what is on by hand and not followed: that takes its room too, its margin and what it still loses from here to its stop. */
async function bookNow(n: Now, now: number): Promise<ProprBook> {
  const book = bookOf(n.doc, n.positions, n.orders, await propr.fills(n.account), now);
  for (const p of n.positions) {
    if (tradeOf(n, p)) continue;
    const away = stopsOver(p, n.orders).map((x) => Math.max(0, (sideOf(p) === "long" ? 1 : -1) * (num(p.markPrice) - num(x.triggerPrice))));
    if (!away.length) return no(`The ${shortCoin(p.base)} ${sideOf(p)} on the account has no stop for all of it. Give it one first.`);
    const loses = Math.min(...away) * num(p.quantity);
    book.openRisk += loses;
    book.filled = (book.filled ?? 0) + loses;
    book.margin += num(p.marginUsed);
  }
  for (const o of n.orders) {
    if (!isLive(o) || !opens(o) || ownerOf(n, o)) continue;
    const left = num(o.quantity) - num(o.cumulativeQuantity);
    const px = num(o.price) || num(o.triggerPrice);
    const stops = n.orders.filter((x) => isLive(x) && !opens(x) && kindOf(x, px) === "stop" && waitsFor(x, n.orders) === o).map((x) => Math.abs(px - num(x.triggerPrice)));
    if (!stops.length) return no(`The waiting ${orderSays(asDesk(n, o))} on the account has no stop. Cancel it first.`);
    book.openRisk += Math.min(...stops) * left;
    book.margin += (left * px) / proprLeverage(o.base);
  }
  return book;
}
/** Nothing new goes out while it is off, or just after an update: the server being replaced may not know the trade, and would take it back. */
function mayOpen(doc: ProprLive, now: number): void {
  if (!doc.on) no(`Propr is off${doc.halted ? ` (${doc.halted})` : ""}. Press Start on its page first.`);
  if (!oldGone(now)) no("Edgeline has just been updated. Try again in three minutes.");
}

type Taken = { his: CoachTrade; call: CoachTrade; ticket: ProprTicket; market: ProprMarket; gap?: number; wide: ReturnType<typeof wideStop> };
/** A coach's call as the owner's press would send it now, past everything the bot itself waits for or turns down. */
async function takenNow(n: Now, a: Extract<DeskAct, { do: "take" }>, ask: boolean, now = Date.now()): Promise<Taken> {
  const { doc, account } = n;
  mayOpen(doc, now);
  const row = await callSheetStore.get("trades", a.id, true);
  const read0 = row ? coachTrade(row.body, a.id) : null;
  if (!read0 || read0.wallet === true) return no("That is not a coach's call.");
  const had = doc.trades.find((t) => t.id === a.id);
  if (had && had.state !== "done") no(had.state === "open" ? "It is on already." : "Its order is out already. Cancel that first.");
  if (had?.filledAt) no("It has been traded already. Use New trade to go in again.");
  const his = proprCall(untargeted(doc, read0));
  const usual = doc.size * PROPR_LIMITS.risk;
  const risk = a.risk ?? usual * coachShare(doc.coach, String(his.source ?? ""), doc.size);
  if (risk < TAKE_MIN || risk > usual * COACH_MAX * (1 + 1e-9)) no(`The risk can be ${usd(TAKE_MIN)} to ${usd(usual * COACH_MAX)}.`);
  const on = await placed(doc, his, crypto, otherReader(now), now, { market: marketsAt(account, ask), other: otherOn(doc), now: true });
  if ("waits" in on) return no(otherOn(doc) ? `There is no live price for ${his.instrument}.` : "Markets beside crypto are not switched on. Test other markets on the Propr page first.");
  const { c: call, market, gap } = on;
  const book = await bookNow(n, now);
  if (book.day <= -PROPR_LIMITS.dayLoss * doc.size) no("Not sent: the day's loss limit is reached.");
  const room = market ? (PROPR_LIMITS.margin * doc.size - book.margin) * (market.leverage ?? proprLeverage(market.coin)) : 0;
  const { ticket, why } = takeNow(call, market, risk, book, now, room);
  if (!ticket || !market) return no(`Not sent: ${why}.`);
  if (!dayHolds(doc.size, book, ticket.risk)) no("Not sent: with everything that is on going wrong too, it could pass the day's limit.");
  return { his, call, ticket, market, gap, wide: market.other ? null : wideStop(call, ticket, gap, market.szDecimals) };
}
const ticketSays = (k: ProprTicket, stop = k.stop) => `${shortCoin(k.coin)} ${k.side} ${hlWire(k.size)} ${k.market ? "at the market" : `@ ${hlWire(k.entry)}`} · stop ${hlWire(stop)}${k.target == null ? "" : ` · target ${hlWire(k.target)}`} · risk ${usd(k.risk)}`;

/** What the trade would be, held to the same rules as a coach's; refused with the reason. `ask` reads without setting the leverage. */
async function ticketOf(n: Now, a: Extract<DeskAct, { do: "open" }>, id: string, ask: boolean, now = Date.now()): Promise<{ call: CoachTrade; ticket: ProprTicket; leverage: number; sz: number }> {
  const { doc, account } = n;
  mayOpen(doc, now);
  const named = a.market.replace(/^xyz:/i, "");
  const plain = /^xyz:/i.test(a.market) ? null : a.market;
  const other = plain ? otherMarket(plain) : { coin: `xyz:${named.toUpperCase()}` };
  const read = otherReader(now);
  const at = marketsAt(account, ask);
  if (other && !otherOn(doc)) no("Markets beside crypto are not switched on. Test other markets on the Propr page first.");
  const market = other ? await at(other.coin, read.mid, doc.testOther?.fee ?? PROPR_FEE) : await at(named, crypto);
  if (!market) return no(`Propr does not list ${a.market}.`);
  if (!(market.mid > 0)) no(`There is no live price for ${a.market}.`);
  const usual = doc.size * (market.other ? OTHER.risk : PROPR_LIMITS.risk);
  const scale = (a.risk ?? usual) / usual;
  if (scale > SCALE_MAX * (1 + 1e-9) || scale < SCALE_MIN * (1 - 1e-9)) no(`The risk can be ${usd(usual * SCALE_MIN)} to ${usd(usual * SCALE_MAX)} on this market.`);
  const entry = a.entry ?? market.mid;
  const long = a.side === "long";
  if (long ? a.stop >= entry : a.stop <= entry) no(`The stop is on the wrong side of the entry for a ${a.side}.`);
  if (a.target != null && (long ? a.target <= entry : a.target >= entry)) no(`The target is on the wrong side of the entry for a ${a.side}.`);
  // At the price now, it is read as a trade that is on already: that is how the rules take one in at the market.
  const call: CoachTrade = { id, source: "you", instrument: shortCoin(market.coin), status: a.entry == null ? "open" : "planned", side: a.side, entry, stop: a.stop, ...(a.target == null ? {} : { target: a.target }), postedAt: new Date(now).toISOString() };
  const book = await bookNow(n, now);
  const { ticket, why } = proprJudge(call, market, doc.size, book, now, scale, false, 1, { beyond: a.entry != null });
  if (!ticket) return no(why === "waits for a breakout" ? `Price is already past ${hlWire(entry)}: a limit there fills at once. Leave the entry out to go in at the price now.` : `Not sent: ${why}.`);
  if (!dayHolds(doc.size, book, ticket.risk)) no("Not sent: with everything that is on going wrong too, it could pass the day's limit.");
  return { call, ticket, leverage: market.leverage ?? 1, sz: market.szDecimals };
}

const orderAt = (n: Now, id: string): DeskPx => n.orders.find((o) => o.orderId === id && isLive(o)) ?? no("That order is no longer on Propr.");
const positionAt = (n: Now, id: string): PxPosition => n.positions.find((p) => p.positionId === id) ?? no("That position is no longer on.");
const asDesk = (n: Now, o: DeskPx) => deskOf(n.positions, [o], () => null, () => null).orders[0];
const posSays = (p: PxPosition) => `${shortCoin(p.base)} ${sideOf(p)} ${hlWire(num(p.quantity))}`;

/** The stops that cover the whole of a position. */
const stopsOver = (p: PxPosition, orders: DeskPx[]): DeskPx[] => exitsOf(p, orders).filter((x) => kindOf(x, num(p.markPrice)) === "stop" && num(x.quantity) >= num(p.quantity) * (1 - 1e-9));
/** Look until it is so. A read that failed is asked again: something was sent, and giving up now would leave it unlooked at. */
const seek = <T>(read: () => Promise<T | null | undefined | false>) =>
  until(() =>
    read().catch((err) => {
      if (err instanceof ProprNoAnswer) return null;
      throw err;
    }),
  );

/** Refused when the order is what keeps a position, on now or once an order fills, from being without a stop. */
function mayCancel(n: Now, o: DeskPx): void {
  if (opens(o)) return;
  const entry = waitsFor(o, n.orders);
  if (entry && kindOf(o, num(entry.price)) !== "target") no(`It is the stop of an order that still waits (${orderSays(asDesk(n, entry))}). Cancel that order instead.`);
  const p = n.positions.find((x) => x.base === o.base && sideOf(x) === sideOf(o));
  if (!p || kindOf(o, num(p.markPrice)) !== "stop") return;
  if (!exitsOf(p, n.orders).includes(o)) return;
  if (!stopsOver(p, n.orders).some((x) => x !== o)) no(`That is the only stop on the ${shortCoin(p.base)} ${sideOf(p)}. Move it, or close the position.`);
}
/** Refused when a stop or target cannot be where it is asked for. */
async function mayProtect(n: Now, p: PxPosition, a: Extract<DeskAct, { do: "protect" }>): Promise<void> {
  const dir = sideOf(p) === "long" ? 1 : -1;
  const mark = num(p.markPrice);
  if (a.stop == null && a.target == null) no("Give a stop or a target.");
  if (!(mark > 0)) no("Propr gives no price for it now.");
  if (a.stop != null && dir * (mark - a.stop) <= 0) no("That stop is past the price now. Close the position instead.");
  if (a.target != null && dir * (a.target - mark) <= 0) no("The target has to be past the price.");
  // A stop or target that an order still waiting came with is that order's too: it cannot be swapped for this position's.
  for (const which of ["stop", "target"] as const) {
    const entry = a[which] == null ? null : exitsOf(p, n.orders).filter((o) => kindOf(o, mark) === which).map((o) => waitsFor(o, n.orders)).find(Boolean);
    if (entry) no(`An order still waits on that ${which} (${orderSays(asDesk(n, entry))}). Cancel that order first.`);
  }
  const had = deskOf([p], n.orders, () => null, () => null).positions[0].stop;
  if (a.stop != null && had != null && dir * (had - a.stop) > 0) {
    // Farther than the one on the book: it may not put the day at risk. The day counts it from the price now.
    const loses = dir * (mark - a.stop) * num(p.quantity);
    if (!dayHolds(n.doc.size, liveBook(n.doc, n.positions, n.orders, await propr.fills(n.account), Date.now()), loses)) no("Stopped there, the day's limit could be passed.");
  }
}

/** What a followed trade's own control would do, in a line. */
async function checkTrade(n: Now, a: Extract<DeskAct, { do: "trade" }>): Promise<DeskCheck> {
  const t = running(n.doc).find((x) => x.id === a.id);
  const w = n.doc.waiting?.find((x) => x.id === a.id);
  if (!t && !(w && a.act === "scale")) no(w ? "No order is out for that call yet. Hold it with edit_coach_trade." : "That trade is not running.");
  const name = t ? `${shortCoin(t.ticket.coin)} ${t.ticket.side}` : `${w!.instrument} ${w!.side}`;
  if (a.act === "close") {
    // By the account as it is now: the record is a pass behind it.
    // Another trade may be what holds the position it shares.
    const on = (!t!.shared && n.positions.some((x) => x.base === t!.ticket.coin && sideOf(x) === t!.ticket.side)) || n.orders.some((o) => num(o.cumulativeQuantity) > 0 && o.intentId === idOf(n.account, t!.at, t!.id, "entry"));
    const rest = t!.state === "resting" && !on;
    return { line: rest ? `Cancel ${name} @ ${hlWire(t!.ticket.entry)}${t!.ticket.rungs?.length ? " and the rest of its zone" : ""}` : `Close ${name} at the market`, button: rest ? "Cancel order" : "Close", live: { do: "close", id: a.id, was: rest ? "resting" : "open" } };
  }
  if (a.act === "cut") {
    if (t!.state !== "open") no("It is not filled yet.");
    return { line: `Take ${a.pct ?? 50}% off ${name} at the market`, button: "Take off", live: { do: "cut", id: a.id, pct: a.pct ?? 50 } };
  }
  if (a.act === "scale") {
    if (t?.state === "open") no("It is filled. Take part off instead.");
    if (t && t.id.startsWith("me:")) no("Cancel it and open it again at that size.");
    return { line: `${name}: ${a.x ?? 1}× its usual risk`, button: "Set size", live: { do: "scale", id: a.id, x: a.x ?? 1 } };
  }
  if (a.stop === undefined && a.target === undefined) no("Give a stop or a target.");
  // Where his own is taken away, the card says the price it goes back to.
  const wasMine = t!.mine?.target != null;
  if (a.target === null && !wasMine) no("It has no target of your own.");
  const back = { stop: t!.state === "open" && a.stop === null ? await stopWithout(t!) : null, target: a.target === null ? await targetWithout(t!) : null };
  const mine = { ...t!.mine };
  for (const k of ["stop", "target"] as const) {
    if (a[k] === null) delete mine[k];
    else if (a[k] !== undefined) mine[k] = a[k]!;
  }
  // Checked like one he types: past the price, the press would sell at once.
  if (back.target != null) mine.target = back.target;
  const p = n.positions.find((x) => x.base === t!.ticket.coin && sideOf(x) === t!.ticket.side);
  const problem = mineProblem(t!, mine, t!.state === "open" && p ? num(p.markPrice) : null);
  if (problem) no(problem);
  const whose = t!.id.startsWith("me:") ? "the one it was opened with" : "the coach's";
  const says = (k: "stop" | "target") => (a[k] === undefined ? [] : [a[k] === null && k === "target" && back.target == null ? "no target" : a[k] === null ? `${k} back to ${back[k] == null ? whose : hlWire(back[k]!)}` : `${k} ${hlWire(a[k]!)}`]);
  return { line: `${name}: ${[...says("stop"), ...says("target")].join(", ")}`, button: "Set", live: { do: "edit", id: a.id, ...(a.stop === undefined ? {} : { stop: a.stop }), ...(a.target === undefined ? {} : { target: a.target }), ...(a.stop === null || a.target === null ? { back: { ...(a.stop === null && back.stop != null ? { stop: back.stop } : {}), ...(a.target === null ? { target: back.target } : {}) } } : {}) } };
}

async function check(n: Now, a: DeskAct): Promise<DeskCheck> {
  if (a.do === "trade") return checkTrade(n, a);
  if (a.do === "coach") {
    const usual = n.doc.size * PROPR_LIMITS.risk;
    if (a.risk < usual * COACH_MIN || a.risk > usual * COACH_MAX) no(`A coach's risk on this account can be ${usd(usual * COACH_MIN)} to ${usd(usual * COACH_MAX)}.`);
    const name = (await coachesKnown()).get(a.id);
    if (!name) no("No coach has that id. Look it up with coach_sizes.");
    return { line: `${name}: ${usd(a.risk)} a trade on Propr, now ${usd(usual * coachShare(n.doc.coach, a.id, n.doc.size))}`, button: "Set size", live: { do: "coach", id: a.id, risk: a.risk } };
  }
  if (a.do === "hl") return no("That is not on Propr.");
  if (a.do === "take") {
    const { ticket, wide } = await takenNow(n, a, true);
    // Less than he asked for is said by the risk in the line.
    return { line: ticketSays(ticket, wide?.hard), button: "Take now" };
  }
  if (a.do === "open") {
    const { ticket: k } = await ticketOf(n, a, handId("check"), true);
    return { line: ticketSays(k), button: "Open trade", ...(a.entry == null ? { at: k.entry } : {}) };
  }
  if (a.do === "cancel") {
    const o = orderAt(n, a.order);
    const t = ownerOf(n, o);
    // The entry of a followed trade that still waits: the trade is what is cancelled, or it would be sent again.
    if (t && opens(o) && t.state === "resting" && o.intentId === idOf(n.account, t.at, t.id, "entry")) return checkTrade(n, { do: "trade", id: t.id, act: "close" });
    if (t && !opens(o)) no(`It belongs to the ${shortCoin(o.base)} ${sideOf(o)} Edgeline follows: change that trade's stop or target, or close it.`);
    mayCancel(n, o);
    return { line: `Cancel ${orderSays(asDesk(n, o))}`, button: "Cancel order" };
  }
  const p = positionAt(n, a.position);
  const t = tradeOf(n, p);
  if (sideOn(n.doc.trades, p.base, sideOf(p)).filter((x) => x.state === "open").length > 1) no(`Several trades share the ${shortCoin(p.base)} ${sideOf(p)}. Change or close each of them by itself.`);
  if (a.do === "close") {
    if (t) return checkTrade(n, a.pct == null ? { do: "trade", id: t.id, act: "close" } : { do: "trade", id: t.id, act: "cut", pct: a.pct });
    return { line: a.pct == null ? `Close ${posSays(p)} at the market${waitingOn(p, n.orders).map((o) => ` and cancel ${orderSays(asDesk(n, o))}`).join("")}` : `Take ${a.pct}% off ${posSays(p)} at the market`, button: a.pct == null ? "Close" : "Take off" };
  }
  if (t) return checkTrade(n, { do: "trade", id: t.id, act: "edit", stop: a.stop, target: a.target });
  await mayProtect(n, p, a);
  return { line: `${posSays(p)}: ${[a.stop != null ? `stop ${hlWire(a.stop)}` : "", a.target != null ? `target ${hlWire(a.target)}` : ""].filter(Boolean).join(", ")}`, button: "Set" };
}
/** What an act would do. Nothing is sent. Refused (DeskNo) with the reason when it cannot be done. */
export const deskCheck = async (a: DeskAct): Promise<DeskCheck> => {
  if (a.do !== "hl") return check(await look(), a);
  // Another account, with a record and a sender of its own.
  const c = await (await import("./coach-hl")).hlCheck(a);
  return typeof c === "string" ? no(c) : c;
};

/** Send orders of a press that may have been made before: one already on Propr has arrived, whatever the answer to it is now. */
async function sendOnce(account: string, orders: LiveOrder[]): Promise<void> {
  try {
    await propr.send(account, orders);
  } catch (err) {
    if (!(err instanceof ProprRefused) && !(err instanceof ProprNoAnswer)) throw err;
    const there = await propr.orders(account).catch(() => {
      throw new DeskUnsure("Propr did not answer");
    });
    if (there.some((o) => o.intentId === orders[0].intentId)) return;
    // Not listed says little: one done at once may never be, and a no may be Propr's answer to the same press sent again.
    throw err instanceof ProprRefused ? new DeskUnsure(`Propr refused it: ${err.message}. Look at the account before trying again.`) : err;
  }
}

/** Cancel an order, and what came with it once it is sure that none of it filled. One that did is a position: it is left with a stop. */
async function cancelOrder(n: Now, o: DeskPx, ms: number, nonce: string): Promise<string> {
  const { account } = n;
  const side = sideOf(o);
  const came = cameWith(o, n.orders, n.positions);
  const onOf = (list: PxPosition[]) => list.find((p) => p.base === o.base && sideOf(p) === side) ?? null;
  const before = num(onOf(n.positions)?.quantity);
  // Its answer lost, it may have been carried out: looked at all the same.
  const took = await propr.cancel(account, o.orderId).catch((err) => {
    if (err instanceof ProprNoAnswer) return false;
    throw err;
  });
  let left: DeskPx[] = [];
  let on: PxPosition | null = null;
  const end = await seek(async () => {
    [left, on] = await Promise.all([propr.orders(account, undefined, true) as Promise<DeskPx[]>, propr.positions(account).then(onOf)]);
    const x = left.find((y) => y.orderId === o.orderId);
    if (x && isLive(x)) return null;
    // A position that grew is a fill, whether or not the order says so; an order that filled has one to show.
    if (opens(o) && num(on?.quantity) > before * (1 + 1e-9)) return "filled";
    if (x) return num(x.cumulativeQuantity) > num(o.cumulativeQuantity) || x.status === "filled" ? (opens(o) && !on ? null : "filled") : "gone";
    // No longer listed, it is gone only if Propr took the cancel.
    return took ? "gone" : null;
  });
  if (!end) return unsure("Propr does not say what became of the order. If it filled, it may have no stop: look at the account now.");
  if (!opens(o)) return end === "filled" ? "It had filled first." : "Cancelled.";
  if (end === "gone" && !(num(o.cumulativeQuantity) > 0)) {
    for (const x of came) if (left.some((y) => y.orderId === x.orderId && isLive(y))) await propr.cancel(account, x.orderId);
    return "Cancelled.";
  }
  const p = on as PxPosition | null;
  if (!p) return end === "gone" ? "Cancelled." : "It had filled first.";
  // Its stop may still be listed for a moment after Propr took it off with the order: believed once it is there three looks in a row.
  let looks = 0;
  const has = await seek(async () => {
    if (!stopsOver(p, (await propr.orders(account)) as DeskPx[]).length) return "no";
    return ++looks >= 3 && "yes";
  });
  if (has === "yes") return `It had filled first: ${posSays(p)} is on, with its stop.`;
  const old = came.find((x) => kindOf(x, num(o.price)) === "stop") ?? n.orders.find((x) => isLive(x) && !opens(x) && x.base === o.base && sideOf(x) === side && kindOf(x, num(p.markPrice)) === "stop");
  if (old) {
    const id = idOf(account, ms, p.positionId, `kept stop ${nonce}`);
    const ok = await sendOnce(account, [stopOrder(account, p.base, side, p.positionId, num(p.quantity), num(old.triggerPrice), id)]).then(
      () => seek(async () => ((await propr.orders(account)) as DeskPx[]).some((x) => x.intentId === id && isLive(x))),
      () => false,
    );
    if (ok) return `It had filled first: ${posSays(p)} is on, its stop put back at ${hlWire(num(old.triggerPrice))}.`;
  }
  return unsure(`It had filled first: ${posSays(p)} is on WITHOUT a stop. Give it one or close it now.`);
}

/** Carry one act out. Under the sender's lock, on the account as it is now. Answers with what was done. `at` is the price the card was made at. */
async function carry(a: DeskAct, nonce: string, at?: number): Promise<string> {
  const ms = Number(nonce.slice(0, 13));
  // The ids of a close and of a stop are made of it.
  if (Math.abs(Date.now() - ms) > 10 * 60_000) no("That press is too old. Press again.");
  const n = await look(true);
  const { doc, account } = n;
  if (a.do === "open") {
    const id = handId(nonce);
    // The same press again, after an answer that was lost.
    const had = doc.trades.find((t) => t.id === id);
    if (had) return had.state === "done" ? no(`That order is off: ${had.how ?? ""}`) : had.sends[0]?.refused ? no(`Propr refused it: ${had.sends[0].refused}`) : "Already sent.";
    const { call, ticket, leverage, sz } = await ticketOf(n, a, id, false);
    if (at != null && Math.abs(ticket.entry - at) > PROPR_LIMITS.drift * Math.abs(at - ticket.stop)) no("Price has moved since this was worked out. Look at it again.");
    const plan = pilotPlan(call)!;
    // From now, not from the press: how long it is given to show on Propr is counted from here.
    const sent = Date.now();
    // Sent between two of the loop's passes (`woken`): the next may come before Propr lists it.
    const { orderGroupId, orders } = proprOrders(account, ticket, (part) => idOf(account, sent, id, part));
    const t: LiveTrade = { id, source: "you", instrument: call.instrument, ticket, leverage, sz, at: sent, posted: sent, plan: { entry: plan.entry, stop: plan.stop }, state: "resting", stop: ticket.stop, took: [], sends: [{ orderGroupId, orders, sent: 0, woken: true }], n: 0 };
    doc.trades = [t, ...doc.trades];
    markShared(doc);
    // Kept before it is sent: whatever comes back, the sender follows it from here.
    await saveLive(doc);
    await deliver(account, t.sends[0]);
    await saveLive(doc);
    if (t.sends[0].refused) no(`Propr refused it: ${t.sends[0].refused}`);
    return "Sent.";
  }
  if (a.do === "take") {
    // The same press again, after an answer that was lost.
    const had = doc.trades.find((t) => t.forced?.key === nonce);
    if (had) return had.sends[0]?.refused ? no(`Propr refused it: ${had.sends[0].refused}`) : had.state === "done" && !had.filledAt ? no(`That order is off: ${had.how ?? ""}`) : "Already sent.";
    const spent = doc.spent?.find((x) => x.key === nonce);
    if (spent) no(`That order is off (${spent.how}), and that press is too old now. Press again.`);
    const { his, call, ticket, market, gap, wide } = await takenNow(n, a, false);
    const plan = pilotPlan(call)!;
    const sent = Date.now();
    const { orderGroupId, orders } = proprOrders(account, wide ? { ...ticket, stop: wide.hard } : ticket, (part) => idOf(account, sent, a.id, part));
    const source = String(his.source ?? "");
    const t: LiveTrade = { id: a.id, source, instrument: his.instrument, ticket, leverage: market.leverage ?? 1, sz: market.szDecimals, ...(gap ? { gap } : {}), at: sent, posted: saidSec(his)! * 1000, plan: { entry: plan.entry, stop: plan.stop }, conf: callConfidence(call), state: "resting", stop: wide ? wide.hard : ticket.stop, ...(wide ? { soft: wide } : {}), took: [], sends: [{ orderGroupId, orders, sent: 0, woken: true }], n: 0, forced: { key: nonce, ...standing(doc, a.id) } };
    // His own stop or target stands on it, as on any call sent with one.
    const mine = { ...(his.stopBy === "you" ? { stop: ticket.stop } : {}), ...(his.targetBy === "you" && ticket.target != null ? { target: ticket.target } : {}) };
    if (Object.keys(mine).length) t.mine = mine;
    // An order of it that never filled gives way: one record a call.
    doc.trades = [t, ...doc.trades.filter((x) => x.id !== a.id)];
    doc.decisions = withDecision(doc, { id: a.id, at: new Date(sent).toISOString(), source, instrument: his.instrument, side: ticket.side, ticket, why: null }).decisions;
    if (doc.waiting) doc.waiting = doc.waiting.filter((w) => w.id !== a.id);
    markShared(doc);
    await saveLive(doc);
    await deliver(account, t.sends[0]);
    await saveLive(doc);
    if (t.sends[0].refused) no(`Propr refused it: ${t.sends[0].refused}`);
    return "Sent.";
  }
  const c = await check(n, a);
  if (c.live) no("Edgeline follows that trade now. Look again.");
  if (a.do === "cancel") {
    return cancelOrder(n, orderAt(n, a.order), ms, nonce);
  }
  if (a.do === "trade") return no("That trade is changed on its own page.");
  if (a.do === "hl") return no("That is not on Propr.");
  if (a.do === "coach") return no("A coach's size is set on his own page.");
  let p = positionAt(n, a.position);
  const side = sideOf(p);
  if (a.do === "close" && a.pct == null) {
    // What still waits on this position's stop goes first: it would fill later with none.
    const waiting = waitingOn(p, n.orders);
    for (const e of waiting)
      await cancelOrder(n, e, ms, nonce).catch((err) => {
        // The position is closed all the same; below, an order that still waits keeps its stop.
        if (!(err instanceof DeskUnsure) && !(err instanceof ProprNoAnswer)) throw err;
      });
    if (waiting.length) p = (await propr.positions(account)).find((x) => x.positionId === p.positionId) ?? p;
  }
  if (a.do === "close") {
    const had = num(p.quantity);
    // All of it needs no rounding, so nothing of Hyperliquid's: its list of markets cannot always be read (too many
    // requests just after a start), and a Close must go through then too.
    const qty = a.pct == null ? had : hlSize((had * a.pct) / 100, (await hlMarket(p.base)).szDecimals);
    if (!(qty > 0)) no("That part is too small to sell.");
    await sendOnce(account, [outOrder(account, p.base, side, p.positionId, qty, a.pct == null, idOf(account, ms, p.positionId, `out ${a.pct ?? "all"} ${nonce}`))]);
    const done = await seek(async () => {
      const x = (await propr.positions(account)).find((y) => y.positionId === p.positionId);
      return a.pct == null ? !x : !x || num(x.quantity) < had;
    });
    if (!done) return unsure("Sent, but Propr still shows the position. Look again in a moment.");
    if (a.pct == null) {
      // Its stop and target go with it; those of an order that still waits stay.
      const [left, on] = await Promise.all([propr.orders(account, undefined, true) as Promise<DeskPx[]>, propr.positions(account)]);
      if (!on.some((y) => y.base === p.base && sideOf(y) === side)) for (const x of exitsOf(p, left)) if (!waitsFor(x, left)) await propr.cancel(account, x.orderId);
      const still = left.find((y) => isLive(y) && opens(y) && y.base === p.base && sideOf(y) === side && num(y.cumulativeQuantity) > 0);
      if (still) return unsure(`Closed, but ${orderSays(asDesk(n, still))} still waits. Cancel it.`);
    }
    return a.pct == null ? "Closed." : "Taken off.";
  }
  const { szDecimals } = await hlMarket(p.base);
  for (const which of ["stop", "target"] as const) {
    if (a[which] == null) continue;
    const px = hlPrice(a[which]!, szDecimals);
    const of = (list: DeskPx[]) => exitsOf(p, list).filter((o) => kindOf(o, num(p.markPrice)) === which);
    // The position's own as the press was checked: one that comes with an order filling meanwhile is not among them.
    const old = of(n.raw);
    const same = (o: DeskPx) => Math.abs(num(o.triggerPrice) - px) <= px * 1e-9 && num(o.quantity) >= num(p.quantity) * (1 - 1e-9);
    let keep = of(n.orders).find(same)?.orderId;
    if (!keep) {
      const id = idOf(account, ms, p.positionId, `${which} ${px} ${nonce}`);
      await sendOnce(account, [(which === "stop" ? stopOrder : targetOrder)(account, p.base, side, p.positionId, num(p.quantity), px, id)]);
      // The one before goes only once the new one is seen on the book.
      const on = await seek(async () => ((await propr.orders(account)) as DeskPx[]).find((o) => o.intentId === id && isLive(o)));
      if (!on) return unsure(`Propr does not show the new ${which} yet. The old one stays.`);
      keep = on.orderId;
    }
    for (const o of old) if (o.orderId !== keep) await propr.cancel(account, o.orderId);
  }
  return "Set.";
}

export async function deskDo(a: DeskAct, nonce: string, at?: number): Promise<string> {
  const done = await until(() => alone(() => carry(a, nonce, at)));
  return done ?? no("Busy. Try again.");
}

/** Behind the Call Sheet's door. */
export function registerProprDeskRoutes(app: Express): void {
  const said = (res: Response, err: unknown) => {
    const message = String((err as Error)?.message ?? err).slice(0, 240);
    if (err instanceof DeskNo) return void res.status(409).json({ message });
    if (err instanceof DeskUnsure) return void res.status(502).json({ message });
    if (err instanceof ProprRefused) return void res.status(409).json({ message: `Propr refused it: ${message}` });
    if (err instanceof ProprNoAnswer) return void res.status(502).json({ message: `${message}. Look at the account before trying again.` });
    console.error(`[propr-desk] ${message}`);
    res.status(502).json({ message });
  };
  app.get("/api/call-sheet/propr/desk", async (_req: Request, res: Response) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      res.json(await readDesk());
    } catch (err) {
      said(res, err);
    }
  });
  app.post("/api/call-sheet/propr/desk/check", async (req: Request, res: Response) => {
    const a = deskAct.safeParse(req.body?.act);
    if (!a.success) return res.status(400).json({ message: "That is not something the desk can do." });
    try {
      res.json(await deskCheck(a.data));
    } catch (err) {
      said(res, err);
    }
  });
  app.post("/api/call-sheet/propr/desk", async (req: Request, res: Response) => {
    const a = deskAct.safeParse(req.body?.act);
    const nonce = deskNonce.safeParse(req.body?.nonce);
    if (!a.success || !nonce.success) return res.status(400).json({ message: "That is not something the desk can do." });
    try {
      res.json({ done: await deskDo(a.data, nonce.data, typeof req.body?.at === "number" && req.body.at > 0 ? req.body.at : undefined) });
    } catch (err) {
      said(res, err);
    }
  });
}
