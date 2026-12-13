/**
 * A card that pops up from the bottom of the window, as the chat does: a pill while folded, a card once opened,
 * folded again from its header or Escape. What it holds stays mounted while folded (the trades draw on the chart
 * from inside it). Remembered open or folded.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { scopedKey } from "@/lib/scoped-storage";
import { useFloating } from "@/components/floating-window";

export function useDockOpen(id: string): [boolean, (v: boolean) => void] {
  const key = scopedKey(`edgeline.dock.${id}.v1`);
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key) === "1";
    } catch {
      return false;
    }
  });
  const set = useCallback(
    (v: boolean) => {
      setOpen(v);
      try {
        localStorage.setItem(key, v ? "1" : "0");
      } catch {
        /* remembered only where storage works */
      }
    },
    [key],
  );
  return [open, set];
}

export function BottomDock({
  id,
  label,
  icon,
  count,
  open,
  onOpen,
  at,
  atPhone = "",
  children,
}: {
  id: string;
  label: string;
  icon: ReactNode;
  /** Shown beside the label on the pill. */
  count?: number;
  open: boolean;
  onOpen: (v: boolean) => void;
  /** Where the pill and the card stand on the bottom edge: a Tailwind left offset. */
  at: string;
  /** The pill's place on a phone, where the cards take the whole width: a Tailwind max-sm left offset. */
  atPhone?: string;
  children: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && onOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpen]);
  const fl = useFloating(id);
  const ease = "transition-[opacity,transform,visibility] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none";
  return (
    <>
      <div
        {...fl.card}
        className={`fixed z-[55] flex origin-bottom-left flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl ${fl.floating ? "" : `bottom-[calc(0.75rem+env(safe-area-inset-bottom))] max-h-[min(560px,calc(100dvh-6rem))] w-[min(440px,calc(100vw-1.5rem))] max-sm:left-3 ${at}`} ${ease} ${
          open ? "visible translate-y-0 scale-100 opacity-100" : "pointer-events-none invisible translate-y-3 scale-[0.97] opacity-0"
        }`}
        role="dialog"
        aria-label={label}
        aria-hidden={!open}
        data-testid={`dock-${id}`}
      >
        <div className="flex shrink-0 items-center border-b border-border/60 pr-1">
          <button type="button" onClick={() => onOpen(false)} data-drag-handle className="flex min-w-0 flex-1 cursor-grab items-center gap-2 px-3 py-2 text-left text-[13px] font-medium active:cursor-grabbing" title="Click to fold · drag to move, drop on the bottom edge to dock" data-testid={`dock-${id}-fold`}>
            {icon}
            {label}
            <ChevronDown className="ml-auto h-4 w-4 text-muted-foreground" />
          </button>
          {fl.dockButton}
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>
        {fl.extras}
      </div>
      <button
        type="button"
        onClick={() => onOpen(true)}
        className={`fixed bottom-[calc(0.75rem+env(safe-area-inset-bottom))] z-[55] flex h-11 items-center gap-2 rounded-full border border-border bg-card px-4 text-sm font-medium shadow-lg hover:-translate-y-0.5 hover:border-primary/50 ${at} ${atPhone} ${ease} ${open ? "pointer-events-none translate-y-2 scale-90 opacity-0" : "translate-y-0 scale-100 opacity-100"}`}
        tabIndex={open ? -1 : 0}
        aria-hidden={open}
        data-testid={`dock-${id}-open`}
      >
        {icon}
        {label}
        {count != null && count > 0 && <span className="text-muted-foreground">{count}</span>}
      </button>
    </>
  );
}
