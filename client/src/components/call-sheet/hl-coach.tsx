/**
 * The chosen coaches' calls as real trades on the owner's Hyperliquid sub-account: what it holds, each coach's size,
 * its trades with the chart of each, Test, Start and Stop. The rows are Propr's own (./propr).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { coachName } from "@shared/call-sheet-view";
import { HL_RISK_MAX, HL_RISK_MIN, type HlTrade } from "@shared/coach-hl";
import { fmtFees, fmtMoney } from "@shared/metrics";
import type { ProprDecision } from "@shared/propr";
import { livePollMs, type LivePosition, type LiveTest, type ProprLive } from "@shared/propr-live";
import { CALL_LINKS, HL_COACH, lastPress, plain } from "@/components/propr-act";
import { tradeGrid } from "@/components/trade-line";
import { useLayout } from "@/lib/layout";
import { ownRisk } from "@/lib/propr-position";
import { useOrderMids } from "@/lib/order-mids";
import { apiRequest } from "@/lib/queryClient";
import { CoachSize } from "./pilot";
import { Skipped, TradeRow, WaitRow } from "./propr";
import { fmtCallTime, tone } from "./record-bits";
import type { SectionProps } from "./traders";

interface HlData {
  enabled: boolean;
  on: boolean;
  test: LiveTest | null;
  other: boolean;
  equity: { crypto: number; other: number; one?: boolean; total?: number } | null;
  at: number | null;
  risk: Record<string, number>;
  positions: LivePosition[];
  trades: HlTrade[];
  decisions: ProprDecision[];
  waiting: NonNullable<ProprLive["waiting"]>;
}
type Press = "test" | "start" | "stop";
const AT = { url: HL_COACH[0], key: HL_COACH };
const title = "text-[11px] font-semibold uppercase tracking-wider text-muted-foreground";

export default function HlCoachSection({ sheet, arg, go }: SectionProps) {
  const focus = useLayout().version === "v5";
  const qc = useQueryClient();
  const q = useQuery<HlData>({ queryKey: HL_COACH, refetchInterval: (query) => livePollMs(query.state.data, lastPress.at, Date.now()), refetchOnWindowFocus: "always", refetchOnReconnect: "always" });
  const [busy, setBusy] = useState<Press | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const d = q.data;
  const resting = (d?.trades ?? []).filter((t) => t.state === "resting");
  const mids = useOrderMids(focus ? resting.map((t) => t.ticket.coin) : []);
  if (!d?.enabled) return <p className="text-sm text-muted-foreground">{d || q.isError ? "Hyperliquid is off." : "Loading…"}</p>;

  const press = async (what: Press) => {
    setBusy(what);
    setErr(null);
    lastPress.at = Date.now();
    await apiRequest("POST", AT.url, { do: what }).catch((e) => setErr(plain(e)));
    void qc.invalidateQueries({ queryKey: CALL_LINKS });
    await qc.invalidateQueries({ queryKey: HL_COACH });
    setBusy(null);
  };
  const button = (what: Press, name: string, main: boolean) => (
    <button type="button" disabled={!!busy} onClick={() => void press(what)} className={`rounded-md border px-3 py-2 text-xs font-medium disabled:opacity-50 ${main ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-secondary"}`} data-testid={`hl-coach-${what}`}>
      {busy === what ? `${name}…` : name}
    </button>
  );
  const ready = d.test?.state === "passed";
  const open = d.trades.filter((t) => t.state === "open");
  const done = d.trades.filter((t) => t.state === "done" && t.filledAt).sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  const made = done.reduce((s, t) => s + (t.pnl ?? 0), 0);
  // A step of a passed test may have failed too: then crypto alone is traded.
  const bad = d.test?.steps.filter((s) => !s.ok).map((s) => (s.note ? `${s.what}: ${s.note}` : s.what)).join(", ");
  const running = open.length + resting.length > 0;
  const old = (running || d.on) && (q.isError || q.isPaused || (d.at != null && Date.now() - d.at > 5 * 60_000));
  const only = arg?.startsWith("trade:") ? arg.slice(6) : null;
  const posOf = (t: HlTrade) => (t.state === "open" ? d.positions.find((p) => p.coin === t.ticket.coin) : undefined);
  const group = (name: string, list: HlTrade[]) =>
    list.length > 0 && (
      <section className="space-y-1">
        <h3 className={title}>{name}</h3>
        {focus && (
          <div className={`${tradeGrid} border-b border-border py-2 text-xs text-muted-foreground`}>
            <span className="text-left">Market</span>
            <span className="text-center max-sm:hidden">{list[0].state === "done" ? "" : "Range"}</span>
            <span>{list[0].state === "resting" ? "To entry" : "P&L"}</span>
            <span>{list[0].state === "resting" ? "Risk" : "R / risk"}</span>
          </div>
        )}
        {list.map((t) => <TradeRow key={t.id} at={AT} start={t.id === only} t={t} mid={t.state === "resting" ? mids[t.ticket.coin] : undefined} pos={posOf(t)} sheet={sheet} go={go} risk={t.state === "open" ? ownRisk(t, posOf(t)) : undefined} />)}
      </section>
    );
  return (
    <section className="space-y-5" data-testid="hl-coach">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={title}>Coaches <span className="font-normal normal-case tracking-normal">{d.on ? "Automation on" : "Automation off"}</span></h3>
        {old && d.at != null && <span className="text-xs text-amber-500">read {fmtCallTime(d.at / 1000)}</span>}
        <span className="ml-auto flex gap-2">
          {d.on ? button("stop", "Stop automation", false) : <>
            {!running && button("test", "Test", !ready)}
            {ready && button("start", "Start automation", true)}
          </>}
        </span>
      </div>
      {err && <p className="text-xs text-loss" data-testid="hl-coach-problem">{err}</p>}
      {!err && bad && <p className={`text-xs ${ready ? "text-amber-500" : "text-loss"}`}>{ready ? `Crypto only. ${bad}` : `Test failed: ${bad}`}</p>}
      {!ready && (
        <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
          <li>In Hyperliquid, make a sub-account named Coaches.</li>
          <li>Move USDC into it: all it holds is all these trades can lose.</li>
          <li>Press Test: about $15 of BTC and of gold, in and out.</li>
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs tabular-nums text-muted-foreground">
        {d.equity && <span title="In the sub-account">Balance <b className="text-foreground">{fmtFees(d.equity.total ?? (d.equity.one ? d.equity.crypto : d.equity.crypto + d.equity.other))}</b></span>}
        {done.length > 0 && <span title="Closed trades, fees off, funding not counted">PnL <b className={tone(made)}>{fmtMoney(made)}</b></span>}
        {done.length > 0 && <span title="Winning trades of those closed">Won <b className="text-foreground">{done.filter((t) => (t.pnl ?? 0) > 0).length}/{done.length}</b></span>}
      </div>
      <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        {Object.entries(d.risk).map(([id, now]) => (
          <CoachSize key={id} id={`hl-size-${id}`} name={coachName(sheet.ctx, id)} cls="w-28 truncate text-foreground" title="Real risk per trade. Half when part of the setup was worked out. Counts from the next call." now={now} min={HL_RISK_MIN} max={HL_RISK_MAX} save={async (risk) => {
            await apiRequest("POST", AT.url, { do: "size", id, risk });
            await qc.invalidateQueries({ queryKey: HL_COACH });
          }} />
        ))}
      </div>
      {group("Open", open)}
      {group("Orders", resting)}
      {group("Closed", done)}
      {d.waiting.length > 0 && (
        <details open={!running}>
          <summary className={`${title} cursor-pointer`}>Waiting <span className="font-normal">{d.waiting.length}</span></summary>
          {d.waiting.map((w) => <WaitRow key={w.id} w={w} sheet={sheet} go={go} />)}
        </details>
      )}
      {d.decisions.length > 0 && (
        <details>
          <summary className={`${title} cursor-pointer`}>Skipped <span className="font-normal">{d.decisions.length}</span></summary>
          <Skipped list={d.decisions} sheet={sheet} go={go} />
        </details>
      )}
    </section>
  );
}
