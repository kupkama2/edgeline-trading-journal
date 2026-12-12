/**
 * The coaches' levels for the terminal's chart, and which coaches are on.
 *
 * Reads the Call Sheet's documents alone (not its candles, which are most of
 * its weight): the terminal has its own tape. An account without the Call
 * Sheet gets no levels and no switches, and nothing else changes for it.
 */
import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { withOwn } from "@shared/call-sheet-trades";
import { coachName, coachShort, type CallCtx, type CoachSource, type Tier } from "@shared/call-sheet-view";
import { levelInstruments, terminalLevels, type ContextLevel } from "@shared/terminal-levels";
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
    if (!ctx || !symbol) return { coaches: [], levels: [], toggle };
    const read = terminalLevels(ctx, levelInstruments(feed, symbol), off, near, (src) => coachColor(ctx, src));
    const coaches = read.sources.map((id) => ({ id, short: coachShort(ctx, id), name: coachName(ctx, id), color: coachColor(ctx, id), on: !off.has(id) }));
    return { coaches, levels: read.levels, toggle };
  }, [ctx, symbol, feed, off, near, toggle]);
}
