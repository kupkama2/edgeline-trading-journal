/**
 * The order side of the Terminal on a Hyperliquid market: a ticket sized by risk, and the trades of this market
 * that wait or run, each managed from its own panel. The prices are lines on the chart (dragged there, typed
 * here); a send always takes two clicks, the second on a button that says exactly what goes.
 */
import { SymbolIcon } from "@/components/symbol-icon";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { fmtAmount, fmtMoney } from "@shared/metrics";
import { parseLooseNumber } from "@shared/loose-number";
import type { TradeWithTags } from "@shared/schema";
import { currentStop } from "@shared/stops";
import { openBasis } from "@/lib/stop-title";
import { bookedSoFar, positionLedger, takenParts } from "@shared/fills";
import { levelInstruments } from "@shared/terminal-levels";
import type { Level, LevelField } from "@/components/chart-levels";
import { useAllTrades } from "@/lib/data";
import { useTerminalLog } from "@/lib/terminal";
import { useHlAct, useHlExits, useHlKey, useHlPreview, useHlSend, useHlStatus, type HlExits, type HlPlanIn } from "@/lib/terminal-hl";
import { useToast } from "@/hooks/use-toast";
import { ownitMovesEntry, ownitMovesExits, reloadOwnitTab, sendOwnitEntry, sendOwnitExits, sendOwnitTicket, useOwnitBridge } from "@/lib/ownit-bridge";
import { VENUE_TICK_KEY, readRisk, saveRisk } from "@/lib/venues";
import type { TradeSetup } from "@/lib/trade-setup";
import { scopedKey } from "@/lib/scoped-storage";
import { SEND_LOG_KEEP } from "@/lib/chart-sync";
import { useTakenIn } from "@/lib/kept";
import { Check, ChevronDown, CircleAlert, History, ArrowDownRight, ArrowUpRight, Eye, EyeOff, X } from "lucide-react";
import { FIB_LEVELS, liveFibs, useCreateRule, usePegLevel, useRules } from "@/lib/terminal-rules";
import { coeffName, fibAt, fibUp, px as pxOf, type PegSource } from "@shared/terminal-rules";
import { ownitOnly, twinOf, type OwnitSend } from "@shared/ownit-sends";
import { pegStep } from "@shared/ownit-peg";
import { OWNIT_SENDS_KEY, VenueMark, readOwnitSends } from "@/lib/venue-marks";
import { buildEntryContext, type ChartNow, type EntryContext, type EntryLevel } from "@shared/entry-context";

const n = (s: string): number | null => {
  const v = parseLooseNumber(s);
  return v != null && v > 0 ? v : null;
};
/** The venue's partials with each share of the position as it was opened (what the server sizes them from), not of what is left. */
function ofOpened(t: TradeWithTags, e: HlExits) {
  const opened = positionLedger(t).initialQty;
  const base = Number.isFinite(opened) && opened > 0 ? Math.max(opened, e.size) : e.size;
  const share = <P extends { size: number; pct: number }>(p: P): P => ({ ...p, pct: base > 0 ? Math.round((p.size / base) * 1000) / 10 : p.pct });
  return { ...e, base, partials: e.partials.map(share), stops: (e.stops ?? []).map(share) };
}
const said = (err: any) => String(err?.message ?? err).replace(/^\d+:\s*/, "").replace(/^\{"message":"(.*)"\}$/, "$1").slice(0, 220);
/** The trades he took off the chart (their ids); the rest are drawn faintly behind the one in focus. */
const HIDDEN_KEY = "edgeline.terminal.hl-hidden-trades.v1";
const readHidden = (): Set<number> => {
  try {
    const v = JSON.parse(localStorage.getItem(scopedKey(HIDDEN_KEY)) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "number") : []);
  } catch {
    return new Set();
  }
};
/** The markets whose trades he keeps off the chart altogether (each trade's own eye is kept as it was). */
const OFF_KEY = "edgeline.terminal.hl-trades-off.v1";
const readOff = (): Set<string> => {
  try {
    const v = JSON.parse(localStorage.getItem(scopedKey(OFF_KEY)) ?? "[]");
    return new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
  } catch {
    return new Set();
  }
};
const TICK_KEY = VENUE_TICK_KEY;
const LOG_KEY = "edgeline.terminal.send-log.v1";
/** One press of Send: the trade, and what each ticked venue answered. */
interface SendLog {
  at: string;
  coin: string;
  long: boolean;
  entry: number;
  results: { venue: "HL" | "Ownit"; ok: boolean; text: string }[];
}
function SendHistory({ log }: { log: SendLog[] }) {
  const failed = log[0].results.filter(r => !r.ok);
  return (
    <details key={log[0].at} open={failed.length > 0} className="group/history border-t border-border/60 bg-card text-xs" data-testid="send-log">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 font-medium transition-colors hover:bg-secondary/60">
        <History size={14} className="text-muted-foreground" /> Send history
        {failed.length > 0 && <span className="ml-auto flex items-center gap-1 text-loss"><CircleAlert size={13} />Check {failed.map(r => r.venue).join(" + ")}</span>}
        <ChevronDown size={14} className={`${failed.length ? "" : "ml-auto"} -rotate-90 text-muted-foreground transition-transform group-open/history:rotate-0`} />
      </summary>
      {log.slice(0, 5).map((e, i) => (
        <details key={e.at} open={i === 0 && failed.length > 0} className="group/send" data-testid="send-log-row">
          <summary className="grid cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 px-3 py-2 tabular-nums transition-colors hover:bg-secondary/60 group-open/send:bg-secondary/40">
            <time className="text-[11px] text-muted-foreground">{new Date(e.at).toLocaleTimeString([], { hour:"2-digit", minute:"2-digit", hour12:false })}</time>
            <span className="flex min-w-0 items-center gap-1.5">
              <SymbolIcon symbol={e.coin} size={16} /><b className="truncate font-medium">{e.coin.replace(/^.*:/, "")}</b>
              {e.long ? <ArrowUpRight aria-label="Long" size={14} className="shrink-0 text-gain" /> : <ArrowDownRight aria-label="Short" size={14} className="shrink-0 text-loss" />}
              <span className="truncate text-muted-foreground max-sm:hidden">{e.entry}</span>
            </span>
            <span className="flex items-center gap-2 text-[11px]">{e.results.map(r => (
              <span key={r.venue} className="inline-flex items-center gap-1" title={r.text}>
                {r.venue}{!r.ok ? <CircleAlert aria-label="Check result" size={13} className="text-loss" /> : r.text.startsWith("form filled") ? " · draft" : <Check aria-label="Accepted" size={13} className="text-muted-foreground" />}
              </span>
            ))}</span>
            <ChevronDown size={13} className="-rotate-90 text-muted-foreground transition-transform group-open/send:rotate-0" />
          </summary>
          <div className="space-y-1 bg-background/40 px-3 py-2 text-[11px] leading-relaxed">
            <div className="sm:hidden">{e.coin} · {e.long ? "Long" : "Short"} · {e.entry}</div>
            {e.results.map(r => <div key={r.venue} className="grid grid-cols-[44px_1fr] gap-1">
              <span className="text-muted-foreground">{r.venue}</span>
              <span className={`[overflow-wrap:anywhere] ${r.ok ? "" : "text-loss"}`}>{r.text}</span>
            </div>)}
          </div>
        </details>
      ))}
    </details>
  );
}

const readLog = (): SendLog[] => {
  try {
    const v = JSON.parse(localStorage.getItem(scopedKey(LOG_KEY)) ?? "[]");
    return Array.isArray(v) ? v.filter((e) => e && typeof e.at === "string" && Array.isArray(e.results)) : [];
  } catch {
    return [];
  }
};

const SENDS_KEY = OWNIT_SENDS_KEY;
const readSends = readOwnitSends;
const writeSends = (v: OwnitSend[]) => {
  try {
    localStorage.setItem(scopedKey(SENDS_KEY), JSON.stringify(v.slice(0, 100)));
  } catch {
    /* kept only where storage works */
  }
};
export interface HlDeskHandle {
  /** A line dragged on the chart. */
  /** A line dragged on the chart: a trade's (tradeId) is moved on the venue when let go; the ticket's fills its field. */
  onLevel: (field: LevelField, price: number, done: boolean, tradeId?: number) => void;
  /** A trade of this market under the mouse in another list: drawn on the chart while it stays there. */
  hover: (id: number | null) => void;
  /** A trade clicked in another list: kept on the chart with its settings open; clicked again, let go. */
  pick: (id: number) => void;
  /** A double click on the chart at a price: the running trade's exits offered there. False when no trade is running here. */
  manageAt: (price: number, clientX: number, clientY: number, boxId?: number | null) => boolean;
  /** A trade waiting to fill, clicked on the chart: picked (not let go when clicked again). */
  select: (id: number) => void;
}

const field = "w-full rounded border border-border/60 bg-background px-2 py-1 text-right font-mono text-[13px] outline-none focus:border-primary";
const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="grid grid-cols-[64px_minmax(0,1fr)] items-center gap-2 text-[12px] text-muted-foreground">
    {label}
    {children}
  </label>
);

/** A trade as a position box; `from`: when it was placed (ms), none for the ticket not sent yet. */
export type PlanBox = { tag?: import("./trade-box-shade").TradeBox["tag"]; id?: number; side: "long" | "short"; entry: number; stop: number; target: number | null; from?: number | null; was?: { entry: number; stop: number; target: number | null } | null; open?: import("./trade-box-shade").TradeBox["open"] };

export const HlDesk = forwardRef<
  HlDeskHandle,
  {
    otherMarkets?: React.ReactNode;
    coin: string;
    last: number | null;
    onLines: (l: Level[]) => void;
    /** A trade handed over to be set up (a drawn long or short, the AI's version, one read off a pasted chart); n tells two hand-overs apart. */
    setup: (TradeSetup & { n: number }) | null;
    /** The trade to draw as a position box on the chart: the ticket's, or the one picked to manage. */
    onBox: (b: PlanBox | null) => void;
    /** The other trades with their eye on, each drawn as its own lighter box. */
    onKept?: (b: PlanBox[]) => void;
    /** How many trades have a change dragged on the chart waiting to be confirmed. */
    onPending?: (n: number) => void;
    /** What the chart has drawn now (its levels, fibs and timeframe): asked once as an order goes out, kept with its trade. */
    chartNow?: () => ChartNow;
  }
>(function HlDesk({ otherMarkets, coin, last, onLines, setup, onBox, onKept, onPending, chartNow }, ref) {
  const { toast } = useToast();
  const status = useHlStatus();
  const acct = status.data?.accounts[0] ?? null;
  const journal = useAllTrades().data;
  const names = useMemo(() => levelInstruments("hyperliquid", coin), [coin]);
  // This market's trades on this account that wait or run.
  const mine = useMemo(() => {
    const all = (journal ?? []).filter((t) => acct && t.account === acct.name && (t.status === "pending" || t.status === "open") && names.includes(t.symbol.toUpperCase()));
    // Positions on first, then the orders waiting; within each, the entry nearest the price.
    const on = (t: TradeWithTags) => (t.status === "open" ? 0 : 1);
    return last != null ? all.sort((a, b) => on(a) - on(b) || Math.abs(a.entryPrice - last) - Math.abs(b.entryPrice - last)) : all.sort((a, b) => on(a) - on(b) || b.entryTime.localeCompare(a.entryTime));
  }, [journal, acct, names, last]);
  const [picked, setPicked] = useState<number | null>(null);
  const live = mine.find((t) => t.id === picked) ?? null;
  // A trade under the mouse in the list: drawn on the chart in place of the picked one, without a click.
  const [hovered, setHovered] = useState<number | null>(null);
  const shown = mine.find((t) => t.id === hovered) ?? live;
  const [hidden, setHidden] = useState<Set<number>>(readHidden);
  useTakenIn(HIDDEN_KEY, () => setHidden(readHidden()));
  const [offCoins, setOffCoins] = useState<Set<string>>(readOff);
  const tradesOff = offCoins.has(coin);
  const toggleOff = () =>
    setOffCoins((was) => {
      const next = new Set(was);
      if (!next.delete(coin)) next.add(coin);
      try {
        localStorage.setItem(scopedKey(OFF_KEY), JSON.stringify(Array.from(next)));
      } catch {
        /* private mode: kept for this visit only */
      }
      return next;
    });
  const toggleHidden = (id: number) =>
    setHidden((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      try {
        // Only ids of trades still on: a closed one's switch goes with it.
        localStorage.setItem(scopedKey(HIDDEN_KEY), JSON.stringify(Array.from(next).filter((x) => (journal ?? []).some((t) => t.id === x && (t.status === "pending" || t.status === "open")))));
      } catch {
        /* private mode: kept for this visit only */
      }
      return next;
    });
  useEffect(() => {
    setPicked(null);
    setHovered(null);
  }, [coin]);

  const [long, setLong] = useState(true);
  const [entry, setEntry] = useState("");
  const [stop, setStop] = useState("");
  const [target, setTarget] = useState("");
  const [risk, setRisk] = useState(() => readRisk("hl"));
  /*
   * Where the entry comes from: a price typed or dragged, or a level the order follows on the venue (a watched
   * Fib's level, the VWAP). Pegged, the entry field shows the level and the order is re-priced as it moves.
   */
  const [peg, setPeg] = useState("");
  const [pegFib, setPegFib] = useState(false);
  // A following order's stop at one price that stays, and when the idea is off: price through a level, or hours unfilled.
  const [pegStopFixed, setPegStopFixed] = useState(false);
  const [voidAt, setVoidAt] = useState("");
  const [voidHours, setVoidHours] = useState("");
  const rulesQ = useRules();
  const fibs = useMemo(() => liveFibs(rulesQ.data?.rules, coin), [rulesQ.data, coin]);
  const source: PegSource | null = useMemo(() => {
    if (peg.startsWith("vwap:")) return { vwap: peg.slice(5) as "day" | "week" | "month" };
    const m = /^fib:(\d+):([\d.]+)$/.exec(peg);
    return m ? { fib: { fibId: Number(m[1]), coeff: Number(m[2]) } } : null;
  }, [peg]);
  const pegFibState = source && "fib" in source ? fibs.find((f) => f.id === source.fib.fibId)?.state ?? null : null;
  const level = usePegLevel(coin, source).data?.level ?? null;
  // The level the entry last followed, for this peg: when it moves, the box moves as the order will on the venue.
  const followed = useRef<{ peg: string; level: number } | null>(null);
  useEffect(() => {
    if (!source || level == null) {
      followed.current = null;
      return;
    }
    const was = followed.current;
    followed.current = { peg, level };
    setEntry(String(Number(level.toPrecision(7))));
    const by = was && was.peg === peg ? level - was.level : 0;
    // "On the fib" keeps a place among the Fib's levels, not a distance: those are left where they were put.
    if (!by || pegFib) return;
    const move = (x: string) => (Number(x) > 0 ? String(Number((Number(x) + by).toPrecision(7))) : x);
    if (!pegStopFixed) setStop(move);
    setTarget(move);
  }, [level, peg]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    setPeg("");
    setPegFib(false);
    setPegStopFixed(false);
    setVoidAt("");
    setVoidHours("");
  }, [coin]);
  const createRule = useCreateRule();
  const [sure, setSure] = useState(false);
  // The ticket is out of sight until a trade is handed to it ("set it up"): it opens filled in, the risk left to choose.
  const [open, setOpen] = useState(false);
  // What a drawn position handed over: while the ticket still holds exactly that, the drawing is the box on the chart.
  const drawn = useRef<string | null>(null);
  // Where the ticket's prices came from (a drawn position, the AI's or the chat's setup), while it still holds them.
  const handed = useRef<{ from: TradeSetup["from"]; sig: string } | null>(null);
  useEffect(() => {
    setEntry("");
    setStop("");
    setTarget("");
    setOpen(false);
    drawn.current = null;
  }, [coin]);
  useEffect(() => {
    if (!setup) return;
    const v = (x: number) => String(Number(x.toPrecision(7)));
    setLong(setup.side === "long");
    setEntry(v(setup.entry));
    setStop(setup.stop > 0 ? v(setup.stop) : "");
    if (setup.peg) setPeg(setup.peg);
    setTarget(setup.target != null ? v(setup.target) : "");
    drawn.current = setup.from === "drawn" ? `${v(setup.entry)}|${v(setup.stop)}|${setup.target != null ? v(setup.target) : ""}` : null;
    handed.current = { from: setup.from, sig: `${v(setup.entry)}|${v(setup.stop)}|${setup.target != null ? v(setup.target) : ""}` };
    // The risks he named (through the chat), and those venues ticked.
    if (setup.risk?.hl != null) {
      setRisk(String(setup.risk.hl));
      saveRisk("hl", String(setup.risk.hl));
    }
    if (setup.risk?.ownit != null) {
      setOwRisk(String(setup.risk.ownit));
      saveRisk("ownit", String(setup.risk.ownit));
    }
    if (setup.risk && (setup.risk.hl != null || setup.risk.ownit != null)) setTick((t) => ({ hl: setup.risk!.hl != null || t.hl, ownit: setup.risk!.ownit != null || t.ownit }));
    arm.current = setup.arm ? Date.now() : 0;
    setPicked(null);
    setOpen(true);
  }, [setup?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  /** When a hand-over asked for it: the moment the ticket is sized and clean, the Send button waits for the one confirm. */
  const arm = useRef(0);
  // Any change to the plan takes the confirm back: the second click is for exactly what the button says.
  
  // The side follows the stop: under the entry is a long.
  useEffect(() => {
    const e = n(entry);
    const s = n(stop);
    if (e != null && s != null && e !== s) setLong(s < e);
  }, [entry, stop]);

  const plan: HlPlanIn | null = useMemo(() => {
    const e = n(entry);
    const s = n(stop);
    const r = n(risk);
    return acct && e != null && s != null && r != null ? { account: acct.name, coin, long, entry: e, stop: s, target: n(target), risk: r } : null;
  }, [acct, coin, long, entry, stop, target, risk]);
  const preview = useHlPreview(plan);
  const p = plan ? preview.data ?? null : null;
  const send = useHlSend();
  const act = useHlAct();
  /* The open position's partial take-profits, drawn on its lines. */
  const anyOpen = (journal ?? []).some((t) => acct && t.account === acct.name && t.status === "open");
  const exits = useHlExits(acct?.name ?? null, coin, anyOpen).data;
  const openOf = (t: TradeWithTags) =>
    t.status === "open" ? { size: Number(positionLedger(t).openQty.toPrecision(8)), booked: bookedSoFar(t)?.booked ?? null, initialStop: t.initialStop ?? null, taken: takenParts(t).map((p) => ({ price: p.price, time: Date.parse(p.time), pct: p.pct, pnl: p.pnl })), ...(() => {
      const e = exits && exits.size > 0 && exits.long === (t.direction === "long") ? ofOpened(t, exits) : null;
      return { initial: e?.base, partials: e ? e.partials.map((p) => ({ price: p.price, pct: p.pct, size: p.size })) : [], stops: e ? (e.stops ?? []).map((p) => ({ price: p.price, pct: p.pct, size: p.size })) : [] };
    })() } : null;
  const busy = send.isPending || act.isPending || createRule.isPending;

  /* The same trade for Ownit at its own risk, through the add-on (Ownit has no API). */
  const bridge = useOwnitBridge();
  const [owRisk, setOwRisk] = useState(() => readRisk("ownit"));
  const owPlan = useMemo(() => (plan && n(owRisk) != null ? { ...plan, risk: n(owRisk)! } : null), [plan, owRisk]);
  const owPreview = useHlPreview(owPlan);
  const po = owPlan ? owPreview.data ?? null : null;
  const [tick, setTick] = useState<{ hl: boolean; ownit: boolean }>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(TICK_KEY) ?? "{}");
      return { hl: v.hl !== false, ownit: v.ownit !== false };
    } catch {
      return { hl: true, ownit: true };
    }
  });
  const setTicked = (k: "hl" | "ownit", on: boolean) =>
    setTick((t) => {
      const next = { ...t, [k]: on };
      localStorage.setItem(TICK_KEY, JSON.stringify(next));
      return next;
    });
  /*
   * A following order on Ownit: the add-on moves the limit there each time the server moves the Hyperliquid one, so
   * it needs an add-on that can (0.19), and a stop that keeps its distance: Ownit's size is not changed by a move.
   */
  const owPegWhy = !source ? "" : !bridge ? "" : !ownitMovesEntry() || !ownitMovesExits() ? "Following on Ownit needs the add-on 0.19 or later" : pegFib || pegStopFixed ? "Ownit follows only with the stop that moves with the entry: its size stays as sent" : "";
  const venues = [
    {
      id: "hl" as const,
      name: "Hyperliquid",
      can: !!acct?.canTrade,
      why: acct?.canTrade ? "" : "No trading key saved for this account yet (the form below)",
      on: tick.hl && !!acct?.canTrade,
      tick: (on: boolean) => setTicked("hl", on),
      risk,
      setRisk: (v: string) => {
        setRisk(v);
        saveRisk("hl", v);
      },
      p,
      wrong: p?.problems ?? [],
      note: "",
    },
    {
      id: "ownit" as const,
      name: "Ownit",
      can: !!bridge && !owPegWhy,
      why: owPegWhy ? owPegWhy : bridge ? (bridge.submit ? "The add-on fills Ownit's form and presses its button" : "The add-on fills Ownit's form; you press its button") : "Ownit has no API: it is filled by the Trade Ticket add-on, which is not on this page. The size is here to type in.",
      on: tick.ownit && !!bridge && !owPegWhy,
      tick: (on: boolean) => setTicked("ownit", on),
      risk: owRisk,
      setRisk: (v: string) => {
        setOwRisk(v);
        saveRisk("ownit", v);
      },
      p: po,
      // Hyperliquid's own cap is not Ownit's; Ownit's form needs a target.
      wrong: [...(po?.problems ?? []).filter((x) => !/cap/.test(x)), ...(po && po.target == null ? ["Ownit needs a target"] : [])],
      note: bridge && !bridge.submit ? "form only" : "",
    },
  ];
  // Any change to the plan takes the confirm back: the second click is for exactly what the button says.
  useEffect(() => setSure(false), [long, entry, stop, target, risk, owRisk, tick, coin, picked, !!bridge, peg, pegFib, pegStopFixed, voidAt, voidHours]); // eslint-disable-line react-hooks/exhaustive-deps
  /*
   * What already went through for these prices: a second press (after another venue failed) sends only to the
   * venues still missing, never the same order twice. New prices or another market start afresh.
   */
  const planSig = `${coin}|${long}|${n(entry)}|${n(stop)}|${n(target)}|${peg}|${pegFib}|${pegStopFixed}|${voidAt}|${voidHours}`;
  const [sent, setSent] = useState<{ sig: string; ids: ("hl" | "ownit")[] }>({ sig: "", ids: [] });
  const sentHere = sent.sig === planSig ? sent.ids : [];
  /** Where the click will send it: ticked, reachable, sized, and not already sent. */
  const going = venues.filter((v) => v.on && v.p && !sentHere.includes(v.id));
  const problems = Array.from(new Set(venues.filter((v) => v.on).flatMap((v) => v.wrong)));
  const [sending, setSending] = useState(false);
  const [log, setLog] = useState<SendLog[]>(readLog);
  const [sends, setSends] = useState<OwnitSend[]>(readSends);
  // Sent from another device: listed here too, the ticket left as it is.
  useTakenIn(LOG_KEY, () => {
    setLog(readLog());
    setSends(readSends()); // an Ownit send is read out of the log until its own record arrives
  });
  useTakenIn(SENDS_KEY, () => setSends(readSends()));
  const saveSends = (next: OwnitSend[]) => {
    writeSends(next);
    setSends(next);
  };
  // A send is bound to its Hyperliquid trade once found, so a moved entry does not part them.
  useEffect(() => {
    let next = sends;
    for (const t of mine) {
      if (next.some((x) => x.tradeId === t.id)) continue;
      const tw = twinOf(t, coin, next);
      if (tw) next = next.map((x) => (x === tw ? { ...x, tradeId: t.id } : x));
    }
    if (next !== sends) saveSends(next);
  }, [mine, sends, coin]); // eslint-disable-line react-hooks/exhaustive-deps
  /*
   * A following order that is on Ownit too: each move the server made on Hyperliquid is passed on to Ownit, one at
   * a time, by whichever Terminal tab gets to it first. Only while this page and the Ownit tab are open.
   */
  const passing = useRef(false);
  useEffect(() => {
    const rules = rulesQ.data?.rules;
    if (!rules || !bridge || passing.current || !ownitMovesEntry()) return;
    const due = (list: OwnitSend[]) => {
      for (const x of list) {
        if (x.pegRule == null) continue;
        const step = pegStep(x, rules.find((r) => r.id === x.pegRule));
        if (step) return { x, step };
      }
      return null;
    };
    if (!due(sends)) return;
    const job = async () => {
      // Read again under the lock: another tab may have passed it on already.
      const now = readSends();
      const d = due(now);
      if (!d) return setSends(now);
      const { x, step } = d;
      const put = (patch: Partial<OwnitSend>) => saveSends(readSends().map((y) => (y.at === x.at ? { ...y, ...patch } : y)));
      if (step.kind === "drop") return put({ pegRule: null, pegFailed: null });
      const exits = async () => (step.stop == null && step.target == null ? { ok: true, text: "" } : sendOwnitExits({ symbol: x.coin, isLong: x.long, sl: step.stop != null ? String(step.stop) : null, tp: step.target != null ? String(step.target) : null }));
      const entry = () => sendOwnitEntry({ symbol: x.coin, isLong: x.long, from: String(x.entry), to: String(step.to) });
      const first = step.exitsFirst ? await exits() : await entry();
      if ((first as any).none) {
        put({ pegRule: null, pegFailed: null });
        toast({ title: "Ownit: no longer following", description: `${short} has no waiting limit at ${x.entry} on Ownit.`, variant: "destructive" });
        return;
      }
      const second = first.ok ? (step.exitsFirst ? await entry() : await exits()) : first;
      if (first.ok && second.ok) {
        put({ entry: step.to, stop: step.stop ?? x.stop, target: step.target ?? x.target, pegFailed: null });
        toast({ title: "Ownit", description: `${short} moved with its level: ${x.entry} to ${step.to}` });
      } else {
        // Half done or not at all: said once, with where to look. The next move of the level is tried afresh.
        put({ pegFailed: step.to });
        toast({ title: "Ownit: not moved", description: `${short} ${x.entry} to ${step.to}: ${second.text} Look at the Ownit order.`, variant: "destructive", duration: 60_000 });
      }
    };
    passing.current = true;
    const locks = (navigator as any).locks;
    const run = locks?.request ? locks.request("edgeline-ownit-peg", { ifAvailable: true }, (lock: unknown) => (lock ? job() : undefined)) : job();
    void Promise.resolve(run)
      .catch(() => {})
      .finally(() => (passing.current = false));
  }, [rulesQ.data, sends, bridge]); // eslint-disable-line react-hooks/exhaustive-deps
  const short = coin.includes(":") ? coin.split(":").pop()! : coin;
  const sizeOf = (t: TradeWithTags) => (t.status === "open" ? Number(positionLedger(t).openQty.toPrecision(8)) : t.size);
  const tagOf = (t: TradeWithTags) => {
    const ow = twinOf(t, coin, sends);
    return { name: short, venues: [{ mark: "H", size: sizeOf(t) }, ...(ow ? [{ mark: "O", size: ow.size }] : [])] };
  };
  /** Sent to Ownit alone: no trade here stands for them. */
  const lone = useMemo(() => ownitOnly(coin, sends), [coin, sends]);
  /** One venue after the other, each answer written down whether it worked or not; one failing does not stop the next. */
  const sendAll = async () => {
    if (!plan || sending) return;
    const todo = going.map((v) => ({ id: v.id, name: v.name, p: v.p! }));
    setSending(true);
    /*
     * What the order is placed on, read off the chart now: the level its entry sits on, the timeframe, the stop
     * and target as set. Kept with the trade it becomes. Never in the way of the order: a failure here sends none.
     */
    const contextFor = (p: { entry: number; stop: number; target: number | null }): EntryContext | null => {
      try {
        const now = chartNow?.() ?? { tf: null, levels: [], fibs: [] };
        const watched = fibs.map((f) => ({ from: f.state.a.p, to: f.state.b.p, source: "watched" }));
        const v7 = (x: number) => String(Number(x.toPrecision(7)));
        const sig = `${v7(n(entry) ?? 0)}|${v7(n(stop) ?? 0)}|${n(target) != null ? v7(n(target)!) : ""}`;
        const fib = source && "fib" in source ? pegFibState : null;
        const pegLevel: EntryLevel | null = !source
          ? null
          : "fib" in source
            ? { kind: "fib", price: p.entry, name: coeffName(source.fib.coeff), source: "watched", leg: fib ? { from: fib.a.p, to: fib.b.p } : null }
            : { kind: "vwap", price: p.entry, name: source.vwap === "day" ? "VWAP" : `${source.vwap} VWAP`, source: null };
        return buildEntryContext({
          market: coin,
          tf: now.tf,
          setup: now.setupAt?.(p.entry,long ? "long" : "short"),
          side: long ? "long" : "short",
          entry: p.entry,
          stop: p.stop,
          target: p.target,
          levels: now.levels,
          fibs: [...now.fibs, ...watched],
          from: source ? "pegged" : handed.current?.sig === sig ? handed.current.from : "typed",
          pegLevel,
          peg: !source ? null : "fib" in source ? `fib ${coeffName(source.fib.coeff)}` : `VWAP ${source.vwap}`,
        });
      } catch {
        return null;
      }
    };
    const results: SendLog["results"] = [];
    let pegRule: number | null = null;
    for (const v of todo) {
      try {
        if (v.id === "hl" && source) {
          // Placed by the server at the level now, then re-priced as it moves: the stop and target keep their
          // distance, or with "on the fib", their place among the Fib's levels.
          const e = v.p.entry;
          const coeffOf = (price: number) => (pegFibState ? (pegFibState.b.p - price) / (pegFibState.b.p - pegFibState.a.p) : null);
          const onFib = pegFib && !!pegFibState;
          const made = await createRule.mutateAsync({
            kind: "pegged_order",
            account: plan.account,
            coin,
            long,
            risk: plan.risk,
            source,
            stopOff: onFib || pegStopFixed ? null : Math.abs(e - v.p.stop),
            targetOff: onFib || v.p.target == null ? null : Math.abs(v.p.target - e),
            stopCoeff: onFib && !pegStopFixed ? coeffOf(v.p.stop) : null,
            stopAt: pegStopFixed ? v.p.stop : null,
            voidAt: n(voidAt) ?? null,
            hours: n(voidHours) ?? null,
            targetCoeff: onFib && v.p.target != null ? coeffOf(v.p.target) : null,
            context: contextFor(v.p),
          });
          pegRule = made?.id ?? null;
          results.push({ venue: "HL", ok: true, text: `pegged ${v.p.size} at ${e}` });
        } else if (v.id === "hl") {
          const out: any = await send.mutateAsync({ ...plan, entry: v.p.entry, stop: v.p.stop, target: v.p.target, context: contextFor(v.p) });
          // What the venue said about the entry: resting, or filled at once when the price was already there.
          const said0 = Array.isArray(out?.statuses) && typeof out.statuses[0] === "string" ? out.statuses[0] : "sent";
          results.push({ venue: "HL", ok: true, text: `${said0} ${v.p.size} at ${v.p.entry}` });
        } else {
          const res = await sendOwnitTicket({ symbol: coin, isLong: long, entry: String(v.p.entry), tp: String(v.p.target), sl: String(v.p.stop), size: String(v.p.size) });
          results.push({ venue: "Ownit", ok: res.ok, text: res.ok ? (res.submitted ? `placed ${v.p.size}` : `form filled, ${v.p.size}: press its button`) : res.text });
        }
      } catch (err) {
        results.push({ venue: v.id === "hl" ? "HL" : "Ownit", ok: false, text: said(err) });
      }
    }
    setSending(false);
    const okIds = todo.filter((_v, i) => results[i]?.ok).map((v) => v.id);
    setSent((was) => ({ sig: planSig, ids: Array.from(new Set([...(was.sig === planSig ? was.ids : []), ...okIds])) }));
    const entryAt = todo[0]?.p.entry ?? n(entry) ?? 0;
    const row: SendLog = { at: new Date().toISOString(), coin, long, entry: entryAt, results };
    const next = [row, ...readLog()].slice(0, SEND_LOG_KEEP);
    localStorage.setItem(scopedKey(LOG_KEY), JSON.stringify(next));
    setLog(next);
    const ow = todo.find((v, i) => v.id === "ownit" && results[i]?.ok);
    if (ow) saveSends([{ at: row.at, coin, long, entry: ow.p.entry, size: ow.p.size, stop: ow.p.stop, target: ow.p.target ?? null, hl: okIds.includes("hl"), ...(source && pegRule != null ? { pegRule } : {}) }, ...readSends()]);
    const failed = results.filter((r) => !r.ok);
    toast({ title: failed.length ? `Not done: ${failed.map((r) => r.venue).join(", ")}` : `Sent: ${results.map((r) => r.venue).join(", ")}`, description: results.map((r) => `${r.venue}: ${r.text}`).join(" · "), variant: failed.length ? "destructive" : undefined });
  };

  // Armed by a hand-over: once both previews are in and nothing is wrong, the button asks for the confirm. Given up after 30 s.
  useEffect(() => {
    if (!arm.current) return;
    if (Date.now() - arm.current > 30_000) {
      arm.current = 0;
      return;
    }
    if (preview.isFetching || owPreview.isFetching || !open) return;
    if (going.length > 0 && problems.length === 0) {
      arm.current = 0;
      setSure(true);
    }
  });

  const run = (what: string, job: Promise<unknown>) =>
    job.then(() => toast({ title: what })).catch((err) => toast({ title: `Not done: ${what.toLowerCase()}`, description: said(err), variant: "destructive" }));

  /*
   * A trade's line dragged on the chart is held here, not sent: the chart shows the change over the trade as it
   * stands (dashed), and the trades card asks to confirm it on the venue or put it back.
   */
  type Edit = { entry?: number; stop?: number; target?: number };
  const [edits, setEdits] = useState<Record<number, Edit>>({});
  /** A trade's line while it is held: the box, its R and its labels follow the pointer, not the line alone. */
  const [held, setHeld] = useState<{ id: number; kind: "entry" | "stop" | "target"; price: number } | null>(null);
  // Off to another market with a line in hand: the chart drops it, and so does this.
  useEffect(() => setHeld(null), [coin]);
  const heldOf = (t: TradeWithTags, k: "entry" | "stop" | "target") => (held?.id === t.id && held.kind === k ? held.price : undefined);
  const entryOf = (t: TradeWithTags) => heldOf(t, "entry") ?? edits[t.id]?.entry ?? t.entryPrice;
  const stopOf = (t: TradeWithTags) => heldOf(t, "stop") ?? edits[t.id]?.stop ?? currentStop(t);
  const targetOf = (t: TradeWithTags) => heldOf(t, "target") ?? edits[t.id]?.target ?? t.initialTarget ?? null;
  /** A change in the log under the mouse: the trade is shown with what it was before it, dashed. */
  const [peek, setPeek] = useState<{ tradeId: number; kind: "entry" | "stop" | "target"; from: number | null } | null>(null);
  /** The trade as it stands on the venue, where a change waits: drawn dashed under the change. Or, peeked from the log, as it was. */
  const wasOf = (t: TradeWithTags) => {
    const s = currentStop(t);
    if (s == null) return null;
    const now = { entry: t.entryPrice, stop: s, target: t.initialTarget ?? null };
    if (edits[t.id] || held?.id === t.id) return now;
    if (peek?.tradeId === t.id && peek.from != null) return { ...now, [peek.kind]: peek.from };
    return null;
  };
  // The changes made to this market's trades, newest first.
  const venueLog = useTerminalLog(true).data;
  const changes = useMemo(
    () =>
      (venueLog ?? [])
        .filter((l) => l.action === "trade-changed" && l.ok && l.request)
        .map((l) => {
          try {
            const r = JSON.parse(l.request!);
            return { id: l.id, at: l.at, tradeId: l.tradeId, coin: String(r.coin ?? ""), side: String(r.side ?? ""), entry: Number(r.entry), kind: String(r.kind), from: r.from == null ? null : Number(r.from), to: Number(r.to) };
          } catch {
            return null;
          }
        })
        .filter((c): c is NonNullable<typeof c> => !!c && names.includes(c.coin.toUpperCase()))
        .slice(0, 12),
    [venueLog, names],
  );
  const pending = mine.filter((t) => edits[t.id]);
  const [confirming, setConfirming] = useState<number | null>(null);
  const confirmEdit = async (t: TradeWithTags) => {
    const e = edits[t.id];
    if (!e) return;
    setConfirming(t.id);
    try {
      // One request for every level: a waiting order is taken off and put back once, checked against the new
      // entry, not the old one; a running trade's stop moves before its target.
      const levels = Object.fromEntries((["entry", "stop", "target"] as const).filter((k) => e[k] != null).map((k) => [k, e[k]]));
      await act.mutateAsync({ act: "move", tradeId: t.id, levels });
      revertEdit(t.id);
      toast({ title: `${t.direction} ${t.entryPrice}: changed` });
    } catch (err) {
      toast({ title: "Not changed", description: said(err), variant: "destructive" });
    } finally {
      setConfirming(null);
    }
  };
  const revertEdit = (id: number) =>
    setEdits((was) => {
      const next = { ...was };
      delete next[id];
      return next;
    });
  useEffect(() => {
    onPending?.(pending.length);
  }, [pending.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /* The chart's lines: the selected trade's when one is picked, else the ticket's. */
  const focusLines = useMemo<Level[]>(() => {
    if (shown) {
      const paused = !!(shown as any).pausedAt;
      const waiting = shown.status === "pending";
      const on = shown.status === "open";
      const out: Level[] = [{ price: entryOf(shown), label: waiting ? (paused ? "entry · paused" : "entry · resting") : "entry", color: "entry", dashed: waiting, faint: paused, field: waiting ? "entryPrice" : undefined, tradeId: shown.id, hidden: on, changed: edits[shown.id]?.entry != null }];
      const s = stopOf(shown);
      if (s != null) out.push({ price: s, label: "stop", color: "stop", dashed: waiting, faint: paused, field: "initialStop", basis: openBasis(shown), tradeId: shown.id, hidden: on, changed: edits[shown.id]?.stop != null });
      if (targetOf(shown) != null) out.push({ price: targetOf(shown)!, label: "target", color: "target", dashed: waiting, faint: paused, field: "initialTarget", tradeId: shown.id, hidden: on, changed: edits[shown.id]?.target != null });
      return out;
    }
    const out: Level[] = [];
    if (!open) return out;
    const e = n(entry);
    const s = n(stop);
    const t = n(target);
    if (e != null) out.push({ price: e, label: `${long ? "long" : "short"} · limit`, color: "entry", dashed: true, field: "entryPrice" });
    if (s != null) out.push({ price: s, label: "stop", color: "stop", dashed: true, field: "initialStop" });
    if (t != null) out.push({ price: t, label: "target", color: "target", dashed: true, field: "initialTarget" });
    return out;
  }, [shown, entry, stop, target, long, open, edits, peek, held]);
  /* The other trades he keeps on the chart (eye on): a box each, the entry labelled on the price scale. */
  // The market's trades off the chart: only one under the mouse or picked is drawn.
  const kept = useMemo(() => (tradesOff ? [] : mine.filter((t) => t.id !== shown?.id && !hidden.has(t.id))), [mine, shown, hidden, tradesOff]);
  const lines = useMemo<Level[]>(() => {
    const out = [...focusLines];
    for (const t of kept) {
      const waiting = t.status === "pending";
      // An open one is drawn as a position; its lines stay for dragging and its prices on the scale.
      const on = t.status === "open";
      // Each line can be dragged: let go, the trade moves there on the venue.
      out.push({ price: entryOf(t), label: "", color: "entry@0.7", dashed: waiting, field: waiting ? "entryPrice" : undefined, tradeId: t.id, hidden: on, changed: edits[t.id]?.entry != null });
      const s = stopOf(t);
      if (s != null) out.push({ price: s, label: "", color: "stop@0.6", dashed: true, faint: !on, field: "initialStop", basis: openBasis(t), tradeId: t.id, hidden: on, changed: edits[t.id]?.stop != null });
      if (targetOf(t) != null) out.push({ price: targetOf(t)!, label: "", color: "target@0.6", dashed: true, faint: !on, field: "initialTarget", tradeId: t.id, hidden: on, changed: edits[t.id]?.target != null });
    }
    return out;
  }, [focusLines, kept, edits, peek, held]);
  const keptBoxes = useMemo<PlanBox[]>(
    () =>
      kept.flatMap((t): PlanBox[] => {
        const s = stopOf(t);
        return s != null && s !== entryOf(t) ? [{ tag: tagOf(t), id: t.id, side: t.direction === "long" ? ("long" as const) : ("short" as const), entry: entryOf(t), stop: s, target: targetOf(t), from: Date.parse(t.entryTime) || null, was: wasOf(t), open: openOf(t) }] : [];
      }).concat(
        tradesOff
          ? []
          : lone.flatMap((o): PlanBox[] => (o.stop != null && o.stop !== o.entry ? [{ tag: { name: short, venues: [{ mark: "O", size: o.size }] }, side: o.long ? ("long" as const) : ("short" as const), entry: o.entry, stop: o.stop, target: o.target ?? null, from: Date.parse(o.at) || null }] : [])),
      ),
    [kept, edits, peek, exits, held, sends, lone, tradesOff],
  );
  const keptSig = keptBoxes.map((b) => `${JSON.stringify(b.tag ?? null)}|${b.side}|${b.entry}|${b.stop}|${b.target}|${b.from}|${JSON.stringify(b.was ?? null)}|${b.open?.size ?? ""}|${b.open?.booked ?? ""}|${JSON.stringify(b.open?.partials ?? [])}|${JSON.stringify(b.open?.stops ?? [])}|${b.open?.initialStop ?? ""}|${b.open?.taken?.length ?? 0}`).join(",");
  useEffect(() => onKept?.(keptBoxes), [keptSig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onKept?.([]), []); // eslint-disable-line react-hooks/exhaustive-deps
  /* The same trade as a position box, so it reads as a trade and not three lines. His own drawing is that box already. */
  const box = useMemo<PlanBox | null>(() => {
    if (shown) {
      const s = stopOf(shown);
      return s != null ? { tag: tagOf(shown), id: shown.id, side: shown.direction === "long" ? "long" : "short", entry: entryOf(shown), stop: s, target: targetOf(shown), from: Date.parse(shown.entryTime) || null, was: wasOf(shown), open: openOf(shown) } : null;
    }
    const e = n(entry);
    const s = n(stop);
    if (!open || e == null || s == null || e === s || drawn.current === `${entry}|${stop}|${target}`) return null;
    return { side: long ? "long" : "short", entry: e, stop: s, target: n(target) };
  }, [shown, entry, stop, target, long, open, edits, peek, exits, held, sends]);
  const boxSig = box ? `${JSON.stringify(box.tag ?? null)}|${box.side}|${box.entry}|${box.stop}|${box.target}|${box.from ?? ""}|${JSON.stringify(box.was ?? null)}|${box.open?.size ?? ""}|${box.open?.booked ?? ""}|${JSON.stringify(box.open?.partials ?? [])}|${JSON.stringify(box.open?.stops ?? [])}|${box.open?.initialStop ?? ""}|${box.open?.taken?.length ?? 0}` : "";
  useEffect(() => onBox(box), [boxSig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onBox(null), []); // eslint-disable-line react-hooks/exhaustive-deps
  const sig = lines.map((l) => `${l.tradeId}|${JSON.stringify(l.basis)}|${l.label}|${l.price}|${l.faint ? 1 : 0}|${l.hidden ? 1 : 0}|${l.changed ? 1 : 0}`).join(",");
  useEffect(() => onLines(lines), [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => onLines([]), []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Exits offered at a price double-clicked on the chart. */
  const [managing, setManaging] = useState<{ id: number; price: number; x: number; y: number } | null>(null);
  const managed = managing ? mine.find((t) => t.id === managing.id && t.status === "open") ?? null : null;
  // A drag on a managed trade is held here until its own confirm click; on the ticket it only fills the field.
  const [drag, setDrag] = useState<{ kind: "entry" | "stop" | "target"; price: number } | null>(null);
  useEffect(() => setDrag(null), [picked]);
  useImperativeHandle(
    ref,
    () => ({
      onLevel: (f, price, done, tradeId) => {
        const kind = f === "entryPrice" ? "entry" : f === "initialStop" ? "stop" : f === "initialTarget" ? "target" : null;
        if (!kind) return;
        // A trade's line, let go: moved on the venue there and then, no confirm (the drag is the decision).
        const t = tradeId != null ? mine.find((x) => x.id === tradeId) : null;
        if (t) {
          const v = Number(price.toPrecision(6));
          if (done) {
            setHeld(null);
            setEdits((was) => ({ ...was, [t.id]: { ...was[t.id], [kind]: v } }));
          } else setHeld({ id: t.id, kind, price: v });
          return;
        }
        const v = String(Number(price.toPrecision(6)));
        // A pegged entry is the level's: it is not dragged.
        if (kind === "entry") {
          if (!source) setEntry(v);
        } else if (kind === "stop") setStop(v);
        else setTarget(v);
      },
      hover: (id) => setHovered(id),
      pick: (id) => setPicked((p) => (p === id ? null : id)),
      select: (id) => setPicked(id),
      manageAt: (price, x, y, boxId) => {
        // A waiting trade's box: picked, so its entry, stop and target are lines to drag; the changes wait for one confirm.
        const box = boxId != null ? mine.find((x2) => x2.id === boxId && x2.status === "pending") : null;
        if (box) {
          setPicked(box.id);
          return true;
        }
        // The trade on show when it runs, else the running one nearest the price.
        const t = shown?.status === "open" ? shown : mine.find((x2) => x2.status === "open");
        if (!t) return false;
        setManaging({ id: t.id, price: Number(price.toPrecision(6)), x, y });
        return true;
      },
    }),
    [mine, shown, source],
  );

  // Once asked, it stays: a failed answer reads as loading each time it is asked again, and the trades below would come and go with it.
  if (!status.isFetched) return null;
  if (!acct)
    return (
      <><div className="bg-card p-3 text-[12px] text-muted-foreground" data-testid="hl-desk-no-account">
        No account names a Hyperliquid wallet. Add the wallet to an account in Settings to trade from here.
      </div>{otherMarkets}</>
    );

  return (
    <div className="grid content-start gap-px" data-testid="hl-desk">
      {managing && managed &&
        createPortal(
          <ManageAt t={managed} price={managing.price} last={last} x={managing.x} y={managing.y} busy={busy} onClose={() => setManaging(null)} onAct={(v, what) => run(what, act.mutateAsync(v as any))} />,
          document.body,
        )}
      {/* A change dragged on the chart: what moved, and confirm it on the venue or put it back. */}
      {pending.map((t) => {
        const e = edits[t.id];
        const was = { entry: t.entryPrice, stop: currentStop(t), target: t.initialTarget ?? null };
        return (
          <div key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-card px-3 py-2 font-mono text-[12px]" data-testid={`hl-edit-${t.id}`}>
            <span className={t.direction === "long" ? "text-gain" : "text-loss"}>{t.direction}</span>
            {(() => {
              // Reward to risk as it stands and as it would be: the one figure the levels are moved for.
              const rr = (l: { entry: number; stop: number | null; target: number | null }) => (l.stop != null && l.target != null && l.stop !== l.entry ? Math.abs(l.target - l.entry) / Math.abs(l.entry - l.stop) : null);
              const before = rr(was);
              const after = rr({ entry: e.entry ?? was.entry, stop: e.stop ?? was.stop, target: e.target ?? was.target });
              return after != null ? (
                <span data-testid={`hl-edit-r-${t.id}`}>
                  {before != null && <span className="text-muted-foreground line-through">{before.toFixed(1)}R</span>} {after.toFixed(1)}R
                </span>
              ) : null;
            })()}
            {(["entry", "stop", "target"] as const).map((k) =>
              e[k] != null ? (
                <span key={k}>
                  <span className="text-muted-foreground">{k} </span>
                  <span className="text-muted-foreground line-through">{was[k] ?? "none"}</span> {e[k]}
                </span>
              ) : null,
            )}
            <span className="ml-auto flex gap-2 font-sans">
              <button type="button" disabled={confirming != null} onClick={() => void confirmEdit(t)} className="rounded bg-primary px-2 py-0.5 text-[12px] font-medium text-primary-foreground disabled:opacity-50" data-testid={`hl-edit-confirm-${t.id}`}>
                {confirming === t.id ? "Sending…" : "Confirm"}
              </button>
              <button type="button" disabled={confirming === t.id} onClick={() => revertEdit(t.id)} className="rounded bg-secondary px-2 py-0.5 text-[12px] font-medium hover:bg-secondary/70" data-testid={`hl-edit-revert-${t.id}`}>
                Revert
              </button>
            </span>
          </div>
        );
      })}
      {(mine.length > 0 || lone.length > 0) && (
        <div className="bg-card py-1" data-testid="hl-desk-trades">
          <button
            type="button"
            onClick={toggleOff}
            aria-pressed={!tradesOff}
            title={tradesOff ? `Show the ${coin} trades on the chart` : `Take the ${coin} trades off the chart`}
            className="flex w-full items-center gap-2 px-3 py-0.5 text-left text-[11px] text-muted-foreground hover:text-foreground"
            data-testid="hl-trades-on-chart"
          >
            {tradesOff ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
            {tradesOff ? "Off the chart" : "On the chart"}
          </button>
          {mine.map((t) => (
            /* One row: hover shows the trade on the chart, a click switches its eye (kept on the chart or not), a double-click opens its settings. */
            <button
              key={t.id}
              type="button"
              onMouseEnter={() => setHovered(t.id)}
              onMouseLeave={() => setHovered((h) => (h === t.id ? null : h))}
              onClick={() => toggleHidden(t.id)}
              onDoubleClick={() => setPicked(picked === t.id ? null : t.id)}
              title="Click: keep on the chart or not · Double-click: settings"
              aria-pressed={!(tradesOff || hidden.has(t.id))}
              className={`grid w-full select-none grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 py-1 pl-3 pr-3 text-left font-mono text-[12px] transition-colors hover:bg-secondary/60 ${picked === t.id ? "bg-secondary" : ""} ${(tradesOff || hidden.has(t.id)) && picked !== t.id ? "text-muted-foreground" : ""}`}
              data-testid={`hl-trade-${t.id}`}
            >
              <span data-testid={`hl-trade-show-${t.id}`}>{(tradesOff || hidden.has(t.id)) ? <EyeOff className="h-3.5 w-3.5 text-muted-foreground/60" /> : <Eye className={`h-3.5 w-3.5 ${t.direction === "long" ? "text-gain" : "text-loss"}`} />}</span>
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{short}</span>
                {t.direction === "long" ? <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-gain" /> : <ArrowDownRight className="h-3.5 w-3.5 shrink-0 text-loss" />}
                {/* Waiting: its price, muted. On: the price it holds. */}
                <span className={t.status === "pending" ? "text-muted-foreground" : ""} title={(t as any).pausedAt ? "Paused" : t.status === "pending" ? "Waiting to fill" : "Position on"}>{t.entryPrice}</span>
              </span>
              <span className="flex items-center gap-2">
                {tagOf(t).venues.map((v) => (
                  <VenueMark key={v.mark} mark={v.mark as "H" | "O"} size={v.size} />
                ))}
              </span>
            </button>
          ))}
          {lone.map((o) => (
            /* Sent to Ownit alone: what was sent, since Ownit reports nothing back. A double-click clears it. */
            <button
              key={o.at}
              type="button"
              onDoubleClick={() => saveSends(sends.filter((x) => x.at !== o.at))}
              title="Sent to Ownit from here; Edgeline cannot see what became of it · Double-click: clear"
              className="grid w-full select-none grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 py-1 pl-3 pr-3 text-left font-mono text-[12px] transition-colors hover:bg-secondary/60"
              data-testid={`ownit-sent-${o.at}`}
            >
              <span className="h-3.5 w-3.5" />
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="truncate">{short}</span>
                {o.long ? <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-gain" /> : <ArrowDownRight className="h-3.5 w-3.5 shrink-0 text-loss" />}
                <span className="text-muted-foreground">{o.entry}</span>
              </span>
              <VenueMark mark="O" size={o.size} />
            </button>
          ))}
        </div>
      )}

      {/* What was changed on the venue: when, which trade, and the price before and after. Under the mouse, the trade
          shows on the chart with what it was, dashed. */}
      {changes.length > 0 && (
        <div className="bg-card py-1" data-testid="hl-changes">
          <div className="px-3 py-1 text-[11px] text-muted-foreground">Changes</div>
          {changes.map((c) => (
            <div
              key={c.id}
              className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 px-3 py-1 font-mono text-[12px] transition-colors hover:bg-secondary/60"
              onMouseEnter={() => {
                if (c.tradeId == null) return;
                setHovered(c.tradeId);
                if (c.kind === "entry" || c.kind === "stop" || c.kind === "target") setPeek({ tradeId: c.tradeId, kind: c.kind, from: c.from });
              }}
              onMouseLeave={() => {
                setHovered((h) => (h === c.tradeId ? null : h));
                setPeek(null);
              }}
              data-testid={`hl-change-${c.id}`}
            >
              <span className="text-muted-foreground tabular-nums">{new Date(c.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}</span>
              <span className="truncate">
                <span className={c.side === "long" ? "text-gain" : "text-loss"}>{c.side}</span> {c.entry} <span className="text-muted-foreground">{c.kind}</span>
              </span>
              <span className="tabular-nums">
                <span className="text-muted-foreground">{c.from ?? "none"} → </span>
                {c.to}
              </span>
            </div>
          ))}
        </div>
      )}

      {live ? (
        <Manage t={live} coin={coin} drag={drag} clearDrag={() => setDrag(null)} busy={busy} onAct={(v, what) => run(what, act.mutateAsync(v as any))} onNew={() => setPicked(null)} />
      ) : !open ? null : (
        <div className="space-y-2 bg-card p-3" data-testid="hl-ticket">
          <div className="flex items-center gap-2 text-[12px]">
            <span className="font-medium">{coin}</span>
            <span className={`font-mono font-semibold ${long ? "text-gain" : "text-loss"}`}>{long ? "long" : "short"}</span>
            {p?.gain != null && p.loss > 0 && <span className="font-mono text-muted-foreground" data-testid="hl-rr">{(p.gain / p.loss).toFixed(1)}R</span>}
            <button type="button" onClick={() => setOpen(false)} className="ml-auto text-muted-foreground hover:text-foreground" title="Put the ticket away" aria-label="Close the ticket" data-testid="hl-ticket-close">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <Row label="Entry">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-1">
              <input value={entry} onChange={(e) => setEntry(e.target.value)} disabled={!!source} inputMode="decimal" placeholder={last != null ? String(last) : ""} className={`${field} disabled:opacity-70`} data-testid="hl-entry" />
              <select
                value={peg}
                onChange={(e) => setPeg(e.target.value)}
                className="h-full max-w-[96px] rounded border border-border/60 bg-background px-1 text-[11px]"
                title="Where the entry comes from: a price, or a level the order follows on the venue"
                aria-label="Entry follows"
                data-testid="hl-peg"
              >
                <option value="">price</option>
                <option value="vwap:day">VWAP</option>
                <option value="vwap:week">weekly VWAP</option>
                <option value="vwap:month">monthly VWAP</option>
                {fibs.map((f) =>
                  FIB_LEVELS.map((c) => (
                    <option key={`${f.id}:${c}`} value={`fib:${f.id}:${c}`}>
                      fib {fibUp(f.state) ? "↑" : "↓"} {coeffName(c)} · {pxOf(fibAt(f.state, c))}
                    </option>
                  )),
                )}
              </select>
            </div>
          </Row>
          {source && "fib" in source && (
            <label className="flex items-center gap-2 pl-[72px] text-[11px] text-muted-foreground" title="Off: the stop and target keep their distance from the entry. On: they keep their place among the Fib's levels.">
              <input type="checkbox" checked={pegFib} onChange={(e) => setPegFib(e.target.checked)} data-testid="hl-peg-fib" />
              stop and target on the fib
            </label>
          )}
          <Row label="Stop">
            <input value={stop} onChange={(e) => setStop(e.target.value)} inputMode="decimal" className={field} data-testid="hl-stop" />
          </Row>
          {source && (
            <>
              <div className="flex items-center gap-1 pl-[72px] text-[11px]" role="radiogroup" aria-label="What the stop does as the entry moves" data-testid="hl-peg-stop-mode">
                {(
                  [
                    [false, "moves with entry", "The stop keeps its distance from the entry and moves as the entry does"],
                    [true, "stays here", "The stop stays at this price while the entry moves; the size follows so the risk stays the same"],
                  ] as const
                ).map(([fixed, text, why]) => (
                  <button
                    key={text}
                    type="button"
                    role="radio"
                    aria-checked={pegStopFixed === fixed}
                    title={why}
                    onClick={() => setPegStopFixed(fixed)}
                    className={`rounded border px-1.5 py-0.5 ${pegStopFixed === fixed ? "border-primary text-foreground" : "border-border/60 text-muted-foreground hover:text-foreground"}`}
                    data-testid={fixed ? "hl-peg-stop-fixed" : "hl-peg-stop-moves"}
                  >
                    {text}
                  </button>
                ))}
              </div>
              <Row label="Off if">
                <div className="grid grid-cols-2 gap-1">
                  <input value={voidAt} onChange={(e) => setVoidAt(e.target.value)} inputMode="decimal" placeholder="price through" title="The idea is off when price runs through this level: the order is pulled and you are told" className={field} data-testid="hl-peg-void" />
                  <input value={voidHours} onChange={(e) => setVoidHours(e.target.value)} inputMode="decimal" placeholder="hours unfilled" title="Pulled after this many hours without a fill" className={field} data-testid="hl-peg-hours" />
                </div>
              </Row>
            </>
          )}
          <Row label="Target">
            <input value={target} onChange={(e) => setTarget(e.target.value)} inputMode="decimal" className={field} data-testid="hl-target" />
          </Row>
          {/* One trade, a risk for each venue: tick where it goes. */}
          <div className="space-y-1.5 border-t border-border/40 pt-2" data-testid="ticket-venues">
            {venues.map((v) => (
              <div key={v.id} className="grid grid-cols-[minmax(0,1fr)_84px_72px] items-center gap-2 text-[12px]" title={v.why} data-testid={`venue-${v.id}`}>
                <label className={`flex items-center gap-2 ${v.can ? "" : "text-muted-foreground"}`}>
                  <input type="checkbox" checked={v.on} disabled={!v.can} onChange={(e) => v.tick(e.target.checked)} className="h-3.5 w-3.5 accent-[hsl(var(--primary))]" data-testid={`venue-${v.id}-on`} />
                  {v.name}
                </label>
                <input value={v.risk} onChange={(e) => v.setRisk(e.target.value)} inputMode="decimal" aria-label={`${v.name} risk in dollars`} className={field} data-testid={`venue-${v.id}-risk`} />
                <span className={`truncate text-right font-mono ${sentHere.includes(v.id) ? "text-gain" : "text-muted-foreground"}`} title={sentHere.includes(v.id) ? "Sent already: a second press does not send it again" : undefined} data-testid={`venue-${v.id}-size`}>{sentHere.includes(v.id) ? "✓ sent" : v.p ? v.p.size : ""}</span>
              </div>
            ))}
          </div>
          {problems.length > 0 && <p className="text-[12px] text-amber-500" data-testid="hl-problems">{problems.join(" · ")}</p>}
          {bridge && log[0]?.results.some((r) => r.venue === "Ownit" && !r.ok) && (
            <button
              type="button"
              onClick={() => void reloadOwnitTab().then((r) => toast({ title: r.ok ? "Ownit reloaded" : "Ownit not reloaded", description: r.text, variant: r.ok ? undefined : "destructive" }))}
              className="text-[12px] text-primary hover:underline"
              data-testid="ownit-reload"
            >
              Reload the Ownit tab
            </button>
          )}
          {preview.isError && plan && <p className="text-[12px] text-amber-500">{said(preview.error)}</p>}
          <button
            type="button"
            disabled={going.length === 0 || problems.length > 0 || busy || sending || preview.isFetching || owPreview.isFetching}
            onClick={() => {
              if (!sure) return setSure(true);
              setSure(false);
              void sendAll();
            }}
            className={`w-full rounded px-3 py-1.5 text-[13px] font-semibold text-white transition-colors disabled:opacity-40 ${sure ? "bg-amber-600 hover:bg-amber-500" : "bg-primary hover:bg-primary/90"}`}
            data-testid="hl-send"
          >
            {sending ? "Sending…" : sure ? `Confirm: ${long ? "long" : "short"} ${coin} ${source ? `on ${peg.startsWith("vwap") ? (peg === "vwap:day" ? "VWAP" : `${peg.slice(5)}ly VWAP`) : `fib ${coeffName((source as any).fib.coeff)}`}, now` : "at"} ${going[0]?.p?.entry ?? entry} · ${going.map((v) => `${v.name} ${v.p!.size}, ${fmtAmount(v.p!.loss)}${v.note ? ` (${v.note})` : ""}`).join(" · ")}` : "Send"}
          </button>
        </div>
      )}
      {log.length > 0 && <SendHistory log={log} />}
      {otherMarkets}
      {!acct.canTrade && open && !live && <KeyForm account={acct.name} unreadable={acct.sealedButUnreadable} />}
    </div>
  );
});

/** Each price's colour, as its zone is painted on the chart: the stop blue, the target grey, the entry plain. */
const LEVEL_RGB = { entry: "hsl(var(--foreground) / 0.7)", stop: "rgb(37, 88, 214)", target: "rgb(140, 140, 140)" } as const;

/** One waiting or running trade: its prices to move, and for a waiting one pause, put back and cancel. */
function Manage({
  t,
  coin,
  drag,
  clearDrag,
  busy,
  onAct,
  onNew,
}: {
  t: TradeWithTags;
  coin: string;
  drag: { kind: "entry" | "stop" | "target"; price: number } | null;
  clearDrag: () => void;
  busy: boolean;
  onAct: (v: Record<string, unknown>, what: string) => void;
  onNew: () => void;
}) {
  const waiting = t.status === "pending";
  const paused = !!(t as any).pausedAt;
  const now = { entry: t.entryPrice, stop: currentStop(t), target: t.initialTarget ?? null };
  // null: untouched, the field shows the price as it stands.
  const [edit, setEdit] = useState<{ entry: string | null; stop: string | null; target: string | null }>({ entry: null, stop: null, target: null });
  useEffect(() => setEdit({ entry: null, stop: null, target: null }), [t.id]);
  // A line dragged on the chart lands in its field, waiting for the confirm.
  useEffect(() => {
    if (drag) setEdit((e) => ({ ...e, [drag.kind]: String(Number(drag.price.toPrecision(6))) }));
  }, [drag]);
  const [sure, setSure] = useState<string | null>(null);
  useEffect(() => setSure(null), [edit, t.id]);
  /** First click arms the button and says what goes; the second sends it. */
  const twice = (id: string, label: string, go: () => void) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        if (sure !== id) return setSure(id);
        setSure(null);
        go();
      }}
      className={`rounded px-2 py-1 text-[12px] font-medium transition-colors disabled:opacity-40 ${sure === id ? "bg-amber-600 text-white" : "bg-secondary hover:bg-secondary/70"}`}
      data-testid={`hl-${id}`}
    >
      {sure === id ? `Confirm: ${label.toLowerCase()}` : label}
    </button>
  );
  const kinds = (waiting ? ["entry", "stop", "target"] : ["stop", "target"]) as ("entry" | "stop" | "target")[];
  return (
    <div className="space-y-2 bg-card p-3" data-testid="hl-manage">
      <div className="flex items-center gap-2 text-[12px]">
        <span className={`font-mono font-semibold ${t.direction === "long" ? "text-gain" : "text-loss"}`}>{t.direction}</span>
        <SymbolIcon symbol={t.symbol} size={14} /><span className="font-medium">{t.symbol}</span>
        <span className="text-muted-foreground">{paused ? "paused" : waiting ? "resting" : "on"}</span>
        <button type="button" onClick={onNew} className="ml-auto text-muted-foreground hover:text-foreground" title="Close" aria-label="Close" data-testid="hl-new">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      {kinds.map((k) => {
        const typed = edit[k];
        const v = typed == null ? null : n(typed);
        return (
          <div key={k} className="grid grid-cols-[6px_56px_minmax(0,1fr)_auto] items-center gap-2 text-[12px] text-muted-foreground">
            {/* The zone's colour on the chart: the stop blue, the target grey. */}
            <span className="h-3.5 w-1.5 rounded-sm" style={{ background: LEVEL_RGB[k] }} />
            <span className="capitalize" title={k === "target" && !waiting ? "Takes whatever is left after the partials" : undefined}>{k === "target" && !waiting ? "rest" : k}</span>
            <input
              value={typed ?? (now[k] != null ? String(now[k]) : "")}
              onChange={(e) => setEdit({ ...edit, [k]: e.target.value })}
              placeholder="none"
              inputMode="decimal"
              className={`${field} text-foreground`}
              data-testid={`hl-move-${k}-input`}
            />
            {v != null && v !== now[k]
              ? twice(`move-${k}`, `Move ${k} to ${v}`, () => {
                  onAct({ act: "move", tradeId: t.id, kind: k, price: v }, `${k[0].toUpperCase()}${k.slice(1)} moved`);
                  setEdit((e) => ({ ...e, [k]: null }));
                  clearDrag();
                })
              : <span />}
          </div>
        );
      })}
      {!waiting && <TakeProfits t={t} coin={coin} busy={busy} onAct={onAct} />}
      {waiting && <CancelIf t={t} coin={coin} busy={busy} />}
      {waiting && (
        <div className="flex flex-wrap gap-2 pt-1">
          {paused ? twice("resume", "Put the order back", () => onAct({ act: "resume", tradeId: t.id }, "Order back on the book")) : twice("pause", "Pause", () => onAct({ act: "pause", tradeId: t.id }, "Paused: order off the book"))}
          {twice("cancel", "Cancel order", () => onAct({ act: "cancel", tradeId: t.id }, "Order cancelled"))}
        </div>
      )}
    </div>
  );
}

/**
 * Taking profit on an open position: a share closed now at market, and partial take-profits, each a share of the
 * size now at a price. The target above is the master: it takes whatever is left.
 */
function TakeProfits({ t, coin, busy, onAct }: { t: TradeWithTags; coin: string; busy: boolean; onAct: (v: Record<string, unknown>, what: string) => void }) {
  const raw = useHlExits(t.account ?? null, coin, true).data;
  const exits = raw ? ofOpened(t, raw) : undefined;
  // A ladder keeps one stop and one target for the whole position: the server takes no partial on it.
  const ladder = !!t.setId;
  const partials = ladder ? [] : (exits?.partials ?? []);
  const stopParts = ladder ? [] : (exits?.stops ?? []);
  const [sure, setSure] = useState<string | null>(null);
  const [slRows, setSlRows] = useState<Record<number, { price: string; pct: string }>>({});
  const [addSl, setAddSl] = useState({ price: "", pct: "50" });
  const [rows, setRows] = useState<Record<number, { price: string; pct: string }>>({});
  const [add, setAdd] = useState({ price: "", pct: "25" });
  const [closePct, setClosePct] = useState("50");
  useEffect(() => setSure(null), [rows, add, slRows, addSl, closePct, t.id]);
  /** First click arms the button and says what goes; the second sends it. */
  const twice = (id: string, label: string, go: () => void, quiet?: boolean) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        if (sure !== id) return setSure(id);
        setSure(null);
        go();
      }}
      className={`whitespace-nowrap rounded px-2 py-1 text-[12px] font-medium transition-colors disabled:opacity-40 ${sure === id ? "bg-amber-600 text-white" : quiet ? "text-muted-foreground hover:text-foreground" : "bg-secondary hover:bg-secondary/70"}`}
      data-testid={`hl-${id}`}
    >
      {sure === id ? `Confirm: ${label.toLowerCase()}` : label}
    </button>
  );
  const sp = n(addSl.price);
  const spc = n(addSl.pct);
  const cp = n(closePct);
  const ap = n(add.price);
  const apc = n(add.pct);
  // What was already taken off, here or on the venue: one line each.
  const taken = takenParts(t);
  return (
    <div className="space-y-1.5 border-t border-border/40 pt-2 text-[12px]" data-testid="hl-take-profits">
      {taken.map((p, i) => (
        <div key={`${p.time}-${i}`} className="grid grid-cols-[6px_56px_minmax(0,1fr)_64px_auto] items-center gap-2 font-mono text-muted-foreground" data-testid={`hl-taken-${i}`}>
          <span className="h-3.5 w-1.5 rounded-sm bg-gain/70" />
          <span className="font-sans">taken</span>
          <span className="text-right text-foreground">{p.price}</span>
          <span className="text-right">{Math.round(p.pct)}%</span>
          <span className={p.pnl >= 0 ? "text-gain" : "text-loss"}>{fmtMoney(p.pnl)}</span>
        </div>
      ))}
      {partials.map((p, i) => {
        const r = rows[p.oid];
        const price = r ? n(r.price) : p.price;
        const pct = r ? n(r.pct) : p.pct;
        const changed = r && price != null && pct != null && (price !== p.price || pct !== p.pct);
        return (
          <div key={p.oid} className="grid grid-cols-[6px_56px_minmax(0,1fr)_64px_auto] items-center gap-2 text-muted-foreground" data-testid={`hl-tp-${p.oid}`}>
            <span className="h-3.5 w-1.5 rounded-sm" style={{ background: LEVEL_RGB.target }} />
            <span>tp {i + 1}</span>
            <input value={r?.price ?? String(p.price)} onChange={(e) => setRows({ ...rows, [p.oid]: { price: e.target.value, pct: r?.pct ?? String(p.pct) } })} inputMode="decimal" className={`${field} text-foreground`} data-testid={`hl-tp-${p.oid}-price`} />
            <label className="relative">
              <input value={r?.pct ?? String(p.pct)} onChange={(e) => setRows({ ...rows, [p.oid]: { price: r?.price ?? String(p.price), pct: e.target.value } })} inputMode="decimal" className={`${field} pr-5 text-foreground`} data-testid={`hl-tp-${p.oid}-pct`} />
              <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px]">%</span>
            </label>
            {changed
              ? twice(`tp-save-${p.oid}`, `Set ${pct}% at ${price}`, () => {
                  onAct({ act: "tp", tradeId: t.id, oid: p.oid, price, pct }, "Take-profit changed");
                  setRows(({ [p.oid]: _, ...rest }) => rest);
                })
              : twice(`tp-remove-${p.oid}`, "Remove", () => onAct({ act: "tp-cancel", tradeId: t.id, oid: p.oid }, "Take-profit removed"), true)}
          </div>
        );
      })}
      {!ladder && (
        <div className="grid grid-cols-[6px_56px_minmax(0,1fr)_64px_auto] items-center gap-2 text-muted-foreground">
          <span />
          <span>+ tp</span>
          <input value={add.price} onChange={(e) => setAdd({ ...add, price: e.target.value })} placeholder="price" inputMode="decimal" className={`${field} text-foreground`} data-testid="hl-tp-add-price" />
          <label className="relative">
            <input value={add.pct} onChange={(e) => setAdd({ ...add, pct: e.target.value })} inputMode="decimal" className={`${field} pr-5 text-foreground`} data-testid="hl-tp-add-pct" />
            <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px]">%</span>
          </label>
          {ap != null && apc != null && apc > 0 && apc < 100
            ? twice("tp-add", `Add ${apc}% at ${ap}`, () => {
                onAct({ act: "tp", tradeId: t.id, price: ap, pct: apc }, "Take-profit added");
                setAdd({ price: "", pct: add.pct });
              })
            : <span />}
        </div>
      )}
      {/* Partial stops: a share secured at its own price while the rest stays on the main stop and trails. */}
      {stopParts.map((p, i) => {
        const r = slRows[p.oid];
        const price = r ? n(r.price) : p.price;
        const pct = r ? n(r.pct) : p.pct;
        const changed = r && price != null && pct != null && (price !== p.price || pct !== p.pct);
        return (
          <div key={p.oid} className="grid grid-cols-[6px_56px_minmax(0,1fr)_64px_auto] items-center gap-2 text-muted-foreground" data-testid={`hl-sl-${p.oid}`}>
            <span className="h-3.5 w-1.5 rounded-sm" style={{ background: LEVEL_RGB.stop }} />
            <span>sl {i + 1}</span>
            <input value={r?.price ?? String(p.price)} onChange={(e) => setSlRows({ ...slRows, [p.oid]: { price: e.target.value, pct: r?.pct ?? String(p.pct) } })} inputMode="decimal" className={`${field} text-foreground`} data-testid={`hl-sl-${p.oid}-price`} />
            <label className="relative">
              <input value={r?.pct ?? String(p.pct)} onChange={(e) => setSlRows({ ...slRows, [p.oid]: { price: r?.price ?? String(p.price), pct: e.target.value } })} inputMode="decimal" className={`${field} pr-5 text-foreground`} data-testid={`hl-sl-${p.oid}-pct`} />
              <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px]">%</span>
            </label>
            {changed
              ? twice(`sl-save-${p.oid}`, `Set ${pct}% at ${price}`, () => {
                  onAct({ act: "sl", tradeId: t.id, oid: p.oid, price, pct }, "Stop changed");
                  setSlRows(({ [p.oid]: _, ...rest }) => rest);
                })
              : twice(`sl-remove-${p.oid}`, "Remove", () => onAct({ act: "sl-cancel", tradeId: t.id, oid: p.oid }, "Stop removed"), true)}
          </div>
        );
      })}
      {!ladder && (
        <div className="grid grid-cols-[6px_56px_minmax(0,1fr)_64px_auto] items-center gap-2 text-muted-foreground">
          <span />
          <span>+ sl</span>
          <input value={addSl.price} onChange={(e) => setAddSl({ ...addSl, price: e.target.value })} placeholder="price" inputMode="decimal" className={`${field} text-foreground`} data-testid="hl-sl-add-price" />
          <label className="relative">
            <input value={addSl.pct} onChange={(e) => setAddSl({ ...addSl, pct: e.target.value })} inputMode="decimal" className={`${field} pr-5 text-foreground`} data-testid="hl-sl-add-pct" />
            <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px]">%</span>
          </label>
          {sp != null && spc != null && spc > 0 && spc < 100
            ? twice("sl-add", `Stop ${spc}% at ${sp}`, () => {
                onAct({ act: "sl", tradeId: t.id, price: sp, pct: spc }, "Stop added");
                setAddSl({ price: "", pct: addSl.pct });
              })
            : <span />}
        </div>
      )}
      <div className="grid grid-cols-[6px_56px_minmax(0,1fr)_auto] items-center gap-2 pt-1 text-muted-foreground">
        <span />
        <span>close</span>
        <div className="flex items-center gap-1">
          {[25, 50, 100].map((q) => (
            <button key={q} type="button" onClick={() => setClosePct(String(q))} className={`rounded px-1.5 py-0.5 font-mono text-[11px] ${n(closePct) === q ? "bg-secondary text-foreground" : "hover:text-foreground"}`} data-testid={`hl-close-${q}`}>
              {q}%
            </button>
          ))}
          <label className="relative w-16">
            <input value={closePct} onChange={(e) => setClosePct(e.target.value)} inputMode="decimal" className={`${field} pr-5 text-foreground`} data-testid="hl-close-pct" />
            <span className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 text-[11px]">%</span>
          </label>
        </div>
        {cp != null && cp > 0 && cp <= 100 ? twice("close", `Close ${cp}% now`, () => onAct({ act: "close", tradeId: t.id, pct: cp }, cp >= 100 ? "Closed at market" : `${cp}% closed at market`)) : <span />}
      </div>
    </div>
  );
}

/** The one-time step: an API wallet's key, kept sealed on the server. */
function KeyForm({ account, unreadable }: { account: string; unreadable: boolean }) {
  const { toast } = useToast();
  const save = useHlKey();
  const [key, setKey] = useState("");
  return (
    <form
      className="space-y-2 bg-card p-3 text-[12px]"
      onSubmit={(e) => {
        e.preventDefault();
        save
          .mutateAsync({ account, key })
          .then(() => {
            setKey("");
            toast({ title: "Key saved", description: "Orders can be sent from here now." });
          })
          .catch((err) => toast({ title: "Key not saved", description: said(err), variant: "destructive" }));
      }}
      data-testid="hl-key-form"
    >
      <p className="font-medium">Trade {account} from here</p>
      <p className="text-muted-foreground">
        {unreadable ? "The saved key can no longer be opened. " : ""}
        In Hyperliquid open More, API, make an API wallet and approve it, then paste the private key it shows. It can place and cancel orders and cannot withdraw. It is stored encrypted on the server and never shown again.
      </p>
      <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="API wallet private key" className={`${field} text-left`} data-testid="hl-key-input" />
      <button type="submit" disabled={key.trim().length < 64 || save.isPending} className="w-full rounded bg-primary px-3 py-1.5 text-[13px] font-semibold text-white disabled:opacity-40" data-testid="hl-key-save">
        {save.isPending ? "Checking with Hyperliquid…" : "Save key"}
      </button>
    </form>
  );
}

/**
 * "If price gets to X (or the clock to a time) before this fills, pull it": a conditional rule on the server. Its
 * live ones are listed above the form, one line each; they are stopped from the rules list.
 */
function CancelIf({ t, coin, busy }: { t: TradeWithTags; coin: string; busy: boolean }) {
  const { toast } = useToast();
  const rules = useRules().data?.rules ?? [];
  const create = useCreateRule();
  const mine = rules.filter((r) => r.kind === "when" && r.status === "live" && (r.params?.then ?? []).some((a: any) => a.cancel?.id === t.id));
  const [price, setPrice] = useState("");
  const [at, setAt] = useState("");
  const [sure, setSure] = useState(false);
  useEffect(() => setSure(false), [price, at]);
  const p = n(price);
  const when = at ? new Date(at) : null;
  const ok = (p != null || (when && Number.isFinite(when.getTime()))) && !busy && !create.isPending;
  const arm = () => {
    const ifs: Record<string, unknown>[] = [];
    if (p != null) ifs.push({ price: p });
    if (when && Number.isFinite(when.getTime())) ifs.push({ at: when.toISOString() });
    create
      .mutateAsync({ kind: "when", coin, rules: [{ if: ifs, then: [{ cancel: t.id }] }] })
      .then(() => {
        setPrice("");
        setAt("");
        toast({ title: "Armed: pulled if it gets there first" });
      })
      .catch((err) => toast({ title: "Not armed", description: said(err), variant: "destructive" }));
  };
  return (
    <div className="space-y-1 border-t border-border/40 pt-2 text-[12px]" data-testid="hl-cancel-if">
      {mine.map((r) => (
        <div key={r.id} className="break-words font-mono text-[11px] text-muted-foreground">
          {r.line}
        </div>
      ))}
      <div className="grid grid-cols-[70px_minmax(0,1fr)_minmax(0,1fr)_auto] items-center gap-1.5 text-muted-foreground" title="Cancel this order if price gets there, or the time comes, before it fills.">
        <span>Cancel at</span>
        <input value={price} onChange={(e) => setPrice(e.target.value)} placeholder="price" inputMode="decimal" className={field} data-testid="hl-cancel-if-price" />
        <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} className="min-w-0 rounded border border-border/60 bg-background px-1 py-1 font-mono text-[11px]" aria-label="or at this time" data-testid="hl-cancel-if-at" />
        <button
          type="button"
          disabled={!ok}
          onClick={() => (sure ? (setSure(false), arm()) : setSure(true))}
          className={`rounded px-2 py-1 font-medium transition-colors disabled:opacity-40 ${sure ? "bg-amber-600 text-white" : "bg-secondary text-foreground hover:bg-secondary/70"}`}
          data-testid="hl-cancel-if-arm"
        >
          {sure ? "Confirm" : "Arm"}
        </button>
      </div>
    </div>
  );
}

/**
 * A running trade managed at a price double-clicked on the chart: on the profit side, take a share there; on the
 * other side, stop a share there (half secured while the rest trails on the main stop); or close a share now.
 * 100% moves the main target or stop. Every button asks once more before it goes.
 */
function ManageAt({ t, price, last, x, y, busy, onClose, onAct }: { t: TradeWithTags; price: number; last: number | null; x: number; y: number; busy: boolean; onClose: () => void; onAct: (v: Record<string, unknown>, what: string) => void }) {
  const [pct, setPct] = useState(50);
  const [sure, setSure] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setSure(null), [pct]);
  useEffect(() => {
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [onClose]);
  const long = t.direction === "long";
  // Which side of the price it is on decides what it can be: past the price in profit is a target, behind it a stop.
  const profitSide = last == null ? null : long ? price > last : price < last;
  const go = (id: string, v: Record<string, unknown>, what: string) => {
    if (sure !== id) return setSure(id);
    onAct(v, what);
    onClose();
  };
  const btn = (id: string, label: string, v: Record<string, unknown>, what: string) => (
    <button type="button" disabled={busy} onClick={() => go(id, v, what)} className={`w-full rounded px-2 py-1 text-left text-[12px] font-medium transition-colors disabled:opacity-40 ${sure === id ? "bg-amber-600 text-white" : "bg-secondary hover:bg-secondary/70"}`} data-testid={`hl-at-${id}`}>
      {sure === id ? `Confirm: ${label.toLowerCase()}` : label}
    </button>
  );
  const px = price.toLocaleString("en-US", { maximumFractionDigits: 6 });
  const left = Math.min(x + 8, window.innerWidth - 216);
  const top = Math.min(y + 8, window.innerHeight - 215);
  return (
    <div ref={box} style={{ left, top }} className="fixed z-50 w-52 space-y-1.5 rounded-md border border-border bg-card p-2 shadow-xl" data-testid="hl-manage-at">
      <div className="flex items-center gap-1.5 font-mono text-[12px]">
        {long ? <ArrowUpRight className="h-3.5 w-3.5 text-gain" /> : <ArrowDownRight className="h-3.5 w-3.5 text-loss" />}
        <SymbolIcon symbol={t.symbol} size={14} /><span className="font-semibold">{t.symbol}</span>
        <span className="ml-auto text-muted-foreground">{px}</span>
      </div>
      {/* Any share by sliding, the usual ones a click away underneath. */}
      <div className="flex items-center gap-2">
        <input type="range" min={1} max={100} step={1} value={pct} onChange={(e) => setPct(Number(e.target.value))} className="h-1.5 min-w-0 flex-1 cursor-pointer accent-sky-500" aria-label="Share of the position" data-testid="hl-at-slider" />
        <span className="w-9 text-right font-mono text-[12px]">{pct}%</span>
      </div>
      <div className="grid grid-cols-4 gap-1">
        {[25, 50, 75, 100].map((q) => (
          <button key={q} type="button" onClick={() => setPct(q)} className={`rounded py-0.5 font-mono text-[11px] ${pct === q ? "bg-sky-600 text-white" : "bg-secondary/60 text-muted-foreground hover:text-foreground"}`} data-testid={`hl-at-pct-${q}`}>
            {q}%
          </button>
        ))}
      </div>
      {/* A ladder keeps one stop and one target: only the whole position's can be set. */}
      {profitSide !== false &&
        (!t.setId || pct >= 100) &&
        (pct >= 100
          ? btn("tp", `Target at ${px}`, { act: "move", tradeId: t.id, kind: "target", price }, "Target moved")
          : btn("tp", `Take ${pct}% at ${px}`, { act: "tp", tradeId: t.id, price, pct }, "Take-profit added"))}
      {profitSide !== true &&
        (!t.setId || pct >= 100) &&
        (pct >= 100
          ? btn("sl", `Stop at ${px}`, { act: "move", tradeId: t.id, kind: "stop", price }, "Stop moved")
          : btn("sl", `Stop ${pct}% at ${px}`, { act: "sl", tradeId: t.id, price, pct }, "Stop added"))}
      {btn("close", pct >= 100 ? "Close all now" : `Close ${pct}% now`, { act: "close", tradeId: t.id, pct }, pct >= 100 ? "Closed at market" : `${pct}% closed at market`)}
    </div>
  );
}
