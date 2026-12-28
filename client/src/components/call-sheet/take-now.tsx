/** A coach's call pushed through by the owner, whatever kept the bot out: his dollars, one press for each account. */
import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CoachTrade } from "@shared/call-sheet-view";
import { HL_COACHES, HL_RISK_MAX, HL_RISK_MIN, type HlTrade } from "@shared/coach-hl";
import { parseTypedNumber } from "@shared/loose-number";
import { fmtAmount } from "@shared/metrics";
import { COACH_MAX, PROPR_LIMITS, TAKE_MIN, coachShare } from "@shared/propr";
import type { DeskAct } from "@shared/propr-desk";
import type { LiveTrade } from "@shared/propr-live";
import { HL_COACH, PROPR_LIVE, ProprAct, clearSaidOf } from "@/components/propr-act";
import { usePublicMode } from "@/lib/public-mode";
import type { LiveData } from "./propr";

type Venue = { id: "propr" | "hl"; name: string; usual: number; min: number; max: number };
interface HlRead {
  enabled: boolean;
  on: boolean;
  risk: Record<string, number>;
  trades: HlTrade[];
}
/** Out, on, or traded already. An order that never filled does not count. */
const had = (trades: LiveTrade[], id: string) => trades.some((t) => t.id === id && (t.state !== "done" || t.filledAt));

/** The accounts a call could still be pushed through on. */
export function takeable(t: CoachTrade, propr: LiveData | undefined, hl: HlRead | undefined): Venue[] {
  if ((t.status !== "planned" && t.status !== "open") || t.wallet === true || t.id.startsWith("lv:")) return [];
  const source = String(t.source ?? "");
  const out: Venue[] = [];
  if (propr?.enabled && propr.on && propr.size > 0 && !had(propr.trades, t.id)) {
    const usual = propr.size * PROPR_LIMITS.risk;
    out.push({ id: "propr", name: "Propr", usual: usual * coachShare(propr.coach, source, propr.size), min: TAKE_MIN, max: usual * COACH_MAX });
  }
  if (hl?.enabled && hl.on && !had(hl.trades, t.id)) out.push({ id: "hl", name: "Hyperliquid", usual: hl.risk[source] || HL_COACHES[source] || 100, min: HL_RISK_MIN, max: HL_RISK_MAX });
  return out;
}

function TakeRow({ id, v }: { id: string; v: Venue }) {
  const usual = Math.round(v.usual * 100) / 100;
  const [text, setText] = useState(String(usual));
  const [risk, setRisk] = useState<number | null>(usual);
  const n = parseTypedNumber(text);
  const ok = n != null && n >= v.min && n <= v.max;
  useEffect(() => {
    // Worked out once he has stopped typing: the dollars sent are always those of the line.
    const wait = setTimeout(() => setRisk(ok ? n : null), 400);
    return () => clearTimeout(wait);
  }, [n, ok]);
  const act: DeskAct | null = risk == null || risk !== n ? null : v.id === "propr" ? { do: "take", id, risk } : { do: "hl", act: "take", id, risk };
  return (
    <div className="flex flex-wrap items-start gap-3" data-testid={`take-${v.id}`}>
      <label className="flex w-44 items-center gap-1.5 pt-2 text-xs text-muted-foreground">
        <span className="flex-1">{v.name}</span> $
        <input value={text} onChange={(e) => setText(e.target.value)} inputMode="decimal" aria-label={`Risk on ${v.name}`} title="Lost at the stop, fees included" className="w-20 rounded border border-border bg-background px-2 py-1 text-right text-xs tabular-nums text-foreground" data-testid={`take-${v.id}-risk`} />
      </label>
      <div className="min-w-0 flex-1">
        {act ? <ProprAct key={risk} card={`take ${v.id} ${id} ${risk}`} act={act} every={15_000} /> : !ok && <p className="pt-3 text-xs text-loss">{fmtAmount(v.min, 0)} to {fmtAmount(v.max, 0)}</p>}
      </div>
    </div>
  );
}

export function TakeNow({ t }: { t: CoachTrade }) {
  const { isPublic } = usePublicMode();
  const live = !isPublic && (t.status === "planned" || t.status === "open");
  const propr = useQuery<LiveData>({ queryKey: PROPR_LIVE, enabled: live, staleTime: 15_000 }).data;
  const hl = useQuery<HlRead>({ queryKey: HL_COACH, enabled: live, staleTime: 15_000 }).data;
  // Those it could go to as it was opened: the answer to a press stays where it was made.
  const [shown, setShown] = useState<Venue[] | null>(null);
  const now = live ? takeable(t, propr, hl) : [];
  // Sent, and off again without a fill: the answer to that press goes, so that it can be pressed again.
  const open = now.map((v) => v.id).join();
  const before = useRef("");
  useEffect(() => {
    for (const id of open.split(",")) if (id && !before.current.split(",").includes(id)) clearSaidOf(`take ${id} ${t.id} `);
    before.current = open;
  }, [open, t.id]);
  if (!shown && !now.length) return null;
  return (
    <div className="mt-3 space-y-2" data-testid={`take-now-${t.id}`}>
      <button type="button" onClick={() => setShown((x) => (x ? null : now))} aria-expanded={!!shown} className="rounded border border-primary px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/10" title="In at the price now, whatever kept it out" data-testid="take-now">Take now</button>
      {shown?.map((v) => <TakeRow key={v.id} id={t.id} v={v} />)}
    </div>
  );
}
