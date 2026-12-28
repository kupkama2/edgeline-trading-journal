import { tradeReading } from "@shared/trade-reading";
import { AuditButton, BrainIndex } from "./audit";
import { SymbolIcon } from "@/components/symbol-icon";
import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState, type HTMLAttributes } from "react";
import { useQuery } from "@tanstack/react-query";
const CoachChart = lazy(() => import("@/components/coach-chart"));
import { ArrowUpRight } from "lucide-react";
import { setCoachTier, type CallSheet } from "@/lib/call-sheet";
import { CARRY_DAYS, INST_NAME, coachName, fmtCallPrice, lastPrice, tierOf, type CallCtx, type CoachTrade, type Tier } from "@shared/call-sheet-view";
import { feedKey, newsItems, shortLabel } from "@shared/call-sheet-desk";
import { entryAway, entryRange, livePnl } from "@shared/call-sheet-trades";
import { coachRail, coachView, postContext, nextCoach, unseenCounts, unseenMarks, type CoachInstrument, type CoachUpdate } from "@shared/call-sheet-coach";
import { fmtR } from "@shared/metrics";
import CallChart from "./call-chart";
import { coachColor } from "@/lib/call-sheet";
import { downColor, upColor } from "@/lib/chart-theme";
import { parseDrawings, toChartDrawings } from "@shared/call-sheet-drawings";
import { BiasBadge, CopyForTv, LABEL, TerminalLink, LeadLine, LinkText, WatchLines, LevelLadder, MINI, ago, biasTone, chartLevels, fmtDay, fmtWeekday, fmtWhen } from "./bits";
import { CoachTag, safeLink } from "./record-bits";
import { splitPlan, type CallPage } from "./chrome";
import { chartable } from "@shared/plan-links";
import { TradeUnfold } from "./traders";
import { CallLinks } from "./call-links";
import { useLayout } from "@/lib/layout";
import { CallVenues } from "./venue-links";
import { PlanTicket, ticketTrades } from "./plan-ticket";
import { planSides } from "@shared/terminal-levels";
import { useUnfold } from "./unfold";

export interface SectionProps {
  sheet: CallSheet;
  /** The rest of the address after the section: a coach's id, for that coach alone. */
  arg: string | null;
  /** Go to a section, with or without something chosen in it. */
  go: (tab: "desk" | "symbols" | "coaches" | "videos" | "traders", arg?: string | null) => void;
  /** The day shown, when the page has one chosen; the latest otherwise. */
  day?: string | null;
  page?: CallPage;
}

const TIERS: { id: Tier; label: string; title: string }[] = [
  { id: "t1", label: "Main", title: "Notifications and the main lists" },
  { id: "other", label: "Other", title: "On the page only, in its own section" },
  { id: "muted", label: "Muted", title: "Nothing: no notifications, hidden here, left off the chart" },
];

/** Which of the three a coach is: read by the hourly check and the chart task as well as this page. */
function TierPicker({ ctx, id }: { ctx: CallCtx; id: string }) {
  const [error, setError] = useState(false);
  const now = tierOf(ctx, id);
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-flex overflow-hidden rounded-md border border-border" role="group" aria-label={`How much of ${coachName(ctx, id)} to see`}>
        {TIERS.map((t) => (
          <button
            key={t.id}
            type="button"
            title={t.title}
            aria-pressed={now === t.id}
            onClick={() => {
              setError(false);
              setCoachTier(ctx, id, t.id).catch(() => setError(true));
            }}
            className={`px-2 py-1 text-[11px] font-medium ${now === t.id ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground"}`}
            data-testid={`button-tier-${t.id}-${id}`}
          >
            {t.label}
          </button>
        ))}
      </span>
      {error && <span className="text-[11px] text-loss">Couldn't save that.</span>}
    </span>
  );
}

const msOf = (iso: string | null | undefined): number | null => {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? ms : null;
};
/** "Tue 14:05", or the day alone when only that is known. */
const whenText = (iso: string | null, date: string | null): string => (msOf(iso) != null ? fmtWhen(msOf(iso)!) : date ? fmtDay(date) : "");
const OLDER_KEY = "edgeline.calls.coach-older";
const NewDot = () => <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-primary" aria-label="New" />;
const BIAS_WORD: Record<string, string> = { bullish: "bullish", bearish: "bearish", "two-sided": "two-sided", mixed: "two-sided" };

/** The coaches to go through, one line each: name, last post, something new, trades running. */
function CoachRail({ ctx, rows, quiet, cur, go }: { ctx: CallCtx; rows: ReturnType<typeof coachRail>["rows"]; quiet: string[]; cur: string | null; go: SectionProps["go"] }) {
  const groups: [string, typeof rows][] = [
    ["Main", rows.filter((r) => r.tier === "t1")],
    ["Other", rows.filter((r) => r.tier !== "t1")],
  ];
  return (
    <nav className="flex gap-3 overflow-x-auto pb-1 lg:sticky lg:top-3 lg:flex-col lg:gap-2 lg:overflow-visible lg:pb-0" aria-label="Coaches" data-testid="coach-rail">
      {groups.map(([name, list]) =>
        list.length ? (
          <div key={name} className="flex shrink-0 gap-1 lg:flex-col">
            <span className={`${LABEL} hidden px-2 lg:block`}>{name}</span>
            {list.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => go("coaches", r.id)}
                aria-current={r.id === cur ? "page" : undefined}
                className={`flex shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-secondary/60 ${r.id === cur ? "bg-secondary text-foreground" : "text-muted-foreground"}`}
                data-testid={`rail-coach-${r.id}`}
              >
                <span className={`min-w-0 flex-1 truncate font-medium ${r.id === cur ? "text-foreground" : ""}`}>{coachName(ctx, r.id)}</span>
                {r.unseen > 0 && <NewDot />}
                <span className="hidden text-[11px] tabular-nums lg:inline">{r.lastAt ? ago(Date.parse(r.lastAt), ctx.now) : ""}</span>
                {r.open > 0 && (
                  <span className="rounded bg-secondary px-1 text-[11px] tabular-nums text-foreground" title={`${r.open} open or waiting for a fill`}>
                    {r.open}
                  </span>
                )}
              </button>
            ))}
          </div>
        ) : null,
      )}
      {quiet.length > 0 && (
        <details className="hidden px-2 text-[11px] text-muted-foreground lg:block">
          <summary className="cursor-pointer hover:text-foreground">Quiet lately ({quiet.length})</summary>
          <div className="mt-1 flex flex-col gap-0.5">
            {quiet.map((id) => (
              <button key={id} type="button" className="truncate text-left hover:text-foreground" onClick={() => go("coaches", id)}>
                {coachName(ctx, id)}
              </button>
            ))}
          </div>
        </details>
      )}
    </nav>
  );
}

/** One trade, one line: what, which way, the one figure that matters. A click unfolds the trade under it. */
function TradeRow({ ctx, t, isNew, open, onToggle }: { ctx: CallCtx; t: CoachTrade; isNew: boolean; open: boolean; onToggle: () => void }) {
  const focus = useLayout().version === "v5";
  const side = t.side ?? t.direction;
  let figure: { text: string; tone: string } | null = null;
  if (t.status === "open") {
    const p = livePnl(t, ctx.candles);
    if (p?.R != null) figure = { text: fmtR(p.R, 1), tone: p.R >= 0 ? "text-gain" : "text-loss" };
  } else if (t.status === "planned") {
    const px = lastPrice(ctx.candles, t.instrument);
    const off = px != null ? entryAway(t, px) : null;
    if (off != null) figure = { text: off === 0 && entryRange(t) ? "in range" : `${(off * 100).toFixed(2)}% to entry`, tone: "text-muted-foreground" };
  } else if (typeof t.r === "number") figure = { text: fmtR(t.r, 1), tone: t.r >= 0 ? "text-gain" : "text-loss" };
  const word = t.status === "open" ? "Open" : t.status === "planned" ? tradeReading(t).conditional ? "Trigger" : "Limit" : "Closed";
  return (
    <button type="button" onClick={onToggle} aria-expanded={open} className={`flex w-full items-center gap-3 rounded px-2 py-1.5 text-left hover:bg-secondary/60 ${focus ? "max-sm:flex-wrap" : ""} ${open ? "bg-secondary/60" : ""}`} data-testid={`row-coach-trade-${t.id}`}>
      <span className={`h-4 w-0.5 shrink-0 rounded ${side === "long" ? "bg-bull" : side === "short" ? "bg-bear" : "bg-border"}`} aria-hidden />
      <span className="w-12 shrink-0 text-[11px] text-muted-foreground">{word}</span>
      <span className="text-sm font-semibold"><SymbolIcon symbol={t.instrument} size={14} />{t.instrument}</span>
      {side && side !== "unknown" && <span className={`text-[11px] font-semibold uppercase ${side === "long" ? "text-bull" : "text-bear"}`}>{side}</span>}
      <LeadLine t={t} />
      {focus && <CallLinks id={t.id} t={t} />}
      {isNew && <NewDot />}
      <span className={`ml-auto text-sm font-semibold tabular-nums ${figure?.tone ?? ""}`}>{figure?.text ?? ""}</span>
    </button>
  );
}

/** Everything the coach said on one symbol: bias, the trades he is looking for, his levels on the chart, then the context. */
function InstrumentCard({ ctx, inst, id, day, isNew, trades, go, terminalChart }: { ctx: CallCtx; inst: CoachInstrument; id: string; day: string; isNew: boolean; trades: CoachTrade[]; go: SectionProps["go"]; /** The Terminal's chart in place of the sheet's own: levels from where they were posted, clickable. */ terminalChart?: boolean }) {
  const k = inst.instrument;
  const origin = inst.call;
  const post = useMemo(() => postContext(ctx, inst), [ctx, inst]);
  const cd = ctx.candles[k];
  const last = lastPrice(ctx.candles, k);
  const priced: CoachInstrument["levels"] = (terminalChart != null ? (inst.item?.levels ?? []).map(l => ({
    ...l, src: id, lvStale: false, lvDate: inst.date ?? "", from: null,
  })) : inst.levels).filter((l) => typeof l.price === "number");
  // An older post's level says its day ("· Fri"); dashed is kept for a price to check, not for age.
  const drawn = useMemo(
    () =>
      chartLevels(
        ctx,
        k,
        priced.map((l) => ({ ...l, label: l.from ? `${shortLabel(l.label).slice(0, 17)} · ${fmtWeekday(l.from)}` : l.label, lvStale: l.confidence === "check" || l.inferred === true })),
        { single: true, callAt: inst.at, callDate: inst.date },
      ),
    [ctx, k, inst, terminalChart],
  );
  // What he drew on the chart he posted with this call.
  const drawings = useMemo(() => toChartDrawings(parseDrawings(inst.item?.drawings), coachColor(ctx, id), upColor(), downColor()), [inst.item?.drawings, id, ctx.sources]);
  const parts = splitPlan(inst.item?.plan, inst.item?.context, inst.item?.lead);
  const ideas = priced.filter((l) => typeof l.idea === "string" && l.idea.trim() && !l.from);
  const old = inst.date && inst.date < day;
  // His trades here, ready to place: the plan's lines with a stop, then his logged ones.
  const tickets = useMemo(() => (terminalChart ? ticketTrades(planSides(inst.item?.plan), trades,
    origin ? { id: origin.id, coach:id, instrument:k, postId:typeof inst.item?.postId === "string" ? inst.item.postId : undefined } : undefined) : []),
    [terminalChart, inst.item?.plan, inst.item?.postId, origin?.id, id, k, trades]);
  const [ticket, setTicket] = useState(false);
  // His lines and the chart are one: a line under the pointer lights its levels up, a click leaves only them, and a
  // level under the pointer on the chart lights its line up.
  const lines = useMemo(() => [...parts.watch, ...(parts.bias ? [parts.bias] : []), ...parts.plan], [inst.item?.plan, inst.item?.context, inst.item?.lead]);
  const [over, setOver] = useState<number | null>(null);
  const [pin, setPin] = useState<number | null>(null);
  const [fromChart, setFromChart] = useState<number | null>(null);
  const tie = (i: number, text: string): HTMLAttributes<HTMLElement> => {
    if (!terminalChart || !chartable(text)) return {};
    const lit = pin === i || over === i || fromChart === i;
    return {
      tabIndex: 0,
      role: "button",
      "aria-pressed": pin === i,
      onFocus: () => setOver(i),
      onBlur: () => setOver(null),
      onKeyDown: (e) => {
        if (e.target !== e.currentTarget || (e.key !== "Enter" && e.key !== " ")) return;
        e.preventDefault();
        setPin(x => x === i ? null : i);
      },
      onMouseEnter: () => setOver(i),
      onMouseLeave: () => setOver((x) => (x === i ? null : x)),
      onClick: () => setPin((x) => (x === i ? null : i)),
      title: pin === i ? "Only this on the chart: click to show everything" : "Click to show only this on the chart",
      className: `-mx-1 cursor-pointer rounded border-l-2 px-1 ${pin === i ? "border-orange-500 bg-orange-500/15" : lit ? "border-orange-500/60 bg-orange-500/10" : "border-transparent"}`,
    };
  };
  const biasAt = parts.watch.length;
  const planAt = biasAt + (parts.bias ? 1 : 0);
  return (
    <section className={`flex flex-col gap-3 rounded-lg border bg-card p-3 sm:p-4 ${isNew ? "border-primary/60" : "border-border"}`} data-testid={`coach-inst-${k}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <button type="button" onClick={() => go("symbols", k)} className="text-base font-semibold hover:underline" title={`Open ${k} with every coach`}>
          {INST_NAME[k] ?? k}
        </button>
        {origin && <AuditButton call id={origin.id} instrument={k} />}
        {origin && inst.item && <CallVenues id={origin.id} coach={id} item={inst.item} />}
        {inst.bias && (
          <span className="text-sm font-bold">
            <BiasBadge bias={inst.bias} />
          </span>
        )}
        {inst.flipped && (
          <span className="text-[11px] text-muted-foreground" title={inst.flipped.at ? `Before: ${whenText(inst.flipped.at, null)}` : undefined}>
            was <span className={biasTone(inst.flipped.from)}>{BIAS_WORD[inst.flipped.from] ?? inst.flipped.from}</span>
          </span>
        )}
        {inst.others.with + inst.others.against > 0 && (
          <span className="text-[11px] text-muted-foreground" title="Other Main coaches on the same symbol">
            {inst.others.with > 0 && `= ${inst.others.with}`}
            {inst.others.with > 0 && inst.others.against > 0 && " · "}
            {inst.others.against > 0 && `≠ ${inst.others.against}`} Main
          </span>
        )}
        {isNew && <NewDot />}
        <span className="ml-auto text-[11px] text-muted-foreground">{inst.date ? `${old ? "from " : ""}${whenText(inst.at, inst.date)}` : "no post lately"}</span>
        {tickets.length > 0 && (
          <button type="button" onClick={() => setTicket((x) => !x)} aria-pressed={ticket} className={MINI} title="Place his trade, or an alert at his entry" data-testid={`button-plan-ticket-${k}`}>
            Trade it
          </button>
        )}
        <CopyForTv ctx={ctx} symbol={k} levels={priced} trades={trades} title={coachName(ctx, id)} />
        <TerminalLink symbol={k} />
      </div>
      {ticket && <PlanTicket instrument={k} trades={tickets} last={last} coach={coachName(ctx, id)} onClose={() => setTicket(false)} />}
      <WatchLines lines={parts.watch} at={tie} />
      {parts.bias && <p {...tie(biasAt, parts.bias)} className={`text-sm font-medium leading-snug ${tie(biasAt, parts.bias).className ?? ""}`}>{parts.bias}</p>}
      {(parts.plan.length > 0 || ideas.length > 0) && (
        <div className="flex flex-col gap-1.5 rounded-md border border-border/70 bg-secondary/30 px-3 py-2">
          {parts.plan.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-4 text-[13px] leading-snug">
              {parts.plan.map((p, i) => (
                <li key={i} {...tie(planAt + i, p)} data-testid={`plan-line-${i}`}>
                  <LinkText text={p} />
                </li>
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
        </div>
      )}
      {terminalChart ? (
        <div className="flex min-w-0 flex-col gap-2">
          <Suspense fallback={<div className="h-[420px] animate-pulse rounded-md bg-secondary/30" />}>
            <CoachChart key={JSON.stringify([id, origin?.id, inst.at, k])} post={post} instrument={k} coach={id} lines={lines} focus={pin ?? over} pinned={pin != null} onHoverLine={setFromChart} />
          </Suspense>
          {priced.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{priced.length} levels as a list</summary>
              <LevelLadder ctx={ctx} k={k} levels={priced} last={last} tag />
            </details>
          )}
        </div>
      ) : cd ? (
        <div className="flex min-w-0 flex-col gap-2">
          <CallChart key={`${id}|${k}|${inst.item?.postId ?? ""}`} chartTimeframe={inst.item?.chartTimeframe} symbol={k} candles={cd} levels={drawn.levels} marks={drawn.marks} height={380} drawings={drawings} slot={`coach-${k}`} note={`${coachName(ctx, id)}'s levels only.`} testId={`call-chart-coach-${k}`} />
          {priced.length > 0 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground">{priced.length} levels as a list</summary>
              <LevelLadder ctx={ctx} k={k} levels={priced} last={last} tag />
            </details>
          )}
        </div>
      ) : (
        priced.length > 0 && <p className="text-[11px] text-muted-foreground">No price feed for {k}: {priced.length} levels, no chart.</p>
      )}
      {(parts.context.length > 0 || parts.intro) && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Context</summary>
          <div className="mt-1 flex flex-col gap-1 text-muted-foreground">
            {parts.intro && (
              <p className="leading-relaxed">
                <LinkText text={parts.intro} />
              </p>
            )}
            {parts.context.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 leading-relaxed">
                {parts.context.map((p, i) => (
                  <li key={i}>
                    <LinkText text={p} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      )}
    </section>
  );
}

/** The coach's raw posts, one line each, newest first. */
function Timeline({ list }: { list: CoachUpdate[] }) {
  if (!list.length) return null;
  return (
    <section className="flex flex-col gap-1" aria-label="Updates" data-testid="coach-timeline">
      <span className={LABEL}>Updates, last {CARRY_DAYS} days</span>
      {list.map((u) => {
        const link = safeLink(u.link);
        return (
          <div key={u.id} className="flex items-center gap-3 border-t border-border py-1.5 text-xs first:border-t-0">
            <span className="w-24 shrink-0 tabular-nums text-muted-foreground">{whenText(u.at, u.date)}</span>
            <span className="w-10 shrink-0 text-[11px] text-muted-foreground">{u.format}</span>
            <span className="min-w-0 flex-1 truncate" title={u.headline || undefined}>
              {u.headline || u.instruments.join(" ")}
            </span>
            <span className="hidden shrink-0 text-[11px] text-muted-foreground sm:inline">{u.instruments.join(" ")}</span>
            <span className="w-14 shrink-0 text-right text-[11px] tabular-nums text-muted-foreground">{u.levels ? `${u.levels} lv` : ""}</span>
            {link ? (
              <a href={link} target="_blank" rel="noreferrer" className="shrink-0 text-primary hover:underline" aria-label="Open the post">
                <ArrowUpRight className="h-3.5 w-3.5" />
              </a>
            ) : (
              <span className="w-3.5 shrink-0" />
            )}
          </div>
        );
      })}
    </section>
  );
}

/**
 * A coach's new calls unfolded where they were clicked (the Desk's New card): each ticker's card as on the coach's
 * page, a trade with no call of its own as its trade, and the way on to the whole page.
 */
export function CoachCalls({ ctx, id, instruments, tradeIds, go }: { ctx: CallCtx; id: string; instruments: string[]; tradeIds: string[]; go: SectionProps["go"] }) {
  const day = new Date(ctx.now).toISOString().slice(0, 10);
  const view = useMemo(() => coachView(ctx, id, day), [ctx, id, day]);
  // Where the Terminal is switched on, a post opens on its chart.
  const session = useQuery<{ terminal?: boolean }>({ queryKey: ["/api/session"] });
  const cards = view.instruments.filter((i) => instruments.includes(i.instrument));
  const focus = useLayout().version === "v5";
  const u = useUnfold();
  const tradesOn = (k: string) => [...view.trades.open, ...view.trades.planned].filter((t) => t.instrument === k);
  const shown = new Set(cards.map((c) => c.instrument));
  const loose = tradeIds.map((t) => ctx.trades.find((x) => x.id === t)).filter((t): t is CoachTrade => !!t && !shown.has(t.instrument ?? ""));
  return (
    <div className="flex flex-col gap-3 pt-2" data-testid={`news-unfold-${id}`}>
      {cards.map((inst) => (
        <Fragment key={inst.instrument}>
          {/* His trades here, each opening as itself: the card below is what he said, not how a trade stands. */}
          {focus && tradesOn(inst.instrument).map((t) => (
            <div key={t.id}>
              <TradeRow ctx={ctx} t={t} isNew={tradeIds.includes(t.id)} open={u.id === t.id} onToggle={() => u.toggle(t.id)} />
              {u.id === t.id && <TradeUnfold ctx={ctx} t={t} go={go} />}
            </div>
          ))}
          <InstrumentCard ctx={ctx} inst={inst} id={id} day={day} isNew={false} trades={tradesOn(inst.instrument)} go={go} terminalChart={session.data?.terminal === true && !!inst.item} />
        </Fragment>
      ))}
      {loose.map((t) => (
        <TradeUnfold key={t.id} ctx={ctx} t={t} go={go} />
      ))}
      <button type="button" className={`${MINI} self-start`} onClick={() => go("coaches", id)}>
        Open {coachName(ctx, id)} →
      </button>
    </div>
  );
}

/** Coach by coach: everything one coach said lately in one screen, one coach after another. */
export default function CoachesSection({ sheet, arg, go, day: chosen, page }: SectionProps) {
  const u = useUnfold();
  const ctx = sheet.ctx;
  const day = chosen || new Date(ctx.now).toISOString().slice(0, 10);
  const news = useMemo(() => (page ? newsItems(page.feed, ctx, page.seenAt, page.dismissed) : null), [page?.feed, ctx, page?.seenAt, page?.dismissed]);
  const fresh = useMemo(() => [...(news?.main ?? []), ...(news?.rest ?? [])], [news]);
  const rail = useMemo(() => coachRail(ctx, day, unseenCounts(fresh)), [ctx, day, fresh]);
  const known = arg && (rail.rows.some((r) => r.id === arg) || rail.quiet.includes(arg) || tierOf(ctx, arg) === "muted" || ctx.sources[arg]);
  const cur = known ? arg : (rail.rows.find((r) => r.unseen > 0) ?? rail.rows[0])?.id ?? null;
  // Older levels the coach did not post again: off by default, remembered on this device.
  const [older, setOlderState] = useState<boolean>(() => {
    try {
      return localStorage.getItem(OLDER_KEY) === "1";
    } catch {
      return false;
    }
  });
  const setOlder = (on: boolean) => {
    setOlderState(on);
    try {
      localStorage.setItem(OLDER_KEY, on ? "1" : "0");
    } catch {
      /* not kept */
    }
  };
  const view = useMemo(() => (cur ? coachView(ctx, cur, day, { older }) : null), [ctx, cur, day, older]);
  const olderCount = useMemo(() => {
    if (!cur || !view) return 0;
    const all = older ? view : coachView(ctx, cur, day, { older: true });
    const now = older ? coachView(ctx, cur, day) : view;
    const n = (v: typeof view) => v.instruments.reduce((a, i) => a + i.levels.length, 0);
    return n(all) - n(now);
  }, [ctx, cur, day, older, view]);
  // What was new from this coach when it was opened stays marked while it is open; opening it marks it seen.
  const marks = useRef<{ id: string | null; instruments: Set<string>; trades: Set<string> }>({ id: null, instruments: new Set(), trades: new Set() });
  if (marks.current.id !== cur) {
    const mine = fresh.filter((i) => i.source === cur);
    marks.current = { id: cur, ...unseenMarks(mine) };
  }
  const dismiss = useRef(page?.dismiss);
  dismiss.current = page?.dismiss;
  useEffect(() => {
    if (!cur) return;
    const keys = fresh.filter((i) => i.source === cur).map((i) => feedKey(i));
    if (keys.length) dismiss.current?.(keys);
    // Only when another coach is opened: what arrives while it is open is marked on the next visit.
  }, [cur]);
  // j or the right arrow: the next coach with something new; k or the left arrow: the one before.
  const railRef = useRef(rail.rows);
  railRef.current = rail.rows;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable))) return;
      const dir = e.key === "j" || e.key === "ArrowRight" ? 1 : e.key === "k" || e.key === "ArrowLeft" ? -1 : 0;
      if (!dir) return;
      const next = nextCoach(railRef.current, cur, dir as 1 | -1);
      if (next) {
        e.preventDefault();
        go("coaches", next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [cur, go]);
  const next = nextCoach(rail.rows, cur, 1);
  const muted = Object.keys(ctx.tiers).filter((id) => ctx.tiers[id] === "muted");

  if (!cur || !view)
    return (
      <div className="py-16 text-center">
        <h2 className="text-base font-medium">Nothing from the coaches around {fmtDay(day)}</h2>
        <p className="mt-1 text-sm text-muted-foreground">Calls and trades show up here after the next check.</p>
        <BrainIndex />
      </div>
    );
  const trades = [...view.trades.open, ...view.trades.planned, ...view.trades.closed];
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[13rem_minmax(0,1fr)]">
      <CoachRail ctx={ctx} rows={rail.rows} quiet={rail.quiet} cur={cur} go={go} />
      <div className="flex min-w-0 flex-col gap-4" data-testid={`coach-view-${cur}`}>
        <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2 className="text-lg font-semibold">
            <CoachTag ctx={ctx} id={cur} className="text-lg" />
          </h2>
          {view.lastAt && <span className="text-xs text-muted-foreground">{whenText(view.lastAt, view.lastAt.slice(0, 10))}</span>}
          <TierPicker ctx={ctx} id={cur} />
          <BrainIndex />
          <span className="ml-auto flex items-center gap-2">
            {olderCount > 0 && (
              <button type="button" className={MINI} aria-pressed={older} onClick={() => setOlder(!older)} title="Levels from earlier days the coach did not post again, marked with their day" data-testid="button-coach-older">
                {older ? `Hide ${olderCount} older` : `+${olderCount} older`}
              </button>
            )}
            <button type="button" className={MINI} onClick={() => go("traders", cur)}>
              Full record →
            </button>
            {next && (
              <button type="button" className="rounded-md bg-primary px-2.5 py-1 text-xs font-semibold text-primary-foreground hover:opacity-90" onClick={() => go("coaches", next)} data-testid="button-next-coach" title="The next coach with something new (j)">
                {coachName(ctx, next)} → <kbd className="ml-1 hidden font-normal opacity-70 sm:inline">j</kbd>
              </button>
            )}
          </span>
        </header>
        {trades.length > 0 && (
          <section className="rounded-lg border border-border bg-card p-2" aria-label="Trades" data-testid="coach-trades">
            {trades.map((t) => (
              <Fragment key={t.id}>
                <TradeRow ctx={ctx} t={t} isNew={marks.current.trades.has(t.id)} open={u.id === t.id} onToggle={() => u.toggle(t.id)} />
                {u.id === t.id && <TradeUnfold ctx={ctx} t={t} go={go} />}
              </Fragment>
            ))}
          </section>
        )}
        {view.instruments.map((inst) => (
          <InstrumentCard key={inst.instrument} ctx={ctx} inst={inst} id={cur} day={day} isNew={marks.current.instruments.has(inst.instrument)} trades={[...view.trades.open, ...view.trades.planned].filter((t) => t.instrument === inst.instrument)} go={go} />
        ))}
        {!view.instruments.length && !trades.length && <p className="text-sm text-muted-foreground">No call or trade in the last {CARRY_DAYS} days.</p>}
        <Timeline list={view.timeline} />
        {muted.length > 0 && (
          <details className="text-[11px] text-muted-foreground" data-testid="card-coaches-muted">
            <summary className="cursor-pointer hover:text-foreground">Muted ({muted.length})</summary>
            <div className="mt-2 space-y-2">
              {muted.map((id) => (
                <div key={id} className="flex flex-wrap items-center justify-between gap-2">
                  <CoachTag ctx={ctx} id={id} className="text-sm" />
                  <TierPicker ctx={ctx} id={id} />
                </div>
              ))}
            </div>
          </details>
        )}
      </div>
    </div>
  );
}
