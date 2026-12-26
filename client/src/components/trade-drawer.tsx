import { useRef, type ReactNode } from "react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { SymbolIcon } from "@/components/symbol-icon";
import { useLayout } from "@/lib/layout";

// Only the frame is shared. Each venue keeps its own chart, permissions and actions.
export function TradeDrawer({ symbol, side, source, onClose, children }: {
  symbol: string; side?: string | null; source: string; onClose: () => void;
  children: ReactNode;
}) {
  const title = useRef<HTMLHeadingElement>(null);
  if (useLayout().version !== "v5") return <>{children}</>;
  return <Sheet open onOpenChange={open => { if (!open) onClose(); }}>
    <SheetContent onOpenAutoFocus={event => {
      // Opening the drawer must not prime a management action for the next Enter.
      event.preventDefault();
      title.current?.focus();
    }} aria-describedby={undefined} className="flex w-full flex-col gap-0 p-0 sm:max-w-[min(94vw,1080px)]" data-testid="trade-drawer">
      <SheetTitle ref={title} tabIndex={-1} className="outline-none flex flex-wrap items-center gap-2 border-b border-border py-3 pl-4 pr-12 text-base">
        <SymbolIcon symbol={symbol} size={24} />
        {symbol}
        <span className="text-sm font-normal capitalize">{side}</span>
        <span className="text-xs font-normal text-muted-foreground">{source}</span>
      </SheetTitle>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:p-4">
        {children}
      </div>
    </SheetContent>
  </Sheet>;
}
