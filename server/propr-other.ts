/** What the Propr sender reads for the markets beside crypto: prices, the futures' gap, and the coaches' levels. */
import type { CoachTrade } from "@shared/call-sheet-view";
import type { PilotBar } from "@shared/pilot";
import { LEVEL_HOLD_S, LEVEL_LIFE_S, levelPosId, type PilotLevel } from "@shared/pilot-levels";
import { gapOf, levelCall, otherMarket, type OtherMarket } from "@shared/propr-other";
import type { LiveTrade, ProprLive } from "@shared/propr-live";
import { keptCandles, refreshSymbol } from "./call-sheet-prices";
import { fetchAllMidsNow } from "./hyperliquid";
import { barsOf, pilotLevels } from "./pilot";
import { callSheetGen } from "./storage";

const BAR_S = 300;

/** The perp's finished five-minute bars, up to the last one; empty when Hyperliquid did not give them. */
async function perpBars(cash: string, now: number): Promise<PilotBar[]> {
  const last = Math.floor(now / 1000 / BAR_S) * BAR_S - BAR_S;
  let doc = (await keptCandles(cash, "5m", now)).doc;
  if (doc && (barsOf(doc).at(-1)?.t ?? 0) < last) doc = (await refreshSymbol(cash, "5m", now)).doc;
  // Its backup is the index itself, late and shut at night: not what is traded.
  if (!doc?.src?.startsWith("hyperliquid")) return [];
  const bars = barsOf(doc);
  return (bars.at(-1)?.t ?? 0) >= last ? bars : [];
}

/** One pass's reader: each price is read once, and only if asked for. */
export function otherReader(now: number) {
  const once = <T>(read: (k: string) => Promise<T>, none: T) => {
    const got = new Map<string, Promise<T>>();
    return (k: string) => got.get(k) ?? got.set(k, read(k).catch(() => none)).get(k)!;
  };
  const bars = once((cash) => perpBars(cash, now), [] as PilotBar[]);
  const gaps = once(async (future) => {
    const m = otherMarket(future)!;
    return gapOf(barsOf((await keptCandles(future, "5m", now)).doc), await bars(m.cash!), now);
  }, null as number | null);
  const mids = once(async () => {
    const raw = await fetchAllMidsNow("xyz");
    return Object.fromEntries(Object.entries(raw).map(([k, v]) => [k.includes(":") ? k : `xyz:${k}`, v]));
  }, {} as Record<string, number>);
  return {
    bars,
    mid: async (coin: string): Promise<number> => (await mids(""))[coin],
    /** What the coach's prices are above the market's: 0 unless he quotes the future, null when it cannot be told now. */
    gap: async (m: OtherMarket): Promise<number | null> => (m.future ? gaps(m.future) : 0),
  };
}
export type OtherReader = ReturnType<typeof otherReader>;

let kept: { gen: number; at: number; levels: PilotLevel[] } | null = null;
/** The levels given in the last three days, read again when the Call Sheet changed. */
async function recentLevels(now: number): Promise<PilotLevel[]> {
  if (!kept || kept.gen !== callSheetGen.docs || now - kept.at > 3600_000) {
    const gen = callSheetGen.docs;
    kept = { gen, at: now, levels: await pilotLevels(Math.floor(now / 1000) - 3 * 86_400) };
  }
  return kept.levels;
}

/** A level's trade as it was last known, for a pass that could not read its prices: held, not closed. */
const asKept = (t: LiveTrade, now: number): CoachTrade => ({ id: t.id, source: t.source, instrument: t.instrument, side: t.ticket.side, status: now - t.posted > (LEVEL_LIFE_S + LEVEL_HOLD_S) * 1000 ? "closed" : t.state === "open" ? "open" : "planned", entry: t.plan.entry, stop: t.stop, stopInitial: t.plan.stop, openedAt: new Date(t.posted).toISOString(), postedAt: new Date(t.posted).toISOString() });

/**
 * The coaches' levels as calls: every one with a trade running, and, when `take`, those to send now, the
 * nearest to price first: a market takes one order. Keeps in `doc.levels` when each was first seen.
 */
export async function levelCalls(doc: ProprLive, take: boolean, now: number, read: OtherReader): Promise<{ running: Map<string, CoachTrade>; fresh: CoachTrade[] }> {
  const running = new Map<string, CoachTrade>();
  const fresh: { c: CoachTrade; off: number }[] = [];
  const on = new Map(doc.trades.filter((t) => t.state !== "done" && t.id.startsWith("lv:")).map((t) => [t.id, t]));
  for (const [id, t] of on) running.set(id, asKept(t, now));
  if (!take && !on.size) return { running, fresh: [] };
  const seen = (doc.levels ??= {});
  const sec = now / 1000;
  for (const [id, s] of Object.entries(seen)) if (sec - s.at > LEVEL_LIFE_S + LEVEL_HOLD_S + 3600) delete seen[id];
  const decided = new Set(doc.decisions.map((d) => d.id));
  for (const l of await recentLevels(now)) {
    const m = otherMarket(l.instrument);
    if (!m?.cash) continue;
    const key = levelPosId("limit", l);
    const young = take && !l.delayed && sec - l.at < LEVEL_LIFE_S;
    const ids = (["confirm", "limit"] as const).map((s) => ({ s, id: levelPosId(s, l) })).filter(({ id }) => on.has(id) || (young && !decided.has(id)));
    if (!ids.length) continue;
    const [bars, mid, gap] = [await read.bars(m.cash), await read.mid(m.coin), await read.gap(m)];
    if (!bars.length || !(mid > 0)) continue;
    // Begun at the end of the last finished bar, so what came before it never changes.
    if (!seen[key] && gap != null) seen[key] = { at: bars.at(-1)!.t + BAR_S, gap };
    const from = seen[key];
    if (!from) continue;
    for (const { s, id } of ids) {
      const t = on.get(id);
      const c = levelCall(id, s, l, from.gap, bars, from.at, mid, now, !!t);
      if (t) {
        if (c) running.set(id, c);
      } else if (c && gap != null) fresh.push({ c, off: Math.abs(c.entry! - mid) / mid });
    }
  }
  return { running, fresh: fresh.sort((a, b) => a.off - b.off).map((x) => x.c) };
}
