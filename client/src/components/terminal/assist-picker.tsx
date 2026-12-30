import { useState } from "react";
import { num } from "@/components/trade-shared";
import type { AssistPick } from "./retracement-assist";

type Point = { x: number; y: number; time: number; price: number };

/** A separate surface absorbs the pick, including both ends of a range.
 * It never dispatches a chart click to a resting stop, drawing or ticket. */
export function AssistPicker({ pick, locate }: {
  pick: AssistPick;
  locate: (x: number,y: number) => Point | null;
}) {
  const [point,setPoint] = useState<Point | null>(null);
  const at = (e: React.MouseEvent) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return locate(e.clientX-rect.left,e.clientY-rect.top);
  };
  return <div className="absolute inset-0 z-30 touch-none cursor-crosshair"
    data-testid="assist-pick"
    onContextMenu={e => {e.preventDefault(); pick.cancel();}}
    onPointerMove={e => setPoint(at(e))} onPointerLeave={() => setPoint(null)}
    onClick={e => {
      const p = at(e);
      if (p) pick.choose(p.time,p.price);
    }}>
    {point && <div className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute inset-y-0 border-l border-dashed border-foreground/60" style={{left:point.x}}/>
      <div className="absolute inset-x-0 border-t border-dashed border-foreground/60" style={{top:point.y}}/>
      <div className="absolute rounded bg-foreground px-1.5 py-0.5 text-[11px] tabular-nums text-background"
        style={{left:"clamp(0px, "+(point.x-70)+"px, 100% - 166px)",top:point.y > 55 ? point.y-32 : point.y+12}}>
        {new Date(point.time).toLocaleString(undefined,{month:"short",day:"numeric",hour:"2-digit",minute:"2-digit", hourCycle: "h23"})} · {num(point.price)}
      </div>
    </div>}
    <div className="absolute left-1/2 top-1 flex w-max max-w-full -translate-x-1/2 cursor-default items-center gap-2 rounded border bg-card px-2 py-1 text-xs shadow"
      onClick={e => e.stopPropagation()}>
      <span role="status">{pick.prompt}</span>
      <button type="button" className="text-primary" onClick={pick.cancel}>Cancel</button>
    </div>
  </div>;
}
