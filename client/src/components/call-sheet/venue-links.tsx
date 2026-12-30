import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { CallItem, CoachTrade } from "@shared/call-sheet-view";
import { candidate, forCall, journalVenue, tradeOrigin, venueLabel, venueWords, type VenueRecord } from "@shared/call-venues";
import { usePublicMode } from "@/lib/public-mode";
import { useAllTrades } from "@/lib/data";
import { apiRequest, queryClient } from "@/lib/queryClient";
import type { SessionResponse } from "@/components/login-gate";

const url = "/api/call-sheet/venue-links";
const link = "text-primary hover:underline focus-visible:underline";
const empty: VenueRecord[] = [];

// Refresh once at page level. Private evidence must disappear even if the cache is warm.
export function useVenues(clock = false) {
  const { isPublic } = usePublicMode();
  const session = useQuery<SessionResponse>({ queryKey:["/api/session"], enabled:false });
  const enabled = !isPublic && session.data?.admin === true && !session.data.demo;
  const q = useQuery<VenueRecord[]>({
    queryKey:[url], enabled, staleTime:30_000, refetchOnWindowFocus:true,
    refetchInterval:clock ? 30_000 : false,
  });
  return { rows: enabled && !q.isError ? q.data ?? empty : empty, error:enabled && q.isError, enabled };
}

export const forTrade = (rows: VenueRecord[], id: string) => rows.filter(r => r.origin.kind === "trade" && r.origin.id === id);

export function VenueBadges({rows,linked}: {rows:VenueRecord[];linked?:boolean}) {
  if (!rows.length) return null;
  if (!linked) return <span className="text-muted-foreground">{venueWords(rows).join(" · ")}</span>;
  return <span className="inline-flex flex-wrap gap-x-3 gap-y-1 text-xs">
    {rows.map(r => {
      const title = [r.manual ? "Linked manually" : r.venue === "Ownit" ? "Add-on reported submission. Fill unknown." : "Last journal status",
        new Date(r.at).toLocaleString()].join(" · ");
      return <span key={r.id} title={title} className="inline-flex flex-wrap items-center gap-1">
        {r.entries.length === 1 ? <a href={`#/trade/${r.entries[0].id}`} className={link}>{venueLabel(r)}</a>
          : <>{venueLabel(r)}{r.entries.map(e => <a key={e.id} className={link} href={`#/trade/${e.id}`}>#{e.id} {e.state}</a>)}</>}
        {r.manual && <span className="text-muted-foreground">· manual</span>}
        {r.venue === "Ownit" && !r.manual && <span className="text-muted-foreground">· fill unknown</span>}
      </span>;
    })}
  </span>;
}

/** What was sent from the day's plan itself. A trade of his has its own row, and says it there. */
export function CallVenues({id,coach,item}: {id:string;coach:string;item:CallItem}) {
  const {rows} = useVenues();
  return <VenueBadges linked rows={rows.filter(r=>r.origin.kind === "call" && forCall(r.origin,id,coach,item))}/>;
}

export function TradeVenues({id}: {id:string}) {
  const {rows,error} = useVenues();
  return error ? <small>Venue links unavailable</small> : <VenueBadges linked rows={forTrade(rows,id)}/>;
}

// This only records the trader's explicit selection. Never select by nearest time or price.
export function LinkJournal({trade}: {trade:CoachTrade}) {
  const {enabled,error} = useVenues();
  const [open,setOpen] = useState(false);
  if (!tradeOrigin(trade) || !enabled || error) return null;
  return <details className="mt-1 text-xs" onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Link a journal trade</summary>
    {open && <PickJournal trade={trade}/>}
  </details>;
}
function PickJournal({trade}: {trade:CoachTrade}) {
  const {rows} = useVenues();
  const all = useAllTrades();
  const [picked,setPicked] = useState("");
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  const origin = tradeOrigin(trade);
  if (!origin) return null;
  // One linked by hand to another call moves here when picked.
  const used = new Set(rows.filter(r=>!r.manual || (r.origin.kind === "trade" && r.origin.id === trade.id)).flatMap(r=>r.entries.filter(e=>!e.added).map(e=>e.id)));
  const choices = (all.data ?? []).filter(t=>candidate(origin,t) && !used.has(t.id));
  const existing = forTrade(rows,trade.id).filter(r=>r.manual);
  async function save(remove?: number) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      if (remove) await apiRequest("DELETE",url+"/"+remove);
      else await apiRequest("POST",url,{origin,receipt:{kind:"manual",tradeId:Number(picked)}});
      setPicked("");
      setMessage(remove ? "Unlinked" : "Linked");
    } catch { setMessage("Link unchanged. Refresh and check the source and journal trade."); }
    finally {
      await Promise.all([queryClient.invalidateQueries({queryKey:[url]}), queryClient.invalidateQueries({queryKey:["/api/call-sheet/accounts"]})]);
      setBusy(false);
    }
  }
  return <div className="mt-2 flex flex-wrap items-center gap-2">
      {all.isError ? "Journal unavailable" : !all.data ? "Loading…" : !choices.length ? "No unlinked trades for this market and side" : <>
        <select className="max-w-full rounded border bg-background p-1" aria-label="Journal trade" value={picked} disabled={busy} onChange={e=>setPicked(e.target.value)}>
          <option value="">Choose {trade.instrument} · {origin.side}</option>
          {choices.map(t=><option key={t.id} value={t.id}>#{t.id} · {journalVenue(t)} · {t.account} · {new Date(t.entryTime).toLocaleString()} · {t.entryPrice} · {t.status}</option>)}
        </select>
        <button type="button" className={link+" disabled:opacity-50"} disabled={busy||!choices.some(t=>t.id===Number(picked))} onClick={()=>void save()}>Link</button>
      </>}
      {existing.map(r=><button type="button" className={link} key={r.id} disabled={busy} onClick={()=>void save(r.id)}>Unlink #{r.entries[0].id}</button>)}
      <span role="status">{message}</span>
    </div>;
}
