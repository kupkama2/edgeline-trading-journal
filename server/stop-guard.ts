/**
 * No open position is left without a stop.
 *
 * Each tracker pass hands over the Hyperliquid positions it read and whether a
 * stop rests on the book for each. One without a stop for longer than a short
 * grace (an order and its stop go out a moment apart) is put right: the stop
 * the journal holds for that trade is placed, reduce-only, for the whole
 * position. The owner is told on Telegram either way: what was placed, or why
 * nothing could be (no key, no stop known, price already through it, the venue
 * refused). Told once per bare spell, and again when a stop is back.
 *
 * Runs inside the tracker's pass, which already holds the terminal lock, so it
 * never races a stop being moved by hand.
 */
import type { AccountSettings } from "@shared/schema";
import { hlCancelAction, hlExitOrder, hlOrderAction, hlPrice, hlStatusWord } from "@shared/hl-orders";
import { oneExitFor, type HlOpenOrder } from "@shared/hyperliquid";
import type { DatabaseStorage } from "./storage";
import { open } from "./secrets";
import { hlExchange, hlMarket } from "./hl-trade";
import { tellOwner } from "./telegram";
import { planLines } from "./alert-chart";
import { fmtPrice, said as saidIn } from "./words";

/** How long a position may sit without a stop before the guard acts. */
export const STOP_GRACE_MS = 30_000;
/** After a placement that did not hold, how long before it is tried again. */
const RETRY_MS = 5 * 60_000;

export interface GuardPosition {
  coin: string;
  long: boolean;
  size: number;
  /** Its stops close all of it. */
  hasStop: boolean;
  /** Its stops close only a part of it: the rest is bare. */
  partStop?: boolean;
  /** The journal's stop for this trade (its current one), when the trade is tracked. */
  stop: number | null;
  tradeId: number | null;
  /** One leg of a pair trade (a long and a short opened together through a pair interface): hedged by the other, no stop asked of it. */
  paired?: boolean;
  /** The trade is a set (limits placed together): it keeps one stop and one target for the whole position. */
  inSet?: boolean;
  /** Its stops and targets on the book, for merging a set's. */
  stops?: HlOpenOrder[];
  targets?: HlOpenOrder[];
}

interface Bare {
  since: number;
  told: boolean;
  triedAt: number | null;
}
const bare = new Map<string, Bare>();

/** For tests. */
export const resetStopGuard = () => bare.clear();

const fmt = fmtPrice;
const said = (err: unknown) => saidIn(err, 200);

export async function guardStops(s: DatabaseStorage, acct: AccountSettings, userId: number, positions: GuardPosition[], mids: Record<string, number>, now = Date.now()): Promise<void> {
  const prefix = `${userId}:${acct.name}:`;
  const live = new Set<string>();
  for (const p of positions) {
    if (!(p.size > 0)) continue;
    const key = `${prefix}${p.coin}:${p.long ? "L" : "S"}`;
    live.add(key);
    const name = `${p.coin.replace(/^[^:]+:/, "")} ${p.long ? "long" : "short"}`;
    const was = bare.get(key);
    if (p.paired && !p.hasStop) {
      // Nothing is placed and nothing is said: the other leg is its hedge. Bare again if that leg goes.
      bare.delete(key);
      continue;
    }
    if (p.hasStop) {
      if (p.inSet) for (const want of ["sl", "tp"] as const) await mergeExits(s, acct, p, want, mids[p.coin], now).catch((err) => console.error(`[stop-guard] merging ${name} ${want}: ${said(err)}`));
      if (was?.told) await tellOwner(userId, `✅ ${name}: stop back on (${acct.name}).`, { coin: p.coin }).catch(() => false);
      bare.delete(key);
      continue;
    }
    const b: Bare = was ?? { since: now, told: false, triedAt: null };
    bare.set(key, b);
    if (now - b.since < STOP_GRACE_MS) continue;
    if (b.triedAt != null && now - b.triedAt < RETRY_MS) continue;
    b.triedAt = now;

    const mid = Number.isFinite(mids[p.coin]) ? mids[p.coin] : null;
    let why: string | null = null;
    if (p.stop == null || !(p.stop > 0)) why = "no stop known for it";
    // Without a price the stop cannot be checked, and one already through would close the position at market.
    else if (mid == null) why = "the venue gave no price to check the stop against";
    else if (p.long ? p.stop >= mid : p.stop <= mid) why = `price ${fmt(mid)} is already through the stop ${fmt(p.stop)}`;
    else if (!acct.hlAgentKey) why = "no API key saved";
    let placed: number | null = null;
    if (!why) {
      try {
        const key2 = open(acct.hlAgentKey!);
        if (!key2) throw new Error("the stored key could not be opened");
        const m = await hlMarket(p.coin);
        const px = hlPrice(p.stop!, m.szDecimals);
        const action = hlOrderAction([hlExitOrder(m.asset, p.long, px, p.size, "sl", m.szDecimals)], "positionTpsl");
        const at = new Date(now).toISOString();
        let res: any;
        try {
          res = await hlExchange(key2, action);
          await s.logTerminal({ at, account: acct.name, action: "stop-guard", tradeId: p.tradeId, request: JSON.stringify(action), response: JSON.stringify(res ?? null).slice(0, 4000), ok: true });
        } catch (err) {
          await s.logTerminal({ at, account: acct.name, action: "stop-guard", tradeId: p.tradeId, request: JSON.stringify(action), response: said(err), ok: false });
          throw err;
        }
        const st: unknown[] = Array.isArray(res?.data?.statuses) ? res.data.statuses : [];
        const bad = st.map(hlStatusWord).find((w) => !w.ok);
        if (!st.length) throw new Error("the venue did not say whether it took it");
        if (bad) throw new Error(`refused: ${bad.text}`);
        placed = px;
      } catch (err) {
        why = `placing it failed: ${said(err)}`;
      }
    }
    const mins = Math.max(1, Math.round((now - b.since) / 60_000));
    const text =
      placed != null
        ? `🛑 ${name} ${p.partStop ? "had a stop on only part of it" : "had no stop"} (${acct.name}, ${mins}m). Stop placed at ${fmt(placed)}.`
        : `🚨 ${name} ${p.partStop ? "has a stop on ONLY PART of it" : "has NO STOP"} (${acct.name}, ${mins}m): ${why}. Set one now.`;
    // Told once a spell, unless placing just failed again or it was placed: each of those is news.
    if (!b.told || placed != null || why?.startsWith("placing")) await tellOwner(userId, text, { coin: p.coin, draw: () => ({ lines: planLines({ stop: placed }), now: mid }) }).catch(() => false);
    b.told = placed == null;
    console.error(`[stop-guard] ${text}`);
  }
  // Positions gone: forgotten.
  for (const k of Array.from(bare.keys())) if (k.startsWith(prefix) && !live.has(k)) bare.delete(k);
}

const exchangeLogged = async (s: DatabaseStorage, acct: AccountSettings, key: string, tradeId: number | null, action: object, now: number) => {
  const at = new Date(now).toISOString();
  try {
    const res: any = await hlExchange(key, action as any);
    await s.logTerminal({ at, account: acct.name, action: "one-stop", tradeId, request: JSON.stringify(action), response: JSON.stringify(res ?? null).slice(0, 4000), ok: true });
    const st: unknown[] = Array.isArray(res?.data?.statuses) ? res.data.statuses : [];
    if (!st.length) throw new Error("the venue did not say whether it took it");
    const bad = st.map(hlStatusWord).find((w) => !w.ok);
    if (bad) throw new Error(`refused: ${bad.text}`);
  } catch (err) {
    await s.logTerminal({ at, account: acct.name, action: "one-stop", tradeId, request: JSON.stringify(action), response: said(err), ok: false }).catch(() => {});
    throw err;
  }
};

/**
 * A set's fills each brought their own stop and target: each kind becomes one order for the whole position. The
 * whole-position order goes on first and only then are the others cancelled, so the position is never bare.
 * Quiet: nothing is sent to the owner, the prices are the same.
 */
async function mergeExits(s: DatabaseStorage, acct: AccountSettings, p: GuardPosition, want: "sl" | "tp", mid: number | undefined, now: number) {
  const plan = oneExitFor((want === "sl" ? p.stops : p.targets) ?? [], p.long, want);
  if (!plan || !acct.hlAgentKey) return;
  const key = open(acct.hlAgentKey);
  if (!key) return;
  const m = await hlMarket(p.coin);
  if (plan.keep == null) {
    // One already through the price would close the position at once: those are left as they are.
    if (mid == null || !Number.isFinite(mid)) return;
    const through = want === "sl" ? (p.long ? plan.px >= mid : plan.px <= mid) : p.long ? plan.px <= mid : plan.px >= mid;
    if (through) return;
    await exchangeLogged(s, acct, key, p.tradeId, hlOrderAction([hlExitOrder(m.asset, p.long, plan.px, p.size, want, m.szDecimals)], "positionTpsl"), now);
  }
  if (plan.cancel.length) await exchangeLogged(s, acct, key, p.tradeId, hlCancelAction(plan.cancel.map((oid) => ({ asset: m.asset, oid }))), now);
}
