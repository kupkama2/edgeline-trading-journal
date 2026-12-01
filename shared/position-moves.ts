/**
 * What a followed portfolio is doing with each position: building it,
 * leaving it, and how.
 *
 * Both followed portfolios arrive as a list of updates, each saying what
 * was opened, closed or resized by AMOUNT (a price moving is not a trade).
 * This turns that list around: one record per position, with every step it
 * took, oldest first, and the run it is on now: the latest steps that all
 * go the same way. A position opened and added to twice is being built in
 * three steps; one cut twice and then closed was left in three.
 *
 * A step does not have to follow the one before on the very next update to
 * be part of the run. A fund that adds on Monday and again on Thursday is
 * still building; what ends a run is a step the other way.
 *
 * The same list gives the events worth a notification: a position opened,
 * a position closed.
 */
import type { SigilChange } from "./sigil";
import type { AstekzChange } from "./astekz";

export interface MoveUpdate {
  date: string;
  opened: { key: string; name: string; symbol: string; amount: number; valueUsd: number | null }[];
  closed: { key: string; name: string; symbol: string; amount: number; valueUsd: number | null }[];
  resized: { key: string; name: string; symbol: string; from: number; to: number; valueUsd: number | null }[];
}

export type StepKind = "open" | "add" | "trim" | "close";

export interface MoveStep {
  date: string;
  kind: StepKind;
  from: number;
  to: number;
  /** The change in the amount held, in percent of what was held before; null for an opening. */
  pct: number | null;
  /** What the position was worth at the step, where the source says (for a close: what it was worth before). */
  valueUsd: number | null;
}

export interface PositionMoves {
  key: string;
  name: string;
  symbol: string;
  steps: MoveStep[];
  /** The latest steps that all go the same way, oldest first. */
  run: MoveStep[];
  state: "building" | "exiting" | "closed";
  /** Opened inside the run: the whole position is new. */
  fresh: boolean;
  held: number;
  /** The amount the run started from: zero for a position opened in it. */
  runFrom: number;
  /** For a run down: the share of where it started that is gone, in percent. For a run up from an existing position: the growth, in percent. Null for one opened in the run. */
  runPct: number | null;
  firstDate: string;
  lastDate: string;
  valueUsd: number | null;
}

const up = (k: StepKind) => k === "open" || k === "add";

/** One record per position that was ever opened, closed or resized, the most recently touched first. */
export function positionMoves(updates: MoveUpdate[]): PositionMoves[] {
  const ordered = updates.slice().sort((a, b) => a.date.localeCompare(b.date));
  const by = new Map<string, { name: string; symbol: string; steps: MoveStep[] }>();
  const push = (key: string, name: string, symbol: string, step: MoveStep) => {
    const p = by.get(key) ?? { name, symbol, steps: [] };
    p.steps.push(step);
    by.set(key, p);
  };
  for (const u of ordered) {
    for (const o of u.opened) push(o.key, o.name, o.symbol, { date: u.date, kind: "open", from: 0, to: o.amount, pct: null, valueUsd: o.valueUsd });
    for (const r of u.resized) {
      if (!(r.from > 0) || r.to === r.from) continue;
      push(r.key, r.name, r.symbol, { date: u.date, kind: r.to > r.from ? "add" : "trim", from: r.from, to: r.to, pct: (r.to / r.from - 1) * 100, valueUsd: r.valueUsd });
    }
    for (const c of u.closed) push(c.key, c.name, c.symbol, { date: u.date, kind: "close", from: c.amount, to: 0, pct: -100, valueUsd: c.valueUsd });
  }
  const out: PositionMoves[] = [];
  by.forEach((p, key) => {
    const last = p.steps[p.steps.length - 1];
    const dir = up(last.kind);
    let i = p.steps.length - 1;
    while (i > 0 && up(p.steps[i - 1].kind) === dir) i--;
    const run = p.steps.slice(i);
    const runFrom = run[0].from;
    const fresh = run[0].kind === "open";
    out.push({
      key,
      name: p.name,
      symbol: p.symbol,
      steps: p.steps,
      run,
      state: last.kind === "close" ? "closed" : dir ? "building" : "exiting",
      fresh,
      held: last.to,
      runFrom,
      runPct: runFrom > 0 ? (dir ? (last.to / runFrom - 1) * 100 : (1 - last.to / runFrom) * 100) : null,
      firstDate: run[0].date,
      lastDate: last.date,
      valueUsd: last.valueUsd,
    });
  });
  return out.sort((a, b) => b.lastDate.localeCompare(a.lastDate) || (b.valueUsd ?? 0) - (a.valueUsd ?? 0) || a.symbol.localeCompare(b.symbol));
}

const days = (a: string, b: string) => Math.round((new Date(b).getTime() - new Date(a).getTime()) / 86400_000);
const pctText = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n) >= 100 ? Math.round(Math.abs(n)) : Math.abs(n).toFixed(1)}%`;

/** How the run went, in words: "Opened 12 Nov, then +22%, +15%" or "Cut 3 times over 9 days: −20%, −35%, closed". */
export function howText(p: PositionMoves): string {
  const span = days(p.firstDate, p.lastDate);
  const over = span > 0 ? ` over ${span} ${span === 1 ? "day" : "days"}` : "";
  if (p.state === "building") {
    const adds = p.run.filter((s) => s.kind === "add").map((s) => pctText(s.pct ?? 0));
    if (p.fresh) return adds.length ? `Opened, then added ${adds.length === 1 ? "once" : `${adds.length} times`}${over}: ${adds.join(", ")}` : "New position";
    return `Added ${adds.length === 1 ? "once" : `${adds.length} times${over}`}: ${adds.join(", ")}`;
  }
  const cuts = p.run.map((s) => (s.kind === "close" ? "closed" : pctText(s.pct ?? 0)));
  if (p.state === "closed") return p.run.length === 1 ? "Closed in one go" : `Left in ${p.run.length} steps${over}: ${cuts.join(", ")}`;
  return `Cut ${p.run.length === 1 ? "once" : `${p.run.length} times${over}`}: ${cuts.join(", ")}`;
}

/* ------------------------------ the two sources ------------------------------ */

export function sigilUpdates(changes: SigilChange[]): MoveUpdate[] {
  const k = (x: { name: string; symbol: string }) => `${x.name}|${x.symbol}`;
  return changes
    .filter((c) => c.status === "ok")
    .map((c) => ({
      date: c.date,
      opened: c.added.map((a) => ({ key: k(a), name: a.name, symbol: a.symbol, amount: a.amount, valueUsd: a.totalUsd })),
      closed: c.removed.map((a) => ({ key: k(a), name: a.name, symbol: a.symbol, amount: a.amount, valueUsd: a.totalUsd })),
      resized: c.resized.map((r) => ({ key: k(r), name: r.name, symbol: r.symbol, from: r.from, to: r.to, valueUsd: r.totalUsd })),
    }));
}

export function astekzUpdates(changes: AstekzChange[]): MoveUpdate[] {
  return changes.map((c) => ({
    date: c.date,
    opened: c.bought.map((b) => ({ key: b.ticker, name: b.name, symbol: b.ticker, amount: b.qty, valueUsd: b.valueUsd })),
    closed: c.sold.map((b) => ({ key: b.ticker, name: b.name, symbol: b.ticker, amount: b.qty, valueUsd: b.valueUsd })),
    resized: c.resized.map((r) => ({ key: r.ticker, name: r.name, symbol: r.ticker, from: r.from, to: r.to, valueUsd: null })),
  }));
}

/* --------------------------------- the events --------------------------------- */

export interface MoveEvent {
  /** Stable across reads: the portfolio, the day, what happened, to what. */
  id: string;
  portfolio: "sigil" | "astekz";
  date: string;
  kind: "opened" | "closed";
  name: string;
  symbol: string;
  valueUsd: number | null;
}

/** Every position opened or closed, newest first: what a notification is given for. */
export function moveEvents(portfolio: MoveEvent["portfolio"], updates: MoveUpdate[]): MoveEvent[] {
  const out: MoveEvent[] = [];
  for (const u of updates) {
    for (const o of u.opened) out.push({ id: `${portfolio}:${u.date}:opened:${o.key}`, portfolio, date: u.date, kind: "opened", name: o.name, symbol: o.symbol, valueUsd: o.valueUsd });
    for (const c of u.closed) out.push({ id: `${portfolio}:${u.date}:closed:${c.key}`, portfolio, date: u.date, kind: "closed", name: c.name, symbol: c.symbol, valueUsd: c.valueUsd });
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.kind.localeCompare(b.kind) || a.symbol.localeCompare(b.symbol));
}
