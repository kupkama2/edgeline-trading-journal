/**
 * Propr's trades on Ownit too. Ownit has no API: an order there is its page's form, filled and pressed by the
 * reader's own browser add-on. So what is kept here is worked out from two readings, Propr's record (never written
 * here) and Ownit's page as the add-on read it, and the answer is one step at a time for the add-on to do.
 * No reading or sending here: server/ownit-follow.ts keeps the record, client/src/lib/ownit-runner.ts passes the steps on.
 */
import { hlPrice, hlSize, hlWire } from "./hl-orders";
import { ownQty, type LiveTrade, type ProprLive } from "./propr-live";

export const FOLLOW = {
  /** A step goes out only if it was already wanted this long ago, by an earlier reading of both sides (ms). */
  agree: 8_000,
  /** A trade Propr got into this long ago is not joined any more, and an order not filled this long after Propr's was is taken back (ms). */
  late: 10 * 60_000,
  /** A step with no answer after this is taken as one that may or may not have been done (ms). */
  unanswered: 4 * 60_000,
  /** Readings in a row without an order or position before it counts as gone. */
  gone: 3,
  /** Refusals before a step waits `rest` between tries. */
  tries: 3,
  rest: 5 * 60_000,
  /** Of the account's size, what is left to the nearer of Ownit's loss limits: below this after a new trade's risk none is taken. */
  hold: 0.01,
  /** And below this everything of ours comes off and it switches itself off. */
  out: 0.004,
} as const;
/** Dollars at risk for a coach here; anyone else's trades are Propr's size. */
export const OWNIT_RISK: Record<string, number> = { "haven-mayne": 500, "rp-tims": 500 };

/** Ownit's page as the add-on read it. Markets by their name on Hyperliquid where the page gives it, else without the "xyz:". */
export interface OwnitPosition {
  coin: string;
  long: boolean;
  size: number;
  entry: number;
  mark: number;
  stop: number | null;
  target: number | null;
}
export interface OwnitOrder {
  coin: string;
  long: boolean;
  /** "limit" waits to get in, "close" is a limit that takes some off. */
  kind: "limit" | "stop" | "target" | "close" | "other";
  size: number;
  price: number | null;
  stop: number | null;
  target: number | null;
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
  /** Most it held, what it holds, and the price it got in at: all as Ownit lists its position, never assumed. */
  held?: number;
  left?: number;
  fill?: number;
  openedAt?: number;
  /** Readings in a row it was missing in. */
  gone?: number;
  /** Readings in a row its position had no stop. */
  bare?: number;
  /** Its order was taken back by us: once it is off the list the trade is forgotten, and the same call may come again. */
  pulled?: true;
  /** Refusals in a row by kind of step, and when the next may go. */
  no?: Partial<Record<StepKind, { n: number; next: number }>>;
  /** Propr's own trade ended for a reason that is only Propr's: this one is left to its stop and target. */
  alone?: true;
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
  /** Handed out, not answered. */
  step?: OwnitStep & { at: number };
  /** Steps wanted at the last reading, and since when. */
  wanted?: Record<string, number>;
  /** The last reading (ms), and what it said of the account. */
  readAt?: number;
  equity?: number;
  room?: number;
  n: number;
  /** Propr's trades that are on or waiting there and not here, and why. */
  skipped?: { id: string; at: number; source: string; coin: string; long: boolean; why: string }[];
}
export const emptyFollow = (): OwnitLive => ({ on: false, from: 0, account: null, size: 0, runner: null, trades: [], n: 0 });
export const running = (d: OwnitLive) => d.trades.filter((t) => t.state !== "done");

const base = (coin: string) => coin.replace(/^.*:/, "").toUpperCase();
/** One market: by its full name where both have it, for two venues may list the same letters. */
const sameCoin = (a: string, b: string) => (a.includes(":") && b.includes(":") ? a.toUpperCase() === b.toUpperCase() : base(a) === base(b));
const near = (a: number | null | undefined, b: number, tol = 2e-4) => a != null && Math.abs(a - b) <= Math.abs(b) * tol;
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

const ordersOf = (snap: OwnitSnap, coin: string) => snap.orders.filter((o) => sameCoin(o.coin, coin));
const positionsOf = (snap: OwnitSnap, coin: string) => snap.positions.filter((o) => sameCoin(o.coin, coin));
const isOurs = (o: OwnitOrder, t: FollowTrade) => o.kind === "limit" && o.long === t.long && near(o.price, t.entry) && o.size <= t.size * 1.001;
/** The owner has something of his own on that market. Nothing there is told apart on Ownit, so it is then left alone. */
function mixed(t: FollowTrade, snap: OwnitSnap): boolean {
  const pos = positionsOf(snap, t.coin);
  const orders = ordersOf(snap, t.coin);
  if (t.state === "new") return pos.length + orders.length > 0;
  const mine = orders.filter((o) => isOurs(o, t));
  const exits = (o: OwnitOrder) => (o.kind === "stop" || o.kind === "target") && o.long === t.long && pos.length > 0;
  return pos.some((p) => p.long !== t.long || p.size > t.size * 1.001) || mine.length > 1 || orders.some((o) => !isOurs(o, t) && !exits(o));
}

/** Bring what is kept of each trade in line with what Ownit shows. */
function look(doc: OwnitLive, snap: OwnitSnap, now: number): void {
  for (const t of running(doc)) {
    if (t.state === "new" || doc.step?.key === keyOf(t)) continue;
    const pos = positionsOf(snap, t.coin).find((p) => p.long === t.long);
    const order = ordersOf(snap, t.coin).find((o) => isOurs(o, t));
    if (pos) {
      if (t.state !== "open") Object.assign(t, { state: "open", openedAt: now });
      t.left = Math.min(pos.size, t.size);
      t.fill = pos.entry;
      t.held = Math.max(t.held ?? 0, Math.min(pos.size, t.size));
      const stop = pos.stop ?? ordersOf(snap, t.coin).find((o) => o.kind === "stop" && o.long === t.long)?.price ?? null;
      t.bare = stop == null ? (t.bare ?? 0) + 1 : 0;
      t.gone = 0;
    } else if (order && t.state !== "open") {
      t.state = "resting";
      t.gone = 0;
    } else {
      t.gone = (t.gone ?? 0) + 1;
      if (t.pulled && !order && t.state === "resting") {
        doc.trades = doc.trades.filter((x) => x !== t);
        continue;
      }
      if (t.gone < FOLLOW.gone || order) continue;
      Object.assign(t, { state: "done", doneAt: now, ...(t.state === "open" ? { left: 0, endedBy: t.out ? "propr" : "ownit" } : {}), why: t.state === "open" ? t.out ?? "stop, target or closed on Ownit" : t.state === "sent" ? "never seen on Ownit" : "gone from Ownit" });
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

/** What is to be done now for one trade that is running here, the most pressing first. */
function wants(t: FollowTrade, doc: OwnitLive, live: ProprLive, snap: OwnitSnap, now: number): Omit<OwnitStep, "id">[] {
  const at = { key: keyOf(t), symbol: t.coin, isLong: t.long };
  const p = twin(t, live);
  at.key = keyOf(t);
  const order = ordersOf(snap, t.coin).find((o) => isOurs(o, t));
  const pos = positionsOf(snap, t.coin).find((x) => x.long === t.long);
  const cancel = order ? [{ ...at, do: "cancel" as const, entry: hlWire(t.entry), size: hlWire(order.size) }] : [];
  const out = !!doc.flat;

  // Propr's order is off, or its trade over or closing: so is one still waiting here.
  const over = !p || p.state === "done" || !!p.how;
  const left = p ? shareLeft(p) : 1;
  const tooLate = !!p?.filledAt && now - p.filledAt > FOLLOW.late;
  const was = p && ownitTicket(p);
  const changed = p?.state === "resting" && !!was && !("t" in was && near(was.t.entry, t.entry) && near(was.t.size, t.size, 1e-3));
  if (t.state === "resting") return out || !doc.on || over || left < 0.999 || tooLate || changed || (was && !("t" in was)) ? cancel : exits();
  if (t.state !== "open") return [];
  // Closed with some of its order still waiting: that would get in again.
  if (!pos) return cancel;

  t.why = undefined;
  if (mixed(t, snap)) {
    t.why = "your own is on that market too";
    return [];
  }
  const close = (why: string) => {
    t.out = why;
    return [...cancel, { ...at, do: "close" as const, pct: 100 }];
  };
  t.out = undefined;
  if (out) return close(doc.halted ?? "loss limit");
  // Without a stop it does not stay on, as on Propr.
  if ((t.bare ?? 0) >= FOLLOW.gone) return close("it had no stop");
  if (p?.how && PROPR_ONLY.test(p.how)) t.alone = true;
  // Missing, its order was taken back there before it filled, and that is no word of the coach's.
  if (t.alone || !p) return cancel;
  if (p.state === "done") {
    if (p.filledAt || p.how === "the coach is out") return close(p.how ?? "closed on Propr");
    return cancel;
  }
  if (p.state === "resting") return exits();
  if (p.how) return close(p.how);
  if (left < 0.999 && cancel.length) return cancel;
  const has = pos.size / (t.held || pos.size);
  // Half off there is half off here, whatever already came off.
  if (left > 0 && has - left > 0.03) return [...exits(), { ...at, do: "reduce" as const, pct: Math.round((1 - left / has) * 1000) / 10 }];
  if (tooLate && cancel.length) return cancel;
  return exits();

  /** Its stop and target moved to where Propr has them. */
  function exits(): Omit<OwnitStep, "id">[] {
    if (!p) return [];
    const sz = decimalsOf(p);
    const stop = hlPrice(p.stop, sz);
    const target = targetOf(p);
    const tp = target == null ? null : hlPrice(target, sz);
    const has = pos
      ? { stop: pos.stop ?? ordersOf(snap, t.coin).find((o) => o.kind === "stop")?.price ?? null, target: pos.target ?? ordersOf(snap, t.coin).find((o) => o.kind === "target")?.price ?? null }
      : { stop: order?.stop ?? null, target: order?.target ?? null };
    const sl = has.stop != null && !near(has.stop, stop) ? hlWire(stop) : undefined;
    const to = tp != null && has.target != null && !near(has.target, tp) ? hlWire(tp) : undefined;
    // What is kept says what stands, once it does.
    if (!sl) t.stop = stop;
    if (!to && tp != null) t.target = tp;
    return sl || to ? [{ ...at, do: "exits", ...(sl ? { sl } : {}), ...(to ? { tp: to } : {}) }] : [];
  }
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
    if (mixed(t, snap)) {
      no("your own trade is on that market");
      continue;
    }
    // What is on already may still go to its stop the same day.
    const onNow = running(doc).filter((x) => x.state === "open").reduce((s, x) => s + Math.max(0, (x.entry - x.stop) * (x.long ? 1 : -1)) * (x.left ?? x.size), 0);
    if (snap.room - onNow - t.risk < FOLLOW.hold * snap.size) {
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
  Object.assign(doc, { readAt: now, equity: snap.equity, room: snap.room, note: undefined });
  if (doc.step) {
    if (now - doc.step.at < FOLLOW.unanswered) return null;
    followResult(doc, doc.step.id, { ok: false, text: "No answer from the add-on." }, now);
  }
  look(doc, snap, now);
  if ((doc.on || running(doc).length) && !doc.halted && snap.room < FOLLOW.out * snap.size) Object.assign(doc, { on: false, flat: true, halted: "Ownit's loss limit is near" });
  take(doc, live, snap, now);

  const list: Omit<OwnitStep, "id">[] = [];
  const free = (t: FollowTrade, what: StepKind) => now >= (t.no?.[what]?.next ?? 0);
  for (const t of running(doc)) {
    if (t.state === "new") {
      if (free(t, "place")) list.push({ key: keyOf(t), do: "place", symbol: t.coin, isLong: t.long, entry: hlWire(t.entry), size: hlWire(t.size), sl: hlWire(t.stop), tp: hlWire(t.target) });
    } else {
      // One at a time for each trade: the next is worked out from the reading after it.
      const first = wants(t, doc, live, snap, now).find((s) => free(t, s.do));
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
  const step: OwnitStep = { ...ready, id: `${now}-${++doc.n}` };
  doc.step = { ...step, at: now };
  if (step.do === "place") Object.assign(doc.trades.find((x) => keyOf(x) === step.key)!, { state: "sent", gone: 0 });
  return step;
}

/** Said by the add-on only where Ownit's button was not pressed. */
const NOT_PRESSED = /^(Ownit not ready, nothing submitted|Open app\.ownit\.xyz|Couldn't reach the Ownit tab|The ticket is not complete|No Ownit tab|You are using Ownit)/;
export interface StepAnswer {
  ok: boolean;
  text: string;
  submitted?: boolean;
  none?: boolean;
}
/** What the add-on said of a step. Only the next reading of Ownit says what is there; this says whether it may go again. */
export function followResult(doc: OwnitLive, id: string, r: StepAnswer, now: number): void {
  const step = doc.step;
  if (!step || step.id !== id) return;
  doc.step = undefined;
  doc.wanted = {};
  const t = doc.trades.find((x) => keyOf(x) === step.key);
  if (!t) return;
  if (r.ok && !r.none && !(step.do === "place" && r.submitted === false)) {
    if (t.no) delete t.no[step.do];
    if (step.do === "cancel" && t.state === "resting") t.pulled = true;
    return;
  }
  const n = (t.no?.[step.do]?.n ?? 0) + 1;
  t.no = { ...t.no, [step.do]: { n, next: n >= FOLLOW.tries ? now + FOLLOW.rest : now } };
  t.why = r.text.slice(0, 200);
  if (step.do !== "place") return;
  if (r.ok) {
    // Filled in and not pressed: the add-on does not submit by itself.
    Object.assign(t, { state: "done", doneAt: now });
    Object.assign(doc, { on: false, halted: "the add-on's \"Submit automatically\" is off" });
  } else if (NOT_PRESSED.test(r.text)) {
    if (/not listed/.test(r.text) || n >= FOLLOW.tries) Object.assign(t, { state: "done", doneAt: now });
    else t.state = "new";
  }
  // Pressed, or not known: it stays "sent" until Ownit shows it, and is never sent a second time.
}
