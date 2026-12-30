import { TradeLine, tradeButton } from "@/components/trade-line";
import { callProgress, coachReturn, listedSetup } from "@/lib/call-progress";
import { TradeRange } from "@/components/trade-range";
import { readingLate } from "@/lib/coach-reading";
import { useLayout } from "@/lib/layout";
import { SymbolIcon } from "@/components/symbol-icon";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { INST_NAME, callDates, coachIds, coachName, coachShort, hasT1, tierOf, type CallCtx, type CoachTrade, type Tier } from "@shared/call-sheet-view";
import { newsByThing, type CoachNews } from "@shared/call-sheet-coach";
import { FEED_KIND, feedContext, feedKey, feedMs, isTradeLine, knownSymbols, nearLevels, newTradeIds, newsItems, isDismissed, resolveSearch, runningTrades, shortLabel, todayLog, type Feed, type FeedItem } from "@shared/call-sheet-desk";
import { MARKET_WORD, marketOf } from "@shared/call-sheet-live";
import { readCall } from "@shared/call-sheet-read";
import { HORIZONS, livePnl, postedMark, rAt, tradeHorizon, tradeLead, tradeStart, tradeTime } from "@shared/call-sheet-trades";
import { fmtR } from "@shared/metrics";
import { coachRoleIds, saveCallDoc, setCoachHidden, setCoachRole, setCoachTier, type CallSheet } from "@/lib/call-sheet";
import { TradeUnfold } from "./traders";
import { CallLinks } from "./call-links";
import { useUnfold } from "./unfold";
// The coach's cards, loaded where a New line unfolds (a lazy import, as the coach page imports this file).
const CoachCalls = lazy(() => import("./coaches").then((m) => ({ default: m.CoachCalls })));
import CallChart, { type ChartMark } from "./call-chart";
import { downColor, upColor } from "@/lib/chart-theme";
import { CARD, CHIP, CloseControl, CoachTag, CopyForTv, LABEL, LeadLine, LiveLine, MINI, NewBadge, NoteFold, ResultR, SideBadge, StatusBadge, fmtDay, fmtWhen } from "./bits";
import { keptDateFormat } from "@shared/kept-format";

/** 14:05, in this device's own locale and zone. */
const clockText = keptDateFormat(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });

type TabId = "desk" | "symbols" | "coaches" | "videos" | "traders";
export type Go = (tab: TabId, arg?: string | null) => void;

/** What the page keeps for its sections: the day shown, whether older calls are, and what the reader has seen and dismissed. */
export interface CallPage {
  /** The day shown: the latest unless another was picked. Empty when there are no calls. */
  day: string;
  days: string[];
  setDay: (d: string) => void;
  isLatest: boolean;
  showOld: boolean;
  setShowOld: (on: boolean) => void;
  feed: Feed | null;
  dismissed: ReadonlySet<string>;
  dismiss: (keys: string[]) => void;
  /** Milliseconds: feed lines after this are new. */
  seenAt: number;
  markSeen: () => void;
  /** Trades the latest check brought. */
  newTrades: ReadonlySet<string>;
  /** The feed line being gone through, one after another; null when not. */
  walk: FeedItem | null;
  setWalk: (i: FeedItem | null) => void;
  /** Lines skipped in this pass: left in the list, not offered again until the pass ends. */
  skipped: ReadonlySet<string>;
  skip: (key: string) => void;
}

// When the reader last cleared the list. A new name: the old one was also written by merely having the page open.
const SEEN_KEY = "edgeline.calls.cleared";
const readSeen = (): number => {
  try {
    const s = Number(localStorage.getItem(SEEN_KEY));
    if (s > 0) return s;
  } catch {
    /* a private window: a day and a half back */
  }
  return Date.now() - 1.5 * 864e5;
};
const writeSeen = (ms: number) => {
  try {
    localStorage.setItem(SEEN_KEY, String(ms));
  } catch {
    /* not kept */
  }
};

export function useCallPage(sheet: CallSheet): CallPage {
  const days = useMemo(() => callDates(sheet.ctx.calls), [sheet.ctx.calls]);
  const [picked, setDay] = useState<string | null>(null);
  const [showOld, setShowOld] = useState(false);
  const [seenAt, setSeenAt] = useState(readSeen);
  // Nothing leaves the list by being looked at: only Clear all, or a line's own ✕.
  const day = picked && days.includes(picked) ? picked : (days[0] ?? "");
  const feed = (sheet.data?.meta.feed as Feed | undefined) ?? null;
  const keys = sheet.data?.meta.dismissed?.keys as string[] | undefined;
  // Dismissed here and not yet back from the server: counted at once, so one after another never loses the one before.
  const [local, setLocal] = useState<string[]>([]);
  const dismissed = useMemo(() => new Set<string>([...(keys ?? []), ...local]), [keys, local]);
  const [walk, setWalkItem] = useState<FeedItem | null>(null);
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const newTrades = useMemo(() => newTradeIds(feed, dismissed), [feed, dismissed]);
  return {
    day,
    days,
    setDay,
    isLatest: day === days[0],
    showOld,
    setShowOld,
    feed,
    dismissed,
    dismiss: (more) => {
      const next = Array.from(new Set([...Array.from(dismissed), ...more])).slice(-200);
      setLocal((l) => [...l, ...more].slice(-200));
      void saveCallDoc("meta", "dismissed", { keys: next }).catch(() => undefined);
    },
    seenAt,
    markSeen: () => {
      const now = Date.now();
      writeSeen(now);
      setSeenAt(now);
    },
    newTrades,
    walk,
    setWalk: (i) => {
      setWalkItem(i);
      if (!i) setSkipped(new Set());
    },
    skipped,
    skip: (key) => setSkipped((x) => new Set([...Array.from(x), key])),
  };
}

/**
 * Going through what is new, one line after another: a bar at the foot of the screen, over whatever the line
 * opened. Enter marks the line done (it leaves the list) and opens the next; the right arrow leaves it for later.
 */
export function WalkBar({ sheet, page, go }: { sheet: CallSheet; page: CallPage; go: Go }) {
  const { ctx } = sheet;
  const cur = page.walk;
  const left = useMemo(() => {
    const n = newsItems(page.feed, ctx, page.seenAt, page.dismissed);
    return [...n.main, ...n.rest].filter((i) => !page.skipped.has(feedKey(i)));
  }, [page.feed, ctx, page.seenAt, page.dismissed, page.skipped]);
  const show = (i: FeedItem | null) => {
    page.setWalk(i);
    const trade = i && !i.source && isTradeLine(i) ? feedContext(ctx, i).trade : null;
    if (i?.source) go("coaches", i.source);
    else if (trade) go("traders", `trade:${trade.id}`);
    else go("desk");
  };
  const move = (done: boolean) => {
    if (!cur) return;
    const key = feedKey(cur);
    if (done) page.dismiss([key]);
    else page.skip(key);
    // Opening a coach marks all of theirs seen: the next one is another coach's.
    show(left.find((i) => feedKey(i) !== key && (!cur.source || i.source !== cur.source)) ?? left.find((i) => feedKey(i) !== key) ?? null);
  };
  const moveRef = useRef(move);
  moveRef.current = move;
  useEffect(() => {
    if (!cur) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable))) return;
      if (e.key !== "Enter" && e.key !== "ArrowRight") return;
      if (e.defaultPrevented || e.isComposing || el?.closest('button, a, [role="tablist"], [role="dialog"], [role="menu"], [role="listbox"], [cmdk-root]')) return;
      // Only advance from the page itself, never from an interactive control.
      e.preventDefault();
      e.stopPropagation();
      moveRef.current(e.key === "Enter");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cur]);
  if (!cur) return null;
  const others = new Set(left.filter((i) => feedKey(i) !== feedKey(cur) && (!cur.source || i.source !== cur.source)).map((i) => i.source ?? feedKey(i))).size;
  return (
    <div className="fixed inset-x-0 bottom-4 z-50 flex justify-center px-3" data-testid="calls-walk">
      <div className="flex max-w-full flex-wrap items-center justify-center gap-2 rounded-xl border border-border bg-card px-3 py-2 shadow-lg sm:rounded-full">
        <span className="flex min-w-0 items-center gap-2 text-xs">
          {cur.source && <CoachTag ctx={ctx} id={cur.source} />}
          {cur.instrument && <b>{cur.instrument}</b>}
          <span className="text-muted-foreground">{FEED_KIND[cur.kind ?? ""] ?? "Update"}</span>
        </span>
        <span className="text-xs tabular-nums text-muted-foreground">{others} {others === 1 ? "coach" : "coaches"} left</span>
        <button type="button" onClick={() => move(false)} className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-secondary" data-testid="button-walk-skip">
          Skip →
        </button>
        <button type="button" onClick={() => move(true)} className="rounded-md bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground hover:opacity-90" data-testid="button-walk-done">
          Done ⏎
        </button>
        <button type="button" onClick={() => page.setWalk(null)} aria-label="Stop going through" className="text-sm text-muted-foreground hover:text-foreground" data-testid="button-walk-stop">
          ×
        </button>
      </div>
    </div>
  );
}

/* ----------------------------- search and day ----------------------------- */

/** Search an asset or a coach, the three core symbols a click away, and the day to show. */
export function JumpBar({ sheet, page, go, tab, arg }: { sheet: CallSheet; page: CallPage; go: Go; tab: TabId; arg: string | null }) {
  const { ctx } = sheet;
  const [q, setQ] = useState("");
  const symbols = useMemo(() => knownSymbols(ctx), [ctx]);
  const coaches = useMemo(() => coachIds(ctx), [ctx]);
  const open = (raw: string) => {
    const hit = resolveSearch(ctx, raw);
    if (!hit) return;
    setQ("");
    if (hit.kind === "coach") go("traders", hit.id);
    else go("symbols", hit.id);
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid="calls-jump">
      <form
        className="flex min-w-0 items-center gap-2"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          open(q);
        }}
      >
        <label className={LABEL} htmlFor="calls-search">
          Search
        </label>
        <input
          id="calls-search"
          list="calls-search-list"
          value={q}
          onChange={(e) => {
            const v = e.target.value;
            // A typed prefix can itself be a symbol (ETH in ETHBTC).
            // Only jump on a picked suggestion, or when the form is submitted.
            const input = e.nativeEvent as InputEvent;
            const picked = !input.inputType || input.inputType === "insertReplacementText";
            if (picked && (symbols.includes(v.trim().toUpperCase()) || coaches.some(id => coachName(ctx, id) === v))) open(v);
            else setQ(v);
          }}
          placeholder="Asset or coach"
          aria-label="Search an asset or a coach"
          className="h-9 w-44 min-w-0 rounded-md border border-border bg-background px-2 text-xs"
          data-testid="input-calls-search"
        />
        <button type="submit" disabled={!q.trim()} className="h-9 rounded-md border border-border px-2 text-xs font-medium text-primary hover:bg-secondary disabled:text-muted-foreground disabled:opacity-60">Go</button>
        <datalist id="calls-search-list">
          {symbols.map((k) => (
            <option key={k} value={k}>
              {INST_NAME[k] ?? k}
            </option>
          ))}
          {coaches.map((id) => (
            <option key={id} value={coachName(ctx, id)}>
              Coach{ctx.sources[id]?.group ? ` · ${ctx.sources[id].group}` : ""}
            </option>
          ))}
        </datalist>
      </form>
      <span className="flex gap-1">
        {["BTC", "ES", "NQ"]
          .filter((k) => symbols.includes(k))
          .map((k) => (
            <button key={k} type="button" className={CHIP} aria-pressed={tab === "symbols" && arg === k} onClick={() => go("symbols", k)}>
              {k}
            </button>
          ))}
      </span>
      {page.days.length > 0 && (
        <label className="ml-auto flex items-center gap-2">
          <span className={LABEL}>Day</span>
          <select value={page.day} onChange={(e) => page.setDay(e.target.value)} aria-label="Day to show" className="h-8 rounded-md border border-border bg-background px-2 text-xs" data-testid="select-calls-day">
            {page.days.slice(0, 14).map((d, i) => (
              <option key={d} value={d}>
                {i ? fmtDay(d) : `Latest · ${fmtDay(d)}`}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

/** What is on the calendar for the day shown, as the morning run noted it. */
export function EventsStrip({ sheet, page }: { sheet: CallSheet; page: CallPage }) {
  const ev = ((sheet.data?.days[page.day]?.events as unknown[] | undefined) ?? []).map(String);
  if (!ev.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="calls-events">
      <span className={LABEL}>On the calendar</span>
      {ev.map((e, i) => (
        <span key={i} className="rounded-md bg-secondary px-2 py-0.5 text-xs">
          {e}
        </span>
      ))}
    </div>
  );
}

/* ------------------------------- what is new ------------------------------ */

/** A coach trade in a line or two: what it is, how it stands, and the ways on from it. No prices: its chart is a click away. */
export function TradeBrief({ ctx, t, go, isNew }: { ctx: CallCtx; t: CoachTrade; go: Go; isNew?: boolean }) {
  const [open, setOpen] = useState(false);
  const focus = useLayout().version === "v5";
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-testid={`call-trade-${t.id}`}>
      {isNew && <NewBadge />}
      <StatusBadge status={t.status} />
      <span className="font-semibold">{t.instrument || "Trade"}</span>
      <SideBadge side={t.side} />
      <ResultR t={t} />
      {t.date && <span className="text-muted-foreground">{fmtDay(t.date)}</span>}
      <LiveLine ctx={ctx} t={t} />
      {focus && <CallLinks id={t.id} t={t} linked />}
      <CloseControl t={t} />
      <button type="button" className={MINI} aria-expanded={open} onClick={() => setOpen(!open)}>
        Trade details {open ? "▴" : "▾"}
      </button>
      <span className="basis-full">
        <LeadLine t={t} className="block text-[13px] font-medium" />
      </span>
      <span className="basis-full">
        <NoteFold text={t.note} />
      </span>
      {open && (
        <span className="basis-full">
          <TradeUnfold ctx={ctx} t={t} go={go} />
        </span>
      )}
    </div>
  );
}

/** What sits behind one feed line: the coach's notes, the trade, and a chart with only that coach's levels. */
/** A coach's notes on a symbol pulled apart for reading top down (see readCall). */
export const splitPlan = readCall;

/** What is new since the reader last looked: one line per coach, which opens that coach's view. */
export function NewsCard({ sheet, page, go }: { sheet: CallSheet; page: CallPage; go: Go }) {
  const { ctx } = sheet;
  const [other, setOther] = useState(false);
  // A coach's line unfolds their new calls under it; the whole page is one click further.
  const u = useUnfold();
  const news = useMemo(() => newsItems(page.feed, ctx, page.seenAt, page.dismissed), [page.feed, ctx, page.seenAt, page.dismissed]);
  const main = useMemo(() => newsByThing(news.main), [news]);
  const rest = useMemo(() => newsByThing(news.rest), [news]);
  const scanned = page.feed?.lastRunAt ? feedMs(page.feed.lastRunAt) : 0;
  const overdue = readingLate(sheet.data?.meta, ctx.now);
  const checked = page.feed?.lastRunAt ? `Checked ${fmtWhen(feedMs(page.feed.lastRunAt))}` : "";
  const focus = useLayout().version === "v5";
  if (focus && !main.length && !rest.length) return <>
    {overdue && <p role="status" className="text-xs text-amber-500">Updates unconfirmed · {checked || "Scan time unavailable"}</p>}
    <TodayLog sheet={sheet} page={page} go={go} />
  </>;
  if (!main.length && !rest.length)
    return (
      <section className={`${CARD} flex flex-col gap-2`} aria-label="New" data-testid="calls-news">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-sm font-semibold">{overdue ? "Updates unconfirmed" : "Nothing new"}</h2>
          <span className={overdue ? "text-xs font-medium text-amber-500" : "text-xs text-muted-foreground"}>{overdue ? scanned ? "Last scan " + Math.floor((ctx.now - scanned) / 3600000) + "h ago" : "Scan time unavailable" : checked}</span>
        </div>
        <TodayLog sheet={sheet} page={page} go={go} />
      </section>
    );
  const keyOf = (g: CoachNews) => `${g.source || "none"}|${g.instruments[0] ?? ""}`;
  // One thing at a time: clearing the open one opens the next.
  const done = (g: CoachNews, list: CoachNews[]) => {
    const at = list.indexOf(g);
    const next = list[at + 1] ?? list[at - 1];
    if (u.id === keyOf(g) && next?.source) u.toggle(keyOf(next));
    page.dismiss(g.keys);
  };
  const row = (g: CoachNews, _i: number, list: CoachNews[]) => {
    const trades = g.items.filter(isTradeLine).length;
    const k = keyOf(g);
    const isOpen = u.id === k;
    return (
      <div key={k} className={`rounded-md border px-2 py-1.5 ${isOpen ? "border-primary/50" : "border-border"}`}>
      <div className="flex items-center gap-2">
        <button type="button" className={`flex min-w-0 flex-1 items-center gap-x-3 text-left ${focus ? "rounded px-2 py-1" : ""}`} onClick={() => u.toggle(k)} disabled={!g.source} aria-expanded={isOpen} data-testid={`button-news-${g.source}-${g.instruments[0] ?? ""}`}>
          <span className="w-36 shrink-0 truncate">{g.source ? <CoachTag ctx={ctx} id={g.source} /> : <span className={LABEL}>Update</span>}</span>
          <span className="min-w-0 flex-1 truncate text-xs font-semibold">
            {g.instruments.join(" ")}
            {g.items.length > 1 && <span className="ml-2 font-normal tabular-nums text-muted-foreground">{g.items.length}</span>}
          </span>
          {trades > 0 && <span className="shrink-0 rounded bg-sky-500/15 px-1 text-[11px] font-semibold text-sky-400">{trades === 1 ? "trade" : `${trades} trades`}</span>}
          <span className="shrink-0 text-[11px] text-muted-foreground">{fmtWhen(feedMs(g.newestAt))}</span>
        </button>
        <button type="button" className={MINI} aria-label="Dismiss" title="Done: next" onClick={() => done(g, list)}>
          ✕
        </button>
      </div>
      {isOpen && g.source && (
        <Suspense fallback={<p className="py-2 text-xs text-muted-foreground">Loading…</p>}>
          <CoachCalls ctx={ctx} id={g.source} instruments={g.instruments} tradeIds={g.items.map((i) => i.tradeId).filter((x): x is string => typeof x === "string")} go={go} />
        </Suspense>
      )}
      </div>
    );
  };
  return (
    <section className={`${CARD} flex flex-col gap-2`} aria-label="New" data-testid="calls-news">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold">
          {main.length ? (
            <>
              New{news.t1 ? " from T1" : ""} <span className="ml-1 tabular-nums text-primary">{news.main.length}</span>
            </>
          ) : (
            overdue ? "T1 updates unconfirmed" : "Nothing new from T1 coaches"
          )}
        </h2>
        <span className={overdue ? "text-xs font-medium text-amber-500" : "text-xs text-muted-foreground"}>{overdue ? scanned ? "Last scan " + Math.floor((ctx.now - scanned) / 3600000) + "h ago" : "Scan time unavailable" : checked}</span>
        <button type="button" className={`${MINI} ml-auto`} onClick={page.markSeen} data-testid="button-calls-seen" title="Empty the list. Until then every line stays.">
          Clear all
        </button>
      </div>
      {main.map(row)}
      {rest.length > 0 && (
        <>
          <button type="button" className={`${MINI} self-start`} aria-expanded={other} onClick={() => setOther(!other)}>
            {other ? "▴ Hide" : "▾ Show"} other coaches ({rest.length})
          </button>
          {other && rest.map(row)}
        </>
      )}
      <TodayLog sheet={sheet} page={page} go={go} />
    </section>
  );
}

const LOG_KEY = "edgeline.calls.today-log";

/**
 * Everything posted today, dismissed or not, newest first: one line each (time, coach, what, symbol), folded until
 * opened. A line unfolds the post in place, with the way on to the coach.
 */
function TodayLog({ sheet, page, go }: { sheet: CallSheet; page: CallPage; go: Go }) {
  const { ctx } = sheet;
  const [shown, setShown] = useState(() => {
    try {
      return localStorage.getItem(LOG_KEY) === "1";
    } catch {
      return false;
    }
  });
  const u = useUnfold();
  const since = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
  const log = useMemo(() => todayLog(page.feed, ctx, since), [page.feed, ctx, since]);
  if (!log.length) return null;
  const toggle = () => {
    setShown(!shown);
    try {
      localStorage.setItem(LOG_KEY, shown ? "0" : "1");
    } catch {
      /* private window */
    }
  };
  const hm = (at: string) => clockText(new Date(feedMs(at)));
  return (
    <div data-testid="calls-today-log">
      <button type="button" onClick={toggle} aria-expanded={shown} className={`${LABEL} flex items-center gap-1.5 hover:text-foreground`} data-testid="button-today-log">
        <ChevronRight className={`h-3 w-3 transition-transform ${shown ? "rotate-90" : ""}`} />
        Today <span className="font-normal tabular-nums">{log.length}</span>
      </button>
      {shown && (
        <div className="mt-1 rounded-md bg-secondary/20 px-1">
          {log.map((i) => {
            const k = feedKey(i);
            const open = u.id === k;
            const gone = isDismissed(page.dismissed, i);
            return (
              <div key={k} className="border-b border-border/40 last:border-b-0">
                <button type="button" onClick={() => u.toggle(k)} aria-expanded={open} className={`flex w-full min-w-0 items-center gap-3 px-2 py-1.5 text-left text-xs hover:bg-secondary/60 ${open ? "bg-secondary/60" : ""} ${gone ? "opacity-70" : ""}`} data-testid={`row-today-${k}`}>
                  <span className="w-10 shrink-0 tabular-nums text-muted-foreground">{hm(i.at)}</span>
                  <span className="w-28 shrink-0 truncate">{i.source ? <CoachTag ctx={ctx} id={i.source} /> : <span className={LABEL}>Update</span>}</span>
                  <span className="w-12 shrink-0 text-[11px] text-muted-foreground">{FEED_KIND[i.kind ?? ""] ?? "Post"}</span>
                  <b className="w-14 shrink-0 truncate">{i.instrument ?? ""}</b>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{typeof i.text === "string" ? i.text : ""}</span>
                </button>
                {open && (
                  <div className="flex flex-col gap-2 px-2 pb-2 pt-1 text-xs">
                    {typeof i.text === "string" && i.text && <p className="whitespace-pre-line leading-relaxed">{i.text}</p>}
                    {i.source && (
                      <button
                        type="button"
                        className={`${MINI} self-start`}
                        onClick={() => {
                          page.setWalk(i);
                          go("coaches", i.source);
                        }}
                      >
                        Open {coachName(ctx, i.source)} →
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ---------------------------------- near ---------------------------------- */

/** Symbols whose price is at one of today's levels. The level itself is on the symbol's chart, a click away. */
export function NearBar({ sheet, go }: { sheet: CallSheet; go: Go }) {
  const near = useMemo(() => nearLevels(sheet.ctx), [sheet.ctx]);
  if (!near.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-testid="calls-near">
      <span className={LABEL}>Price near a level</span>
      {near.map((x) => (
        <button key={x.k} type="button" className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs hover:bg-secondary" onClick={() => go("symbols", x.k)}>
          <b>{x.k}</b>
          <span className="text-muted-foreground">{x.pct === 0 ? "inside" : `${(Math.abs(x.pct) * 100).toFixed(2)}% ${x.pct > 0 ? "below" : "above"}`}</span>
          <CoachTag ctx={sheet.ctx} id={x.l.src} short />
          <span>{shortLabel(x.l.label)}</span>
        </button>
      ))}
    </div>
  );
}

/* ------------------------------ running trades ---------------------------- */

/** Every running coach trade and how it stands, folded away until wanted. */
/** Up to this many running trades are shown with their charts. */
const CHART_MAX = 5;
const MARKETS = ["crypto", "index", "stock", "commodity", "fx"] as const;
const MARKET_GROUP: Record<(typeof MARKETS)[number], string> = { crypto: "Crypto", index: "Indexes", stock: "Stocks", commodity: "Commodities", fx: "FX" };
// Folded groups, kept per device; "hidden" is folded until opened once.
const FOLD_KEY = "edgeline.calls.running-folded";
const readFolded = (): ReadonlySet<string> => {
  try {
    const raw = localStorage.getItem(FOLD_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : ["hidden"]);
  } catch {
    return new Set(["hidden"]);
  }
};
const writeFolded = (f: ReadonlySet<string>) => {
  try {
    localStorage.setItem(FOLD_KEY, JSON.stringify(Array.from(f)));
  } catch {
    /* not kept */
  }
};

/** The running list's grid: rows two a column on wide screens, a hairline between them, an unfolded trade across both. */
const ROWS = "mt-1 grid grid-flow-row-dense gap-x-8 pr-5 lg:grid-cols-2 rounded-md bg-secondary/20 px-1 [&>*:last-child]:border-b-0 lg:[&>*:nth-last-child(2)]:border-b-0";

export function RunningTrades({ sheet, page, go }: { sheet: CallSheet; page: CallPage; go: Go }) {
  const focus = useLayout().version === "v5";
  const { ctx } = sheet;
  const run = useMemo(() => runningTrades(ctx, focus), [ctx, focus]);
  // A click unfolds the trade under its row, a second click folds it back: the list stays where it is.
  const u = useUnfold();
  const open = (t: CoachTrade) => u.toggle(t.id);
  const unfold = (t: CoachTrade) => (u.id === t.id ? <TradeUnfold key={`u-${t.id}`} ctx={ctx} t={t} go={go} /> : null);
  // One line a trade: who, what, which way, and where it stands in R. Everything else is on the trade's page.
  // Same coach side by side, in the order the list already ranks them.
  const live = useMemo(() => {
    const l = run.rich.filter((t) => t.status === "open");
    const rank = new Map<string, number>();
    l.forEach((t) => rank.has(t.source) || rank.set(t.source, rank.size));
    return [...l].sort((x, y) => HORIZONS.indexOf(tradeHorizon(x)) - HORIZONS.indexOf(tradeHorizon(y)) || (rank.get(x.source) ?? 0) - (rank.get(y.source) ?? 0));
  }, [run]);
  // A few trades get their chart each; many become a grid of small tiles.
  const [preview, setPreview] = useState(false);
  const older = (t: CoachTrade) => ctx.now - tradeTime(t) > 7 * 86400000;
  const shown = live.filter(t => !older(t));
  const aging = live.filter(older);
  const charts = focus ? preview : shown.length <= CHART_MAX;
  const planOf = (t: CoachTrade) => (focus ? listedSetup(t) : t);
  /** What a trade stands at, in R: with what he took off counted in where V5 can estimate it. */
  const rOf = (t: CoachTrade) => {
    if (tradeHorizon(t) === "hold") return null;
    const plan = planOf(t);
    const p = livePnl(plan, ctx.candles);
    return (focus && plan !== t && p ? coachReturn(t, p.px).estimate?.total : null) ?? p?.R ?? null;
  };
  const figure = (t: CoachTrade): { txt: string; cls: string; why?: string } => {
    const plan = planOf(t);
    const p = livePnl(plan, ctx.candles);
    if (!p) return { txt: "–", cls: "text-muted-foreground" };
    const flat = tradeHorizon(t) === "hold" || p.R == null ? Math.abs(p.d) / (plan.entry as number) < 0.0005 : Math.abs(p.R) < 0.005;
    const cls = flat ? "text-muted-foreground" : p.d > 0 ? "text-gain" : "text-loss";
    // A holding has no stop to measure R from: how far it has moved since the entry, in percent.
    const pct = () => (flat ? "0.0%" : `${p.d >= 0 ? "+" : "−"}${((Math.abs(p.d) / (plan.entry as number)) * 100).toFixed(1)}%`);
    if (tradeHorizon(t) === "hold" || p.R == null) return { txt: pct(), cls };
    const estimate = focus && plan !== t ? coachReturn(t,p.px).estimate : null;
    if (estimate) return {txt: "≈" + fmtR(estimate.total), cls: estimate.total >= 0 ? "text-gain" : "text-loss"};
    const held = heldTo(t, p.R);
    return { txt: fmtR(held), cls, why: held !== p.R ? "Price is past the stop: counted as the loss at the stop" : undefined };
  };
  /** Where the trade stands between its stop (−1R) and its target (or +3R), as a bar: entry tick, a fill to now, a dot. */
  const bar = (t: CoachTrade) => {
    const p = livePnl(t, ctx.candles);
    if (focus) return <TradeRange entry={t.entry} stop={t.stop} target={t.target} mark={p?.px} short={t.side === "short"} />;
    // Nothing to measure against: a holding, or no stop.
    if (p?.R == null || tradeHorizon(t) === "hold") return null;
    const tgt = typeof t.target === "number" ? rAt(t, t.target) : null;
    const hi = Math.max(3, tgt ?? 0, p.R);
    const lo = Math.min(-1, p.R);
    const x = (v: number) => `${(((v - lo) / (hi - lo)) * 100).toFixed(1)}%`;
    const up = p.R >= 0;
    return (
      <span className="relative mx-1.5 block h-1.5 rounded-full bg-border/60" aria-hidden>
        <span className={`absolute inset-y-0 rounded-full ${up ? "bg-gain/70" : "bg-loss/70"}`} style={{ left: up ? x(0) : x(p.R), width: `calc(${up ? x(p.R) : x(0)} - ${up ? x(0) : x(p.R)})` }} />
        <span className="absolute -top-0.5 h-2.5 w-px bg-muted-foreground/70" style={{ left: x(0) }} />
        {tgt != null && tgt > 0 && <span className="absolute -top-0.5 h-2.5 w-px bg-gain" style={{ left: x(tgt) }} />}
        <span className={`absolute -top-[3px] h-3 w-3 -translate-x-1/2 rounded-full border-2 border-card ${up ? "bg-gain" : "bg-loss"}`} style={{ left: x(p.R) }} />
      </span>
    );
  };
  const head = (t: CoachTrade) => {
    const f = figure(t);
    const flag = typeof t.review === "string" && /stop looks hit|target looks hit/i.test(t.review);
    return (
      // The symbol leads, the side as an arrow, the market as a quiet tag; whose trade it is under it, small.
      <span className="flex min-w-0 items-center gap-2">
        <span className="flex min-w-0 flex-col">
          <span className="flex min-w-0 items-center gap-1.5">
            {page.newTrades.has(t.id) && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" title="New" />}
            {(t.side === "long" || t.side === "short") && (
              <span className={`text-[11px] leading-none ${t.side === "short" ? "text-loss" : "text-gain"}`} aria-label={t.side}>
                {t.side === "short" ? "▼" : "▲"}
              </span>
            )}
            <b className="truncate text-[15px] leading-tight tracking-tight"><SymbolIcon symbol={t.instrument} size={16} />{t.instrument}</b>
            <span className="shrink-0 rounded border border-border/70 px-1 text-[10px] font-medium uppercase leading-4 tracking-wide text-muted-foreground">{MARKET_WORD[marketOf(t.instrument, ctx.candles[t.instrument]?.src)]}</span>
            {flag && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" title={String(t.review)} />}
          </span>
          <span className="truncate text-[11px] text-muted-foreground">{coachName(ctx, t.source)}</span>
          {focus && <CallLinks id={t.id} t={t} />}
        </span>
        <span className={`ml-auto shrink-0 text-base font-semibold tabular-nums ${f.cls}`}>{f.txt}</span>
      </span>
    );
  };
  // Grouped by market, each group folding on its own (remembered on this device); a holding reads in percent.
  const marketOfT = (t: CoachTrade) => marketOf(t.instrument, ctx.candles[t.instrument]?.src);
  const groups = MARKETS.map((m) => [m, shown.filter((t) => marketOfT(t) === m)] as const).filter(([, l]) => l.length);
  const [folded, setFolded] = useState<ReadonlySet<string>>(readFolded);
  const fold = (key: string) =>
    setFolded((f) => {
      const next = new Set(f);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeFolded(next);
      return next;
    });
  /** What price past a stop would still have cost: the loss at that stop, which is where the trade ended. */
  const heldTo = (t: CoachTrade, r: number | null) => {
    if (!focus || r == null) return r;
    const plan = planOf(t);
    const p = livePnl(plan, ctx.candles);
    const at = typeof plan.stop === "number" ? rAt(plan, plan.stop) : null;
    return p?.R != null && at != null && p.R < at && at < 0 ? Math.max(r, at) : r;
  };
  const netOf = (list: CoachTrade[]) => {
    const rs = list.map((t) => heldTo(t, rOf(t))).filter((r): r is number => typeof r === "number");
    return rs.length ? rs.reduce((a, r) => a + r, 0) : null;
  };
  const net = focus ? netOf(live) : run.netR;
  const agingNet = netOf(aging);
  const groupHead = (key: string, title: string, count: number, net: number | null) => (
    <button type="button" onClick={() => fold(key)} aria-expanded={!folded.has(key)} className={`${LABEL} mt-3 flex w-full items-center gap-1.5 text-left hover:text-foreground`} data-testid={`running-fold-${key}`}>
      <ChevronRight className={`h-3 w-3 transition-transform ${folded.has(key) ? "" : "rotate-90"}`} />
      {title} <span className="font-normal tabular-nums">{count}</span>
      {net != null && <span className={`font-normal tabular-nums ${net >= 0 ? "text-gain" : "text-loss"}`}>{fmtR(net)}</span>}
    </button>
  );
  /** One line: side, symbol, whose, a slim bar, the figure. Hiding it from this list is on its own page. */
  const row = (t: CoachTrade, hidden = false) => {
    const plan = planOf(t);
    const f = figure(t);
    const h = tradeHorizon(t);
    const status = focus ? t.filledBy === "you" || t.keptOpen ? "Mine" : callProgress(plan).state.split(" · ")[0] : "";
    const flag = typeof t.review === "string" && /stop looks hit|target looks hit/i.test(t.review);
    return (
      <div key={t.id} className={`group relative flex min-w-0 items-center border-b border-border/40 hover:bg-secondary/60 ${u.id === t.id ? "bg-secondary/60" : ""} ${hidden ? "opacity-60" : ""}`} data-testid={`row-running-${t.id}`}>
        <button type="button" onClick={() => open(t)} aria-expanded={u.id === t.id} title={tradeLead(t).text} className={focus ? tradeButton + " min-w-0 flex-1" : "grid min-w-0 flex-1 grid-cols-[0.8rem_minmax(0,4.5rem)_minmax(0,7rem)_minmax(0,1fr)_4.5rem] items-center gap-2 px-2 py-1.5 text-left"}>
        {focus ? <TradeLine symbol={t.instrument} side={t.side}
          source={<>{coachName(ctx, t.source)} {page.newTrades.has(t.id) && <span className="text-primary">New</span>}
            {flag && <span className="text-amber-500" title={String(t.review)}>Review</span>}<CallLinks id={t.id} t={t} /></>}
          range={bar(plan)}
          amount={<span className="text-xs text-muted-foreground" title={h}>{status || h}</span>}
          result={<b className={f.cls} title={f.why}>{f.txt}</b>}
        /> : <>
          <span className={`text-[11px] leading-none ${t.side === "short" ? "text-loss" : t.side === "long" ? "text-gain" : "text-muted-foreground"}`} aria-label={t.side ?? "side unknown"}>
            {t.side === "short" ? "▼" : t.side === "long" ? "▲" : "·"}
          </span>
          <span className="flex min-w-0 items-center gap-1">
            {page.newTrades.has(t.id) && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" title="New" />}
            <b className="truncate text-sm tracking-tight"><SymbolIcon symbol={t.instrument} size={14} />{t.instrument}</b>
            {flag && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" title={String(t.review)} />}
          </span>
          <span className="truncate text-[11px] text-muted-foreground">
            {coachName(ctx, t.source)}
            {h !== "trade" && <span className="ml-1 opacity-70">{h === "swing" ? "swing" : "hold"}</span>}
          </span>
          <span className="min-w-0">{bar(t)}</span>
          <span className={`text-right text-sm font-semibold tabular-nums ${f.cls}`}>{f.txt}</span>
        </>}
      </button>
      </div>
    );
  };
  const card = (sheet: CoachTrade) => {
    const t = planOf(sheet);
    const k = t.instrument || "";
    const lines = (
      [
        ["Entry", t.entry, "#b2b5be", false],
        ["Stop", t.stop, downColor(), true],
        ["Target", t.target, upColor(), true],
      ] as [string, unknown, string, boolean][]
    )
      .filter((x): x is [string, number, string, boolean] => typeof x[1] === "number" && Number.isFinite(x[1]))
      .map(([title, price, color, dashed]) => ({ title, price, color, dashed, strong: !dashed }));
    return (
      <article key={t.id} className={focus && u.id === t.id ? "col-span-full min-w-0" : "flex min-w-0 flex-col gap-2 rounded-md border border-border/60 p-3"} data-testid={`row-running-${t.id}`}>
        <button type="button" onClick={() => open(sheet)} aria-expanded={u.id === t.id} className="text-left hover:opacity-80" data-testid={`open-running-${t.id}`}>
          {head(t)}
        </button>
        {(!focus || u.id !== t.id) && (
          <>
            <CallChart chartTimeframe={t.chartTimeframe} symbol={k} candles={ctx.candles[k]} levels={lines} marks={postedMark(t) ? [postedMark(t) as ChartMark] : undefined} height={190} from={tradeStart(t) / 1000} slot="running" note="" testId={`call-chart-running-${t.id}`} extra={<CopyForTv ctx={ctx} symbol={k} levels={[]} trades={[t]} title={coachName(ctx, t.source)} />} />
            {bar(t)}
          </>
        )}
      </article>
    );
  };
  return (
    <section className={CARD} data-testid="calls-running">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-base font-semibold">Open trades</h2>
        <span className="text-xs text-muted-foreground">
          {live.length + run.thin.length}
          {net != null && (
            <>
              {" · net "}
              <b className={net >= 0 ? "text-gain" : "text-loss"}>{fmtR(net)}</b>
            </>
          )}
        </span>
        {focus && live.length > 0 && <button type="button" className="ml-auto rounded-md border border-border px-3 py-1 text-xs hover:bg-secondary" onClick={() => setPreview(!preview)}>{preview ? "List" : "Charts"}</button>}
      </div>
      {live.length + run.thin.length ? (
        <>
          {groups.map(([m, list]) => (
            <div key={m} data-testid={`running-${m}`}>
              {groupHead(m, MARKET_GROUP[m], list.length, focus && groups.length === 1 && !aging.length ? null : netOf(list))}
              {!folded.has(m) && (charts ? <div className="mt-1.5 grid grid-flow-row-dense gap-3 lg:grid-cols-2 2xl:grid-cols-3">{list.flatMap((t) => [card(t), unfold(t)])}</div> : <div className={focus ? "mt-1 min-w-0" : ROWS}>{list.flatMap((t) => [row(t), unfold(t)])}</div>)}
            </div>
          ))}
          {aging.length > 0 && <details className="mt-2">
            <summary className="cursor-pointer py-1 text-xs text-muted-foreground">Open over a week · {aging.length}{agingNet != null && <> · <b className={agingNet >= 0 ? "text-gain" : "text-loss"}>{fmtR(agingNet)}</b></>}</summary>
            {aging.flatMap(t => [row(t), unfold(t)])}
          </details>}
          {run.hidden.length > 0 && (
            <div data-testid="running-hidden">
              {/* Folded until opened: hidden trades are out of the way, not gone. */}
              {groupHead("hidden", "Hidden", run.hidden.length, null)}
              {!folded.has("hidden") && <div className={focus ? "mt-1 min-w-0" : ROWS}>{run.hidden.flatMap((t) => [row(t, true), unfold(t)])}</div>}
            </div>
          )}
          {run.thin.length > 0 && (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 pt-2 text-xs text-muted-foreground">
              <span title="Open, but the coach posted no entry">No entry:</span>
              {run.thin.map((t) => (
                <button key={t.id} type="button" className="hover:text-foreground" aria-expanded={u.id === t.id} onClick={() => open(t)}>
                  {coachShort(ctx, t.source)} <b className="text-foreground">{t.instrument}</b>
                </button>
              ))}
            </p>
          )}
          {run.thin.map(unfold)}
        </>
      ) : (
        <p className="px-2 py-2 text-xs text-muted-foreground">Nothing running.</p>
      )}
    </section>
  );
}

/* ---------------------------------- coaches ------------------------------- */

const TIERS: [Tier, string][] = [
  ["t1", "T1"],
  ["other", "On"],
  ["muted", "Mute"],
];

/** Which coaches count: first tier, on the page only, or muted everywhere. Read by the hourly check and the chart indicator too. */
export function CoachPicker({ sheet }: { sheet: CallSheet }) {
  const { ctx } = sheet;
  const ids = useMemo(() => {
    const present = new Set<string>([...ctx.calls.map((c) => c.source), ...ctx.trades.map((t) => t.source)]);
    return coachIds(ctx).filter((id) => present.has(id));
  }, [ctx]);
  const [error, setError] = useState<string | null>(null);
  if (!ids.length) return null;
  const groups = Array.from(new Set(ids.map((id) => ctx.sources[id]?.group ?? "Other")));
  const n = (t: Tier) => ids.filter((id) => tierOf(ctx, id) === t).length;
  const meta = sheet.data?.meta;
  const daily = coachRoleIds(meta, "daily");
  const outlook = coachRoleIds(meta, "outlook");
  const noRoles = !daily.length && !outlook.length;
  const role = (id: string, r: "daily" | "outlook", on: boolean) => {
    setError(null);
    setCoachRole(meta, id, r, on).catch(() => setError("Couldn't save that. Try again."));
  };
  const set = (who: string | string[], tier: Tier) => {
    setError(null);
    setCoachTier(ctx, who, tier).catch(() => setError("Couldn't save that. Try again."));
  };
  return (
    <details className={CARD} data-testid="calls-coach-picker" open={noRoles || undefined}>
      <summary className="flex cursor-pointer flex-wrap items-baseline gap-x-3">
        <span className={LABEL}>Coaches</span>
        <b className="text-xs">
          {n("t1")} T1 · {n("other")} on · {n("muted")} muted
        </b>
        <span className="text-xs text-muted-foreground">Notifications, mute, and who gives the day's levels and the outlook</span>
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        <p className="text-xs text-muted-foreground">
          <b>T1</b> push notifications, first in every list. <b>On</b> shown on this page, no notifications. <b>Mute</b> hidden everywhere, including the TradingView chart.{hasT1(ctx) ? "" : " Nobody is T1 yet, so every coach still notifies."} Hide works on this device only.
        </p>
        <p className="text-xs text-muted-foreground">
          <b>Day</b> fills the desk's Today block with that coach's bias and levels. <b>Ahead</b> fills the Ahead block with the setups they call for the coming days.{noRoles ? " Nobody is picked yet, so both blocks are empty." : ""}
        </p>
        {error && <p className="text-xs text-loss">{error}</p>}
        {groups.map((g) => {
          const gi = ids.filter((id) => (ctx.sources[id]?.group ?? "Other") === g);
          return (
            <div key={g} className="flex flex-col gap-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className={LABEL}>{g}</span>
                <button type="button" className={MINI} onClick={() => set(gi, "t1")}>
                  All T1
                </button>
                <button type="button" className={MINI} onClick={() => set(gi, "other")}>
                  All on
                </button>
                <button type="button" className={MINI} onClick={() => set(gi, "muted")}>
                  Mute all
                </button>
              </div>
              <div className="grid gap-x-6 gap-y-1.5 lg:grid-cols-2">
                {gi.map((id) => {
                  const off = ctx.hidden.has(id);
                  return (
                    <div key={id} className="flex items-center justify-between gap-2 max-sm:flex-wrap max-sm:gap-y-1">
                      <span className={off ? "opacity-50" : ""}>
                        <CoachTag ctx={ctx} id={id} />
                      </span>
                      <span className="flex items-center gap-1 max-sm:ml-auto">
                        <span className="inline-flex overflow-hidden rounded-md border border-border" role="group" aria-label={coachName(ctx, id)}>
                          {TIERS.map(([t, l]) => (
                            <button key={t} type="button" aria-pressed={tierOf(ctx, id) === t} onClick={() => set(id, t)} className={`px-2 py-0.5 text-[11px] font-medium ${tierOf(ctx, id) === t ? (t === "muted" ? "bg-loss/20 text-bear" : "bg-primary text-primary-foreground") : "text-muted-foreground hover:bg-secondary"}`} data-testid={`button-tier-${id}-${t}`}>
                              {l}
                            </button>
                          ))}
                        </span>
                        {(["daily", "outlook"] as const).map((r) => {
                          const on = (r === "daily" ? daily : outlook).includes(id);
                          return (
                            <button key={r} type="button" aria-pressed={on} onClick={() => role(id, r, !on)} title={r === "daily" ? "Gives the day's bias and levels" : "Gives the setups called ahead"} className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${on ? "border-primary bg-primary/15 text-foreground" : "border-border text-muted-foreground hover:bg-secondary"}`} data-testid={`button-role-${id}-${r}`}>
                              {r === "daily" ? "Day" : "Ahead"}
                            </button>
                          );
                        })}
                        <button type="button" className={MINI} aria-pressed={off} title={off ? "Hidden on this device. Show again" : "Hide on this device only"} onClick={() => setCoachHidden(id, !off)}>
                          {off ? "Hidden" : "Hide"}
                        </button>
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}

/** "Show N older symbols": calls not talked about in the last day stay out until asked for. */
export function OlderToggle({ page, older }: { page: CallPage; older: number }) {
  if (page.showOld)
    return (
      <button type="button" className={MINI} onClick={() => page.setShowOld(false)}>
        Hide older calls
      </button>
    );
  if (!older) return null;
  return (
    <button type="button" className={MINI} onClick={() => page.setShowOld(true)} data-testid="button-calls-older">
      Show {older} older {older === 1 ? "symbol" : "symbols"}
    </button>
  );
}
