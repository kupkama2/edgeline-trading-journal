/**
 * The owner's hand on the Propr account: every order and position on it, whoever put it there, and what may be done
 * with each. Nothing is read or sent here (server/propr-desk.ts does both).
 */
import * as z from "zod";
import type { CoachTrade } from "./call-sheet-view";
import { hlWire } from "./hl-orders";
import { isLive, num, type LiveTrade, type PxOrder, type PxPosition } from "./propr-live";
import { SCALE_MAX, SCALE_MIN } from "./propr";

const id = z.string().min(1).max(200);
const price = z.number().positive();
export const deskAct = z.discriminatedUnion("do", [
  /** Take an order that waits off the book. */
  z.object({ do: z.literal("cancel"), order: id }).strict(),
  /** Close a position at the market, or a part of it. */
  z.object({ do: z.literal("close"), position: id, pct: z.number().min(5).max(95).optional() }).strict(),
  /** Another stop or target for a position. */
  z.object({ do: z.literal("protect"), position: id, stop: price.optional(), target: price.optional() }).strict(),
  /** What the page does with a trade Edgeline follows. */
  z.object({ do: z.literal("trade"), id, act: z.enum(["close", "cut", "edit", "scale"]), pct: z.number().min(5).max(95).optional(), x: z.number().min(SCALE_MIN).max(SCALE_MAX).optional(), stop: price.nullish(), target: price.nullish() }).strict(),
  /** A coach's call pushed through at the price now, whatever kept it out. Without a risk, his coach's usual one. */
  z.object({ do: z.literal("take"), id, risk: price.optional() }).strict(),
  /** One coach's risk per trade, in dollars, from here on. */
  z.object({ do: z.literal("coach"), id, risk: price }).strict(),
  /** Not on Propr: the chosen coaches' trades on Hyperliquid (server/coach-hl.ts). One coach's risk there, one trade, or all of it off. */
  z.object({ do: z.literal("hl"), act: z.enum(["size", "close", "cut", "edit", "stop", "take"]), id: id.optional(), risk: z.number().min(0).optional(), pct: z.number().min(5).max(95).optional(), stop: price.nullish(), target: price.nullish() }).strict(),
  /** A trade of the owner's own. Without an entry, in at the price now. */
  z.object({ do: z.literal("open"), market: z.string().regex(/^[A-Za-z0-9:]{1,24}$/), side: z.enum(["long", "short"]), entry: price.optional(), stop: price, target: price.optional(), risk: price.optional() }).strict(),
]);
export type DeskAct = z.infer<typeof deskAct>;
/** One press. The same press sent twice is one order. */
export const deskNonce = z.string().regex(/^\d{13}-[a-z0-9]{6,20}$/);

/** What an act would do, as the button's card shows it. `live` is set when it is a followed trade's own control: sent there instead. */
export interface DeskCheck {
  line: string;
  button: string;
  live?: { do: "close" | "cut" | "edit" | "scale" | "coach"; id: string; risk?: number; was?: "resting" | "open"; pct?: number; x?: number; stop?: number | null; target?: number | null; back?: { stop?: number | null; target?: number | null } };
  /** The same for the coaches' trades on Hyperliquid. */
  hl?: { do: "size" | "close" | "cut" | "edit" | "stop" | "take"; id?: string; risk?: number; was?: "resting" | "open"; pct?: number; stop?: number | null; target?: number | null };
  /** A trade at the market: the price it was worked out at. A press much later, at another price, is asked anew. */
  at?: number;
}

export interface DeskOrder {
  id: string;
  coin: string;
  /** The side of the position it opens or takes off. */
  side: "long" | "short";
  kind: "entry" | "stop" | "target" | "exit";
  price: number;
  qty: number;
  at: string | null;
  /** The trade Edgeline follows that it belongs to. */
  trade: string | null;
  /** The position an exit is on now: none for one that came with an entry still waiting. */
  position?: string;
  groupId?: string;
}
export interface DeskPosition {
  id: string;
  coin: string;
  side: "long" | "short";
  qty: number;
  entry: number;
  mark: number;
  pnl: number;
  stop: number | null;
  target: number | null;
  trade: string | null;
  /** How many waiting orders go with it when it is closed. */
  waiting: number;
}
export interface Desk {
  positions: DeskPosition[];
  orders: DeskOrder[];
}

/** An order's group and time, which only the desk reads. */
export type DeskPx = PxOrder & { orderGroupId?: string | null; price?: string | null; createdAt?: string; reduceOnly?: boolean };
/** Whether an order opens a position, rather than taking one off. Not told by its position side alone: Propr may leave that out. */
export const opens = (o: DeskPx): boolean => {
  if (o.reduceOnly === true) return false;
  // By what it does, not by its name: a stop order can be one that gets in.
  if (o.positionSide === "long" || o.positionSide === "short") return (o.positionSide === "long") === (o.side === "buy");
  return o.reduceOnly === false || !/stop|take/i.test(o.type);
};
/** The side of the position an order opens or takes off, or a position's own. */
export function sideOf(x: PxPosition | DeskPx): "long" | "short" {
  // Not by the side an order is listed with: Propr gives the stop and target of a short as "long".
  return !("side" in x) ? (x.positionSide === "short" ? "short" : "long") : opens(x) === (x.side === "buy") ? "long" : "short";
}
/** What an order is to its position, told as the sender tells it: by its name, or by which side of the price it waits on. */
export function kindOf(o: DeskPx, mark: number): DeskOrder["kind"] {
  if (opens(o)) return "entry";
  if (/take/i.test(o.type)) return "target";
  if (/stop/i.test(o.type)) return "stop";
  const at = num(o.triggerPrice);
  if (!(at > 0) || !(mark > 0)) return "exit";
  return (sideOf(o) === "long") === at > mark ? "target" : "stop";
}
/** The exits that came with an entry not filled at all: they protect nothing until it is. */
export function cameWith(entry: DeskPx, orders: DeskPx[], positions: PxPosition[]): DeskPx[] {
  const exits = orders.filter((o) => isLive(o) && !opens(o) && o.base === entry.base && sideOf(o) === sideOf(entry));
  if (entry.orderGroupId) return exits.filter((o) => o.orderGroupId === entry.orderGroupId);
  // Propr did not say which they are: only when nothing else on the coin could need them.
  const others = positions.some((p) => p.base === entry.base) || orders.some((o) => o !== entry && isLive(o) && opens(o) && o.base === entry.base);
  return others ? [] : exits;
}
/** The entry, still waiting for some of itself, that an exit came with: once it fills, this is what it has. */
export function waitsFor(exit: DeskPx, orders: DeskPx[]): DeskPx | null {
  // An entry whose own stop is known has no claim on one that names no group.
  const its = (o: DeskPx) => (!o.orderGroupId ? true : exit.orderGroupId ? o.orderGroupId === exit.orderGroupId : !orders.some((x) => isLive(x) && !opens(x) && /stop/i.test(x.type) && x.orderGroupId === o.orderGroupId));
  return orders.find((o) => isLive(o) && opens(o) && o.base === exit.base && sideOf(o) === sideOf(exit) && its(o)) ?? null;
}
/** The exits that are a position's own: not those that came with an entry still waiting whole. */
export function exitsOf(p: PxPosition, orders: DeskPx[]): DeskPx[] {
  const waiting = new Set(orders.filter((o) => isLive(o) && opens(o) && !(num(o.cumulativeQuantity) > 0) && o.orderGroupId).map((o) => o.orderGroupId));
  return orders.filter((o) => isLive(o) && !opens(o) && o.base === p.base && sideOf(o) === sideOf(p) && !(o.orderGroupId && waiting.has(o.orderGroupId)));
}
/** The orders still waiting that share a position's own stop or target: they go when it is closed. */
export const waitingOn = (p: PxPosition, orders: DeskPx[]): DeskPx[] => Array.from(new Set(exitsOf(p, orders).map((x) => waitsFor(x, orders)).filter((x): x is DeskPx => !!x)));
/** The stop price is hit first at: the nearest one. */
const nearest = (side: "long" | "short", px: number[], stop: boolean): number | null => (px.length ? ((side === "long") === stop ? Math.max(...px) : Math.min(...px)) : null);

/** The account as it is. `ownerOf` names the followed trade an order belongs to. */
export function deskOf(positions: PxPosition[], orders: DeskPx[], ownerOf: (o: DeskPx) => string | null, tradeOf: (p: PxPosition) => string | null): Desk {
  const markOf = (o: PxOrder) => num(positions.find((p) => p.base === o.base && sideOf(p) === sideOf(o))?.markPrice);
  const guards = new Map(positions.flatMap((p) => exitsOf(p, orders).map((o) => [o.orderId, p.positionId] as const)));
  return {
    positions: positions.map((p) => {
      const side = sideOf(p);
      const px = (kind: DeskOrder["kind"]) => exitsOf(p, orders).filter((o) => kindOf(o, num(p.markPrice)) === kind).map((o) => num(o.triggerPrice));
      return { id: p.positionId, coin: p.base, side, qty: num(p.quantity), entry: num(p.entryPrice), mark: num(p.markPrice), pnl: Math.round(num(p.unrealizedPnl) * 100) / 100, stop: nearest(side, px("stop"), true), target: nearest(side, px("target"), false), trade: tradeOf(p), waiting: waitingOn(p, orders).length };
    }),
    orders: orders.filter(isLive).map((o) => ({ id: o.orderId, coin: o.base, side: sideOf(o), kind: kindOf(o, markOf(o)), price: num(o.triggerPrice) || num(o.price), qty: Math.max(0, num(o.quantity) - num(o.cumulativeQuantity)), at: o.createdAt ?? null, trade: ownerOf(o), ...(o.orderGroupId ? { groupId: o.orderGroupId } : {}), ...(guards.has(o.orderId) ? { position: guards.get(o.orderId) } : {}) })),
  };
}

export const shortCoin = (coin: string) => coin.replace(/^[a-z]+:/, "");
/** "ZEC short 4.04 @ 822.5" */
export const orderSays = (o: Pick<DeskOrder, "coin" | "side" | "kind" | "price" | "qty">): string => `${shortCoin(o.coin)} ${o.side}${o.kind === "entry" ? "" : ` ${o.kind}`} ${hlWire(o.qty)} @ ${o.price > 0 ? hlWire(o.price) : "market"}`;

/* ---------------------------- the owner's own trades ---------------------------- */

const HAND = "me:";
export const isHand = (tradeId: string): boolean => tradeId.startsWith(HAND);
export const handId = (nonce: string): string => HAND + nonce;
/**
 * The owner's own trade as the call the sender follows: his numbers as he gave them, waiting until filled, and in
 * from then. It never changes: what he does with it later is on the trade itself.
 */
export function handCall(t: Pick<LiveTrade, "id" | "instrument" | "posted" | "plan" | "state"> & { ticket: Pick<LiveTrade["ticket"], "side" | "target"> }): CoachTrade {
  return { id: t.id, source: "you", instrument: t.instrument, status: t.state === "open" ? "open" : "planned", side: t.ticket.side, entry: t.plan.entry, stop: t.plan.stop, ...(t.ticket.target == null ? {} : { target: t.ticket.target }), postedAt: new Date(t.posted).toISOString() };
}
