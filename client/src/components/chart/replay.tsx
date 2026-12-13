
import { useEffect, useMemo, useState } from "react";
import type { TradeWithTags } from "@shared/schema";
import { type Level } from "@/components/chart-levels";
import { eventsInBar, levelsAt, replayEvents, type ReplayEvent } from "@shared/replay";
import { parseTerminalRef } from "@shared/terminal";
import { Pause, Play, SkipForward, StepForward, X } from "lucide-react";
import { pill, type Candle } from "@/components/chart/bits";

/* ------------------------------- the replay ------------------------------- */

const SPEEDS = [
  { id: 1, label: "1×", ms: 700 },
  { id: 2, label: "2×", ms: 350 },
  { id: 5, label: "5×", ms: 140 },
] as const;
/** Bars shown before the entry when the replay starts: enough context to read the setup. */
const RUNWAY = 30;

/**
 * The replay's clock. The tape is revealed one bar at a time; before a bar
 * is shown, every event that falls inside it is announced and the clock
 * stops, so the moment is read with the levels as they stood — the stop
 * before it moved, the target before it was taken — and resumes on request.
 */
export function useReplay(trade: TradeWithTags, candles: Candle[]) {
  const [on, setOn] = useState(false);
  const [cursor, setCursor] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]["id"]>(1);
  /** The events the clock stopped on, read until the trader continues. */
  const [pausedOn, setPausedOn] = useState<ReplayEvent[]>([]);
  const ref = useMemo(() => parseTerminalRef(trade.terminal), [trade.terminal]);
  const events = useMemo(() => replayEvents(trade, ref), [trade, ref]);
  const entryMs = new Date(trade.entryTime).getTime();
  const entryIndex = useMemo(() => {
    const i = candles.findIndex((k) => k.t > entryMs);
    return Math.max(0, (i === -1 ? candles.length : i) - 1);
  }, [candles, entryMs]);
  // The bar's width from the tightest gap among the first bars, so a hole at the start does not stretch every bar.
  const barMs = useMemo(() => {
    let best = Infinity;
    for (let i = 1; i < Math.min(candles.length, 50); i++) {
      const d = candles[i].t - candles[i - 1].t;
      if (d > 0 && d < best) best = d;
    }
    return Number.isFinite(best) ? best : 60_000;
  }, [candles]);
  const untilMs = candles.length ? candles[Math.min(cursor, candles.length - 1)].t + barMs - 1 : 0;
  const atEnd = cursor >= candles.length - 1;

  const start = () => {
    setCursor(Math.max(0, entryIndex - RUNWAY));
    setPausedOn([]);
    setPlaying(true);
    setOn(true);
  };
  const stop = () => {
    setOn(false);
    setPlaying(false);
    setPausedOn([]);
  };
  /** One bar on. Returns false, and stops the clock, when the next bar holds an event. */
  const step = (announce = true) => {
    if (atEnd) {
      setPlaying(false);
      return false;
    }
    const next = cursor + 1;
    const prevEnd = untilMs;
    const nextEnd = candles[next].t + barMs - 1;
    const inside = eventsInBar(events, prevEnd, nextEnd);
    setCursor(next);
    if (announce && inside.length) {
      setPausedOn(inside);
      setPlaying(false);
      return false;
    }
    setPausedOn([]);
    return true;
  };
  /** Straight to the next event, wherever it is. */
  const nextEvent = () => {
    const after = events.find((e) => e.at > untilMs);
    if (!after) {
      setCursor(candles.length - 1);
      setPlaying(false);
      return;
    }
    const i = candles.findIndex((k) => k.t + barMs - 1 >= after.at);
    const target = i === -1 ? candles.length - 1 : i;
    setCursor(target);
    setPausedOn(eventsInBar(events, untilMs, candles[target].t + barMs - 1));
    setPlaying(false);
  };
  const resume = () => {
    setPausedOn([]);
    setPlaying(true);
  };

  useEffect(() => {
    if (!on || !playing) return;
    const ms = SPEEDS.find((x) => x.id === speed)?.ms ?? 700;
    const id = window.setInterval(() => step(), ms);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, playing, speed, cursor, candles]);

  // Leaving the trade, or a new set of bars (another timeframe), ends the replay rather than
  // replaying the wrong tape. A refetch of the same window is not a new set.
  const tape = `${trade.id}:${candles[0]?.t ?? 0}:${barMs}`;
  useEffect(() => {
    setOn(false);
    setPlaying(false);
    setPausedOn([]);
  }, [tape]);

  const now = levelsAt(events, untilMs);
  const shown = useMemo(() => events.filter((e) => e.at <= untilMs), [events, untilMs]);
  const levels = useMemo<Level[]>(() => {
    const out: Level[] = [];
    const original = events[0]?.stop ?? null;
    out.push({ price: trade.entryPrice, label: "entry", color: "entry", dashed: false });
    if (now.stop != null) out.push({ price: now.stop, label: "stop", color: "stop", dashed: false });
    if (original != null && now.stop != null && Math.abs(original - now.stop) > 1e-9) out.push({ price: original, label: "stop at entry", color: "stop", dashed: true, faint: true });
    now.targets.forEach((p, i) => out.push({ price: p, label: i === 0 ? "target" : `tp${i + 1}`, color: "target", dashed: i > 0 }));
    if (now.done && trade.exitPrice != null) out.push({ price: trade.exitPrice, label: "exit", color: "exit", dashed: false });
    return out;
  }, [events, now.stop, now.targets, now.done, trade.entryPrice, trade.exitPrice]);

  const when = candles.length ? new Date(candles[Math.min(cursor, candles.length - 1)].t) : null;
  return { on, start, stop, step: () => step(false), nextEvent, resume, playing, setPlaying, speed, setSpeed, pausedOn, cursor, total: candles.length, atEnd, untilMs, when, levels, shown, events, inTrade: now.inTrade, done: now.done };
}

const kindTone: Record<ReplayEvent["kind"], string> = {
  entry: "text-sky-400",
  stop: "text-loss",
  target: "text-gain",
  partial: "text-amber-400",
  add: "text-sky-300",
  exit: "text-foreground",
  "plan-hit": "text-muted-foreground",
};

export function ReplayBar({ replay }: { replay: ReturnType<typeof useReplay> }) {
  const r = replay;
  const bar = "flex h-6 w-6 items-center justify-center rounded border border-border text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-40";
  const passed = r.shown.length;
  return (
    <div className="mb-2 rounded-md border border-border/70 bg-secondary/30 px-2 py-1.5" data-testid="replay-bar">
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        <button type="button" onClick={() => (r.playing ? r.setPlaying(false) : r.pausedOn.length ? r.resume() : r.setPlaying(true))} className={bar} disabled={r.atEnd} title={r.playing ? "Pause" : "Play"} data-testid="button-replay-play">
          {r.playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
        </button>
        <button type="button" onClick={r.step} className={bar} disabled={r.atEnd} title="One bar" data-testid="button-replay-step">
          <StepForward className="h-3 w-3" />
        </button>
        <button type="button" onClick={r.nextEvent} className={bar} disabled={r.atEnd || passed >= r.events.length} title="Next event" data-testid="button-replay-next">
          <SkipForward className="h-3 w-3" />
        </button>
        <span className="ml-1 flex items-center gap-0.5" data-testid="replay-speeds">
          {SPEEDS.map((sp) => (
            <button key={sp.id} type="button" onClick={() => r.setSpeed(sp.id)} className={pill(r.speed === sp.id)} aria-pressed={r.speed === sp.id} data-testid={`button-replay-speed-${sp.id}`}>
              {sp.label}
            </button>
          ))}
        </span>
        <span className="ml-2 font-mono text-muted-foreground" data-testid="replay-clock">
          {r.when ? r.when.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) : ""}
        </span>
        <span className="text-muted-foreground">
          {r.done ? "closed" : r.inTrade ? "in the trade" : "before the entry"} · {passed}/{r.events.length} events
        </span>
        <span className="ml-auto flex items-center gap-1">
          <span className="h-1 w-24 overflow-hidden rounded bg-border">
            <span className="block h-full bg-primary/70" style={{ width: `${r.total > 1 ? Math.round((r.cursor / (r.total - 1)) * 100) : 0}%` }} />
          </span>
          <button type="button" onClick={r.stop} className={bar} title="Leave the replay" data-testid="button-replay-exit">
            <X className="h-3 w-3" />
          </button>
        </span>
      </div>
      {r.pausedOn.length > 0 && (
        <div className="mt-1.5 space-y-0.5 border-t border-border/50 pt-1.5" data-testid="replay-paused">
          {r.pausedOn.map((e, i) => (
            <div key={i} className="flex items-baseline gap-2 text-[12px]">
              <span className={`font-mono text-[11px] uppercase tracking-wider ${kindTone[e.kind]}`}>{e.kind === "plan-hit" ? "tape" : e.kind}</span>
              <span className="text-foreground/90">{e.text}</span>
            </div>
          ))}
          <p className="text-[11px] text-muted-foreground">Paused here. Play or step to go on.</p>
        </div>
      )}
      {r.atEnd && r.pausedOn.length === 0 && <p className="mt-1 text-[11px] text-muted-foreground">End of the tape.</p>}
    </div>
  );
}
