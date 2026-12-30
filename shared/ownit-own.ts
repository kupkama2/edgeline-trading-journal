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
  /** The stop and target it was got into with: as an order, those it has now. */
  first: { stop: number | null; target: number | null };
  /** When it was first seen (ms), and whether it was there already when reading began: Ownit gives no times. */
  since: number;
  before?: true;
  /** When an order of his was first seen filled (ms). */
  filled?: number;
  /** Readings in a row without it. */
  gone?: number;
  /** The market's price when it was last seen on, and when (ms). */
  mark?: number;
  seen?: number;
  /** Dollars made by what came off while it was on, at the price it was seen gone at. Null: not known. */
  made?: number | null;
  /** When it was first not there any more (ms). */
  left?: number;
}
/** One that is over. Ownit tells neither when nor at what price: both are by the readings around it. */
export interface OwnClosed extends OwnTrade {
  closed: number;
  /** Dollars. Null: no reading was near enough to its end. */
  pnl: number | null;
}
export interface OwnTrades {
  at: number;
  /** The account they are on. */
  account?: string;
  list: OwnTrade[];
  /** Positions that ended, the last first. */
  closed?: OwnClosed[];
  beside?: number;
}
/** Not read for this long, what is new may have been there for a while (ms). */
const GAP = 6 * 60_000;
/** Readings in a row without a trade before it is gone: the page may not be drawn whole yet. */
const GONE = 3;
/** So many that ended are kept. */
const KEPT = 100;
/** One that ended and is there again as it was within this was only not drawn (ms). */
const BACK = 15 * 60_000;
const base = (coin: string) => coin.replace(/^.*:/, "").toUpperCase();
const num = (x: string | null | undefined) => (x == null ? null : Number(x));

/** Ownit's two lists may not both name the exchange a market is on. */
const sameCoin = (a: string, b: string) => (a.includes(":") && b.includes(":") ? a.toUpperCase() === b.toUpperCase() : base(a) === base(b));
type Seen = Pick<OwnTrade, "coin" | "long" | "open" | "size" | "entry" | "stop" | "target" | "mark">;
const sameWay = (a: Pick<Seen, "coin" | "long">, b: Pick<Seen, "coin" | "long">) => a.long === b.long && sameCoin(a.coin, b.coin);
const atPrice = (a: number, b: number) => Math.abs(a - b) <= b * 1e-3;
/** A position at a price no worse than an order's may be what has filled of it. */
const filledFrom = (order: Seen, t: Seen) => !order.open && t.open && sameWay(order, t) && (t.entry - order.entry) * (t.long ? 1 : -1) <= order.entry * 1e-3;

/** A share that came off, or the end of it, by the price at the last reading before: null when that is too long ago. */
const madeOn = (t: OwnTrade, size: number, now: number): number | null =>
  t.mark == null || t.made === null || now - (t.seen ?? 0) > GAP ? null : (t.made ?? 0) + (t.mark - t.entry) * size * (t.long ? 1 : -1);

/**
 * What is there and not the follower's, each known again from the reading before. A market the follower has a trade on
 * is left out whole: Ownit does not say whose a position is. What has filled of an order and what still waits have one name.
 */
export function seeOwn(doc: OwnitLive, snap: OwnitSnap, now: number): void {
  const follows = running(doc).filter((t) => t.state !== "new");
  const ours = new Set(follows.map((t) => base(t.coin)));
  let closed = doc.own?.closed ?? [];
  // Another account's are none of these. What has ended there is still his.
  if (doc.own && (doc.own.account ?? snap.account) !== snap.account) doc.own = undefined;
  const before = !doc.own || now - doc.own.at > GAP;
  const exit = (kind: "stop" | "target", p: Pick<Seen, "coin" | "long">) => {
    const all = snap.orders.filter((o) => o.kind === kind && sameWay(o, p));
    return all.length === 1 ? all[0].price : null;
  };
  const free = <T extends { coin: string; size: number }>(list: T[]) => list.filter((x) => !ours.has(base(x.coin)) && x.size > 0);
  const begun = new Set<Seen>();
  const orders = free(snap.orders).flatMap((o) => {
    if (o.kind !== "limit" || !(Number(o.price) > 0) || !(o.filled < 1)) return [];
    const t: Seen = { coin: o.coin, long: o.long, open: false, size: o.size * (1 - o.filled), entry: Number(o.price), stop: num(o.stop), target: num(o.target) };
    if (o.filled > 0) begun.add(t);
    return [t];
  });
  const positions: Seen[] = free(snap.positions).flatMap((p) => (Number(p.entry) > 0 ? [{ coin: p.coin, long: p.long, open: true, size: p.size, entry: Number(p.entry), mark: Number(p.mark) || undefined, stop: num(p.stop ?? exit("stop", p)), target: num(p.target ?? exit("target", p)) }] : []));
  const old = (doc.own?.list ?? []).filter((t) => !ours.has(base(t.coin)));
  const list: OwnTrade[] = [];
  /** Orders that the page shows filled in part, or that are smaller than they were. */
  const part = new Set<OwnTrade>();
  /** Positions new or larger than at the last reading, and by how much: an order may have gone into them. */
  const grown: { t: Seen; by: number }[] = [];
  const keep = (was: OwnTrade, t: Seen) => {
    if (was.open && t.size < was.size * 0.999) was.made = madeOn(was, was.size - t.size, now);
    list.push(Object.assign(was, t, t.open ? { seen: now, left: undefined } : {}, { whole: Math.max(was.whole, t.size), gone: 0 }, t.open ? {} : { first: { stop: t.stop, target: t.target } }));
  };
  const known = (t: Seen, is: (was: OwnTrade) => boolean) => old.filter((x) => !list.includes(x) && sameWay(x, t) && is(x)).sort((a, b) => Math.abs(a.entry - t.entry) - Math.abs(b.entry - t.entry))[0];
  const named = (t: Seen) => {
    const ref = `ownit:${t.coin}:${t.long ? "long" : "short"}:${now}`;
    return [...old, ...list].some((x) => x.ref === ref) ? `${ref}.${list.length}` : ref;
  };
  const add = (t: Seen, of?: OwnTrade) => {
    list.push({ ref: of?.ref ?? named(t), ...t, whole: t.size, ...(t.open ? { seen: now } : {}), first: of?.first ?? { stop: t.stop, target: t.target }, since: of?.since ?? now, ...(of ? { filled: now } : {}), ...(before || of?.before ? { before: true as const } : {}) });
  };
  const moved = orders.filter((t) => {
    const was = known(t, (x) => !x.open && x.entry === t.entry);
    if (was && (begun.has(t) || t.size < was.size * 0.999)) part.add(was);
    if (was) keep(was, t);
    return !was;
  });
  for (const t of moved) {
    // One of the same size where another was a moment ago: its price was moved.
    const was = before ? undefined : known(t, (x) => !x.open && Math.abs(x.size - t.size) <= t.size * 1e-3);
    if (was) keep(was, t);
    else add(t);
    if (begun.has(t)) part.add(list[list.length - 1]);
  }
  for (const t of positions) {
    // Got into with a stop that was past its entry: those were another trade's.
    const past = (stop: number | null) => stop != null && (t.entry - stop) * (t.long ? 1 : -1) <= 0;
    const alone = positions.filter((p) => sameWay(p, t)).length === 1;
    for (const x of old) if (alone && x.open && sameWay(x, t) && past(x.first.stop) && t.stop != null && !past(t.stop)) {
      x.first = { stop: t.stop, target: t.target };
      if (old.some((y) => y !== x && y.ref === x.ref)) Object.assign(x, { ref: named(t), filled: undefined });
    }
    // At another price it is the same one only if it was added to: seen at the last reading, or with the exits it had.
    const added = (x: OwnTrade) => t.size > x.size * 1.001 && ((!before && !x.gone) || (t.stop != null && t.stop === x.stop && t.target === x.target));
    const was = known(t, (x) => x.open && (atPrice(t.entry, x.entry) || added(x)));
    if (!was || t.size > was.size) grown.push({ t, by: t.size - (was?.size ?? 0) });
    if (was) {
      keep(was, t);
      continue;
    }
    const order = known(t, (x) => filledFrom(x, t));
    const from = list.find((x) => part.has(x) && filledFrom(x, t));
    // Shown again as it was, unless an order at that price went into it: that is a new trade.
    const into = order ?? from;
    const back = into && atPrice(t.entry, into.entry) ? undefined : closed.find((x) => sameWay(x, t) && x.entry === t.entry && Math.abs(x.size - t.size) <= t.size * 1e-6 && now - x.closed < BACK);
    if (back) {
      const { closed: _closed, pnl: _pnl, ...was } = back;
      closed = closed.filter((x) => x !== back);
      grown.pop();
      keep({ ...was, ref: named(t) }, t);
      continue;
    }
    if (order) {
      grown[grown.length - 1].by -= order.size;
      keep(Object.assign(order, { filled: now }), t);
      continue;
    }
    add(t, from);
  }
  // Beside its filled part, an order is only for what is left.
  for (const t of list) if (!t.open && list.some((x) => x.open && x.ref === t.ref)) t.whole = t.size;
  // Another position has its place, or as an order it went into one that grew: kept, it would count twice.
  const into = (t: OwnTrade) => {
    const p = grown.find((x) => sameWay(x.t, t) && t.size <= x.by * 1.01);
    if (p) p.by -= t.size;
    return !!p;
  };
  // The nearest to be reached first.
  const over = (t: OwnTrade) => (closed = [{ ...t, closed: t.left!, pnl: madeOn(t, t.size, t.left!) }, ...closed].slice(0, KEPT));
  for (const t of old.filter((x) => !list.includes(x)).sort((a, b) => (b.entry - a.entry) * (a.long ? 1 : -1))) {
    if (t.open ? positions.some((p) => sameWay(p, t)) : into(t)) {
      // It was gone before the other came: that is another trade. A larger one may be this, added to.
      if (t.open && t.left && positions.every((p) => !sameWay(p, t) || p.size <= t.size)) over(t);
      continue;
    }
    if (t.open) t.left ??= now;
    if ((t.gone = (t.gone ?? 0) + 1) < GONE) list.push(t);
    else if (t.open) over(t);
  }
  const beside = snap.positions.filter((p) => ours.has(base(p.coin)) && p.size > follows.filter((t) => sameWay(t, p)).reduce((x, t) => x + t.size, 0) * 1.01).length;
  doc.own = { at: now, account: snap.account, list, ...(closed.length ? { closed } : {}), ...(beside ? { beside } : {}) };
}

/** Not read for this long, what was there says nothing of now. Before that the page says when it was read (ms). */
const OLD = 12 * 3600_000;
const over = (doc: OwnitLive, now: number) => now - (doc.own?.at ?? 0) > OLD;
/** Positions on the follower's markets that hold more than its trades. */
export const ownitBeside = (doc: OwnitLive, now: number): number => (over(doc, now) ? 0 : doc.own?.beside ?? 0);
/** As the board takes them. */
export const ownitHand = (doc: OwnitLive, now: number): HandTrade[] =>
  (over(doc, now) ? [] : doc.own?.list ?? []).map((t) => ({
    ref: t.ref, account: "ownit" as const, book: "Ownit", open: t.open, symbol: t.coin, side: t.long ? "long" : "short", entry: t.entry, qty: t.size, whole: t.whole, stop: t.first.stop ?? t.stop, target: t.first.target, now: t.stop, moved: { stop: t.stop, target: t.target },
    // There when reading began, it may have been got into at any time until then.
    at: t.before ? 0 : t.since, to: t.open ? t.filled ?? t.since : now, fee: 0,
  }));
