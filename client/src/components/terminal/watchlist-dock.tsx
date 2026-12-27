import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GripVertical, PanelRight, PanelsTopLeft } from "lucide-react";

type Point = { x: number; y: number };

function read(key: string): Point | null {
  try {
    const p = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Number.isFinite(p?.x) && Number.isFinite(p?.y)) return p;
  } catch { /* start docked */ }
  return null;
}

export function WatchlistDock({ storageKey, children }: {
  storageKey: string; children: (handle: ReactNode) => ReactNode;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const drag = useRef<Point | null>(null);
  const [at, setAt] = useState(() => read(storageKey));
  function clamp(p: Point) {
    const el = panel.current!, parent = el.parentElement!;
    return { x: Math.max(0, Math.min(p.x, parent.clientWidth - el.offsetWidth)),
      y: Math.max(0, Math.min(p.y, parent.clientHeight - Math.min(360, el.offsetHeight))) };
  }
  function keep(p: Point | null) {
    setAt(p);
    try { localStorage.setItem(storageKey,JSON.stringify(p)); } catch { /* session only */ }
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => setAt(p => {
      if (!p || !panel.current) return p;
      const next = clamp(p);
      return next.x === p.x && next.y === p.y ? p : next;
    }));
    observer.observe(panel.current!.parentElement!);
    observer.observe(panel.current!);
    return () => observer.disconnect();
  }, []);
  function position(e: React.PointerEvent) {
    const box = panel.current!.parentElement!.getBoundingClientRect();
    return clamp({x:e.clientX-box.left-drag.current!.x, y:e.clientY-box.top-drag.current!.y});
  }
  const Icon = at ? PanelRight : PanelsTopLeft;
  const action = at ? "Dock watchlist" : "Float watchlist";
  // The same handle until it moves: the watchlist is drawn anew when it gets another, and this renders on every tick.
  const handle = useMemo(() => <>
      <button type="button" className="touch-none cursor-grab rounded py-1 hover:bg-secondary hover:text-foreground active:cursor-grabbing"
        aria-label="Move watchlist" title="Drag or use arrow keys to move · double click to dock"
        onDoubleClick={() => keep(null)}
        onPointerDown={e => {
          if (e.button !== 0 || !e.isPrimary) return;
          const box = panel.current!.getBoundingClientRect();
          drag.current = { x:e.clientX-box.left, y:e.clientY-box.top };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={e => {
          if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
          setAt(position(e));
        }}
        onPointerUp={e => {
          if (!drag.current) return;
          const p = position(e);
          if (at || p.x !== panel.current!.offsetLeft || p.y) keep(p);
          drag.current = null;
        }}
        onLostPointerCapture={() => { drag.current = null; }}
        onKeyDown={e => {
          if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) return;
          e.preventDefault();
          const el = panel.current!;
          const step = e.shiftKey ? 60 : 12;
          keep(clamp({x:el.offsetLeft + (e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0),
            y:el.offsetTop + (e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0)}));
        }}><GripVertical size={13}/></button>
      <button type="button" className="rounded p-1 hover:bg-secondary hover:text-foreground" title={action} aria-label={action}
        onClick={() => keep(at ? null : clamp({x:panel.current!.offsetLeft-72,y:12}))}><Icon size={14}/></button>
    </>,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [at, storageKey]);
  return <div ref={panel} style={at ? {left:at.x, top:at.y} : undefined}
    className={at ? "absolute z-30 flex h-[min(360px,100%)] overflow-hidden rounded-lg border bg-card shadow-xl" : "flex shrink-0"}>
    {children(handle)}
  </div>;
}
