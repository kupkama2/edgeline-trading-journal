import { afterEach, expect, it, vi } from "vitest";
import { clockTime, publication, youtubeSource } from "../shared/video-evidence";
import { parseSegment, reviewClip, windows, mediaEnvironment } from "../script/review-video";
import { publish } from "../script/coach-video";

const example={seconds:20,kind:"conditional",evidence:"both",instrument:"ABC",note:"Conditional long"};
const review={model:"gpt-6.3-astra",source:"yt_ABCDEFGHIJK",moments:[example],duration:123,version:1};
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
it("binds links to a YouTube video and rejects lookalikes and playlists",()=>{
  for (const link of ["https://youtu.be/ABCDEFGHIJK?t=115","https://www.youtube.com/live/ABCDEFGHIJK","https://youtube.com/watch?v=ABCDEFGHIJK&list=ignore"]) {
    expect(youtubeSource(link)).toBe("ABCDEFGHIJK");
  }
  expect(youtubeSource("https://youtube.com.example.org/watch?v=ABCDEFGHIJK")).toBeNull();
  expect(youtubeSource("https://youtube.com/playlist?list=ABCDEFGHIJK")).toBeNull();
  expect(clockTime(3602)).toBe("01:00:02");
});
it("preserves clip-relative provenance and refuses invented chart times",()=>{
  expect(windows(602).map(w=>[w.start,w.length,w.offsets.length])).toEqual([[0,600,30],[600,2,1]]);
  const raw=JSON.stringify({moments:[example]});
  expect(parseSegment(raw,600,40,[0,20])[0].seconds).toBe(620);
  expect(()=>parseSegment(raw,600,19,[0,20])).toThrow();
  expect(()=>parseSegment(raw,600,40,[0])).toThrow();
  expect(publication.safeParse({review:{...review,duration:20},title:"Example"}).success).toBe(false);
  expect(publication.safeParse({review,title:"Example \u{1F4C8}"}).success).toBe(true);
  for (const title of ["a\0b","a\ud83d"]) expect(publication.safeParse({review,title}).success).toBe(false);
});
it("keeps media and credentials on their respective paths",async()=>{
  vi.stubEnv("EDGELINE_URL","https://journal.example");
  vi.stubEnv("CALL_SHEET_TOKEN","x".repeat(26));
  vi.stubEnv("OPENAI_API_KEY","test");
  const fetcher=vi.fn(async()=>Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:"{}"}]}]}));
  vi.stubGlobal("fetch",fetcher);
  expect(mediaEnvironment()).not.toHaveProperty("OPENAI_API_KEY");
  expect(mediaEnvironment()).not.toHaveProperty("CALL_SHEET_TOKEN");
  await reviewClip("private-recording",[{seconds:0,url:"private-picture"}],"test");
  await publish(review,"Demo");
  const [model,app]=fetcher.mock.calls as any;
  expect(model[0]).toBe("https://api.openai.com/v1/responses");
  expect(JSON.parse(model[1].body)).toMatchObject({store:false});
  expect(model[1].body).toContain("private-picture");
  expect(app[0]).toBe("https://journal.example/api/call-sheet/video-review");
  expect(JSON.parse(app[1].body)).toEqual({title:"Demo",review});
  await expect(publish({...review,trades:[]},"Demo")).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it.skipIf(!process.env.DATABASE_URL)("accepts only authenticated notes and leaves the Call Sheet and trading records untouched",async()=>{
  const {callSheetStore:store,initSchema}=await import("../server/storage");
  await initSchema();
  const express=(await import("express")).default;
  const {registerCallSheetPush,registerCallSheetRoutes}=await import("../server/call-sheet-api");
  const app=express();
  const token="y".repeat(30);
  vi.stubEnv("CALL_SHEET_TOKEN",token);
  registerCallSheetPush(app);
  app.use((req,_res,next)=>{ if(req.headers.owner) (req as any).account={isOwner:true};next(); });
  registerCallSheetRoutes(app);
  const srv=app.listen(0,"127.0.0.1");
  await new Promise(resolve=>srv.once("listening",resolve));
  try {
    const url="http://127.0.0.1:"+(srv.address() as any).port+"/api/call-sheet/video-review";
    const submit=(data:object,auth=true)=>fetch(url,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+(auth?token:"")},body:JSON.stringify(data)});
    const stamp=()=>store.stamp(["posts","videos","trades","calls","meta","brain"]);
    const before=await stamp();
    const item={review,title:"Demo"};
    expect((await submit(item,false)).ok).toBe(false);
    expect((await submit({...item,orders:[]})).status).toBe(400);
    expect(await (await submit(item)).json()).toEqual({saved:true});
    expect(await (await submit(item)).json()).toEqual({saved:false});
    expect((await submit({...item,title:"Changed"})).status).toBe(409);
    expect((await fetch(url+"s")).status).toBe(404);
    const headers={owner:"yes"};
    expect(await (await fetch(url+"s",{headers})).json()).toContainEqual({id:review.source,title:"Demo"});
    expect(await (await fetch(url+"s/"+review.source,{headers})).json()).toEqual(item);
    expect(await stamp()).toBe(before);
  } finally {srv.close();}
});
