/**
 * The owner's own trades on Ownit, as the page shows them each time it is read to follow Propr. Kept to be shown
 * beside the coaches' (shared/accounts.ts); nothing is ever done with them.
 */
import type { HandTrade } from "./accounts";
import { running, type OwnitLive, type OwnitSnap } from "./ownit-follow";

export interface OwnTrade {
  ref: string;
  coin: string;
  long: boolean;
  open: boolean;
  /** Now, and the most it was. */
  size: number;
  whole: number;
  entry: number;
  stop: number | null;
  target: number | null;
  /** The stop and target it was first seen with. */
  first: { stop: number | null; target: number | null };
  /** When it was first seen (ms), and whether it was there already when reading began: Ownit gives no times. */
  since: number;
  before?: true;
  /** When an order of his was first seen filled (ms). */
  filled?: number;
  /** Readings in a row without it. */
  gone?: number;
}
export interface OwnTrades {
  at: number;
  list: OwnTrade[];
  beside?: number;
}
/** Not read for this long, what is new may have been there for a while (ms). */
const GAP = 6 * 60_000;
/** Readings in a row without a trade before it is gone: the page may not be drawn whole yet. */
const GONE = 3;
const base = (coin: string) => coin.replace(/^.*:/, "").toUpperCase();
const num = (x: string | null | undefined) => (x == null ? null : Number(x));

type Seen = Pick<OwnTrade, "coin" | "long" | "open" | "size" | "entry" | "stop" | "target">;
/** That a trade seen before is this one: a position by its market, an order by its price too, and one filled since by a price no worse than its own. */
function fits(was: OwnTrade, t: Seen): boolean {
  if (was.coin !== t.coin || was.long !== t.long || (was.open && !t.open)) return false;
  if (was.open) return true;
  return t.open ? (t.entry - was.entry) * (t.long ? 1 : -1) <= was.entry * 1e-3 : t.entry === was.entry;
}

/** What is there and not the follower's. A market it has a trade on is left out whole: Ownit does not say whose a position is. */
export function seeOwn(doc: OwnitLive, snap: OwnitSnap, now: number): void {
  const follows = running(doc).filter((t) => t.state !== "new");
  const ours = new Set(follows.map((t) => base(t.coin)));
  const before = !doc.own || now - doc.own.at > GAP;
  const exit = (kind: "stop" | "target", coin: string, long: boolean) => {
    const all = snap.orders.filter((o) => o.kind === kind && o.coin === coin && o.long === long);
    return all.length === 1 ? all[0].price : null;
  };
  const free = <T extends { coin: string; size: number }>(list: T[]) => list.filter((x) => !ours.has(base(x.coin)) && x.size > 0);
  const orders: Seen[] = free(snap.orders).flatMap((o) => (o.kind === "limit" && Number(o.price) > 0 && o.filled < 1 ? [{ coin: o.coin, long: o.long, open: false, size: o.size * (1 - o.filled), entry: Number(o.price), stop: num(o.stop), target: num(o.target) }] : []));
  const positions: Seen[] = free(snap.positions).flatMap((p) => (Number(p.entry) > 0 ? [{ coin: p.coin, long: p.long, open: true, size: p.size, entry: Number(p.entry), stop: num(p.stop ?? exit("stop", p.coin, p.long)), target: num(p.target ?? exit("target", p.coin, p.long)) }] : []));
  const old = (doc.own?.list ?? []).filter((t) => !ours.has(base(t.coin)));
  const list: OwnTrade[] = [];
  // Orders first: a position is one that waited only if that waits no more.
  for (const t of [...orders, ...positions]) {
    const its = old.filter((x) => !list.includes(x) && fits(x, t)).sort((a, b) => Number(b.open) - Number(a.open) || Math.abs(a.entry - t.entry) - Math.abs(b.entry - t.entry))[0];
    if (its) list.push(Object.assign(its, !its.open && t.open ? { filled: now } : {}, t, { whole: Math.max(its.whole, t.size), gone: 0 }));
    else {
      const ref = `ownit:${t.coin}:${t.long ? "long" : "short"}:${now}`;
      // The part that has filled of one still waiting was meant when that was.
      const of = t.open ? list.find((x) => !x.open && fits(x, t)) : undefined;
      list.push({ ref: list.some((x) => x.ref === ref) ? `${ref}.${list.length}` : ref, ...t, whole: t.size, first: of?.first ?? { stop: t.stop, target: t.target }, since: of?.since ?? now, ...(of ? { filled: now } : {}), ...(before || of?.before ? { before: true as const } : {}) });
    }
  }
  // An order that is off beside a position went into it: kept, it would count twice.
  for (const t of old) if (!list.includes(t) && !(!t.open && positions.some((p) => p.coin === t.coin && p.long === t.long)) && (t.gone = (t.gone ?? 0) + 1) < GONE) list.push(t);
  const beside = snap.positions.filter((p) => ours.has(base(p.coin)) && p.size > follows.filter((t) => base(t.coin) === base(p.coin) && t.long === p.long).reduce((x, t) => x + t.size, 0) * 1.01).length;
  doc.own = { at: now, list, ...(beside ? { beside } : {}) };
}

/** Nothing reads Ownit any more: what was there then says nothing of now. */
const over = (doc: OwnitLive, now: number) => !doc.on && !running(doc).length && now - (doc.own?.at ?? 0) > GAP;
/** Positions on the follower's markets that hold more than its trades. */
export const ownitBeside = (doc: OwnitLive, now: number): number => (over(doc, now) ? 0 : doc.own?.beside ?? 0);
/** As the board takes them. */
export const ownitHand = (doc: OwnitLive, now: number): HandTrade[] =>
  (over(doc, now) ? [] : doc.own?.list ?? []).map((t) => ({
    ref: t.ref, account: "ownit" as const, book: "Ownit", open: t.open, symbol: t.coin, side: t.long ? "long" : "short", entry: t.entry, qty: t.size, whole: t.whole, stop: t.first.stop ?? t.stop, target: t.first.target, now: t.stop, moved: { stop: t.stop, target: t.target },
    // There when reading began, it may have been got into at any time until then.
    at: t.before ? 0 : t.since, to: t.open ? t.filled ?? t.since : now, fee: 0,
  }));
