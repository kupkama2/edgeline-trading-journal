import type { Origin } from "@shared/call-venues";
import { AuditButton } from "./audit";
import { useVenues } from "./venue-links";

export function CoachLinks({journalIds,proprIds=[]}: {journalIds:number[];proprIds?:string[]}) {
  const {rows,enabled} = useVenues();
  if (!enabled) return null;
  const targets = new Map<string,string>(proprIds.map(id=>[id,"Coach call"]));
  const calls = new Map<string,Origin>();
  for (const r of rows) {
    if (!r.entries.some(e=>journalIds.includes(e.id))) continue;
    const o = r.origin;
    if (o.kind === "trade") targets.set(o.id,o.coach+" · Call");
    else calls.set(JSON.stringify([o.id,o.instrument,o.postId]),o);
  }
  return <>
    {[...targets].map(([id,label])=><a key={id} href={"#/calls/traders/"+encodeURIComponent("trade:"+id)} className="text-xs text-primary hover:underline">{label}</a>)}
    {[...calls].map(([key,o])=><AuditButton key={key} call id={o.id} instrument={o.instrument} expectedPost={o.postId ?? null} label={o.coach+" · Call"}/>)}
  </>;
}
