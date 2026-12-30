import { expect, it } from "vitest";
import { trade } from "./helpers";
import { entryPointer, framedScale } from "@/lib/position-frame";
import { practicePlan } from "@/lib/practice";
import { withSheetEdits, listedSetup, coachSetup, callProgress, coachReturn, cleanCommentary } from "@/lib/call-progress";
import { originalItem } from "@shared/call-sheet-stats";
import { runningTrades } from "@shared/call-sheet-desk";
import { paperBox, proprOutcome } from "@shared/call-audit";
import { setupSnapshot, reactionReason } from "@shared/drawing-continuations";
import { livePnl } from "@shared/call-sheet-trades";
import { readingLate } from "@/lib/coach-reading";
import { cleanEntryContext, buildEntryContext } from "@shared/entry-context";
import { chartLevels } from "@/components/chart-levels";
import { fillHistory } from "@shared/fills";
import { evidenceLabels, executionRead, pairedResult, evidenceGroups, factorTrades } from "@/lib/trade-evidence";
import { statsAnswer } from "@shared/stats-answer";
import { REPLAY_VERSION } from "@shared/placement";

const at = "2026-02-01T10:00:00Z";
const call={source:"demo",id:"a",instrument:"XYZ",side:"long",status:"open",entry:100,stop:100,stopInitial:98,openedAt:at,postId:"discord__1"};
const take={kind:"tp",price:104,pct:50,at};

it("does not attribute commentary from another post, coach, market or ambiguous item",()=>{
  const item={instrument:"XYZ",postId:call.postId};
  const day={id:"day",source:"demo",date:at.slice(0,10),items:[item]};
  expect(originalItem(call,[day])).toEqual(item);
  expect(originalItem(call,[day,day])).toBeNull();
  expect(originalItem({...call,postId:undefined},[day])).toBeNull();
  expect(originalItem(call,[{...day,source:"other"},{...day,items:[{...item,instrument:"OTHER"},{...item,postId:"discord__2"}]}])).toBeNull();
  expect(cleanCommentary("Breakout (trades/one)")).toBe("Breakout");
});
it("keeps an older open call available but excludes old closed records",()=>{
  const ctx={now:Date.parse(at)+14*86400000,trades:[call,{...call,id:"b",status:"closed",closedAt:at}],candles:{},hidden:new Set<string>(),untracked:{coaches:new Set<string>(),trades:new Set<string>()},sources:{},tiers:{},calls:[]};
  expect(runningTrades(ctx,true).rich.map(t=>t.id)).toEqual(["a"]);
  expect(runningTrades(ctx).rich).toEqual([]);
});
it("uses the first stop and original shares, separately from price movement",()=>{
  expect(coachReturn({...call,events:[take]},106)).toEqual({move:3,estimate:{banked:1,floating:1.5,total:2.5}});
  expect(coachReturn({...call,side:"short",stopInitial:102,events:[{...take,price:96}]},94).estimate?.total).toBe(2.5);
  for (const events of [[{...take,pct:null}],[{...take,price:undefined}],[take,take],[take,{at,kind:"note",text:"added"}],[]])
    expect(coachReturn({...call,events},106).estimate).toBeNull();
  expect(coachReturn({...call,events:[take],own:{partials:[take]}},null).estimate).toBeNull();
  expect(callProgress(call,{tgtHit:123}).state).not.toContain("remaining");
});
it("keeps personal fills, conditions and changed risk out of the original coach view",()=>{
  const edited = withSheetEdits({...call, status:"planned", own:{entry:103,stop:94,stopInitial:94,filledAt:at}});
  expect(edited).toMatchObject({status:"open",entry:103,stopInitial:94});
  expect(coachSetup(edited)).toMatchObject({status:"planned",entry:100,stopInitial:98,own:undefined});
  expect(coachReturn(edited,106).move).toBeNull();
  const waiting = withSheetEdits({...call,status:"planned",trigger:"original",own:{cond:{said:"above 101"}}});
  expect(coachSetup(waiting).trigger).toBe("original");
  expect(coachReturn(withSheetEdits({...call,own:{stop:94,stopInitial:94}}),106).move).toBe(3);
});
it("does not turn a cancelled paper order into a fill",()=>{
  expect(paperBox({state:"done",seenAt:12,closedAt:13} as never)).toBeUndefined();
  expect(paperBox({state:"waiting",seenAt:12,want:42,stop0:40} as never)).toMatchObject({ahead:true,from:12000,entry:42,riskUnit:2});
  expect(paperBox({state:"done",seenAt:12,filledAt:13,closedAt:17,entry:41} as never)).toMatchObject({ahead:false,from:13000,to:17000,entry:41});
});
it("projects only recorded venue prices onto the coach chart",()=>{
  const t={id:"a",gap:3,fill:97,stop:94,filledAt:12,state:"open",ticket:{entry:96,target:101}};
  const read=(x:object)=>proprOutcome("a",call,{trades:[x]} as never,true,14).box;
  expect(read({...t,state:"resting",fill:undefined,filledAt:undefined,at:10})).toMatchObject({entry:99,ahead:true,from:10});
  expect(read({...t,state:"done",fill:undefined,filledAt:undefined})).toBeUndefined();
  expect(read(t)).toMatchObject({entry:100,stop:97,target:104});
  expect(read({...t,noTarget:true})?.target).toBeNull();
  expect(read({...t,fill:undefined})).toBeUndefined();
});
it("measures to the nearest visible-facing edge and full frame includes both ends",()=>{
  const p={entry:120,range:{lo:117,hi:123},stop:124};
  expect(entryPointer(p,100,x=>110-x,20)).toBe("↑ Entry zone · 17.00%");
  expect(entryPointer(p,120,x=>120-x,20)).toBeNull();
  expect(entryPointer(p,150,x=>150-x,20)).toBe("↓ Entry zone · 18.00%");
  expect(framedScale(80,100,{...p,stop:null},"full",[]).maxValue).toBe(123);
});
it("keeps an explicit editor target but hides the synthetic one",()=>{
  const t=trade({targetSource:"default"});
  expect(practicePlan(t)).toBeNull();
  expect(chartLevels(t).find(l=>l.label==="target")).toBeUndefined();
  expect(chartLevels(t,{initialTarget:115}).find(l=>l.label==="target")?.price).toBe(115);
});
it("uses entered quantity to date for the remaining size after adds",()=>{
  const rows=fillHistory(trade({fills:[{kind:"add",price:110,size:1,time:at},{kind:"partial",price:115,size:1.5,time:at}] as never}));
  expect(rows.map(r=>[r.avgEntry,r.left])).toEqual([[105,1],[105,.25]]);
});
it("only pairs resolved recorded plans, comparing before costs",()=>{
  const replay=JSON.stringify({v:REPLAY_VERSION,how:"target",T:3,held:3,w:[1,1,1,1,1],be:[1,1,1]});
  const t=trade({replay,fees:2});
  expect(pairedResult(t)?.actual).toBe(2);
  for (const patch of [{initialTarget:null},{initialTarget:120},{targetSource:"default"},{paper:true},{status:"pending"},{replay:replay.replace("target","open")}])
    expect(pairedResult({...t,...patch} as typeof t)).toBeNull();
});
it("separates entry repricing, fill differences and management without inventing unknown fills", () => {
  const ref={symbol:"TEST",venue:"binance",env:"live",entryOrderId:7,positionSide:"LONG",idea:{entry:100,stop:90},moves:[{kind:"entry",to:98},{kind:"stop",to:96}]};
  const held=trade({terminal:JSON.stringify(ref),entryPrice:99});
  expect(executionRead(held)).toMatchObject({fillR:0.1, repricedR:-0.2, stops:1});
  const short=trade({terminal:JSON.stringify({...ref,positionSide:"SHORT",idea:{entry:100,stop:110},moves:[]}),direction:"short",entryPrice:101});
  expect(executionRead(short)?.fillR).toBe(-0.1);
  expect(executionRead({...held, status:"pending"})).toBeNull();
  expect(executionRead({...held, terminal:JSON.stringify({...ref,addOrderIds:[10]})})).toBeNull();
  expect(executionRead(trade())).toBeNull();
  // Followed by the tracker: its plan is the fill itself, so there is nothing to compare.
  expect(executionRead({...held, terminal:JSON.stringify({...ref,tracked:true})})).toBeNull();
});
it("still groups a trade on a drawn fib that no setup names, beside other drawings", () => {
  const drawn=(names:string[])=>names.map((name,i)=>({id:String(i),name,since:60000,price:100}));
  const setup=setupSnapshot(100,"long",drawn(["Fib .5","Line"]))!;
  const labels=(s:typeof setup)=>evidenceLabels(trade({entryContext:JSON.stringify({v:1,side:"long",entry:100,stop:90,tf:"15m",on:{kind:"fib",name:"0.5",price:100,source:null},setup:s})}));
  expect(setup.ratio).toBeNull();
  expect(labels(setup)).toEqual(["Recorded Fib · 0.5"]);
});
it("keeps bounded drawing evidence without chart text, IDs or hidden settings", () => {
  const guides = [{id:"private",name:"AVWAP",since:60000,price:100.02,curve:new Map()}];
  const setup=setupSnapshot(100,"long",guides)!;
  const c=buildEntryContext({setup,entry:100,market:"TEST",side:"long",stop:90,target:null,tf:"15m",levels:[]})!;
  expect(cleanEntryContext(c)?.setup?.drawings).toEqual(setup.drawings);
  expect(JSON.stringify(c)).not.toContain("private");
  const bad={...c,setup:{...setup,drawings:[{...setup.drawings![0],label:"arbitrary"},{...setup.drawings![0],since:-1}]}};
  expect(cleanEntryContext(bad)?.setup?.drawings).toBeUndefined();
});
it("keeps placement-time evidence separate from unseen setups and wrong directions",()=>{
  const leg={state:"untested",from:90,to:110,levels:[{price:94.28,ratio:".786",touch:null}]};
  const setup=setupSnapshot(94.28,"long",[],{leg:leg as never,side:"long",mean:94.28,higherTf:"4h"});
  expect(setup).toMatchObject({touch:"untested",ratio:".786",avwap:true,higherTf:"4h"});
  const c=buildEntryContext({setup,entry:94.28,market:"TEST",side:"long",stop:90,target:null,tf:"15m",levels:[]});
  expect(cleanEntryContext(c)?.setup).toEqual(setup);
  const a=trade({entryContext:JSON.stringify(c)});
  const groups=new Map(evidenceGroups([a,trade({id:2}),trade({id:3,direction:"short",entryContext:a.entryContext})]));
  expect(groups.get(".786 · first test pending")).toEqual([a]);
  expect(groups.get("No setup evidence")).toHaveLength(2);
  expect(setupSnapshot(94.28,"short",[],{leg:leg as never,side:"long"})).toBeUndefined();
  expect(reactionReason("fib",[],[])).toContain("No qualifying close");
});
it("drills into exactly the trades behind a factor",()=>{
  const trades=Array.from({length:10},(_,i)=>trade({id:i+1,symbol:i<5?"ABC":"XYZ"}));
  const f=statsAnswer(trades).working.find(f=>f.id==="symbol:ABC")!;
  expect(factorTrades(trades,f)).toEqual(trades.slice(0,5));
});
it("measures a call the owner filled or kept open as the owner has it, and any other as the coach posted it",()=>{
  const candles={XYZ:{t:[1],c:[106]}} as never;
  const planned=withSheetEdits({...call,status:"planned",stop:98,own:{filledAt:at}});
  expect(livePnl(coachSetup(planned),candles)).toBeNull();
  expect(livePnl(listedSetup(planned),candles)?.R).toBe(3);
  const kept={...call,stop:98,keptOpen:"closed"};
  expect(listedSetup(kept)).toBe(kept);
  expect(listedSetup(withSheetEdits({...call,entry:undefined,own:{entry:103}})).entry).toBe(103);
  expect(listedSetup(withSheetEdits({...call,own:{entry:103,stop:94}})).entry).toBe(100);
});
it("calls the reading late only when both the scan and the intake are",()=>{
  const now=Date.parse(at), ago=(h:number)=>new Date(now-h*3600000).toISOString();
  expect(readingLate({feed:{lastRunAt:ago(1.2)}},now)).toBe(false);
  expect(readingLate({feed:{lastRunAt:ago(3)}},now)).toBe(true);
  expect(readingLate({feed:{lastRunAt:ago(3)},intake:{updatedAt:ago(0.1)}},now)).toBe(false);
  expect(readingLate({},now)).toBe(true);
});
