/**
 * A docked card (the chat, the trades, the news) that can be taken off its dock: dragged by its header it floats
 * where it is dropped, over the chart too, and is resized from its corner; dropped on the bottom edge of the window
 * it docks again. Where it floats is remembered per card. The last one touched stands in front. Phones keep the dock.
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties, type MouseEvent as RMouseEvent, type PointerEvent as RPointerEvent } from "react";
import { PanelBottom } from "lucide-react";
import { scopedKey } from "@/lib/scoped-storage";

type Rect = { x: number; y: number; w: number; h: number };
const MIN_W = 280;
const MIN_H = 180;
/** How near the bottom edge a drop docks the card. */
const DOCK_PX = 56;
let front = 0;

const phoneNow = () => typeof window !== "undefined" && window.matchMedia?.("(max-width: 639px)").matches;
/** Kept whole on screen. */
const clamp = (r: Rect): Rect => {
  const w = Math.max(MIN_W, Math.min(r.w, window.innerWidth - 16));
  const h = Math.max(MIN_H, Math.min(r.h, window.innerHeight - 16));
  return { w, h, x: Math.max(8, Math.min(r.x, window.innerWidth - w - 8)), y: Math.max(8, Math.min(r.y, window.innerHeight - h - 8)) };
};

export function useFloating(id: string) {
  const key = scopedKey(`edgeline.float.${id}.v1`);
  const [rect, setRect] = useState<Rect | null>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? "null");
      return v && [v.x, v.y, v.w, v.h].every((n) => typeof n === "number" && isFinite(n)) ? v : null;
    } catch {
      return null;
    }
  });
  const live = useRef(rect);
  live.current = rect;
  const save = useCallback(
    (r: Rect | null) => {
      setRect(r);
      try {
        localStorage.setItem(key, JSON.stringify(r));
      } catch {
        /* this visit only */
      }
    },
    [key],
  );
  const [phone, setPhone] = useState(phoneNow);
  useEffect(() => {
    const q = window.matchMedia?.("(max-width: 639px)");
    if (!q) return;
    const on = () => setPhone(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);
  // Back on screen after the window got smaller.
  useEffect(() => {
    const on = () => live.current && setRect(clamp(live.current));
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  const [z, setZ] = useState(0);
  const [dockHint, setDockHint] = useState(false);
  const dragged = useRef(false);
  const floating = !phone && rect != null;

  /** A gesture from the header moves it, from the corner resizes it; anything else only brings it to the front. */
  const onPointerDown = (e: RPointerEvent<HTMLElement>) => {
    setZ(++front);
    if (phone || e.button !== 0) return;
    const t = e.target as HTMLElement;
    const resize = !!t.closest("[data-float-resize]");
    if (!resize && (!t.closest("[data-drag-handle]") || t.closest("input,select,textarea,[data-no-drag]"))) return;
    const card = e.currentTarget.getBoundingClientRect();
    const r0: Rect = { x: card.left, y: card.top, w: card.width, h: card.height };
    const sx = e.clientX;
    const sy = e.clientY;
    dragged.current = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!dragged.current && Math.hypot(dx, dy) < 5) return;
      dragged.current = true;
      ev.preventDefault();
      if (resize) return setRect(clamp({ ...r0, w: r0.w + dx, h: r0.h + dy }));
      setRect(clamp({ ...r0, x: r0.x + dx, y: r0.y + dy }));
      setDockHint(window.innerHeight - ev.clientY < DOCK_PX);
    };
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      setDockHint(false);
      if (!dragged.current) return;
      save(!resize && window.innerHeight - ev.clientY < DOCK_PX ? null : live.current);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  /** The click that ends a drag is not a click on the header (which folds the card). */
  const onClickCapture = (e: RMouseEvent) => {
    if (!dragged.current) return;
    dragged.current = false;
    e.stopPropagation();
    e.preventDefault();
  };
  const style: CSSProperties | undefined = floating ? { left: rect!.x, top: rect!.y, width: rect!.w, height: rect!.h, bottom: "auto", right: "auto", maxHeight: "none", zIndex: 60 + z } : z ? { zIndex: 55 + z } : undefined;
  return {
    floating,
    /** Spread on the card. */
    card: { onPointerDown, onClickCapture, style, "data-floating": floating ? "1" : undefined },
    /** Drawn inside the card: the resize corner while floating, and the dock target while a drag nears the bottom. */
    extras: (
      <>
        {floating && (
          <span data-float-resize className="absolute bottom-0 right-0 z-10 h-4 w-4 cursor-nwse-resize" title="Resize" data-testid={`float-${id}-resize`}>
            <svg viewBox="0 0 16 16" className="h-4 w-4 text-muted-foreground/60">
              <path d="M14 6v8H6M14 10v4h-4" fill="none" stroke="currentColor" strokeWidth="1.2" />
            </svg>
          </span>
        )}
        {dockHint && <span className="pointer-events-none fixed inset-x-3 bottom-3 z-[80] h-11 rounded-xl border-2 border-dashed border-primary/70 bg-primary/10" data-testid="float-dock-hint" />}
      </>
    ),
    dock: () => save(null),
    /** While it floats, in its header: puts it back where it was docked, at its own size. */
    dockButton: floating ? (
      <button
        type="button"
        data-no-drag
        onClick={(e) => {
          e.stopPropagation();
          save(null);
        }}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
        title="Put back in its place"
        aria-label="Put back in its place"
        data-testid={`float-${id}-dock`}
      >
        <PanelBottom className="h-4 w-4" />
      </button>
    ) : null,
  };
}
