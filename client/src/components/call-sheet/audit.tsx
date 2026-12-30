import { TradeVenues, useVenues, VenueBadges } from "./venue-links";
import { fmtMoney, fmtR } from "@shared/metrics";
import { PlaybookReview, ReviewResults } from "./playbook";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { HistoryTools } from "./signal-replay";
import { FileSearch, ExternalLink } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { usePublicMode } from "@/lib/public-mode";
import { apiRequest } from "@/lib/queryClient";
import { keptDateFormat } from "@shared/kept-format";
import type { CallAudit, Outcome, SourcePost } from "@shared/call-audit";

const dayTime = keptDateFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const when = (v?: string | number) => v ? dayTime(new Date(v)) : "";
type OutcomeLevels = { entry?: number | null; entryHigh?: number; stop?: number | null; target?: number | null };
const levels = (x: OutcomeLevels) =>
  [x.entry != null && "Entry " + x.entry + (x.entryHigh != null ? "–" + x.entryHigh : ""), x.stop != null && "SL " + x.stop, x.target != null && "TP " + x.target].filter(Boolean).join(" · ");

function Decision({ name, value, plan }: { name: string; value: Outcome; plan: OutcomeLevels }) {
  const differences = [value.stop != null && value.stop !== plan.stop && "SL " + value.stop,
    value.target !== undefined && value.target !== plan.target && (value.target == null ? "No target" : "TP " + value.target)].filter(Boolean);
  const muted = value.status === "No record";
  return (
    <div className="min-w-0 space-y-1 rounded-lg border border-border bg-background/50 p-3 text-xs">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <b>{name}</b>
        <span className={value.status === "Filled" ? "text-gain" : muted ? "text-muted-foreground" : "font-medium"}>{value.status}</span>
      </div>
      <p>{value.detail}</p>
      {differences.length > 0 && <p className="tabular-nums text-muted-foreground">{differences.join(" · ")}</p>}
      {value.recorded || value.filled || value.closed ? <dl className="space-y-1 pt-1 text-muted-foreground">
        {([["Recorded",value.recorded],["Filled",value.filled],["Ended",value.closed]] as const).map(([label,at]) =>
          at ? <div key={label} className="flex flex-wrap justify-between gap-1"><dt>{label}</dt><dd>{when(at)}</dd></div> : null)}
      </dl> : value.at ? <p className="text-muted-foreground">{when(value.at)}</p> : null}
      {(value.resultR != null || value.pnl != null) && <p className="font-medium tabular-nums">Result · {value.resultR != null ? fmtR(value.resultR) : fmtMoney(value.pnl)}</p>}
    </div>
  );
}

// Highlight the changed span while keeping the message verbatim.
function Edited({ before, after }: { before: string; after: string }) {
  let start = 0, end = 0;
  while (start < before.length && before[start] === after[start]) start++;
  while (end < Math.min(before.length, after.length) - start && before.at(-1-end) === after.at(-1-end)) end++;
  // Highlight the whole changed price, including grouped thousands.
  let cut = after.length - end;
  if (/[0-9]/.test(after.slice(start,cut))) {
    while (start > 0 && /[0-9.,]/.test(after[start-1])) start--;
    while (cut < after.length && /[0-9.,]/.test(after[cut])) cut++;
    while (cut > start && /[.,]/.test(after[cut-1])) cut--;
  }
  return <>{after.slice(0,start)}<mark className="bg-amber-500/25 text-foreground">{after.slice(start,cut)}</mark>{after.slice(cut)}</>;
}

function elapsed(a?:string,b?:string) {
  const ms = Date.parse(b ?? "")-Date.parse(a ?? "");
  if (!Number.isFinite(ms) || ms < 0) return null;
  if (ms >= 3600000) return Math.floor(ms/3600000)+"h "+Math.floor(ms/60000%60)+"m";
  return ms < 60000 ? (ms/1000).toFixed(1)+"s" : Math.floor(ms/60000)+"m "+Math.floor(ms/1000%60)+"s";
}
function Message({ post: p }: { post: SourcePost }) {
  const delivery = elapsed(p.postedAt,p.receivedAt);
  const processing = elapsed(p.queuedAt ?? p.receivedAt,p.finishedAt);
  const discord = p.source !== "youtube";
  const link = p.url && /^https:\/\/(?:[a-z]+\.)?discord\.com\/channels\/\d+\/\d+\/\d+$/.test(p.url) ? p.url : null;
  return (
    <section className="space-y-2 border-b border-border pb-4">
      <div className="flex flex-wrap items-baseline gap-2 text-xs">
        <b>{p.origin} · {discord ? "Discord" : "YouTube"} · {p.author}</b>
        <span className="text-muted-foreground">{p.channelName} · {when(p.postedAt)}</span>
        {link && <a className="ml-auto inline-flex items-center gap-1 hover:underline" href={link} target="_blank" rel="noreferrer">Open Discord <ExternalLink size={12}/></a>}
      </div>
      {discord && !p.archived && (delivery || processing) && <p className="text-xs text-muted-foreground">
        {[delivery && "Delivery " + delivery, processing && "Queue + parsing " + processing].filter(Boolean).join(" · ")}
      </p>}
      <blockquote className="max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border-l-2 border-primary bg-secondary/60 p-3 text-sm">{p.text || "No text captured"}{p.images > 0 && <span className="block text-xs text-muted-foreground">{p.images} image(s) attached</span>}</blockquote>
      {p.editedAt && <p className="text-xs text-muted-foreground">Already edited when captured · {when(p.editedAt)}</p>}
      {p.edits.length > 0 && <div className="space-y-2 rounded-md border border-amber-500/40 p-3">
        <p className="text-xs font-medium text-amber-500">Message changed · review before acting</p>
        <p className="text-xs">Saved for comparison. What was decided is under Pilot and Propr.</p>
        {p.edits.map((e, i) => <details key={e.at} open={i === p.edits.length - 1}>
          <summary className="cursor-pointer text-xs text-muted-foreground">{when(e.at)}{e.images ? " · " + e.images + " image(s)" : ""}</summary>
          <p className="max-h-44 overflow-y-auto whitespace-pre-wrap pt-1 text-sm">{e.text ? <Edited before={p.edits[i-1]?.text ?? p.text} after={e.text} /> : "No text"}</p>
        </details>)}
      </div>}
      <div className="flex flex-wrap items-baseline gap-2 pt-1 text-xs">
        <b>Interpretation</b>
        <span className="text-muted-foreground">{[p.result?.kind, p.result?.confidence != null && Math.round(p.result.confidence * 100) + "% parser confidence", p.model, when(p.parsedAt)].filter(Boolean).join(" · ")}</span>
      </div>
      {p.coach && <p className="text-xs text-muted-foreground">{p.coach}{p.attribution && " · " + p.attribution}</p>}
      {p.reading ? <div className="space-y-2 text-sm">
        {p.reading.headline && <p>{p.reading.headline}</p>}
        {p.reading.items.map((it,i) => <div key={i}>
          <b>{it.instrument} · {it.bias}</b> {it.lead || it.context}
          <p className="text-xs text-muted-foreground">{it.levels.map(l => (l.label || l.kind) + " " + l.price + (l.priceHigh != null ? "–" + l.priceHigh : "")).join(" · ")}</p>
        </div>)}
        {p.reading.trades.map((t,i) => <div key={i}>
          <b>{t.instrument} · {t.side} · {t.status}</b>
          <p className="tabular-nums">{levels(t)}</p>
          {t.note && <p>{t.note}</p>}
          {t.invalidation && <p>Invalid if {t.invalidation}</p>}
        </div>)}
      </div> : <p className="text-xs text-muted-foreground">The original extraction was not saved.</p>}
    </section>
  );
}

export function useCallAudit(id:string, instrument:string, open:boolean, call=false) {
  const { isPublic } = usePublicMode();
  const url = "/api/call-sheet/audit?" + new URLSearchParams({ kind: call ? "call" : "trade", id, instrument });
  return useQuery<CallAudit>({
    queryKey: [url], enabled: open && !isPublic, retry: false, gcTime: 0, staleTime: 0,
    queryFn: async () => (await apiRequest("GET", url)).json(),
  });
}

function PlanReceipts({id,instrument,post}: {id:string;instrument:string;post?:string}) {
  const {rows} = useVenues();
  return <VenueBadges linked rows={rows.filter(({origin:o}) => o.kind === "call" && o.id === id && o.instrument === instrument && o.postId === post)}/>;
}

export function AuditButton({ id, instrument, call = false, expectedPost, label }: {
  id: string; instrument: string; call?: boolean; expectedPost?:string|null; label?:string;
}) {
  const [open, setOpen] = useState(false);
  const { isPublic } = usePublicMode();
  const result = useCallAudit(id, instrument, open, call);
  if (isPublic) return null;
  const data = result.data;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className="inline-flex w-fit items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium hover:bg-secondary"><FileSearch size={14}/>{label ?? "Source & decisions"}</button>
      </DialogTrigger>
      <DialogContent className="max-h-[88dvh] w-[94vw] max-w-2xl overflow-y-auto [overflow-wrap:anywhere]">
        <DialogHeader>
          <DialogTitle>{instrument} · Call history</DialogTitle>
          <DialogDescription>Source, interpretation and trading decisions</DialogDescription>
        </DialogHeader>
        {result.isError ? <button onClick={() => result.refetch()}>Couldn’t load call history. Retry</button> : !data ? <p>Loading history…</p> : expectedPost !== undefined && expectedPost !== (data.callPostId ?? null) ? <p>This call has been replaced. The current post is different from the one linked to your trade.</p> : <>
          {call && <PlanReceipts id={id} instrument={instrument} post={data.callPostId}/>}
          {data.posts.map((p,i) => <Message key={i} post={p}/>)}
          {!data.posts.some(p => p.origin === "Original") && <p className="text-sm text-muted-foreground">No original message linked to this record.</p>}
          <PlaybookReview id={id} instrument={instrument} kind={call ? "call" : "trade"} />
          {data.records.map((r,i) => <section key={i} className="space-y-2">
            <h3 className="text-sm font-semibold">{data.records.length > 1 || !data.posts.some(p => p.reading?.trades.length) ? r.label : "Decisions"}</h3>
            <HistoryTools data={data} record={r} instrument={instrument}/>
            {levels(r) && !data.posts.at(-1)?.reading?.trades.some(t => levels(t) === levels(r) && [t.instrument, t.side, t.status].join(" · ") === r.label) &&
              <p className="text-xs tabular-nums">Call Sheet · {r.label} · {levels(r)}</p>}
            {!!r.inferred?.length && <p className="text-xs text-amber-500">Inferred · {r.inferred.join(", ")}</p>}
            {r.note && !data.posts.some(p => p.reading?.trades.some(t => t.note === r.note)) && <p className="text-sm">{r.note}</p>}
            {r.tradeId && <TradeVenues id={r.tradeId}/>}
            <div className="grid gap-2 sm:grid-cols-2">
              <Decision name="Pilot · paper" value={r.pilot} plan={r}/>
              <Decision name="Propr · live" value={r.propr} plan={r}/>
            </div>
          </section>)}
          {!data.records.length && <p className="text-sm">No trade or level decision linked to this call. Commentary alone may have no trade.</p>}
          {data.records.some(r => [r.pilot,r.propr].some(o => o.status === "No record")) && <p className="text-xs text-muted-foreground">Where no record exists, current eligibility cannot explain a past decision.</p>}
        </>}
      </DialogContent>
    </Dialog>
  );
}

type BrainFile = { id: string; path: string; title: string; type: string; coach: string; updatedAt: string };
export function BrainIndex() {
  const { isPublic } = usePublicMode();
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState(false);
  const [query, setQuery] = useState("");
  const path = "/api/call-sheet/brain-index";
  const { data, isError } = useQuery<BrainFile[]>({
    queryKey: [path], enabled: open && !isPublic, retry: false, gcTime: 0, staleTime: 0,
    queryFn: async () => (await apiRequest("GET", path)).json(),
  });
  if (isPublic) return null;
  const files = data?.filter(f => [f.title,f.path,f.coach,f.type].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>
      <button type="button" className="rounded-md border border-border px-2.5 py-1.5 text-xs hover:bg-secondary">Trading Brain</button>
    </DialogTrigger>
    <DialogContent className="max-h-[88dvh] w-[94vw] max-w-2xl overflow-y-auto [overflow-wrap:anywhere]">
      <DialogHeader>
        <DialogTitle>Trading Brain</DialogTitle>
        <DialogDescription>Coach sources and advisory reviews. Pilot and Propr use separate trading rules.</DialogDescription>
      </DialogHeader>
      <div className="flex gap-2">
        {["Files","Review results"].map((label,i)=><button type="button" key={label} aria-pressed={results===!!i} onClick={()=>setResults(!!i)}
          className="rounded-md border border-border px-3 py-1.5 text-xs aria-pressed:border-primary aria-pressed:bg-primary/10">{label}</button>)}
      </div>
      {results ? <ReviewResults/> : isError ? <p>Couldn’t load the index.</p> : !data ? <p>Loading files…</p> : !data.length ? <p>No files imported yet.</p> : <>
        <input aria-label="Search Trading Brain" placeholder="Search by coach, title or path" value={query} onChange={e => setQuery(e.target.value)}
          className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
        <p className="text-xs text-muted-foreground">{files?.length} of {data.length} files · Latest write {when(data[0].updatedAt)}</p>
        <ul className="max-h-[48dvh] divide-y divide-border overflow-y-auto">
          {files?.map(f => <li key={f.id} className="py-2">
            <p className="text-sm font-medium">{f.title}</p>
            <p className="text-xs text-muted-foreground">{[f.coach,f.type,f.path || f.id].filter(Boolean).join(" · ")}</p>
          </li>)}
        </ul>
      </>}
    </DialogContent>
  </Dialog>;
}
