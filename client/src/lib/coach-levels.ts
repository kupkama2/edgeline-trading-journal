/**
 * The coaches' levels for the terminal's chart, and which coaches are on.
 *
 * Reads the Call Sheet's documents alone (not its candles, which are most of
 * its weight): the terminal has its own tape. An account without the Call
 * Sheet gets no levels and no switches, and nothing else changes for it.
 */
import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { isInferred, withOwn } from "@shared/call-sheet-trades";
import { coachName, coachShort, isUntracked, type CallCtx, type CoachSource, type Tier } from "@shared/call-sheet-view";
import { levelInstruments, terminalLevels, type CoachContext, type ContextLevel } from "@shared/terminal-levels";
import { coachColor, type CallSheetData } from "@/lib/call-sheet";
import { scopedKey } from "@/lib/scoped-storage";

const OFF_KEY = () => scopedKey("edgeline.terminal.coaches-off.v1");
const readOff = (): Set<string> => {
  try {
    const list = JSON.parse(localStorage.getItem(OFF_KEY()) ?? "[]");
    return new Set(Array.isArray(list) ? list.map(String) : []);
  } catch {
    return new Set();
  }
};

export interface CoachSwitch {
  id: string;
  short: string;
  name: string;
  color: string;
  on: boolean;
}
export interface CoachLevels {
  coaches: CoachSwitch[];
  levels: ContextLevel[];
  /** What each coach said on this market, for the panel under the chart. */
  said: (CoachContext & { name: string; short: string; color: string })[];
  /** Their open trades on it: an arrow at the bar each was opened in. */
  marks: { at: number; price: number; long: boolean; text: string; color: string }[];
  toggle: (id: string) => void;
}

/** The price in steps of a fifth of a percent: the fading follows the price without redrawing on every tick. */
const coarse = (last: number | null): number | null => (last != null && last > 0 ? Math.exp(Math.round(Math.log(last) * 500) / 500) : null);

export function useCoachLevels(symbol: string | null, last: number | null, feed: "binance" | "hyperliquid" | "sheet" = "binance"): CoachLevels {
  const sheet = useQuery<CallSheetData>({ queryKey: ["/api/call-sheet"], staleTime: 60_000 });
  const [off, setOff] = useState<Set<string>>(readOff);
  const toggle = useCallback((id: string) => {
    setOff((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(OFF_KEY(), JSON.stringify(Array.from(next)));
      } catch {
        /* not kept */
      }
      return next;
    });
  }, []);
  const ctx = useMemo<CallCtx | null>(() => {
    const d = sheet.data;
    if (!d?.calls?.length) return null;
    const meta = d.meta ?? {};
    return {
      calls: d.calls,
      trades: (d.trades ?? []).map(withOwn),
      candles: {},
      sources: (meta.sources?.sources ?? {}) as Record<string, CoachSource>,
      hidden: new Set<string>(),
      tiers: (meta.coachPrefs?.tiers ?? {}) as Record<string, Tier>,
      untracked: { trades: new Set<string>(meta.untracked?.trades ?? []), coaches: new Set<string>(meta.untracked?.coaches ?? []) },
      now: Date.now(),
    };
  }, [sheet.data]);
  const near = coarse(last);
  return useMemo(() => {
    if (!ctx || !symbol) return { coaches: [], levels: [], said: [], marks: [], toggle };
    const read = terminalLevels(ctx, levelInstruments(feed, symbol), off, near, (src) => coachColor(ctx, src));
    const coaches = read.sources.map((id) => ({ id, short: coachShort(ctx, id), name: coachName(ctx, id), color: coachColor(ctx, id), on: !off.has(id) }));
    const said = read.coaches.map((c) => ({ ...c, name: coachName(ctx, c.src), short: coachShort(ctx, c.src), color: coachColor(ctx, c.src) }));
    const insts = levelInstruments(feed, symbol);
    // A coach's running trade on this market: where he got in. "since" when he posted it after it was already on.
    const marks = ctx.trades
      .filter((t) => t.status === "open" && insts.includes(String(t.instrument ?? "").toUpperCase()) && typeof t.entry === "number" && (t.side === "long" || t.side === "short") && !off.has(t.source) && !isUntracked(ctx, t))
      .map((t) => {
        const opened = Date.parse(String(t.openedAt ?? `${t.date}T12:00:00Z`));
        const posted = typeof t.postedAt === "string" ? Date.parse(t.postedAt) : NaN;
        const late = Number.isFinite(posted) && posted - opened > 30 * 60_000;
        return { at: opened, price: t.entry as number, long: t.side === "long", color: coachColor(ctx, t.source), text: `${coachShort(ctx, t.source)} ${t.side}${isInferred(t, "entry") ? " (entry inferred)" : late ? " (already open when posted)" : ""}` };
      })
      .filter((m) => Number.isFinite(m.at));
    return { coaches, levels: read.levels, said, marks, toggle };
  }, [ctx, symbol, feed, off, near, toggle]);
}
