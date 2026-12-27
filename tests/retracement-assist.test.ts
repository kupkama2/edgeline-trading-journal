import { describe, expect, it } from "vitest";
import { anchoredMean, firstPullback, latestOrigin, nearby, originIndex, rangeSnapshot } from "../shared/retracement-assist";

function bars(range: [number,number][]) {
  return range.map(([l,h],i) => ({l,h,o:l,c:h,t:(i+1)*60000,v:1}));
}
const start = bars([[100,102],[103,110],[106,109]]);
const anchor = { t:60000,ms:180000,interval:"3m" };

describe("first continuation after the chosen move", () => {
  it("uses the last confirmed origin on the chosen side and ignores the unfinished bar", () => {
    const data = bars([10,9,8,7,6,5,6,7,8,11,13,15,12,10,9,8,6,5].map(x => [x,x]));
    expect(latestOrigin(data,"long")).toBe(data[5].t);
    expect(latestOrigin(data,"short")).toBe(data[11].t);
    expect(latestOrigin(data.slice(0,-1),"short")).toBeUndefined();
  });

  it("locates the reaction wick inside the original timeframe without moving the range", () => {
    const data = bars([[108,110],[100,106],[106,109],[97,120]]);
    expect(originIndex(data,anchor,60000,"long")).toBe(1);
    expect(originIndex(data,anchor,60000,"short")).toBe(0);
    expect(originIndex(data.slice(1),anchor,60000,"long")).toBe(-1);
    expect(originIndex(data,anchor,3600000,"long")).toBe(-1);
  });

  it("ignores an unfinished extension and mirrors a short", () => {
    const data = bars([[100,102],[103,110],[106,120]]);
    const leg = firstPullback(data,0,"long")!;
    expect(leg.state).toBe("untested");
    expect(leg.levels.map(l => l.price)).toEqual([102.14,103.4]);
    const short = firstPullback(bars([[108,110],[100,107],[90,104]]),0,"short")!;
    expect(short.levels.map(l => l.price)).toEqual([107.86,106.6]);
    expect(firstPullback(start.slice(0,2),0,"long")!.state).toBe("forming");
  });

  it("tracks the first .66 and .786 separately, even on a live touch", () => {
    const data = bars([[100,102],[103,110],[103,107],[102,105],[102,104],[108,113]]);
    expect(firstPullback(data.slice(0,3),0,"long")!.levels.map(l => l.touch)).toEqual([null,180000]);
    const leg = firstPullback(data,0,"long")!;
    expect(leg.levels.map(l => l.touch)).toEqual([240000,180000]);
    expect(leg.state).toBe("complete");
    expect(leg.to).toBe(110);
  });

  it("counts a level the candle of the new high closed through, on either side", () => {
    const close = (b: ReturnType<typeof bars>, c: number) => [...b.slice(0,-1),{...b[b.length-1],c},{...b[b.length-1],t:240000,l:c,h:c,c}];
    const long = firstPullback(close(bars([[100,102],[103,110],[103.6,120]]),104),0,"long")!;
    expect(long).toMatchObject({state:"touched",to:120});
    expect(long.levels.map(l => l.touch)).toEqual([180000,180000]);
    const short = firstPullback(close(bars([[108,110],[100,107],[90,106]]).map(b => ({...b,c:b.l})),104),0,"short")!;
    expect(short).toMatchObject({state:"touched",to:90});
    expect(short.levels.map(l => l.touch)).toEqual([null,180000]);
  });

  it("does not claim a fresh pullback after a break, gap or unknowable intrabar order", () => {
    for (const [end,state] of [[[99,104],"invalidated"],[[101,102],"ambiguous"],[[102,111],"ambiguous"]] as const) {
      expect(firstPullback([...start,{...start[2],t:240000,l:end[0],h:end[1]}],0,"long")!.state).toBe(state);
    }
    expect(firstPullback([],0,"long")).toBeNull();
  });
});

describe("independent volume and context windows", () => {
  it("anchors HLC3 by actual volume, and declines unavailable or partial data", () => {
    const data = bars([[5,8],[9,12],[12,15]]);
    data[2].v = 3;
    expect(anchoredMean(data,120000).map(p=>p.v)).toEqual([11,13.25]);
    expect(anchoredMean(data,0)).toEqual([]);
    const missing = data.map(b => ({...b,v:undefined}));
    expect(anchoredMean(missing,60000)).toEqual([]);
    expect(rangeSnapshot(missing,60000,180000,"1m")).toBeNull();
    expect(rangeSnapshot(data,0,180000,"1m")).toBeNull();
  });

  it("keeps a frozen range independent of later bars and reports only nearby references", () => {
    const range = rangeSnapshot(start,120000,60000,"1m")!;
    expect(range).toEqual(rangeSnapshot(start.slice(0,2),60000,120000,"1m"));
    expect(nearby(100,{...anchor,price:100.04,source:"Fib"},undefined,100.21)).toEqual(["3m Fib"]);
    expect(nearby(range.poc,undefined,range,range.poc)).toEqual(expect.arrayContaining(["POC","AVWAP"]));
  });
});
