/**
 * What happened when, for the strip under a chart and the marks on its candles.
 *
 * - The day's lean, from the coaches' calls: one per day. All who called the market one way make it that way;
 *   any two-sided call, or calls both ways, make it two-sided. "No bias" says nothing.
 * - The changes made to a trade (stop, target, entry moved, part closed), from the terminal's log.
 */
export type DaySide = "bullish" | "bearish" | "two-sided";
export interface DayLean {
  /** The UTC day, YYYY-MM-DD. */
  date: string;
  side: DaySide;
  /** Who called it, each with their own word. */
  who: { src: string; side: DaySide }[];
}

interface CallLike {
  date: string;
  source: string;
  items?: { instrument: string; bias?: string }[];
}

const SIDES: readonly string[] = ["bullish", "bearish", "two-sided"];

/** Each day's lean on a market (any of `instruments`, upper case), oldest first. `skip`: coaches switched off. */
export function dayLeans(calls: CallLike[], instruments: string[], skip: (src: string) => boolean = () => false): DayLean[] {
  const want = new Set(instruments.map((i) => i.toUpperCase()));
  const byDay = new Map<string, Map<string, DaySide>>();
  for (const c of calls) {
    if (!c?.date || skip(c.source)) continue;
    for (const it of c.items ?? []) {
      if (!want.has(String(it.instrument ?? "").toUpperCase()) || !SIDES.includes(String(it.bias))) continue;
      const day = byDay.get(c.date) ?? new Map<string, DaySide>();
      // A coach's later call of the day is merged into his one document: one word a coach a day.
      day.set(c.source, it.bias as DaySide);
      byDay.set(c.date, day);
    }
  }
  return Array.from(byDay.entries())
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([date, m]) => {
      const who = Array.from(m.entries()).map(([src, side]) => ({ src, side }));
      const sides = new Set(who.map((w) => w.side));
      const side: DaySide = sides.size === 1 ? who[0].side : "two-sided";
      return { date, side, who };
    });
}

export interface TradeEvent {
  /** Milliseconds. */
  at: number;
  tradeId: number | null;
  /** Short: "SL 129.07", "TP 105", "In 41.7", "−50%". */
  text: string;
}

interface LogLike {
  at: string;
  action: string;
  ok: boolean;
  tradeId: number | null;
  request: string | null;
}

/** The changes made to trades on one market (its names, any case), oldest first. */
export function tradeEvents(log: LogLike[], names: string[]): TradeEvent[] {
  const want = new Set(names.map((n) => n.toUpperCase()));
  const out: TradeEvent[] = [];
  for (const l of log) {
    if (l.action !== "trade-changed" || !l.ok || !l.request) continue;
    let r: { coin?: unknown; kind?: unknown; to?: unknown };
    try {
      r = JSON.parse(l.request);
    } catch {
      continue;
    }
    if (!want.has(String(r.coin ?? "").toUpperCase())) continue;
    const at = Date.parse(l.at);
    if (!Number.isFinite(at)) continue;
    const kind = String(r.kind ?? "");
    const to = Number(r.to);
    const closed = kind.match(/^closed (\d+)%$/);
    const text = closed ? `−${closed[1]}%` : kind === "stop" ? `SL ${to}` : kind === "target" ? `TP ${to}` : kind === "entry" ? `In ${to}` : null;
    if (text) out.push({ at, tradeId: l.tradeId, text });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** A day's lean as the chart draws it: the strip's colour, and what hovering it says. */
export interface DayMark {
  date: string;
  side: DaySide;
  title: string;
}
