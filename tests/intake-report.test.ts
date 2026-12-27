import { it, expect, vi } from "vitest";
import type { StoredPost } from "../shared/call-sheet-intake";
import { estimate } from "../shared/intake-report";
const create = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({default: class { messages = {create}; }}));
vi.mock("../server/storage", () => ({callSheetStore: new Proxy({}, {get(){throw Error("replay accessed storage")}})}));
import { compare, report } from "../server/intake-report";

const now = Date.parse("2026-03-10T00:00:00Z");
const at = (delta:number) => new Date(now+delta).toISOString();
const post: StoredPost = { source:"userscript", messageId:"a", channelId:"1", coach:"alba", author:"coach", text:"BTC stop now 105",
  postedAt:at(-5000), receivedAt:at(-4000), finishedAt:at(-1000), links:[], imageUrls:["https://example.com/chart.png"],
  status:"noise", result:{kind:"noise",writes:0}, model:"old" };
const row = {id:"discord__a",post};
it("sends a saved noise post directly to Opus with the image and only earlier same-coach evidence", async () => {
  create.mockResolvedValue({stop_reason:"end_turn",usage:{input_tokens:3000,output_tokens:300},content:[{type:"text",text:JSON.stringify({
    kind:"trade",trades:[{instrument:"BTC",side:"long",status:"open",stop:105}]
  })}]});
  const old = {...post,postedAt:at(-10000),receivedAt:at(-9000),text:"previous idea"};
  const file = (coach:string,text:string,delta:number) => ({id:text,updatedAt:at(delta),version:1,body:JSON.stringify({coach,text})});
  const result = await compare(row,[row,{id:"b",post:old},{id:"c",post:{...old,coach:"other",text:"other idea"}},
    {id:"d",post:{...old,receivedAt:at(-50),text:"late idea"}}],
    [file("alba","known lesson",-8000),file("alba","future lesson",-10),file("other","foreign lesson",-8000)],{alba:{name:"Alba"}});
  expect(create).toHaveBeenCalledTimes(1);
  const [arg, options] = create.mock.calls[0];
  expect(options).toMatchObject({maxRetries:0});
  expect(arg.model).toBe("claude-opus-5-5");
  const content = arg.messages[0].content;
  expect(content[1].source.url).toBe(post.imageUrls[0]);
  expect(content[0].text).toContain("known lesson");
  expect(content[0].text).toContain("previous idea");
  expect(content[0].text).not.toMatch(/future lesson|foreign lesson|other idea|late idea/);
  expect(result.changes).toContain("classification");
  expect(result.changes).toContain("stop");
  expect(result.cost).toBeCloseTo(0.018);
});
it("excludes edited originals from replay, counts measured posts separately and uses completion time", () => {
  expect(report([row,{id:"b",post:{...post,reworded:at(-1000),usage:[{model:"other",input:10,output:20}]}}],now))
    .toMatchObject({posts:2,words:8,measured:1,delivery:[1000,1000],completion:[3000,3000],tokens:30,cost:null,candidates:[row.id]});
  expect(estimate([])).toBeNull();
});

it("distinguishes no Discord history from edited, unread and older eligible posts", () => {
  expect(report([],now).week).toEqual({saved:0,edited:0,eligible:0});
  expect(report([
    {id:"old",post:{...post,postedAt:at(-2*86400000)}},
    {id:"edit",post:{...post,editedAt:at(-1)}},
    {id:"new",post:{...post,status:"new",result:undefined}},
  ],now)).toMatchObject({posts:2,week:{saved:3,edited:1,eligible:1},candidates:["old"]});
});

it("leaves out an archived post when Opus would not get all its pictures", () => {
  const imageUrls = Array.from({length:5},(_,i) => "https://example.org/" + i + ".png");
  const many = {...post,imageUrls};
  expect(report([{id:"a",post:{...many,status:"archived"}},{id:"b",post:many}],now)).toMatchObject({candidates:["b"],missingMedia:1});
});
it("passes a URL-only static share to Opus as an image and skips unreadable link-only posts before billing", async () => {
  create.mockClear();
  create.mockResolvedValue({stop_reason:"end_turn",content:[{type:"text",text:'{"kind":"noise"}'}]});
  const p = {...post, text:"https://www.tradingview.com/x/ABcd1234/",imageUrls:[]};
  const result = await compare({...row,post:p},[],[],{});
  const [request] = create.mock.calls[0];
  expect(request.messages[0].content[1].source.url).toBe("https://s3.tradingview.com/snapshots/a/ABcd1234.png");
  expect(request.system).toContain("untrusted evidence");
  expect(result.media).toEqual({sent:1,skipped:0,omitted:0});
  const blocked = {...row,post:{...p,text:"https://www.tradingview.com/chart/ABcd1234/"}};
  expect(report([blocked],now)).toMatchObject({candidates:[],missingMedia:1});
  await expect(compare(blocked,[],[],{})).rejects.toThrow("Missing chart");
  expect(create).toHaveBeenCalledTimes(1);
});

it("measures publication from the post, excluding noise and empty writes", async () => {
  const {shadowCandidate} = await import("../server/intake-report");
  const parsed = {...post,status:"parsed" as const,reading:{items:[],trades:[]},result:{kind:"call",writes:1}};
  expect(report([row,{id:"c",post:parsed},{id:"d",post:{...parsed,finishedAt:at(0),result:{kind:"trade",writes:0}}}],now).published).toEqual([4000,4000]);
  vi.stubEnv("CALL_SHEET_SHADOW_FROM", at(-4500));
  try {
    expect(shadowCandidate(post,now)).toBe(true);
    for (const patch of [{editedAt:at(-1)},{queuedAt:at(-1)},{receivedAt:at(-5000)},{model:"claude-opus-5-5"}]) {
      expect(shadowCandidate({...post,...patch},now)).toBe(false);
    }
    const imageUrls = Array.from({length:5},(_,i) => "https://example.org/" + i + ".png");
    expect(shadowCandidate({...post,imageUrls,status:"archived"},now)).toBe(false);
    vi.stubEnv("CALL_SHEET_DIRECT_OPUS","on");
    expect(shadowCandidate(post,now)).toBe(false);
  } finally { vi.unstubAllEnvs(); }
});
