/**
 * Terminal rules on the server: a watcher beside the price alerts, and the routes that arm and stop rules.
 *
 * What each rule does, and every decision on it, is in shared/terminal-rules.ts; this file reads prices, bars and
 * the journal, asks those functions, and acts through server/terminal-hl.ts (the one place orders leave), which
 * logs every venue call. Each firing is also logged here ("rule-fired", "rule-stopped") in the terminal log.
 *
 * SAFETY. Nothing here places an order on its own: a pegged order is placed once, from the owner's confirm on
 * the create route, and only re-priced after that. Every route that arms a rule needs `confirm: true`. A
 * re-price the venue refuses leaves the order where it was, stops the peg, and says so on Telegram.
 *
 * ASLEEP. The watcher runs only while the server is up: on Render's free plan it sleeps after about 15 minutes
 * without a visit, and a rule then does nothing until the next visit wakes it. A Fib's bars are read back from
 * where it left off (up to a day), so following and alerts catch up; a cancel or a re-price acts on price now.
 */
import type { Express, NextFunction, Request, Response } from "express";
import { and, asc, desc, eq, gte, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { terminalRules, type TerminalRuleRow } from "@shared/schema";
import {
  planLine,
  px,
  whenDead,
  whenDue,
  whenText,
  fibAlertText,
  fibAt,
  newFibState,
  pegDecision,
  pegPrices,
  pegVoid,
  pegVoidText,
  pegRefusedText,
  ruleLine,
  stepFib,
  vwapBar,
  vwapOf,
  vwapStart,
  type Action,
  type PlanSpec,
  type TradeRef,
  type Trigger,
  type WhenParams,
  type FibAlertParams,
  type FibParams,
  type FibState,
  type Pt,
  type PegSource,
  type PeggedParams,
  type PeggedState,
  type RuleKind,
  type RuleRow,
  type RuleStatus,
} from "@shared/terminal-rules";
import { alertSide } from "@shared/telegram-text";
import { hlPendingKey, splitHlAsset } from "@shared/hyperliquid";
import { db, storageFor } from "./storage";
import { fetchAllMids, readHlCandles } from "./hyperliquid";
import { liveBars } from "./bar-store";
import { seriesKey, streamOf } from "./candles";
import { hlSocket } from "./hl-socket";
import { tellOwner, telegramOn } from "./telegram";
import { LINE, planLines, type AlertChart } from "./alert-chart";
import { hlMarket } from "./hl-trade";
import { cancelForRule, cancelOidFor, orderStateFor, repriceForRule, sendPlanFor } from "./terminal-hl";
import { cleanEntryContext } from "@shared/entry-context";
import { said as saidIn } from "./words";

const said = (err: unknown) => saidIn(err, 400);
const iso = (t = Date.now()) => new Date(t).toISOString();
const dexOf = (coin: string) => splitHlAsset(coin).dex ?? "";

export type Rule = RuleRow & { userId: number; tradeId: number | null; endedAt: string | null };
export function asRule(r: TerminalRuleRow): Rule {
  const json = (s: string) => {
    try {
      return JSON.parse(s);
    } catch {
      return {};
    }
  };
  return { ...r, kind: r.kind as RuleKind, status: r.status as RuleStatus, params: json(r.params), state: json(r.state) };
}

async function setRule(id: number, patch: Partial<{ state: unknown; status: RuleStatus; note: string | null; firedAt: string; endedAt: string; params: unknown }>) {
  const out: Record<string, unknown> = { ...patch };
  if (patch.state !== undefined) out.state = JSON.stringify(patch.state);
  if (patch.params !== undefined) out.params = JSON.stringify(patch.params);
  if ((patch.status === "done" || patch.status === "stopped") && !patch.endedAt) out.endedAt = iso();
  await db.update(terminalRules).set(out).where(eq(terminalRules.id, id));
}

/**
 * Ends a rule only if it is still live: a rule he stopped meanwhile keeps his word. True when it was this call
 * that ended it.
 */
async function endIfLive(id: number, status: "done" | "stopped", note: string, extra: Partial<{ state: unknown; firedAt: string }> = {}): Promise<boolean> {
  const set: Record<string, unknown> = { status, note: note.slice(0, 500), endedAt: iso() };
  if (extra.state !== undefined) set.state = JSON.stringify(extra.state);
  if (extra.firedAt) set.firedAt = extra.firedAt;
  const out = await db.update(terminalRules).set(set).where(and(eq(terminalRules.id, id), eq(terminalRules.status, "live"))).returning({ id: terminalRules.id });
  return out.length > 0;
}
/** Writes a Fib's step only over the state it was worked out from. False when he stopped or moved it meanwhile: his word stands. */
async function keepFibStep(id: number, from: FibState, to: FibState): Promise<boolean> {
  const out = await db
    .update(terminalRules)
    .set({ state: JSON.stringify(to) })
    .where(and(eq(terminalRules.id, id), eq(terminalRules.status, "live"), eq(terminalRules.state, JSON.stringify(from))))
    .returning({ id: terminalRules.id });
  return out.length > 0;
}
/** Takes the firing of a live rule that has not fired: one pass, once. False when it was stopped or already fired. */
async function claimFire(id: number, state: unknown): Promise<boolean> {
  const out = await db
    .update(terminalRules)
    .set({ state: JSON.stringify(state), firedAt: iso() })
    .where(and(eq(terminalRules.id, id), eq(terminalRules.status, "live"), isNull(terminalRules.firedAt)))
    .returning({ id: terminalRules.id });
  return out.length > 0;
}
/** Whether he has not stopped it since this pass read it. */
async function stillLive(id: number): Promise<boolean> {
  const row = await db.select({ status: terminalRules.status }).from(terminalRules).where(eq(terminalRules.id, id));
  return row[0]?.status === "live";
}

/** A firing in the terminal log, beside the venue calls it led to. */
async function logRule(r: Rule, action: "rule-fired" | "rule-stopped" | "rule-armed" | "rule-ended", response: string, ok = true) {
  await storageFor(r.userId)
    .logTerminal({ at: iso(), account: (r.params as any)?.account ?? "rules", action, tradeId: r.tradeId, request: JSON.stringify({ rule: r.id, kind: r.kind, coin: r.coin, line: ruleLine(r) }), response: response.slice(0, 4000), ok })
    .catch((err) => console.error("[rules] log:", said(err)));
}

/* --------------------------------- reading prices --------------------------------- */

const DAY = 86_400_000;

/** The one-minute bars of a market after `after`, at most a day back. */
async function barsAfter(coin: string, after: number, now: number) {
  const from = Math.max(after + 1, now - DAY);
  const read = await readHlCandles(coin, "1m" as any, from, now, 1500);
  return read.candles.map((k) => ({ t: k.t, h: k.h, l: k.l }));
}

/**
 * The same from the venue's stream, for a Fib no order hangs on: while the stream is unbroken nothing is asked, and
 * otherwise it is read as above. Asked every 15 seconds, one alert alone took a thirteenth of the venue's minute, which
 * the charts wait for.
 */
async function streamedAfter(coin: string, after: number, now: number) {
  if (!hlSocket()) return barsAfter(coin, after, now);
  const pair = { symbol: coin, market: "futures" as const, venue: "hyperliquid" as const };
  const read = await liveBars(seriesKey(pair, "1m"), "1m", Math.max(after + 1, now - DAY), now, 1500, (from, to, _late, max, turn) => readHlCandles(coin, "1m", from, to, max, turn), { now, stream: streamOf(pair, "1m") });
  return read ? read.candles.map((k) => ({ t: k.t, h: k.h, l: k.l })) : barsAfter(coin, after, now);
}
/** A streamed bar is taken for final this long after it ended: its last trades may still be on their way, and bars a chart read are used again for 15 seconds. */
const SETTLES_MS = 20_000;

/** Bar sizes by how far back they have to reach, so a long leg is still read in one go (at most 1500 bars). */
const SPAN_BARS: [number, string][] = [
  [DAY, "1m"],
  [5 * DAY, "5m"],
  [15 * DAY, "15m"],
  [60 * DAY, "1h"],
  [240 * DAY, "4h"],
];
/**
 * Where a following Fib's moving end belongs when it is armed: the highest high since its start (the lowest low,
 * drawn downward), not the latest high, nor where it happened to be drawn if price went further. Unread, as drawn.
 */
export async function extremeSince(coin: string, a: Pt, b: Pt, now: number): Promise<Pt> {
  const iv = (SPAN_BARS.find(([span]) => now - a.t <= span) ?? [0, "1d"])[1];
  const read = await readHlCandles(coin, iv as any, a.t, now, 1500).catch(() => null);
  const up = b.p > a.p;
  let best = b;
  for (const k of read?.candles ?? []) {
    if (k.t < a.t) continue;
    if (up ? k.h > best.p : k.l < best.p) best = { t: k.t, p: up ? k.h : k.l };
  }
  return best;
}

const vwaps = new Map<string, { at: number; v: number | null }>();
/** A VWAP now, as the chart draws it; read again at most once a minute per market and kind. */
async function vwapNow(coin: string, s: Extract<PegSource, { vwap: string }>, now: number): Promise<number | null> {
  const from = vwapStart(s.vwap, now, "from" in s ? s.from : undefined);
  const key = `${coin}|${s.vwap}|${from}`;
  const had = vwaps.get(key);
  if (had && now - had.at < 60_000) return had.v;
  const bar = vwapBar(from, now);
  const read = await readHlCandles(coin, bar.interval as any, from, now, 1100);
  const v = vwapOf(read.candles.map((k: any) => ({ t: k.t, h: k.h, l: k.l, c: k.c, v: k.v })), from);
  vwaps.set(key, { at: now, v });
  return v;
}

/* ------------------------------------ the watch ------------------------------------ */

let ticking = false;
let noneLive = false;
/** Bumped on every change, so a pass that read the table before a change never puts the watch to sleep. */
let changes = 0;
/** Something was armed or changed: the next tick reads the table again. */
export const rulesChanged = () => {
  changes++;
  noneLive = false;
};

export async function checkRules(now = Date.now()): Promise<void> {
  if (ticking || noneLive) return;
  ticking = true;
  const seenChanges = changes;
  const sleep = () => {
    if (changes === seenChanges) noneLive = true;
  };
  try {
    // In the order they were armed: when two rules end in one pass, the earlier one acts first, so the reason each
    // ends with does not depend on the order Postgres happens to hand rows back in.
    const rules = (await db.select().from(terminalRules).where(eq(terminalRules.status, "live")).orderBy(asc(terminalRules.id))).map(asRule);
    if (!rules.length) {
      sleep();
      return;
    }
    const mids: Record<string, number> = {};
    for (const dex of Array.from(new Set(rules.map((r) => dexOf(r.coin))))) Object.assign(mids, await fetchAllMids(dex || undefined).catch(() => ({})));
    const mid = (coin: string): number | null => (Number.isFinite(mids[coin]) ? mids[coin] : null);

    const fibs = new Map<number, FibState>();
    const shared: SharedBars = new Map();
    for (const f of rules.filter((r) => r.kind === "fib")) {
      const state = await stepOneFib(f, rules, mid(f.coin), now, shared).catch((err) => {
        console.error(`[rules] fib ${f.id}:`, said(err));
        return f.state as FibState;
      });
      fibs.set(f.id, state);
    }
    for (const r of rules.filter((x) => x.kind === "when")) await checkWhen(r, mid(r.coin), now).catch((err) => console.error(`[rules] when ${r.id}:`, said(err)));
    for (const r of rules.filter((x) => x.kind === "pegged_order")) await checkPeg(r, fibs, mid(r.coin), now).catch((err) => console.error(`[rules] peg ${r.id}:`, said(err)));
    // Only Fibs left that neither follow nor are watched: nothing to do until something is armed or changed, so the
    // table is not read every pass (which would keep the database awake for nothing).
    const idleFib = (f: Rule) =>
      !((f.state as FibState).following && (f.params as FibParams).follow) &&
      !rules.some((x) => (x.kind === "fib_alert" && (x.params as FibAlertParams).fibId === f.id) || (x.kind === "pegged_order" && "fib" in (x.params as PeggedParams).source && (x.params as any).source.fib.fibId === f.id));
    if (rules.every((x) => x.kind === "fib" && idleFib(x))) sleep();
  } catch (err: any) {
    console.error("[rules]", said(err));
  } finally {
    ticking = false;
  }
}

/** One-minute bars asked for in this pass by the Fibs nothing hangs on, by market: two on one market share the read. */
type SharedBars = Map<string, Promise<{ t: number; h: number; l: number }[]>>;
/** The minute a Fib nothing hangs on last had its bars read. */
const fibRead = new Map<number, number>();
/** Of a Fib on streamed bars: the last bar a pass has had, and the minute the last pass that moved its far end put it in. */
const fibSeen = new Map<number, { bar: number; moved: number }>();
/**
 * A streamed bar is read again for a while after it ended (SETTLES_MS). One that an earlier pass has had, from before the
 * minute price has moved the far end to since, would be measured against levels it never saw: left out.
 */
const notAgain = (id: number, bars: { t: number; h: number; l: number }[]) => {
  const seen = fibSeen.get(id);
  return seen ? bars.filter((b) => b.t > seen.bar || b.t >= seen.moved) : bars;
};

/** A Fib over the bars since its last pass: it follows, its alerts fire, and what changed is kept. */
async function stepOneFib(f: Rule, rules: Rule[], mid: number | null, now: number, shared: SharedBars): Promise<FibState> {
  const p = f.params as FibParams;
  const s = f.state as FibState;
  const alerts = rules.filter((r) => r.kind === "fib_alert" && (r.params as FibAlertParams).fibId === f.id);
  const pegged = rules.some((r) => r.kind === "pegged_order" && "fib" in (r.params as PeggedParams).source && (r.params as any).source.fib.fibId === f.id);
  // Neither following nor watched: nothing to read.
  if (!(s.following && p.follow) && !alerts.length && !pegged) return s;
  let bars: { t: number; h: number; l: number }[] = [];
  // What an order is priced from is asked of the venue itself.
  if (pegged) bars = await barsAfter(f.coin, s.through, now).catch(() => []);
  else if (alerts.length) bars = await streamedAfter(f.coin, s.through, now).catch(() => []);
  else if (mid == null || fibRead.get(f.id) !== Math.floor(now / 60_000)) {
    // Only its line on the chart moves: the price now moves it on every pass, and the bars, for a wick between two
    // passes, are read once a minute, when one has closed. Each read is a fiftieth of the venue's minute, which the
    // charts wait for.
    const key = `${f.coin} ${Math.max(s.through, now - DAY)}`;
    if (!shared.has(key)) shared.set(key, streamedAfter(f.coin, s.through, now));
    bars = [...(await shared.get(key)!.catch(() => []))];
    // Done for this minute once the bar that closed with the last one is among them.
    const minute = Math.floor(now / 60_000);
    if (bars.some((b) => b.t === (minute - 1) * 60_000)) fibRead.set(f.id, minute);
  }
  bars = notAgain(f.id, bars);
  const lastBar = bars.at(-1)?.t ?? 0;
  if (mid != null) bars.push({ t: now, h: mid, l: mid });
  const streamed = !pegged && !!hlSocket();
  const out = stepFib(
    s,
    p,
    alerts.map((a) => ({ id: a.id, from: (a.params as FibAlertParams).from, to: (a.params as FibAlertParams).to, armedAt: Date.parse(a.armedAt) })),
    bars,
    streamed ? now - SETTLES_MS : now,
  );
  if (JSON.stringify(out.state) !== JSON.stringify(s) && !(await keepFibStep(f.id, s, out.state))) {
    // Nothing of this step counts: what is pegged to it follows the ends he set.
    const [kept] = await db.select({ state: terminalRules.state }).from(terminalRules).where(eq(terminalRules.id, f.id));
    return kept?.state ? (JSON.parse(kept.state) as FibState) : s;
  }
  const had = fibSeen.get(f.id);
  const moved = out.events.some((e) => e.kind === "moved") ? Math.floor(out.state.b.t / 60_000) * 60_000 : (had?.moved ?? 0);
  if (streamed) fibSeen.set(f.id, { bar: Math.max(lastBar, had?.bar ?? 0), moved });
  else fibSeen.delete(f.id);
  for (const e of out.events) {
    if (e.kind === "broken") await logRule(f, "rule-fired", `price went past its start at ${s.a.p}: held`);
    if (e.kind !== "alert") continue;
    const a = alerts.find((x) => x.id === e.id)!;
    // One he stopped meanwhile keeps his word.
    if (!(await endIfLive(a.id, "done", `at ${e.price}`, { firedAt: iso(), state: { price: e.price, at: e.at } }))) continue;
    await logRule(a, "rule-fired", `into the fib at ${e.price}`);
    await tellOwner(a.userId, fibAlertText(a.coin, a.params as FibAlertParams, e.price, e.at, mid, now), { coin: a.coin, draw: () => ({ lines: bandOf(out.state, a.params as FibAlertParams), since: out.state.a.t, now: mid }) });
  }
  return out.state;
}

/** The levels of a Fib alert as they stood when it was reached. */
const bandOf = (f: FibState, p: FibAlertParams) => Array.from(new Set([p.from, p.to])).map((c) => ({ price: fibAt(f, c), color: LINE.alert, label: String(c) }));
/** The prices a rule waited for, and its orders once all of them are placed: one that is not there is never drawn. */
export function whenChart(r: Pick<Rule, "coin" | "params">, mid: number | null, did: string[] = []): AlertChart {
  return {
    coin: r.coin,
    draw: () => {
      const p = r.params as WhenParams;
      const at = p.if.flatMap((x) => ("price" in x ? [{ price: x.price, color: LINE.alert, label: "WHEN" }] : []));
      const sent = p.then.filter((a) => "place" in a).length;
      const placed = sent > 0 && did.filter((x) => x.startsWith("placed ")).length === sent;
      return { lines: [...at, ...(placed ? p.then : []).flatMap((a) => ("place" in a ? planLines(a.place) : []))], now: mid };
    },
  };
}

/** A trade as a rule sees it; `gone`: read from the venue, the journal has no trade for it (its outcome is unknown). */
type Seen = { status: string; direction: string; entryPrice: number; exitPrice?: number | null; gone?: boolean };
const PENDING_RE = /^hl-order:(.+):(\d+)$/;

/**
 * Trades the rule names. By id from the journal; one known only by its order id is looked up by the key the
 * tracker writes it under, and kept once found. Where the journal has nothing (an order that filled at once and
 * was written under its fill, or a waiting trade deleted because it filled and closed between two passes), the
 * venue says whether the order rests, filled or went: never read as "can no longer happen" for want of a row.
 */
async function tradesOf(r: Rule): Promise<{ p: WhenParams; find: (ref: TradeRef) => Seen | null }> {
  const s = storageFor(r.userId);
  const p = r.params as WhenParams;
  const refs: TradeRef[] = [...p.if.flatMap((t) => ("trade" in t ? [t.trade] : [])), ...p.then.flatMap((a) => ("cancel" in a ? [a.cancel] : []))];
  const seen = new Map<TradeRef, Seen>();
  let changed = false;
  let all: Awaited<ReturnType<typeof s.listTrades>> | null = null;
  const venue = async (ref: TradeRef, journalHadIt: boolean): Promise<Seen> => {
    const blank = { direction: "", entryPrice: NaN, gone: true };
    try {
      const at = await orderStateFor(r.userId, ref.account, r.coin, ref.oid!, Date.parse(r.armedAt) - 60_000);
      if (at === "resting") return { ...blank, status: "pending" };
      if (at === "gone") return { ...blank, status: "cancelled" };
      // Filled: a trade deleted from the journal had also closed; one never written may still be open.
      return { ...blank, status: journalHadIt ? "closed" : "open" };
    } catch {
      // The venue did not answer: still waiting, as far as this pass can tell.
      return { ...blank, status: "pending" };
    }
  };
  for (const ref of refs) {
    if (seen.has(ref)) continue;
    if (ref.id == null && ref.oid != null) {
      all ??= await s.listTrades();
      const t = all.find((x) => x.externalId === hlPendingKey(ref.account, ref.oid!));
      if (t) {
        ref.id = t.id;
        changed = true;
      }
    }
    if (ref.id != null) {
      const t = await s.getTrade(ref.id);
      if (t) {
        // Its order id, kept while it is known: the trade may be gone by the next pass.
        const m = PENDING_RE.exec(t.externalId ?? "");
        if (ref.oid == null && m && m[1] === ref.account) {
          ref.oid = Number(m[2]);
          changed = true;
        }
        seen.set(ref, t as any);
      } else if (ref.oid != null) seen.set(ref, await venue(ref, true));
      // Deleted with no order id kept: the tracker deletes a waiting trade only once it filled and closed.
      else seen.set(ref, { status: "closed", direction: "", entryPrice: NaN, gone: true });
    } else if (ref.oid != null) seen.set(ref, await venue(ref, false));
  }
  if (changed) await setRule(r.id, { params: p });
  return { p, find: (ref) => seen.get(ref) ?? null };
}

/**
 * A conditional rule: once a condition fired, its actions are done in order and each is kept as done, so a pass
 * that dies half way never repeats one (an order is never placed twice). A cancel the venue refused is tried again
 * on the next two passes, then given up and told; a place is tried once, whatever it answered.
 */
async function checkWhen(r: Rule, mid: number | null, now: number) {
  const got = await tradesOf(r);
  let p = got.p;
  const find = got.find;
  const st = (r.state ?? {}) as { fired?: string; done?: number[]; did?: string[]; tries?: number };
  const ctx = { mid, now, trade: find };
  if (!st.fired) {
    // A trade it waits on filled, but its end cannot be read (the journal has no row for it): that condition can no
    // longer fire, so it is left out and he is told once. With no other condition left, the rule stops.
    const isBlind = (tr: (typeof p.if)[number]) => {
      if (!("trade" in tr) || tr.on === "filled") return false;
      const t = find(tr.trade);
      return !!t?.gone && (t.status === "open" || (t.status === "closed" && tr.on !== "closed"));
    };
    const blind = p.if.filter(isBlind);
    if (blind.length) {
      const note = `${blind.map((b) => (b as any).trade.what).join(", ")} filled, but how it ended cannot be read`;
      const rest = p.if.filter((tr) => !isBlind(tr));
      if (!rest.length) {
        if (await endIfLive(r.id, "stopped", `${note}: nothing done`)) {
          await logRule(r, "rule-stopped", `${note}: nothing done`, false);
          await tellOwner(r.userId, whenText(r.coin, `${note}: nothing done`, ["Look at the venue and arm it again if it still matters."]), whenChart(r, mid));
        }
        return;
      }
      if ((st as any).blindTold !== note) {
        (st as any).blindTold = note;
        await setRule(r.id, { state: st });
        await tellOwner(r.userId, whenText(r.coin, `${note}: that condition is left out, the others still stand`, []), whenChart(r, mid));
      }
      p = { ...p, if: rest };
    }
    const dead = whenDead(p, ctx);
    if (dead) {
      if (await endIfLive(r.id, "done", dead)) await logRule(r, "rule-ended", dead);
      return;
    }
    const why = whenDue(p, ctx);
    if (!why) return;
    st.fired = why;
    st.done = [];
    st.did = [];
    // Claimed in one statement: a rule he stopped a moment ago does not fire.
    if (!(await claimFire(r.id, st))) return;
    await logRule(r, "rule-fired", why);
  }
  const done = new Set(st.done ?? []);
  const did = st.did ?? [];
  let failed = false;
  for (let i = 0; i < p.then.length; i++) {
    if (done.has(i)) continue;
    const a: Action = p.then[i];
    if ("place" in a) {
      // Stopped while this pass was busy: nothing more goes out.
      if (!(await stillLive(r.id))) {
        did.push(`NOT placed ${planLine(a.place)}: the rule was stopped`);
        done.add(i);
        continue;
      }
      // Marked before it is sent: an order whose answer was lost must not go twice.
      done.add(i);
      await setRule(r.id, { state: { ...st, done: Array.from(done), did } });
      try {
        const out = await sendPlanFor(r.userId, a.place);
        did.push(`placed ${planLine({ long: a.place.long, entry: out.entry, stop: out.stop, target: out.target })}, size ${out.size}`);
      } catch (err) {
        did.push(`NOT placed ${planLine(a.place)}: ${said(err).slice(0, 200)}`);
      }
      continue;
    }
    const ref = a.cancel;
    const t = find(ref);
    try {
      if (t && t.status !== "pending") did.push(`${ref.what} already ${t.status === "open" ? "filled" : t.status}`);
      else {
        const out = ref.id != null ? await cancelForRule(r.userId, ref.id) : ref.oid != null ? await cancelOidFor(r.userId, ref.account, r.coin, ref.oid) : "gone";
        did.push(out === "cancelled" ? `cancelled ${ref.what}` : `${ref.what} was not on the book: it may have filled`);
      }
      done.add(i);
    } catch (err) {
      failed = true;
      did.push(`cancel of ${ref.what} failed: ${said(err).slice(0, 200)}`);
    }
  }
  const tries = (st.tries ?? 0) + (failed ? 1 : 0);
  if (failed && tries < 3) {
    // Only the failures' words are dropped: the next pass says them again, or what it did instead.
    await setRule(r.id, { state: { ...st, done: Array.from(done), did: did.filter((x) => !/ failed: /.test(x)), tries } });
    return;
  }
  // His stop, if it came meanwhile, stays; what was done is still logged and told.
  await endIfLive(r.id, failed ? "stopped" : "done", did.join("; "), { state: { ...st, done: Array.from(done), did, tries } });
  await logRule(r, failed ? "rule-stopped" : "rule-fired", did.join("; "), !failed);
  await tellOwner(r.userId, whenText(r.coin, st.fired!, failed ? [...did, "Look at the venue."] : did), whenChart(r, mid, did));
}

async function checkPeg(r: Rule, fibs: Map<number, FibState>, mid: number | null, now: number) {
  const p = r.params as PeggedParams;
  const st = r.state as PeggedState & { oid?: number };
  const s = storageFor(r.userId);
  // The order went out before the tracker had written its trade: found by its order id.
  let tradeId = st.tradeId;
  if (tradeId == null && st.oid != null) {
    tradeId = (await s.listTrades()).find((t) => t.externalId === hlPendingKey(p.account, st.oid!))?.id ?? null;
    if (tradeId != null) await db.update(terminalRules).set({ tradeId }).where(eq(terminalRules.id, r.id));
  }
  if (tradeId == null) return;
  const t = await s.getTrade(tradeId);
  if (!t || t.status !== "pending") {
    const why = t?.status === "open" ? "filled" : "no longer waiting";
    if (await endIfLive(r.id, "done", why, { state: { ...st, tradeId } })) await logRule(r, "rule-ended", why);
    return;
  }
  const hold = async (why: string) => {
    if (st.held !== why) await setRule(r.id, { state: { ...st, tradeId, held: why } });
  };
  // The idea is off (price ran through its invalidation, or its time is up): the order is pulled, not left to fill.
  const dead = pegVoid(p, mid, now);
  if (dead) {
    if (!(await stillLive(r.id))) return;
    const out = await cancelForRule(r.userId, tradeId).catch((err) => {
      console.error(`[rules] peg ${r.id} pull:`, said(err));
      return null;
    });
    // A pull the venue refused is tried again on the next pass: the rule stays live.
    if (out == null) return hold(`${dead}: the pull was refused, trying again`);
    if (await endIfLive(r.id, "done", dead, { state: { ...st, tradeId } })) {
      await logRule(r, "rule-ended", dead);
      await tellOwner(r.userId, pegVoidText(r.coin, p.long, dead, out === "cancelled"), { coin: r.coin, draw: () => ({ lines: planLines({ entry: st.entry ?? t.entryPrice }), now: mid }) });
    }
    return;
  }
  if ((t as any).pausedAt) return hold("paused");
  let level: number | null = null;
  let fib: FibState | null = null;
  if ("fib" in p.source) {
    fib = fibs.get(p.source.fib.fibId) ?? null;
    if (!fib) return hold("its fib is gone");
    level = fibAt(fib, p.source.fib.coeff);
  } else level = await vwapNow(r.coin, p.source, now);
  if (level == null) return hold("no level");
  const want = pegPrices(p, level, fib);
  if (!want) return hold("stop on the wrong side");
  const m = await hlMarket(r.coin);
  // What this rule last put on the venue; the journal's copy can carry a target the order does not have (the default one).
  const cur = { entry: st.entry ?? t.entryPrice, stop: st.stop ?? t.initialStop ?? want.stop, target: st.target ?? null };
  const d = pegDecision({ long: p.long, want, cur, mid, movedAt: st.movedAt, now, szDecimals: m.szDecimals });
  if (!d.move) return hold(d.why);
  // Stopped while this pass was busy: the order is not moved again.
  if (!(await stillLive(r.id))) return;
  try {
    const out = await repriceForRule(r.userId, tradeId, d.to, p.risk);
    await setRule(r.id, { state: { ...st, tradeId, entry: out.entry, stop: out.stop, target: out.target, size: out.size, movedAt: now, held: null } });
  } catch (err) {
    if (!(await endIfLive(r.id, "stopped", `re-price refused: ${said(err).slice(0, 200)}`, { state: { ...st, tradeId } }))) return;
    await logRule(r, "rule-stopped", `re-price to ${d.to.entry} refused: ${said(err)}`, false);
    await tellOwner(r.userId, pegRefusedText(r.coin, p.long, d.to.entry, said(err)), { coin: r.coin, draw: () => ({ lines: planLines(cur), now: mid }) });
  }
}

export function startRuleWatch(everyMs = 15_000): void {
  // The setup watchlist (server/setup-watch.ts) rides the same clock, after the rules: no second timer.
  setInterval(
    () =>
      void checkRules()
        .then(() => import("./setup-watch"))
        .then((m) => m.checkWatches())
        .catch((err) => console.error("[watch]", said(err))),
    everyMs,
  ).unref();
}

/* ------------------------------------ the routes ------------------------------------ */

const httpError = (status: number, message: string): Error & { status: number } => Object.assign(new Error(message), { status });
const coinSchema = z.string().regex(/^[A-Za-z0-9:_-]{1,40}$/);
const pt = z.object({ t: z.number().finite(), p: z.number().positive() });
const coeff = z.number().min(-2).max(3);
const fibIn = z.object({
  kind: z.literal("fib"),
  coin: coinSchema,
  drawingId: z.string().max(80).nullable().optional(),
  a: pt,
  b: pt,
  follow: z.boolean().default(false),
  until: coeff.default(0.618),
  alerts: z.array(z.object({ from: coeff, to: coeff, text: z.string().max(300).default("") })).max(8).default([]),
});
const alertIn = z.object({ kind: z.literal("fib_alert"), fibId: z.number().int().positive(), from: coeff, to: coeff, text: z.string().max(300).default("") });
const planIn = z.object({ account: z.string().min(1), coin: coinSchema, long: z.boolean(), entry: z.number().positive(), stop: z.number().positive(), target: z.number().positive().nullable().optional(), risk: z.number().positive() });
/** A trade by its journal id, or an order placed with the rules by its place in `orders`. */
const refIn = z.union([z.number().int().positive(), z.object({ order: z.number().int().min(0).max(5) })]);
const triggerIn = z.union([
  z.object({ price: z.number().positive() }),
  z.object({ at: z.string().datetime() }),
  z.object({ trade: refIn, on: z.enum(["filled", "loss", "win", "closed"]) }),
]);
const actionIn = z.union([z.object({ cancel: refIn }), z.object({ place: planIn })]);
const whenIn = z.object({
  kind: z.literal("when"),
  coin: coinSchema,
  /** Orders placed now, from the same confirm, that the rules can name. */
  orders: z.array(planIn).max(6).default([]),
  rules: z.array(z.object({ if: z.array(triggerIn).min(1).max(4), then: z.array(actionIn).min(1).max(6) })).max(6).default([]),
});
const sourceIn = z.union([
  z.object({ fib: z.object({ fibId: z.number().int().positive(), coeff }) }),
  z.object({ vwap: z.enum(["day", "week", "month"]) }),
  z.object({ vwap: z.literal("anchored"), from: z.number().finite() }),
]);
const pegIn = z.object({
  kind: z.literal("pegged_order"),
  account: z.string().min(1),
  coin: coinSchema,
  long: z.boolean(),
  risk: z.number().positive(),
  source: sourceIn,
  stopOff: z.number().positive().nullable().optional(),
  targetOff: z.number().positive().nullable().optional(),
  stopCoeff: coeff.nullable().optional(),
  targetCoeff: coeff.nullable().optional(),
  stopAt: z.number().positive().nullable().optional(),
  voidAt: z.number().positive().nullable().optional(),
  /** Pulled after this many hours unfilled. */
  hours: z.number().positive().max(24 * 30).nullable().optional(),
  leverage: z.number().min(1).max(100).optional(),
  /** What the ticket knew when it went out (shared/entry-context.ts), kept on the trade. */
  context: z.unknown().optional(),
});
const createIn = z.discriminatedUnion("kind", [fibIn, alertIn, whenIn, pegIn]).and(z.object({ confirm: z.literal(true) }));

async function insertRule(userId: number, r: { kind: RuleKind; coin: string; tradeId?: number | null; params: unknown; state?: unknown }): Promise<Rule> {
  const at = iso();
  const [row] = await db
    .insert(terminalRules)
    .values({ userId, kind: r.kind, coin: r.coin, tradeId: r.tradeId ?? null, params: JSON.stringify(r.params), state: JSON.stringify(r.state ?? {}), status: "live", createdAt: at, armedAt: at })
    .returning();
  rulesChanged();
  const rule = asRule(row);
  await logRule(rule, "rule-armed", "armed");
  return rule;
}

/** One person's rule, or a 404. */
async function ownRule(userId: number, id: number): Promise<Rule> {
  const [row] = await db.select().from(terminalRules).where(and(eq(terminalRules.id, id), eq(terminalRules.userId, userId)));
  if (!row) throw httpError(404, "No such rule.");
  return asRule(row);
}

/** What the list shows: live rules and those that ended in the last two days, each with its line. */
export async function listRules(userId: number): Promise<(Rule & { line: string })[]> {
  const since = iso(Date.now() - 2 * DAY);
  const rows = (
    await db
      .select()
      .from(terminalRules)
      .where(and(eq(terminalRules.userId, userId), or(eq(terminalRules.status, "live"), gte(terminalRules.endedAt, since))))
      .orderBy(desc(terminalRules.id))
  ).map(asRule);
  const fibOf = (id: number) => (rows.find((x) => x.id === id && x.kind === "fib")?.state as FibState) ?? null;
  return rows.map((r) => ({ ...r, line: ruleLine(r, fibOf) }));
}

/**
 * A pegged order's level now: a watched Fib's level, or the VWAP. `placing`: an order goes out at it, so a following
 * Fib is taken as of now, with the bars its last pass has not read.
 */
async function levelNow(userId: number, coin: string, source: PegSource, placing = false): Promise<{ level: number | null; fib: FibState | null }> {
  if (!("fib" in source)) return { level: await vwapNow(coin, source, Date.now()), fib: null };
  const f = await ownRule(userId, source.fib.fibId);
  if (f.kind !== "fib" || f.status !== "live") throw httpError(400, "That fib is not watched.");
  if (f.coin !== coin) throw httpError(400, "That fib is on another market.");
  let fib = f.state as FibState;
  if (placing && fib.following && (f.params as FibParams).follow) {
    const now = Date.now();
    fib = stepFib(fib, f.params as FibParams, [], await barsAfter(coin, fib.through, now).catch(() => []), now).state;
  }
  return { level: fibAt(fib, source.fib.coeff), fib };
}

/** Arm a rule. A pegged order is placed here, once, from the confirm that armed it. */
export async function createRule(userId: number, body: unknown): Promise<Rule> {
  const c = createIn.parse(body);
  if (c.kind === "fib") {
    if (c.a.p === c.b.p) throw httpError(400, "A fib needs two different prices.");
    // One server copy per drawing: arming it again sets it afresh.
    if (c.drawingId) {
      const live = (await db.select().from(terminalRules).where(and(eq(terminalRules.userId, userId), eq(terminalRules.kind, "fib"), eq(terminalRules.status, "live")))).map(asRule);
      const existing = live.find((r) => r.params?.drawingId === c.drawingId) ?? null;
      if (existing) {
        const fib = await patchFib(userId, existing.id, { a: c.a, b: c.b, follow: c.follow, until: c.until });
        for (const al of c.alerts) await insertRule(userId, { kind: "fib_alert", coin: existing.coin, params: { fibId: existing.id, from: al.from, to: al.to, text: al.text.trim() } satisfies FibAlertParams });
        return fib;
      }
    }
    const params: FibParams = { drawingId: c.drawingId ?? null, follow: c.follow, until: c.until };
    const b = c.follow ? await extremeSince(c.coin, c.a, c.b, Date.now()) : c.b;
    const fib = await insertRule(userId, { kind: "fib", coin: c.coin, params, state: newFibState(c.a, b, c.follow, Date.now()) });
    for (const al of c.alerts) await insertRule(userId, { kind: "fib_alert", coin: c.coin, params: { fibId: fib.id, from: al.from, to: al.to, text: al.text.trim() } satisfies FibAlertParams });
    return fib;
  }
  if (c.kind === "fib_alert") {
    const fib = await ownRule(userId, c.fibId);
    if (fib.kind !== "fib" || fib.status !== "live") throw httpError(400, "That fib is not watched.");
    return insertRule(userId, { kind: "fib_alert", coin: fib.coin, params: { fibId: fib.id, from: c.from, to: c.to, text: c.text.trim() } satisfies FibAlertParams });
  }
  if (c.kind === "when") {
    const made = await createWhen(userId, c);
    if (!made[0]) throw httpError(400, "Orders without a rule are sent from the ticket.");
    return made[0];
  }
  // A pegged order: where the level is now, placed there once.
  const now = Date.now();
  const params: PeggedParams = { account: c.account, long: c.long, risk: c.risk, source: c.source, stopOff: c.stopOff ?? null, targetOff: c.targetOff ?? null, stopCoeff: c.stopCoeff ?? null, targetCoeff: c.targetCoeff ?? null, stopAt: c.stopAt ?? null, voidAt: c.voidAt ?? null, expires: c.hours != null ? now + c.hours * 3_600_000 : null };
  const { level, fib } = await levelNow(userId, c.coin, c.source, true);
  if (level == null) throw httpError(502, "The level could not be read now.");
  const want = pegPrices(params, level, fib);
  if (!want) throw httpError(400, "The stop would be on the wrong side of the entry.");
  const m = await hlMarket(c.coin);
  const mid = (await fetchAllMids(dexOf(m.coin) || undefined).catch(() => ({}) as Record<string, number>))[m.coin] ?? null;
  if (params.voidAt != null) {
    if (mid == null) throw httpError(502, "The price could not be read now, so the invalidation has no side.");
    params.voidAbove = params.voidAt > mid;
    if (pegVoid(params, mid, now)) throw httpError(400, "Price is already at the invalidation.");
  }
  const d = pegDecision({ long: c.long, want, cur: { entry: 0, stop: 0, target: null }, mid, movedAt: null, now, szDecimals: m.szDecimals });
  if (!d.move) throw httpError(400, d.why === "level is through price" ? `The ${c.long ? "long" : "short"}'s level is on the other side of price: a limit there would fill at once.` : `Not placed: ${d.why}.`);
  const sent = await sendPlanFor(userId, { account: c.account, coin: m.coin, long: c.long, entry: d.to.entry, stop: d.to.stop, target: d.to.target, risk: c.risk, leverage: c.leverage }, cleanEntryContext(c.context));
  const state: PeggedState & { oid: number } = { tradeId: sent.tradeId, oid: sent.oid, entry: sent.entry, stop: sent.stop, target: sent.target, size: sent.size, movedAt: now, held: null };
  return insertRule(userId, { kind: "pegged_order", coin: m.coin, tradeId: sent.tradeId, params, state });
}

/**
 * Conditional rules, armed together with the orders they name: the orders are placed first, from the same confirm;
 * should one be refused, those already placed are pulled again and nothing is armed. An order a rule places later
 * is checked now (the venue's rounding, the risk cap) so that a plan that could never go is refused at once.
 */
export async function createWhen(userId: number, c: z.infer<typeof whenIn>): Promise<Rule[]> {
  if (!c.orders.length && !c.rules.length) throw httpError(400, "There is nothing to arm.");
  const s = storageFor(userId);
  const m = await hlMarket(c.coin);
  const { sizeHlPlan } = await import("@shared/hl-orders");
  const maxRisk = Number(process.env.HL_MAX_RISK_USD ?? "2000") || 2000;
  const now = Date.now();
  // Everything that can refuse is checked before a single order goes out: an order placed and then left without
  // the rule meant to guard it is the one thing this must never do.
  for (const o of c.orders) {
    if ((await hlMarket(o.coin)).coin !== m.coin) throw httpError(400, "Every order in one plan is on the plan's market.");
    if (o.risk > maxRisk) throw httpError(400, `Risk is over the $${maxRisk} cap.`);
  }
  for (const r of c.rules) {
    for (const t of r.if) if ("at" in t && !(Date.parse(t.at) > now)) throw httpError(400, `The time ${t.at} has already passed.`);
    for (const a of r.then) {
      if (!("place" in a)) continue;
      const pm = await hlMarket(a.place.coin);
      if (pm.coin !== m.coin) throw httpError(400, "An order a rule places is on the rule's market.");
      if (a.place.risk > maxRisk) throw httpError(400, `The order to place later is over the $${maxRisk} risk cap.`);
      const sized = sizeHlPlan({ asset: pm.asset, szDecimals: pm.szDecimals, long: a.place.long, entry: a.place.entry, stop: a.place.stop, target: a.place.target ?? null, risk: a.place.risk });
      if (sized.problems.length) throw httpError(400, `The order to place later could not go: ${sized.problems.join("; ")}.`);
    }
  }
  for (const r of c.rules) for (const x of [...r.if.flatMap((t) => ("trade" in t ? [t.trade] : [])), ...r.then.flatMap((a) => ("cancel" in a ? [a.cancel] : []))]) if (typeof x !== "number" && x.order >= c.orders.length) throw httpError(400, `There is no order ${x.order + 1} in this plan.`);
  // Trades named by id, read now.
  const known = new Map<number, TradeRef>();
  for (const r of c.rules)
    for (const x of [...r.if.flatMap((t) => ("trade" in t ? [t.trade] : [])), ...r.then.flatMap((a) => ("cancel" in a ? [a.cancel] : []))]) {
      if (typeof x !== "number" || known.has(x)) continue;
      const t = await s.getTrade(x);
      if (!t) throw httpError(404, "No such trade.");
      const oid = /^hl-order:.*:(\d+)$/.exec(t.externalId ?? "")?.[1];
      known.set(x, { id: t.id, account: t.account ?? "", oid: oid ? Number(oid) : null, what: `${t.direction} ${px(t.entryPrice)}` });
    }
  // The price, when a condition is a price: which way the level is.
  const needMid = c.rules.some((r) => r.if.some((t) => "price" in t));
  const mid = needMid ? ((await fetchAllMids(dexOf(m.coin) || undefined).catch(() => ({}) as Record<string, number>))[m.coin] ?? null) : null;
  if (needMid && mid == null) throw httpError(502, "The price now could not be read, to know which way the level is.");

  const refs = new Map<number, TradeRef>();
  const ref = (x: z.infer<typeof refIn>): TradeRef => {
    if (typeof x === "number") return { ...known.get(x)! };
    return { ...refs.get(x.order)! };
  };
  const placed: { account: string; coin: string; oid: number }[] = [];
  const armed: Rule[] = [];
  /** Takes back what was placed, and says what became of it: an order that filled, or would not come off, is his to look at. */
  const undo = async (): Promise<string> => {
    let pulled = 0;
    const left: string[] = [];
    for (let i = 0; i < placed.length; i++) {
      const x = placed[i];
      const what = refs.get(i)?.what ?? `order ${x.oid}`;
      const how = await cancelOidFor(userId, x.account, x.coin, x.oid).catch((e) => (console.error("[rules] undo:", said(e)), "failed" as const));
      if (how === "cancelled") pulled++;
      else left.push(how === "gone" ? `${what} was no longer resting: it may have filled` : `${what} could not be pulled and may still rest`);
    }
    for (const r of armed) await endIfLive(r.id, "stopped", "not armed: the plan failed").catch(() => false);
    return `${pulled ? ` ${pulled} order${pulled > 1 ? "s" : ""} already placed ${pulled > 1 ? "were" : "was"} pulled again.` : ""}${left.length ? ` Look at the venue: ${left.join("; ")}.` : ""}`;
  };
  try {
    for (let i = 0; i < c.orders.length; i++) {
      const o = c.orders[i];
      const out = await sendPlanFor(userId, { ...o, target: o.target ?? null });
      placed.push({ account: o.account, coin: out.coin, oid: out.oid });
      refs.set(i, { id: out.tradeId, account: o.account, oid: out.oid, what: `${o.long ? "long" : "short"} ${px(out.entry)}` });
    }
    for (const r of c.rules) {
      const ifs: Trigger[] = r.if.map((t) => ("price" in t ? { price: t.price, side: alertSide(t.price, mid!) } : "at" in t ? { at: t.at } : { trade: ref(t.trade), on: t.on }));
      const then: Action[] = r.then.map((a) => ("cancel" in a ? { cancel: ref(a.cancel) } : { place: { ...a.place, coin: m.coin, target: a.place.target ?? null } satisfies PlanSpec }));
      const params: WhenParams = { if: ifs, then };
      const first = then.find((a): a is { cancel: TradeRef } => "cancel" in a)?.cancel.id ?? null;
      armed.push(await insertRule(userId, { kind: "when", coin: m.coin, tradeId: first, params }));
    }
  } catch (err) {
    throw httpError(400, `${said(err)}${await undo()}`);
  }
  return armed;
}

/** A Fib moved by hand, or set to follow or not: it starts afresh from now, at its new ends. */
export async function patchFib(userId: number, id: number, body: unknown): Promise<Rule> {
  const r = await ownRule(userId, id);
  if (r.kind !== "fib" || r.status !== "live") throw httpError(400, "That fib is not watched.");
  const v = z.object({ a: pt.optional(), b: pt.optional(), follow: z.boolean().optional(), until: coeff.optional() }).parse(body);
  const params: FibParams = { ...(r.params as FibParams), ...(v.follow != null ? { follow: v.follow } : {}), ...(v.until != null ? { until: v.until } : {}) };
  const s = r.state as FibState;
  const a = v.a ?? s.a;
  const b = v.b ?? s.b;
  if (a.p === b.p) throw httpError(400, "A fib needs two different prices.");
  const moved = a.p !== s.a.p || b.p !== s.b.p || a.t !== s.a.t || b.t !== s.b.t;
  const turnedOn = v.follow === true && !(r.params as FibParams).follow;
  const fresh = moved || turnedOn;
  const state: FibState = fresh ? newFibState(a, params.follow ? await extremeSince(r.coin, a, b, Date.now()) : b, params.follow, Date.now()) : { ...s, following: s.following && params.follow };
  await setRule(id, { params, state });
  rulesChanged();
  await logRule({ ...r, params, state }, "rule-armed", moved ? "moved by hand" : "settings changed");
  return { ...r, params, state };
}

/** Stop a rule. A Fib takes its alerts and pegs with it; a pegged order stays on the book where it was. */
export async function stopRule(userId: number, id: number): Promise<void> {
  const r = await ownRule(userId, id);
  if (r.status !== "live") return;
  await setRule(id, { status: "stopped", note: "stopped" });
  await logRule(r, "rule-stopped", "stopped by hand");
  if (r.kind !== "fib") return;
  const live = (await db.select().from(terminalRules).where(and(eq(terminalRules.userId, userId), eq(terminalRules.status, "live")))).map(asRule);
  for (const x of live) {
    const on = x.kind === "fib_alert" ? x.params?.fibId === id : x.kind === "pegged_order" ? x.params?.source?.fib?.fibId === id : false;
    if (!on) continue;
    await setRule(x.id, { status: "stopped", note: "its fib was stopped" });
    await logRule(x, "rule-stopped", "its fib was stopped");
  }
}

/** Under /api/terminal, so behind the Terminal's own guard. */
export function registerRuleRoutes(app: Express): void {
  const wrap =
    (fn: (req: Request, res: Response) => Promise<unknown>) =>
    (req: Request, res: Response, _next: NextFunction) =>
      fn(req, res).catch((err) => {
        const status = typeof err?.status === "number" ? err.status : err instanceof z.ZodError ? 400 : 502;
        if (status >= 500) console.error(`[rules] ${req.method} ${req.path}:`, said(err));
        res.status(status).json({ message: err instanceof z.ZodError ? "That rule is not complete." : said(err) });
      });
  app.get(
    "/api/terminal/rules",
    wrap(async (req, res) => res.json({ telegram: telegramOn(), rules: await listRules(req.userId!) })),
  );
  /** Where a level is now, for the ticket to show and size a pegged order on. Sends nothing. */
  app.post(
    "/api/terminal/rules/level",
    wrap(async (req, res) => {
      const { coin, source } = z.object({ coin: coinSchema, source: sourceIn }).parse(req.body);
      res.json({ level: (await levelNow(req.userId!, coin, source)).level });
    }),
  );
  app.post(
    "/api/terminal/rules",
    wrap(async (req, res) => {
      if (req.body?.kind === "when") {
        const c = createIn.parse(req.body) as z.infer<typeof whenIn>;
        const made = await createWhen(req.userId!, c);
        return res.json({ id: made[0]?.id ?? null, ids: made.map((r) => r.id) });
      }
      const r = await createRule(req.userId!, req.body);
      res.json({ id: r.id, ids: [r.id] });
    }),
  );
  app.patch(
    "/api/terminal/rules/:id",
    wrap(async (req, res) => {
      await patchFib(req.userId!, Number(req.params.id), req.body);
      res.json({ ok: true });
    }),
  );
  app.delete(
    "/api/terminal/rules/:id",
    wrap(async (req, res) => {
      await stopRule(req.userId!, Number(req.params.id));
      res.json({ ok: true });
    }),
  );
}
