/**
 * The setup watchlist: a limit he wants but has not placed, watched for him.
 *
 * The pattern it is for: a coin reacts at a level, he chases, gets stopped, and the clean retest he actually wanted
 * (the 0.786 of the leg) comes without him, because the limit was never placed. A watch is that limit written
 * down without sending it: the side, where (a ratio of the current leg, or a price), the stop and target. The
 * server keeps the level on the leg as it moves, tells him when price comes near, and when it touches, records
 * what the setup would have paid. What he skipped then has a price.
 *
 * Pure: the server (server/setup-watch.ts) reads bars and the mid and asks these functions what happened. The leg
 * is a Terminal Fib (shared/terminal-rules.ts): its moving end follows each new high (low) with `stepFib`, and its
 * turn at the ratio is the touch. Stop and target are placed as a pegged order's are (`pegPrices`), and the
 * outcome is read with the journal's own `firstTouch` and `rewardToRisk`.
 */
import { firstTouch, type Candle } from "./binance";
import { rewardToRisk } from "./missed";
import { coeffName, fibAt, pegPrices, px, stepFib, type Bar, type FibState, type PegPrices, type Pt } from "./terminal-rules";

export type WatchKind = "fib" | "level";
/** live: watched (waiting for the touch, or touched and waiting for stop or target). The rest are over. */
export type WatchStatus = "live" | "done" | "expired" | "stopped";
export type WatchPhase = "waiting" | "touched";

export interface WatchParams {
  long: boolean;
  kind: WatchKind;
  /** fib: the level of the leg, 0.786 by default. */
  ratio: number | null;
  /** level: the price. */
  price: number | null;
  /** fib: the stop and target as the leg's own levels (1 is where the leg started, 0 its extreme). */
  stopCoeff: number | null;
  targetCoeff: number | null;
  /** level: the stop and target as a distance from the entry (positive). */
  stopOff: number | null;
  targetOff: number | null;
  /** Told once when price comes within this many R of the entry. */
  nearR: number;
  /** ms: over, untouched, at this time. */
  expires: number;
}

export interface WatchState {
  phase: WatchPhase;
  /** fib: the leg, following. Frozen at the touch. */
  leg: FibState | null;
  /** Where the limit would be now (at the touch: where it was touched). */
  entry: number | null;
  stop: number | null;
  target: number | null;
  /** Told it is near. */
  near: boolean;
  touchedAt: number | null;
  /** The last bar already read for the outcome (ms): bars up to it are not read again. */
  through: number;
  /** The setup's result in R: the target's R when it got there first, −1 when the stop did. */
  r: number | null;
  result: "won" | "lost" | null;
  resolvedAt: number | null;
  /** Whether he had a trade on it at the touch (from the journal); null until touched. */
  taken: boolean | null;
}

export const DEFAULT_RATIO = 0.786;
export const DEFAULT_HOURS = 48;
export const DEFAULT_NEAR_R = 0.5;
/** On the leg: the stop where it started, the target at its extreme. */
export const DEFAULT_STOP_COEFF = 1;
export const DEFAULT_TARGET_COEFF = 0;
/** A touched setup that reaches neither level in this long is closed at price then. */
export const OUTCOME_MAX_MS = 7 * 86_400_000;

const market = (coin: string) => coin.replace(/^.*:/, "");

/* ------------------------------- the leg ------------------------------- */

/**
 * A leg read off bars when no Fib is drawn: for a long, the highest high and the lowest low before it (an upward
 * leg); for a short, the lowest low and the highest high before it. Null when the bars make no leg.
 */
export function autoLeg(bars: Bar[], long: boolean): { a: Pt; b: Pt } | null {
  if (bars.length < 2) return null;
  let ext = 0;
  for (let i = 1; i < bars.length; i++) if (long ? bars[i].h > bars[ext].h : bars[i].l < bars[ext].l) ext = i;
  let start = 0;
  for (let i = 1; i <= ext; i++) if (long ? bars[i].l < bars[start].l : bars[i].h > bars[start].h) start = i;
  const a = { t: bars[start].t, p: long ? bars[start].l : bars[start].h };
  const b = { t: bars[ext].t, p: long ? bars[ext].h : bars[ext].l };
  if (!(a.p > 0) || !(b.p > 0) || a.p === b.p || a.t > b.t) return null;
  return { a, b };
}

/** Whether a leg suits the side: a long retests an upward leg, a short a downward one. */
export const legFits = (leg: { a: Pt; b: Pt }, long: boolean) => (long ? leg.b.p > leg.a.p : leg.b.p < leg.a.p);

/* ------------------------------- prices ------------------------------- */

/** Where the limit, its stop and its target are now: on the leg, or at the price. Null when they make no trade. */
export function watchPrices(p: WatchParams, leg: Pick<FibState, "a" | "b"> | null): PegPrices | null {
  if (p.kind === "fib") {
    if (!leg || p.ratio == null || !legFits(leg, p.long)) return null;
    return pegPrices({ long: p.long, stopOff: null, targetOff: null, stopCoeff: p.stopCoeff, targetCoeff: p.targetCoeff }, fibAt(leg, p.ratio), leg);
  }
  if (p.price == null) return null;
  return pegPrices({ long: p.long, stopOff: p.stopOff, targetOff: p.targetOff, stopCoeff: null, targetCoeff: null }, p.price);
}

/** How far price is from the entry, in R (the entry to the stop); null without prices. */
export function distR(s: Pick<WatchState, "entry" | "stop">, mid: number | null): number | null {
  if (s.entry == null || s.stop == null || mid == null || !Number.isFinite(mid)) return null;
  const risk = Math.abs(s.entry - s.stop);
  return risk > 0 ? Math.abs(mid - s.entry) / risk : null;
}

export function newWatchState(p: WatchParams, leg: FibState | null): WatchState {
  const at = watchPrices(p, leg);
  return { phase: "waiting", leg, entry: at?.entry ?? null, stop: at?.stop ?? null, target: at?.target ?? null, near: false, touchedAt: null, through: leg?.through ?? 0, r: null, result: null, resolvedAt: null, taken: null };
}

/* ------------------------------- a pass ------------------------------- */

export type WatchEvent = { kind: "near"; dist: number } | { kind: "touched"; at: number; price: number } | { kind: "won" | "lost"; at: number; r: number } | { kind: "expired" } | { kind: "closed"; r: number };

/** The R of a trade from `entry` with its stop at `stop`, closed at `price`. */
const rAtPrice = (long: boolean, entry: number, stop: number, price: number) => ((price - entry) * (long ? 1 : -1)) / Math.abs(entry - stop);

/**
 * The result once touched, from the bars after the touch: the target first pays its R, the stop first is −1, and
 * a bar that holds both counts as the stop (the honest counterfactual, as missed trades are scored).
 */
function resolve(p: WatchParams, s: WatchState, bars: Bar[], mid: number | null, now: number, barMs: number): { state: WatchState; events: WatchEvent[] } {
  if (s.entry == null || s.stop == null) return { state: s, events: [] };
  const after = bars.filter((b) => b.t > s.through && b.h >= b.l);
  const touch = firstTouch(after as unknown as Candle[], { direction: p.long ? "long" : "short", stop: s.stop, target: s.target ?? null });
  if (touch.verdict === "target_first") {
    const r = rewardToRisk(s.entry, s.stop, s.target) ?? 0;
    return { state: { ...s, result: "won", r, resolvedAt: touch.at }, events: [{ kind: "won", at: touch.at, r }] };
  }
  if (touch.verdict === "stop_first" || touch.verdict === "ambiguous") return { state: { ...s, result: "lost", r: -1, resolvedAt: touch.at }, events: [{ kind: "lost", at: touch.at, r: -1 }] };
  // Without a target only the stop ends it; in the end it is closed at price.
  if (s.target == null) {
    const hit = after.find((b) => (p.long ? b.l <= s.stop! : b.h >= s.stop!));
    if (hit) return { state: { ...s, result: "lost", r: -1, resolvedAt: hit.t }, events: [{ kind: "lost", at: hit.t, r: -1 }] };
  }
  let through = s.through;
  for (const b of after) if (b.t + barMs <= now) through = Math.max(through, b.t);
  const next = { ...s, through };
  if (s.touchedAt != null && now - s.touchedAt >= OUTCOME_MAX_MS && mid != null && Number.isFinite(mid)) {
    const r = rAtPrice(p.long, s.entry, s.stop, mid);
    return { state: { ...next, result: r >= 0 ? "won" : "lost", r, resolvedAt: now }, events: [{ kind: "closed", r }] };
  }
  return { state: next, events: [] };
}

/**
 * One pass of a watch over the bars since the last (one-minute bars in time order; the mid may close the list as a
 * bar at `now`). Waiting, a fib leg follows its extreme; the touch is price reaching the level (on a fib, the leg's
 * turn at the ratio, so the level is where it stood on the leg as it was then). Once touched, the leg is frozen and
 * the bars after the touch say which came first, stop or target. Untouched by `expires`, it is over.
 */
export function stepWatch(p: WatchParams, s: WatchState, bars: Bar[], mid: number | null, now: number, barMs = 60_000): { state: WatchState; events: WatchEvent[]; status: WatchStatus } {
  if (s.phase === "touched") {
    const out = resolve(p, s, bars, mid, now, barMs);
    return { ...out, status: out.state.result ? "done" : "live" };
  }
  const events: WatchEvent[] = [];
  let state: WatchState = s;
  let touchAt: number | null = null;
  if (p.kind === "fib") {
    if (!s.leg || p.ratio == null) return { state: s, events, status: "live" };
    // Live: the turn is the touch of his level, told when price gets there, not when the minute closes.
    const out = stepFib(s.leg, { follow: true, until: p.ratio }, [], bars, now, barMs, true);
    const ret = out.events.find((e): e is Extract<typeof e, { kind: "retraced" }> => e.kind === "retraced");
    if (ret) {
      // The leg as it stood at the touch: its start, and the extreme it had followed to (the turn's new start).
      const turned = out.events.find((e): e is Extract<typeof e, { kind: "turned" }> => e.kind === "turned");
      const leg: FibState = { ...s.leg, b: turned ? turned.a : out.state.a, following: false, through: ret.at, retraced: { t: ret.at, p: ret.price } };
      const at = watchPrices(p, leg);
      state = { ...s, leg, entry: at?.entry ?? ret.price, stop: at?.stop ?? s.stop, target: at?.target ?? null };
      touchAt = ret.at;
    } else {
      const at = watchPrices(p, out.state);
      state = { ...s, leg: out.state, entry: at?.entry ?? s.entry, stop: at?.stop ?? s.stop, target: at?.target ?? s.target };
    }
  } else if (s.entry != null) {
    const hit = bars.find((b) => b.t > s.through && b.h >= b.l && (p.long ? b.l <= s.entry! : b.h >= s.entry!));
    let through = s.through;
    for (const b of bars) if (b.t + barMs <= now && (!hit || b.t < hit.t)) through = Math.max(through, b.t);
    state = { ...s, through };
    if (hit) touchAt = hit.t;
  }
  if (touchAt != null && state.entry != null) {
    events.push({ kind: "touched", at: touchAt, price: state.entry });
    state = { ...state, phase: "touched", touchedAt: touchAt, through: touchAt };
    // The bar that touched and also reached the stop: lost (which came first inside it is not known, and the
    // honest reading is the stop). Its run to the target is not counted: that may have come before the touch.
    const tb = bars.find((b) => b.t === touchAt);
    if (tb && state.stop != null && (p.long ? tb.l <= state.stop : tb.h >= state.stop)) {
      state = { ...state, result: "lost", r: -1, resolvedAt: touchAt };
      return { state, events: [...events, { kind: "lost", at: touchAt, r: -1 }], status: "done" };
    }
    const out = resolve(p, state, bars, mid, now, barMs);
    return { state: out.state, events: [...events, ...out.events], status: out.state.result ? "done" : "live" };
  }
  if (now >= p.expires) return { state, events: [{ kind: "expired" }], status: "expired" };
  const d = distR(state, mid);
  if (!state.near && d != null && d <= p.nearR) {
    state = { ...state, near: true };
    events.push({ kind: "near", dist: d });
  }
  return { state, events, status: "live" };
}

/* ------------------------------- taken or skipped ------------------------------- */

const baseOf = (s: string) =>
  s
    .toUpperCase()
    .replace(/^.*:/, "")
    .replace(/[-/ ]?(USDT|USDC|USD|PERP)$/, "")
    .replace(/[-/ ]/g, "");

/**
 * Whether he had a trade on the setup: the same market and side, opened (or placed) between the watch and a little
 * after the touch, its entry within 1R of the level. A plan never sent is not taking it.
 */
export function tookIt(
  trades: { symbol: string; direction: string; entryPrice: number; entryTime: string; status: string; cancelReason?: string | null }[],
  w: { coin: string; long: boolean; entry: number; stop: number; from: number; touchedAt: number },
): boolean {
  const risk = Math.abs(w.entry - w.stop);
  const until = w.touchedAt + 2 * 3_600_000;
  return trades.some((t) => {
    if (baseOf(t.symbol) !== baseOf(w.coin) || t.direction !== (w.long ? "long" : "short")) return false;
    if (t.status === "cancelled" && t.cancelReason === "never_placed") return false;
    const at = Date.parse(t.entryTime);
    if (!Number.isFinite(at) || at < w.from - 60_000 || at > until) return false;
    return Math.abs(t.entryPrice - w.entry) <= risk;
  });
}

/* ------------------------------- the list ------------------------------- */

/** "watch · long 0.786", "watch · short 101.5": the name on the chart. */
export function watchName(p: Pick<WatchParams, "long" | "kind" | "ratio" | "price">): string {
  return `watch · ${p.long ? "long" : "short"} ${p.kind === "fib" && p.ratio != null ? coeffName(p.ratio) : p.price != null ? px(p.price) : ""}`.trim();
}

/** "+3.7R", "−1R": a result. */
export const rText = (r: number) => `${r >= 0 ? "+" : "−"}${Math.abs(r) < 10 ? Number(Math.abs(r).toFixed(1)) : Math.round(Math.abs(r))}R`;

/**
 * The one figure of a watch in the list: how far price is from the level (in R) while waiting, "in" once touched
 * and running, the result when done, "expired" or "stopped" otherwise.
 */
export function watchFigure(status: WatchStatus, s: Pick<WatchState, "phase" | "entry" | "stop" | "r">, mid: number | null): string {
  if (s.r != null) return rText(s.r);
  if (status === "expired") return "expired";
  if (status === "stopped") return "stopped";
  if (s.phase === "touched") return "in";
  const d = distR(s, mid);
  return d == null ? "" : `${d < 10 ? d.toFixed(1) : Math.round(d)}R`;
}

/**
 * What the skipped limits cost: the R the setups he did not take would have paid (forgone), the losses he was
 * spared (avoided, as a positive number), and the two together. Only resolved, untaken watches count.
 */
export function missedR(ws: { status: WatchStatus; state: Pick<WatchState, "r" | "taken"> }[]): { forgone: number; avoided: number; net: number; count: number } {
  let forgone = 0;
  let avoided = 0;
  let count = 0;
  for (const w of ws) {
    if (w.state.r == null || w.state.taken !== false) continue;
    count++;
    if (w.state.r > 0) forgone += w.state.r;
    else avoided -= w.state.r;
  }
  return { forgone, avoided, net: forgone - avoided, count };
}

/* ------------------------------- Telegram ------------------------------- */

const sideName = (p: Pick<WatchParams, "long" | "kind" | "ratio" | "price">) => watchName(p).replace(/^watch · /, "");

export const nearText = (coin: string, p: WatchParams, s: WatchState, dist: number, mid: number | null) =>
  `${market(coin)} ${sideName(p)}: ${dist.toFixed(1)}R from the limit at ${s.entry != null ? px(s.entry) : "?"}${mid != null ? ` (now ${px(mid)})` : ""}. Not placed.${s.stop != null ? `\nstop ${px(s.stop)}` : ""}${s.target != null ? ` target ${px(s.target)}` : ""}`;

export const touchText = (coin: string, p: WatchParams, price: number) => `${market(coin)} ${sideName(p)}: touched ${px(price)}.`;

export const resultText = (coin: string, p: WatchParams, s: WatchState) =>
  `${market(coin)} ${sideName(p)}: ${s.r != null ? rText(s.r) : ""}${s.taken === false ? " (not taken)" : s.taken ? " (taken)" : ""}.`;

