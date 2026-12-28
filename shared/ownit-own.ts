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
  /** Readings in a row without it. */
  gone?: number;
}
export interface OwnTrades {
  at: number;
  list: OwnTrade[];
}
/** Not read for this long, what is new may have been there for a while (ms). */
const GAP = 6 * 60_000;
/** Readings in a row without a trade before it is gone: the page may not be drawn whole yet. */
const GONE = 3;
const base = (coin: string) => coin.replace(/^.*:/, "").toUpperCase();
const num = (x: string | null | undefined) => (x == null ? null : Number(x));

/** What is there and not the follower's. A market it has a trade on is left out whole: Ownit does not say whose a position is. */
export function seeOwn(doc: OwnitLive, snap: OwnitSnap, now: number): void {
  const ours = new Set(running(doc).filter((t) => t.state !== "new").map((t) => base(t.coin)));
  const was = doc.own;
  const before = !was || now - was.at > GAP;
  const exit = (kind: "stop" | "target", coin: string, long: boolean) => {
    const all = snap.orders.filter((o) => o.kind === kind && o.coin === coin && o.long === long);
    return all.length === 1 ? all[0].price : null;
  };
  const seen = [
    ...snap.positions.map((p) => ({ ref: `ownit:${p.coin}:${p.long ? "long" : "short"}`, coin: p.coin, long: p.long, open: true, size: p.size, entry: Number(p.entry), stop: num(p.stop ?? exit("stop", p.coin, p.long)), target: num(p.target ?? exit("target", p.coin, p.long)) })),
    ...snap.orders.filter((o) => o.kind === "limit" && o.price != null).map((o) => ({ ref: `ownit:${o.coin}:${o.long ? "long" : "short"}:${o.price}`, coin: o.coin, long: o.long, open: false, size: o.size * (1 - o.filled), entry: Number(o.price), stop: num(o.stop), target: num(o.target) })),
  ].filter((t) => !ours.has(base(t.coin)) && t.size > 0 && t.entry > 0);
  const old = (was?.list ?? []).filter((t) => !ours.has(base(t.coin)));
  const list: OwnTrade[] = [];
  for (const { ref, ...t } of seen) {
    // The same market and way again after it was gone is another trade: its name has the time it was first seen.
    const is = old.find((x) => x.ref.startsWith(`${ref}@`) && !list.includes(x));
    if (is) list.push(Object.assign(is, t, { whole: Math.max(is.whole, t.size), gone: 0 }));
    else list.push({ ref: `${ref}@${now}${list.some((x) => x.ref === `${ref}@${now}`) ? `.${list.length}` : ""}`, ...t, whole: t.size, first: { stop: t.stop, target: t.target }, since: now, ...(before ? { before } : {}) });
  }
  for (const t of old) if (!list.includes(t) && (t.gone = (t.gone ?? 0) + 1) < GONE) list.push(t);
  doc.own = { at: now, list };
}

/** As the board takes them. One without a stop is a trade of no known risk, as in the journal. */
export const ownitHand = (doc: OwnitLive, now: number): HandTrade[] =>
  (doc.own?.list ?? []).flatMap((t) => {
    const stop = t.first.stop ?? t.stop;
    if (stop == null) return [];
    return [{ ref: t.ref, account: "ownit" as const, book: "Ownit", open: t.open, symbol: t.coin, side: t.long ? "long" : "short", entry: t.entry, qty: t.size, whole: t.whole, stop, target: t.first.target, now: t.stop, moved: { stop: t.stop, target: t.target },
      // There when reading began, it may have been got into at any time until then.
      at: t.before ? 0 : t.since, to: t.open ? t.since : now, fee: 0 }];
  });
