/**
 * Propr's trades on Ownit too. Ownit has no API: an order there is its page's form, filled and pressed by the
 * reader's own browser add-on. So what is kept here is worked out from two readings, Propr's record (never written
 * here) and Ownit's page as the add-on read it, and the answer is one step at a time for the add-on to do.
 * No reading or sending here: server/ownit-follow.ts keeps the record, client/src/lib/ownit-runner.ts passes the steps on.
 */
import { hlPrice, hlSize, hlWire } from "./hl-orders";
import type { OwnTrades } from "./ownit-own";
import { ownQty, type LiveTrade, type ProprLive } from "./propr-live";

export const FOLLOW = {
  /** A step goes out only if it was already wanted this long ago, by an earlier reading of both sides (ms). */
  agree: 8_000,
  /** A delayed response must not start a new window in the browser. */
  validFor: 90_000,
  /** A trade Propr got into this long ago is not joined any more, and an order not filled this long after Propr's was is taken back (ms). */
  late: 10 * 60_000,
  /** A step with no answer after this is taken as one that may or may not have been done (ms). */
  unanswered: 4 * 60_000,
  /** Readings in a row without an order or position before it counts as gone. */
  gone: 3,
  /** Tries of a step still wanted after each before it waits `rest`; between those, `pause` for Ownit to show the last (ms). */
  tries: 3,
  rest: 5 * 60_000,
  pause: 15_000,
  /** Propr's own look at the calls may be this old and new trades are still taken (ms; it keeps the time to five minutes). */
  stale: 12 * 60_000,
  /** A trade that ended here is taken up again if it shows after all, this long (ms). */
  back: 15 * 60_000,
  /** The same for getting out (ms). */
  restOut: 60_000,
  /** Of the account's size, what is left to the nearer of Ownit's loss limits: below this after a new trade's risk none is taken. */
  hold: 0.01,
  /** And below this, three readings in a row, everything of ours comes off and it switches itself off. */
  out: 0.004,
} as const;
/** Dollars at risk for a coach here; anyone else's trades are Propr's size. */
export const OWNIT_RISK: Record<string, number> = { "haven-mayne": 500, "rp-tims": 500 };

/** A price as the page writes it, commas taken out: it may show fewer decimals than were sent, and how many says how near it is. */
export type Shown = string;
/** Ownit's page as the add-on read it. Markets by their name on Hyperliquid where the page gives it, else without the "xyz:". */
export interface OwnitPosition {
  coin: string;
  long: boolean;
  size: number;
  entry: Shown;
  mark: Shown;
  stop: Shown | null;
  target: Shown | null;
}
export interface OwnitOrder {
  coin: string;
  long: boolean;
  /** "limit" waits to get in, "close" is a limit that takes some off. */
  kind: "limit" | "stop" | "target" | "close" | "other";
  size: number;
  /** Share of it filled, 0 to 1. */
  filled: number;
  price: Shown | null;
  stop: Shown | null;
  target: Shown | null;
}
export interface OwnitSnap {
  account: string;
  size: number;
  equity: number;
  /** Dollars left to the nearer loss limit. */
  room: number;
  positions: OwnitPosition[];
  orders: OwnitOrder[];
}

export type OwnitPage = Pick<OwnitSnap, "account" | "positions" | "orders"> & { at: number };
export const pageOf = (snap: OwnitSnap, now: number): OwnitPage => ({ at: now, account: snap.account, positions: snap.positions, orders: snap.orders });

export type StepKind = "place" | "cancel" | "exits" | "reduce" | "close";
export interface OwnitStep {
  id: string;
  key: string;
  do: StepKind;
  symbol: string;
  isLong: boolean;
  entry?: string;
  size?: string;
  sl?: string;
  tp?: string;
  pct?: number;
  /** Decimals the sizes of its market have. */
  dec?: number;
  expiresAt?: number;
}
export interface FollowTrade {
  /** Propr's trade: its call and the moment that order was sent. */
  id: string;
  at: number;
  source: string;
  coin: string;
  long: boolean;
  entry: number;
  stop: number;
  target: number;
  size: number;
  /** Dollars lost at the stop it was sent with: the 1 of its R. */
  risk: number;
  /** "new": not sent yet. "sent": handed to the add-on, not seen on Ownit yet. */
  state: "new" | "sent" | "resting" | "open" | "done";
  /** All it ever got, what it holds, and the price it got in at: all as Ownit lists its position, never assumed. */
  held?: number;
  left?: number;
  cut?: true;
  /** Still working beside a partial position. Release only after a confirmed disappearance. */
  pendingQty?: number;
  pendingStop?: number;
  /** Stop seen on the position or a covering exit, distinct from the intended stop. */
  observedStop?: number;
  fill?: number;
  /** The last of its position as the page wrote it, kept past its end. */
  last?: { entry: Shown; size: number };
  /** Readings in a row, once it is on, without its order, or all of it filled: past `gone` no order there is its own and its position only gets smaller. */
  entered?: number;
  openedAt?: number;
  /** Readings in a row it was missing in. */
  gone?: number;
  /** Readings in a row no stop over all of its position could be told. Said, and nothing new is got into: no reason to sell. */
  bare?: number;
  /** Readings in a row its position had no stop anywhere, and nothing of its order left: closed. */
  naked?: number;
  /** Its order was seen waiting on Ownit, unfilled: what it fills at is then its own price. */
  seen?: true;
  /** Readings in a row with something there that is not its own: one list may only be a moment behind the other. */
  odd?: number;
  /** Readings in a row in which a position lay beside its order while none of that had filled: the owner's, whatever its price. */
  beside?: number;
  /** Its order was taken back by us: once it is off the list the trade is forgotten, and the same call may come again. */
  pulled?: true;
  /** Steps in a row by kind that left it still wanted, and when the next may go. */
  no?: Partial<Record<StepKind, { n: number; next: number }>>;
  /** Propr's own trade ended for a reason that is only Propr's: this one is left to its stop and target. */
  alone?: true;
  /** What the owner was told of it already. */
  told?: string[];
  /** Why it was closed by a step of ours: how Propr's ended, a loss limit, or no stop. */
  out?: string;
  /** What is in the way, or how it ended, and whose doing the end was: a step of ours after Propr's, or Ownit's own stop, target or owner. */
  why?: string;
  endedBy?: "propr" | "ownit";
  doneAt?: number;
}
export interface OwnitLive {
  on: boolean;
  /** When it was switched on (ms). */
  from: number;
  account: string | null;
  size: number;
  /** The browser it was started in: only that one is given steps. */
  runner: string | null;
  halted?: string;
  /** Switched off because a loss limit is near: what is ours comes off too. */
  flat?: true;
  /** Why nothing is done though it is on. */
  note?: string;
  trades: FollowTrade[];
  /** The owner's own trades there, to show (shared/ownit-own.ts). */
  own?: OwnTrades;
  /** Handed out, not answered. */
  step?: OwnitStep & { at: number };
  /** Steps wanted at the last reading, and since when. */
  wanted?: Record<string, number>;
  /** The last reading (ms), and what it said of the account. */
  readAt?: number;
  equity?: number;
  room?: number;
  /** The last reading of the page as it was, the owner's own trades too: only to be shown, no step comes from it. */
  page?: OwnitPage;
  /** Why it could not be read since, as the add-on said it. */
  missed?: { at: number; text: string };
  n: number;
  /** Propr's trades that are on or waiting there and not here, and why. */
  /** Readings in a row with a loss limit near. */
  low?: number;
  /** Words for the owner, sent and emptied by the server. */
  news?: string[];
  /** The reading after which he was told that no more came. */
  quiet?: number;
  skipped?: { id: string; at: number; source: string; coin: string; long: boolean; why: string }[];
}
export const emptyFollow = (): OwnitLive => ({ on: false, from: 0, account: null, size: 0, runner: null, trades: [], n: 0 });
export const running = (d: Pick<OwnitLive, "trades">) => d.trades.filter((t) => t.state !== "done");

const base = (coin: string) => coin.replace(/^.*:/, "").toUpperCase();
/** The add-on finds a market's orders by their short name, so two that share it count as one here. */
export const sameCoin = (a: string, b: string) => base(a) === base(b);
/** The page shows this price: equal to within half of its last digit. */
const shows = (a: Shown | null | undefined, b: number) => a != null && Math.abs(Number(a) - b) <= 0.5 * 10 ** -(a.split(".")[1]?.length ?? 0) + Math.abs(b) * 1e-9;
/** A position's entry is this price: an average, so a little beside it too. */
const entryIs = (a: Shown, b: number) => shows(a, b) || Math.abs(Number(a) - b) <= Math.abs(b) * 1e-3 + 0.5 * 10 ** -(a.split(".")[1]?.length ?? 0);
const near = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= Math.abs(b) * tol;
/** Reasons that are of Propr's account or its rules and say nothing of the trade. */
const PROPR_ONLY = /^(its stop was refused|the challenge ended|loss limit|switched off|the day's loss limit is reached|never reached Propr|refused)/;

const targetOf = (p: LiveTrade): number | null => (p.noTarget ? null : p.mine?.target ?? p.ticket.target);
/** How many decimals the sizes of its market have. */
const decimalsOf = (p: LiveTrade) => p.sz ?? (hlWire(Number(p.ticket.size.toFixed(8))).split(".")[1]?.length ?? 0);

/** The trade as it would be here, or why it cannot be. `size`: of a zone in parts, its first order only. */
export function ownitTicket(p: LiveTrade): { t: Pick<FollowTrade, "entry" | "stop" | "target" | "size" | "risk"> } | { why: string } {
  const k = p.ticket;
  const long = k.side === "long";
  const sz = decimalsOf(p);
  const raw = targetOf(p);
  if (raw == null) return { why: "no target" };
  if (!(k.risk > 0) || !(k.size > 0)) return { why: "no size" };
  const [entry, stop, target] = [k.entry, p.stop, raw].map((x) => hlPrice(x, sz));
  if (!(long ? stop < entry && entry < target : target < entry && entry < stop)) return { why: "its stop is past the entry" };
  const size = hlSize(k.size * ((OWNIT_RISK[p.source] ?? k.risk) / k.risk), sz);
  if (!(size > 0)) return { why: "too small" };
  return { t: { entry, stop, target, size, risk: size * Math.abs(entry - stop) } };
}
/** What of it Propr still has on, 1 for all. */
function shareLeft(p: LiveTrade): number {
  const put = Object.values(p.did ?? {}).reduce((x, d) => x + (d.out ? 0 : d.q), 0);
  const has = ownQty(p);
  return p.state === "open" && has != null && put > 0 ? Math.min(1, has / put) : 1;
}

type Lists = Pick<OwnitSnap, "positions" | "orders">;
const ordersOf = (snap: Lists, coin: string) => snap.orders.filter((o) => sameCoin(o.coin, coin));
const positionsOf = (snap: Lists, coin: string) => snap.positions.filter((o) => sameCoin(o.coin, coin));
export const sameName = (a: string, b: string) => !(a.includes(":") && b.includes(":")) || a.toUpperCase() === b.toUpperCase();
interface Mine {
  order?: OwnitOrder;
  pos?: OwnitPosition;
  /** The owner has something of his own on that market. */
  mixed: boolean;
  /** A position on its side that is more than ours. */
  grown: boolean;
  /** Several limits there could be ours. */
  unclear: boolean;
}
/**
 * What on Ownit is this trade's: its limit by price and size, its position by the price it got in at and by being no
 * more than was sent. Anything else on that market is the owner's own.
 */
export function mineOf(t: FollowTrade, snap: Lists): Mine {
  const orders = ordersOf(snap, t.coin);
  const positions = positionsOf(snap, t.coin);
  const isOrder = (o: OwnitOrder) => t.state !== "new" && !isEntered(t) && o.kind === "limit" && o.long === t.long && sameName(o.coin, t.coin) && shows(o.price, t.entry) && o.size <= t.size * 1.001;
  const its = orders.filter(isOrder);
  // By its size, whether the page lists the whole of it or what is left; one of another size is the owner's.
  const isLeft = (o: OwnitOrder) => o.filled > 0 && Math.abs(o.size - t.size * (1 - o.filled)) <= t.size * 0.01;
  const exact = its.filter((o) => near(o.size, t.size, 1e-3) || isLeft(o));
  const order = exact.length === 1 ? exact[0] : undefined;
  const waiting = order ? t.size * (1 - order.filled) : 0;
  const isPos = (p: OwnitPosition) => {
    if (t.state === "new" || (t.beside ?? 0) >= 2 || p.long !== t.long || !sameName(p.coin, t.coin) || p.size + waiting > t.size * (order ? 1.01 : 1.001)) return false;
    // No more than it was: the price it got in at does not move. Before that, never worse than its limit, and at it once that had waited.
    if (t.fill != null && t.left != null) {
      if (p.size <= t.left * 1.001) return entryIs(p.entry, t.fill);
      // More than it was: only while its own order may still be filling.
      if (isEntered(t)) return false;
    }
    // With no order there and its position not known yet, only the whole of it: anything smaller may be the owner's.
    const whole = near(p.size, t.size, 1e-3);
    if (entryIs(p.entry, t.entry)) return whole || !!order || t.fill != null;
    // At a better price, which its limit gets only at once: the whole, or no more than its order says has filled (above).
    const better = (Number(p.entry) - t.entry) * (t.long ? 1 : -1) < 0;
    return better && (order ? !t.seen && order.filled > 0 : whole);
  };
  const pos = positions.find(isPos);
  const exit = (o: OwnitOrder) => (o.kind === "stop" || o.kind === "target") && o.long === t.long && !!pos && sameName(o.coin, t.coin);
  return {
    order,
    pos,
    mixed: positions.some((p) => p !== pos) || orders.some((o) => o !== order && !exit(o)),
    unclear: !order && its.length > 1,
    grown: !pos && positions.some((p) => p.long === t.long && p.size > (t.left ?? 0) * 1.001),
  };
}
export const isEntered = (t: FollowTrade) => (t.entered ?? 0) >= FOLLOW.gone;
const stopsOf = (t: FollowTrade, snap: OwnitSnap, kind: "stop" | "target") => ordersOf(snap, t.coin).filter((o) => o.kind === kind && o.long === t.long);

/** Once for each trade and matter. */
function tell(doc: OwnitLive, t: FollowTrade, what: string): void {
  if (t.told?.includes(what)) return;
  t.told = [...(t.told ?? []), what];
  (doc.news ??= []).push(`${named(t)}${what}`);
}
const named = (t: FollowTrade) => `${base(t.coin)} ${t.long ? "long" : "short"}: `;
/** The trade a piece of news is about, the latest of that name; none for news of the whole. */
export const newsOf = (doc: OwnitLive, news: string): FollowTrade | undefined => doc.trades.filter((t) => news.startsWith(named(t))).sort((a, b) => b.at - a.at)[0];
const OWN = "your own trade is on that market";

/** Bring what is kept of each trade in line with what Ownit shows. */
function look(doc: OwnitLive, snap: OwnitSnap, now: number): void {
  // Ended here, and there after all: a page not fully drawn was read, or it was slow to show. Exactly as it was last seen,
  // soon after, and not one we closed: anything else is a trade of the owner's own.
  for (const t of doc.trades) {
    if (t.state !== "done" || t.out || now - (t.doneAt ?? 0) > FOLLOW.back || running(doc).some((x) => sameCoin(x.coin, t.coin))) continue;
    const { order, pos, mixed } = mineOf({ ...t, state: "open", left: t.last?.size, entered: t.last ? FOLLOW.gone : 0 }, snap);
    if (mixed) continue;
    if (pos && (t.last ? pos.entry === t.last.entry && near(pos.size, t.last.size) : near(pos.size, t.size, 1e-3))) Object.assign(t, { state: "open", left: pos.size, held: t.held ?? pos.size });
    else if (order && !t.last) t.state = "resting";
    else continue;
    Object.assign(t, { doneAt: undefined, endedBy: undefined, why: undefined, gone: 0 });
  }
  for (const t of running(doc)) {
    if (t.state === "new") continue;
    const { order, pos, grown, unclear } = mineOf(t, snap);
    // The two lists are read a moment apart, so once says nothing.
    if (t.state === "resting" && order) t.beside = order.filled === 0 && positionsOf(snap, t.coin).some((x) => x.long === t.long && x.size > t.size * 0.01) ? (t.beside ?? 0) + 1 : 0;
    if (pos) {
      if (t.state !== "open") Object.assign(t, { state: "open", openedAt: now });
      Object.assign(t, { left: pos.size, fill: Number(pos.entry), held: Math.max(t.held ?? 0, pos.size, t.cut ? Math.min(t.size, (t.held ?? 0) + Math.max(0, pos.size - (t.left ?? 0))) : 0), last: { entry: pos.entry, size: pos.size }, gone: 0 });
      if (!isEntered(t)) t.entered = near(pos.size, t.size) ? FOLLOW.gone : order ? 0 : (t.entered ?? 0) + 1;
      if (order) {
        // The size column sometimes shows the remainder, sometimes the original.
        t.pendingQty = Math.max(t.size * (1 - order.filled), t.size - pos.size,
          near(order.size, t.size, 1e-3) ? 0 : order.size);
        t.pendingStop = Number(order.stop) || undefined;
      } else if (isEntered(t)) {
        t.pendingQty = 0;
        delete t.pendingStop;
      } else {
        t.pendingQty = Math.max(t.pendingQty ?? 0, t.size - pos.size);
      }
      // A bracket on an unfilled limit is not evidence that the filled part has a stop.
      // Several may cover it between them: what it can lose is then to the farthest.
      const stops = stopsOf(t, snap, "stop");
      const priced = stops.filter((o) => Number(o.price) > 0);
      const covered = priced.reduce((n, o) => n + o.size * (1 - o.filled), 0) >= pos.size * 0.99;
      const far = priced.map((o) => Number(o.price)).sort((a, b) => (t.long ? a - b : b - a))[0];
      t.observedStop = Number(pos.stop) > 0 ? Number(pos.stop) : covered ? far : undefined;
      t.bare = t.observedStop ? 0 : (t.bare ?? 0) + 1;
      // Not to be told is no reason to sell. How the page writes a part fill, or a stop in parts, has not been seen yet:
      // only one with no stop anywhere, and nothing of its order left that could bring one, is closed.
      t.naked = !order && pos.stop == null && !stops.length ? (t.naked ?? 0) + 1 : 0;
      if (t.bare === FOLLOW.gone) tell(doc, t, "stop coverage unconfirmed on the filled position");
    } else if (order && t.state !== "open") {
      Object.assign(t, { state: "resting", gone: 0 });
      // Filling already, or a position there the list of orders is behind on: it may have got a better price.
      if (order.filled === 0 && !positionsOf(snap, t.coin).some((x) => x.long === t.long)) t.seen = true;
    } else if ((t.state === "open" && grown) || unclear) {
      // He added to it, or has the same order: not over, and not to be told from his any more.
      Object.assign(t, { gone: 0, naked: 0 });
      if ((t.odd ?? 0) >= FOLLOW.gone) tell(doc, t, "yours is on that market too, so this one is left to you");
    } else {
      t.gone = (t.gone ?? 0) + 1;
      if (t.gone < FOLLOW.gone || order) continue;
      if (t.pulled && t.state === "resting") {
        if (positionsOf(snap, t.coin).some((x) => x.long === t.long)) tell(doc, t, "its order was taken back beside a position there, which is left to you");
        doc.trades = doc.trades.filter((x) => x !== t);
        continue;
      }
      if (t.state === "open") Object.assign(t, { state: "done", doneAt: now, left: 0, endedBy: t.out ? "propr" : "ownit", why: t.out ?? "stop, target or closed on Ownit" });
      else {
        const why = t.state === "sent" ? "never seen on Ownit" : "gone from Ownit";
        Object.assign(t, { state: "done", doneAt: now, why: t.state === "sent" && t.why ? t.why : why });
        tell(doc, t, `its order was ${why}${positionsOf(snap, t.coin).some((x) => x.long === t.long) ? ", and the position there is left to you" : ""}`);
      }
    }
  }
}

export const keyOf = (t: Pick<FollowTrade, "id" | "at">) => `${t.id}@${t.at}`;
/** The same as Propr's trade: relinked when Propr took its order back and sent it again as it was. */
function twin(t: FollowTrade, live: ProprLive): LiveTrade | null {
  const its = live.trades.filter((p) => p.id === t.id);
  const own = its.find((p) => p.at === t.at);
  if (own) return own;
  // Newest first. One that is on here stays the same trade; one still waiting only if nothing of it changed.
  const again = [...its].sort((a, b) => b.at - a.at).find((p) => p.at > t.at && p.state !== "done");
  if (!again) return null;
  const k = ownitTicket(again);
  if (t.state !== "open" && !("t" in k && near(k.t.entry, t.entry) && near(k.t.size, t.size, 1e-3))) return null;
  t.at = again.at;
  return again;
}

/** What is to be done now for one trade that is running here, the most pressing first. `tight`: the loss limit has no room for its order. */
function wants(t: FollowTrade, doc: OwnitLive, live: ProprLive, snap: OwnitSnap, now: number, tight: boolean): Omit<OwnitStep, "id">[] {
  const p = twin(t, live);
  const at = { key: keyOf(t), symbol: t.coin, isLong: t.long };
  const { order, pos, mixed, grown } = mineOf(t, snap);
  const cancel = order ? [{ ...at, do: "cancel" as const, entry: hlWire(t.entry), size: hlWire(order.size) }] : [];
  const out = !!doc.flat;

  // Propr's order is off, or its trade over or closing: so is one still waiting here.
  const over = !p || p.state === "done" || !!p.how;
  const left = p ? shareLeft(p) : 1;
  const tooLate = !!p?.filledAt && now - p.filledAt > FOLLOW.late;
  const was = p && ownitTicket(p);
  const changed = p?.state === "resting" && !!was && !("t" in was && near(was.t.entry, t.entry) && near(was.t.size, t.size, 1e-3));
  t.odd = mixed ? (t.odd ?? 0) + 1 : 0;
  const his = t.odd >= FOLLOW.gone;
  // Beside something of the owner's it would fill into his: taken back too.
  if (t.state === "resting") return t.pulled || his || tight || out || !doc.on || over || left < 0.999 || tooLate || changed || (was && !("t" in was)) ? cancel : mixed ? [] : exits();
  if (t.state !== "open") return [];

  t.why = undefined;
  if (mixed) {
    if (!his) return [];
    t.why = OWN;
    if (pos || grown) tell(doc, t, "yours is on that market too, so this one is left to you");
    return cancel;
  }
  // Closed with some of its order still waiting: that would get in again.
  if (!pos) return cancel;
  const close = (why: string) => {
    t.out = why;
    return [...cancel, { ...at, do: "close" as const, pct: 100 }];
  };
  t.out = undefined;
  if (out) return close(doc.halted ?? "loss limit");
  // Without a stop it does not stay on, as on Propr.
  if ((t.naked ?? 0) >= FOLLOW.gone) return close("it had no stop");
  // Stopped, or short of room: what still waits of it goes first, and what the coach does with the rest is not held up by it.
  const first = tight || !doc.on || left < 0.999 || tooLate ? cancel : [];
  if (p?.how && PROPR_ONLY.test(p.how)) t.alone = true;
  // Missing, its order was taken back there before it filled, and that is no word of the coach's.
  const alone = () => {
    tell(doc, t, "on here and not on Propr, so only its own stop and target close it");
    return cancel;
  };
  if (t.alone || !p) return alone();
  if (p.state === "done") return p.filledAt || p.how === "the coach is out" ? close(p.how ?? "closed on Propr") : alone();
  if (p.state === "resting") return [...first, ...exits()];
  if (p.how) return close(p.how);
  const has = pos.size / (t.held || pos.size);
  // Half off there is half off here, whatever already came off.
  if (left > 0 && has - left > 0.03) return [...first, ...exits(), { ...at, do: "reduce" as const, pct: Math.round((1 - left / has) * 1000) / 10, dec: decimalsOf(p) }];
  return [...first, ...exits()];

  /** Its stop and target moved to where Propr has them. */
  function exits(): Omit<OwnitStep, "id">[] {
    if (!p) return [];
    const sz = decimalsOf(p);
    const stop = hlPrice(p.stop, sz);
    const target = targetOf(p);
    const tp = target == null ? null : hlPrice(target, sz);
    // Every one there is: the position's, those listed as orders, and that of what still waits.
    const of = (kind: "stop" | "target") => [pos?.[kind], ...(pos ? stopsOf(t, snap, kind).map((o) => o.price) : []), order?.[kind]].filter((x): x is Shown => x != null);
    const sl = of("stop").some((x) => !shows(x, stop)) ? hlWire(stop) : undefined;
    const to = tp != null && of("target").some((x) => !shows(x, tp)) ? hlWire(tp) : undefined;
    // What is kept says what stands, once it does.
    if (!sl && of("stop").length && (t.state !== "open" || t.observedStop != null)) t.stop = stop;
    if (!to && tp != null && of("target").length) t.target = tp;
    return sl || to ? [{ ...at, do: "exits", ...(sl ? { sl } : {}), ...(to ? { tp: to } : {}) }] : [];
  }
}

/** Dollars it may still lose. */
const unitRisk = (t: FollowTrade, stop = t.stop) => Math.max(0, (t.entry - stop) * (t.long ? 1 : -1));
export const pendingRisk = (t: FollowTrade) => t.state === "done" ? 0 : t.state === "open"
  ? (t.pendingQty ?? 0) * (t.pendingStop ? unitRisk(t, t.pendingStop) : Math.max(unitRisk(t), t.risk / t.size))
  : t.size * unitRisk(t);
export const heldRisk = (t: FollowTrade) => t.state === "open" ? (t.left ?? t.size) * (t.bare ? Math.max(unitRisk(t), t.risk / t.size) : unitRisk(t, t.observedStop)) : 0;
export const riskNow = (t: FollowTrade) => heldRisk(t) + pendingRisk(t);
/** Orders waiting that the room to the loss limit no longer carries beside what is on, the newest first to go. */
function overRoom(doc: OwnitLive, snap: OwnitSnap): Set<FollowTrade> {
  const all = running(doc);
  const waiting = (t: FollowTrade) => t.state === "resting" || (t.state === "open" && !!t.pendingQty);
  let sum = all.reduce((x, t) => x + (waiting(t) ? heldRisk(t) : riskNow(t)), 0);
  return new Set(all.filter(waiting).sort((a, b) => a.at - b.at).filter((t) => {
    if (snap.room - sum - pendingRisk(t) < FOLLOW.out * snap.size) return true;
    sum += pendingRisk(t);
    return false;
  }));
}

/** Trades of Propr's not here yet, as they would be sent; of the others, why not. */
function take(doc: OwnitLive, live: ProprLive, snap: OwnitSnap, now: number): void {
  const wanted = live.trades.filter((p) => p.state !== "done" && !p.how && !p.sends.some((s) => s.refused)).sort((a, b) => a.at - b.at);
  // Not sent yet: looked at anew, but for how often it was refused.
  const tried = new Map(doc.trades.flatMap((t) => (t.state === "new" && t.no ? [[keyOf(t), t.no] as const] : [])));
  doc.trades = doc.trades.filter((t) => t.state !== "new");
  doc.skipped = [];
  for (const p of wanted) {
    // One of its call is on, or was: it is not entered a second time.
    if (doc.trades.some((t) => t.id === p.id)) continue;
    const no = (why: string) => doc.skipped!.push({ id: p.id, at: p.at, source: p.source, coin: p.ticket.coin, long: p.ticket.side === "long", why });
    if (!doc.on) continue;
    // One left to the owner is not waited for.
    if (running(doc).some((x) => x.state === "open" && x.bare && (x.odd ?? 0) < FOLLOW.gone && (x.gone ?? 0) < FOLLOW.gone)) {
      no("stop coverage unconfirmed");
      continue;
    }
    if (now - (live.lookedAt ?? 0) > FOLLOW.stale) {
      no("Propr's side is not running");
      continue;
    }
    if (p.state === "open" && ((p.filledAt ?? 0) < doc.from || now - p.filledAt! >= FOLLOW.late || shareLeft(p) < 0.999)) {
      no("on before this could join");
      continue;
    }
    // Propr has only just been asked, or some of a zone filled already.
    if (p.state === "resting" && (now - p.at <= 15_000 || (p.rungs && p.added))) continue;
    const k = ownitTicket(p);
    if (!("t" in k)) {
      no(k.why);
      continue;
    }
    // Nothing on Ownit says whose a position is, so a market holds one trade.
    if (running(doc).some((t) => sameCoin(t.coin, p.ticket.coin))) {
      no("another coach trade is on that market");
      continue;
    }
    const t: FollowTrade = { id: p.id, at: p.at, source: p.source, coin: p.ticket.coin, long: p.ticket.side === "long", ...k.t, state: "new", ...(tried.has(keyOf(p)) ? { no: tried.get(keyOf(p)) } : {}) };
    if (mineOf(t, snap).mixed) {
      no(OWN);
      continue;
    }
    // All of them, on and waiting, may go to their stops the same day.
    if (snap.room - running(doc).reduce((x, y) => x + riskNow(y), 0) - t.risk < FOLLOW.hold * snap.size) {
      no("too near the loss limit");
      continue;
    }
    doc.trades = [t, ...doc.trades];
  }
}

/**
 * One reading of both sides: what is kept is brought in line, and the one step to do now is given, already marked as
 * handed out. Null when nothing is to be done, or one is still out.
 */
export function followNext(doc: OwnitLive, live: ProprLive, snap: OwnitSnap, now: number): OwnitStep | null {
  if (doc.account !== snap.account) {
    doc.note = "Ownit shows another account";
    return null;
  }
  Object.assign(doc, { readAt: now, equity: snap.equity, room: snap.room, page: pageOf(snap, now), note: undefined });
  if (doc.step) {
    if (now - doc.step.at < FOLLOW.unanswered) return null;
    followResult(doc, doc.step.id, { ok: false, text: "No answer from the add-on." }, now);
  }
  look(doc, snap, now);
  doc.low = snap.room < FOLLOW.out * snap.size ? (doc.low ?? 0) + 1 : 0;
  if ((doc.on || running(doc).length) && !doc.flat && doc.low >= FOLLOW.gone) Object.assign(doc, { on: false, flat: true, halted: "Ownit's loss limit is near" });
  take(doc, live, snap, now);

  const list: Omit<OwnitStep, "id">[] = [];
  const tight = overRoom(doc, snap);
  const free = (t: FollowTrade, what: StepKind) => now >= (t.no?.[what]?.next ?? 0);
  for (const t of running(doc).sort((a, b) => a.at - b.at)) {
    if (t.state === "new") {
      if (free(t, "place")) list.push({ key: keyOf(t), do: "place", symbol: t.coin, isLong: t.long, entry: hlWire(t.entry), size: hlWire(t.size), sl: hlWire(t.stop), tp: hlWire(t.target) });
    } else {
      // One at a time for each trade: the next is worked out from the reading after it.
      const its = wants(t, doc, live, snap, now, tight.has(t));
      // Done, and seen to be: its next one starts over.
      for (const k of Object.keys(t.no ?? {}) as StepKind[]) if (!its.some((s) => s.do === k)) delete t.no![k];
      const first = its.find((s) => free(t, s.do));
      if (first) list.push(first);
    }
  }
  // Getting out goes before getting in.
  const rank: Record<StepKind, number> = { close: 0, cancel: 1, reduce: 2, exits: 3, place: 4 };
  list.sort((a, b) => rank[a.do] - rank[b.do]);
  const before = doc.wanted ?? {};
  const sig = (s: Omit<OwnitStep, "id">) => JSON.stringify([s.key, s.do, s.entry, s.size, s.sl, s.tp, s.do === "reduce" ? Math.round(s.pct ?? 0) : null]);
  doc.wanted = Object.fromEntries(list.map((s) => [sig(s), before[sig(s)] ?? now]));
  const ready = list.find((s) => now - doc.wanted![sig(s)] >= FOLLOW.agree);
  let kept = 0;
  doc.trades = doc.trades.filter((t) => t.state !== "done" || ++kept <= 100);
  if (!ready) return null;
  const step: OwnitStep = { ...ready, expiresAt: now + FOLLOW.validFor, id: `${now}-${++doc.n}` };
  doc.step = { ...step, at: now };
  if (step.do === "reduce") doc.trades.find((x) => keyOf(x) === step.key)!.cut = true;
  if (step.do === "place") Object.assign(doc.trades.find((x) => keyOf(x) === step.key)!, { state: "sent", gone: 0 });
  return step;
}

export interface StepAnswer {
  ok: boolean;
  text: string;
  /** Said by the add-on itself: false where Ownit's button was surely not pressed. */
  pressed?: boolean;
  submitted?: boolean;
  none?: boolean;
}
const SUBMIT_OFF = "the add-on's \"Submit automatically\" is off";
/** What the add-on said of a step. Only the next reading of Ownit says what is there; this says whether it may go again. */
export function followResult(doc: OwnitLive, id: string, r: StepAnswer, now: number): void {
  const step = doc.step;
  if (!step || step.id !== id) return;
  doc.step = undefined;
  doc.wanted = Object.fromEntries(Object.entries(doc.wanted ?? {}).filter(([k]) => JSON.parse(k)[0] !== step.key));
  const t = doc.trades.find((x) => keyOf(x) === step.key);
  if (!t) return;
  // Also after an ok: only a reading in which it is no longer wanted ends the count.
  const n = (t.no?.[step.do]?.n ?? 0) + 1;
  const getOut = step.do === "close" || step.do === "cancel";
  const wait = n < FOLLOW.tries ? (r.pressed === false ? 0 : FOLLOW.pause) : !getOut ? FOLLOW.rest : r.pressed === false ? FOLLOW.pause : FOLLOW.restOut;
  t.no = { ...t.no, [step.do]: { n, next: now + wait } };
  if (r.ok && r.submitted === false) {
    // Filled in and not pressed: the add-on does not submit by itself.
    Object.assign(doc, { on: false, halted: SUBMIT_OFF });
    if (step.do === "place") Object.assign(t, { state: "done", doneAt: now, why: SUBMIT_OFF });
    return;
  }
  if (r.ok && !r.none) {
    if (step.do === "cancel" && t.state === "resting") t.pulled = true;
    return;
  }
  t.why = r.text.slice(0, 200);
  if (step.do !== "place") {
    if (n === FOLLOW.tries) tell(doc, t, `${{ cancel: "its order could not be cancelled", exits: "its stop could not be moved", reduce: "no part could be taken off", close: "it could not be closed", place: "" }[step.do]}. Look at Ownit. ${t.why}`);
    return;
  }
  if (r.pressed === false) {
    if (/not listed/.test(r.text) || n >= FOLLOW.tries) Object.assign(t, { state: "done", doneAt: now });
    else t.state = "new";
  }
  // Pressed, or not known: it stays "sent" until Ownit shows it, and is never sent a second time.
}

/** Told once when readings stop while something is on or waiting: nothing here follows the coach then. */
export function followQuiet(doc: OwnitLive, now: number, after = 6 * 60_000): boolean {
  const on = running(doc).filter((t) => t.state !== "new").length;
  if (!on || !doc.readAt || now - doc.readAt < after || doc.quiet === doc.readAt) return false;
  doc.quiet = doc.readAt;
  (doc.news ??= []).push(`not read since ${new Date(doc.readAt).toISOString().slice(11, 16)} UTC, ${on} on or waiting there. Open Edgeline and Ownit in the browser it was started in.`);
  return true;
}
