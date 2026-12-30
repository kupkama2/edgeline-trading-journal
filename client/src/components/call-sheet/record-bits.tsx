import { useState } from "react";
import { parseTypedNumber } from "@shared/loose-number";
import { fmtR } from "@shared/metrics";
import { biasText, coachName, isUntracked, type CallCtx, type CoachTrade } from "@shared/call-sheet-view";
import { closeDefault, closePatch, livePnl, winNeeds } from "@shared/call-sheet-trades";
import { CONF_PARTS, confidenceSays, type CallConfidence } from "@shared/pilot";
import { TRADE_STATUS_WORD } from "@shared/call-sheet-stats";
import { coachColor, saveCallDoc, setUntracked } from "@/lib/call-sheet";
import { keptDateFormat, keptNumberFormat } from "@shared/kept-format";

/**
 * The small pieces the coach, video and record views share. The only price
 * they write is in a trade's one line, its conclusion ("Long BTC above 48,300 → 49,950");
 * every other entry, stop or level is shown on the trade's own page.
 */

const dateText = keptDateFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
const timeText = keptDateFormat("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
export const fmtCallDate = (d?: string): string => (d ? dateText(new Date(`${d.slice(0, 10)}T12:00:00`)) : "");
export const fmtCallTime = (iso?: string | number | null): string => {
  if (iso == null || iso === "") return "";
  const ms = typeof iso === "number" ? iso * 1000 : Date.parse(iso);
  return Number.isFinite(ms) ? timeText(new Date(ms)) : "";
};
/** Only a plain https address is ever made a link: these come from documents a task wrote. */
export const safeLink = (url: unknown): string | null => (typeof url === "string" && /^https:\/\/[^\s"'<>]+$/.test(url) ? url : null);

export function CoachTag({ ctx, id, className = "" }: { ctx: CallCtx; id: string; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 font-medium ${className}`}>
      <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: coachColor(ctx, id) }} aria-hidden />
      {coachName(ctx, id)}
    </span>
  );
}

const BIAS_TONE: Record<string, string> = { bullish: "border-bull/40 text-bull", bearish: "border-bear/40 text-bear", "two-sided": "border-two/40 text-two", mixed: "border-two/40 text-two" };
export function BiasBadge({ bias, text }: { bias?: string; text?: string }) {
  return <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[11px] font-semibold ${BIAS_TONE[bias ?? ""] ?? "border-border text-muted-foreground"}`}>{text ?? biasText(bias)}</span>;
}

const RES_TONE: Record<string, string> = { win: "bg-gain/15 text-gain", loss: "bg-loss/15 text-loss", be: "bg-secondary text-foreground", open: "bg-sky-500/15 text-sky-400", planned: "bg-amber-500/15 text-amber-500", closed: "bg-secondary text-muted-foreground" };
export function ResBadge({ status, short }: { status: string; short?: boolean }) {
  const word = short && status === "be" ? "Flat" : (TRADE_STATUS_WORD[status] ?? status);
  return <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold ${RES_TONE[status] ?? "bg-secondary text-muted-foreground"}`}>{word}</span>;
}
export function SideWord({ side }: { side?: string }) {
  if (!side || side === "unknown") return null;
  return <span className={`text-[11px] font-semibold uppercase tracking-wide ${side === "long" ? "text-bull" : side === "short" ? "text-bear" : "text-muted-foreground"}`}>{side}</span>;
}
/** How much of a call is the coach's own: a mark each for entry, stop and target (full when given, faint when worked out, hollow when missing) and the score. */
export function ConfMark({ c, className = "" }: { c?: CallConfidence | null; className?: string }) {
  if (!c) return <span className={className} />;
  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`} title={`Confidence ${c.score} · ${confidenceSays(c)}`} data-testid="conf-mark">
      <span className="flex gap-0.5" aria-hidden>
        {CONF_PARTS.map((k) => <span key={k} className={`h-3 w-1 rounded-sm ${c[k] === "given" ? "bg-foreground" : c[k] === "worked" ? "bg-muted-foreground/50" : "border border-border"}`} />)}
      </span>
      <span className="text-[11px] tabular-nums text-muted-foreground">{c.score}</span>
    </span>
  );
}
export const NewTag = () => <span className="rounded bg-primary px-1 py-0.5 text-[11px] font-bold leading-none text-primary-foreground">NEW</span>;
export const tone = (n: number | null | undefined): string => (n == null || n === 0 ? "" : n > 0 ? "text-gain" : "text-loss");
export const rText = (r: unknown): string => (typeof r === "number" && Number.isFinite(r) ? fmtR(r, Math.abs(r) >= 5 ? 1 : 2) : "–");

/** An open trade against the latest price, in R alone: the price itself is on the trade's page, with its chart. */
export function LiveLine({ ctx, t }: { ctx: CallCtx; t: CoachTrade }) {
  if (t.status !== "open") return null;
  const p = livePnl(t, ctx.candles);
  if (!p || typeof t.entry !== "number") return null;
  // With no stop there is no R: the move from entry, in percent.
  return <b className={`text-[11px] tabular-nums ${tone(p.d)}`}>{p.R != null ? fmtR(p.R) : `${p.d >= 0 ? "+" : "−"}${((Math.abs(p.d) / t.entry) * 100).toFixed(1)}%`}</b>;
}

const mini = "rounded border border-border px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-50";
export const miniButton = mini;

/**
 * The reader closes a trade, and the result is logged with it: a loss at the first stop (−1R), a win at the target.
 * A win with no target asks for one first, so no win or loss is saved without its R.
 */
export function CloseControl({ t }: { t: CoachTrade }) {
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  if (t.status !== "open" || !t.id) return null;
  const close = (status: "win" | "loss" | "be" | "closed", given: number | null = null) => {
    const patch = closePatch(t, status, given, new Date().toISOString());
    if (!patch) return setAsking(true);
    setPicking(false);
    setAsking(false);
    setError(null);
    saveCallDoc("trades", t.id, patch, true).catch(() => setError("Couldn't save that. Try again."));
  };
  if (!picking)
    return (
      <>
        <button type="button" className={mini} onClick={() => setPicking(true)} data-testid={`button-trade-done-${t.id}`}>
          Mark as done
        </button>
        {error && <span className="text-[11px] text-loss">{error}</span>}
      </>
    );
  const cancel = (
    <button type="button" className={mini} onClick={() => (setPicking(false), setAsking(false))}>
      Cancel
    </button>
  );
  if (asking) {
    const what = winNeeds(t) === "r" ? "R won" : "Target price";
    const n = parseTypedNumber(typed) ?? NaN;
    return (
      <form className="inline-flex flex-wrap items-center gap-1" onSubmit={(e) => (e.preventDefault(), n > 0 && close("win", n))} data-testid={`form-win-${t.id}`}>
        <input autoFocus inputMode="decimal" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={what} aria-label={what} className="w-28 rounded-md border border-border bg-background px-2 py-1 text-xs tabular-nums" data-testid={`input-win-${t.id}`} />
        <button type="submit" disabled={!(n > 0)} className={`${mini} disabled:opacity-50`}>
          Save win
        </button>
        {cancel}
      </form>
    );
  }
  const R = (s: "win" | "loss" | "be") => closeDefault(t, s).r;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {(
        [
          ["win", "Win", R("win")],
          ["loss", "Loss", R("loss")],
          ["be", "Breakeven", null],
          ["closed", "Unknown", null],
        ] as const
      ).map(([s, l, r]) => (
        <button key={s} type="button" className={mini} onClick={() => close(s)} data-testid={`button-close-${s}-${t.id}`}>
          {l}
          {r != null && <span className={`ml-1 tabular-nums ${r >= 0 ? "text-gain" : "text-loss"}`}>{fmtR(r)}</span>}
        </button>
      ))}
      {cancel}
    </span>
  );
}

/** Take a trade out of the running lists and off the chart task's list, or bring it back. */
export function HideControl({ ctx, t }: { ctx: CallCtx; t: CoachTrade }) {
  const [error, setError] = useState(false);
  if (!t.id) return null;
  const hidden = isUntracked(ctx, t);
  const byCoach = hidden && !ctx.untracked.trades.has(t.id);
  const flip = () => {
    setError(false);
    (hidden ? setUntracked(ctx, byCoach ? "coaches" : "trades", byCoach ? t.source : t.id, false) : setUntracked(ctx, "trades", t.id, true)).catch(() => setError(true));
  };
  return (
    <>
      <button type="button" className={mini} onClick={flip} title={hidden ? "Track this trade again" : "Take this trade out of the running trades and off the chart"} data-testid={`button-trade-hide-${t.id}`}>
        {hidden ? "Hidden · show again" : "Hide"}
      </button>
      {error && <span className="text-[11px] text-loss">Couldn't save that.</span>}
    </>
  );
}
const thousands = keptNumberFormat("en-US", () => ({ maximumFractionDigits: 0 }));
/** A condition in words, its prices with their thousands apart: "first below 47573" reads 47,573. */
export const grouped = (said: string): string => said.replace(/(?<![\w.,:-])(?!(?<=\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*(?: \d{1,2},)? )20\d\d\b)\d{4,}(?=\.\d|[^\w.-]|\.?$)(?!:\d| ?(?:UTC|ET)\b)/g, (n) => thousands(Number(n), 0));
