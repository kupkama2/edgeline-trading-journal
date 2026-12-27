import { beforeEach, expect, it, vi } from "vitest";
import { pilotOutcome, proprOutcome } from "../shared/call-audit";
import { parsedPostSchema, writesFor, type IntakePost } from "../shared/call-sheet-intake";
import { brainIndex, callAudit } from "../server/call-audit";
import { ingestPost, postFromDiscord, pollDiscord } from "../server/call-sheet-intake";

const db = new Map<string,string>();
vi.mock("../server/storage", () => ({
  callSheetStore: {
    appendEvidence: vi.fn(),
    get: async (c:string, id:string) => db.has(c+"/"+id) ? {body:db.get(c+"/"+id)} : null,
    set: async (c:string, id:string, value:string) => db.set(c+"/"+id,value),
    addPost: async (id:string, value:string) => !db.has("posts/"+id) && !!db.set("posts/"+id,value),
    list: async (c:string) => [...db].filter(([k])=>k.startsWith(c+"/")).map(([k,body])=>({id:k.split("/")[1],body})),
  },
}));
vi.mock("../server/call-sheet-api", () => ({parse: JSON.parse}));
vi.mock("../server/call-sheet-prices", () => ({}));
vi.mock("../server/telegram", () => ({}));
beforeEach(() => { db.clear(); });
const post: IntakePost = {source:"discord-bot", channelId:"1", messageId:"2", author:"Test", postedAt:"2026-02-01T10:00:00Z", text:"SL 99 TP 120", links:[], imageUrls:[]};
const t = { source:"coach", id:"trade", instrument:"ABC", status:"open", side:"long", entry:100, stop:99, target:120, openedAt:post.postedAt, postId:"discord__2" };
const now = Date.parse(post.postedAt)+100000;
const route = async (query:object) => {
  const res = {set:vi.fn(),json:vi.fn(),sendStatus:vi.fn()};
  await callAudit({query} as never,res as never);
  return res;
};
it("keeps an edit found by looking back beside the message, ignores repeats and stale copies, and leaves the message as it was",async()=>{
  await ingestPost(post);
  const old = db.get("posts/discord__2");
  const change = {...post,text:"SL 98 TP 130",editedAt:"2026-02-01T10:02:00Z"};
  const back = (p: IntakePost) => ingestPost(p,new Date(),true);
  expect((await back(change)).stored).toBe(true);
  expect((await back(change)).stored).toBe(false);
  expect((await back({...change,editedAt:"2026-02-01T10:01:00Z"})).stored).toBe(false);
  expect(db.get("posts/discord__2")).toBe(old);
  expect(JSON.parse(db.get("postEdits/discord__2")!)).toHaveLength(1);
  // The other reader's copy, worded a little differently: neither an edit nor news.
  expect((await ingestPost({...post,text:"SL 96"})).stored).toBe(false);
  expect(JSON.parse(db.get("postEdits/discord__2")!)).toHaveLength(1);
  expect(db.get("posts/discord__2")).toBe(old);
});
it("detects an edit behind the Discord cursor without importing unrelated older posts",async()=>{
  vi.stubEnv("DISCORD_BOT_TOKEN","sample");
  vi.stubEnv("DISCORD_GUILD_ID","10");
  try {
    await ingestPost(post);
    db.set("meta/intake", JSON.stringify({discord:{"1":"3"}}));
    const msg = {id:"2",channel_id:"1",author:{username:"Test"},timestamp:post.postedAt,content:"SL 98 TP 130",edited_timestamp:"2026-02-01T11:00:00Z"};
    expect(postFromDiscord(msg)?.url).toBe("https://discord.com/channels/10/1/2");
    vi.stubGlobal("fetch",vi.fn(async (url:string)=>Response.json(url.includes("/guilds/") ? [{id:"1",type:0,name:"desk"}] : url.includes("after=") ? [] : [msg,{...msg,id:"1"}])));
    await pollDiscord();
    expect(db.has("postEdits/discord__2")).toBe(true);
    expect(db.has("posts/discord__1")).toBe(false);
    expect(JSON.parse(db.get("meta/intake")!).discord["1"]).toBe("3");
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals(); }
});
it("links a call to the exact coach, market and post, excluding unrelated positions and raw account data", async()=>{
  db.set("calls/c", JSON.stringify({source:"coach",date:"2026-02-01",items:[{instrument:"ABC",postId:t.postId}]}));
  db.set("posts/discord__2",JSON.stringify({...post,reading:{items:[],trades:[t,{...t,instrument:"OTHER"}]},error:"private"}));
  db.set("trades/trade",JSON.stringify(t));
  db.set("trades/unrelated",JSON.stringify({...t,postId:"discord__4"}));
  db.set("meta/proprLive",JSON.stringify({on:true,account:"private",decisions:[{id:"trade",at:post.postedAt,why:"risk limit",ticket:null}]}));
  const res=await route({kind:"call",id:"c",instrument:"ABC"});
  const data=res.json.mock.calls[0][0];
  expect(data.records).toHaveLength(1);
  expect(data.records[0].propr).toMatchObject({status:"Skipped",detail:"risk limit"});
  expect(data.posts[0].reading.trades).toHaveLength(1);
  expect(JSON.stringify(data)).not.toContain("private");
  expect(res.set).toHaveBeenCalledWith("Cache-Control","private, no-store");
  expect((await route({id:"discord__2"})).sendStatus).toHaveBeenCalledWith(404);
});
it("distinguishes eligibility, a paper fill, a live wait, and an unfilled live order",()=>{
  expect(pilotOutcome(t.id,t,{positions:[],from:0} as never,true,now)).toMatchObject({status:"No record",detail:expect.stringContaining("Eligible now")});
  expect(pilotOutcome(t.id,t,{positions:[{...t,state:"open",tier:1,filledAt:123}]} as never,true,now)).toMatchObject({status:"Filled",at:123000});
  expect(proprOutcome(t.id,t,{waiting:[{id:t.id,off:0.021}]} as never,true,now)).toMatchObject({status:"Last waiting",detail:"2.1% from entry"});
  expect(proprOutcome(t.id,t,{trades:[{id:t.id,state:"done",ticket:{},how:"cancelled"}]} as never,true,now).status).toBe("Unfilled");
});
it("preserves intermediate source ids when later posts update levels",()=>{
  const parsed=parsedPostSchema.parse({kind:"trade",trades:[{instrument:"ABC",side:"long",status:"open",stop:102}]});
  const update=writesFor(parsed,{...post,messageId:"4"},t.source,null,[{...t,side:"long",lastPostId:"discord__3"}])[0];
  expect(update.data).toMatchObject({stop:102,sourcePosts:["discord__3","discord__4"]});
});

it("returns only Trading Brain metadata to the index",async()=>{
  db.set("brain/notes",JSON.stringify({title:"Sample",coach:"Alpha",text:"private",summary:"private"}));
  const res={set:vi.fn(),json:vi.fn()};
  await brainIndex({} as never,res as never);
  const files=res.json.mock.calls[0][0];
  expect(files[0]).toMatchObject({title:"Sample",coach:"Alpha"});
  expect(JSON.stringify(files)).not.toContain("private");
});
it("keeps Pilot seconds distinct from Propr milliseconds and reports only filled, closed results", () => {
  const done = {id:t.id,state:"done",ticket:{},seenAt:1,filledAt:2,closedAt:3,r:1.3,pnl:25};
  expect(pilotOutcome(t.id,t,{positions:[done]} as never,true,now)).toMatchObject({recorded:1000,filled:2000,closed:3000,resultR:1.3});
  const result = (x:object) => proprOutcome(t.id,t,{trades:[{...done,...x}]} as never,true,now);
  expect(result({at:1})).toMatchObject({recorded:1,filled:2,closed:3,pnl:25});
  expect(result({filledAt:undefined}).pnl).toBeUndefined();
  expect(result({state:"open"}).pnl).toBeUndefined();
});
