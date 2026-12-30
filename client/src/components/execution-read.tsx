import type { TradeWithTags } from "@shared/schema";
import { parseEntryContext } from "@shared/entry-context";
import { executionRead } from "@/lib/trade-evidence";
import { DrawingMatches } from "./drawing-matches";
import { num } from "./trade-shared";

/** What a price difference cost: plus is worse, so it is said in words. */
const inR = (r:number) => r === 0 ? "as ordered" : Math.abs(r).toFixed(3)+"R "+(r>0 ? "worse" : "better");

export function ExecutionRead({trade}:{trade:TradeWithTags}) {
  const q = executionRead(trade);
  const c = parseEntryContext(trade.entryContext);
  const matches = c?.side === trade.direction ? c.setup?.drawings : undefined;
  if (!q && !matches?.length) return null;
  return <section className="space-y-1 text-xs tabular-nums text-muted-foreground" aria-label="Placement and execution">
    {q && <details>
      <summary className="cursor-pointer rounded py-1 hover:text-foreground focus-visible:text-foreground">
        Entry · {q.fillBps === 0 ? "as ordered" : Math.abs(q.fillBps).toFixed(1)+" bp "+(q.fillBps>0 ? "worse" : "better")}
      </summary>
      <div className="space-y-1 border-l pl-3 py-1">
        <p>Ticket {num(q.entry)}{q.repricedR !== 0 && " → revised "+num(q.limit)} → logged {num(q.logged)}</p>
        <p>Fill {inR(q.fillR)}{q.repricedR !== 0 && " · repricing "+inR(q.repricedR)} · before fees</p>
        {(q.stops>0 || q.targets>0) && <p>Stop changes {q.stops} · target changes {q.targets}</p>}
      </div>
    </details>}
    <DrawingMatches matches={matches}/>
  </section>;
}
