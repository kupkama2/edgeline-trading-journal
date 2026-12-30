import { useEffect, useReducer } from "react";
import type { DrawingManager } from "lightweight-charts-drawing";
import { Bell } from "lucide-react";
import { bandName } from "@shared/terminal-rules";
import { drawingAlerts, useRules } from "@/lib/terminal-rules";
import { num } from "@/components/trade-shared";

const date = (seconds: number) => new Date(seconds * 1000).toLocaleString(undefined,
  {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit", hourCycle: "h23"});

// Subscribe only while inspecting. Reading a drawing must never create a server rule.
export function FibInspector({ dm, coin }: { dm: DrawingManager; coin?: string }) {
  const [, refresh] = useReducer(n => n+1, 0);
  useEffect(() => dm.on("change", refresh), [dm]);
  const query = useRules(!!coin);
  const rules = coin ? query.data?.rules : undefined;
  const rows = dm.drawings().flatMap(d => {
    if (d.kind !== "fib-retracement" || d.points.length < 2) return [];
    const [a,b] = d.points;
    const alerts = drawingAlerts(rules,coin,d.id);
    return [<button type="button" key={d.id} onClick={() => dm.select([d.id])}
      title={date(Number(a.time))+" → "+date(Number(b.time))+" · Select drawing"}
      className="flex w-full flex-wrap items-center gap-x-2 rounded px-2 py-1 text-left hover:bg-secondary focus-visible:bg-secondary">
      <span className="text-muted-foreground">{date(Number(a.time))}</span>
      <span>{num(a.price)} → {num(b.price)}</span>
      {alerts.length > 0 && <span className="flex items-center gap-1 text-primary"><Bell aria-label="Alert" size={11}/>
        {alerts.map(r => bandName(r.params.from,r.params.to)).join(", ")}</span>}
    </button>];
  });
  if (!rows.length) return null;
  return <div className="absolute bottom-36 left-2 z-20 max-h-[30%] max-w-[85%] overflow-auto rounded-md border bg-card/95 text-[11px] tabular-nums shadow">
    <div className="px-2 py-1 text-muted-foreground">Drawn Fibs · {rows.length}{coin && (query.isError ? " · Alerts unavailable" : query.isPending ? " · Checking alerts…" : "")}</div>
    {rows}
  </div>;
}
