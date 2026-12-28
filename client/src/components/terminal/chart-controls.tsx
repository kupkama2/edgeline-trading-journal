import { useState } from "react";
import { Portal } from "@radix-ui/react-tooltip";
import { Bell, Eye, EyeOff, Keyboard, type LucideIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { shortcutList } from "@/lib/chart-keys";
import { useRules } from "@/lib/terminal-rules";
import type { AlertFeed } from "@shared/telegram-text";
import { usePriceAlerts } from "@/lib/terminal-hl";
import { num } from "@/components/trade-shared";

const tool = "rounded p-1 text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground focus-visible:ring-1 focus-visible:ring-primary";
export function StudyButton({ label, description, on, toggle, icon: Icon, testId }: {
  label: string; description: string; on: boolean; toggle: () => void; icon?: LucideIcon; testId: string;
}) {
  const EyeIcon = on ? EyeOff : Eye;
  const detail = <><strong className="font-medium">{label}</strong>
    <p className="mt-1 text-muted-foreground">{description}</p></>;
  return <Popover>
    <Tooltip delayDuration={100}>
      <TooltipTrigger asChild>
        <PopoverTrigger asChild>
          <button type="button" aria-label={label + (on ? " · shown" : " · hidden")} data-testid={testId}
            className={tool+" relative text-[11px] "+(on ? "text-foreground" : "opacity-60 hover:opacity-100")}>
            {Icon ? <Icon size={15}/> : label}
            {!on && <span aria-hidden className="absolute inset-x-0 top-1/2 -rotate-45 border-t border-current"/>}
          </button>
        </PopoverTrigger>
      </TooltipTrigger>
      <Portal><TooltipContent side="bottom" className="max-w-60 text-xs">{detail}</TooltipContent></Portal>
    </Tooltip>
    <PopoverContent className="w-60 p-3 text-xs">
      {detail}
      <button type="button" className="mt-2 flex w-full items-center gap-2 rounded bg-secondary px-2 py-1.5 hover:text-primary" onClick={toggle}>
        <EyeIcon size={14}/>{on ? "Hide" : "Show"} {label}
      </button>
    </PopoverContent>
  </Popover>;
}

function AlertList({ choose, current }: { choose: (coin: string, feed: AlertFeed) => void; current: string | null }) {
  const prices = usePriceAlerts(), rules = useRules();
  const rows = [
    ...(prices.data?.alerts ?? []).map(a => ({ key:"p"+a.id, coin:a.coin, feed:a.feed,
      label: a.coin+" "+(a.side === "above" ? "↑ " : "↓ ")+num(a.price)+(a.closeTf ? " · "+a.closeTf+" close" : ""), text:a.text })),
    ...(rules.data?.rules ?? []).filter(r => r.status === "live" && r.kind === "fib_alert")
      .map(r => ({key:"f"+r.id, coin:r.coin, feed:"hyperliquid" as const, label:r.line, text:"Fib"})),
  ].sort((a,b) => Number(b.coin === current)-Number(a.coin === current));
  return <div className="space-y-1">
    <strong className="block p-1 font-medium">Price &amp; Fib alerts</strong>
    {(prices.isError || rules.isError) ? <p role="status">Some alerts unavailable</p> :
      prices.isPending || rules.isPending ? <p role="status">Loading…</p> : !rows.length && <p className="p-1 text-muted-foreground">No active alerts</p>}
    {(prices.data?.telegram === false || rules.data?.telegram === false) && <p className="p-1 text-amber-500">Telegram disconnected</p>}
    {rows.map(r => <button type="button" key={r.key} onClick={() => choose(r.coin, r.feed)} title={r.text || r.label}
      className="flex w-full items-center gap-3 rounded px-1 py-1.5 text-left hover:bg-secondary">
      <span className="tabular-nums">{r.label}</span><span className="ml-auto max-w-[42%] truncate text-muted-foreground">{r.text}</span>
    </button>)}
  </div>;
}

export function TerminalUtilities({ choose, current }: {choose: (coin: string, feed: AlertFeed) => void; current: string | null}) {
  const [open, setOpen] = useState(false);
  return <>
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><button type="button" className={tool} title="Price & Fib alerts" aria-label="Price and Fib alerts"><Bell size={15}/></button></PopoverTrigger>
      <PopoverContent align="end" className="max-h-[55vh] w-80 max-w-[95vw] overflow-auto p-2 text-xs">
        <AlertList current={current} choose={(coin, feed) => { setOpen(false); choose(coin, feed); }}/>
      </PopoverContent>
    </Popover>
    <Popover>
      <PopoverTrigger asChild><button type="button" className={tool+" hidden sm:block"} title="Keyboard shortcuts" aria-label="Keyboard shortcuts"><Keyboard size={16}/></button></PopoverTrigger>
      <PopoverContent align="end" className="max-h-[70vh] w-80 overflow-y-auto p-3 text-xs">
        {shortcutList(true, true).map(([key,label]) => <div key={key} className="grid grid-cols-[7rem_1fr] py-1">
          <kbd className="text-muted-foreground">{key}</kbd><span>{label}</span>
        </div>)}
      </PopoverContent>
    </Popover>
  </>;
}
