import type { DrawingMatch } from "@shared/entry-context";
import { num } from "@/components/trade-shared";

const date = (ms:number) => new Date(ms).toLocaleString(undefined, {month:"short",day:"numeric",hour:"2-digit",minute:"2-digit", hourCycle: "h23"});

/** Detail stays off the chart. Summary works by keyboard, mouse and touch. */
export function DrawingMatches({ matches }: { matches?: DrawingMatch[] }) {
  if (!matches?.length) return null;
  return <details className="text-[11px] tabular-nums text-muted-foreground">
    <summary className="w-fit cursor-pointer rounded py-1 hover:text-foreground focus-visible:text-foreground">
      {matches.length} {matches.length === 1 ? "drawing" : "drawings"} within 0.1%
    </summary>
    {matches.map((m,i) => <div key={i} className="grid gap-0.5 border-l pl-2 py-1">
      <span className="text-foreground">{m.label} · {num(m.price)} · {m.bps>0 ? "+" : ""}{m.bps.toFixed(1)} bp</span>
      <span>{date(m.since)}{m.until ? " → " + date(m.until) : ""}</span>
    </div>)}
  </details>;
}
