import { describe, expect, it } from "vitest";
import { proprOutcome, type SourcePost } from "@shared/call-audit";
import { asOf, closedAt, latency, signalHistory } from "@shared/signal-history";
import type { CandleDoc } from "@shared/call-sheet";

const start=1_800_000_000_000;
const at=(s:number)=>start+1000*s;
const iso=(s:number)=>new Date(at(s)).toISOString();
const post:SourcePost={origin:"Original",postedAt:iso(0),receivedAt:iso(15),finishedAt:iso(20),author:"Example",
  source:"discord-bot",text:"First wording",edits:[],images:0,
  reading:{items:[],trades:[{instrument:"TEST",side:"long",status:"planned",entry:100,stop:95,target:115,note:"plan"}]}};
const trade={id:"t",ticket:{side:"long",entry:100,stop:95,target:115},state:"done",at:at(26),filledAt:at(40),
  closedAt:at(80),fill:101,stop:110,how:"future reason"};
const propr=proprOutcome("t",undefined,{trades:[trade],decisions:[{id:"t",at:iso(26),ticket:trade.ticket}]} as never,true,at(100));
const record={label:"TEST closed",propr,pilot:{state:"none" as const,status:"",detail:""}};
const history=(p:SourcePost[],single=true)=>signalHistory(p,record,"TEST",single);

describe("call history without hindsight",()=>{
  it("keeps updated words, changed exits, final fills and future outcomes out of earlier steps",()=>{
    const follow:SourcePost={...post,origin:"Follow-up",postedAt:iso(45),receivedAt:iso(51),finishedAt:iso(55),
      text:"Update",reading:{items:[],trades:[{instrument:"TEST",side:"long",status:"open",stop:99,note:"Moved"}]}};
    const steps=history([follow,post]);
    expect(asOf(steps,0).history[0].text).toBeUndefined();
    const before=asOf(steps,steps.findIndex(s=>s.at===at(40)));
    expect(before.levels).toEqual({entry:100,stop:95,target:115});
    expect(JSON.stringify(before)).not.toMatch(/Update|Moved|closed|future reason|110/);
    expect(asOf(steps,steps.length-1).levels.stop).toBe(99);
    expect(asOf(history([post],false),99).levels).toEqual({});
    expect(asOf(history([{...post,finishedAt:undefined}]),99).levels).toEqual({});
  });
  it("withholds replacement wording until receipt and never dates an unseen revision",()=>{
    const p={...post,reworded:iso(42),queuedAt:iso(50),text:"replacement",edits:[
      {text:"missing receipt",at:iso(42),images:0},{text:"verified edit",at:iso(51),seenAt:iso(60),images:0}]};
    const steps=history([p]);
    expect(JSON.stringify(steps.filter(s=>s.at<at(50)))).not.toContain("replacement");
    expect(steps.some(s=>s.text==="missing receipt")).toBe(false);
    expect(steps.find(s=>s.text==="verified edit")?.at).toBe(at(60));
    expect(asOf(steps,99).levels).toEqual({});
  });
  it("clips by candle close, including at a boundary and with no earlier price",()=>{
    const doc={t:[start/1000,start/1000+60],c:[101,999],tf:60} as CandleDoc;
    expect(closedAt(doc,at(59))).toEqual([]);
    expect(closedAt(doc,at(60)).map(b=>b.close)).toEqual([101]);
    expect(closedAt(doc,at(119))).toHaveLength(1);
    expect(closedAt(undefined,at(120))).toEqual([]);
  });
  it("separates intake and order waits and ignores incomplete, reversed and archive times",()=>{
    expect(latency(post,propr).map(([,v])=>v)).toEqual([15000,5000,6000,14000]);
    expect(latency({...post,archived:true},propr)[0][1]).toBeNull();
    expect(latency({...post,finishedAt:iso(14)},propr)[1][1]).toBeNull();
    expect(latency(undefined,propr)[2][1]).toBeNull();
    expect(propr.execution?.costBps).toBe(100);
    const read=(t:object)=>proprOutcome("t",undefined,{trades:[t]} as never,true,at(100));
    expect(read({...trade,ticket:{...trade.ticket,side:"short"}}).execution?.costBps).toBe(-100);
    expect(read({...trade,shared:true}).execution).toBeUndefined();
    expect(read({...trade,ticket:{...trade.ticket,market:true}}).execution).toBeUndefined();
    expect(read({...trade,filledAt:undefined}).execution).toBeUndefined();
    expect(read({...trade,ticket:{...trade.ticket,rungs:[{entry:97}]}}).execution).toBeUndefined();
  });
});
