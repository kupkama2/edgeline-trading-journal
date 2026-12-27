/**
 * The floating bar over the chart: the owner's starred indicators, drawing tools and timeframes, one click each.
 * Drag it by its grip; where it sits is kept per account in this browser. Hidden while nothing is starred.
 */
import { useEffect, useRef, useState } from "react";
import { StudyButton } from "@/components/terminal/chart-controls";
import { GripVertical } from "lucide-react";
import { TOOLS } from "@/lib/draw-tools";
import { useToolHost } from "@/lib/favorites";
import { scopedKey } from "@/lib/scoped-storage";

const POS_KEY = () => scopedKey("edgeline.terminal.floating-bar.v1");

function readPos(): { x: number; y: number } {
  try {
    const v = JSON.parse(localStorage.getItem(POS_KEY()) ?? "null");
    if (v && Number.isFinite(v.x) && Number.isFinite(v.y)) return { x: v.x, y: v.y };
  } catch {
    /* default below */
  }
  // Below where the selected drawing's panel opens.
  return { x: 56, y: 60 };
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
  const drag = useRef<{ dx: number; dy: number; x: number; y: number } | null>(null);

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
  if (shown.length === 0) return null;

  const onDown = (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    drag.current = { dx: e.clientX - r.left, dy: e.clientY - r.top, x: pos.x, y: pos.y };
    (e.target as Element).setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    const parent = box.current?.offsetParent?.getBoundingClientRect();
    const me = box.current?.getBoundingClientRect();
    if (!d || !parent || !me) return;
    const x = Math.max(0, Math.min(parent.width - me.width, e.clientX - parent.left - d.dx));
    const y = Math.max(0, Math.min(parent.height - me.height, e.clientY - parent.top - d.dy));
    // Moved on the element itself while dragging: a render per pixel is what made it lag.
    d.x = x;
    d.y = y;
    box.current!.style.left = `${x}px`;
    box.current!.style.top = `${y}px`;
  };
  const onUp = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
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
      className="absolute z-20 flex items-center gap-0.5 rounded-md border border-border/70 bg-background/90 p-0.5 shadow-md backdrop-blur"
      // Placed on a bigger screen, it still shows on this one.
      style={{ left: `min(${pos.x}px, calc(100% - 80px))`, top: `min(${pos.y}px, calc(100% - 40px))` }}
      data-testid="floating-bar"
    >
      <span
        className="cursor-grab touch-none px-0.5 text-muted-foreground/60 active:cursor-grabbing"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        title="Drag"
        data-testid="floating-bar-grip"
      >
        <GripVertical className="h-3.5 w-3.5" />
      </span>
      {shown.map((s) => "description" in s && s.description ?
        <StudyButton key={s.id} label={s.label} description={s.description} on={s.on}
          testId={`floating-ind-${s.key}`} toggle={() => onIndicator(s.key)} /> : (
        <button
          key={s.id}
          type="button"
          onClick={() => {
            if (s.kind === "ind") onIndicator(s.key);
            else if (s.kind === "tool") host?.setTool(tool === s.key ? null : s.key);
            else onInterval(s.key);
          }}
          title={s.label}
          aria-pressed={s.on}
          className={`rounded px-1.5 py-0.5 text-[11px] ${
            s.on ? "bg-primary/15 text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground"
          } ${s.kind === "tf" ? "font-mono" : ""}`}
          data-testid={`floating-${s.id.replace(":", "-")}`}
        >
          {"Icon" in s && s.Icon ? <s.Icon className="h-3.5 w-3.5" /> : s.label}
        </button>
      ))}
    </div>
  );
}
