/**
 * The coaches' levels for the terminal's chart, and which coaches are on.
 *
 * Reads the Call Sheet's documents alone (not its candles, which are most of
 * its weight): the terminal has its own tape. An account without the Call
 * Sheet gets no levels and no switches, and nothing else changes for it.
 */
import { dayLeans, type DayMark } from "@shared/chart-events";
import { useCallback, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { entryRange, isInferred, withOwn } from "@shared/call-sheet-trades";
import { coachTradeBoxes, type PastBox, type WaitingBox } from "@shared/coach-trade-boxes";
import { coachName, coachShort, isHidden, isUntracked, tierOf, type CallCtx, type CoachSource, type Tier } from "@shared/call-sheet-view";
import { earlierContext, levelInstruments, sheetTickers, terminalDrawings, terminalLevels, type CoachContext, type ContextLevel } from "@shared/terminal-levels";
import { toChartDrawings, type ChartDrawing } from "@shared/call-sheet-drawings";
import { downColor, upColor } from "@/lib/chart-theme";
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

const ORDER_KEY = () => scopedKey("edgeline.terminal.coach-order.v1");
const readOrder = (): string[] => {
  try {
    const list = JSON.parse(localStorage.getItem(ORDER_KEY()) ?? "[]");
    return Array.isArray(list) ? list.map(String) : [];
  } catch {
    return [];
  }
};
/** Ids in the owner's order first, the rest after in the order they came. */
export const inOrder = <T extends { id: string }>(list: T[], order: string[]): T[] => {
  const at = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? order.length : i;
  };
  return list.map((c, i) => ({ c, i })).sort((a, b) => at(a.c.id) - at(b.c.id) || a.i - b.i).map((x) => x.c);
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
  /** Every coach the Call Sheet follows (muted ones left out), in the owner's order: `here` when he has levels on this market. */
  all: (CoachSwitch & { group: string; here: boolean; tier: Tier })[];
  /** The Call Sheet's section order for the picker (coachPrefs.groupOrder); the other groups go under "Others". */
  groupOrder: string[];
  /** Swap two coaches in the owner's order. */
  swap: (a: string, b: string) => void;
  /** Move a coach one place up (-1) or down (1) in that order. */
  move: (id: string, by: -1 | 1) => void;
  levels: ContextLevel[];
  /** One coach alone: his levels on this market from his calls of the week before the one shown, each with its day. */
  earlier: ContextLevel[];
  /** What each coach said on this market, for the panel under the chart. */
  said: (CoachContext & { name: string; short: string; color: string })[];
  /** Their open trades on it: an arrow at the bar each was opened in. */
  marks: { at: number; price: number; long: boolean; text: string; color: string }[];
  /** The Call Sheet's markets to walk through: BTC, ES, NQ first, then the latest posted on. */
  tickers: { instrument: string; at: string | null }[];
  /** What the coaches on the chart drew on their own charts of this market. */
  drawings: ChartDrawing[];
  /** Each day's lean the coaches on the chart called on this market, for the strip above the dates. */
  days: DayMark[];
  /** The shown coaches' trades on it as position boxes: waiting past the last candle, running and recently done from their fill. */
  trades: { waiting: WaitingBox[]; past: PastBox[] };
  toggle: (id: string) => void;
  /** Exactly these coaches on, every other off. */
  only: (ids: string[]) => void;
}

/** The price in steps of a fifth of a percent: the fading follows the price without redrawing on every tick. */
const coarse = (last: number | null): number | null => (last != null && last > 0 ? Math.exp(Math.round(Math.log(last) * 500) / 500) : null);

export function useCoachLevels(symbol: string | null, last: number | null, feed: "binance" | "hyperliquid" | "sheet" = "binance", solo: string | null = null, post?: CallCtx): CoachLevels {
  const sheet = useQuery<CallSheetData>({ queryKey: ["/api/call-sheet"], enabled: !post, staleTime: 60_000 });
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
  const [order, setOrder] = useState<string[]>(readOrder);
  const everyoneRef = useRef<string[]>([]);
  const showOnly = useCallback((ids: string[]) => {
    const keep = new Set(ids);
    const next = new Set(everyoneRef.current.filter((id) => !keep.has(id)));
    setOff(next);
    try {
      localStorage.setItem(OFF_KEY(), JSON.stringify(Array.from(next)));
    } catch {
      /* not kept */
    }
  }, []);
  const ctx = useMemo<CallCtx | null>(() => {
    if (post) return post;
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
  }, [sheet.data, post]);
  const groupOrder = useMemo<string[]>(() => {
    const v = (sheet.data?.meta as { coachPrefs?: { groupOrder?: unknown } } | undefined)?.coachPrefs?.groupOrder;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  }, [sheet.data]);
  const near = coarse(last);
  // Every coach, for the picker: the owner's order, then the sheet's.
  const everyone = useMemo(() => (ctx ? inOrder(Object.keys(ctx.sources).filter((id) => !isHidden(ctx, id)).map((id) => ({ id })), order).map((c) => c.id) : []), [ctx, order]);
  everyoneRef.current = everyone;
  const move = useCallback(
    (id: string, by: -1 | 1) => {
      const i = everyone.indexOf(id);
      const j = i + by;
      if (i < 0 || j < 0 || j >= everyone.length) return;
      const next = [...everyone];
      [next[i], next[j]] = [next[j], next[i]];
      setOrder(next);
      try {
        localStorage.setItem(ORDER_KEY(), JSON.stringify(next));
      } catch {
        /* not kept */
      }
    },
    [everyone],
  );
  const swap = useCallback(
    (a: string, b: string) => {
      const i = everyone.indexOf(a);
      const j = everyone.indexOf(b);
      if (i < 0 || j < 0) return;
      const next = [...everyone];
      [next[i], next[j]] = [next[j], next[i]];
      setOrder(next);
      try {
        localStorage.setItem(ORDER_KEY(), JSON.stringify(next));
      } catch {
        /* not kept */
      }
    },
    [everyone],
  );
  return useMemo(() => {
    const tickers = ctx ? sheetTickers(ctx) : [];
    if (!ctx || !symbol) return { coaches: [], all: [], groupOrder, move, swap, levels: [], earlier: [], said: [], marks: [], tickers, drawings: [], days: [], trades: { waiting: [], past: [] }, toggle, only: showOnly };
    const all = terminalLevels(ctx, levelInstruments(feed, symbol), new Set(), near, (src) => coachColor(ctx, src));
    // One coach alone: everyone else is off for now (the switches keep their own state), and each level says its day.
    const only = solo && all.sources.includes(solo) ? solo : null;
    const hide = only ? new Set(all.sources.filter((s) => s !== only)) : off;
    const read0 = only ? terminalLevels(ctx, levelInstruments(feed, symbol), hide, near, (src) => coachColor(ctx, src)) : terminalLevels(ctx, levelInstruments(feed, symbol), off, near, (src) => coachColor(ctx, src));
    const dayOf = (d?: string) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");
    // His newest post's levels are plain; an older one's say their day.
    const newest = read0.levels.reduce((m, l) => (l.about?.date && l.about.date > m ? l.about.date : m), "");
    const read = only ? { ...read0, levels: read0.levels.map((l) => (l.title && l.about?.date && l.about.date < newest ? { ...l, title: `${l.title} · ${dayOf(l.about.date)}` } : l)) } : read0;
    const sw = (id: string) => ({ id, short: coachShort(ctx, id), name: coachName(ctx, id), color: coachColor(ctx, id), on: !hide.has(id) });
    const coaches = inOrder(read.sources.map(sw), everyone);
    const everyCoach = everyone.map((id) => ({ ...sw(id), group: String(ctx.sources[id]?.group ?? ""), here: read.sources.includes(id), tier: tierOf(ctx, id) }));
    const said = inOrder(read.coaches.map((c) => ({ ...c, id: c.src, name: coachName(ctx, c.src), short: coachShort(ctx, c.src), color: coachColor(ctx, c.src) })), everyone);
    const insts = levelInstruments(feed, symbol);
    // A coach's running trade on this market: where he got in. "since" when he posted it after it was already on.
    const marks = ctx.trades
      .filter((t) => t.status === "open" && insts.includes(String(t.instrument ?? "").toUpperCase()) && typeof t.entry === "number" && (t.side === "long" || t.side === "short") && !hide.has(t.source) && !isHidden(ctx, t.source) && !isUntracked(ctx, t))
      .map((t) => {
        const opened = Date.parse(String(t.openedAt ?? `${t.date}T12:00:00Z`));
        const posted = typeof t.postedAt === "string" ? Date.parse(t.postedAt) : NaN;
        const late = Number.isFinite(posted) && posted - opened > 30 * 60_000;
        const inferred = isInferred(t, "entry");
        // A click on the mark says what the coach wrote about the trade, as a level does.
        const pick: ContextLevel = {
          price: t.entry as number,
          priceHigh: null,
          title: "",
          color: coachColor(ctx, t.source),
          fade: 1,
          dashed: inferred,
          dotted: false,
          zone: false,
          box: false,
          src: t.source,
          about: {
            label: `${t.side} entry${inferred ? " · inferred" : late ? " · open before posted" : ""}${typeof t.stop === "number" ? ` · stop ${t.stop.toLocaleString("en-US")}` : ""}${typeof t.target === "number" ? ` · target ${t.target.toLocaleString("en-US")}` : ""}`,
            note: typeof t.note === "string" ? t.note : "",
            idea: typeof t.headline === "string" ? t.headline : "",
            date: String(t.date ?? ""),
            at: typeof t.postedAt === "string" ? t.postedAt : typeof t.openedAt === "string" ? t.openedAt : null,
            instrument: String(t.instrument ?? ""),
            inferred,
            link: typeof t.link === "string" && t.link ? t.link : null,
          },
        };
        return { at: opened, price: t.entry as number, long: t.side === "long", color: coachColor(ctx, t.source), text: `${coachShort(ctx, t.source)} ${t.side}${inferred ? " (entry inferred)" : late ? " (already open when posted)" : ""}`, pick };
      })
      .filter((m) => Number.isFinite(m.at));
    // One coach alone: his running or waiting trade drawn too, entry, stop and target from where it was posted.
    const tradeLines: ContextLevel[] = !only
      ? []
      : ctx.trades
          .filter((t) => t.source === only && (t.status === "open" || t.status === "planned") && insts.includes(String(t.instrument ?? "").toUpperCase()) && !isHidden(ctx, t.source) && !isUntracked(ctx, t))
          .flatMap((t) => {
            const at = String(t.postedAt ?? t.openedAt ?? "") || null;
            const about = (label: string) => ({ label: `${t.side ?? ""} ${label}`.trim(), note: typeof t.note === "string" ? t.note : "", idea: typeof t.headline === "string" ? t.headline : "", date: String(t.date ?? ""), at, instrument: String(t.instrument ?? "") });
            const line = (price: unknown, title: string, color: string, dashed: boolean): ContextLevel[] =>
              typeof price === "number" && Number.isFinite(price) ? [{ price, priceHigh: null, title, color, fade: 1, dashed, dotted: false, zone: false, box: false, trade: true, src: only, about: about(title) }] : [];
            const wait = t.status === "planned";
            // A range he waits to enter is one shaded zone, not a line at its middle.
            const range = wait ? entryRange(t) : null;
            // What his plan already draws (its entry zone, stop and target) is not drawn again; an entry only inferred
            // gives way to the one he wrote.
            const fromPlan = read.levels.filter((l) => l.src === only && l.trade === t.side && /\b(entry|stop|target)$/.test(l.about?.label ?? ""));
            const has = (price: unknown) => typeof price === "number" && fromPlan.some((l) => Math.abs(l.price - price) <= Math.abs(price) * 1e-4 || (l.priceHigh != null && price >= Math.min(l.price, l.priceHigh) && price <= Math.max(l.price, l.priceHigh)));
            const planEntry = fromPlan.some((l) => /entry$/.test(l.about?.label ?? ""));
            // His range stands unless the plan draws all of it; that its middle was worked out says nothing against its edges.
            const planRange = range && fromPlan.some((l) => l.priceHigh != null && Math.min(l.price, l.priceHigh) <= range.lo * 1.0001 && Math.max(l.price, l.priceHigh) >= range.hi * 0.9999);
            return [
              ...((range ? planRange : has(t.entry) || (planEntry && isInferred(t, "entry"))) ? [] : line(range?.lo ?? t.entry, wait ? "limit" : "entry", coachColor(ctx, only), wait || isInferred(t, "entry")).map((l) => (range ? { ...l, priceHigh: range.hi, zone: true } : l))),
              ...(has(t.stop) ? [] : line(t.stop, "stop", "#ef4444", true)),
              ...(has(t.target) ? [] : line(t.target, "target", "#22c55e", true)),
            ];
          });
    // What he said before, behind what he says now: his levels from the week before this call, each from its own day.
    const now = only ? read.coaches.find((c) => c.src === only) : undefined;
    const earlier = !only || !now ? [] : earlierContext(ctx.calls, only, insts, now.at ?? `${now.date}T12:00:00Z`, [...read.levels.filter((l) => l.src === only), ...tradeLines], near).map((l) => ({ ...l, title: [l.title, dayOf(l.about?.date)].filter(Boolean).join(" · ") }));
    const drawings = terminalDrawings(ctx, insts, hide).flatMap((d) => toChartDrawings(d.drawings, coachColor(ctx, d.src), upColor(), downColor()));
    const word = { bullish: "Bullish", bearish: "Bearish", "two-sided": "Two-sided" } as const;
    const days: DayMark[] = dayLeans(ctx.calls as any[], insts, (src) => hide.has(src) || isHidden(ctx, src)).map((d) => ({
      date: d.date,
      side: d.side,
      title: `${new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })} · ${word[d.side]} · ${d.who.map((w) => `${coachShort(ctx, w.src)}${w.side !== d.side ? ` ${word[w.side].toLowerCase()}` : ""}`).join(", ")}`,
    }));
    const trades = coachTradeBoxes(
      ctx.trades.filter((t) => insts.includes(String(t.instrument ?? "").toUpperCase()) && !hide.has(t.source) && !isHidden(ctx, t.source) && !isUntracked(ctx, t)),
      ctx.now,
    );
    return { coaches, all: everyCoach, groupOrder, move, swap, levels: [...read.levels, ...tradeLines], earlier, said, marks, tickers, drawings, days, trades, toggle, only: showOnly };
  }, [ctx, symbol, feed, off, near, toggle, solo, everyone, move, swap, showOnly, groupOrder]);
}
