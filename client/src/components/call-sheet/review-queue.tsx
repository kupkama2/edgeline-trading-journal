import { type ReactNode, useMemo, useState } from "react";
import { TradeExpansion } from "@/components/trade-expansion";
import { parseTypedNumber } from "@shared/loose-number";
import { coachName, fmtCallDist, fmtCallPrice, type CallCtx, type CoachTrade } from "@shared/call-sheet-view";
import { entryText, livePnl, needsReview, ownLevelsPatch, ownOf, reviewPatch, reviewReasons, suggestStops } from "@shared/call-sheet-trades";
import { fmtR } from "@shared/metrics";
import { saveCallDoc, setUntracked } from "@/lib/call-sheet";
import { useLayout } from "@/lib/layout";
import { CallLinks } from "./call-links";
import { CARD, CHIP, CoachTag, LABEL, LeadLine, MINI, NoteFold, SideBadge, fmtDay } from "./bits";

const num = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
const open = (t: CoachTrade) => t.status === "open" || t.status === "planned";
const newest = (a: CoachTrade, b: CoachTrade) => String(b.openedAt ?? b.date ?? "").localeCompare(String(a.openedAt ?? a.date ?? ""));

/**
 * Going through the open trades one at a time: a stop for the ones without a sure one (suggested from the coach's
 * words, their levels or the day before the entry, or typed), then keep tracking it or let it go. A trade let go
 * leaves the running trades and the charts but stays in the coach's record.
 */
export default function ReviewQueue({ ctx, onOpen, inlineChart }: {
  ctx: CallCtx;
  onOpen: (id: string) => void;
  inlineChart?: (t: CoachTrade) => ReactNode;
}) {
  const focus = useLayout().version === "v5";
  const [chartId, setChartId] = useState<string | null>(null);
  const [scope, setScope] = useState<"unsure" | "all">("unsure");
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [typed, setTyped] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The trade being gone through stays on screen until it is decided, even once a stop makes it no longer unsure.
  const [pinned, setPinned] = useState<string | null>(null);
  const unsure = useMemo(() => ctx.trades.filter(needsReview).sort(newest), [ctx.trades]);
  const allOpen = useMemo(() => ctx.trades.filter((t) => open(t) && !ownOf(t).reviewedAt).sort(newest), [ctx.trades]);
  const reviewed = useMemo(() => ctx.trades.filter((t) => ownOf(t).reviewedAt), [ctx.trades]);
  const list = (scope === "unsure" ? unsure : allOpen).filter((t) => !skipped.has(t.id));
  const held = pinned ? ctx.trades.find((x) => x.id === pinned && !ownOf(x).reviewedAt && !skipped.has(x.id)) : undefined;
  const t = held ?? list[0];
  const ideas = useMemo(() => (t ? suggestStops(t, ctx.calls, ctx.candles) : []), [t, ctx.calls, ctx.candles]);
  const tracked = reviewed.filter((x) => ownOf(x).decision === "track").length;
  const discarded = reviewed.length - tracked;
  if (!unsure.length && !allOpen.length && !reviewed.length) return null;

  const run = async (work: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await work();
      setMsg(done);
      setTyped("");
    } catch {
      setMsg("Couldn't save that. Try again.");
    } finally {
      setBusy(false);
    }
  };
  const useStop = (price: number) => t && (setPinned(t.id), run(() => saveCallDoc("trades", t.id, ownLevelsPatch(t, "stop", price, new Date().toISOString()), true), `Stop set at ${fmtCallPrice(price, t.instrument)}.`));
  const decide = (decision: "track" | "discard") =>
    t &&
    run(async () => {
      setPinned(null);
      await saveCallDoc("trades", t.id, reviewPatch(t, decision, new Date().toISOString()), true);
      const hidden = ctx.untracked.trades.has(t.id);
      if (decision === "discard" && !hidden) await setUntracked(ctx, "trades", t.id, true);
      if (decision === "track" && hidden) await setUntracked(ctx, "trades", t.id, false);
    }, decision === "track" ? `${t.instrument} kept: tracked.` : `${t.instrument} let go: off the running trades, still in ${coachName(ctx, t.source)}'s record.`);

  const p = t ? livePnl(t, ctx.candles) : null;
  const typedN = parseTypedNumber(typed) ?? NaN;
  return (
    <section className={`${CARD} flex flex-col gap-3`} data-testid="review-queue">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 className="text-base font-semibold">Review open trades</h2>
        <div className="flex gap-1" role="group" aria-label="Which trades">
          <button type="button" className={CHIP} aria-pressed={scope === "unsure"} onClick={() => setScope("unsure")} data-testid="button-review-unsure">
            Unsure <span className="ml-1 tabular-nums text-[#ff9800]">{unsure.length}</span>
          </button>
          <button type="button" className={CHIP} aria-pressed={scope === "all"} onClick={() => setScope("all")} data-testid="button-review-all">
            All open <span className="ml-1 tabular-nums text-muted-foreground">{allOpen.length}</span>
          </button>
        </div>
        <span className="ml-auto text-[11px] text-muted-foreground" data-testid="text-review-log">
          Reviewed {reviewed.length}: {tracked} tracked · {discarded} let go
        </span>
      </div>
      {!t ? (
        <p className="text-xs text-muted-foreground">
          {skipped.size ? "Nothing left except the ones you skipped. " : scope === "unsure" ? "No unsure open trades left to review. " : "Every open trade is reviewed. "}
          {skipped.size > 0 && (
            <button type="button" className={MINI} onClick={() => setSkipped(new Set())}>
              Show skipped again
            </button>
          )}
        </p>
      ) : (
        <div className="flex flex-col gap-2.5 rounded-md border border-border/70 p-3" data-testid={`review-trade-${t.id}`}>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-sm font-semibold">{t.instrument || "?"}</span>
            <SideBadge side={t.side} />
            <CoachTag ctx={ctx} id={t.source} />
            <span className="text-[11px] text-muted-foreground">
              {t.date ? fmtDay(t.date) : ""}
              {t.status === "planned" ? " · limit, not filled" : ""}
            </span>
            {focus && <CallLinks id={t.id} t={t} linked />}
            <span className="ml-auto text-[11px] text-muted-foreground tabular-nums">
              {held && !list.includes(held) ? "stop set · decide to finish" : `1 of ${list.length}`}
            </span>
          </div>
          <div className="flex flex-wrap gap-1">
            {reviewReasons(t).map((r) => (
              <span key={r} className="rounded bg-[#ff9800]/15 px-1.5 py-0.5 text-[11px] font-medium text-[#ff9800]">
                {r}
              </span>
            ))}
          </div>
          <LeadLine t={t} className="text-[13px] font-medium" />
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
            <span>
              <span className={LABEL}>Entry </span>
              <b className="tabular-nums">{entryText(t) || "not given"}</b>
            </span>
            <span>
              <span className={LABEL}>Stop </span>
              <b className="tabular-nums">{num(t.stop) ? fmtCallPrice(t.stop, t.instrument) : "none"}</b>
              {num(t.stop) && num(t.entry) && <span className="text-muted-foreground"> · {fmtCallDist(Math.abs(t.entry - t.stop), t.instrument)} away</span>}
            </span>
            <span>
              <span className={LABEL}>Target </span>
              <b className="tabular-nums">{num(t.target) ? fmtCallPrice(t.target, t.instrument) : "none"}</b>
            </span>
            {p && (
              <span className={p.d >= 0 ? "text-gain" : "text-loss"}>
                <span className={LABEL}>Now </span>
                <b className="tabular-nums">{fmtCallPrice(p.px, t.instrument)}</b>
                {p.R != null ? ` · ${fmtR(p.R)}` : ""}
              </span>
            )}
          </div>
          {typeof t.review === "string" && t.review && <p className="text-xs text-[#ff9800]/90">{t.review}</p>}
          <NoteFold text={t.note} max={180} />
          <div className="flex flex-col gap-1.5">
            <span className={LABEL}>Stop</span>
            <div className="flex flex-wrap items-center gap-1.5">
              {ideas.map((x) => (
                <button key={x.price} type="button" disabled={busy || x.price === t.stop} onClick={() => useStop(x.price)} className={`${CHIP} disabled:opacity-50`} title={`Use ${fmtCallPrice(x.price, t.instrument)} as the stop`} data-testid={`button-stop-idea-${x.price}`}>
                  <b className="tabular-nums">{fmtCallPrice(x.price, t.instrument)}</b>
                  <span className="ml-1.5 text-[11px] text-muted-foreground">{x.why}</span>
                </button>
              ))}
              {!ideas.length && <span className="text-[11px] text-muted-foreground">{num(t.entry) && t.side ? "No stop to suggest from the notes, the coach's levels or the prices." : "Needs an entry and a side before a stop can be suggested."}</span>}
              <span className="inline-flex items-center gap-1">
                <input value={typed} onChange={(e) => setTyped(e.target.value)} inputMode="decimal" placeholder="type a stop" className="w-28 rounded-md border border-border bg-background px-2 py-1 text-xs tabular-nums" data-testid="input-review-stop" />
                <button type="button" disabled={busy || !(typedN > 0)} onClick={() => useStop(typedN)} className={`${MINI} disabled:opacity-50`} data-testid="button-review-stop">
                  Set
                </button>
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 border-t border-border/60 pt-2.5">
            <button type="button" disabled={busy} onClick={() => decide("track")} className="rounded-md bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground disabled:opacity-50" data-testid="button-review-track">
              Reviewed · keep tracking
            </button>
            <button type="button" disabled={busy} onClick={() => decide("discard")} className="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-secondary disabled:opacity-50" data-testid="button-review-discard" title="Off the running trades and the charts; it stays in the coach's record">
              Reviewed · let it go
            </button>
            <button type="button" onClick={() => {
                setPinned(null);
                setSkipped(new Set(skipped).add(t.id));
              }} className={MINI} data-testid="button-review-skip">
              Skip for now
            </button>
            {inlineChart ? (
              <button type="button" aria-expanded={chartId === t.id} onClick={() => setChartId(chartId === t.id ? null : t.id)} className={MINI}>
                {chartId === t.id ? "Hide chart" : "Show chart"}
              </button>
            ) : <button type="button" onClick={() => onOpen(t.id)} className={MINI}>Open chart ↗</button>}
            {msg && <span className={`text-[11px] ${msg.startsWith("Couldn't") ? "text-loss" : "text-muted-foreground"}`}>{msg}</span>}
          </div>
          {inlineChart && chartId === t.id && (
            <TradeExpansion key={t.id} symbol={t.instrument} onClose={() => setChartId(null)}>
              {inlineChart(t)}
            </TradeExpansion>
          )}
        </div>
      )}
    </section>
  );
}
