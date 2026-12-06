import { useState, type ReactNode } from "react";
import { LEVEL } from "@/lib/chart-theme";
import { fmtR } from "@shared/metrics";
import { biasText, coachName, coachShort, fmtCallDist, fmtCallPrice, levelMid, levelOutcome, outcomeText, type BoardLevel, type CallCtx, type CoachTrade } from "@shared/call-sheet-view";
import { nearestRungs, shortLabel } from "@shared/call-sheet-desk";
import { livePnl } from "@shared/call-sheet-trades";
import { coachColor, saveCallDoc } from "@/lib/call-sheet";
import type { ChartLevel, ChartMark } from "./call-chart";

/* Small pieces the desk, the symbols and the page's own strips all draw. */

export const fmtDay = (d: string): string => new Date(`${d}T12:00:00`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
export const fmtWhen = (ms: number): string => new Date(ms).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" });
export const ago = (ms: number, now = Date.now()): string => {
  const m = Math.max(0, Math.round((now - ms) / 6e4));
  return m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};

// Dark navy tiles, as the owner's TradingView background.
export const CARD = "rounded-lg border border-[#2a2e39] bg-[#131722] p-3 sm:p-4";
export const MINI = "rounded border border-border px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-secondary hover:text-foreground";
export const CHIP = "rounded-md border border-border px-2.5 py-1 text-xs font-medium hover:bg-secondary aria-pressed:border-primary aria-pressed:bg-secondary aria-pressed:text-foreground";
export const LABEL = "text-[11px] font-medium uppercase tracking-wide text-muted-foreground";

export function CoachTag({ ctx, id, short }: { ctx: CallCtx; id: string; short?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium">
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: coachColor(ctx, id) }} />
      {short ? coachShort(ctx, id) : coachName(ctx, id)}
    </span>
  );
}

const BIAS: Record<string, string> = { bearish: "text-[#9aa0ac]", bullish: "text-[#f5c542]", "two-sided": "text-[#5b8cff]", mixed: "text-[#5b8cff]", none: "text-muted-foreground" };
export const biasTone = (b?: string): string => BIAS[b ?? "none"] ?? BIAS.none;
export function BiasBadge({ bias }: { bias?: string }) {
  return <span className={`text-xs font-semibold ${biasTone(bias)}`}>{biasText(bias)}</span>;
}

const STATUS: Record<string, [string, string]> = {
  win: ["Win", "bg-[#f5c542]/15 text-[#f5c542]"],
  loss: ["Loss", "bg-[#9aa0ac]/15 text-[#9aa0ac]"],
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
  return <span className={`text-[11px] font-semibold uppercase ${side === "long" ? "text-[#f5c542]" : side === "short" ? "text-[#9aa0ac]" : "text-muted-foreground"}`}>{side}</span>;
}
export const NewBadge = () => <span className="rounded bg-primary px-1 py-0.5 text-[11px] font-bold text-primary-foreground">NEW</span>;

/** A closed trade's result in R, as the coach's record has it. */
export function ResultR({ t }: { t: CoachTrade }) {
  const r = t.r;
  if (typeof r !== "number" || t.status === "open") return null;
  return <b className={`text-xs tabular-nums ${r > 0 ? "text-[#f5c542]" : r < 0 ? "text-[#9aa0ac]" : ""}`}>{fmtR(r, Number.isInteger(r) ? 0 : 2)}</b>;
}

/** An open trade against the latest price, in words and R. No price is named: the trade's chart does that. */
export function LiveLine({ ctx, t }: { ctx: CallCtx; t: CoachTrade }) {
  if (t.status !== "open") return null;
  if (typeof t.entry !== "number") return <span className="text-[11px] text-muted-foreground">Entry not posted, so no live reading</span>;
  const p = livePnl(t, ctx.candles);
  if (!p) return <span className="text-[11px] text-muted-foreground">No live price for {t.instrument || "this"} yet</span>;
  return (
    <span className={`text-[11px] ${p.d > 0 ? "text-[#f5c542]" : p.d < 0 ? "text-[#9aa0ac]" : "text-muted-foreground"}`}>
      <b>{p.above ? "Above" : "Below"} entry</b> · {p.d >= 0 ? "in favour" : "against"}
      {p.R != null ? (
        <>
          {" · "}
          <b className="tabular-nums">{fmtR(p.R)}</b>
        </>
      ) : (
        " · no stop given, so no R"
      )}
    </span>
  );
}

/** "Mark as done": the reader closes a coach's trade themselves, when the coach said it is over or it went stale. */
export function CloseControl({ t }: { t: CoachTrade }) {
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (t.status !== "open" || !t.id) return null;
  const close = (status: string) => {
    setPicking(false);
    setError(null);
    saveCallDoc("trades", t.id, { status, closedAt: new Date().toISOString(), closedBy: "owner" }, true).catch(() => setError("Couldn't save that. Try again."));
  };
  if (!picking)
    return (
      <>
        <button type="button" className={MINI} onClick={() => setPicking(true)} data-testid={`button-close-${t.id}`}>
          Mark as done
        </button>
        {error && <span className="text-[11px] text-loss">{error}</span>}
      </>
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      <span className={LABEL}>How did it end?</span>
      {[
        ["win", "Win"],
        ["loss", "Loss"],
        ["be", "Breakeven"],
        ["closed", "Done, result unknown"],
      ].map(([s, l]) => (
        <button key={s} type="button" className={CHIP} onClick={() => close(s)}>
          {l}
        </button>
      ))}
      <button type="button" className={MINI} onClick={() => setPicking(false)}>
        Cancel
      </button>
    </span>
  );
}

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

/* ------------------------------ levels on a chart ------------------------- */

const OUT_COLOR: Record<string, string> = { held: "#f5c542", broke: "#9aa0ac" };

/**
 * Levels as the chart draws them, and the marks where price touched each.
 * `single` is one coach's levels: orange lines as on the owner's TradingView,
 * the label alone names each, and the held/broke marks are drawn. With
 * several coaches each line takes its coach's colour and short name, and the
 * marks are left out: a dozen arrows on the same candles read as noise.
 */
export function chartLevels(ctx: CallCtx, k: string, levels: (BoardLevel & { hit?: boolean })[], opts: { single?: boolean; callAt?: string | null } = {}): { levels: ChartLevel[]; marks: ChartMark[] } {
  const out: ChartLevel[] = [];
  const marks: ChartMark[] = [];
  levels.forEach((l) => {
    if (typeof l.price !== "number") return;
    const oc = outcomeText(l, k, ctx.candles);
    const scalp = l.horizon === "scalp";
    out.push({
      price: l.price,
      priceHigh: typeof l.priceHigh === "number" ? l.priceHigh : null,
      title: `${opts.single ? "" : `${coachShort(ctx, l.src)} · `}${shortLabel(l.label)}${scalp ? " (scalp)" : ""}`,
      color: opts.single ? LEVEL : coachColor(ctx, l.src),
      dotted: scalp,
      dashed: l.lvStale,
      strong: !!l.hit,
      tip: { who: coachName(ctx, l.src), label: `${l.label || "Level"}${l.confidence === "check" ? " (check)" : ""}`, note: l.note, outcome: oc?.txt, tone: oc?.cls },
    });
    if (!opts.single) return;
    const o = levelOutcome(l, k, l.lvAt, ctx.candles);
    if (o?.touchedAt && (o.status === "held" || o.status === "broke")) marks.push({ time: o.touchedAt, color: OUT_COLOR[o.status ?? ""] ?? "#f59e0b", text: o.status === "held" ? "held" : o.status === "broke" ? "broke" : "touch", from: o.side === "below" ? "above" : "below" });
  });
  if (opts.callAt) marks.push({ time: Date.parse(opts.callAt) / 1000, color: "#ab47bc", text: "call" });
  return { levels: out, marks };
}

/** Support green, resistance red, a target blue: the colour of the price says which. */
const KIND_TEXT: Record<string, string> = { resistance: "text-[#9aa0ac]", support: "text-[#f5c542]", target: "text-[#26c6da]", pivot: "text-[#ab47bc]" };
const OC_TONE: Record<string, string> = { held: "text-[#f5c542]", broke: "text-[#9aa0ac]", stalled: "text-amber-500", testing: "text-sky-400", "": "text-muted-foreground" };

/**
 * The levels of the chart beside it, as a ladder from the highest down,
 * with where price is now among them. Only ever drawn next to that chart.
 */
export function LevelLadder({ ctx, k, levels, last, tag, all = true, quietOutcome }: { ctx: CallCtx; k: string; levels: (BoardLevel & { cluster?: boolean; hit?: boolean })[]; last: number | null; /** Name the coach and the day on each rung. */ tag?: boolean; /** Show every rung rather than the nearest. */ all?: boolean; /** Leave out "not reached yet". */ quietOutcome?: boolean }) {
  const rows = levels.slice().sort((a, b) => (levelMid(b) as number) - (levelMid(a) as number));
  const show = nearestRungs(rows, last, all);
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
          <span className="flex flex-wrap gap-x-2 text-[11px]">
            {oc && (!quietOutcome || oc.cls) && <span className={OC_TONE[oc.cls]}>{oc.txt}</span>}
            {!tag && l.lvStale && <span className="text-muted-foreground">Called {fmtDay(l.lvDate)}</span>}
          </span>
        </span>
      </div>,
    );
  });
  now();
  return <div className="flex flex-col divide-y divide-border/50">{out}</div>;
}

/** A coach's notes on a symbol: the context, and the plan as a list. */
export function Plan({ context, plan }: { context?: unknown; plan?: unknown }) {
  const steps = Array.isArray(plan) ? plan.map(String) : [];
  return (
    <>
      {typeof context === "string" && context && <p className="whitespace-pre-wrap text-xs leading-relaxed">{context}</p>}
      {steps.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-4 text-xs leading-relaxed">
          {steps.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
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
