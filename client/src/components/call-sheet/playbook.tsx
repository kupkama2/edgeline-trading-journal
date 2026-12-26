import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpenCheck } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import type { Feedback, Grade, Report, ReviewView } from "@shared/playbook-review";

const path = "/api/call-sheet/playbook";
const tone: Record<Grade,string> = { Aligned:"text-gain", Mixed:"text-amber-500", Conflict:"text-loss", Unclear:"text-muted-foreground" };
const button = "rounded-md border border-border px-2.5 py-1.5 text-xs hover:bg-secondary disabled:opacity-50";
type Props = { id:string; instrument:string; kind:"trade"|"call" };

export function PlaybookReview(props: Props) {
  const cache = useQueryClient();
  const url = path + "?" + new URLSearchParams(props);
  const { data, isError } = useQuery<ReviewView>({queryKey:[url], staleTime:0, gcTime:0});
  const run = useMutation({
    mutationFn: async ():Promise<ReviewView> => (await apiRequest("POST",path,props)).json(),
    onSuccess: value => cache.setQueryData([url],value),
  });
  const vote = useMutation({
    mutationFn: async (value:Feedback) => {
      await apiRequest("POST",path+"/feedback",{key:data?.review?.key,value});
      return value;
    },
    onSuccess: feedback => cache.setQueryData([url],{...data,feedback}),
  });
  const review = data?.review;
  return <section className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
    <div className="flex items-center gap-2">
      <BookOpenCheck size={16} className="text-muted-foreground"/>
      <b className="text-sm">Playbook fit</b>
      <span className="text-muted-foreground">Advisory</span>
      {review && <b className={"ml-auto " + tone[review.grade]}>{review.grade}</b>}
    </div>
    {isError ? <p>Review unavailable.</p> : !data ? <p>Checking for a saved review…</p> : !review ? <>
      {data.reason ? <p>{data.reason}</p> : <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-40 flex-1 text-muted-foreground">Compare this call and coach excerpts using Anthropic ({data.model}). API charges apply.</p>
        <button type="button" className={button} disabled={run.isPending} onClick={()=>run.mutate()}>{run.isPending ? "Comparing…" : "Review call"}</button>
      </div>}
      {run.isError && <p className="text-loss">Couldn’t complete the comparison. Try again later.</p>}
    </> : <>
      {data.changed && <p className="text-amber-500">The call changed after this review. This is the original assessment.</p>}
      {!review.checks.length && <p>No verifiable rule could be applied.</p>}
      {review.checks.map((c,i) => <details key={i} className="border-t border-border/60 pt-2">
        <summary className="cursor-pointer leading-5">
          <b className={c.verdict === "match" ? "text-gain" : c.verdict === "conflict" ? "text-loss" : "text-muted-foreground"}>
            {{match:"Matches",conflict:"Conflicts",unknown:"Unknown"}[c.verdict]}
          </b> · {c.explanation}
        </summary>
        <div className="mt-2 space-y-1.5 border-l-2 border-primary/50 pl-3 leading-relaxed">
          <p>“{c.rule}”</p>
          <p className="text-muted-foreground">{c.source} · v{c.version}<br/>{c.path}</p>
          {c.evidence && <p><b>Call</b> · {c.evidence}</p>}
        </div>
      </details>)}
      <div className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2">
        <span className="mr-auto text-muted-foreground">Does this reflect the teaching?</span>
        {(["accurate","off"] as const).map(v=><button type="button" key={v} disabled={vote.isPending} aria-pressed={data.feedback===v} onClick={()=>vote.mutate(v)}
          className={button+" aria-pressed:border-primary aria-pressed:bg-primary/15"}>{v==="accurate"?"Yes":"No"}</button>)}
      </div>
      {vote.isError && <p className="text-loss">Rating wasn’t saved.</p>}
      <p className="text-[11px] text-muted-foreground">{new Date(review.at).toLocaleString()} · {review.model} · {review.automatic?"Automatic":"Manual"}</p>
    </>}
  </section>;
}

export function ReviewResults() {
  const [coach,setCoach] = useState("");
  const [auto,setAuto] = useState(false);
  const url = path+"/results?"+new URLSearchParams({coach,auto:auto?"1":""});
  const {data,refetch,isError} = useQuery<Report>({queryKey:[url],staleTime:0,gcTime:0});
  const toggle = useMutation({
    mutationFn:async (on:boolean)=>{await apiRequest("POST",path+"/automatic",{on});},
    onSuccess:()=>refetch(),
  });
  if (!data) return <p>{isError?"Results unavailable.":"Loading reviews…"}</p>;
  const closed = data.rows.reduce((n,r)=>n+r.closed,0);
  return <div className="space-y-4 text-xs">
    <div className="flex flex-wrap items-center gap-3">
      <select aria-label="Filter by coach" className="rounded border border-border bg-card p-2" value={coach} onChange={e=>setCoach(e.target.value)}>
        <option value="">All coaches</option>
        {data.coaches.map(c=><option key={c}>{c}</option>)}
      </select>
      <label className="inline-flex items-center gap-2"><input type="checkbox" checked={auto} onChange={e=>setAuto(e.target.checked)}/>Automatic only</label>
    </div>
    <div className="overflow-x-auto">
      <table className="w-full text-right tabular-nums">
        <thead className="text-muted-foreground"><tr>{["Fit","Reviews","Agreed","Closed","Wins","Avg R"].map(h=><th key={h} className="whitespace-nowrap px-1 pb-2 font-normal first:text-left">{h}</th>)}</tr></thead>
        <tbody>{data.rows.map(r=><tr key={r.name} className="border-t border-border">
          <th className={"py-2.5 text-left "+tone[r.name]}>{r.name}</th>
          <td>{r.reviewed}</td><td>{r.rated ? r.accurate+"/"+r.rated : "—"}</td><td>{r.closed}</td>
          <td>{r.closed ? Math.round(r.wins/r.closed*100)+"%" : "—"}</td><td>{r.closed ? (r.totalR/r.closed).toFixed(2) : "—"}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="leading-relaxed text-muted-foreground">Agreed counts your Yes votes out of all ratings. Outcomes include only planned trades reviewed before a matching Pilot fill and now closed. R includes paper costs. {closed ? "These comparisons are descriptive." : "No qualifying outcomes yet."}</p>
    <details>
      <summary className="cursor-pointer">How fit is assessed</summary>
      <p className="mt-2 leading-relaxed text-muted-foreground">Aligned requires at least two matching rules and no unknowns or conflicts. Mixed means both supporting and conflicting evidence. Conflict means only contradictions or contradictions with unknowns. Unclear means too little evidence.</p>
    </details>
    <div className="space-y-2 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b>Automatic reviews · {data.automatic ? "On":"Off"}</b>
        <span className="text-muted-foreground">{data.used}/{data.limit} requests today · UTC</span>
      </div>
      <p className="leading-relaxed">Review recent planned trades across all coaches. Sends call text and coach excerpts to Anthropic ({data.model}). API charges apply. No orders or trading rules change.</p>
      {!data.ready && <p className="text-amber-500">Check the API key, parser setting and daily limit.</p>}
      <button type="button" className={button} disabled={toggle.isPending || (!data.ready && !data.automatic)} onClick={()=>toggle.mutate(!data.automatic)}>
        {data.automatic?"Turn off automatic reviews":"Enable automatic reviews"}
      </button>
      {toggle.isError && <p className="text-loss">Couldn’t update the setting.</p>}
    </div>
  </div>;
}
