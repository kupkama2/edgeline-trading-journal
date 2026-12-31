/**
 * The owner hears when an open trade is working: once when it reaches 1R, once when it is 90% of the way to its
 * target. Each is told once per trade; the log keeps what was told, so a restart does not tell it again.
 *
 * Runs in the tracker's pass, on the positions and mids it already read.
 */
import type { DatabaseStorage } from "./storage";
import { tellOwner } from "./telegram";
import { planLines } from "./alert-chart";
import { fmtPrice } from "./words";

export type Milestone = "1r" | "tp90";
const ACTION = "progress-";

export interface ProgressTrade {
  tradeId: number;
  coin: string;
  long: boolean;
  entry: number;
  /** The stop the trade was opened with: 1R is measured from it. */
  initialStop: number | null;
  target: number | null;
}

/** The milestones price has reached for this trade. */
export function reached(t: ProgressTrade, mid: number): Milestone[] {
  const dir = t.long ? 1 : -1;
  const move = (mid - t.entry) * dir;
  const out: Milestone[] = [];
  const risk = t.initialStop != null ? Math.abs(t.entry - t.initialStop) : 0;
  if (risk > 0 && move >= risk) out.push("1r");
  const room = t.target != null ? (t.target - t.entry) * dir : 0;
  if (room > 0 && move >= 0.9 * room) out.push("tp90");
  return out;
}

const fmt = fmtPrice;

export function progressText(t: ProgressTrade, mid: number, news: Milestone[]): string {
  const name = `${t.coin.replace(/^[^:]+:/, "")} ${t.long ? "long" : "short"}`;
  const risk = t.initialStop != null ? Math.abs(t.entry - t.initialStop) : 0;
  const r = risk > 0 ? `${(((mid - t.entry) * (t.long ? 1 : -1)) / risk).toFixed(1)}R` : null;
  const what = news.includes("tp90") ? `90% to target ${fmt(t.target!)}` : "1R";
  return `🎯 ${name} at ${what}: ${fmt(mid)}${r && news.includes("tp90") ? ` (${r})` : ""}. Entry ${fmt(t.entry)}.`;
}

/** What was told, per trade id, in this process. Read from the log the first time a trade is seen. */
const told = new Map<number, Set<Milestone>>();
export const resetProgressAlerts = () => told.clear();

export async function alertProgress(s: DatabaseStorage, account: string, userId: number, trades: ProgressTrade[], mids: Record<string, number>, now = Date.now()): Promise<void> {
  for (const t of trades) {
    const mid = mids[t.coin];
    if (!Number.isFinite(mid)) continue;
    const hit = reached(t, mid);
    if (!hit.length) continue;
    let done = told.get(t.tradeId);
    if (!done) {
      const logged = await s.terminalActionsFor(t.tradeId, ACTION);
      done = new Set(logged.map((a) => a.slice(ACTION.length) as Milestone));
      told.set(t.tradeId, done);
    }
    const news = hit.filter((m) => !done!.has(m));
    if (!news.length) continue;
    const text = progressText(t, mid, news);
    // Written down before it is told: a log that could not be written is tried again next pass rather than told
    // now and told again after a restart, which reads what was told from the log.
    try {
      for (const m of news) await s.logTerminal({ at: new Date(now).toISOString(), account, action: `${ACTION}${m}`, tradeId: t.tradeId, request: JSON.stringify({ coin: t.coin, mid }), response: null, ok: true });
    } catch {
      continue;
    }
    for (const m of news) done.add(m);
    await tellOwner(userId, text, { coin: t.coin, draw: () => ({ lines: planLines({ entry: t.entry, target: t.target }), now: mid }) }).catch(() => false);
  }
}
