import { LinkJournal, TradeVenues } from "./venue-links";
import { tradeInterval } from "@shared/coach-interval";
import type { Outcome } from "@shared/call-audit";
import { usePublicMode } from "@/lib/public-mode";
import { AuditButton, useCallAudit } from "./audit";
import { TakeNow } from "./take-now";
import { CallLinks, LINK_WORD, hasRow, linkWhy, recordHref, useCallLink } from "./call-links";
import { tradeReading } from "@shared/trade-reading";
import { coachSetup, cleanCommentary } from "@/lib/call-progress";
import type { ManagedPosition } from "@/lib/propr-position";
import { SetupReading } from "./trade-reading";
import { useLayout } from "@/lib/layout";
import { useQuery } from "@tanstack/react-query";
import { Fragment, Suspense, lazy, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { downColor, upColor } from "@/lib/chart-theme";
import { ArrowLeft, ChevronDown, ChevronUp, ArrowUpRight } from "lucide-react";
import { Card } from "@/components/ui/card";
import { fmtR } from "@shared/metrics";
import { callConfidence, confidenceSays } from "@shared/pilot";
import { reclaimSays, triggerOf } from "@shared/propr";
import { askChat } from "@/lib/chat-ask";
import { saveCallDoc, coachColor, type CallSheet } from "@/lib/call-sheet";
import { coachIds, coachName, coachShort, fmtCallDist, fmtCallPrice, isHidden, outcomeText, type CallCtx, type CoachTrade } from "@shared/call-sheet-view";
import { HORIZONS, HORIZON_WORD, blendedR, closeDefault, entryRange, entryText, fillPatch, horizonPatch, initialStop, livePnl, postedMark, notePartials, COND_HELP, condPatch, withCond, ownLevelsPatch, ownOf, reviewPatchOf, partialsOf, partialsPatch, isInferred, laterTargets, rAt, runningPatch, stopPath, tradeEvents, tradeExcursion, tradeLead, tradeHorizon, tradeLadders, tradeStart, tradeTime, type TradePartial } from "@shared/call-sheet-trades";
import { parseDrawings, toChartDrawings } from "@shared/call-sheet-drawings";
import { TRADE_STATUS_WORD, coachPerf, coachVerdict, newTradeIds, rankCoaches, scoredLevels, originalItem, tradeCall, tradeResultPatch, type CallFeed, type CoachPerf, type ScoredLevel } from "@shared/call-sheet-stats";
import { BiasBadge, CloseControl, CoachTag, ConfMark, HideControl, LiveLine, NewTag, ResBadge, SideWord, fmtCallDate, fmtCallTime, miniButton, rText, safeLink, tone } from "./record-bits";

// The charting library is fetched when a trade is opened, not with the tables.
import ReviewQueue from "./review-queue";
import { CopyForTv, NoteFold, Plan, TradeLeadCard, triggerLevel } from "./bits";
import { useUnfold } from "./unfold";
const CallChart = lazy(() => import("./call-chart"));
const TradeTerminalChart = lazy(() => import("@/components/coach-chart").then((m) => ({ default: m.TradeTerminalChart })));
const LABEL_SM = "text-[11px] font-medium uppercase tracking-wide text-muted-foreground";

export interface SectionProps {
  sheet: CallSheet;
  /** The rest of the address after the section: a coach's id for their record, `trade:<id>` for one trade. */
  arg: string | null;
  /** Go to a section, with or without something chosen in it. */
  go: (tab: "desk" | "symbols" | "coaches" | "videos" | "traders", arg?: string | null) => void;
}

const fPct = (x: number | null): string => (x == null ? "–" : `${Math.round(x * 100)}%`);
const fR = (x: number | null): string => (x == null ? "–" : rText(x));
const label = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

const VERDICT_BIAS: Record<string, string> = { bullish: "bullish", bearish: "bearish", mixed: "mixed", none: "none" };

/** The last closed trades as dots, oldest first: green a win, red a loss, grey flat or unknown. */
function Form({ p }: { p: CoachPerf }) {
  if (!p.form.length) return null;
  return (
    <span className="inline-flex items-center gap-0.5" title={`Last ${p.form.length} closed trades, oldest first`} aria-label={`Last ${p.form.length} closed trades: ${p.form.map((t) => TRADE_STATUS_WORD[t.status] ?? t.status).join(", ")}`}>
      {p.form.map((t, i) => (
        <i key={i} className={`h-2 w-2 rounded-full ${t.status === "win" ? "bg-gain" : t.status === "loss" ? "bg-loss" : "bg-muted-foreground/40"}`} />
      ))}
    </span>
  );
}

/** One reading on the trade's strip: small, as the chart beside it carries the prices. */
function Stat({ big, what, sub, cls = "", big2 }: { big: React.ReactNode; what: string; sub?: React.ReactNode; cls?: string; big2?: boolean }) {
  return (
    <div className={big2 ? "flex min-w-0 flex-col gap-0.5" : "flex min-w-[96px] flex-col"}>
      <span className="text-xs font-medium text-muted-foreground">{what}</span>
      <span className={`${big2 ? "text-xl" : "text-sm"} font-semibold tabular-nums ${cls}`}>{big}</span>
      {sub && <span className="text-[11px] text-muted-foreground">{sub}</span>}
    </div>
  );
}
function Kpi({ big, what, sub, cls = "" }: { big: React.ReactNode; what: string; sub?: React.ReactNode; cls?: string }) {
  return (
    <div className="min-w-[8.5rem] flex-1 rounded-md border border-border px-3 py-2">
      <b className={`block text-lg font-semibold tabular-nums leading-tight ${cls}`}>{big}</b>
      <span className="block text-xs">{what}</span>
      {sub ? <span className="block text-[11px] text-muted-foreground">{sub}</span> : null}
    </div>
  );
}

function Fold({ title, count, children, testId, defaultOpen = false }: { title: string; count: number; children: React.ReactNode; testId: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Card className="p-4" data-testid={testId}>
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-1.5 text-left text-sm font-semibold" data-testid={`${testId}-toggle`}>
        {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        {title} <span className="font-normal text-muted-foreground">({count})</span>
      </button>
      {open && <div className="mt-3">{children}</div>}
    </Card>
  );
}

const How = () => {
  const [open, setOpen] = useState(false);
  return (
    <Card className="p-4" data-testid="card-traders-how">
      <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex w-full items-center gap-1.5 text-left text-sm font-semibold">
        {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        How this is measured
      </button>
      {open && (
        <div className="mt-2 space-y-2 text-xs leading-relaxed text-muted-foreground">
          <p>
            <b className="text-foreground">Trades.</b> Only trades a trader posted. 1R is the distance from entry to stop; total R adds the trades that have an R figure, and many are estimates (each trade's note says why). R ignores position size, so it is not account growth.
          </p>
          <p>
            <b className="text-foreground">Levels.</b> A level counts as reached when price trades to it within 24 hours (10 days for swing levels). Then whichever comes first within 6 hours decides it: a move away of the threshold is <b>held</b>, a move through is <b>broke</b> (0.2% for index futures and gold, 0.6% for BTC and ETH, 1% for
            smaller coins). Scalp zones use a tighter rule on 1-minute bars: a small move away before the same distance through is <b>reacted</b>, the reverse is <b>failed</b>, and a turn just short of the zone is a <b>front-run</b>.
          </p>
        </div>
      )}
    </Card>
  );
};

/* -------------------------------- overview ------------------------------- */

function TraderCard({ ctx, p, onOpen }: { ctx: CallCtx; p: CoachPerf; onOpen: () => void }) {
  const v = coachVerdict(p);
  const Stat = ({ big, what, cls = "" }: { big: string; what: string; cls?: string }) => (
    <span className="flex flex-col">
      <b className={`text-base font-semibold tabular-nums leading-tight ${cls}`}>{big}</b>
      <i className="text-[11px] not-italic text-muted-foreground">{what}</i>
    </span>
  );
  const byTrades = p.nR >= 5;
  return (
    <button type="button" onClick={onOpen} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 text-left transition-colors hover:border-primary/50" data-testid={`card-trader-${p.id}`}>
      <span className="flex flex-wrap items-center justify-between gap-2">
        <CoachTag ctx={ctx} id={p.id} className="text-sm" />
        <BiasBadge bias={VERDICT_BIAS[v.cls]} text={v.txt} />
      </span>
      <span className="flex flex-wrap gap-x-5 gap-y-2">
        {byTrades && (
          <>
            <Stat big={fR(p.sum)} what="total" cls={tone(p.sum)} />
            <Stat big={fPct(p.winRate)} what="win rate" />
            <Stat big={fR(p.avg)} what="per trade" cls={tone(p.avg)} />
          </>
        )}
        {p.lv.touched > 0 && (
          <>
            <Stat big={fPct(p.lv.rate)} what={`levels ${p.lv.scalp ? "react" : "hold"}`} />
            <Stat big={`${p.lv.react}/${p.lv.touched}`} what="touched" />
          </>
        )}
        {!byTrades && !p.lv.touched && (
          <span className="text-xs text-muted-foreground">
            {p.tr.length} {p.tr.length === 1 ? "trade" : "trades"}, {p.lv.n} levels, none settled yet
          </span>
        )}
      </span>
      <span className="mt-auto flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">
          {p.closed} closed {p.closed === 1 ? "trade" : "trades"}
          {p.O ? `, ${p.O} open` : ""}
          {p.lv.n ? ` · ${p.lv.n} levels` : ""}
        </span>
        <Form p={p} />
      </span>
    </button>
  );
}

/* ------------------------------ one coach -------------------------------- */

const th = "whitespace-nowrap px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";
const td = "px-2 py-1.5 align-top text-xs";

function TradeTable({ ctx, list, fresh, go }: { ctx: CallCtx; list: CoachTrade[]; fresh: ReadonlySet<string>; go: SectionProps["go"] }) {
  // A click unfolds the trade under its row; a second click folds it back.
  const u = useUnfold();
  const onOpen = u.toggle;
  const focus = useLayout().version === "v5";
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] border-collapse">
        <thead>
          <tr className="border-b border-border">
            <th className={th}>Date</th>
            <th className={th}>Symbol</th>
            <th className={th}>Side</th>
            <th className={th} title="How much of the call is the coach's own">Conf.</th>
            <th className={th}>Result</th>
            <th className={`${th} text-right`}>R</th>
            {focus && <th className={th}>Pilot · Propr</th>}
            <th className={th}>What happened</th>
          </tr>
        </thead>
        <tbody>
          {list.map((t) => (
            <Fragment key={t.id}>
            <tr className={`cursor-pointer border-b border-border/60 hover:bg-secondary/40 ${u.id === t.id ? "bg-secondary/40" : ""}`} onClick={() => onOpen(t.id)} aria-expanded={u.id === t.id} data-testid={`row-trader-trade-${t.id}`}>
              <td className={`${td} whitespace-nowrap`}>
                {fmtCallDate(t.date)} {fresh.has(t.id) && <NewTag />}
              </td>
              <td className={`${td} font-semibold`}>
                <button type="button" className="hover:text-primary hover:underline" onClick={(e) => (e.stopPropagation(), onOpen(t.id))}>
                  {t.instrument || "–"}
                </button>
              </td>
              <td className={td}>{t.side && t.side !== "unknown" ? <SideWord side={t.side} /> : "–"}</td>
              <td className={td}><ConfMark c={callConfidence(t)} /></td>
              <td className={td}>
                <ResBadge status={t.status} short />
              </td>
              <td className={`${td} text-right font-semibold tabular-nums ${typeof t.r === "number" ? tone(t.r) : ""}`}>{rText(t.r)}</td>
              {focus && <td className={`${td} whitespace-nowrap`}><CallLinks id={t.id} t={t} quiet /></td>}
              <td className={`${td} min-w-[260px] text-muted-foreground`}>
                {typeof t.note === "string" ? t.note : ""}
                {t.status === "open" && (
                  <span className="mt-1 flex flex-wrap items-center gap-2" onClick={(e) => e.stopPropagation()}>
                    <LiveLine ctx={ctx} t={t} />
                    <CloseControl t={t} />
                  </span>
                )}
              </td>
            </tr>
            {u.id === t.id && (
              <tr className="border-b border-border/60">
                <td colSpan={focus ? 8 : 7} className="p-2">
                  <TradeUnfold ctx={ctx} t={t} go={go} />
                </td>
              </tr>
            )}
            </Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const OC_TONE: Record<string, string> = { held: "text-bull", broke: "text-bear", stalled: "text-amber-500", testing: "text-sky-400", "": "text-muted-foreground" };

/** Every level a coach gave and what price did there. Where each one is, is on the symbol's chart. */
function LevelLog({ ctx, rows, go }: { ctx: CallCtx; rows: ScoredLevel[]; go: SectionProps["go"] }) {
  const sorted = rows.slice().sort((x, y) => y.date.localeCompare(x.date) || (y.o.touchedAt ?? 0) - (x.o.touchedAt ?? 0));
  return (
    <>
      <p className="mb-2 text-xs text-muted-foreground">"Chart" marks a level read off the trader's chart image rather than written in the post. Distances are in the symbol's own points; the level itself is drawn on the symbol's chart.</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse">
          <thead>
            <tr className="border-b border-border">
              <th className={th}>Called</th>
              <th className={th}>Symbol</th>
              <th className={th}>What</th>
              <th className={th}>Outcome</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r, i) => {
              const oc = outcomeText(r.l, r.inst, ctx.candles) ?? { cls: "" as const, txt: "" };
              return (
                <tr key={i} className="border-b border-border/60">
                  <td className={`${td} whitespace-nowrap`}>{fmtCallDate(r.date)}</td>
                  <td className={td}>
                    <button type="button" onClick={() => go("symbols", r.inst)} className="font-semibold text-primary hover:underline" title={`Open ${r.inst} and its chart`}>
                      {r.inst}
                    </button>
                  </td>
                  <td className={td}>
                    {r.l.label || "Level"}
                    {r.l.src === "chart" && (
                      <span className="ml-1.5 rounded border border-border px-1 py-px text-[11px] text-muted-foreground" title="Read off a chart image">
                        Chart
                      </span>
                    )}
                    {r.l.src === "text" && <span className="ml-1.5 rounded border border-border px-1 py-px text-[11px] text-muted-foreground">Text</span>}
                  </td>
                  <td className={`${td} ${OC_TONE[oc.cls] ?? ""}`}>{oc.txt}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function CoachRecord({ ctx, p, who, fresh, go }: { ctx: CallCtx; p: CoachPerf; who: string[]; fresh: ReadonlySet<string>; go: SectionProps["go"] }) {
  const focus = useLayout().version === "v5";
  const v = coachVerdict(p);
  const sorted = p.tr.slice().sort((x, y) => String(y.date).localeCompare(String(x.date)));
  const open = sorted.filter((t) => t.status === "open");
  const thin = p.nR < 15 && p.lv.touched < 20;
  return (
    <div className="space-y-4">
      <nav className="flex flex-wrap items-center gap-1.5" aria-label="Traders">
        <button type="button" className={miniButton} onClick={() => go("traders")} data-testid="button-traders-all">
          ← All traders
        </button>
        {who.map((id) => (
          <button key={id} type="button" aria-pressed={id === p.id} onClick={() => go("traders", id)} className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${id === p.id ? "border-primary bg-secondary text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`} title={coachName(ctx, id)}>
            {coachShort(ctx, id)}
          </button>
        ))}
      </nav>
      <Card className="space-y-3 p-4" data-testid={`card-trader-record-${p.id}`}>
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-lg font-semibold">
            <CoachTag ctx={ctx} id={p.id} />
          </h2>
          <BiasBadge bias={VERDICT_BIAS[v.cls]} text={v.txt} />
          {!focus && <Form p={p} />}
          <button type="button" className={`${miniButton} ml-auto`} onClick={() => go("coaches", p.id)}>
            Latest call →
          </button>
        </div>
        {p.tr.length > 0 && (
          <div>
            <span className={label}>Trades</span>
            <div className="mt-1 flex flex-wrap gap-2">
              <Kpi big={fR(p.nR ? p.sum : null)} cls={p.nR ? tone(p.sum) : ""} what="total R" sub={p.nR ? `${p.nR} trades with an R figure` : "no R figures yet"} />
              <Kpi big={fPct(p.winRate)} what="win rate" sub={`${p.W} wins, ${p.L} losses, ${p.F} flat`} />
              <Kpi big={fR(p.avg)} cls={tone(p.avg)} what="average per trade" sub="what one trade has been worth" />
              <Kpi big={`${fR(p.avgWin)} / ${fR(p.avgLoss)}`} what="average win / loss" sub={p.best != null ? `best ${fR(p.best)}, worst ${fR(p.worst)}` : ""} />
              {p.O > 0 && <Kpi big={p.O} what="open now" />}
            </div>
          </div>
        )}
        {p.lv.n > 0 && (
          <div>
            <span className={label}>Levels</span>
            <div className="mt-1 flex flex-wrap gap-2">
              <Kpi big={fPct(p.lv.rate)} what={p.lv.scalp ? "of touched levels reacted" : "of touched levels held"} sub={`${p.lv.react} of ${p.lv.touched} touched`} />
              <Kpi big={`${p.lv.long.ok}/${p.lv.long.n}`} what="long levels that worked" />
              <Kpi big={`${p.lv.short.ok}/${p.lv.short.n}`} what="short levels that worked" />
              <Kpi big={p.lv.b15 == null ? "–" : fmtCallDist(p.lv.b15, "")} what={p.lv.scalp ? "median bounce in 15 min" : "median bounce"} sub="points, on levels that worked" />
              {p.lv.scalp && <Kpi big={p.lv.react - p.lv.clean} what="reacted, then failed" sub="a scalp only" />}
              {p.lv.front > 0 && <Kpi big={p.lv.front} what="front-run" sub="turned just short of the zone" />}
              <Kpi big={p.lv.n - p.lv.touched - p.lv.front} what="not reached" />
            </div>
          </div>
        )}
        {thin && <p className="text-xs text-muted-foreground">Small sample: treat this as a first read, not a ranking.</p>}
      </Card>
      {open.length > 0 && (
        <Card className="p-4" data-testid="card-trader-open">
          <h2 className="mb-2 text-sm font-semibold">Open now</h2>
          <TradeTable ctx={ctx} list={open} fresh={fresh} go={go} />
        </Card>
      )}
      {sorted.length > 0 && (
        <Fold title="All trades" count={sorted.length} testId="card-trader-trades" defaultOpen={sorted.length <= 12}>
          <TradeTable ctx={ctx} list={sorted} fresh={fresh} go={go} />
        </Fold>
      )}
      {p.rows.length > 0 && (
        <Fold title="All levels" count={p.rows.length} testId="card-trader-levels">
          <LevelLog ctx={ctx} rows={p.rows} go={go} />
        </Fold>
      )}
      <How />
    </div>
  );
}

/* ------------------------------- one trade ------------------------------- */

const when = (ms: number): string => Number.isFinite(ms) ? fmtCallTime(new Date(ms).toISOString()) : "Time unavailable";
const RESULTS = [
  ["win", "Win"],
  ["loss", "Loss"],
  ["be", "Breakeven"],
  ["closed", "Done, result unknown"],
] as const;

/** Mark a trade's result by hand: it overrides what the hourly reading wrote. */
/** The reader's own word on how the call was read: a corrected entry, a comment, and that he checked it. Stop and target are moved on the chart. */
function ReviewForm({ t }: { t: CoachTrade }) {
  const input = "rounded-md border border-border bg-background px-2 py-1 text-sm tabular-nums";
  const own = ownOf(t);
  const [entry, setEntry] = useState(own.entry != null ? String(own.entry) : "");
  const [comment, setComment] = useState(own.comment ?? "");
  const [cond, setCond] = useState(own.cond?.said ?? "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const condChanged = cond.trim() !== (own.cond?.said ?? "");
  // How the words would be checked, before they are saved.
  const draft = condChanged && cond.trim() ? condPatch(t, cond, "") : null;
  const draftRule = draft && "own" in draft ? triggerOf(withCond({ ...t, condBy: undefined, own: draft.own })) : null;
  const save = (checked: boolean) => {
    const n = entry.trim() ? Number(entry) : null;
    if (n != null && !(n > 0)) return setErr("The entry has to be a price.");
    const now = new Date().toISOString();
    // What it waits for, in his words: the price is read from them, the timeframe and the kind of close with it.
    const said = condChanged ? condPatch(t, cond, now) : null;
    if (said && "error" in said) return setErr(said.error);
    setBusy(true);
    setErr(null);
    saveCallDoc("trades", t.id, reviewPatchOf(said ? { ...t, own: said.own } : t, { entry: n, comment, checked }, now), true)
      .catch(() => setErr("Couldn't save that. Try again."))
      .finally(() => setBusy(false));
  };
  const changed = condChanged || entry.trim() !== (own.entry != null ? String(own.entry) : "") || comment.trim() !== (own.comment ?? "");
  const coach = typeof t.coachEntry === "number" ? t.coachEntry : t.entry;
  const conf = callConfidence(t);
  const reading = tradeReading(t);
  return (
    <Card className="space-y-3 p-4" data-testid="card-trade-review">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold">Your review</h2>
        <ConfMark c={conf} />
        <button
          type="button"
          onClick={() => askChat(`About the call ${t.id} (${t.instrument} ${String(t.side ?? "")}): how was it read, what did the coach give and what was worked out? `)}
          className="ml-auto rounded border border-border px-2.5 py-1 text-xs font-medium hover:bg-secondary"
          title="Opens the chat on this trade: it knows how the call was read, and can change it for you"
          data-testid="button-ask-trade"
        >
          Ask about this trade
        </button>
        <span className="order-last w-full text-xs text-muted-foreground" data-testid="text-review-parts">
          {confidenceSays(conf)}
          {reading.trigger ? ` · Waits for: ${reading.trigger}` : ""}
          {reading.check ? ` · Checked as: ${reading.check}${reading.fallback ? " (usual timeframe)" : ""}` : reading.trigger && !reading.conditional ? " · Not checked" : ""}
          {reading.unread ? " · Your condition does not read" : ""}
        </span>
      </div>
      <textarea className={`${input} min-h-[4rem] w-full font-sans`} placeholder="Comment" aria-label="Review comment" value={comment} onChange={(e) => setComment(e.target.value)} data-testid="input-review-comment" />
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-[11px] text-muted-foreground">
          Entry
          <input className={`${input} w-28`} type="number" step="any" inputMode="decimal" placeholder={t.status === "planned" && entryRange(t) ? entryText(t) : typeof coach === "number" ? String(coach) : "not given"} value={entry} onChange={(e) => setEntry(e.target.value)} data-testid="input-review-entry" />
        </label>
        {t.status === "planned" && (
          <label className="flex min-w-[16rem] flex-1 flex-col gap-1 text-[11px] text-muted-foreground">
            Waits for
            <input
              className={`${input} w-full font-sans`}
              placeholder={typeof t.coachTrigger === "string" && t.coachTrigger ? t.coachTrigger : typeof t.trigger === "string" && t.trigger && !own.cond ? t.trigger : "4h close above 92,400"}
              value={cond}
              onChange={(e) => setCond(e.target.value)}
              title={`${COND_HELP} Empty goes back to the coach's.`}
              data-testid="input-review-cond"
            />
            {draft && (
              <span className={"error" in draft ? "text-loss" : ""} data-testid="text-review-cond-read">
                {"error" in draft ? draft.error : draftRule ? (draftRule.close ? reclaimSays(draftRule.close, String(draftRule.price), draftRule.dir) : `${draftRule.dir} ${draftRule.price}`) : ""}
              </span>
            )}
          </label>
        )}
        <button type="button" disabled={busy || !changed} onClick={() => save(!!own.checked)} className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50" data-testid="button-review-save">
          Save
        </button>
        <button type="button" disabled={busy} aria-pressed={!!own.checked} onClick={() => save(!own.checked)} title="The call was read right: what was worked out counts as given" className={`rounded-md border px-3 py-1.5 text-xs font-medium ${own.checked ? "border-primary bg-secondary" : "border-border hover:bg-secondary"}`} data-testid="button-review-checked">
          {own.checked ? "Checked ✓" : "Mark checked"}
        </button>
        {err && <span className="text-xs text-loss">{err}</span>}
      </div>
    </Card>
  );
}

function ResultForm({ t, risk }: { t: CoachTrade; risk: number | null }) {
  const [status, setStatus] = useState<(typeof RESULTS)[number][0] | null>(RESULTS.some(([s]) => s === t.status) ? (t.status as (typeof RESULTS)[number][0]) : null);
  const [r, setR] = useState(typeof t.r === "number" ? String(t.r) : "");
  const [exit, setExit] = useState(typeof t.exit === "number" ? String(t.exit) : "");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setStatus(RESULTS.some(([s]) => s === t.status) ? (t.status as (typeof RESULTS)[number][0]) : null);
    setR(typeof t.r === "number" ? String(t.r) : "");
    setExit(typeof t.exit === "number" ? String(t.exit) : "");
    setMessage(null);
  }, [t.id]);
  // Picking a result fills in what it is logged with: a loss at the first stop, a win at the target.
  const pick = (s: (typeof RESULTS)[number][0]) => {
    setStatus(s);
    setMessage(null);
    if (s === "closed") return;
    const d = closeDefault(t, s);
    setR(d.r != null ? String(d.r) : "");
    setExit(d.exit != null ? String(d.exit) : "");
    if (d.r == null) setMessage("No target on this trade: give the exit price or the R.");
  };
  const save = () => {
    if (!status) return setMessage("Pick Win, Loss, Breakeven or Done first.");
    if ((status === "win" || status === "loss") && !("r" in tradeResultPatch(t, { status, r, exit }, ""))) return setMessage(risk ? "Give the exit price or the R: every win and loss is logged with its R." : "Give the R: this trade has no stop to work it out from.");
    setBusy(true);
    saveCallDoc("trades", t.id, tradeResultPatch(t, { status, r, exit }, new Date().toISOString()), true)
      .then(() => setMessage("Saved."))
      .catch(() => setMessage("Couldn't save. Try again."))
      .finally(() => setBusy(false));
  };
  const input = "w-28 rounded-md border border-border bg-background px-2 py-1 text-sm tabular-nums";
  const mine = !!t.closedBy || t.manual === true;
  return (
    <Card className="space-y-3 p-4" data-testid="card-trade-result">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">Mark the result</h2>
        <span className="text-xs text-muted-foreground">{mine ? "You marked this one" : "Overrides what the sheet shows"}</span>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Result">
          {RESULTS.map(([s, l]) => (
            <button key={s} type="button" aria-pressed={status === s} onClick={() => pick(s)} className={`rounded-md border px-2.5 py-1 text-xs font-medium ${status === s ? "border-primary bg-secondary text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`} data-testid={`button-result-${s}`}>
              {l}
            </button>
          ))}
        </div>
        <label className="flex flex-col gap-0.5 text-[11px] text-muted-foreground">
          R
          <input className={input} type="number" step="0.01" inputMode="decimal" placeholder="e.g. 2.1" value={r} onChange={(e) => setR(e.target.value)} data-testid="input-result-r" />
        </label>
        <label className="flex flex-col gap-0.5 text-[11px] text-muted-foreground">
          Exit price
          <input className={input} type="number" step="any" inputMode="decimal" placeholder="optional" value={exit} onChange={(e) => setExit(e.target.value)} data-testid="input-result-exit" />
        </label>
        <button type="button" disabled={busy} onClick={save} className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50" data-testid="button-result-save">
          Save
        </button>
        <span className="text-xs text-muted-foreground" role="status">
          {message}
        </span>
      </div>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        R is the profit in units of the stop distance{risk ? ` (1R = ${fmtCallDist(risk, t.instrument)} here)` : ""}. Leave R empty and give an exit price to have it worked out{risk ? "" : " (needs a stop, which this trade does not have)"}.
      </p>
    </Card>
  );
}

/** Page changes since the site loaded: with none, a trade opened from a link has nowhere to go back to. */
let hashMoves = 0;
if (typeof window !== "undefined") window.addEventListener("hashchange", () => hashMoves++);

/** Older layouts open a trade over the page it came from. Escape or an outside click goes back. */
function LegacyTradeSheet({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const downOutside = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  // Read through a ref: a new function from the page does not take the key listener and the scroll lock off and on.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement;
    closeButton.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.defaultPrevented || e.isComposing || e.key !== "Escape") return;
      // A source dialog, chart menu or chat can be open on top of the trade.
      if (el?.isContentEditable || el?.closest?.('input, textarea, select, [role="menu"], [role="listbox"]')) return;
      if (document.querySelector('[data-testid="chat-dock"][aria-hidden="false"]')) return;
      if (el !== document.body && el?.closest?.('[role="dialog"]') !== closeButton.current?.closest('[role="dialog"]')) return;
      closeRef.current();
    };
    window.addEventListener("keydown", onKey);
    const was = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = was;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div
      className="fixed inset-0 z-40 overflow-y-auto overscroll-contain bg-black/60 px-1.5 py-2 backdrop-blur-[2px] sm:px-6 sm:py-6"
      onMouseDown={(e) => (downOutside.current = e.target === e.currentTarget)}
      onClick={(e) => e.target === e.currentTarget && downOutside.current && onClose()}
      data-testid="trade-sheet"
    >
      <div role="dialog" aria-label="Trade details" className="relative mx-auto max-w-6xl rounded-lg border border-border bg-background p-2 shadow-xl sm:p-5">
        <div className="sticky top-2 z-20 flex h-0 justify-end">
          <button ref={closeButton} type="button" onClick={onClose} aria-label="Close trade details" className="grid h-9 w-9 place-items-center rounded-md border border-border bg-background text-xl leading-none text-muted-foreground shadow-sm hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" data-testid="button-trade-close">
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Our own trade of a coach's call, in the chart's prices: where and when it got in, and its stop and target as they stand. */
type RecordView = "Coach" | "Pilot" | "Propr" | "Mine";
type LinkedTrade = OurTrade | true | { paper:true; box:Outcome["box"] };
export interface OurTrade {
  to?: number;
  ahead?: boolean;
  exit?: number;
  management?: ManagedPosition;
  riskUnit?: number;
  /** ms. */
  from: number;
  entry: number;
  stop?: number | null;
  target?: number | null;
}
/**
 * One trade unfolded under the row it was clicked on: the same detail as its own page, in place. With `ours`, under a row that already names it: the chart first, with our own
 * trade as the box, and nothing the row has said.
 */
export function TradeUnfold({ ctx, t, go, ours, belowChart }: { belowChart?: ReactNode; ctx: CallCtx; t: CoachTrade; go: SectionProps["go"]; ours?: LinkedTrade }) {
  const focus = useLayout().version === "v5";
  return (
    <div className={focus ? "col-span-full my-2" : "col-span-full my-1.5 rounded-md border border-border/60 bg-background p-3 sm:p-4"} data-testid={`trade-unfold-${t.id}`}>
      <TradeDetail inline ctx={ctx} t={t} go={go} ours={ours} belowChart={belowChart} />
    </div>
  );
}

function TradeDetail({ ctx, t: sheet, go, ours, belowChart, inline, onBack }: { inline?: boolean; onBack?: () => void; belowChart?: ReactNode; ctx: CallCtx; t: CoachTrade; go: SectionProps["go"]; ours?: LinkedTrade }) {
  const focus = useLayout().version === "v5";
  const { isPublic } = usePublicMode();
  const paper = ours && ours !== true && "paper" in ours ? ours : undefined;
  const venue = ours && ours !== true && !("paper" in ours) ? ours : undefined;
  const home: RecordView = paper ? "Pilot" : ours ? "Propr" : "Coach";
  const [selected, setSelected] = useState<RecordView>(home);
  const record = focus && (!isPublic || selected==="Coach") ? selected : home;
  const original = useMemo(() => coachSetup(sheet), [sheet]);
  const t = focus && record === "Coach" ? original : sheet;
  const automatic = record === "Pilot" || record === "Propr";
  const lookup = focus && automatic && (record !== home || ours === true);
  const audit = useCallAudit(t.id, t.instrument, lookup);
  const outcome = lookup && !isPublic && !audit.isError && !audit.isFetching ? audit.data?.records[0]?.[record === "Pilot" ? "pilot" : "propr"] : undefined;
  const links = useCallLink(t.id);
  const linkOf = (name: RecordView) => (name === "Pilot" ? links.pilot : name === "Propr" ? links.propr : undefined);
  const venueOf = record === "Pilot" ? "pilot" : "propr";
  const got: OurTrade | undefined = lookup ? outcome?.box : automatic ? venue ?? paper?.box : undefined;
  const bare = focus ? automatic : !!ours;
  const compact = focus && bare;
  const coach = !automatic;
  const personal = record === "Mine";
  // A linked record may only be managed through its own controls.
  const sheetControls = !ours && !isPublic && personal;
  const [editing,setEditing] = useState(false);
  const k = t.instrument || "";
  const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  const P = (n: unknown) => (num(n) ? fmtCallPrice(n, k) : "not given");
  const dir = t.side === "long" ? 1 : t.side === "short" ? -1 : 0;
  const open = t.status === "open";
  // One R is the distance to the first stop: moving the stop later does not change it.
  const s0 = initialStop(t);
  const risk = num(t.entry) && num(s0) ? Math.abs(t.entry - s0) : null;
  const own = ownOf(t);
  const stopMoved = num(s0) && num(t.stop) && s0 !== t.stop;
  const history = own.stops ?? [];
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const partials = useMemo(() => partialsOf(t), [t]);
  const ideas = useMemo(() => notePartials(t, ctx.candles).filter((x) => !partials.some((y) => Math.abs(Date.parse(y.at) - Date.parse(x.at)) < 5 * 60_000)), [t, ctx.candles, partials]);
  const [picking, setPicking] = useState(false);
  const [draft, setDraft] = useState<{ at: string; price: number; pct: string; label?: string } | null>(null);
  const savePartials = (list: TradePartial[]) => {
    setSaveErr(null);
    saveCallDoc("trades", t.id, partialsPatch(t, list), true).catch(() => setSaveErr("Couldn't save that. Try again."));
  };
  // Partials on the chart, at the candle they were taken in.
  const partialMarks = useMemo(() => partials.map((x, i) => ({ time: Math.floor(Date.parse(x.at) / 1000), color: upColor(), text: `${x.label || `TP${i + 1}`} ${x.pct}%`, from: "above" as const })), [partials]);
  // A dot at the minute the post went up, to see what price did after it.
  const posted = postedMark(t);
  const basicMarks = useMemo(() => [...(posted ? [posted] : []), ...partialMarks], [posted?.time, posted?.text, partialMarks]);
  const setOwn = (which: string, price: number | null) => {
    setSaveErr(null);
    // Answers whether it was kept, so the chart can put a dragged line back where it was.
    return saveCallDoc("trades", t.id, ownLevelsPatch(t, which as "stop" | "target", price, new Date().toISOString()), true).then(
      () => true,
      () => {
        setSaveErr("Couldn't save that. Try again.");
        return false;
      },
    );
  };
  const p = livePnl(t, ctx.candles);
  const blend = blendedR(t, p?.px ?? null);
  const ex = tradeExcursion(t, ctx.candles, ctx.now);
  // Where price crossed the stop or the target, and when the trade was closed: on the chart, at the candle.
  const closedSec = !open && t.status !== "planned" && typeof t.closedAt === "string" && Number.isFinite(Date.parse(t.closedAt)) ? Math.floor(Date.parse(t.closedAt) / 1000) : null;
  const marks = useMemo(
    () => [
      ...basicMarks,
      ...(ex?.stopHit ? [{ time: ex.stopHit, color: downColor(), text: "stop hit" }] : []),
      ...(ex?.tgtHit ? [{ time: ex.tgtHit, color: upColor(), text: "target hit", from: "above" as const }] : []),
      // The close itself, unless it is the same candle as the cross.
      ...(closedSec != null && Math.abs(closedSec - (ex?.stopHit ?? ex?.tgtHit ?? 0)) > (ex?.tf ?? 900) ? [{ time: closedSec, color: "#b2b5be", text: "closed" }] : []),
    ],
    [basicMarks, ex?.stopHit, ex?.tgtHit, ex?.tf, closedSec],
  );
  const t0 = tradeStart(t);
  const t1 = open ? ctx.now : tradeTime(t);
  const note = typeof t.note === "string" ? cleanCommentary(t.note) : "";
  const found = tradeCall(t, ctx.calls);
  const chartTimeframe = tradeInterval(t,originalItem(t,ctx.calls));
  const stLbl = TRADE_STATUS_WORD[t.status] ?? t.status;
  const mine = !!t.closedBy;
  const candles = ctx.candles[k];
  // Drawn as a box on the chart: an entry, a side, and a fill.
  const boxed = num(t.entry) && t.status !== "planned" && !!dir;
  // A range to enter between: while it waits, its two edges are the entry and nothing is drawn at the middle.
  const range = entryRange(t);
  const levels = useMemo(() => {
    const out: { price: number; title: string; color: string; dashed?: boolean; dotted?: boolean; keep?: boolean; bare?: boolean }[] = [];
    // A price the scan worked out, not one the coach gave, is dashed and says so.
    const at = range && !boxed ? [range.hi, range.lo] : num(t.entry) ? [t.entry] : [];
    // The edges of a range are his own prices, however its middle was come by.
    const guessed = at.length < 2 && isInferred(t, "entry");
    for (const price of at) out.push({ price, title: got ? "coach entry" : guessed ? "entry (inferred)" : "entry", color: coachColor(ctx, t.source), keep: true, dashed: guessed, bare: boxed });
    // A layered entry: every rung, filled ones solid, resting ones dotted. The entry line is their filled average.
    tradeLadders(t).forEach((r) => {
      if (num(t.entry) && Math.abs(r.price - t.entry) <= Math.abs(t.entry) * 1e-6) return;
      out.push({ price: r.price, title: `ladder ${r.n}${r.filled ? " filled" : ""}`, color: coachColor(ctx, t.source), dotted: !r.filled, keep: true });
    });
    laterTargets(t).forEach((p, i) => out.push({ price: p, title: `TP${i + 2}`, color: upColor(), dotted: true, keep: true }));
    // Where the stop started, faint, once it has been moved: the stop and target themselves are the draggable lines.
    if (stopMoved) out.push({ price: s0 as number, title: "initial stop", color: "#787b86", dotted: true });
    // A zone the coach gave for the stop or the target: its far edge drawn beside the price itself.
    const zone = (lo: unknown, hi: unknown, title: string, color: string) => {
      if (num(lo) && num(hi) && hi !== lo) out.push({ price: hi, title: `${title} zone`, color, dotted: true, keep: true });
    };
    zone(t.stop, t.stopHigh, "stop", downColor());
    zone(t.target, t.targetHigh, "target", upColor());
    // The condition the trade waits on, labelled with its side and target ("above → 49,950"). On the entry, it names the entry line.
    // Only while it waits: once filled, the position box says where it went.
    const trig = boxed ? null : triggerLevel(t);
    if (trig) {
      // Named as it is checked: "4h close above", not only the side.
      const rule = triggerOf(t);
      if (rule?.close) trig.title = `${rule.close.closes > 1 ? `${rule.close.closes} ${rule.close.tf} closes` : `${rule.close.tf} close`} ${trig.title}`;
      const onEntry = out.find((x) => x.title.startsWith("entry") && Math.abs(x.price - trig.price) <= Math.abs(trig.price) * 1e-6);
      if (onEntry && !onEntry.bare) onEntry.title = trig.title;
      else out.push(trig);
    }
    // A finished trade has no lines to drag: its stop, target and exit are drawn as they ended.
    if (!open && t.status !== "planned") {
      if (num(t.stop)) out.push({ price: t.stop, title: stopMoved ? "new stop" : "stop", color: downColor(), dashed: true, keep: true, bare: boxed });
      if (num(t.target)) out.push({ price: t.target, title: "target", color: upColor(), dashed: true, keep: true, bare: boxed });
      if (num(t.exit) && t.exit !== t.stop && t.exit !== t.target) out.push({ price: t.exit, title: "exit", color: "#b2b5be", keep: true });
    }
    return out;
    // The prices and the coach are all the lines depend on.
  }, [!!got, boxed, t.ladders, t.filled, t.targets, t.entry, range?.lo, range?.hi, t.stopHigh, t.targetHigh, t.entryImplied, t.note, t.inferred, t.triggerPrice, t.triggerDir, s0, stopMoved, t.source, ctx.sources, open, t.status, t.stop, t.target, t.exit]);
  // The stop over the trade's life and what the coach did along the way, each at its time and price.
  const path = useMemo(() => stopPath(t), [t]);
  const tags = useMemo(() => {
    const out: { at: number; price: number; text: string; color: string }[] = [];
    let tp = 0;
    for (const e of tradeEvents(t)) {
      const at = Math.floor(Date.parse(e.at) / 1000);
      if (e.kind === "stop" && num(e.price)) {
        const atEntry = num(t.entry) && Math.abs(e.price - t.entry) <= Math.abs(t.entry) * 1e-6;
        out.push({ at, price: e.price, text: e.text || (atEntry ? "stop → entry" : `stop → ${fmtCallPrice(e.price, k)}`), color: "rgb(41,98,255)" });
      } else if (e.kind === "tp") {
        tp++;
        const price = num(e.price) ? e.price : null;
        if (price != null) out.push({ at, price, text: e.text || `TP${tp}${num(e.pct) ? ` ${e.pct}%` : ""}`, color: upColor() });
      } else if (e.kind === "close" && num(e.price)) out.push({ at, price: e.price, text: e.text || "closed", color: "#787b86" });
    }
    return out;
  }, [t, k]);
  // A saved execution uses its own prices and times. A missing record has no box.
  const position = useMemo(() => {
    if (got) return { whole: true, ahead:got.ahead, from: Math.floor(got.from / 1000), to: got.to ? Math.floor(got.to/1000) : null, entry: got.entry, stop: got.stop, target: got.target, riskUnit:got.riskUnit };
    if ((focus && automatic) || !num(t.entry) || !dir) return null;
    const { entry, stop, target } = t;
    const first = initialStop(t);
    const riskUnit = focus && first != null ? Math.abs(entry - first) : undefined;
    if (t.status === "planned") return num(stop) || num(target) || range ? {
      from: Math.floor(t0 / 1000), entry, range, stop: stop ?? null, target: target ?? null, ahead: true, riskUnit,
    } : null;
    const ends = [open ? null : Math.floor(t1 / 1000), ex?.stopHit ?? null, ex?.tgtHit ?? null].filter((x): x is number => x != null);
    return {
      from: Math.floor(t0 / 1000),
      // The owner's rule: the box ends where price hit the target or the stop, with the most it could have made fainter behind.
      to: ends.length ? Math.min(...ends) : null,
      entry, range, riskUnit,
      stop: num(stop) ? stop : null,
      target: num(target) ? target : null,
      best: ex && ex.fav > 0 && ex.favAt ? { price: entry + dir * ex.fav, at: ex.favAt } : null,
      stops: path.length > 1 ? path : undefined,
      tags: tags.length ? tags : undefined,
    };
  }, [t, focus, automatic, range?.lo, range?.hi, dir, t0, t1, open, ex?.stopHit, ex?.tgtHit, ex?.fav, ex?.favAt, path, tags, got]);
  const stopInferred = isInferred(t, "stop") && !num(own.stop);
  const targetInferred = isInferred(t, "target") && !num(own.target);
  const edit = useMemo(
    () =>
      open || t.status === "planned"
        ? {
            lines: [
              { id: "stop", price: num(t.stop) ? t.stop : null, color: downColor(), title: compact ? "coach stop" : stopInferred ? "stop (inferred)" : stopMoved ? "new stop" : "stop", place: compact ? "Place coach stop" : "Place stop", removable: num(own.stop), dashed: stopInferred, bare: boxed },
              { id: "target", price: num(t.target) ? t.target : null, color: upColor(), title: compact ? "coach target" : targetInferred ? "target (inferred)" : "target", place: compact ? "Place coach target" : "Place target", removable: num(own.target), dashed: targetInferred, bare: boxed },
            ],
            onSet: setOwn,
          }
        : undefined,
    // The lines change only with the prices; the save goes through the latest trade.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [compact, boxed, open, t.status, t.stop, t.target, own.stop, own.target, t.id, stopInferred, targetInferred, JSON.stringify(t.own ?? null), stopMoved],
  );
  // Daily items blend several posts. In V5 only drawings stored on this trade
  // belong on its chart, even when the daily item has the same post ID.
  const drawn = !focus && found?.call.date === t.date ? found?.item.drawings : undefined;
  const drawings = useMemo(() => toChartDrawings([...parseDrawings(t.drawings), ...parseDrawings(drawn)], coachColor(ctx, t.source), upColor(), downColor()), [t.drawings, drawn, t.source, ctx.sources]);
  const plan = Array.isArray(found?.item.plan) ? found.item.plan.map(v=>cleanCommentary(String(v))) : [];
  const callLink = safeLink(found?.call.link);
  const callLevels = (found?.item.levels ?? []).filter((l) => typeof l.price === "number").length;
  // The call's levels on this symbol and the trade itself, ready to paste into the TradingView indicator.
  const tvLevels = focus ? [] : (found?.item.levels ?? []).map((l) => ({ ...l, src: t.source, lvStale: false, lvDate: found?.call.date ?? "" }));
  // With the Terminal, its chart: one chart everywhere. The sheet's own stays for an account without it, or a market no feed has.
  const terminal = useQuery<{ terminal?: boolean }>({ queryKey: ["/api/session"] }).data?.terminal === true;
  const lead = tradeLead(t);
  // Sheet corrections stay separate from the linked venue's own controls.
  const actions = (
    <>
            <span className="flex overflow-hidden rounded-md border border-border text-[11px]" role="group" aria-label="Kind of position" title={own.horizon ? "Set by you. Click it again to let the coach's words decide." : "Read from the coach's words. Click to set it yourself."}>
              {HORIZONS.map((h) => (
                <button key={h} type="button" aria-pressed={tradeHorizon(t) === h} onClick={() => saveCallDoc("trades", t.id, horizonPatch(t, own.horizon === h ? null : h), true).catch(() => setSaveErr("Couldn't save that. Try again."))} className={`px-2 py-1 ${tradeHorizon(t) === h ? "bg-secondary font-semibold text-foreground" : "text-muted-foreground hover:text-foreground"}`} data-testid={`button-horizon-${h}`}>
                  {HORIZON_WORD[h].replace(/s$/, "")}
                </button>
              ))}
            </span>
            {t.status === "planned" && (
              <button type="button" className={miniButton} onClick={() => saveCallDoc("trades", t.id, fillPatch(t, new Date().toISOString()), true).catch(() => setSaveErr("Couldn't save that. Try again."))} data-testid="button-trade-fill" title="The limit filled: track it as a running trade from now">
                Mark as filled
              </button>
            )}
            {own.filledAt && (
              <button type="button" className={miniButton} onClick={() => saveCallDoc("trades", t.id, fillPatch(t, null), true).catch(() => setSaveErr("Couldn't save that. Try again."))} data-testid="button-trade-unfill" title={`You marked it filled ${when(Date.parse(own.filledAt))}`}>
                Filled by you · undo
              </button>
            )}
            {!open && t.status !== "planned" && (
              <button type="button" className={miniButton} onClick={() => saveCallDoc("trades", t.id, runningPatch(t, new Date().toISOString()), true).catch(() => setSaveErr("Couldn't save that. Try again."))} data-testid="button-trade-running" title="You are still in it: track it as a running trade again">
                Still running
              </button>
            )}
            {typeof t.keptOpen === "string" && (
              <button type="button" className={miniButton} onClick={() => saveCallDoc("trades", t.id, runningPatch(t, null), true).catch(() => setSaveErr("Couldn't save that. Try again."))} data-testid="button-trade-running-undo" title={`The sheet has it as ${TRADE_STATUS_WORD[t.keptOpen] ?? t.keptOpen}`}>
                Kept running by you · undo
              </button>
            )}
            {open && (
              <button type="button" className={miniButton} aria-pressed={picking} onClick={() => setPicking(!picking)} data-testid="button-add-partial">
                {picking ? "Cancel partial" : "Add partial"}
              </button>
            )}
            <CloseControl t={t} />
            {(open || t.status === "planned") && <HideControl ctx={ctx} t={t} />}
    </>
  );

  // Only live SL/TP lines can open a venue preview. Call-sheet corrections
  // are available separately, and never on top of a linked position.
  const reading = tradeReading(t);
  const layers = focus && sheetControls && edit && <button type="button" className={miniButton} aria-pressed={editing} onClick={()=>setEditing(!editing)}>Edit sheet</button>;
  // A deep link has no parent row. Keep its market visible when switching to Pilot or Propr,
  // but never put the coach's status or confidence beside the result of a linked record.
  const identity = (!bare || onBack) && !(focus && inline) && (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:gap-x-3">
      {onBack && (
        <button type="button" onClick={onBack} aria-label="Back" title="Back"
          className="inline-flex min-h-9 min-w-9 items-center justify-center gap-1 rounded text-xs text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
          <ArrowLeft size={16} /><span className="max-sm:hidden">Back</span>
        </button>
      )}
      <h2 className="min-w-0 font-display text-2xl font-semibold leading-tight [overflow-wrap:anywhere]">{k || "Trade"}</h2>
      <SideWord side={t.side} />
      {!bare && <ResBadge status={t.status} />}
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 sm:gap-x-3">
        {!bare && <ConfMark c={callConfidence(t)} />}
        <CoachTag ctx={ctx} id={t.source} className="min-w-0 text-sm [overflow-wrap:anywhere]" />
        <span className="font-mono text-xs text-muted-foreground">{fmtCallDate(t.date)}</span>
      </span>
    </div>
  );
  const condition = reading.unread ? "Condition unclear" : reading.conditional ? "Conditional" : null;
  const triggerText = record === "Coach" && reading.conditional ? cleanCommentary(reading.trigger || reading.check) : "";
  const headline = lead.given ? cleanCommentary(lead.text) : "";
  const showHeadline = headline && headline !== triggerText;
  const records = focus && <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
    {identity}
    <div role="group" aria-label="Trade record" className="inline-flex max-w-full flex-wrap rounded-lg border bg-secondary/30 p-0.5">
      {(["Coach","Pilot","Propr","Mine"] as const).filter(name=>!isPublic || name===home || name==="Coach").map(name=>
        <button key={name} type="button" aria-pressed={record===name}
          className="rounded-md px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground aria-pressed:bg-secondary aria-pressed:font-medium aria-pressed:text-foreground max-sm:min-h-9"
          onClick={()=>{setEditing(false);setPicking(false);setSelected(name);}}>{name}
          {/* Under a row of that record, the row has said it. */}
          {name!==home && linkOf(name) && <span className="block text-[11px] font-normal text-muted-foreground" data-testid={`text-link-${name.toLowerCase()}`}>{LINK_WORD[linkOf(name)!.state]}</span>}</button>)}
    </div>
    <div className={`min-w-0 flex-1 text-xs [overflow-wrap:anywhere] ${automatic || personal || condition || reading.label ? "basis-52" : "basis-28"}`} aria-live="polite">
      {automatic ? <>
        <b>{record==="Pilot" ? "Paper" : venue && !lookup ? "Live" : "Propr record"}</b>
        {lookup ? isPublic ? " · Private" : audit.isError ? " · Record unavailable" : audit.isFetching ? " · Loading…" : !outcome ? " · No linked record" :
          " · "+outcome.status+" · "+outcome.detail+(outcome.resultR == null ? "" : " · "+fmtR(outcome.resultR))
          : got?.ahead ? " · Waiting" : got?.to ? " · Closed" : got ? " · Open" : " · Unfilled"}
        {record === "Pilot" && links.pilot?.state === "waiting" && linkWhy("pilot", links.pilot, sheet) && " · "+linkWhy("pilot", links.pilot, sheet)}
        {record === home ? !isPublic && <> · <a className="whitespace-nowrap text-primary hover:underline" href={`#/calls/traders/${encodeURIComponent(`trade:${t.id}`)}`} data-testid="link-call">The call →</a></>
          : hasRow(venueOf, links[venueOf]) && <> · <a className="whitespace-nowrap text-primary hover:underline" href={recordHref(venueOf, t.id)} data-testid={`link-${venueOf}`}>Open in {record} →</a></>}
      </> : personal ? <>
        {p?.R != null && <><b className={tone(p.R)}>{fmtR(p.R)}</b> · </>}My sheet edits and drawings
        {!!ours && !isPublic && <> · <button type="button" className="text-primary hover:underline" onClick={() => go("traders", `trade:${t.id}`)}>Correct on the call's page</button></>}
      </> : <div className="flex flex-wrap gap-x-2 gap-y-1 empty:hidden">
        {condition ? <b>{condition}</b> : inline && <b>{t.status === "planned" ? "Waiting" : stLbl}</b>}
        {reading.label && <span>{reading.label}</span>}
        {!t.postId && <span className="text-muted-foreground">Source unverified</span>}
        {(sheet.filledBy === "you" || !!sheet.keptOpen || !!sheet.closedBy) && <span className="text-muted-foreground">Your changes in Mine</span>}
        {triggerText && <span>{triggerText}</span>}
      </div>}
      {!isPublic && !automatic && <div><TradeVenues id={sheet.id}/>{sheetControls && <LinkJournal key={sheet.id} trade={sheet}/>}</div>}
    </div>
  </div>;
  const chartEdit = !focus ? edit : sheetControls && editing ? edit : undefined;
  const chartLevels = !focus ? levels : automatic && !got ? [] : [
    ...(got ? [
      ...(got.exit == null ? [] : [{price:got.exit,title:"Exit",color:"#94a3b8",keep:true}]),
      {price:got.entry,title:got.ahead ? "Order" : "Entry",color:"#94a3b8",keep:true},
      ...(got.stop == null ? [] : [{price:got.stop,title:"SL",color:downColor(),keep:true}]),
      ...(got.target == null ? [] : [{price:got.target,title:"TP",color:upColor(),keep:true}]),
    ] : []),
    ...(coach && range && !boxed ? [range.lo, range.hi].map(price => ({
      price, title:"Entry zone", keep:true, color:coachColor(ctx,t.source),
    })) : []),
    ...(coach ? levels.filter(l => !["entry","entry (inferred)","coach entry","stop","new stop","target","exit"].includes(l.title)
      && (personal || l.title !== "initial stop")) : []),
    ...(coach ? (["entry","stop","target"] as const).flatMap(key => {
      const price = t[key];
      if (!num(price) || (key === "entry" && range && !boxed) || (key !== "entry" && chartEdit)) return [];
      const corrected = num(ownOf(t)[key]);
      const inferred = isInferred(t,key) && !corrected;
      return [{price,title:(corrected ? "My " : "")+key+(inferred ? " (inferred)" : ""),keep:true,dashed:inferred,
        color:key==="entry" ? coachColor(ctx,t.source) : key==="stop" ? downColor() : upColor()}];
    }) : []),
    ...(coach && (personal || !t.closedBy) ? levels.filter(l=>l.title==="exit") : []),
  ];
  const chartMarks = !focus ? marks : got
    ? got.ahead ? [] : [{time:Math.floor(got.from/1000),color:"#94a3b8",text:"",from:dir>0 ? "below" as const : "above" as const},
      ...(got.to ? [{time:Math.floor(got.to/1000),color:"#94a3b8",text:"Exit"}] : [])]
    : automatic ? [] : personal ? marks.map(m=>({...m,text:""})) : [
      ...(posted ? [posted] : []),
      ...(closedSec && !tags.some(tag=>tag.at===closedSec) ? [{time:closedSec,color:"#94a3b8",text:t.closedBy ? "Sheet close" : "Closed"}] : []),
    ];
  const copy = k && (!focus || !automatic) && <CopyForTv ctx={ctx} symbol={k} levels={tvLevels} trades={[!focus || personal ? t : original]} title={coachName(ctx, t.source)} />;
  const chartTools = <>
    {layers}
    {!onBack && copy}
    {bare && !compact && actions}
  </>;
  const sheetChart = k ? (
    <CallChart
      key={t.id+record} chartTimeframe={chartTimeframe}
      symbol={k}
      candles={candles}
      levels={chartLevels}
      marks={chartMarks}
      height={560}
      from={Math.floor((got?.from ?? t0) / 1000)}
      testId="chart-coach-trade"
      edit={chartEdit}
      pick={{ active: picking, onPick: (time, price) => (setPicking(false), setDraft({ at: new Date(time * 1000).toISOString(), price, pct: draft?.pct ?? "" })) }}
      position={position}
      drawings={!focus || coach ? drawings : undefined}
      extra={chartTools}
    />
  ) : null;

  const navigation = !bare && (
    <nav aria-label="Related calls" className={`flex min-h-9 flex-wrap items-center gap-1.5 [&>button]:min-h-8 max-sm:[&>button]:min-h-9 ${!focus && !inline ? "pr-11" : ""}`}>
      <button type="button" className={miniButton} onClick={() => go("traders", t.source)} data-testid="button-trade-back">
        ← {coachName(ctx, t.source)}'s record
      </button>
      {k && (
        <button type="button" className={miniButton} onClick={() => go("symbols", k)}>
          Open {k} (all calls)
        </button>
      )}
      {onBack && copy}
    </nav>
  );
  const chart = k && (
    <Suspense fallback={<div role="status" className="grid h-[420px] place-items-center rounded-md bg-muted/30 text-sm text-muted-foreground">Loading chart…</div>}>
      {terminal ? (
        <TradeTerminalChart focus={focus} personal={!focus || personal} management={got?.management}
          key={t.id+record} chartTimeframe={chartTimeframe}
          symbol={k}
          levels={chartLevels}
          marks={chartMarks}
          height={bare ? 460 : 560}
          from={Math.floor((got?.from ?? t0) / 1000)}
          testId="chart-coach-trade"
          edit={chartEdit}
          pick={{ active: picking, onPick: (time, price) => (setPicking(false), setDraft({ at: new Date(time * 1000).toISOString(), price, pct: draft?.pct ?? "" })) }}
          position={position}
          drawings={!focus || coach ? drawings : undefined}
          extra={chartTools}
          fallback={sheetChart}
        />
      ) : (
        sheetChart
      )}
    </Suspense>
  );
  return (
    <div className="min-w-0 space-y-3 break-words" data-testid={`view-coach-trade-${t.id}`}>
      {!focus && navigation}
      <Card className={bare || focus ? "space-y-2 border-0 bg-transparent p-0 shadow-none" : "space-y-3 border-x-0 border-b-0 rounded-none bg-transparent pt-2 sm:pt-3"}>
        {focus ? records : identity}
        {focus && !automatic && (showHeadline || lead.invalidation) && <div className="text-sm [overflow-wrap:anywhere]">
          {showHeadline && headline}
          {lead.invalidation && <span className="block text-xs text-muted-foreground">Invalid if {cleanCommentary(lead.invalidation)}</span>}
        </div>}
        {!focus && !bare && <TradeLeadCard t={t} />}
        {chart}
        {!focus && !bare && (
          <div className="flex flex-wrap items-center gap-2 max-sm:[&_button]:min-h-9">{actions}</div>
        )}
        {focus && record === "Coach" && !ours && navigation}
        {focus && chartEdit && <span className="text-xs text-muted-foreground">Dragging saves a Call Sheet correction. Followed calls can affect automation.</span>}
        {record === home && belowChart}
        <TakeNow t={sheet} />
        {focus && record === "Coach" ? <SetupReading t={t} mark={p?.px} touches={ex} /> : <AuditButton id={t.id} instrument={k} />}
        {focus && sheetControls && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            {navigation}
            <div className="flex flex-wrap items-center gap-1.5">{actions}</div>
          </div>
        )}
        {bare && !focus && (lead.given || lead.invalidation || note) && (
          <div className="flex flex-col gap-0.5 border-l-2 pl-3" style={{ borderColor: coachColor(ctx, t.source) }} data-testid="text-trade-context">
            {lead.given && <p className="text-sm font-medium leading-snug">{lead.text}</p>}
            {lead.invalidation && <p className="text-xs text-muted-foreground">Off if {lead.invalidation}</p>}
            {note && (!lead.given || note.trim() !== lead.text.trim()) && (
              <div className="text-xs text-muted-foreground">
                <NoteFold text={note} max={220} />
              </div>
            )}
          </div>
        )}
        {/* Three numbers: where it stands and how far it went each way. The prices are on the chart. */}
        {!focus && !bare && t.status !== "planned" && (
          <div className="grid grid-cols-3 items-start gap-2 border-y border-border/70 py-3" data-testid="trade-strip">
            <Stat
              big={blend && partials.length ? (blend.total != null ? fmtR(blend.total) : "–") : open ? (p?.R != null ? fmtR(p.R) : p ? `${p.d >= 0 ? "+" : "−"}${fmtCallDist(Math.abs(p.d), k)}` : "–") : rText(t.r)}
              cls={blend && partials.length ? tone(blend.total ?? 0) : open ? tone(p?.R ?? p?.d ?? 0) : num(t.r) ? tone(t.r) : ""}
              what={partials.length ? "whole trade" : open ? (p && p.R == null ? "price change" : "R now") : "result"}
              sub={partials.length && blend ? `${fmtR(blend.banked)} banked · ${blend.openPct}% open` : !open && t.status !== "planned" ? `${stLbl}${mine ? " · by you" : ""}` : undefined}
              big2
            />
            <Stat
              big={ex ? (ex.adv > 0 ? (risk ? `−${(ex.adv / risk).toFixed(2)}R` : `−${fmtCallDist(ex.adv, k)}`) : "0R") : "–"}
              cls={ex && ex.adv > 0 ? "text-loss" : ""}
              what="worst"
              sub={ex?.advAt && ex.adv > 0 ? when(ex.advAt * 1000) : undefined}
              big2
            />
            <Stat
              big={ex ? (ex.fav > 0 ? (risk ? `+${(ex.fav / risk).toFixed(2)}R` : `+${fmtCallDist(ex.fav, k)}`) : "0R") : "–"}
              cls={ex && ex.fav > 0 ? "text-gain" : ""}
              what="best"
              sub={ex?.favAt && ex.fav > 0 ? when(ex.favAt * 1000) : undefined}
              big2
            />
          </div>
        )}
        {focus ? null : ex?.stopHit ? (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
            Price traded through the stop at {when(ex.stopHit * 1000)}. Results come from what the trader reports, so this stays {stLbl} until you mark it.
          </p>
        ) : ex?.tgtHit ? (
          <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs">
            Price reached the target at {when(ex.tgtHit * 1000)}. This stays {stLbl} until the trader reports it or you mark it.
          </p>
        ) : null}
        {note && !bare && note !== cleanCommentary(lead.text) && (
          <div className="border-l-2 border-border pl-3" data-testid="text-trade-note">
            <span className={`${LABEL_SM} mr-1`}>Context</span>
            <NoteFold text={note} max={160} />
          </div>
        )}
        {saveErr && <p role="alert" className="text-xs text-loss">{saveErr}</p>}
        {(!focus || sheetControls) && own.reviewedAt && (
          <p className="text-[11px] text-muted-foreground" data-testid="text-trade-reviewed">
            Reviewed {when(Date.parse(own.reviewedAt))} · {own.decision === "discard" ? "let go: off the running trades, kept in the record" : "kept: tracked"}
          </p>
        )}
        {!focus && history.length > 1 && (
          <p className="text-xs text-muted-foreground" data-testid="text-stop-history">
            Stop:{" "}
            {history.map((h, i) => (
              <span key={i}>
                {i ? " → " : ""}
                <b className="font-medium text-foreground tabular-nums">{P(h.price)}</b> <span className="text-[11px]">({h.by === "coach" ? "coach" : when(Date.parse(h.at))})</span>
              </span>
            ))}
          </p>
        )}
        {(!focus || sheetControls) && (partials.length > 0 || ideas.length > 0 || picking || draft) && (
          <div className="flex flex-col gap-2 rounded-md border border-border/70 p-3" data-testid="trade-partials">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold">Partial profits</span>
              {blend && partials.length > 0 && (
                <span className="text-xs text-muted-foreground">
                  {blend.takenPct}% taken, <b className={tone(blend.banked)}>{fmtR(blend.banked)}</b> banked · {blend.openPct}% still on
                </span>
              )}
              {picking && <span className="ml-auto text-xs text-muted-foreground">Click the chart where it was taken</span>}
            </div>
            {!risk && <p className="text-[11px] text-muted-foreground">Set a stop to count partials in R.</p>}
            {partials.map((x, i) => (
              <div key={`${x.at}-${i}`} className="flex flex-wrap items-center gap-x-3 text-xs">
                <span className="font-medium">{x.label || `TP${i + 1}`}</span>
                <span className="text-muted-foreground">{when(Date.parse(x.at))}</span>
                <span className="tabular-nums">{P(x.price)}</span>
                <span className="tabular-nums">{x.pct}%</span>
                {rAt(t, x.price) != null && <b className={`tabular-nums ${tone(rAt(t, x.price) as number)}`}>{fmtR(rAt(t, x.price) as number)}</b>}
                <button type="button" className="text-[11px] text-muted-foreground hover:text-foreground" onClick={() => savePartials(partials.filter((_, k2) => k2 !== i))} title="Remove this partial">
                  ×
                </button>
              </div>
            ))}
            {ideas.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">From the note</span>
                {ideas.map((x) => (
                  <div key={x.at} className="flex flex-wrap items-center gap-x-3 text-xs">
                    <span className="font-medium">{x.label}</span>
                    <span className="text-muted-foreground">{when(Date.parse(x.at))}</span>
                    <span className="tabular-nums">{P(x.price)}</span>
                    {rAt(t, x.price) != null && <span className={`tabular-nums ${tone(rAt(t, x.price) as number)}`}>{fmtR(rAt(t, x.price) as number)}</span>}
                    <button type="button" className={miniButton} onClick={() => setDraft({ at: x.at, price: x.price, pct: "", label: x.label })} data-testid={`button-partial-idea-${x.at}`}>
                      Add with %
                    </button>
                    <span className="basis-full truncate text-[11px] text-muted-foreground" title={x.quote}>
                      “{x.quote}”
                    </span>
                  </div>
                ))}
              </div>
            )}
            {draft && (
              <div className="flex flex-wrap items-end gap-2 border-t border-border/60 pt-2 text-xs" data-testid="partial-draft">
                <span className="self-center">
                  {draft.label ?? "Partial"} at <b className="tabular-nums">{P(draft.price)}</b> · {when(Date.parse(draft.at))}
                </span>
                <label className="flex flex-col gap-0.5 text-[11px] text-muted-foreground">
                  % taken off
                  <input autoFocus inputMode="decimal" value={draft.pct} onChange={(e) => setDraft({ ...draft, pct: e.target.value })} placeholder="e.g. 25" className="w-20 rounded-md border border-border bg-background px-2 py-1 text-sm tabular-nums" data-testid="input-partial-pct" />
                </label>
                <button
                  type="button"
                  disabled={!(Number(draft.pct) > 0 && Number(draft.pct) <= 100)}
                  onClick={() => {
                    savePartials([...partials, { at: draft.at, price: draft.price, pct: Number(draft.pct), ...(draft.label ? { label: draft.label } : {}) }]);
                    setDraft(null);
                  }}
                  className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
                  data-testid="button-partial-save"
                >
                  Save
                </button>
                <button type="button" className={miniButton} onClick={() => setDraft(null)}>
                  Cancel
                </button>
              </div>
            )}
          </div>
        )}
      </Card>
      {found && !focus && (
        <Card className="space-y-2 p-4" data-testid="card-trade-call">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold">The call</h2>
            <span className="text-xs text-muted-foreground">
              {fmtCallDate(found.call.date)}
              {callLink && (
                <>
                  {" · "}
                  <a href={callLink} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-primary hover:underline">
                    source
                    <ArrowUpRight className="h-3 w-3" />
                  </a>
                </>
              )}
            </span>
          </div>
          {found.call.headline && <p className="text-sm font-medium leading-relaxed">{found.call.headline}</p>}
          <BiasBadge bias={found.item.bias} />
          <Plan context={found.item.context} plan={plan} lead={found.item.lead} />
          {callLevels > 0 && (
            <button type="button" onClick={() => go("symbols", k)} className="text-xs font-medium text-primary hover:underline">
              {callLevels} {callLevels === 1 ? "level" : "levels"} from this call on the {k} chart →
            </button>
          )}
        </Card>
      )}
      {focus && found && !automatic && <details className="border-t pt-2 text-sm" data-testid="card-trade-call">
        <summary className="cursor-pointer text-xs text-muted-foreground">Related commentary · {fmtCallDate(found.call.date)} · Same market</summary>
        <div className="mt-2 space-y-2">
          <BiasBadge bias={found.item.bias} />
          <Plan context={cleanCommentary(found.item.context ?? "")} plan={plan} lead={typeof found.item.lead==="string" ? cleanCommentary(found.item.lead) : undefined} />
          <button type="button" onClick={()=>go("symbols",k)} className="text-xs text-primary">All {k} calls →</button>
        </div>
      </details>}
      {focus && sheetControls && <details className="border-t pt-2">
        <summary className="cursor-pointer py-1 text-xs text-muted-foreground">Review and correct the Call Sheet</summary>
        <ReviewForm key={JSON.stringify(ownOf(t))} t={t} />
        {t.status !== "planned" && <ResultForm t={t} risk={risk} />}
      </details>}
      {!focus && <ReviewForm key={JSON.stringify(ownOf(t))} t={t} />}
      {!focus && !bare && <ResultForm t={t} risk={risk} />}
    </div>
  );
}

/* --------------------------------- section ------------------------------- */

/** Who is making money and whose levels work; one coach's record; one trade. */
export default function TradersSection({ sheet, arg, go }: SectionProps) {
  const ctx = sheet.ctx;
  // Every level's outcome, read from the candles: only the record pages need it, not an open trade.
  // A trade that is no longer on the sheet falls through to the record below, which needs the scores.
  const focus = useLayout().version === "v5";
  const shown = arg?.startsWith("trade:") ? ctx.trades.find((x) => x.id === arg.slice(6)) : undefined;
  const onTrade = !!shown;
  const closeTrade = () => (hashMoves > 0 ? window.history.back() : go("desk"));
  // Scored again when what the scores are read from changes, not for the clock or a trade.
  const { calls, candles, hidden, tiers } = ctx;
  const rows0 = useMemo(() => (onTrade ? [] : scoredLevels({ calls, candles, hidden, tiers })), [calls, candles, hidden, tiers, onTrade]);
  const fresh = useMemo(() => newTradeIds(sheet.data?.meta.feed as CallFeed | undefined, new Set<string>(sheet.data?.meta.dismissed?.keys ?? [])), [sheet.data]);

  if (shown && focus)
    return <TradeDetail key={shown.id} ctx={ctx} t={shown} go={go} onBack={closeTrade} />;
  if (shown)
    return (
      <LegacyTradeSheet onClose={closeTrade} key={shown.id}>
        <TradeDetail ctx={ctx} t={shown} go={go} />
      </LegacyTradeSheet>
    );

  const tr0 = ctx.trades.filter((t) => !isHidden(ctx, t.source));
  if (!rows0.length && !tr0.length)
    return (
      <div className="py-16 text-center">
        <h2 className="text-base font-medium">No record yet</h2>
        <p className="mt-1 text-sm text-muted-foreground">Trades and levels are scored here once the coaches have posted some.</p>
      </div>
    );
  const who = coachIds(ctx).filter((id) => rows0.some((r) => r.src === id) || tr0.some((t) => t.source === id));
  const perfs = who.map((id) => coachPerf(id, rows0, tr0));
  const chosen = arg && who.includes(arg) ? perfs.find((p) => p.id === arg) : null;
  if (chosen) return <CoachRecord ctx={ctx} p={chosen} who={who} fresh={fresh} go={go} />;

  return (
    <div className="space-y-4">
      <ReviewQueue ctx={ctx} onOpen={(id) => go("traders", `trade:${id}`)}
        inlineChart={focus ? t => <TradeUnfold ctx={ctx} t={t} go={go} /> : undefined} />
      <p className="text-xs text-muted-foreground">Who is making money and whose levels work. Open a trader for the detail.</p>
      {arg?.startsWith("trade:") && <p className="text-xs text-loss">That trade is no longer on the sheet.</p>}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {rankCoaches(perfs).map((p) => (
          <TraderCard key={p.id} ctx={ctx} p={p} onOpen={() => go("traders", p.id)} />
        ))}
      </div>
      <How />
    </div>
  );
}
