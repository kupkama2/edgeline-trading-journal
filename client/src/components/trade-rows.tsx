import { Link } from "wouter";
import { parseTerminalRef } from "@shared/terminal";
import { EntryGap, TradeRange } from "@/components/trade-range";
import { useLayout } from "@/lib/layout";
/**
 * A trade waiting for a fill, as one row. (Open and closed rows are in trade-rows-v2.tsx.)
 */
import { SymbolIcon } from "@/components/symbol-icon";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { ArrowDownRight, ArrowUpRight, CheckCircle2, Pencil, X } from "lucide-react";
import { useUpdateTrade } from "@/lib/data";
import type { TradeWithTags } from "@shared/schema";
import { num } from "@/components/trade-shared";
import { maskIfQuote } from "@shared/redact";

/* ============================== trade rows ============================ */

/** Resting this long without filling, an order is probably a stale decision. */
const STALE_PENDING_DAYS = 3;

/**
 * A resting order that has not filled. It carries no risk yet, so there is no
 * R:R or P&L to show — what matters is what is still missing before it can go
 * live, which is what the row surfaces.
 */
export function PendingTradeRow({
  mark,
  expanded,
  onSelect,
  t,
  onEdit,
  onResolve,
}: {
  mark?: number;
  expanded?: boolean;
  onSelect?: () => void;
  t: TradeWithTags;
  onEdit: () => void;
  onResolve: () => void;
}) {
  const focus = useLayout().version === "v5";
  const terminal = parseTerminalRef(t.terminal);
  const updateTrade = useUpdateTrade();
  const { toast } = useToast();
  // The stop is what is owed; a missing target is filled in as 1R.
  const needsRisk = t.initialStop == null;
  const needsRationale = !focus && !t.rationale?.trim();

  async function markFilled() {
    try {
      await updateTrade.mutateAsync({ id: t.id, trade: { status: "open" } });
      toast({ title: `${t.symbol} is now open` });
    } catch (err: any) {
      // The server enforces stop+target on the merged row, so this is the
      // authoritative check — surface its reason rather than pre-guessing.
      toast({
        title: "Add a stop first",
        description: String(err?.message ?? err).slice(0, 160),
        variant: "destructive",
      });
    }
  }
  const Summary = onSelect ? "button" : "div";
  return (
    <Card className="min-w-0 p-3" data-testid={`row-pending-${t.id}`}>
      <div className={`flex items-center gap-2 ${focus ? "flex-wrap" : ""}`}>
        <Summary type={onSelect ? "button" : undefined} aria-expanded={expanded} onClick={onSelect}
          className={onSelect ? "flex min-w-0 flex-1 basis-full sm:basis-52 items-center gap-2 rounded text-left hover:bg-secondary/50 aria-expanded:bg-secondary/50" : "contents"}>
          {t.direction === "long" ? (
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-gain" />
          ) : (
            <ArrowDownRight className="h-3.5 w-3.5 shrink-0 text-loss" />
          )}
          <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-xs font-semibold"><SymbolIcon symbol={t.symbol} size={14} />{t.symbol}</span>
          {focus ? <span className={onSelect ? "flex min-w-0 flex-1 items-center gap-2" : "order-last flex basis-full items-center gap-2"}>
            <TradeRange mark={mark} order={t.entryPrice} stop={t.initialStop} target={t.targetSource === "default" ? null : t.initialTarget} short={t.direction === "short"} />
            <EntryGap entry={t.entryPrice} mark={mark} />
          </span> : (
          <span className="min-w-0 truncate font-mono text-[12px] text-muted-foreground">
            {maskIfQuote(t.sizeUnit, String(t.size))}
            {t.sizeUnit === "quote" ? " USD" : ""} @ {num(t.entryPrice)}
          </span>)}
        </Summary>
        {/* A resting order that has sat for days is usually a decision nobody
            made: the level is gone, or the idea is. Age is only worth showing
            once it becomes a question. */}
        {(() => {
          const days = Math.floor(
            (Date.now() - new Date(t.entryTime).getTime()) / 86400000,
          );
          if (!isFinite(days) || days < STALE_PENDING_DAYS) return null;
          return (
            <Badge
              variant="outline"
              className="border-amber-500/40 text-[11px] font-normal text-amber-500"
              title="This order has been resting a while — still valid, or should it be cancelled?"
              data-testid={`badge-stale-${t.id}`}
            >
              {days}d old — still valid?
            </Badge>
          );
        })()}
        {focus && onSelect && !expanded ? null : focus && terminal ? (
          <Link className="ml-auto shrink-0 text-xs hover:underline" href={terminal.venue === "binance"
            ? "/terminal/" + [terminal.symbol, terminal.account, terminal.positionSide].map(encodeURIComponent).join("/")
            : "/terminal"}>Open Terminal</Link>
        ) : <>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-7 shrink-0 px-2 text-[12px]"
          onClick={onEdit}
          data-testid={`button-fill-${t.id}`}
        >
          <Pencil className="mr-1 h-3 w-3" />
          Fill in
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
          onClick={onResolve}
          aria-label="Never filled"
          data-testid={`button-resolve-pending-${t.id}`}
        >
          <X className="h-3.5 w-3.5" />
        </Button>
        </>}
      </div>
      {!(focus && (terminal || (onSelect && !expanded))) && <div className="mt-1.5 flex flex-wrap gap-1.5 pl-5">
        {needsRisk && (
          <Badge variant="outline" className="text-[11px] font-normal">
            needs stop
          </Badge>
        )}
        {needsRationale && (
          <Badge variant="outline" className="text-[11px] font-normal">
            needs rationale
          </Badge>
        )}
        {!focus && !needsRisk && !needsRationale && (
          <Badge variant="secondary" className="text-[11px] font-normal">
            ready
          </Badge>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-6 px-2 text-[11px]"
          onClick={markFilled}
          disabled={updateTrade.isPending}
          data-testid={`button-mark-filled-${t.id}`}
        >
          <CheckCircle2 className="mr-1 h-3 w-3" />
          Mark filled
        </Button>
      </div>}
    </Card>
  );
}

