/**
 * The floating bar over the chart: the owner's starred indicators, drawing tools and timeframes, one click each.
 * Drag it by its grip; where it sits is kept per account in this browser. Hidden while nothing is starred.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { GripVertical } from "lucide-react";
import { TOOLS } from "@/lib/draw-tools";
import { barPosition, useToolHost } from "@/lib/favorites";
import { scopedKey } from "@/lib/scoped-storage";
import { letGo } from "@/components/terminal/watchlist";

const POS_KEY = () => scopedKey("edgeline.terminal.floating-bar.v1");

function readPos(): { x: number; y: number } | null {
  try {
    const v = JSON.parse(localStorage.getItem(POS_KEY()) ?? "null");
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) return { x: v.x, y: v.y };
  } catch {
    /* default below */
  }
  return null;
}

export function FloatingBar({
  items,
  indicators,
  onIndicator,
  interval,
  onInterval,
}: {
  items: string[];
  indicators: { key: string; label: string; description?: string; on: boolean }[];
  onIndicator: (key: string) => void;
  interval: string;
  onInterval: (tf: string) => void;
}) {
  const host = useToolHost();
  const [tool, setTool] = useState<string | null>(() => host?.tool() ?? null);
  useEffect(() => {
    setTool(host?.tool() ?? null);
    return host?.on("tool", (k) => setTool(k));
  }, [host]);

  const [pos, setPos] = useState(readPos);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ dx: number; dy: number; x: number; y: number; moved?: boolean } | null>(null);

  const shown = items
    .map((id) => {
      const [kind, key] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
      if (kind === "ind") {
        const ind = indicators.find((i) => i.key === key);
        return ind && { id, kind, key, label: ind.label, description: ind.description, on: ind.on };
      }
      if (kind === "tool") {
        const t = TOOLS.find((t) => t.kind === key);
        return t && host && { id, kind, key, label: t.label, Icon: t.Icon, on: tool === key };
      }
      if (kind === "tf") return { id, kind, key, label: key, on: interval === key };
      return null;
    })
    .filter((x): x is NonNullable<typeof x> => !!x);
  // The saved location may come from a wider chart or a shorter list of favourites.
  // Keep the entire bar in reach without overwriting the preferred position on resize.
  const visible = shown.length > 0;
  const readStarred = shown.some(item => item.id === "ind:read");
  useLayoutEffect(() => {
    const bar = box.current;
    const chart = bar?.offsetParent;
    if (!bar || !chart) return;
    const place = () => {
      if (drag.current) return;
      const { x, y } = barPosition(chart.getBoundingClientRect(), bar.getBoundingClientRect(), pos, readStarred);
      bar.style.left = `${x}px`;
      bar.style.top = `${y}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(bar);
    observer.observe(chart);
    return () => observer.disconnect();
  }, [pos, visible, readStarred]);
  if (!visible) return null;

  const onDown = (e: React.PointerEvent) => {
    const bar = box.current;
    if (!bar || e.button !== 0) return;
    const r = bar.getBoundingClientRect();
    drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, x: bar.offsetLeft, y: bar.offsetTop };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const parent = box.current?.offsetParent?.getBoundingClientRect();
    const me = box.current?.getBoundingClientRect();
    if (!d || !parent || !me) return;
    const { x, y } = barPosition(parent, me, { x: e.clientX - parent.left - d.dx, y: e.clientY - parent.top - d.dy }, readStarred);
    // Moved on the element itself while dragging: a render per pixel is what made it lag.
    d.moved ||= x !== d.x || y !== d.y;
    d.x = x;
    d.y = y;
    box.current!.style.left = `${x}px`;
    box.current!.style.top = `${y}px`;
  };
  const onUp = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    // A press without a move keeps no place: the bar may be squeezed just now, or never have been moved.
    if (!d.moved) return;
    setPos({ x: d.x, y: d.y });
    try {
      localStorage.setItem(POS_KEY(), JSON.stringify({ x: d.x, y: d.y }));
    } catch {
      /* kept for this visit only */
    }
  };

  return (
    <div
      ref={box}
      role="group"
      aria-label="Chart favourites"
      className="absolute z-20 flex w-max max-w-full items-center rounded-md border border-border bg-background px-0.5 shadow-sm"
      data-testid="floating-bar"
    >
      <span
        className="grid w-5 shrink-0 cursor-grab touch-none self-stretch place-items-center text-muted-foreground/80 hover:text-foreground active:cursor-grabbing max-sm:w-6"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        title="Drag"
        data-testid="floating-bar-grip"
      >
        <GripVertical className="h-3.5 w-3.5" />
      </span>
      <span className="mx-0.5 h-4 w-px shrink-0 bg-border" aria-hidden />
      <div className="flex min-w-0 overflow-x-auto [scrollbar-width:thin]">
        {shown.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={(e) => {
              // Space goes back to the watchlist after a click, not to this button.
              if (e.detail) letGo();
              if (s.kind === "ind") onIndicator(s.key);
              else if (s.kind === "tool") host?.setTool(tool === s.key ? null : s.key);
              else onInterval(s.key);
            }}
            aria-label={s.label}
            title={"description" in s ? s.description : s.kind === "tool" ? s.label : undefined}
            aria-pressed={s.on}
            className={`chart-toggle h-8 min-w-8 shrink-0 whitespace-nowrap px-1.5 text-xs font-medium max-sm:h-9 max-sm:min-w-9 ${s.kind === "tf" ? "font-mono" : ""}`}
            data-testid={`floating-${s.id.replace(":", "-")}`}
          >
            {"Icon" in s && s.Icon ? <s.Icon className="size-4" /> : s.label}
          </button>
        ))}
      </div>
    </div>
  );
}
