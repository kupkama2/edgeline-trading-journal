import { delayedSignal } from "@shared/intake-delay";
/**
 * The pilot's clock: every few minutes it reads the coach trades and the five-minute bars of the markets it has
 * something on, moves each paper position on (shared/pilot.ts decides how), and saves the account as the Call
 * Sheet's `meta/pilot` document. Paper only: nothing here reaches a venue's order book.
 *
 * `PILOT=off` stops it. The account is the owner's own record, kept with the coaches' posts it is made from, and
 * served only behind the Call Sheet's door.
 */
import type { Express, Request, Response } from "express";
import { callSheetStore } from "./storage";
import { hyperliquidCoin, keptCandles, refreshSymbol } from "./call-sheet-prices";
import { fetchHlFunding } from "./hyperliquid";
import { PILOT_START, PILOT_VERSION, coachRisk, finish, newPosition, pilotTakes, pricedAs, stepPilot, tierRisk, wasFilled, withPosition, type PilotBar, type PilotDoc, type PilotFunding } from "@shared/pilot";
import { LEVEL_HOLD_S, LEVEL_LIFE_S, levelPosId, runLevel, sameOrder, type PilotLevel } from "@shared/pilot-levels";
import { levelSort } from "@shared/call-sheet-desk";
import type { CallDoc, CoachTrade } from "@shared/call-sheet-view";
import type { CandleDoc } from "@shared/call-sheet";

const EVERY_MS = () => Math.max(1, Number(process.env.PILOT_MIN) || 5) * 60_000;
export const pilotEnabled = () => process.env.PILOT !== "off";

const parse = <T>(raw: string | undefined | null): T | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
};
/** Yahoo's prices are a quarter hour late, so its newest bars are still filling after their time is up. */
const LATE_S: Record<string, number> = { yahoo: 15 * 60 };
/**
 * The bars that are over. The one still forming is left for the next pass: each bar is read once, and read half
 * way it would hide every price the rest of it reached.
 */
export const barsOf = (d: CandleDoc | null): PilotBar[] => {
  if (!d?.t?.length) return [];
  const out: PilotBar[] = [];
  const upTo = (d.fetchedAt ?? 0) - (LATE_S[d.src ?? ""] ?? 0);
  for (let i = 0; i < d.t.length; i++) {
    const c = d.c[i];
    if (!Number.isFinite(c) || d.t[i] + d.tf > upTo) continue;
    out.push({ t: d.t[i], o: d.o?.[i] ?? c, h: d.h?.[i] ?? c, l: d.l?.[i] ?? c, c });
  }
  return out;
};

interface Prices {
  bars: PilotBar[];
  src?: string;
  /** Null when the venue has funding and it could not be read: the market waits for the next pass. */
  funding: PilotFunding[] | null;
}
/** Funding is settled on the hour and read once for it, per market. */
const fundingKept = new Map<string, { hour: number; from: number; rates: PilotFunding[] }>();
async function fundingOf(instrument: string, from: number, now: number): Promise<PilotFunding[] | null> {
  const coin = await hyperliquidCoin(instrument, now);
  if (!coin) return [];
  // A few minutes past the hour, when the settlement is on the venue's books.
  const hour = Math.floor((now - 3 * 60_000) / 3600_000);
  const have = fundingKept.get(instrument);
  if (have && have.hour === hour && have.from <= from) return have.rates;
  try {
    const rates = (await fetchHlFunding(coin, from * 1000, now)).map((e) => ({ t: Math.floor(e.time / 1000), rate: e.rate }));
    fundingKept.set(instrument, { hour, from, rates });
    return rates;
  } catch {
    return null;
  }
}

export async function readPilot(): Promise<PilotDoc | null> {
  const d = parse<PilotDoc>((await callSheetStore.get("meta", "pilot"))?.body);
  return d && Array.isArray(d.positions) ? d : null;
}

/**
 * The levels the pilot trades on its own: from the coaches and markets named in `meta/pilotPrefs`
 * ({ levelSources: [...], instruments: [...] }), posted since `from`. Who that is stays in the data.
 */
export async function pilotLevels(from: number): Promise<PilotLevel[]> {
  const prefs = parse<{ levelSources?: string[]; instruments?: string[] }>((await callSheetStore.get("meta", "pilotPrefs"))?.body ?? null);
  const sources = new Set(prefs?.levelSources ?? []);
  if (!sources.size) return [];
  const markets = new Set(prefs?.instruments?.length ? prefs.instruments : ["NQ", "ES"]);
  const out: PilotLevel[] = [];
  const seen = new Set<string>();
  for (const d of await callSheetStore.list("calls")) {
    const call = parse<CallDoc>(d.body);
    if (!call || !sources.has(call.source)) continue;
    for (const it of call.items ?? []) {
      if (!markets.has(it.instrument)) continue;
      const at = Math.floor(Date.parse(it.at ?? call.at ?? `${call.date}T12:00:00Z`) / 1000);
      if (!Number.isFinite(at) || at < from) continue;
      for (const l of it.levels ?? []) {
        if (typeof l.price !== "number" || !(l.price > 0)) continue;
        const level: PilotLevel = { ...(delayedSignal(l) ? { delayed:true } : {}), source: call.source, instrument: it.instrument, price: l.price, priceHigh: typeof l.priceHigh === "number" ? l.priceHigh : null, date: call.date, at, box: levelSort(l) === "box" };
        const key = levelPosId("limit", level);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(level);
      }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

let running = false;
let lastRun = 0;
export let lastPilotRun: { at: string; moved: number; failed: string[] } | null = null;

/** The channels are read about hourly, and the old record kept no time of when: its trades are taken as read an hour after the post. */
const READ_LATE_S = 3600;
/**
 * A record made by older rules, begun again: the same coach trades and the levels, from when each could be known.
 * The old record is kept as `meta/pilotOld`.
 */
async function begunAgain(old: PilotDoc, trades: CoachTrade[], now: number): Promise<PilotDoc> {
  await callSheetStore.set("meta", "pilotOld", JSON.stringify(old), new Date(now).toISOString());
  const byId = new Map(trades.map((t) => [t.id, t]));
  let doc: PilotDoc = { v: PILOT_VERSION, start: PILOT_START, from: old.from, positions: [] };
  for (const p of old.positions) {
    const t = p.strategy ? null : byId.get(p.id);
    const seen = Math.max(p.seenAt, old.from);
    const next = t ? newPosition(t, seen, seen + READ_LATE_S) : null;
    if (next) doc = withPosition(doc, next);
  }
  return doc;
}

/** One pass over every coach trade. Returns how many positions changed. */
export async function runPilot(now = Date.now()): Promise<{ moved: number; failed: string[] }> {
  let doc: PilotDoc = (await readPilot()) ?? { v: PILOT_VERSION, start: PILOT_START, from: Math.floor(now / 1000), positions: [] };
  const trades = (await callSheetStore.list("trades")).map((d) => ({ ...(parse<CoachTrade>(d.body) ?? ({} as CoachTrade)), id: d.id }));
  // What the owner has each coach's trades risk. A trade that is on keeps the size it was filled at.
  const sizes = parse<Record<string, unknown>>((await callSheetStore.get("meta", "pilotRisk"))?.body);
  const again = (doc.v ?? 1) < PILOT_VERSION;
  if (again) doc = await begunAgain(doc, trades, now);
  const first = !doc.updatedAt;
  const have = new Map(doc.positions.map((p) => [p.id, p]));
  // Funding is needed from where the oldest running position of a market was last read.
  const since = new Map<string, number>();
  for (const p of doc.positions) if (p.state !== "done") since.set(p.instrument, Math.min(since.get(p.instrument) ?? Infinity, p.checkedTo));
  const market = new Map<string, Prices>();
  const failed: string[] = [];
  const prices = async (instrument: string, funded: boolean): Promise<Prices> => {
    const known = market.get(instrument);
    if (known) return known;
    if (again) await refreshSymbol(instrument, "5m", now, doc.from * 1000).catch(() => null);
    const r = await keptCandles(instrument, "5m", now).catch(() => ({ doc: null, error: "unreadable" }));
    if (!r.doc) failed.push(instrument);
    const got: Prices = { bars: barsOf(r.doc), src: r.doc?.src, funding: funded && r.doc?.src?.startsWith("hyperliquid") ? await fundingOf(instrument, since.get(instrument) ?? Math.floor(now / 1000) - 3 * 86_400, now) : [] };
    if (!got.funding) failed.push(instrument);
    market.set(instrument, got);
    return got;
  };
  let moved = 0;
  for (const t of trades) {
    const pos = have.get(t.id) ?? null;
    if (pos ? pos.state === "done" : !pilotTakes(t, doc.from, now)) continue;
    const m = await prices(pricedAs(pos, t), true);
    if (!m.funding) continue;
    const next = stepPilot(pos, t, m.bars, doc.from, now, m.src, m.funding, coachRisk(sizes, String(t.source ?? "")));
    if (!next) continue;
    // Saved when something a reader would see changed; the bars read so far ride along with it.
    const same = pos && pos.state === next.state && pos.stop === next.stop && pos.left === next.left && pos.target === next.target && pos.want === next.want && pos.via === next.via && pos.instrument === next.instrument && (wasFilled(next) || pos.risk === next.risk) && pos.funding === next.funding;
    if (!same) moved++;
    doc = withPosition(doc, next);
  }
  // The levels of the coaches chosen for it, each traded both ways: those still worked, and those with a trade on.
  const recent = Math.floor(now / 1000) - LEVEL_LIFE_S - LEVEL_HOLD_S;
  const levels = await pilotLevels(again ? doc.from : recent - 4 * 86_400);
  const worked = new Set<string>();
  const read: Record<string, number> = {};
  for (const l of levels) {
    for (const s of ["confirm", "limit"] as const) {
      const id = levelPosId(s, l);
      const pos = have.get(id) ?? null;
      worked.add(id);
      if (!pos && l.delayed) continue;
      read[id] = doc.levels?.[id] ?? pos?.seenAt ?? (again ? Math.max(l.at + READ_LATE_S, doc.from) : Math.max(l.at, Math.floor(now / 1000)));
      if (pos ? pos.state === "done" : !again && l.at < recent) continue;
      const m = await prices(l.instrument, false);
      const next = runLevel(s, l, m.bars, read[id], now, pos && wasFilled(pos) ? pos.risk : tierRisk(2, coachRisk(sizes, l.source)));
      if (!next || (!pos && sameOrder(next, doc.positions))) continue;
      const same = pos && pos.state === next.state && pos.stop === next.stop && (wasFilled(next) || pos.risk === next.risk);
      if (!same) moved++;
      doc = withPosition(doc, next);
    }
  }
  const learned = Object.keys(read).some((id) => doc.levels?.[id] == null);
  doc.levels = read;
  // A position whose coach trade or level was deleted has nothing left to follow: out at the last price, or never in.
  for (const p of doc.positions) {
    if (p.state === "done" || (p.strategy ? worked.has(p.id) : trades.some((t) => t.id === p.id))) continue;
    const gone = { ...p };
    const last = wasFilled(p) ? (await prices(p.instrument, false)).bars.at(-1) : null;
    if (wasFilled(p) && !last) continue;
    finish(gone, last ? "coach" : p.strategy ? "expired" : "cancelled", last?.c ?? null, Math.floor(now / 1000));
    doc = withPosition(doc, gone);
    moved++;
  }
  if (moved || first || learned) {
    doc.updatedAt = new Date(now).toISOString();
    await callSheetStore.set("meta", "pilot", JSON.stringify(doc), doc.updatedAt);
  }
  lastPilotRun = { at: new Date(now).toISOString(), moved, failed };
  return { moved, failed };
}

/** The clock's tick. */
export async function pilotTick(now = Date.now()): Promise<void> {
  if (!pilotEnabled() || running || now - lastRun < EVERY_MS()) return;
  const counts = await callSheetStore.count();
  if (!counts.trades) return void (lastRun = now);
  running = true;
  lastRun = now;
  try {
    await runPilot(now);
  } finally {
    running = false;
  }
}

/** The account, behind the Call Sheet's door (the caller mounts it under /api/call-sheet). */
export function registerPilotRoutes(app: Express): void {
  app.get("/api/call-sheet/pilot", async (_req: Request, res: Response) => {
    const doc = await readPilot();
    res.setHeader("Cache-Control", "private, no-cache");
    // Where each market in a running position trades now, so the page can say how it stands.
    const markets = Array.from(new Set((doc?.positions ?? []).filter((p) => p.state === "open").map((p) => p.instrument)));
    // Side by side: one that has gone stale is read from its venue again, and the page waits for the slowest, not for all of them in a row.
    const last = await Promise.all(markets.map(async (inst) => (await keptCandles(inst, "5m").catch(() => null))?.doc?.c?.at(-1)));
    const marks: Record<string, number> = {};
    markets.forEach((inst, i) => {
      if (last[i] != null) marks[inst] = last[i];
    });
    res.json({ enabled: pilotEnabled(), run: lastPilotRun, doc, marks });
  });
}
