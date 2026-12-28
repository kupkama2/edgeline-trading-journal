import { useState, type HTMLAttributes, type ReactNode } from "react";
import { Link } from "wouter";
import { biasColor } from "@/lib/chart-theme";
import { fmtR } from "@shared/metrics";
import { biasText, coachName, coachShort, fmtCallDist, fmtCallPrice, lastPrice, levelMid, levelOutcome, outcomeText, type BoardLevel, type CallCtx, type CoachTrade } from "@shared/call-sheet-view";
import { CHART_BOX_COLOR, LEVEL_KIND_COLOR } from "@shared/terminal-levels";
import { levelFades, levelLean, levelSort, nearestRungs, shortLabel, type LevelSort } from "@shared/call-sheet-desk";
import { livePnl, tradeLead } from "@shared/call-sheet-trades";
import { TV_SOFT_LIMIT, tvPaste } from "@shared/call-sheet-tv";
import { readCall } from "@shared/call-sheet-read";
import { coachColor } from "@/lib/call-sheet";
import { copyText } from "@/lib/copy-text";
import { useLayout } from "@/lib/layout";
import { CallLinks } from "./call-links";
import { keptDateFormat } from "@shared/kept-format";
import type { ChartLevel, ChartMark } from "./call-chart";

/* Small pieces the desk, the symbols and the page's own strips all draw. */

// One formatter each, kept: a list of calls writes hundreds of these, and again on every price tick.
const dayText = keptDateFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const whenText = keptDateFormat("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });
const weekdayText = keptDateFormat("en-GB", { weekday: "short" });
export const fmtDay = (d: string): string => dayText(new Date(`${d}T12:00:00`));
export const fmtWhen = (ms: number): string => whenText(new Date(ms));
/** "Mon", of a day given as 2026-12-07. */
export const fmtWeekday = (d: string): string => weekdayText(new Date(`${d}T12:00:00`));
export const ago = (ms: number, now = Date.now()): string => {
  const m = Math.max(0, Math.round((now - ms) / 6e4));
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

// Dark navy tiles, as the owner's TradingView background.
export const CARD = "rounded-lg border border-[#2a2e39] bg-[#131722] p-3 sm:p-4";
export const MINI = "rounded border border-border px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-secondary hover:text-foreground";
export const CHIP = "rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-secondary aria-pressed:border-primary aria-pressed:bg-secondary aria-pressed:text-foreground";
export const LABEL = "text-[11px] font-medium uppercase tracking-wide text-muted-foreground";


/**
 * Copies the levels on this chart (and the coaches' open and waiting trades) in the paste format of the
 * "Edgeline levels" TradingView indicator: paste it into the indicator's text box and it draws them.
 */
export function CopyForTv({ ctx, symbol, levels, trades, title }: { ctx: CallCtx; symbol: string; levels: BoardLevel[]; trades?: CoachTrade[]; title?: string }) {
  const [said, setSaid] = useState<string | null>(null);
  const p = tvPaste({ symbol, levels, trades, title, tagOf: (s) => coachShort(ctx, s) });
  if (!p.levels && !p.trades) return null;
  const copy = () =>
    copyText(p.text).then((ok) => {
      setSaid(!ok ? "Copy failed" : p.text.length > TV_SOFT_LIMIT ? `Copied ${p.levels} · long, pick one coach` : `Copied ${p.levels + p.trades}`);
      window.setTimeout(() => setSaid(null), 2500);
    });
  return (
    <button type="button" className={MINI} onClick={copy} title="Paste into the Edgeline levels indicator on TradingView" data-testid={`button-copy-tv-${symbol}`}>
      {said ?? "Copy for TV"}
    </button>
  );
}

/** The same market on the Terminal's chart, with these levels behind the candles and each one clickable. */
export function TerminalLink({ symbol }: { symbol: string }) {
  return (
    <Link href={`/terminal/${encodeURIComponent(symbol)}`} className={MINI} title={`Open ${symbol} on the Terminal chart, with the coaches' levels`} data-testid={`link-terminal-${symbol}`}>
      Terminal →
    </Link>
  );
}

export function CoachTag({ ctx, id, short }: { ctx: CallCtx; id: string; short?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium">
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: coachColor(ctx, id) }} />
      {short ? coachShort(ctx, id) : coachName(ctx, id)}
    </span>
  );
}

const BIAS: Record<string, string> = { bearish: "text-bear", bullish: "text-bull", "two-sided": "text-two", mixed: "text-two", none: "text-muted-foreground" };
export const biasTone = (b?: string): string => BIAS[b ?? "none"] ?? BIAS.none;
export function BiasBadge({ bias }: { bias?: string }) {
  return <span className={`text-xs font-semibold ${biasTone(bias)}`}>{biasText(bias)}</span>;
}

const STATUS: Record<string, [string, string]> = {
  win: ["Win", "bg-gain/15 text-gain"],
  loss: ["Loss", "bg-loss/15 text-loss"],
  be: ["Breakeven", "bg-secondary text-muted-foreground"],
  open: ["Open", "bg-sky-500/15 text-sky-400"],
  closed: ["Done", "bg-secondary text-muted-foreground"],
  planned: ["Limit", "bg-amber-500/15 text-amber-500"],
};
export function StatusBadge({ status }: { status: string }) {
  const [txt, cls] = STATUS[status] ?? [status, "bg-secondary text-muted-foreground"];
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${cls}`}>{txt}</span>;
}
export function SideBadge({ side }: { side?: string }) {
  if (!side || side === "unknown") return null;
  return <span className={`text-[11px] font-semibold uppercase ${side === "long" ? "text-bull" : side === "short" ? "text-bear" : "text-muted-foreground"}`}>{side}</span>;
}
export const NewBadge = () => <span className="rounded bg-primary px-1 py-0.5 text-[11px] font-bold text-primary-foreground">NEW</span>;

/** A closed trade's result in R, as the coach's record has it. */
export function ResultR({ t }: { t: CoachTrade }) {
  const r = t.r;
  if (typeof r !== "number" || t.status === "open") return null;
  return <b className={`text-xs tabular-nums ${r > 0 ? "text-gain" : r < 0 ? "text-loss" : ""}`}>{fmtR(r, Number.isInteger(r) ? 0 : 2)}</b>;
}

/** An open trade against the latest price, in words and R. No price is named: the trade's chart does that. */
export function LiveLine({ ctx, t }: { ctx: CallCtx; t: CoachTrade }) {
  if (t.status !== "open") return null;
  const p = livePnl(t, ctx.candles);
  if (!p || typeof t.entry !== "number") return null;
  // With no stop there is no R: the move from entry, in percent.
  return <b className={`text-[11px] tabular-nums ${p.d > 0 ? "text-gain" : p.d < 0 ? "text-loss" : "text-muted-foreground"}`}>{p.R != null ? fmtR(p.R) : `${p.d >= 0 ? "+" : "−"}${((Math.abs(p.d) / t.entry) * 100).toFixed(1)}%`}</b>;
}

export { CloseControl } from "./record-bits";

/** A long note, a line of it until opened. */
export function NoteFold({ text, max = 110 }: { text?: unknown; max?: number }) {
  const s = String(text ?? "");
  if (!s) return null;
  if (s.length <= max) return <p className="text-xs text-muted-foreground">{s}</p>;
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">{s.slice(0, max)}…</summary>
      <p className="mt-1 whitespace-pre-wrap">{s}</p>
    </details>
  );
}

/* ------------------------------ a trade's one line ------------------------ */

/** A trade's one line in a list: its conclusion ("Waiting for a sweep of 47.2k to go long", "Long BTC above 48,300 → 49,950"). */
export function LeadLine({ t, className = "" }: { t: CoachTrade; className?: string }) {
  const text = tradeLead(t).text;
  return (
    <span className={`min-w-0 truncate text-xs text-foreground/90 ${className}`} title={text} data-testid={`text-trade-lead-${t.id}`}>
      {text}
    </span>
  );
}

/**
 * A trade read top down, first thing on its page: the one conditional line in large type, then the stop (and what
 * else ends the idea), the target and the reward to risk. The coach's long context comes after the chart, folded.
 */
export function TradeLeadCard({ t }: { t: CoachTrade }) {
  const l = tradeLead(t);
  return (
    <div className="flex flex-col gap-0.5" data-testid="trade-lead">
      <p className={`text-base font-semibold leading-snug ${t.side === "long" ? "text-bull" : t.side === "short" ? "text-bear" : ""}`} data-testid="text-trade-lead">
        {l.text}
      </p>
      {/* The stop, target and R:R are on the chart; only what a price cannot say is written here. */}
      {l.invalidation && <p className="text-xs text-muted-foreground">Off if {l.invalidation}</p>}
    </div>
  );
}

/** The trigger as a line on a trade's chart, labelled with its side and target ("above → 49,950"); null when there is none. */
export function triggerLevel(t: CoachTrade): ChartLevel | null {
  const tr = tradeLead(t).trigger;
  return tr ? { price: tr.price, title: tr.label, color: "#f59e0b", strong: true, keep: true } : null;
}

/* ------------------------------ levels on a chart ------------------------- */

const outColor = (status?: string): string => (status === "held" ? biasColor("bull") : status === "broke" ? biasColor("bear") : "#f59e0b");

/** A coach's levels by kind: the boxes they trade from in the level orange, value-area levels, higher-timeframe levels, and the rest quiet. */
const SORT_COLOR: Record<LevelSort, string> = LEVEL_KIND_COLOR;
/** A box the coach drew on his chart (`chartBox`, two prices): filled magenta as on the owner's TradingView. */
const CHART_BOX = CHART_BOX_COLOR;
const isChartBox = (l: BoardLevel): boolean => l.chartBox === true && typeof l.priceHigh === "number" && l.priceHigh !== l.price;

/**
 * Levels as the chart draws them, and the marks where price touched each.
 * `single` is one coach's levels: orange lines as on the owner's TradingView,
 * the label alone names each, and the held/broke marks are drawn. With
 * several coaches each line takes its coach's colour and short name, and the
 * marks are left out: a dozen arrows on the same candles read as noise.
 */
export function chartLevels(ctx: CallCtx, k: string, levels: (BoardLevel & { hit?: boolean })[], opts: { single?: boolean; callAt?: string | null; callDate?: string | null } = {}): { levels: ChartLevel[]; marks: ChartMark[] } {
  const out: ChartLevel[] = [];
  const marks: ChartMark[] = [];
  const last = lastPrice(ctx.candles, k);
  const fades = levelFades(levels, last);
  // One coach's chart is shaded: his zones filled, and the side he leans to of his nearest "above/below" level each way washed in.
  const lean = new Map<number, "above" | "below">();
  if (opts.single && last != null) {
    const near = (side: "bull-above" | "bear-below") =>
      levels
        .map((l, i) => ({ l, i }))
        .filter(({ l }) => typeof l.price === "number" && !isChartBox(l) && levelLean(l) === side)
        .sort((a, b) => Math.abs((a.l.price as number) - last) - Math.abs((b.l.price as number) - last))[0];
    const up = near("bull-above");
    const dn = near("bear-below");
    if (up) lean.set(up.i, "above");
    if (dn) lean.set(dn.i, "below");
  }
  levels.forEach((l, i) => {
    if (typeof l.price !== "number") return;
    const oc = outcomeText(l, k, ctx.candles);
    const scalp = l.horizon === "scalp";
    const box = !!opts.single && isChartBox(l);
    out.push({
      price: l.price,
      priceHigh: typeof l.priceHigh === "number" ? l.priceHigh : null,
      title: `${opts.single ? "" : `${coachShort(ctx, l.src)} · `}${shortLabel(l.label)}${scalp ? " (scalp)" : ""}`,
      // One coach: the colour says what kind of level it is. Several: whose it is.
      color: box ? CHART_BOX : opts.single ? SORT_COLOR[levelSort(l)] : coachColor(ctx, l.src),
      // A drawn box stays visible however far it is: it is where he trades from.
      fade: box ? Math.max(fades[i], 0.7) : fades[i],
      fillAlpha: box ? 0.3 : undefined,
      fill: box ? "zone" : lean.get(i) ?? (opts.single && typeof l.priceHigh === "number" && l.priceHigh !== l.price && l.horizon !== "scalp" ? "zone" : undefined),
      dotted: scalp,
      dashed: l.lvStale,
      strong: !!l.hit,
      tip: { who: coachName(ctx, l.src), label: `${l.label || "Level"}${l.confidence === "check" ? " (check)" : ""}`, note: l.note, outcome: oc?.txt, tone: oc?.cls },
    });
    if (!opts.single) return;
    const o = levelOutcome(l, k, l.lvAt, ctx.candles);
    if (o?.touchedAt && (o.status === "held" || o.status === "broke")) marks.push({ time: o.touchedAt, color: outColor(o.status), text: o.status === "held" ? "held" : o.status === "broke" ? "broke" : "touch", from: o.side === "below" ? "above" : "below" });
  });
  // When the call was posted; with only its day known, the day, said as a guess.
  if (opts.callAt && Number.isFinite(Date.parse(opts.callAt))) marks.push({ time: Date.parse(opts.callAt) / 1000, color: "#b2b5be", text: "call" });
  else if (opts.callDate && Number.isFinite(Date.parse(`${opts.callDate}T12:00:00Z`))) marks.push({ time: Date.parse(`${opts.callDate}T12:00:00Z`) / 1000, color: "#b2b5be", text: "call?" });
  return { levels: out, marks };
}

/** Support green, resistance red, a target blue: the colour of the price says which. */
const KIND_TEXT: Record<string, string> = { resistance: "text-bear", support: "text-bull", target: "text-gain", pivot: "" };
const OC_TONE: Record<string, string> = { held: "text-bull", broke: "text-bear", stalled: "text-amber-500", testing: "text-sky-400", "": "text-muted-foreground" };

/**
 * The levels of the chart beside it, as a ladder from the highest down,
 * with where price is now among them. Only ever drawn next to that chart.
 */
export function LevelLadder({ ctx, k, levels, last, tag, all }: { ctx: CallCtx; k: string; levels: (BoardLevel & { cluster?: boolean; hit?: boolean })[]; last: number | null; /** Name the coach and the day on each rung. */ tag?: boolean; /** Show every rung rather than the nearest; left out, the ladder has its own switch. */ all?: boolean; quietOutcome?: boolean }) {
  const focus = useLayout().version === "v5";
  const rows = levels.slice().sort((a, b) => (levelMid(b) as number) - (levelMid(a) as number));
  // The few either side of the price unless asked for all: the far ones are on the chart.
  const [more, setMore] = useState(false);
  const show = nearestRungs(rows, last, all ?? more);
  const out: ReactNode[] = [];
  let done = false;
  const now = () => {
    if (last == null || done) return;
    done = true;
    out.push(
      <div key="now" className="flex items-center gap-2 py-0.5 text-[11px] font-semibold text-[#ff9800]">
        <span className="h-px flex-1 bg-[#ff9800]/50" />
        Price now {fmtCallPrice(last, k)}
        <span className="h-px flex-1 bg-[#ff9800]/50" />
      </div>,
    );
  };
  rows.forEach((l, i) => {
    const m = levelMid(l) as number;
    if (last != null && m <= last) now();
    if (show && !show.has(i)) return;
    const oc = outcomeText(l, k, ctx.candles);
    const d = last != null ? m - last : null;
    out.push(
      <div key={i} className={`grid grid-cols-[minmax(92px,auto)_1fr] gap-x-3 py-1.5 pl-2 ${l.cluster || l.hit ? "bg-secondary/50" : ""}`}>
        <span className="flex flex-col text-sm font-semibold tabular-nums">
          <span className={KIND_TEXT[l.kind ?? "pivot"] ?? ""}>
            {fmtCallPrice(l.price, k)}
            {l.priceHigh ? `–${fmtCallPrice(l.priceHigh, k)}` : ""}
          </span>
          {d != null && last != null && (
            <span className="text-[11px] font-normal text-muted-foreground">
              {d > 0 ? "+" : "−"}
              {fmtCallDist(Math.abs(d), k)} · {((Math.abs(d) / last) * 100).toFixed(2)}%
            </span>
          )}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex flex-wrap items-center justify-between gap-x-2">
            <span className="text-xs font-medium">
              {l.label || "Level"}
              {l.confidence === "check" && (
                <span className="ml-1 rounded bg-amber-500/15 px-1 text-[11px] font-semibold text-amber-500" title="Estimated: read off an unlabelled line or the price axis of the coach's chart, not a number they wrote. Compare with their chart before relying on it.">
                  CHECK
                </span>
              )}
              {l.horizon === "scalp" && (
                <span className="ml-1 rounded bg-secondary px-1 text-[11px] font-semibold text-muted-foreground" title="Scalp area only, not a day or swing level">
                  SCALP
                </span>
              )}
            </span>
            {tag && (
              <span className="inline-flex items-center gap-1.5">
                <CoachTag ctx={ctx} id={l.src} short />
                <span className="text-[11px] text-muted-foreground">{fmtDay(l.lvDate)}</span>
              </span>
            )}
          </span>
          {typeof l.idea === "string" && l.idea && <span className="text-[11px] text-foreground">↳ {l.idea}</span>}
          {l.note && <span className="text-[11px] text-muted-foreground">{l.note}</span>}
          {/* Traded by rule, with no trade of his own: only where it is. */}
          {focus && (["limit", "confirm"] as const).map((s) => <CallLinks key={s} id={`lv:${s}:${l.src}:${k}:${l.lvDate}:${l.price}`} linked quiet />)}
          <span className="flex flex-wrap gap-x-2 text-[11px]">
            {/* Only what price did there: "not reached yet" is what the distance already says. */}
            {oc && oc.cls && <span className={OC_TONE[oc.cls]}>{oc.txt}</span>}
            {!tag && l.lvStale && <span className="text-muted-foreground">Called {fmtDay(l.lvDate)}</span>}
          </span>
        </span>
      </div>,
    );
  });
  now();
  return (
    <div className="flex flex-col divide-y divide-border/50">
      {out}
      {all == null && show && (
        <button type="button" onClick={() => setMore(true)} className="py-1.5 text-left text-xs text-primary hover:underline" data-testid="button-ladder-all">
          All {rows.length} levels
        </button>
      )}
    </div>
  );
}

/** A coach's notes on a symbol: the context, and the plan as a list. */
/**
 * Text with its links as short names: a TradingView chart address becomes "TradingView chart ↗", any other
 * address its site's name, so a raw URL never fills a line.
 */
export function LinkText({ text }: { text: string }) {
  const re = /((?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\/[^\s)]+)/gi;
  const parts = text.split(re);
  return (
    <>
      {parts.map((p, i) => {
        if (i % 2 === 0) return p;
        const url = /^https?:/i.test(p) ? p : `https://${p}`;
        const host = (() => {
          try {
            return new URL(url).hostname.replace(/^www\./, "");
          } catch {
            return "";
          }
        })();
        if (!host) return p;
        const name = /tradingview\.com$/.test(host) ? "TradingView chart" : host;
        return (
          <a key={i} href={url} target="_blank" rel="noreferrer" className="text-primary hover:underline">
            {name} ↗
          </a>
        );
      })}
    </>
  );
}

/** A call's conclusion, the first thing to read: the scan's line, then any "this, then that" sentences from the notes. */
export function WatchLines({ lines, at }: { lines: string[]; /** What ties a line to the chart beside it: its hover, click and highlight. */ at?: (i: number, text: string) => HTMLAttributes<HTMLLIElement> }) {
  if (!lines.length) return null;
  return (
    <ul className="flex flex-col gap-0.5" data-testid="call-watch">
      {lines.map((w, i) => (
        <li key={i} {...at?.(i, w)} className={`text-[13px] font-semibold leading-snug ${at?.(i, w).className ?? ""}`}>
          {w}
        </li>
      ))}
    </ul>
  );
}

/**
 * A coach's notes on a symbol, top down: the thing to watch ("Above 48,300 → 49,950"), which way he leans, the
 * plan, and the context (market read, options, stream notes) folded at the end.
 */
export function Plan({ context, plan, lead, showBias = true, onHoverText }: { context?: unknown; plan?: unknown; lead?: unknown; showBias?: boolean; /** A line under the pointer, for the chart beside it to show what it names; null as it leaves. */ onHoverText?: (text: string | null) => void }) {
  const r = readCall(plan, context, lead);
  const hover = (text: string) => (onHoverText ? { onMouseEnter: () => onHoverText(text), onMouseLeave: () => onHoverText(null), className: "hover:text-[#FF9800]" } : {});
  return (
    <>
      <WatchLines lines={r.watch} at={onHoverText ? (_i, w) => hover(w) : undefined} />
      {showBias && r.bias && <p className="text-xs font-medium leading-snug">{r.bias}</p>}
      {r.plan.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed">
          {r.plan.map((p, i) => (
            <li key={i} {...hover(p)}>
              <LinkText text={p} />
            </li>
          ))}
        </ul>
      )}
      {(r.intro || r.context.length > 0) && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer hover:text-foreground">Context</summary>
          <div className="mt-1 flex flex-col gap-1">
            {r.intro && (
              <p className="whitespace-pre-wrap leading-relaxed">
                <LinkText text={r.intro} />
              </p>
            )}
            {r.context.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 leading-relaxed">
                {r.context.map((p, i) => (
                  <li key={i} {...hover(p)}>
                    <LinkText text={p} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      )}
    </>
  );
}
export function CallLink({ link, format }: { link?: unknown; format?: unknown }) {
  if (typeof link !== "string" || !/^https:\/\//.test(link)) return null;
  return (
    <a href={link} target="_blank" rel="noreferrer" className="text-xs font-medium text-primary hover:underline">
      {format === "video" ? "Watch the call" : "Open the post"} ↗
    </a>
  );
}
