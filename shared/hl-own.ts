/**
 * What the owner opened himself on the coaches' Hyperliquid sub-account. Kept to be shown beside theirs
 * (shared/accounts.ts); nothing is ever decided by it or done with it.
 */
import type { HandTrade } from "./accounts";
import type { HlCoachDoc, HlTrade } from "./coach-hl";
import { exitTriggersFor, splitStops, type HlOpenOrder } from "./hyperliquid";
import { PROPR_FEE } from "./propr";
import { num, type PxPosition } from "./propr-live";

export interface HlOwn {
  ref: string;
  coin: string;
  side: "long" | "short";
  entry: number;
  /** Now, and the most it was. */
  qty: number;
  whole: number;
  /** A stop that holds all of it; `part`: there are stops, for some of it only. */
  stop: number | null;
  part?: true;
  target: number | null;
  /** The first stop it was seen with: its 1R. */
  first: number | null;
  /** When it was first seen (ms), and whether it was there already when this list began: the account gives no times. */
  since: number;
  before?: true;
}
/** Around a fill or a close one of ours can look like nobody's (ms). */
const SETTLES = 60_000;
/** Read again so soon that one is hardly closed and another opened between: what it is while a trade of ours runs, never with none (ms). */
const SOON = 90_000;
/** Not read for this long, what is new may have been there for a while (ms). */
const GAP = 10 * 60_000;

/** The positions no trade of ours is on, each known again from the reading before, made at `last`. */
export function seeHlOwn(was: HlOwn[] | undefined, acct: { positions: PxPosition[]; orders: HlOpenOrder[] }, trades: HlTrade[], now: number, last = 0): HlOwn[] {
  return acct.positions.flatMap((p) => {
    const [coin, side, entry, qty] = [p.base, p.positionSide as HlOwn["side"], num(p.entryPrice), num(p.quantity)];
    const here = trades.filter((t) => t.ticket.coin === coin);
    if (!(qty > 0) || !(entry > 0) || here.some((t) => t.state === "open" && t.ticket.side === side)) return [];
    const long = side === "long";
    const { master, partials } = splitStops(acct.orders, coin, long, qty);
    const prices = (list: HlOpenOrder[]) => list.flatMap((o) => (o.triggerPx ? [o.triggerPx] : []));
    const nearest = (list: number[]) => (long ? Math.max(...list) : Math.min(...list));
    const all = prices(master);
    const some = prices(partials);
    const whole = partials.reduce((n, o) => n + o.sz, 0) >= qty * (1 - 1e-6);
    // Of several that only together hold it, the last to be hit: it loses no more than that.
    const stop = all.length ? nearest(all) : some.length && whole ? (long ? Math.min(...some) : Math.max(...some)) : null;
    const goals = [...prices(exitTriggersFor(acct.orders, coin, long, "tp")), ...acct.orders.flatMap((o) => (o.coin === coin && !o.isTrigger && o.reduceOnly && o.side === (long ? "A" : "B") && o.limitPx ? [o.limitPx] : []))];
    const target = goals.length ? (long ? Math.min(...goals) : Math.max(...goals)) : null;
    // At another price it is the same one only seen a moment ago, or with the exits it had: at about that price, or added to.
    const kept = (x: HlOwn) => now - last < SOON || (stop != null && stop === x.stop && target === x.target);
    const off = (x: HlOwn) => Math.abs(x.entry - entry) / entry;
    const old = was?.find((x) => x.coin === coin && x.side === side && (off(x) <= 1e-6 || (kept(x) && (off(x) <= 1e-3 || qty > x.qty))));
    if (!old && here.some((t) => t.state === "resting" || (t.state === "done" && now - (t.closedAt ?? 0) < SETTLES))) return [];
    return [{
      ref: old?.ref ?? `coaches:${coin}:${side}:${now}`, coin, side, entry, qty, whole: Math.max(old?.whole ?? 0, qty), stop, target, first: old?.first ?? stop, since: old?.since ?? now,
      ...(stop == null && some.length ? { part: true as const } : {}), ...(old?.before || !was || (!old && now - last > GAP) ? { before: true as const } : {}),
    }];
  });
}
/** Off and with nothing on, the account is no longer read: what was there then says nothing of now. */
export const hlOwnNow = (doc: HlCoachDoc, enabled: boolean): HlOwn[] => ((enabled && doc.on) || doc.trades.some((t) => t.state !== "done") ? doc.own ?? [] : []);
/** As the board takes them. */
export const hlHand = (doc: HlCoachDoc, enabled: boolean, now: number): HandTrade[] =>
  hlOwnNow(doc, enabled).map((t) => ({
    ref: t.ref, account: "hl", book: "Coaches", open: true, symbol: t.coin, side: t.side, entry: t.entry, qty: t.qty, whole: t.whole, stop: t.first, target: t.target, now: t.stop, moved: { stop: t.stop, target: t.target },
    at: t.before ? 0 : t.since, to: t.before ? now : t.since, fee: PROPR_FEE,
  }));
