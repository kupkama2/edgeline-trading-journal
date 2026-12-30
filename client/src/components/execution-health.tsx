import { Link } from "wouter";
import type { Board } from "@shared/accounts";
import { executionHealth } from "@shared/execution-health";

export function ExecutionHealth({board}:{board?:Board}) {
  if (!board) return null;
  const rows=executionHealth(board);
  const alerts=rows.filter(r=>r.attention);
  if (!alerts.length) return null;
  return <details className="text-xs text-muted-foreground">
    <summary className="w-fit cursor-pointer rounded py-1 hover:text-foreground focus-visible:text-foreground">
      <span className="text-amber-500">{alerts.map(a=>a.name+" · "+a.status).join(" / ")}</span>
    </summary>
    <div className="flex flex-wrap gap-x-6 gap-y-1 py-1 tabular-nums">
      {rows.map(r=><span key={r.id}>{r.name} · {r.status} · {r.at ? new Date(r.at).toLocaleTimeString(undefined, { hourCycle: "h23" }) : "No reading"}</span>)}
      <Link href="/calls/accounts" className="text-primary hover:underline">Accounts →</Link>
    </div>
  </details>;
}
