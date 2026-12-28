import { fmtR } from "@shared/metrics";
import type { TradeWithTags } from "@shared/schema";
import { parseEntryContext } from "@shared/entry-context";
import { executionRead } from "@/lib/trade-evidence";
import { DrawingMatches } from "./drawing-matches";
import { num } from "./trade-shared";

export function ExecutionRead({trade}:{trade:TradeWithTags}) {
  const q = executionRead(trade);
  const c = parseEntryContext(trade.entryContext);
  const matches = c?.side === trade.direction ? c.setup?.drawings : undefined;
  if (!q && !matches?.length) return null;
  return <section className="space-y-1 text-xs tabular-nums text-muted-foreground" aria-label="Placement and execution">
    {q && <details>
      <summary className="cursor-pointer rounded py-1 hover:text-foreground focus-visible:text-foreground">
        Entry · {q.fillBps === 0 ? "as ordered" : Math.abs(q.fillBps).toFixed(1)+" bp "+(q.fillBps>0 ? "worse" : "better")}
        {q.management != null && " · management "+fmtR(q.management)}
      </summary>
      <div className="space-y-1 border-l pl-3 py-1">
        <p>Ticket {num(q.entry)}{q.repricedR !== 0 && " → revised "+num(q.limit)} → logged {num(q.logged)}</p>
        <p>Entry cost {fmtR(q.fillR,3)}{q.repricedR !== 0 && " · repricing "+fmtR(q.repricedR,3)} · before fees</p>
        {(q.stops>0 || q.targets>0) && <p>Stop changes {q.stops} · target changes {q.targets}</p>}
        {q.management != null && <p>Management compares gross R with keeping the original exits from the logged entry.</p>}
      </div>
    </details>}
    <DrawingMatches matches={matches}/>
  </section>;
}
