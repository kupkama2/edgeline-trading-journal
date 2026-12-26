import { keptDateFormat } from "@shared/kept-format";
import { fmtR } from "@shared/metrics";
import { recentResults, streakOf, tradeReading } from "@shared/trade-reading";
import { tradeEvents, tradeTime } from "@shared/call-sheet-trades";
import type { CoachTrade } from "@shared/call-sheet-view";
import { AuditButton } from "./audit";

const day = keptDateFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

/** The coach's last five settled trades, each opening its own page. */
export function RecentResults({ trades, coach, open }: {
  trades: CoachTrade[]; coach: string; open: (id: string) => void;
}) {
  const results = recentResults(trades, coach);
  if (!results.length) return null;
  const streak = streakOf(results);
  return <section aria-label="Recent settled trades, newest first" className="flex items-center gap-1 overflow-x-auto whitespace-nowrap text-xs tabular-nums" data-testid="coach-results">
    <span className="mr-1 hidden shrink-0 text-muted-foreground sm:inline">Last {Math.min(5, results.length)}</span>
    {results.slice(0, 5).map(t => {
      const when = tradeTime(t);
      const outcome = typeof t.r === "number" ? fmtR(t.r, 1) : t.status === "be" ? "Flat" : t.status === "win" ? "Win" : "Loss";
      const result = t.status === "closed" ? Math.sign(Number(t.r)) : t.status === "win" ? 1 : t.status === "loss" ? -1 : 0;
      const title = [t.instrument, t.side, outcome, Number.isFinite(when) && day(new Date(when)), t.closedBy === "reader" && "Marked by you"].filter(Boolean).join(" · ");
      return <button key={t.id} type="button" onClick={() => open(t.id)} title={title} aria-label={title}
        className="flex h-8 shrink-0 items-center gap-1 rounded px-1 transition-colors hover:bg-secondary focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary sm:px-2">
        <span className="hidden max-w-20 truncate text-muted-foreground lg:block">{t.instrument}</span>
        <span className={result > 0 ? "text-gain" : result < 0 ? "text-loss" : "text-muted-foreground"}>{outcome}</span>
      </button>;
    })}
    {streak && <span className="shrink-0 border-l border-border pl-2 font-medium" title={streak.n + (streak.latest === "win" ? " wins in a row" : " losses in a row")}>
      {streak.n}{streak.latest === "win" ? "W" : "L"}<span className="sr-only"> in a row</span>
    </span>}
  </section>;
}

/** Where the levels come from and what became of them; the condition is with the owner's review. */
export function SetupReading({ t }: { t: CoachTrade }) {
  const { label, ladder } = tradeReading(t);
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
      {label && <div className="font-medium">{label}</div>}
      {moves.length > 0 && <div className="text-muted-foreground">{moves.join(" · ")}</div>}
    </div>
    <AuditButton id={t.id} instrument={t.instrument || ""} />
  </div>;
}
