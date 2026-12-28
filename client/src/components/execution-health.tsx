import { Link } from "wouter";
import type { Board } from "@shared/accounts";
import { executionHealth } from "@shared/execution-health";

export function ExecutionHealth({board}:{board?:Board}) {
  if (!board) return null;
  const rows=executionHealth(board,Date.now());
  if (!rows.length) return null;
  const alerts=rows.filter(r=>r.attention);
  return <details className="text-xs text-muted-foreground">
    <summary className="w-fit cursor-pointer rounded py-1 hover:text-foreground focus-visible:text-foreground">
      <span className={alerts.length ? "text-amber-500" : ""}>{alerts.length
        ? alerts.map(a=>a.name+" · "+a.status).join(" / ")
        : rows.length+" fresh account "+(rows.length===1 ? "reading" : "readings")}</span>
    </summary>
    <div className="flex flex-wrap gap-x-6 gap-y-1 py-1 tabular-nums">
      {rows.map(r=><span key={r.id}>{r.name} · {r.status} · {r.at ? new Date(r.at).toLocaleTimeString() : "No reading"}</span>)}
      <Link href="/calls/accounts" className="text-primary hover:underline">Accounts →</Link>
    </div>
  </details>;
}
