import { keptDateFormat } from "@shared/kept-format";
import { fmtR } from "@shared/metrics";
import { recentResults, tradeReading } from "@shared/trade-reading";
import { tradeEvents, tradeTime } from "@shared/call-sheet-trades";
import type { CoachTrade } from "@shared/call-sheet-view";
import { AuditButton } from "./audit";

const day = keptDateFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

export function RecentResults({ trades, coach, open }: {
  trades: CoachTrade[]; coach: string; open: (id: string) => void;
}) {
  const results = recentResults(trades, coach);
  if (!results.length) return null;
  const latest = results[0].status;
  const change = results.findIndex(t => t.status !== latest);
  const run = change < 0 ? results.length : change;
  return <section aria-label="Recent results" className="space-y-2" data-testid="coach-results">
    <div className="flex items-center gap-3 text-xs text-muted-foreground">
      <h3 className="font-medium text-foreground">Last {Math.min(5, results.length)} settled</h3>
      {run > 1 && latest !== "be" && <span className={latest === "win" ? "text-gain" : "text-loss"}>
        {run} {latest === "win" ? "wins" : "losses"} in a row
      </span>}
    </div>
    <div className="grid gap-1 sm:grid-cols-5">
      {results.slice(0,5).map(t => <button key={t.id} type="button" onClick={() => open(t.id)}
        className="flex min-w-0 items-center justify-between gap-1 rounded-md border border-border px-2 py-1.5 text-xs transition-colors hover:border-primary/50 hover:bg-secondary focus-visible:ring-2 focus-visible:ring-primary sm:flex-col sm:items-start">
        <span className="truncate font-medium">{t.instrument} <span className="font-normal text-muted-foreground">{t.side}</span></span>
        <span className="flex gap-2 sm:w-full sm:flex-wrap sm:justify-between">
          <span className="text-muted-foreground">{Number.isFinite(tradeTime(t)) && day(new Date(tradeTime(t)))}</span>
          <strong className={t.status === "win" ? "text-gain" : t.status === "loss" ? "text-loss" : ""}>
            {typeof t.r === "number" ? fmtR(t.r,1) : t.status === "be" ? "Flat" : t.status === "win" ? "Win" : "Loss"}
          </strong>
        </span>
      </button>)}
    </div>
  </section>;
}

export function SetupReading({ t }: { t: CoachTrade }) {
  const { label, trigger, check, fallback, ladder, inferred, conditional } = tradeReading(t);
  const events = tradeEvents(t);
  const profits = events.filter(e => e.kind === "tp").length;
  const stops = events.filter(e => e.kind === "stop").length;
  const moves = [
    ladder.length && (Array.isArray(t.filled) ? ladder.filter(l => l.filled).length + "/" + ladder.length + " entries filled" : ladder.length + " entry levels"),
    profits && profits + (profits === 1 ? " profit take" : " profit takes"),
    stops && stops + (stops === 1 ? " stop update" : " stop updates"),
  ].filter(Boolean);
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs" data-testid="setup-reading">
    <div className="min-w-0 flex-1 basis-64 space-y-1 [overflow-wrap:anywhere]">
      <div className="font-medium">{label}</div>
      {moves.length > 0 && <div className="text-muted-foreground">{moves.join(" · ")}</div>}
      {conditional && <div>
        {typeof t.coachTrigger === "string" && <div>Original condition · {t.coachTrigger}</div>}
        {trigger && t.condBy !== "you" && <span>Recorded · {trigger}</span>}
        {t.condBad ? <div className="text-loss">Check your condition</div> : check ?
          <div className="text-muted-foreground">{t.condBy === "you" ? "Your rule" : "Edgeline rule"} · {check}{fallback && " · default timeframe"}</div> :
          <div className="text-muted-foreground">No matching automated trigger</div>}
      </div>}
      {!!inferred.length && typeof t.note === "string" && t.note.trim() && <details data-testid="text-trade-note">
        <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Reading notes</summary>
        <p className="pt-1">{t.note}</p>
      </details>}
    </div>
    <AuditButton id={t.id} instrument={t.instrument || ""} />
  </div>;
}
