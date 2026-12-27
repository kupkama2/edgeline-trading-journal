import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { EvidenceList } from "./trade-evidence";
import { pairedResult } from "@/lib/trade-evidence";
import { Card } from "@/components/ui/card";
import { Fold } from "@/components/fold";
import { useLayout } from "@/lib/layout";
import { apiRequest } from "@/lib/queryClient";
import { applyReplays, invalidateTrades } from "@/lib/data";
import { replayHold } from "@shared/trade-patch";
import { computeMetrics, fmtR } from "@shared/metrics";
import { BREAKEVEN_AT, STOP_WIDTHS, exitsApart, parseReplay, placement, replayable, type Bucket } from "@shared/placement";
import type { TradeWithTags } from "@shared/schema";

const tone = (x: number) => (x > 0.05 ? "text-gain" : x < -0.05 ? "text-loss" : "text-muted-foreground");
const R = ({ v }: { v: number }) => <span className={`font-mono tabular-nums ${tone(v)}`}>{fmtR(v, 1)}</span>;

function Table({ title, hint, rows }: { title: string; hint: string; rows: Bucket[] }) {
  const shown = rows.filter((r) => r.n > 0);
  if (!shown.length) return null;
  return (
    <div className="min-w-0">
      <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground" title={hint}>
        {title}
      </p>
      <table className="w-full text-xs">
        <thead className="text-[11px] text-muted-foreground">
          <tr>
            <th className="py-0.5 text-left font-normal" />
            <th className="py-0.5 text-right font-normal">n</th>
            <th className="py-0.5 text-right font-normal" title="Share of the plans that reached their target">hit</th>
            <th className="py-0.5 text-right font-normal" title="The plan left alone">plan</th>
            <th className="py-0.5 text-right font-normal" title="What you made on them">you</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r, i) => (
            <tr key={i} className="border-t border-border/40">
              <td className="py-1 text-left">{r.label || "·"}</td>
              <td className="py-1 text-right font-mono tabular-nums text-muted-foreground">{r.n}</td>
              <td className="py-1 text-right font-mono tabular-nums">{r.hit == null ? "—" : `${Math.round(r.hit * 100)}%`}</td>
              <td className="py-1 text-right">
                <R v={r.held} />
              </td>
              <td className="py-1 text-right">
                <R v={r.actual} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const Fact = ({ n, what }: { n: string | number; what: string }) => (
  <span className="whitespace-nowrap">
    <b className="font-mono tabular-nums">{n}</b> <span className="text-muted-foreground">{what}</span>
  </span>
);

/** One for as long as the tab is open: which trades the list was already read for must outlive a visit to the page. */
const hold = replayHold(applyReplays, invalidateTrades);

/**
 * Where the stops, targets and entries have been paying or costing: every closed trade played again on the candles
 * by the server (shared/placement.ts) and read here for whatever chapter and style the page is on. Trades not yet
 * replayed are asked for a few at a time while the card is open.
 */
export function PlacementCard({ trades }: { trades: TradeWithTags[] }) {
  const folded = useLayout().version === "v5";
  const [review, setReview] = useState<"target" | "stop" | null>(null);
  const closed = useMemo(() => trades.filter(replayable), [trades]);
  const rows = useMemo(
    () =>
      closed.flatMap((t) => {
        const match = pairedResult(t);
        if (folded) return match ? [match] : [];
        const f = parseReplay(t.replay);
        const actual = computeMetrics(t).actualR;
        return f && actual != null ? [{ trade:t, f, actual, short: t.direction === "short" }] : [];
      }),
    [closed,folded],
  );
  const p = useMemo(() => placement(rows), [rows]);
  // Still to replay: neither done nor marked as having no bars anywhere.
  const pending = closed.filter((t) => !t.replay).length;
  /*
   * What the server replayed goes onto the list the page holds, a batch at a time.
   *
   * Each answer used to end in the whole journal being read again, for one field on five trades, and every card on
   * the page worked out again from the new list: on a journal with thousands still to replay that was the journal
   * downloaded every few seconds for as long as the page stayed open. The answer now carries what was written, so
   * nothing is read again; and it is put on the list every few answers, not each one, so the page is worked out
   * again a few times a minute at most. The count below moves with every answer all the same.
   */
  // Moved on to ask for the next few without the list having changed.
  const [round, setRound] = useState(0);
  const busy = useRef(false);
  const shown = useRef(true);
  useEffect(() => hold.list(closed), [closed]);
  useEffect(() => {
    if (!pending || busy.current) return;
    busy.current = true;
    apiRequest("POST", "/api/placement/replay", {})
      .then((r) => r.json())
      .then((r) => hold.take(r))
      .catch(() => false)
      .then((more) => {
        busy.current = false;
        // After a list just changed has been drawn, which asks on its own: the count would jump back for a moment.
        // Answered after the page was left: nothing will ask again, so what is held goes on now.
        if (more && shown.current) setTimeout(() => setRound((n) => n + 1), 0);
        else hold.flush();
      });
  }, [pending, round]);
  // Leaving the page with answers held: they go onto the list, or it would say "to go" for trades already done.
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
      hold.flush();
      // Not on show: nothing to read the list for.
      hold.list([]);
    };
  }, []);
  const waiting = hold.size ? closed.filter((t) => !t.replay && !hold.has(t.id)).length : pending;

  const exits = useMemo(() => ({ target: exitsApart(rows, "target"), stop: exitsApart(rows, "stop") }), [rows]);
  const examples = folded ? rows.filter(r=>r.f.how===review) : review ? exits[review].list : [];
  const excluded = useMemo(()=>folded ? closed.filter(t=>t.replay && !pairedResult(t)) : [],[closed,folded]);
  const openCount = excluded.filter(t=>parseReplay(t.replay)?.how==="open").length;
  if (!p && !pending && !(folded && excluded.length)) return null;
  return (
    <Card className="space-y-4 border-card-border bg-card p-4" data-testid="card-placement">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-semibold">Plan vs actual{folded && " · before costs"}</h2>
        <span className="text-xs text-muted-foreground" title="Each closed trade played again on the candles: the plan left alone, tighter and wider stops, and where the entry sat against the day before.">
          {p ? `${p.n} replayed${p.fine < p.n ? ` · ${p.fine} on 5m` : ""}` : ""}
          {waiting ? `${p ? " · " : ""}${waiting} to go` : ""}
        </span>
        {p && (
          <span className="ml-auto text-xs">
            <span className="text-muted-foreground">Replay </span>
            <R v={p.held} />
            <span className="text-muted-foreground"> · Actual </span>
            <R v={p.actual} />
          </span>
        )}
      </div>
      {folded && <div className="space-y-2 text-xs text-muted-foreground">
        <p>Recorded plans only · Both levels in one candle count as stop first.</p>
        {excluded.length>0 && <details>
          <summary className="cursor-pointer hover:text-foreground">{excluded.length} excluded from replay · {openCount} unresolved · {excluded.length-openCount} missing or incompatible</summary>
          <EvidenceList trades={excluded}/>
        </details>}
      </div>}
      {p && (
        <>
          <div className="grid grid-cols-2 gap-2">
            {(["target","stop"] as const).map(kind => {
              const target = kind === "target";
              const delta = target ? p.managed.winnersActual-p.managed.winnersHeld : p.managed.losersActual-p.managed.losersHeld;
              const n = target ? p.winners.n : p.stops.n;
              const { list: { length: count }, better, worse } = exits[kind];
              return <button type="button" key={kind} aria-expanded={review === kind} disabled={folded ? !n : !count}
                onClick={() => setReview(review === kind ? null : kind)}
                className="rounded-lg border border-border bg-secondary/30 p-3 text-left enabled:hover:bg-secondary aria-expanded:border-primary">
                <span className="block text-xs text-muted-foreground">{target ? "Target hit first" : "Stop hit first"} · {n}</span>
                <span className="my-1 block text-lg font-semibold">{n ? <R v={delta}/> : "—"} <span className="text-xs font-normal text-muted-foreground">vs replay</span></span>
                <span className="text-xs">{worse} worse · {better} better{folded && n>count && " · "+(n-count)+" within 0.1R"}{(folded ? n : count) > 0 && (review === kind ? " ▴" : " ▾")}</span>
              </button>;
            })}
          </div>
          {!folded && review && examples.length > 0 && <div className="max-h-64 overflow-auto text-xs tabular-nums">
            {examples.map(({trade,actual,f}) => <Link key={trade.id} href={"/trade/"+trade.id} className="flex flex-wrap items-center gap-2 border-t border-border py-2 hover:bg-secondary">
              <strong>{trade.symbol}</strong><span>{trade.direction}</span><span className="text-muted-foreground">{trade.entryTime.slice(0,10)}</span>
              <span className="ml-auto">Replay <R v={f.held}/> · Actual <R v={actual}/> ↗</span>
            </Link>)}
          </div>}
          {folded && review && examples.length > 0 && <EvidenceList key={review} comparison trades={examples.map(r=>r.trade)}/>}
          {!folded && <p className="text-xs text-muted-foreground">Simulated from candles · Missing or invalid targets use 2R. Totals include unresolved plans at the last replay price.</p>}
          <Fold id="stats.placement.stops" title="Stop width, break-even and exits" defaultOpen={!folded}>
            <div className="mt-3 space-y-4">
          <div>
            <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground" title="Same entry, same target price, same money risked: only the stop's distance changed.">
              Stop width
            </p>
            <div className="grid grid-cols-5 gap-1.5 text-center">
              {STOP_WIDTHS.map((w, i) => (
                <div key={w} className={`rounded-md px-1 py-1.5 ${w === 1 ? "bg-secondary" : "bg-secondary/40"}`} data-testid={`placement-width-${w}`}>
                  <div className="text-[11px] text-muted-foreground">{w === 1 ? "yours" : `${w}×`}</div>
                  <div className="text-sm font-semibold">
                    <R v={p.widths[i]} />
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div>
            <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground" title="The plan, with the stop moved to the entry once price had run this far.">
              Breakeven stop
            </p>
            <div className="grid grid-cols-4 gap-1.5 text-center">
              <div className="rounded-md bg-secondary px-1 py-1.5" data-testid="placement-be-none">
                <div className="text-[11px] text-muted-foreground">never</div>
                <div className="text-sm font-semibold">
                  <R v={p.held} />
                </div>
              </div>
              {BREAKEVEN_AT.map((x, i) => (
                <div key={x} className="rounded-md bg-secondary/40 px-1 py-1.5" data-testid={`placement-be-${x}`}>
                  <div className="text-[11px] text-muted-foreground">at +{x}R</div>
                  <div className="text-sm font-semibold">
                    <R v={p.breakeven[i]} />
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="grid gap-x-6 gap-y-2 text-xs md:grid-cols-3">
            <div className="flex flex-col gap-0.5" data-testid="placement-stops">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Stop-outs · {p.stops.n}</span>
              <Fact n={p.stops.neverWorked} what="never reached +0.25R" />
              <Fact n={p.stops.within1h} what="stopped within an hour" />
              <Fact n={p.stops.reachedTarget} what="reached the target after" />
              <Fact n={p.stops.savedBy15} what="saved by a 1.5× stop" />
            </div>
            <div className="flex flex-col gap-0.5" data-testid="placement-winners">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Plans that hit target · {p.winners.n}</span>
              <Fact n={p.winners.medianDip == null ? "—" : fmtR(-p.winners.medianDip, 2)} what="median dip first" />
              <Fact n={p.winners.insideHalf} what="stayed inside half the stop" />
              <Fact n={p.managed.cutEarly} what="closed under half the target" />
            </div>
            <div className="flex flex-col gap-0.5" data-testid="placement-managed">
              <span className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">You against the plan</span>
              <span>
                <span className="text-muted-foreground">on its winners </span>
                <R v={p.managed.winnersActual} />
                <span className="text-muted-foreground"> of </span>
                <R v={p.managed.winnersHeld} />
              </span>
              <span>
                <span className="text-muted-foreground">on its losers </span>
                <R v={p.managed.losersActual} />
                <span className="text-muted-foreground"> of </span>
                <R v={p.managed.losersHeld} />
              </span>
            </div>
          </div>
            </div>
          </Fold>
          <Fold id="stats.placement.entries" title="Entry location, momentum, reward and side" defaultOpen={!folded}>
          <div className="grid gap-x-8 gap-y-4 md:grid-cols-2">
            <Table title="Entry in the prior day's range" hint="Best fifth: longs bought near the day's low, shorts sold near its high. Worst fifth: the reverse." rows={p.position} />
            <Table title="Price over the day before entry" hint="How far price had already moved in the trade's direction over the 24 hours before the entry." rows={p.run} />
            <Table title="Planned reward" hint="The target's distance over the stop's, as planned at entry." rows={p.planned} />
            <div className="flex flex-col gap-4">
              <Table title="Stop against the prior day" hint="Whether the stop sat beyond the prior 24 hours' high or low, or inside that range." rows={p.swing} />
              <Table title="Side" hint="" rows={p.side} />
            </div>
          </div>
          </Fold>
        </>
      )}
    </Card>
  );
}
