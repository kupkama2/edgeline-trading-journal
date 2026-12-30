/**
 * A coach's trade against the price: where it stands now, and how far it
 * went each way while it was open. Read by the desk, the running trades
 * and a coach's record alike.
 */
import type { CandleDoc } from "./call-sheet";
import { fmtCallPrice, lastPrice, type CallDoc, type CoachTrade } from "./call-sheet-view";

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
export const tradeDir = (t: Pick<CoachTrade, "side">): 1 | -1 | 0 => (t.side === "long" ? 1 : t.side === "short" ? -1 : 0);
/** When a trade was last heard of: closed, opened, or noon of its day. Milliseconds. */
export const tradeTime = (t: CoachTrade): number => Date.parse(t.closedAt || t.openedAt || `${t.date}T12:00:00Z`);
export const tradeStart = (t: CoachTrade): number => Date.parse(t.openedAt || `${t.date}T12:00:00Z`);
/** The minute the coach's post went up, in seconds, when the sheet has a time for it rather than only a day. */
export function postedAtSec(t: CoachTrade): number | null {
  const at = typeof t.postedAt === "string" && t.postedAt ? t.postedAt : t.openedAt;
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}
/**
 * Where a trade's "posted" mark goes on its chart: the minute it was posted or opened, or, when neither is known
 * (a trade read from a chart or a note), its day, said as a guess.
 */
export function postedMark(t: CoachTrade): { time: number; color: string; text: string } | null {
  const at = postedAtSec(t);
  if (at != null) return { time: at, color: "#b2b5be", text: "posted" };
  const day = typeof t.date === "string" ? Date.parse(`${t.date}T12:00:00Z`) : NaN;
  return Number.isFinite(day) ? { time: Math.floor(day / 1000), color: "#b2b5be", text: "posted?" } : null;
}

/* ------------------------------ an entry range ----------------------------- */

/**
 * The two prices a coach gave to enter between ("815-830"), low first; null when he gave one price. Written as
 * `entryZone`, on older trades as `zone`; `entry` beside it is its middle or his fill. An entry the reader
 * set himself stands in place of the range.
 */
export function entryRange(t: CoachTrade): { lo: number; hi: number } | null {
  if (isNum(ownOf(t).entry)) return null;
  const own = Array.isArray(t.entryZone);
  const z = own ? t.entryZone : t.zone;
  // An older `zone` with the entry on its edge is an area he watches, entered at that price: not a range to enter in.
  if (!own && Array.isArray(z) && z.includes(t.entry)) return null;
  if (!Array.isArray(z) || z.length !== 2 || !z.every((x) => isNum(x) && x > 0) || z[0] === z[1]) return null;
  return { lo: Math.min(z[0], z[1]), hi: Math.max(z[0], z[1]) };
}
/** The entry in figures: while it waits, the whole range when he gave one ("815–830"), after that the fill; empty without an entry. */
export function entryText(t: CoachTrade): string {
  const z = t.status === "planned" ? entryRange(t) : null;
  if (z) return `${fmtCallPrice(z.lo, t.instrument)}–${fmtCallPrice(z.hi, t.instrument)}`;
  return isNum(t.entry) ? fmtCallPrice(t.entry, t.instrument) : "";
}
/** How far a price is from the entry, as a share of the entry: from the range's nearer edge, zero inside it. */
export function entryAway(t: CoachTrade, px: number): number | null {
  const z = entryRange(t);
  const at = z ? Math.min(z.hi, Math.max(z.lo, px)) : t.entry;
  return isNum(at) && at > 0 ? Math.abs(px - at) / at : null;
}
/** Where a drawn position's box to a price starts: its entry, or for a range still waiting (`ahead`) the edge on that price's side. */
export function boxFrom(pos: { entry: number; range?: { lo: number; hi: number } | null; ahead?: boolean }, price: number): number {
  const z = pos.ahead ? pos.range : null;
  return !z ? pos.entry : price >= z.hi ? z.hi : price <= z.lo ? z.lo : pos.entry;
}

/* ----------------------- the reader's own stop and target ------------------ */

/** A stop or target the reader set on the chart, kept apart from what the coach posted. */
export interface OwnStop {
  price: number;
  at: string;
  by: "coach" | "you";
}
export interface OwnLevels {
  stop?: number;
  target?: number;
  /** The entry as the reader corrected it. */
  entry?: number;
  /** The reader's own word on the trade. */
  comment?: string;
  /** What the trade waits for, in the reader's words, and the price read from them. It stands over the coach's. */
  cond?: OwnCond;
  /** When the reader set each price: only ones set since Propr trades a call as they set it are put in force there. */
  at?: { entry?: string; stop?: string; target?: string };
  /** Held back from Propr (true) or let go (false) by the reader, over what the call itself says. */
  hold?: boolean;
  /** When the reader last changed a price or the condition: a call put aside before that is looked at again. */
  editedAt?: string;
  /** When the reader went over how the call was read and stood by it. */
  checked?: string;
  /** The first stop of the trade: the coach's if they gave one, otherwise the first one the reader set. R is measured from it. */
  stopInitial?: number;
  /** Every stop the trade has had, oldest first. */
  stops?: OwnStop[];
  /** Gone through in the review of open trades: when, and whether the reader keeps tracking it or let it go. */
  reviewedAt?: string;
  decision?: "track" | "discard";
  /** A limit the reader marked as filled themselves, and when: the trade reads as open from then. */
  filledAt?: string;
  /** Profit taken along the way: when, at what price, and what share of the position. */
  partials?: TradePartial[];
  /** What kind of position the reader says it is, over what the words suggest. */
  horizon?: Horizon;
  /** The reader is still in a trade the sheet has as closed (a stop that price crossed but did not take them out): since when. */
  running?: string;
}
export interface TradePartial {
  at: string;
  price: number;
  /** Share of the original position taken off, 0 to 100. */
  pct: number;
  label?: string;
}
export const ownOf = (t: CoachTrade): OwnLevels => (t.own && typeof t.own === "object" ? (t.own as OwnLevels) : {});
/** The coach's own numbers, whatever the reader set on top: kept on the trade by `withOwn` as `coachStop`/`coachTarget`. */
const coachStopOf = (t: CoachTrade): number | null => (isNum(t.coachStop) ? t.coachStop : "coachStop" in t ? null : isNum(t.stop) ? t.stop : null);

const DONE = ["win", "loss", "be", "closed"];
/**
 * Closed on the sheet, but the reader says they are still in it. Holds until a close newer than their word:
 * a result the coach reports afterwards, or their own.
 */
const stillRunning = (t: CoachTrade): boolean => {
  const at = Date.parse(ownOf(t).running ?? "");
  if (!Number.isFinite(at) || !DONE.includes(t.status)) return false;
  const closed = Date.parse(typeof t.closedAt === "string" ? t.closedAt : "");
  return !(closed > at);
};
/** What to save when the reader keeps a closed trade running, or takes that back with `at` null. */
export function runningPatch(t: CoachTrade, at: string | null): { own: OwnLevels } {
  const own = { ...ownOf(t) };
  if (at) own.running = at;
  else delete own.running;
  return { own };
}

/**
 * The trade as the page reads it: the reader's stop and target, when they set one, in place of the coach's, and
 * the first stop kept as `stopInitial`. The coach's numbers stay on as `coachStop` and `coachTarget`.
 */
export function withOwn(t0: CoachTrade): CoachTrade {
  const own = ownOf(t0);
  // A limit the reader filled by hand runs from then, whatever the coach's copy still says.
  const filled = own.filledAt && t0.status === "planned" ? { ...t0, status: "open", openedAt: own.filledAt, filledBy: "you" } : t0;
  const t1 = stillRunning(filled) ? { ...filled, status: "open", keptOpen: filled.status, r: undefined, closedAt: undefined, exit: undefined } : filled;
  // The entry the reader corrected, the coach's kept beside it.
  const t2 = isNum(own.entry) ? { ...t1, coachEntry: "coachEntry" in t1 ? t1.coachEntry : isNum(t1.entry) ? t1.entry : null, entry: own.entry } : t1;
  // What a trade waits for matters while it waits.
  const t = t2.status === "planned" ? withCond(t2) : t2;
  if (!isNum(own.stop) && !isNum(own.target)) return t;
  const coachStop = isNum(t.stop) ? t.stop : null;
  const coachTarget = isNum(t.target) ? t.target : null;
  const stop = isNum(own.stop) ? own.stop : coachStop;
  const initial = isNum(own.stopInitial) ? own.stopInitial : isNum(t.stopInitial) ? t.stopInitial : (coachStop ?? stop);
  return { ...t, coachStop, coachTarget, stop, target: isNum(own.target) ? own.target : coachTarget, ...(isNum(initial) ? { stopInitial: initial } : {}) };
}

/**
 * The trade with what it waits for as the reader said it, when they did: their words and price in place of the
 * coach's, which stay on as `coachTrigger`. The side says which way the price has to go.
 */
export function withCond(t: CoachTrade): CoachTrade {
  const had = ownOf(t).cond;
  if (!had || t.condBy === "you") return t;
  // Read again from his words, as they are read now and for the side the trade has now. Not one: it waits (`condBad`)
  // until he says it again, as going by the coach's, or by none, could be earlier than he meant.
  const cond = readCondition(had.said, t.side);
  if ("error" in cond) return { ...t, condBad: true };
  const inferred = Array.isArray(t.inferred) ? t.inferred.filter((x) => x !== "trigger" && x !== "tf") : t.inferred;
  return { ...t, coachTrigger: typeof t.trigger === "string" ? t.trigger : null, trigger: cond.said, triggerPrice: cond.price, triggerDir: t.side === "long" ? "above" : "below", tf: undefined, condBy: "you", condRule: cond.tf ? { tf: cond.tf, closes: cond.closes ?? 1 } : null, inferred };
}

/** The stop R is measured from: the first one the trade had. */
export const initialStop = (t: CoachTrade): number | null => (isNum(t.stopInitial) ? t.stopInitial : isNum(t.stop) ? t.stop : null);

/**
 * What to save when the reader puts the stop or target at `price` (null takes theirs away, back to the coach's).
 * `t` is the trade as the page reads it. The first stop is remembered and every move is added to the history.
 */
export function ownLevelsPatch(t: CoachTrade, which: "stop" | "target", price: number | null, now: string): { own: OwnLevels } {
  const own = { ...ownOf(t), editedAt: now };
  own.at = { ...own.at, [which]: now };
  if (price == null) delete own.at[which];
  if (which === "target") {
    if (price == null) delete own.target;
    else own.target = price;
    return { own };
  }
  const coachStop = coachStopOf(t);
  if (price == null) {
    delete own.stop;
    // Back to the coach's stop, or none: the history goes with the reader's stops, the coach's first stop stays the start.
    delete own.stops;
    delete own.stopInitial;
    return { own };
  }
  const stops = own.stops?.length ? own.stops.slice() : coachStop != null ? [{ price: coachStop, at: t.openedAt || (t.date ? `${t.date}T12:00:00Z` : now), by: "coach" as const }] : [];
  if (stops[stops.length - 1]?.price !== price) stops.push({ price, at: now, by: "you" });
  own.stop = price;
  own.stops = stops;
  own.stopInitial = isNum(own.stopInitial) ? own.stopInitial : (coachStop ?? price);
  return { own };
}
export { coachStopOf };
/** What to save from the reader's review of a trade: a corrected entry (null takes it back), a comment, the checked mark. */
/** A condition as the reader set it: the price, and for a candle that has to close beyond it, which one and how many. */
export interface OwnCond {
  said: string;
  price: number;
  /** When it was set: only candles that close after count. */
  at?: string;
  tf?: "15m" | "30m" | "1h" | "2h" | "4h" | "8h" | "12h" | "1d" | "1w";
  closes?: number;
}
const COND_TF: Record<string, OwnCond["tf"]> = { "15m": "15m", "30m": "30m", "1h": "1h", hourly: "1h", "2h": "2h", "4h": "4h", "8h": "8h", "12h": "12h", "1d": "1d", daily: "1d", "1w": "1w", weekly: "1w" };
const TF_WORD = Object.keys(COND_TF).join("|");
const COND = new RegExp(`^(?:(2|3|two|three)\\s+)?(?:(${TF_WORD})\\s+)?(?:(close|closes|closed|reclaim|flip|acceptance)\\s+)?(above|over|below|under|of)\\s+(\\d{1,3}(?:,\\d{3})+|\\d+)?(\\.\\d+)?(k)?(?:\\s+on\\s+(?:the\\s+)?(${TF_WORD}))?\\.?$`, "i");
export const COND_HELP = 'Say it like "4h close above 92,400", "2 15m closes above 0.52" or "above 48k". For anything else, ask in the chat.';

/**
 * A condition read from one plain line, or why it is not one. Only lines it reads whole are taken: a price read
 * wrong would put a real order on. `side` says which way the price has to go.
 */
export function readCondition(said: string, side: unknown): OwnCond | { error: string } {
  const words = said.trim().replace(/\s+/g, " ");
  const m = COND.exec(words);
  if (!m || (!m[5] && !m[6])) return { error: COND_HELP };
  const [, count, tfA, kind, way, whole, frac, k, tfB] = m;
  const price = Number(`${(whole ?? "0").replace(/,/g, "")}${frac ?? ""}`) * (k ? 1000 : 1);
  if (!(price > 0) || !Number.isFinite(price)) return { error: COND_HELP };
  if (side !== "long" && side !== "short") return { error: "The trade has no side to wait with." };
  const of = way.toLowerCase() === "of";
  // "Reclaim of" is said of a price taken back from below.
  if (of && (!kind || side !== "long")) return { error: COND_HELP };
  const up = /above|over/i.test(way);
  if (!of && up !== (side === "long")) return { error: side === "long" ? "A long waits for a price above." : "A short waits for a price below." };
  if (tfA && tfB && COND_TF[tfA.toLowerCase()] !== COND_TF[tfB.toLowerCase()]) return { error: "Name one timeframe." };
  const tf = COND_TF[(tfA ?? tfB ?? "").toLowerCase()];
  const closes = count ? (/3|three/i.test(count) ? 3 : 2) : 1;
  // A candle that has to close there needs its timeframe; a count or a timeframe without one is not a touch.
  if (kind && !tf) return { error: "Name the timeframe of the close, like 4h." };
  if (!kind && (tf || count)) return { error: COND_HELP };
  return { said: words, price, ...(kind ? { tf, closes } : {}) };
}

/**
 * What to save when the reader says what a trade waits for; empty words take theirs away, back to the coach's.
 * An error when the line is not one that is read whole, or its price is far from the entry.
 */
export function condPatch(t: CoachTrade, said: string, now: string): { own: OwnLevels } | { error: string } {
  const own = { ...ownOf(t), editedAt: now };
  if (!said.trim()) {
    delete own.cond;
    return { own };
  }
  const cond = readCondition(said.slice(0, 300), t.side);
  if ("error" in cond) return cond;
  const entry = isNum(own.entry) ? own.entry : isNum(t.coachEntry) ? t.coachEntry : t.entry;
  // Far from the entry it is a slip of the hand more likely than a plan.
  if (isNum(entry) && entry > 0 && (cond.price > entry * 1.5 || cond.price < entry / 1.5)) return { error: `${cond.price} is far from the entry.` };
  own.cond = { ...cond, at: now };
  return { own };
}

export function reviewPatchOf(t: CoachTrade, r: { entry: number | null; comment: string; checked: boolean }, now: string): { own: OwnLevels } {
  const own = { ...ownOf(t) };
  const had = own.entry;
  if (r.entry != null && r.entry > 0) own.entry = r.entry;
  else delete own.entry;
  if (own.entry !== had) {
    own.editedAt = now;
    own.at = { ...own.at, entry: now };
    if (own.entry == null) delete own.at.entry;
  } else if (own.entry != null && !own.at?.entry) {
    own.editedAt = now;
    own.at = { ...own.at, entry: now };
  }
  if (r.comment.trim()) own.comment = r.comment.trim().slice(0, 2000);
  else delete own.comment;
  if (!r.checked) delete own.checked;
  else own.checked ??= now;
  return { own };
}

/* --------------------------- the coach's management ----------------------- */

/**
 * What the coach did with a trade after it opened, each at the minute he said so: a stop moved ("stop to entry",
 * "trail under the 1h low"), profit taken at a price, or another word about it. Saved by the hourly run as
 * `events` on the trade, oldest first; drawn on the trade's chart at that time and price.
 */
export interface TradeEvent {
  /** ISO, the coach's post. */
  at: string;
  kind: "stop" | "tp" | "close" | "note";
  price?: number;
  /** For a "tp": share of the original position taken off, 0 to 100. */
  pct?: number;
  /** The coach's words, short: "stop to entry", "TP1". */
  text?: string;
  link?: string;
}
const KINDS = ["stop", "tp", "close", "note"];
/** The trade's events, oldest first. Anything without a time or a known kind is dropped rather than guessed at. */
export function tradeEvents(t: CoachTrade): TradeEvent[] {
  const raw = Array.isArray(t.events) ? (t.events as unknown[]) : [];
  const out: TradeEvent[] = [];
  for (const e of raw) {
    const x = e as Record<string, unknown> | null;
    if (!x || typeof x.at !== "string" || !Number.isFinite(Date.parse(x.at)) || !KINDS.includes(x.kind as string)) continue;
    const ev: TradeEvent = { at: x.at, kind: x.kind as TradeEvent["kind"] };
    if (isNum(x.price)) ev.price = x.price;
    if (isNum(x.pct)) ev.pct = x.pct;
    if (typeof x.text === "string" && x.text.trim()) ev.text = x.text.trim();
    if (typeof x.link === "string") ev.link = x.link;
    if (ev.kind === "stop" && ev.price == null) continue;
    out.push(ev);
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** One step of the stop: in force from `from` (seconds) until the next step. */
export interface StopStep {
  from: number;
  price: number;
}
/**
 * Where the stop stood over the life of the trade: the first stop from the open, then each move the coach posted
 * (or the reader made on the chart), at its time. Empty when the trade has no stop.
 * A trade saved before events existed, with a moved stop and only `stopMovedAt`, still gets its step.
 */
export function stopPath(t: CoachTrade): StopStep[] {
  const s0 = initialStop(t);
  if (s0 == null) return [];
  const start = Math.floor(tradeStart(t) / 1000);
  const steps: StopStep[] = [{ from: start, price: s0 }];
  const moves: { at: number; price: number }[] = tradeEvents(t)
    .filter((e) => e.kind === "stop")
    .map((e) => ({ at: Math.floor(Date.parse(e.at) / 1000), price: e.price as number }));
  const coachNow = coachStopOf(t);
  if (!moves.length && coachNow != null && coachNow !== s0 && typeof t.stopMovedAt === "string" && Number.isFinite(Date.parse(t.stopMovedAt))) {
    moves.push({ at: Math.floor(Date.parse(t.stopMovedAt) / 1000), price: coachNow });
  } else if (!moves.length && coachNow != null && coachNow !== s0) {
    // Moved, and nobody saved when: the stop he has now counts from the open, as it did before moves were dated.
    moves.push({ at: start, price: coachNow });
  }
  for (const s of ownOf(t).stops ?? []) if (s.by === "you" && Number.isFinite(Date.parse(s.at))) moves.push({ at: Math.floor(Date.parse(s.at) / 1000), price: s.price });
  moves.sort((a, b) => a.at - b.at);
  for (const m of moves) {
    const last = steps[steps.length - 1];
    if (m.price === last.price) continue;
    if (m.at <= last.from) last.price = m.price;
    else steps.push({ from: m.at, price: m.price });
  }
  return steps;
}
/** The stop in force at a time (seconds). */
export function stopAt(path: StopStep[], sec: number): number | null {
  let p: number | null = null;
  for (const s of path) {
    if (s.from > sec && p != null) break;
    p = s.price;
  }
  return p;
}

export interface LivePnl {
  px: number;
  /** In price, positive in the trade's favour. */
  d: number;
  /** In units of the risk to the stop; null when no stop was given. */
  R: number | null;
  above: boolean;
}
/** An open trade against the latest price. */
export function livePnl(t: CoachTrade, candles: Record<string, CandleDoc>): LivePnl | null {
  if (t.status !== "open" || !isNum(t.entry)) return null;
  const px = lastPrice(candles, t.instrument);
  const dir = tradeDir(t);
  if (px == null || !dir) return null;
  const d = (px - t.entry) * dir;
  // R from the first stop: moving the stop later does not change what one R was.
  const s0 = initialStop(t);
  const risk = s0 != null ? Math.abs(t.entry - s0) : null;
  return { px, d, R: risk ? d / risk : null, above: px >= t.entry };
}

export interface TradeExcursion {
  /** Worst move against and best in favour, in price, and when (seconds). */
  adv: number;
  fav: number;
  advAt: number | null;
  favAt: number | null;
  stopHit: number | null;
  tgtHit: number | null;
  tf: number;
}
/** Between a trade's start and now (or its close), from the kept candles. */
export function tradeExcursion(t: CoachTrade, candles: Record<string, CandleDoc>, now: number): TradeExcursion | null {
  const cd = candles[t.instrument];
  const dir = tradeDir(t);
  if (!cd?.t?.length || cd.line || !cd.h || !cd.l || !isNum(t.entry) || !dir) return null;
  const from = tradeStart(t) / 1000;
  const to = (t.status === "open" || t.status === "planned" ? now : tradeTime(t)) / 1000;
  let adv = 0;
  let fav = 0;
  let advAt: number | null = null;
  let favAt: number | null = null;
  let n = 0;
  let stopHit: number | null = null;
  let tgtHit: number | null = null;
  // A limit not yet filled has gone nowhere: it is measured from the first bar that traded through its entry, if any did.
  let filled = t.status !== "planned";
  const path = stopPath(t);
  for (let i = 0; i < cd.t.length; i++) {
    if (cd.t[i] + cd.tf <= from) continue;
    if (cd.t[i] > to) break;
    if (!filled) {
      if (!(cd.l[i] <= t.entry && cd.h[i] >= t.entry)) continue;
      filled = true;
    }
    n++;
    const a = dir > 0 ? t.entry - cd.l[i] : cd.h[i] - t.entry;
    const f = dir > 0 ? cd.h[i] - t.entry : t.entry - cd.l[i];
    if (a > adv) {
      adv = a;
      advAt = cd.t[i];
    }
    if (f > fav) {
      fav = f;
      favAt = cd.t[i];
    }
    // The stop in force on that bar: a dip under the first stop counts, under a stop moved up only after the move.
    const st = path.length ? stopAt(path, cd.t[i]) : isNum(t.stop) ? t.stop : null;
    if (stopHit == null && st != null && (dir > 0 ? cd.l[i] <= st : cd.h[i] >= st)) stopHit = cd.t[i];
    if (tgtHit == null && isNum(t.target) && (dir > 0 ? cd.h[i] >= t.target : cd.l[i] <= t.target)) tgtHit = cd.t[i];
  }
  return n ? { adv, fav, advAt, favAt, stopHit, tgtHit, tf: cd.tf } : null;
}

/* ------------------------------ reviewing open trades ---------------------- */

/** What makes an open trade uncertain, in plain words; empty when nothing does. */
export function reviewReasons(t: CoachTrade): string[] {
  const out: string[] = [];
  if (!isNum(t.entry)) out.push("no entry");
  if (!isNum(t.stop)) out.push("no stop");
  else if (t.stopImplied && !isNum(ownOf(t).stop)) out.push("stop worked out from the coach's words");
  if (typeof t.review === "string" && t.review.trim()) out.push("flagged by the scan");
  return out;
}
/** Open (or waiting) trades that are uncertain and the reader has not gone through yet. */
export const needsReview = (t: CoachTrade): boolean => (t.status === "open" || t.status === "planned") && !ownOf(t).reviewedAt && reviewReasons(t).length > 0;

export interface StopIdea {
  price: number;
  /** Where it comes from, in a few words. */
  why: string;
}
/**
 * Stops worth offering for a trade without a sure one, nearest the entry first: the one the scan worked out from
 * the coach's words, a price the note gives for the stop, the coach's own levels on the losing side of the entry,
 * and the extreme of the day before the entry. Never above the entry for a long or below it for a short.
 */
export function suggestStops(t: CoachTrade, calls: CallDoc[], candles: Record<string, CandleDoc>): StopIdea[] {
  const dir = tradeDir(t);
  if (!isNum(t.entry) || !dir) return [];
  const entry = t.entry;
  const losing = (p: number) => (dir > 0 ? p < entry : p > entry);
  const out: StopIdea[] = [];
  const add = (price: number, why: string) => {
    if (!isNum(price) || !losing(price)) return;
    // Too far to be a stop for this trade: more than a fifth of the price away.
    if (Math.abs(entry - price) / entry > 0.2) return;
    if (out.some((x) => Math.abs(x.price - price) / entry < 0.0005)) return;
    out.push({ price, why });
  };
  if (t.stopImplied && isNum(coachStopOf(t))) add(coachStopOf(t) as number, "worked out from the coach's words");
  const note = `${typeof t.note === "string" ? t.note : ""} ${typeof t.review === "string" ? t.review : ""}`;
  const re = /\b(?:stop|sl|invalidat\w*)\b[^0-9\n]{0,24}?(\d[\d,]*(?:\.\d+)?)/gi;
  for (let m = re.exec(note); m; m = re.exec(note)) {
    const n = Number(m[1].replace(/,/g, ""));
    if (n > 0) add(n, "from the trade note");
  }
  // The coach's own levels on this symbol, from their calls up to the trade's day and the two days after.
  const day = String(t.date ?? "");
  const until = day ? new Date(Date.parse(`${day}T12:00:00Z`) + 2 * 864e5).toISOString().slice(0, 10) : "";
  const levels: { price: number; label: string; date: string }[] = [];
  calls
    .filter((c) => c.source === t.source && (!day || (c.date >= new Date(Date.parse(`${day}T12:00:00Z`) - 5 * 864e5).toISOString().slice(0, 10) && c.date <= until)))
    .forEach((c) => (c.items ?? []).filter((it) => it.instrument === t.instrument).forEach((it) => (it.levels ?? []).forEach((l) => isNum(l.price) && levels.push({ price: l.price, label: String(l.label ?? "level"), date: c.date }))));
  levels
    .filter((l) => losing(l.price))
    .sort((a, b) => Math.abs(entry - a.price) - Math.abs(entry - b.price))
    .slice(0, 2)
    .forEach((l) => add(l.price, `coach's level: ${l.label}`));
  // The day before the entry: below its low for a long, above its high for a short.
  const cd = candles[t.instrument];
  const t0 = tradeStart(t) / 1000;
  if (cd?.t?.length && cd.h && cd.l && Number.isFinite(t0)) {
    let ext: number | null = null;
    for (let i = 0; i < cd.t.length; i++) {
      if (cd.t[i] < t0 - 86400 || cd.t[i] > t0) continue;
      const v = dir > 0 ? cd.l[i] : cd.h[i];
      if (isNum(v)) ext = ext == null ? v : dir > 0 ? Math.min(ext, v) : Math.max(ext, v);
    }
    if (ext != null) add(ext, dir > 0 ? "low of the 24 hours before entry" : "high of the 24 hours before entry");
  }
  return out.sort((a, b) => Math.abs(entry - a.price) - Math.abs(entry - b.price));
}

/** What to save when the reader has gone through a trade: kept with their stop and target under `own`. */
export const reviewPatch = (t: CoachTrade, decision: "track" | "discard", now: string): { own: OwnLevels } => ({ own: { ...ownOf(t), reviewedAt: now, decision } });

/** What to save when the reader marks a waiting (limit) trade as filled, or takes that back with `at` null. */
export function fillPatch(t: CoachTrade, at: string | null): { own: OwnLevels } {
  const own = { ...ownOf(t) };
  if (at) own.filledAt = at;
  else delete own.filledAt;
  return { own };
}

/* --------------------------------- horizon --------------------------------- */

/** A quick trade with a stop, a swing held for days and built in parts, or a long-term holding (spot, a portfolio buy). */
export type Horizon = "trade" | "swing" | "hold";
export const HORIZONS: Horizon[] = ["trade", "swing", "hold"];
export const HORIZON_WORD: Record<Horizon, string> = { trade: "Trades", swing: "Swings", hold: "Long-term" };
const isHorizon = (x: unknown): x is Horizon => HORIZONS.includes(x as Horizon);
const HOLD_WORDS = /\bspot\b|long[- ]term|\bportfolio\b|\binvest|\bDCA\b|accumulat|build(ing)? (exposure|a position)|(zero|no) leverage|for next year|\bhodl|\d\+? months\b/i;
const SWING_WORDS = /\bswings?\b|\bweekly\b|\bdaily\b|\bHTF\b|\b(1D|4h|12h)\b|scal(e|es|ing) (in|back)|\bre-?add|\badds? (planned|to)\b|\d+ ?% (of|size)\b|\b(puts|calls)\b|\bexpir/i;
/**
 * What kind of position a trade is: the reader's own choice, else what the check wrote, else read from the coach's
 * words. Spot and portfolio buys are holdings; positions built in parts, on the high timeframes or through options
 * are swings; the rest are trades.
 */
export function tradeHorizon(t: CoachTrade): Horizon {
  const own = ownOf(t).horizon;
  if (isHorizon(own)) return own;
  if (isHorizon(t.horizon)) return t.horizon;
  const note = typeof t.note === "string" ? t.note : "";
  if (HOLD_WORDS.test(note)) return "hold";
  if (SWING_WORDS.test(note)) return "swing";
  return "trade";
}
/** Sets the reader's choice, or clears it with null so the words decide again. */
export function horizonPatch(t: CoachTrade, h: Horizon | null): { own: OwnLevels } {
  const own = { ...ownOf(t) };
  if (h) own.horizon = h;
  else delete own.horizon;
  return { own };
}

/* ------------------------------ partial profits ---------------------------- */

export const partialsOf = (t: CoachTrade): TradePartial[] => (Array.isArray(ownOf(t).partials) ? (ownOf(t).partials as TradePartial[]).filter((p) => isNum(p.price) && isNum(p.pct) && p.pct > 0) : []).sort((a, b) => a.at.localeCompare(b.at));
export const partialsPatch = (t: CoachTrade, list: TradePartial[]): { own: OwnLevels } => ({ own: { ...ownOf(t), partials: list.slice().sort((a, b) => a.at.localeCompare(b.at)) } });

/** A price as R from the entry, measured against the first stop; null without an entry, side or stop. */
export function rAt(t: CoachTrade, price: number): number | null {
  const dir = tradeDir(t);
  const s0 = initialStop(t);
  if (!isNum(t.entry) || !dir || s0 == null || s0 === t.entry) return null;
  return ((price - t.entry) * dir) / Math.abs(t.entry - s0);
}

/**
 * The price an open trade is counted at. Past the stop in force the trade ended there: the price since is not the
 * coach's loss. A trade the owner is in himself, or kept on after its close, is still on, whatever the stop says.
 */
export function countedPrice(t: CoachTrade, px: number, stop: unknown = t.stop): { px: number; stopped: boolean } {
  const dir = tradeDir(t);
  const stopped = !!dir && isNum(stop) && stop > 0 && t.filledBy !== "you" && !t.keptOpen && (stop - px) * dir > 0;
  return stopped ? { px: stop as number, stopped } : { px, stopped: false };
}

export interface Blended {
  /** R banked by the partials, weighted by their share. */
  banked: number;
  /** Share taken off so far, 0 to 100. */
  takenPct: number;
  /** What is left, at the price now, in R (of the whole position: weighted by its share). */
  openR: number | null;
  openPct: number;
  /** The whole trade: banked plus the open part at the price now. */
  total: number | null;
}
/** The trade with its partial profits: what was banked, what is still on, and the two together. */
export function blendedR(t: CoachTrade, priceNow: number | null): Blended | null {
  const parts = partialsOf(t);
  let banked = 0;
  let taken = 0;
  for (const p of parts) {
    const r = rAt(t, p.price);
    if (r == null) return null;
    const pct = Math.min(p.pct, 100 - taken);
    if (pct <= 0) break;
    banked += (r * pct) / 100;
    taken += pct;
  }
  const openPct = Math.max(0, 100 - taken);
  const rNow = priceNow != null ? rAt(t, priceNow) : null;
  if (!parts.length && rNow == null) return null;
  const openR = openPct === 0 ? 0 : rNow != null ? (rNow * openPct) / 100 : null;
  return { banked, takenPct: taken, openR, openPct, total: openR != null ? banked + openR : openPct === 0 ? banked : null };
}

export interface PartialIdea {
  at: string;
  price: number;
  label: string;
  /** The words it was read from. */
  quote: string;
}
/**
 * Profits the note says were taken, to offer as partials: a time ("10:05 UTC") followed by profit words (TP1, take
 * profit, partial, trim, scale out), with the price the note gives there ("~1,234") or the candle at that time.
 * The share taken is never guessed: the reader adds it.
 */
export function notePartials(t: CoachTrade, candles: Record<string, CandleDoc>): PartialIdea[] {
  const note = typeof t.note === "string" ? t.note : "";
  const t0 = tradeStart(t);
  if (!note || !Number.isFinite(t0)) return [];
  const day0 = new Date(t0).toISOString().slice(0, 10);
  const re = /(\d{1,2}):(\d{2})(?:\s*UTC)?\s*[:\-]/g;
  const hits: { i: number; h: number; m: number }[] = [];
  for (let m = re.exec(note); m; m = re.exec(note)) hits.push({ i: m.index, h: Number(m[1]), m: Number(m[2]) });
  const out: PartialIdea[] = [];
  hits.forEach((x, k) => {
    const seg = note.slice(x.i, k + 1 < hits.length ? hits[k + 1].i : note.length);
    const word = /\b(TP\s?\d|take profits?|took profits?|taking profits?|partials?|trim(?:med)?|scal(?:e|ed|ing) out)\b/i.exec(seg);
    if (!word || x.h > 23 || x.m > 59) return;
    let at = Date.parse(`${day0}T${String(x.h).padStart(2, "0")}:${String(x.m).padStart(2, "0")}:00Z`);
    if (at < t0 - 60_000) at += 864e5;
    const said = /~\s?(\d[\d,]*(?:\.\d+)?)/.exec(seg);
    let price = said ? Number(said[1].replace(/,/g, "")) : NaN;
    if (!(price > 0)) {
      const cd = candles[t.instrument];
      if (cd?.t?.length) {
        let best = -1;
        for (let i = 0; i < cd.t.length; i++) if (cd.t[i] <= at / 1000) best = i;
        if (best >= 0) price = cd.c[best];
      }
    }
    if (!(price > 0)) return;
    out.push({ at: new Date(at).toISOString(), price, label: /^tp/i.test(word[1]) ? word[1].replace(/\s/g, "").toUpperCase() : "Profit", quote: seg.trim().slice(0, 140) });
  });
  return out;
}

/* ------------------------------ closing a trade ---------------------------- */

const r2 = (n: number) => Math.round(n * 100) / 100;
/**
 * The result a closed trade is logged with unless the reader says otherwise: a loss is the first stop (−1R), a win
 * is the target, a breakeven is nought. Profit taken along the way counts in. `r` is null when it cannot be worked
 * out: a win with no target, or with no stop to measure it by.
 */
export function closeDefault(t: CoachTrade, status: "win" | "loss" | "be"): { r: number | null; exit: number | null } {
  if (status === "be") return { r: r2(blendedR(t, isNum(t.entry) ? t.entry : null)?.total ?? 0), exit: isNum(t.entry) ? t.entry : null };
  const exit = status === "loss" ? initialStop(t) : isNum(t.target) ? t.target : null;
  const total = exit != null ? (blendedR(t, exit)?.total ?? null) : null;
  if (total != null) return { r: r2(total), exit };
  return { r: status === "loss" ? -1 : null, exit };
}
/** What a win still needs before it can be logged: a target price when there is a stop to measure it by, else the R itself. */
export const winNeeds = (t: CoachTrade): "target" | "r" | null => (closeDefault(t, "win").r != null ? null : rAt(t, isNum(t.entry) ? t.entry : NaN) != null ? "target" : "r");
/**
 * The patch that closes a trade with its result. `given` is what the reader typed when asked: the target the win
 * reached, or the R. Null when a win has neither a default nor an answer, so every win and loss is saved with its R.
 */
export function closePatch(t: CoachTrade, status: "win" | "loss" | "be" | "closed", given: number | null, nowIso: string): Record<string, unknown> | null {
  const base = { status, closedAt: nowIso, closedBy: "reader", manual: true };
  if (status === "closed") return base;
  const d = closeDefault(t, status);
  if (d.r != null) return { ...base, r: d.r, ...(d.exit != null ? { exit: d.exit } : {}) };
  if (given == null || !Number.isFinite(given)) return null;
  if (winNeeds(t) === "r") return { ...base, r: r2(given) };
  const withTarget = { ...t, target: given };
  const r = closeDefault(withTarget, "win").r;
  return r == null ? null : { ...base, r, exit: given, ...ownLevelsPatch(t, "target", given, nowIso) };
}

/**
 * Whether a trade's entry, stop or target was worked out rather than given by the coach: flagged by the scan, or,
 * on trades from before the flags, said so in its note ("stop number inferred", "implied stop", "entry is approximate").
 */
export function isInferred(t: CoachTrade, which: "entry" | "stop" | "target"): boolean {
  if (t[`${which}Implied`] === true) return true;
  // The scan's own list of what it worked out (`inferred: ["stop", "target"]`).
  if (Array.isArray(t.inferred) && t.inferred.includes(which)) return true;
  const note = typeof t.note === "string" ? t.note : "";
  const w = which === "target" ? "(?:target|tp)" : which;
  // Between the word and "inferred": numbers (with their decimal points) and words, but no other level and no clause break.
  const gap = "(?:\\d+(?:[.,]\\d+)*|(?!\\b(?:entry|stop|target|tp)\\b)[^.,;|\\d]){0,40}?";
  const word = "(?:inferred|implied|worked out|approx\\w*|estimated?)";
  return new RegExp(`\\b${w}\\b${gap}\\b${word}\\b|\\b(?:inferred|implied|approximate|estimated)\\s+${w}\\b`, "i").test(note);
}

export interface LadderRung {
  price: number;
  /** 1 for the first ladder. */
  n: number;
  filled: boolean;
}
/**
 * A layered entry's rungs, as the coach gave them (`ladders`), each marked filled when `filled` names it.
 * Empty for a trade with one entry. The entry line itself is the average of the filled rungs.
 */
export function tradeLadders(t: CoachTrade): LadderRung[] {
  const nums = (v: unknown): number[] => (Array.isArray(v) ? v.filter((x): x is number => typeof x === "number" && Number.isFinite(x)) : []);
  const rungs = nums(t.ladders);
  if (rungs.length < 2) return [];
  const filled = nums(t.filled);
  return rungs.map((price, i) => ({ price, n: i + 1, filled: filled.some((f) => Math.abs(f - price) <= Math.abs(price) * 1e-6) }));
}
/** Targets after the first (`targets`), for a trade that takes profit in steps. */
export function laterTargets(t: CoachTrade): number[] {
  const all = Array.isArray(t.targets) ? t.targets.filter((x): x is number => typeof x === "number" && Number.isFinite(x)) : [];
  return all.filter((x) => x !== t.target);
}

/** What a trade is, in the one line it is read by, before any chart or context. */
export interface TradeLead {
  /** The conclusion in one line: the scan's own words ("Waiting for a sweep of 47.2k to go long"), else built from the prices. */
  text: string;
  /** True when the scan wrote the line (`headline`); false when it is built here from the prices. */
  given: boolean;
  /** The price that sets the trade off and which side of it, for a line on the chart: "above → 49,950". */
  trigger: { price: number; dir: "above" | "below"; label: string } | null;
  stop: number | null;
  stopInferred: boolean;
  /** What else ends the idea, in words ("H4 close back under the band"), when the coach gave more than a price. */
  invalidation: string | null;
  target: number | null;
  /** Reward to risk from the entry (or the trigger) to the first stop and the target. */
  rr: number | null;
}

/**
 * A trade read top down, the conclusion first: the scan's own line in whatever words fit, else one built from the prices.
 * The scan writes `headline`, `triggerPrice` and `triggerDir`; trades from before that get a line built from their prices.
 */
export function tradeLead(t: CoachTrade): TradeLead {
  const k = t.instrument || "";
  const P = (n: number) => fmtCallPrice(n, k);
  const targets = Array.isArray(t.targets) ? t.targets.filter(isNum) : [];
  const target = isNum(t.target) ? t.target : (targets[0] ?? null);
  const stop = isNum(t.stop) ? t.stop : null;
  const side = t.side === "long" || t.side === "short" ? t.side : null;
  const tp = isNum(t.triggerPrice) ? t.triggerPrice : null;
  const dir: "above" | "below" | null = t.triggerDir === "above" || t.triggerDir === "below" ? t.triggerDir : tp != null && side ? (side === "long" ? "above" : "below") : null;
  const to = target != null ? ` → ${P(target)}` : "";
  const trigger = tp != null && dir ? { price: tp, dir, label: `${dir}${to}` } : null;
  const given = typeof t.headline === "string" && t.headline.trim() !== "";
  const Side = side ? side[0].toUpperCase() + side.slice(1) : "";
  let text: string;
  if (given) text = (t.headline as string).trim();
  else if (trigger) text = `${[Side, k].filter(Boolean).join(" ")} ${trigger.dir} ${P(trigger.price)}${to}`;
  else if (isNum(t.entry)) text = `${[Side, k].filter(Boolean).join(" ")} ${t.status === "planned" ? "at" : "from"} ${entryText(t)}${to}`;
  else text = [Side, k].filter(Boolean).join(" ") + to || "Trade";
  const from = isNum(t.entry) ? t.entry : tp;
  const s0 = initialStop(t);
  const rr = from != null && s0 != null && target != null && from !== s0 ? Math.abs(target - from) / Math.abs(from - s0) : null;
  const inv = typeof t.invalidation === "string" && t.invalidation.trim() ? t.invalidation.trim() : null;
  return { text, given, trigger, stop, stopInferred: isInferred(t, "stop"), invalidation: inv, target, rr };
}
