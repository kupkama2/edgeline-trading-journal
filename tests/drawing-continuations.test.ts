import { readFileSync } from "node:fs";
import { describe,expect,it } from "vitest";
import { drawingMatches, approach, canNotify, distanceToDeep, evidence, guidesFromChart, keepClear, reachedDeep, reactions, reviewResult, scanFresh } from "../shared/drawing-continuations";
import { firstPullback } from "../shared/retracement-assist";

const ms = 60_000;
const bar = (i:number,l:number,h:number,c=h)=>({t:i*ms,o:l,h,l,c,v:5});
const bars = [bar(1,101,103),bar(2,100,103),bar(3,105,110),bar(4,103,105),bar(5,102.2,103,102.24)];
const point = (i:number,price:number)=>({time:i*60,price});
const line = {id:"line",kind:"horizontal-line",points:[point(1,100.5)]};
const fib = {id:"fib",kind:"fib-retracement",points:[point(1,100),point(3,110)],style:{
  levels:[{coeff:.618,visible:false},{coeff:.7859,width:.01,visible:true},{coeff:.786,width:1,visible:true}]
}};
const vwap = {id:"v",kind:"anchored-vwap",points:[point(1.5,102)]};
const profile = {id:"p",kind:"fixed-range-volume-profile",points:[point(3,104),point(1,100)]};
const read = (...items:unknown[])=>guidesFromChart(JSON.stringify(items),bars,"1m",ms);
const leg = firstPullback(bars,1,"long")!;

describe("chart drawings as independent evidence",()=>{
  it("uses the shown ratios and direction, ignores shading steps and its own leg",()=>{
    const guides = read(fib);
    expect(guides.map(g=>g.price)).toEqual([102.14]);
    expect(read({...fib,style:{...fib.style,reverse:true}})[0].price).toBeCloseTo(107.86);
    expect(evidence(guides,leg,102.14)).toEqual([]);
    expect(evidence(read(line),leg,100.56)).toHaveLength(1);
    expect(evidence(read(line),leg,100.9)).toHaveLength(0);
  });
  it("does not revive hidden, unsupported, future or broken shapes",()=>{
    expect(read(null,{}, {...line,hidden:true},{...line,visibility:{minutes:{on:false}}},
      {...fib,style:{fibLevelsBasedOnLogScale:true}}, {...vwap,style:{vwapSource:"open"}},
      {...line,kind:"horizontal-ray",points:[point(8,101)]}, {...profile,style:{vp:{rows:24}}})).toEqual([]);
    expect(guidesFromChart("broken",bars,"1m",ms)).toEqual([]);
  });
  it("resolves seconds inside a candle and computes AVWAP at each close without looking ahead",()=>{
    const inside = read(vwap)[0];
    // As drawn: an anchor inside a candle starts at the next one.
    expect(inside.since).toBe(2*ms);
    expect(inside.curve!.has(ms)).toBe(false);
    const onGrid = {...vwap,points:[point(1,102)]};
    const [g] = read(onGrid);
    expect(g.since).toBe(ms);
    expect(g.curve!.get(ms)).toBeCloseTo((101+103+103)/3);
    expect(g.curve!.get(ms)).not.toBe(g.price);
    expect(reactions(bars,[g]).some(r=>r.t===2*ms && r.side==="long")).toBe(true);
    expect(guidesFromChart(JSON.stringify([onGrid,profile]),bars.slice(1),"1m",ms)).toEqual([]);
    expect(guidesFromChart(JSON.stringify([vwap,profile]),bars.filter(b=>b.t!==2*ms),"1m",ms)).toEqual([]);
  });
  it("uses a separate profile range, never invents volume or sees its own formation as a reaction",()=>{
    const guides = read(profile);
    expect(guides.map(g=>g.name)).toEqual(["≈ VAL","≈ POC","≈ VAH"]);
    expect(guides[0].range).toMatchObject({from:ms,to:3*ms});
    expect(reactions(bars,guides).every(r=>r.t>3*ms)).toBe(true);
    expect(guidesFromChart(JSON.stringify([vwap,profile]),bars.map(b=>({...b,v:undefined})),"1m",ms)).toEqual([]);
  });
  it("shows a profile once, nearest first, with the original anchors and no duplicate move", () => {
    const [f] = read(fib);
    const [p] = read(profile);
    const near = [{...p,price:100.04}, {...p,name:"≈ POC",price:99.99}, {...f,price:100}, {...p,id:"far",price:102}];
    expect(drawingMatches(near,100,leg)).toMatchObject([{label:"≈ POC",since:ms,until:3*ms}]);
    expect(drawingMatches(near,100)[0]).toEqual({label:"Fib .786",since:ms,until:3*ms,price:100,bps:0});
    expect(drawingMatches(near,100)[1].bps).toBeCloseTo(-1);
    expect(drawingMatches([{...f,price:100},{...f,id:"redrawn",price:100}],100)).toHaveLength(1);
  });
  it("keeps a horizontal line drawn right of the last candle",()=>{
    expect(evidence(read({...line,points:[point(8,102.2)]}),leg,102.14).map(g=>g.name)).toEqual(["Line"]);
    expect(read({...line,kind:"horizontal-ray",points:[point(5.5,102.2)]})).toHaveLength(1);
  });
  it("requires a closed rejection and deduplicates drawings touching the same wick",()=>{
    const guides = read(line,{...line,id:"copy"});
    expect(reactions(bars.slice(0,2),guides)).toEqual([]);
    expect(reactions(bars,guides)).toMatchObject([{side:"long",t:2*ms}]);
    const short = [bar(1,98,100,99),bar(2,99,101,100),bar(3,96,98,97)];
    expect(reactions(short,guides)).toMatchObject([{side:"short",t:2*ms}]);
    expect(reactions([bars[0],short[1],short[2]],guides)).toEqual([]);
    expect(reactions([short[0],bars[1],bars[2]],guides)).toEqual([]);
  });
});

describe("first pullback review and opt-in alert",()=>{
  it("requires approaching an untouched .786 on the correct side with evidence",()=>{
    expect(approach(leg,"long",102.24,["AVWAP"])).toBe(true);
    expect(approach(leg,"long",102.24,[])).toBe(false);
    expect(approach(leg,"long",103,["Line"])).toBe(false);
    expect(distanceToDeep(leg,"long",102)).toBeNull();
    const short = firstPullback([bar(1,108,110),bar(2,100,105,101),bar(3,105,107.8,107.7)],0,"short")!;
    expect(approach(short,"short",107.7,["Line"])).toBe(true);
    expect(approach(short,"short",108,["Line"])).toBe(false);
    const tested = firstPullback([...bars,bar(6,102,103)],1,"long")!;
    expect(approach(tested,"long",102.24,["Line"])).toBe(false);
    expect(reviewResult(tested)).toBe(".786 tested");
  });
  it("blocks stale ticks, rolled candles and missing bars",()=>{
    const tick = 5*ms;
    expect(canNotify(bars,leg,ms,tick,tick+200)).toBe(true);
    expect(canNotify(bars,leg,ms,tick,tick+31_000)).toBe(false);
    expect(canNotify(bars,leg,ms,tick+ms,tick+ms)).toBe(false);
    expect(canNotify(bars.filter(b=>b.t!==3*ms),leg,ms,tick,tick)).toBe(false);
  });
  it("knows .786 was reached when one candle runs through it or the origin",()=>{
    const after = (l:number,h=103) => [firstPullback([...bars,bar(6,l,h)],1,"long")!,"long",bar(6,l,h)] as const;
    expect(reachedDeep(leg,"long",bars[4])).toBe(false);
    expect(reachedDeep(...after(102.2))).toBe(false);
    for (const l of [102,101,99]) expect(reachedDeep(...after(l)),String(l)).toBe(true);
    expect(after(99)[0].state).toBe("invalidated");
    expect(reachedDeep(...after(101,111))).toBe(true);
  });
  it("drops an unclear saved row and keeps one the user marked",()=>{
    const row = {id:"a",result:".66 tested"}, marked = {...row,id:"b",grade:"Taken"}, other = {...row,id:"c"};
    expect(keepClear([row,marked,other],new Set(["a","b"]))).toEqual([{...marked,result:"Unclear"},other]);
  });
  it("lets the scan read one candle behind, never two",()=>{
    expect([5.5,6.5,7].map(n=>scanFresh(5*ms,ms,n*ms))).toEqual([true,true,false]);
  });
  it("separates a .66-only run from a pending or ambiguous pullback",()=>{
    expect(reviewResult(leg)).toBe(".66 tested");
    expect(reviewResult(firstPullback([...bars,bar(6,104,111)],1,"long")!)).toBe(".66 only");
    expect(reviewResult(firstPullback([...bars,bar(6,101,111)],1,"long")!)).toBeNull();
  });
});

it("keeps Setup and the watchlist available on both chart entry points",()=>{
  for (const page of ["public-chart","terminal"]) {
    const source = readFileSync("client/src/pages/"+page+".tsx","utf8");
    for (const feature of ["useRetracementAssist(","assist.control","assist.picker","assist.onDrawings","assist.onHistory","<WatchlistDock"]) {
      expect(source,page).toContain(feature);
    }
  }
});

it("treats the scan's address as the Terminal in the shell and the chat",()=>{
  expect(readFileSync("client/src/components/v3/shell-v3.tsx","utf8")).toContain('location === "/continuations"');
  expect(readFileSync("client/src/components/chat-panel.tsx","utf8").match(/terminal\|continuations/g)).toHaveLength(2);
});
