import { useRef, useState, type ReactNode } from "react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { SymbolIcon } from "@/components/symbol-icon";
import { useLayout } from "@/lib/layout";

// Only the frame is shared. Each venue keeps its own chart, permissions and actions.
export function TradeDrawer({ symbol, side, source, facts, onClose, children }: {
  symbol: string; side?: string | null; source: string; facts?: ReactNode; onClose: () => void;
  children: ReactNode;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  if (useLayout().version !== "v5") return <>{children}</>;
  return <Sheet open onOpenChange={open => { if (!open) onClose(); }}>
    <SheetContent side="center" onOpenAutoFocus={event => {
      // Opening the drawer must not prime a management action for the next Enter.
      event.preventDefault();
      title.current?.focus();
    }} onCloseAutoFocus={event => {
      event.preventDefault();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    }} onEscapeKeyDown={event => {
      const at = event.target as HTMLElement | null;
      // Escape leaves the field first, and what is typed in it stays.
      if (at?.matches?.("input,textarea,select,[contenteditable=true]")) {
        event.preventDefault();
        at.blur();
        title.current?.focus();
      } else if (body.current?.querySelector('[data-drawing],[data-testid="drawing-settings"],[data-testid="terminal-level-picked"]')) {
        // The chart is in the middle of something: its own Escape ends that, and the drawer stays.
        event.preventDefault();
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      }
    }} aria-describedby={undefined} className="flex w-full flex-col gap-0 p-0 sm:max-w-[min(94vw,1200px)]" data-testid="trade-drawer">
      <SheetTitle ref={title} tabIndex={-1} className="outline-none shrink-0 flex flex-wrap items-center gap-2 border-b border-border py-3 pl-4 pr-12 text-base">
        <SymbolIcon symbol={symbol} size={24} />
        {symbol}
        <span className="text-sm font-normal capitalize">{side}</span>
        <span className="text-xs font-normal text-muted-foreground">{source}</span>
        {facts && <span className="flex flex-wrap items-baseline gap-3 text-sm font-normal tabular-nums sm:ml-auto">{facts}</span>}
      </SheetTitle>
      <div ref={body} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:p-4">
        {children}
      </div>
    </SheetContent>
  </Sheet>;
}
