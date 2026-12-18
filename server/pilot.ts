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
import { keptCandles } from "./call-sheet-prices";
import { PILOT_START, pilotStats, pilotTakes, stepPilot, withPosition, type PilotBar, type PilotDoc } from "@shared/pilot";
import { LEVEL_HOLD_S, LEVEL_LIFE_S, levelPosId, runLevel, type PilotLevel } from "@shared/pilot-levels";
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
const barsOf = (d: CandleDoc | null): PilotBar[] => {
  if (!d?.t?.length) return [];
  const out: PilotBar[] = [];
  for (let i = 0; i < d.t.length; i++) {
    const c = d.c[i];
    if (!Number.isFinite(c)) continue;
    out.push({ t: d.t[i], o: d.o?.[i] ?? c, h: d.h?.[i] ?? c, l: d.l?.[i] ?? c, c });
  }
  return out;
};

export async function readPilot(): Promise<PilotDoc | null> {
  const d = parse<PilotDoc>((await callSheetStore.get("meta", "pilot"))?.body);
  return d && Array.isArray(d.positions) ? d : null;
}

/**
 * The levels the pilot trades on its own: from the coaches and markets named in `meta/pilotPrefs`
 * ({ levelSources: [...], instruments: [...] }), posted within the last two days. Who that is stays in the data.
 */
async function pilotLevels(now: number): Promise<PilotLevel[]> {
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
      if (!Number.isFinite(at) || now / 1000 - at > LEVEL_LIFE_S + LEVEL_HOLD_S) continue;
      for (const l of it.levels ?? []) {
        if (typeof l.price !== "number" || !(l.price > 0)) continue;
        const level: PilotLevel = { source: call.source, instrument: it.instrument, price: l.price, priceHigh: typeof l.priceHigh === "number" ? l.priceHigh : null, date: call.date, at, box: levelSort(l) === "box" };
        const key = levelPosId("limit", level);
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(level);
      }
    }
  }
  return out;
}

let running = false;
let lastRun = 0;
export let lastPilotRun: { at: string; moved: number; failed: string[] } | null = null;

/** One pass over every coach trade. Returns how many positions changed. */
export async function runPilot(now = Date.now()): Promise<{ moved: number; failed: string[] }> {
  let doc: PilotDoc = (await readPilot()) ?? { start: PILOT_START, from: Math.floor(now / 1000), positions: [] };
  const first = !doc.updatedAt;
  const trades = (await callSheetStore.list("trades")).map((d) => ({ ...(parse<CoachTrade>(d.body) ?? ({} as CoachTrade)), id: d.id }));
  const have = new Map(doc.positions.map((p) => [p.id, p]));
  const bars = new Map<string, PilotBar[]>();
  const failed: string[] = [];
  let moved = 0;
  for (const t of trades) {
    const pos = have.get(t.id) ?? null;
    if (pos ? pos.state === "done" : !pilotTakes(t, doc.from, now)) continue;
    if (!bars.has(t.instrument)) {
      const r = await keptCandles(t.instrument, "5m", now).catch(() => ({ doc: null, error: "unreadable" }));
      if (!r.doc) failed.push(t.instrument);
      bars.set(t.instrument, barsOf(r.doc));
    }
    const next = stepPilot(pos, t, bars.get(t.instrument) ?? [], doc.from, now);
    if (!next) continue;
    // Saved when something a reader would see changed; the bars read so far ride along with it.
    const same = pos && pos.state === next.state && pos.stop === next.stop && pos.left === next.left && pos.target === next.target;
    if (!same) moved++;
    doc = withPosition(doc, next);
  }
  // The levels of the coaches chosen for it, each traded both ways.
  for (const l of await pilotLevels(now)) {
    if (!bars.has(l.instrument)) {
      const r = await keptCandles(l.instrument, "5m", now).catch(() => ({ doc: null, error: "unreadable" }));
      if (!r.doc) failed.push(l.instrument);
      bars.set(l.instrument, barsOf(r.doc));
    }
    for (const s of ["confirm", "limit"] as const) {
      const pos = have.get(levelPosId(s, l)) ?? null;
      if (pos?.state === "done") continue;
      const since = pos?.seenAt ?? Math.max(l.at, doc.from);
      const next = runLevel(s, l, bars.get(l.instrument) ?? [], since, now);
      if (!next) continue;
      const same = pos && pos.state === next.state && pos.stop === next.stop;
      if (!same) moved++;
      doc = withPosition(doc, next);
    }
  }
  // A position whose coach trade was deleted has nothing left to follow.
  for (const p of doc.positions) {
    if (p.strategy || p.state === "done" || trades.some((t) => t.id === p.id)) continue;
    doc = withPosition(doc, { ...p, state: "done", how: "cancelled", left: 0, closedAt: Math.floor(now / 1000), r: p.risk > 0 ? Math.round((p.realised / p.risk) * 100) / 100 : 0 });
    moved++;
  }
  if (moved || first) {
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
    const marks: Record<string, number> = {};
    for (const inst of Array.from(new Set((doc?.positions ?? []).filter((p) => p.state === "open").map((p) => p.instrument)))) {
      const r = await keptCandles(inst, "5m").catch(() => null);
      const c = r?.doc?.c;
      if (c?.length) marks[inst] = c[c.length - 1];
    }
    res.json({ enabled: pilotEnabled(), run: lastPilotRun, doc, stats: doc ? pilotStats(doc) : null, marks });
  });
}
