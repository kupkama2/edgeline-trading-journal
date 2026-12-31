import { useEffect, useRef, type ReactNode } from "react";
import { useLayout } from "@/lib/layout";

/** Goes immediately after the row. The row stays visible and owns the toggle. */
export function TradeExpansion({ symbol, onClose, children }: {
  symbol: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const inline = useLayout().version === "v5";
  const panel = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    const body = panel.current;
    const row = body?.previousElementSibling;
    if (!body || !row) return;
    const trigger = row.matches("[aria-expanded]") ? row : row.querySelector("[aria-expanded]");
    if (!(trigger instanceof HTMLElement)) return;

    // Closing a tall chart above the newly selected row can move it off screen.
    // Leave the page alone if the row and a useful part of its chart are visible, and when the owner
    // didn't just open it: a trade that fills or closes moves to another section by itself.
    const { top, bottom } = row.getBoundingClientRect();
    const masthead = body.closest('[data-layout="focus"]')?.querySelector("header.masthead");
    const start = (masthead?.getBoundingClientRect().bottom ?? 0) + 8;
    const available = window.innerHeight - start;
    if (row.contains(document.activeElement) && (top < start || window.innerHeight - bottom < Math.min(440, available * .7))) {
      window.scrollBy({ top: top - start, behavior: "instant" });
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const at = event.target;
      if (!(at instanceof HTMLElement) || at.closest('[role="dialog"],[role="menu"]')) return;
      if (at.matches("input,textarea,select") || at.isContentEditable) {
        trigger.focus({ preventScroll: true });
        return;
      }
      if (body.querySelector('[data-drawing],[data-testid="drawing-settings"],[data-testid="terminal-level-picked"]')) return;
      trigger.focus({ preventScroll: true });
      close.current();
    };
    trigger.addEventListener("keydown", escape);
    body.addEventListener("keydown", escape);
    return () => {
      trigger.removeEventListener("keydown", escape);
      body.removeEventListener("keydown", escape);
    };
  }, [inline]);

  if (!inline) return <>{children}</>;
  return (
    <section ref={panel} aria-label={symbol + " trade details"} data-testid="trade-expansion" tabIndex={-1}
      className="outline-none min-w-0 border-t border-border/60 bg-background/40 p-2 sm:p-3">
      {children}
    </section>
  );
}
