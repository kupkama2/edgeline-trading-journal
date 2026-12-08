import { useEffect, useMemo, useRef, useState } from "react";
import { INST_NAME, callDates, coachIds, coachName, coachShort, fmtCallDist, fmtCallPrice, hasT1, lastPrice, tierOf, type CallCtx, type CoachTrade, type Tier } from "@shared/call-sheet-view";
import { FEED_KIND, feedContext, feedKey, feedMs, isTradeLine, knownSymbols, nearLevels, newTradeIds, newsItems, resolveSearch, runningTrades, shortLabel, type Feed, type FeedItem } from "@shared/call-sheet-desk";
import { MARKET_WORD, marketOf } from "@shared/call-sheet-live";
import { HORIZONS, HORIZON_WORD, livePnl, postedAtSec, rAt, tradeHorizon, tradeStart, tradeTime } from "@shared/call-sheet-trades";
import { fmtR } from "@shared/metrics";
import { coachRoleIds, saveCallDoc, setCoachHidden, setCoachRole, setCoachTier, setUntracked, type CallSheet } from "@/lib/call-sheet";
import CallChart from "./call-chart";
import { downColor, upColor } from "@/lib/chart-theme";
import { BiasBadge, CARD, CHIP, CallLink, CloseControl, CoachTag, LABEL, LevelLadder, LiveLine, MINI, NewBadge, NoteFold, Plan, ResultR, SideBadge, StatusBadge, chartLevels, fmtDay, fmtWhen } from "./bits";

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
    const trade = i && isTradeLine(i) ? feedContext(ctx, i).trade : null;
    if (trade) go("traders", `trade:${trade.id}`);
    else go("desk");
  };
  const move = (done: boolean) => {
    if (!cur) return;
    const key = feedKey(cur);
    if (done) page.dismiss([key]);
    else page.skip(key);
    show(left.find((i) => feedKey(i) !== key) ?? null);
  };
  const moveRef = useRef(move);
  moveRef.current = move;
  useEffect(() => {
    if (!cur) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable))) return;
      if (e.key !== "Enter" && e.key !== "ArrowRight") return;
      // Before a focused button takes the Enter as a click.
      e.preventDefault();
      e.stopPropagation();
      moveRef.current(e.key === "Enter");
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [cur]);
  if (!cur) return null;
  const others = left.filter((i) => feedKey(i) !== feedKey(cur)).length;
  return (
    <div className="fixed inset-x-0 bottom-4 z-50 flex justify-center px-3" data-testid="calls-walk">
      <div className="flex max-w-full items-center gap-3 rounded-full border border-border bg-card px-4 py-2 shadow-lg">
        <span className="flex min-w-0 items-center gap-2 text-xs">
          {cur.source && <CoachTag ctx={ctx} id={cur.source} />}
          {cur.instrument && <b>{cur.instrument}</b>}
          <span className="text-muted-foreground">{FEED_KIND[cur.kind ?? ""] ?? "Update"}</span>
        </span>
        <span className="text-xs tabular-nums text-muted-foreground">{others} left</span>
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
        className="flex items-center gap-2"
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
            // Picked from the list: go at once.
            if (symbols.includes(v.trim().toUpperCase()) || coaches.some((id) => coachName(ctx, id) === v)) open(v);
            else setQ(v);
          }}
          placeholder="Asset or coach"
          aria-label="Search an asset or a coach"
          className="h-8 w-44 rounded-md border border-border bg-background px-2 text-xs"
          data-testid="input-calls-search"
        />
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
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-testid={`call-trade-${t.id}`}>
      {isNew && <NewBadge />}
      <StatusBadge status={t.status} />
      <span className="font-semibold">{t.instrument || "Trade"}</span>
      <SideBadge side={t.side} />
      <ResultR t={t} />
      {t.date && <span className="text-muted-foreground">{fmtDay(t.date)}</span>}
      <LiveLine ctx={ctx} t={t} />
      <CloseControl t={t} />
      <button type="button" className={MINI} onClick={() => go("traders", `trade:${t.id}`)}>
        Trade details →
      </button>
      <span className="basis-full">
        <NoteFold text={t.note} />
      </span>
    </div>
  );
}

/** What sits behind one feed line: the coach's notes, the trade, and a chart with only that coach's levels. */
/**
 * A coach's notes on a symbol pulled apart for reading top down: the line that says which way he leans, the plan
 * (what he will do where), and the context (market read, options, flows, remarks) for after the chart.
 */
function splitPlan(plan: unknown, context: unknown): { bias: string | null; plan: string[]; context: string[]; intro: string | null } {
  const steps = Array.isArray(plan) ? plan.map(String).filter((x) => x.trim()) : [];
  let bias: string | null = null;
  const out: string[] = [];
  const ctxLines: string[] = [];
  for (const raw of steps) {
    const m = /^\s*([A-Za-z ]{3,24}):\s*(.+)$/.exec(raw);
    const head = m?.[1].trim().toLowerCase() ?? "";
    if (/^bias\b/.test(head) && !bias) bias = m![2];
    else if (/^(context|options?|remarks?|notes?|flows?|funding|oi|open interest|sentiment|macro|news|background)\b/.test(head)) ctxLines.push(raw);
    else out.push(raw);
  }
  return { bias, plan: out, context: ctxLines, intro: typeof context === "string" && context.trim() ? context : null };
}

function FeedDetail({ sheet, item, go }: { sheet: CallSheet; item: FeedItem; go: Go }) {
  const { ctx } = sheet;
  const { call, it, trade, levels, at, day } = feedContext(ctx, item);
  const k = item.instrument ?? "";
  const cd = k ? ctx.candles[k] : null;
  const last = k ? lastPrice(ctx.candles, k) : null;
  const priced = levels.filter((l) => typeof l.price === "number");
  const noPrice = levels.filter((l) => typeof l.price !== "number");
  const drawn = useMemo(() => chartLevels(ctx, k, priced, { single: true, callAt: at }), [ctx, k, levels, at]);
  const video = item.kind === "video" ? (sheet.data?.videos ?? []).filter((v) => v.source === item.source && Math.abs(feedMs(v.at) - feedMs(item.at)) <= 36 * 36e5)[0] : null;
  const stale = call && call.date < day ? <span className="text-[11px] text-muted-foreground">From {fmtDay(call.date)}</span> : null;
  const nothing = !it && !call?.headline && !trade && !video;
  // Top down: which way he leans, the trades he is looking for, the chart, and only then the context behind it.
  const parts = splitPlan(it?.plan, it?.context);
  const ideas = priced.filter((l) => typeof l.idea === "string" && l.idea.trim());
  return (
    <div className="mt-2 flex flex-col gap-3 border-t border-border pt-3">
      {(it || call?.headline) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {item.source && <CoachTag ctx={ctx} id={item.source} />}
          {it && <span className="text-base font-bold"><BiasBadge bias={it.bias} /></span>}
          {k && (
            <button type="button" className="text-sm font-semibold hover:underline" onClick={() => go("symbols", k)}>
              {INST_NAME[k] ?? k}
            </button>
          )}
          {stale}
        </div>
      )}
      {parts.bias && <p className="text-sm font-medium leading-snug">{parts.bias}</p>}
      {!it && call?.headline && <p className="text-sm">{call.headline}</p>}
      {(parts.plan.length > 0 || ideas.length > 0 || trade) && (
        <div className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-secondary/30 px-3 py-2">
          <span className={LABEL}>The trades he is looking for</span>
          {parts.plan.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-[13px] leading-snug">
              {parts.plan.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          )}
          {ideas.length > 0 && (
            <ul className="space-y-0.5 text-[13px] leading-snug">
              {ideas.map((l, i) => (
                <li key={i} className="flex gap-2">
                  <b className="shrink-0 tabular-nums">{fmtCallPrice(l.price, k)}</b>
                  <span>{String(l.idea)}</span>
                </li>
              ))}
            </ul>
          )}
          {trade && <TradeBrief ctx={ctx} t={trade} go={go} />}
        </div>
      )}
      {cd ? (
        <div className="flex min-w-0 flex-col gap-2">
          <CallChart symbol={k} candles={cd} levels={drawn.levels} marks={drawn.marks} height={460} slot="feed" note={`${item.source ? coachName(ctx, item.source) : "This coach"}'s levels only.`} testId={`call-chart-feed-${k}`} />
          {/* The levels are on the chart, each labelled; the list stays folded for what price did at each. */}
          {priced.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{priced.length} levels as a list</summary>
              <LevelLadder ctx={ctx} k={k} levels={priced} last={last} />
            </details>
          )}
          {noPrice.length > 0 && <p className="text-[11px] text-muted-foreground">Without a price: {noPrice.map((l) => l.label).join("; ")}</p>}
        </div>
      ) : (
        k && levels.length > 0 && <p className="text-[11px] text-muted-foreground">No price feed for {k}, so there is no chart and its levels are not listed.</p>
      )}
      {(parts.context.length > 0 || parts.intro) && (
        <div className="flex flex-col gap-1">
          <span className={LABEL}>Context</span>
          {parts.intro && <p className="text-xs leading-relaxed text-muted-foreground">{parts.intro}</p>}
          {parts.context.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed text-muted-foreground">
              {parts.context.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {video && (
        <button type="button" className="self-start text-left text-xs font-medium hover:underline" onClick={() => go("videos")}>
          {String(video.title ?? "Open in Videos")} →
        </button>
      )}
      {typeof call?.missing === "string" && call.missing && <p className="text-xs text-amber-500">{call.missing}</p>}
      {nothing && <p className="text-xs text-muted-foreground">Nothing more is stored for this update than the line above.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {k && (it || cd) && (
          <button type="button" className={CHIP} onClick={() => go("symbols", k)}>
            Open the full {k} page →
          </button>
        )}
        <CallLink link={call?.link} format={call?.format} />
        {item.source && (
          <button type="button" className={MINI} onClick={() => go("traders", item.source)}>
            {coachName(ctx, item.source)}'s record →
          </button>
        )}
      </div>
    </div>
  );
}

const RESULT: Record<string, string> = { win: "Win", loss: "Loss", be: "Breakeven" };

/** Feed lines since the reader last looked. One line each; a click opens what is behind it. */
export function NewsCard({ sheet, page, go }: { sheet: CallSheet; page: CallPage; go: Go }) {
  const { ctx } = sheet;
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [other, setOther] = useState(false);
  const news = useMemo(() => newsItems(page.feed, ctx, page.seenAt, page.dismissed), [page.feed, ctx, page.seenAt, page.dismissed]);
  const checked = page.feed?.lastRunAt ? `Checked ${fmtWhen(feedMs(page.feed.lastRunAt))}` : "";
  if (!news.main.length && !news.rest.length)
    return (
      <section className={`${CARD} flex flex-wrap items-baseline gap-x-3`} aria-label="New" data-testid="calls-news">
        <h2 className="text-sm font-semibold">Nothing new</h2>
        <span className="text-xs text-muted-foreground">{checked}</span>
      </section>
    );
  const row = (i: FeedItem) => {
    const key = feedKey(i);
    const walking = !!page.walk && feedKey(page.walk) === key;
    const isOpen = open === key || walking;
    // A line about a trade goes straight to the trade's page; any other line opens in place.
    const trade = isTradeLine(i) ? (feedContext(ctx, i).trade ?? undefined) : undefined;
    return (
      <div key={key} ref={walking ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined} className={`rounded-md border px-2 py-1.5 ${isTradeLine(i) ? "border-primary/40" : "border-border"} ${isOpen ? "bg-secondary/40" : ""}`}>
        <div className="flex items-center gap-2">
          <button type="button" className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-left" aria-expanded={trade ? undefined : isOpen} onClick={() => (page.setWalk(isOpen && !trade ? null : i), trade ? go("traders", `trade:${trade.id}`) : setOpen(isOpen ? null : key))} data-testid="button-feed-open" title={trade ? "Open the trade" : undefined}>
            <span className={LABEL}>{FEED_KIND[i.kind ?? ""] ?? "Update"}</span>
            {i.source && <CoachTag ctx={ctx} id={i.source} />}
            {i.kind === "trade_close" && i.result ? <StatusBadge status={RESULT[i.result] ? i.result : "closed"} /> : i.kind === "trade_open" ? <StatusBadge status="open" /> : null}
            <span className={`min-w-0 flex-1 basis-48 text-xs ${isOpen ? "" : "truncate"}`}>
              {i.instrument && <b>{i.instrument}</b>}
              {/* The coach's words as the check wrote them; opening the line puts the chart beside them. */}
              {i.text ? `${i.instrument ? " · " : ""}${i.text}` : ""}
            </span>
            <span className="text-[11px] text-muted-foreground">{fmtWhen(feedMs(i.at))}</span>
            <span className="text-[11px] text-muted-foreground">{trade ? "→" : isOpen ? "▴" : "▾"}</span>
          </button>
          <button type="button" className={MINI} aria-label="Dismiss" title="Dismiss" onClick={() => page.dismiss([key])}>
            ✕
          </button>
        </div>
        {isOpen && !trade && <FeedDetail sheet={sheet} item={i} go={go} />}
      </div>
    );
  };
  const N = 6;
  const walkKey = page.walk ? feedKey(page.walk) : null;
  const inRest = !!walkKey && news.rest.some((i) => feedKey(i) === walkKey);
  const shown = all || (walkKey && news.main.findIndex((i) => feedKey(i) === walkKey) >= N) ? news.main : news.main.slice(0, N);
  return (
    <section className={`${CARD} flex flex-col gap-2`} aria-label="New" data-testid="calls-news">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold">
          {news.main.length ? (
            <>
              New{news.t1 ? " from T1" : ""} <span className="ml-1 tabular-nums text-primary">{news.main.length}</span>
            </>
          ) : (
            "Nothing new from T1 coaches"
          )}
        </h2>
        <span className="text-xs text-muted-foreground">{checked}</span>
        <button type="button" className={`${MINI} ml-auto`} onClick={page.markSeen} data-testid="button-calls-seen" title="Empty the list. Until then every line stays.">
          Clear all
        </button>
      </div>
      {shown.map(row)}
      {news.main.length > N && (
        <button type="button" className={`${MINI} self-start`} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${news.main.length - N} more`}
        </button>
      )}
      {news.rest.length > 0 && (
        <>
          <button type="button" className={`${MINI} self-start`} aria-expanded={other} onClick={() => setOther(!other)}>
            {other ? "▴ Hide" : "▾ Show"} other coaches ({news.rest.length})
          </button>
          {(other || inRest) && news.rest.map(row)}
        </>
      )}
    </section>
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

export function RunningTrades({ sheet, page, go }: { sheet: CallSheet; page: CallPage; go: Go }) {
  const { ctx } = sheet;
  const run = useMemo(() => runningTrades(ctx), [ctx]);
  const [all, setAll] = useState(false);
  const open = (t: CoachTrade) => go("traders", `trade:${t.id}`);
  // One line a trade: who, what, which way, and where it stands in R. Everything else is on the trade's page.
  // Same coach side by side, in the order the list already ranks them.
  const live = useMemo(() => {
    const l = run.rich.filter((t) => t.status === "open");
    const rank = new Map<string, number>();
    l.forEach((t) => rank.has(t.source) || rank.set(t.source, rank.size));
    return [...l].sort((x, y) => HORIZONS.indexOf(tradeHorizon(x)) - HORIZONS.indexOf(tradeHorizon(y)) || (rank.get(x.source) ?? 0) - (rank.get(y.source) ?? 0));
  }, [run]);
  // A few trades get their chart each; many become a grid of small tiles.
  const charts = live.length <= CHART_MAX;
  const CAP = 18;
  const shown = charts || all ? live : live.slice(0, CAP);
  const figure = (t: CoachTrade) => {
    const p = livePnl(t, ctx.candles);
    if (!p) return { txt: "–", cls: "text-muted-foreground" };
    const cls = p.d > 0 ? "text-gain" : p.d < 0 ? "text-loss" : "";
    // A holding has no stop to measure R from: how far it has moved since the entry, in percent.
    const pct = () => `${p.d >= 0 ? "+" : "−"}${((Math.abs(p.d) / (t.entry as number)) * 100).toFixed(1)}%`;
    if (tradeHorizon(t) === "hold" || p.R == null) return { txt: pct(), cls };
    return { txt: fmtR(p.R), cls };
  };
  /** Where the trade stands between its stop (−1R) and its target (or +3R), as a bar: entry tick, a fill to now, a dot. */
  const bar = (t: CoachTrade) => {
    const p = livePnl(t, ctx.candles);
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
        <span className={`absolute -top-[3px] h-3 w-3 -translate-x-1/2 rounded-full border-2 border-[#131722] ${up ? "bg-gain" : "bg-loss"}`} style={{ left: x(p.R) }} />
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
            <b className="truncate text-[15px] leading-tight tracking-tight">{t.instrument}</b>
            <span className="shrink-0 rounded border border-border/70 px-1 text-[10px] font-medium uppercase leading-4 tracking-wide text-muted-foreground">{MARKET_WORD[marketOf(t.instrument, ctx.candles[t.instrument]?.src)]}</span>
            {flag && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" title={String(t.review)} />}
          </span>
          <span className="truncate text-[11px] text-muted-foreground">{coachName(ctx, t.source)}</span>
        </span>
        <span className={`ml-auto shrink-0 text-base font-semibold tabular-nums ${f.cls}`}>{f.txt}</span>
      </span>
    );
  };
  // Trades, swings and long-term holdings apart: they are read differently.
  const groups = HORIZONS.map((h) => [h, shown.filter((t) => tradeHorizon(t) === h)] as const).filter(([, l]) => l.length);
  const tile = (t: CoachTrade) => (
    <button key={t.id} type="button" onClick={() => open(t)} className="flex min-w-0 flex-col gap-2.5 rounded-md border border-border/60 px-3 pb-3 pt-2 text-left hover:border-border hover:bg-secondary/50" data-testid={`row-running-${t.id}`}>
      {head(t)}
      {bar(t)}
    </button>
  );
  const card = (t: CoachTrade) => {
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
      <article key={t.id} className="flex min-w-0 flex-col gap-2 rounded-md border border-border/60 p-3" data-testid={`row-running-${t.id}`}>
        <button type="button" onClick={() => open(t)} className="text-left hover:opacity-80" data-testid={`open-running-${t.id}`}>
          {head(t)}
        </button>
        <CallChart symbol={k} candles={ctx.candles[k]} levels={lines} marks={postedAtSec(t) != null ? [{ time: postedAtSec(t) as number, color: "#b2b5be", text: "posted" }] : undefined} height={190} from={tradeStart(t) / 1000} slot="running" note="" testId={`call-chart-running-${t.id}`} />
        {bar(t)}
      </article>
    );
  };
  return (
    <section className={CARD} data-testid="calls-running">
      <div className="mb-1 flex flex-wrap items-baseline gap-x-3">
        <h2 className="text-base font-semibold">Running trades</h2>
        <span className="text-xs text-muted-foreground">
          {live.length + run.thin.length}
          {run.netR != null && (
            <>
              {" · net "}
              <b className={run.netR >= 0 ? "text-gain" : "text-loss"}>{fmtR(run.netR)}</b>
            </>
          )}
        </span>
      </div>
      {live.length + run.thin.length ? (
        <>
          {groups.map(([h, list]) => (
            <div key={h} className="mt-2" data-testid={`running-${h}`}>
              {groups.length > 1 && (
                <p className={`${LABEL} mb-1.5 mt-3 flex items-baseline gap-2`}>
                  {HORIZON_WORD[h]} <span className="font-normal tabular-nums text-muted-foreground">{list.length}</span>
                </p>
              )}
              <div className={`grid gap-2 ${charts ? "gap-3 lg:grid-cols-2 2xl:grid-cols-3" : "sm:grid-cols-2 xl:grid-cols-3"}`}>{list.map(charts ? card : tile)}</div>
            </div>
          ))}
          {!charts && live.length > CAP && (
            <button type="button" className={`${MINI} mt-2`} onClick={() => setAll(!all)}>
              {all ? "Fewer" : `${live.length - CAP} more`}
            </button>
          )}
          {run.thin.length > 0 && (
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 pt-2 text-xs text-muted-foreground">
              <span title="Open, but the coach posted no entry">No entry:</span>
              {run.thin.map((t) => (
                <button key={t.id} type="button" className="hover:text-foreground" onClick={() => open(t)}>
                  {coachShort(ctx, t.source)} <b className="text-foreground">{t.instrument}</b>
                </button>
              ))}
            </p>
          )}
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
                    <div key={id} className="flex items-center justify-between gap-2">
                      <span className={off ? "opacity-50" : ""}>
                        <CoachTag ctx={ctx} id={id} />
                      </span>
                      <span className="flex items-center gap-1">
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
