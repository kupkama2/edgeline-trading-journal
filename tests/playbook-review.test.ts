import { afterEach, expect, it, vi } from "vitest";
import { lessons, verifyChecks } from "../server/playbook-evidence";
import { grade, results, type Review } from "../shared/playbook-review";
import { playbookTick } from "../server/playbook-review";
import type { PilotPos } from "../shared/pilot";

const db = new Map<string,string>();
const ask = vi.hoisted(()=>vi.fn());
vi.mock("@anthropic-ai/sdk",()=>({default:class {messages={create:ask}}}));
vi.mock("../server/storage",()=>({
  callSheetStore:{
    get:async(c:string,id:string)=>db.has(c+"/"+id)?{body:db.get(c+"/"+id),version:1}:null,
    ids:async(c:string)=>[...db.keys()].filter(k=>k.startsWith(c+"/")).map(k=>({id:k.split("/")[1]})),
    list:async(c:string)=>[...db].filter(([k])=>k.startsWith(c+"/")).map(([k,body])=>({id:k.split("/")[1],version:1,body})),
    reserveReview:async()=>true,
    saveReviewOnce:async(id:string,body:string)=>db.set("playbookReviews/"+id,body),
  }
}));
afterEach(()=>{db.clear();ask.mockReset();vi.unstubAllEnvs();});
const rule="Wait for a retest of the level.";
const second="Use the previous low as invalidation.";
const setup="Buy the retest. Stop below the low.";
const file=(coach:string,path="lesson.md")=>({id:"lesson",version:2,body:JSON.stringify({coach,path,text:rule+" "+second})});
const roster={one:{name:"Coach One",short:"CO"},other:{name:"Coach Two",short:"CO"}};
const docs=lessons([file("Coach One")],"one",roster,setup);
const check={document:0,rule,evidence:"Buy the retest",explanation:"Uses the retest.",verdict:"match" as const};
const answer=JSON.stringify({checks:[check,{...check,rule:second,evidence:"Stop below the low"}]});
it("restricts excerpts to exact coach metadata or a matching folder and rejects ambiguous aliases",()=>{
  expect(lessons([file("CO"),file("Other"),file("Coach One II"),file("","coaches/Coach-One/lesson.md"),file("Coach Two","coaches/one/x.md")],"one",roster,setup)).toHaveLength(1);
  expect(lessons([file("one")],"other",roster,setup)).toHaveLength(0);
});
it("requires both sides of the comparison and never counts duplicate rules as independent",()=>{
  const verified=verifyChecks(answer,setup,docs);
  expect(grade(verified)).toBe("Aligned");
  expect(grade([{...verified[0],verdict:"conflict"},verified[1]])).toBe("Mixed");
  expect(grade([{...verified[0],verdict:"conflict"}])).toBe("Conflict");
  const checks=verifyChecks(JSON.stringify({checks:[check,check,{...check,rule:"A made up rule with no citation"},{...check,rule:second,evidence:"invented"}]}),setup,docs);
  expect(checks).toHaveLength(1);
  expect(grade(checks)).toBe("Unclear");
  expect(grade([])).toBe("Unclear");
});
it("uses the frozen paper plan, excludes retrospective, changed and unfilled trades, and counts feedback separately",()=>{
  const r={key:"key",tradeId:"t",instrument:"ABC",source:"one",planned:true,at:10000,side:"long",entry:100,stop:95,grade:"Mixed"} as Review;
  const p={id:"t",instrument:"ABC",source:"one",state:"done",side:"long",want:100,stop0:95,filledAt:11,closedAt:20,r:1.2} as PilotPos;
  const row=(change:Partial<PilotPos>,edit:Partial<Review>={})=>results([{...r,...edit}],[{...p,...change}],new Map([["key","accurate"]]))[1];
  expect(row({})).toMatchObject({closed:1,totalR:1.2,wins:1,accurate:1,rated:1});
  for(const x of [{filledAt:10},{filledAt:undefined},{source:"other"},{want:103},{stop0:90},{state:"waiting" as const},{r:NaN}]) expect(row(x).closed).toBe(0);
  expect(row({},{planned:false}).closed).toBe(0);
});
it("only runs automatically after opt-in and never submits account or outcome fields or rewrites a trade",async()=>{
  vi.stubEnv("ANTHROPIC_API_KEY","fake");
  vi.stubEnv("CALL_SHEET_PARSE","on");
  vi.stubEnv("PLAYBOOK_DAILY_LIMIT","25");
  const now=Date.now();
  const trade=JSON.stringify({source:"one",instrument:"ABC",entry:100,stop:95,side:"long",status:"planned",note:setup,openedAt:new Date(now-300000).toISOString(),own:{stop:777777},r:888888});
  db.set("trades/test",trade);
  db.set("brain/lesson",file("one").body);
  await playbookTick(now);
  expect(ask).not.toHaveBeenCalled();
  db.set("playbookSettings/reviews",JSON.stringify({on:true}));
  ask.mockResolvedValue({stop_reason:"end_turn",content:[{type:"text",text:answer}]});
  await playbookTick(now+61000);
  await playbookTick(now+122000);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(ask.mock.calls)).not.toMatch(/777777|888888/);
  expect(db.get("trades/test")).toBe(trade);
  const review=[...db].find(([k])=>k.startsWith("playbookReviews/"))!;
  expect(JSON.parse(review[1])).toMatchObject({tradeId:"test",grade:"Aligned",planned:true,automatic:true});
});
