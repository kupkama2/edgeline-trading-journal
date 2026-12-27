import { it,expect } from "vitest";
import { coachInterval, tradeInterval } from "../shared/coach-interval";
import { intakePostSchema,parsedPostSchema,writesFor } from "../shared/call-sheet-intake";

it("opens only the exact post and instrument on the pictured chart interval",()=>{
  const t={instrument:"ABC",postId:"discord__1"};
  expect(tradeInterval(t,{...t,chartTimeframe:"240"})).toBe("4h");
  expect(tradeInterval(t,{...t,chartTimeframe:"240",postId:"discord__2"})).toBeUndefined();
  expect(tradeInterval(t,{...t,chartTimeframe:"240",instrument:"XYZ"})).toBeUndefined();
  expect(tradeInterval({...t,chartTimeframe:"H1"},{...t,chartTimeframe:"240"})).toBe("1h");
  for (const x of ["H4 close below 95","12h","15m trigger","constructor",null]) expect(coachInterval(x)).toBeUndefined();
});

it("persists the selected chart separately from a stop rule and clears it on a different post",()=>{
  const post=intakePostSchema.parse({channelId:"chan",messageId:"msg",postedAt:"2026-03-10T00:00:00Z",source:"userscript"});
  const parsed=parsedPostSchema.parse({kind:"trade",items:[{instrument:"ABC",chartTimeframe:"4h"}],
    trades:[{instrument:"ABC",side:"long",entry:100,stop:95,invalidation:"H1 close below 95"}]});
  const [call,trade]=writesFor(parsed,post,"coach",null);
  expect(trade.data).toMatchObject({chartTimeframe:"4h",invalidation:"H1 close below 95"});
  const next=parsedPostSchema.parse({kind:"call",items:[{instrument:"ABC",context:"Daily view"}]});
  const [updated]=writesFor(next,{...post,messageId:"other"},"coach",call.data!);
  expect((updated.data!.items as any)[0].chartTimeframe).toBeUndefined();
});
