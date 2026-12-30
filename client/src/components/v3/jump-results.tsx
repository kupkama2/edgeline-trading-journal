import { useQuery } from "@tanstack/react-query";
import { coachIds, coachName, type CoachSource } from "@shared/call-sheet-view";
import { CommandGroup, CommandItem } from "@/components/ui/command";
import type { CallSheetData } from "@/lib/call-sheet";
import { PICK_MARKET } from "@/lib/market-tabs";
import { useAllTrades } from "@/lib/data";
import { SHEET_FUTURES, useHlSymbols, useTerminalStatus, useTerminalSymbols } from "@/lib/terminal";

type Hit = { label: string; href: string; detail: string; market?: string };

export function JumpResults({ query, terminal, calls, jump }: {
  query: string; terminal: boolean; calls: boolean; jump: (href: string) => void;
}) {
  const { data: trades } = useAllTrades();
  const status = useTerminalStatus(terminal);
  const rules = useTerminalSymbols(terminal ? status.data?.accounts[0]?.name ?? null : null);
  const hl = useHlSymbols(terminal);
  const { data: sheet } = useQuery<CallSheetData>({queryKey:["/api/call-sheet"], enabled:calls, staleTime:60_000});
  const sources: Record<string, CoachSource> = sheet?.meta.sources?.sources ?? {};
  const needle = query.trim().toLowerCase();
  const matches = (text: string) => text.toLowerCase().includes(needle);
  const group = (name: string, hits: Hit[]) => hits.length > 0 && (
    <CommandGroup heading={name}>
      {hits.slice(0, 7).map(h => <CommandItem key={h.href} value={`${h.label} ${h.detail} ${h.href}`} onSelect={() => { jump(h.href); if (h.market) window.dispatchEvent(new CustomEvent(PICK_MARKET, { detail: h.market })); }}>
        <span className="min-w-0 truncate" title={h.label}>{h.label}</span>
        <span className="ml-auto max-w-[52%] truncate pl-2 text-xs text-muted-foreground" title={h.detail}>{h.detail}</span>
      </CommandItem>)}
    </CommandGroup>
  );
  // A coin the Terminal opens on Binance is listed once, as that market.
  const binance = new Set((rules.data ?? []).map(r => r.symbol));
  const markets = terminal ? Array.from(new Set([
    ...(rules.data ?? []).map(r => r.symbol), ...(hl.data ?? []).filter(s => !binance.has(s + "USDT")), ...SHEET_FUTURES,
  ])).filter(matches).sort((a,b) => Number(b.toLowerCase() === needle) - Number(a.toLowerCase() === needle)) : [];
  return <>
    {group("Markets", markets.slice(0,7).map(symbol => ({label:symbol, market:symbol, href:"/terminal/" + encodeURIComponent(symbol), detail:binance.has(symbol) ? "Binance" : (SHEET_FUTURES as readonly string[]).includes(symbol) ? "Futures" : "Hyperliquid"})))}
    {calls && sheet && group("Coaches", coachIds({calls:sheet.calls, trades:sheet.trades, sources})
      .map(id => ({label:coachName({sources}, id), href:"/calls/coaches/" + encodeURIComponent(id), detail:id}))
      .filter(h => matches(h.label + " " + h.detail)))}
    {group("Journal", (trades ?? []).filter(t => matches(`${t.symbol} ${t.direction} #${t.id} ${t.status} ${t.entryTime.slice(0,10)}`))
      .sort((a,b) => Number(b.status === "open") - Number(a.status === "open") || b.entryTime.localeCompare(a.entryTime))
      .map(t => ({label:`${t.symbol} ${t.direction} #${t.id}`, href:"/trade/" + t.id, detail:`${t.status} · ${t.entryTime.slice(0,10)}`})))}
    {calls && sheet && group("Coach trades", sheet.trades.filter(t => matches(`${t.instrument} ${coachName({sources}, t.source)} ${t.id}`))
      .map(t => ({label:`${t.instrument} · ${coachName({sources}, t.source)}`, detail:t.id, href:"/calls/traders/" + encodeURIComponent("trade:" + t.id)})))}
  </>;
}
