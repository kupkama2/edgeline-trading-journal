import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { fmtAmount } from "@shared/metrics";
import type { Comparison, IntakeReport } from "@shared/intake-report";

const ms = (n: number) => (n / 1000).toFixed(1) + "s";
const delays = (values: number[]) => values.map(ms).join(" / ") || "—";
const button = "rounded-md border border-border px-2 py-1 hover:bg-secondary disabled:opacity-50";
const grades = ["Both correct","Saved only","Opus only","Both wrong","Unclear"];

export function IntakeHealth({ beat }: {beat?: string}) {
  const [shown,setShown] = useState(false);
  const {data, isError, refetch} = useQuery<IntakeReport>({
    queryKey:["/api/call-sheet/intake-report"], enabled:shown, staleTime:30000,
  });
  const [session,setResults] = useState<Comparison[]>([]);
  const results = [...session, ...(data?.previous ?? []).filter(r => !session.some(x => x.id === r.id))];
  const [votes,setVotes] = useState<Record<string,string>>({});
  const [failed,setFailed] = useState<string[]>([]);
  const [running,setRunning] = useState(false);
  const stop = useRef(false);
  useEffect(() => () => { stop.current = true; }, []);
  const next = data?.candidates.filter(id => !failed.includes(id) && !results.some(r => r.id === id)).slice(0, Math.min(10,data.available)) ?? [];
  async function replay() {
    stop.current = false;
    setRunning(true);
    try {
      for (const id of next) {
        if (stop.current) break;
        try {
          const res = await apiRequest("POST","/api/call-sheet/intake-replay",{id,confirm:true});
          const row: Comparison = await res.json();
          setResults(old => [...old,row]);
        } catch (err) {
          // Only a reading that failed (502, an expired picture) skips its post. The day's limit, a lost sign-in or no network stops here.
          if (!String((err as Error)?.message).startsWith("502")) break;
          setFailed(old => [...old,id]);
        }
      }
    } finally { setRunning(false); void refetch(); }
  }
  const scores = Object.values(votes).filter(v => v && v !== "Unclear");
  return <details className="w-full text-xs" onToggle={e => { setShown(e.currentTarget.open); if (!e.currentTarget.open) stop.current = true; }}>
    <summary className="cursor-pointer text-muted-foreground hover:text-foreground">Intake health</summary>
    {isError ? <p>Intake data unavailable.</p> : !data ? "Loading…" :
      <div className="mt-2 space-y-3 rounded-lg border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
          <strong className="text-foreground">Discord · 24h</strong>
          <span>{data.drain ? "Continuous" : "Batch"}</span>
          <span>{beat ? "Reader last seen " + new Date(beat).toLocaleString() : "No reader heartbeat recorded"}</span>
          <button type="button" className={button} onClick={() => void refetch()}>Refresh</button>
        </div>
        {data.week.saved === 0 && <p className="max-w-prose text-muted-foreground" role="status">
          No originals saved in seven days. Coach scans update calls without saving the messages a comparison needs.
        </p>}
        <dl className="grid grid-cols-2 gap-3 tabular-nums md:grid-cols-5">
          {[
            ["Posts / words", data.posts + " / " + data.words],
            ["Delivery · p50 / p95", delays(data.delivery)],
            ["Received to result · p50 / p95", delays(data.completion)],
            ["Post to publication · p50 / p95", delays(data.published ?? [])],
            ["Tokens / est. cost · " + data.measured + " measured", data.measured ? data.tokens.toLocaleString()+" / "+(data.cost == null ? "—" : fmtAmount(data.cost)) : "—"],
          ].map(([label,value]) => <div key={label}><dt className="text-muted-foreground">{label}</dt><dd className="mt-1 text-sm font-medium">{value}</dd></div>)}
        </dl>
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
          <strong>Opus 5.5 replay</strong>
          {data.shadow && <span>Shadow {data.shadow.enabled ? "on" : "off"} · {data.shadow.done} read · {data.shadow.failed} failed · {data.shadow.pending} pending</span>}
          <span className="text-muted-foreground">7 days · paid API · review only</span>
          {data.week && <span className="text-muted-foreground">{data.week.saved} saved · {data.week.edited} edited · {data.week.eligible} eligible</span>}
          {!!data.candidates.length && (running ? <button className={button} onClick={() => stop.current=true}>Stop after this post</button> :
            <button type="button" className={button} disabled={!next.length} onClick={replay}>{next.length ? "Compare next " + next.length : !data.available ? "Replay unavailable or limit reached" : "Batch complete"}</button>)}
        </div>
        {!!data.missingMedia && <p role="status" className="text-muted-foreground">{data.missingMedia} skipped · chart or text missing</p>}
        {!data.candidates.length && !data.missingMedia && !data.week?.eligible && <p role="status" className="text-amber-500">{data.week?.saved === 0
          ? "No valid Discord posts in the last 7 days. Check the reader and channel mapping. Scheduled call summaries cannot be replayed."
          : "No eligible posts. Replay requires an unedited Discord original with a saved call, trade or noise classification."}</p>}
        {failed.length > 0 && <p role="alert">{failed.length} failed · excluded from totals. Check API access and image expiry.</p>}
        {results.length > 0 && <>
          <p aria-live="polite">{results.length} compared · {results.filter(r => r.changes.length).length} with differences · {results.filter(r => r.passages).length} with coach lessons · {fmtAmount(results.reduce((n,r) => n+(r.cost ?? 0),0))} estimated</p>
          <p>Manually graded {scores.length} · Saved correct {scores.filter(v => v === "Both correct" || v === "Saved only").length} · Opus correct {scores.filter(v => v === "Both correct" || v === "Opus only").length}</p>
          <p className="text-muted-foreground">Latest 100 readings. Context is reconstructed from earlier messages. Grades last until you leave the page. A difference alone doesn’t establish an error.</p>
          {results.map(r => <details key={r.id} className="border-t border-border pt-2">
            <summary className="cursor-pointer break-words hover:text-primary">{r.coach ?? "Unknown"} · {new Date(r.postedAt).toLocaleString()} · {r.original.kind} → {r.opus.kind} · {r.changes.join(", ") || "Fields agree"} · {ms(r.elapsed)}</summary>
            {r.media && <p className="mt-2 text-muted-foreground">
              {r.media.sent ? `Opus · ${r.media.sent} image${r.media.sent === 1 ? "" : "s"} sent` : "Opus · text only"}
              {!!r.media.skipped && ` · ${r.media.skipped} links left unopened`}
              {!!r.media.omitted && ` · ${r.media.omitted} over image limit`}
            </p>}
            <p className="my-2 whitespace-pre-wrap break-words">{r.text || "Image only"}</p>
            <div className="grid gap-2 md:grid-cols-2">
              {[[r.original.model,r.original.reading],[ "Opus 5.5",r.opus]].map(([label,reading],i) =>
                <div key={i} className="min-w-0 rounded bg-background p-2"><strong>{String(label)}</strong>
                  <pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap break-words">{JSON.stringify(reading,null,2) ?? "Noise"}</pre>
                </div>)}
            </div>
            <label>Review <select className="mt-2 bg-background p-1" value={votes[r.id] ?? ""} onChange={e => setVotes({...votes,[r.id]:e.target.value})}><option value="">Ungraded</option>{grades.map(g => <option key={g}>{g}</option>)}</select></label>
          </details>)}
        </>}
      </div>}
  </details>;
}
