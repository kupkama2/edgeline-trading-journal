import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { clockTime, publication, youtubeSource } from "@shared/video-evidence";
import { apiRequest } from "@/lib/queryClient";

function Player({source}:{source:string}) {
  const youtube = /^yt_[\w-]{11}$/.test(source) ? source.slice(3) : null;
  const [offset,setOffset] = useState<number|null>(null);
  const [file,setFile] = useState("");
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => () => { if (file) URL.revokeObjectURL(file); },[file]);
  const {data,isError} = useQuery({
    queryKey:["/api/call-sheet/video-reviews",source],
    queryFn:async () => publication.parse(await (await apiRequest("GET","/api/call-sheet/video-reviews/"+encodeURIComponent(source))).json()),
  });
  const review = data?.review;
  const jump = (seconds:number) => {
    setOffset(seconds);
    if (ref.current) ref.current.currentTime=seconds;
  };
  return <div className="mt-2 space-y-2 text-xs">
    {youtube ? offset === null ?
      <button type="button" className="text-primary hover:underline" onClick={()=>jump(0)}>Watch here</button> :
      <iframe title="Source video" className="aspect-video w-full rounded-md" allowFullScreen
        src={`https://www.youtube-nocookie.com/embed/${youtube}?start=${offset}`} /> :
      <label className="block text-muted-foreground">Select the matching recording for playback on this device
        <input type="file" accept="video/*" className="block py-1" onChange={e=>{
          const selected=e.target.files?.[0];
          if (selected) setFile(URL.createObjectURL(selected));
        }}/>
      </label>}
    {file && <video className="max-h-[55vh] w-full" controls ref={ref} src={file}
      onLoadedMetadata={e=>{e.currentTarget.currentTime=offset ?? 0;}} />}
    {isError ? <p role="alert">Review unavailable.</p> : !review ? "Loading review…" : <>
      <div className="text-muted-foreground">Astra · review only · {clockTime(review.duration)} {youtube &&
        <a className="ml-2 text-primary hover:underline" target="_blank" rel="noreferrer" href={`https://www.youtube.com/watch?v=${youtube}&t=${offset ?? 0}s`}>Open on YouTube ↗</a>}</div>
      {!review.moments.length && <p>No trading observations found.</p>}
      <div className="max-h-80 overflow-y-auto">
        {review.moments.map((m,i)=><button type="button" key={i} onClick={()=>jump(m.seconds)}
          className="flex w-full items-start gap-3 rounded px-2 py-2 text-left hover:bg-secondary focus-visible:bg-secondary aria-pressed:bg-secondary"
          aria-pressed={m.seconds===offset}>
          <span className="tabular-nums text-primary">{clockTime(m.seconds)}</span>
          <span className="min-w-0 break-words"><strong>{m.instrument} {m.kind}</strong>
            <span className="ml-2 text-muted-foreground">{m.evidence}</span><br/>{m.note}</span>
        </button>)}
      </div>
    </>}
  </div>;
}

export function VideoReviews() {
  const {data,isError}=useQuery<{id:string; title:string}[]>({queryKey:["/api/call-sheet/video-reviews"],staleTime:30000});
  const [open,setOpen]=useState("");
  if (isError) return <p className="text-xs text-muted-foreground">Video reviews unavailable.</p>;
  if (!data?.length) return null;
  return <section className="rounded-lg border border-border bg-card p-4">
    <h2 className="mb-1 text-sm font-semibold">Astra reviews</h2>
    {data.map(({id,title})=><div key={id} className="border-t border-border py-2">
      <button className="flex w-full justify-between gap-2 text-left text-sm hover:text-primary" type="button"
        aria-expanded={open===id} onClick={()=>setOpen(open===id?"":id)}>{title}<span>{open===id?"−":"+"}</span></button>
      {open===id && <Player source={id}/>}
    </div>)}
  </section>;
}

export function WatchSource({url}:{url?:string}) {
  const id=youtubeSource(url);
  const [show,setShow]=useState(false);
  if (!id) return null;
  return <div className="mt-2">
    <button className="text-xs text-primary hover:underline" type="button" aria-expanded={show} onClick={()=>setShow(!show)}>
      {show?"Close player":"Watch here"}
    </button>
    {show && <iframe title="Coach video" className="mt-2 aspect-video w-full rounded-md" allowFullScreen
      src={`https://www.youtube-nocookie.com/embed/${id}`} />}
  </div>;
}
