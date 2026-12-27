import { it, expect } from "vitest";
import { writesFor, parsedPostSchema, intakePostSchema } from "../shared/call-sheet-intake";
import { delayedSignal } from "../shared/intake-delay";
const at = "2026-03-10T00:00:00Z";
it("marks new delayed entries and levels while preserving the original timing on updates", () => {
  const p = intakePostSchema.parse({channelId:"chan",messageId:"msg",postedAt:at,source:"userscript"});
  const parsed = parsedPostSchema.parse({kind:"trade",items:[{instrument:"ABC",levels:[{price:100,kind:"support"}]}],
    trades:[{instrument:"ABC",side:"long",entry:100,stop:95,status:"planned"}]});
  const now = Date.parse(at)+2400000;
  const [call,trade] = writesFor(parsed,p,"coach",null,[],[],now);
  expect(delayedSignal(trade.data!)).toBe(true);
  expect(delayedSignal((call.data!.items as any)[0].levels[0])).toBe(true);
  const updated = writesFor({...parsed,items:[],trades:[{...parsed.trades[0],entry:undefined,status:"open",stop:97}]},
    {...p,messageId:"update"},"coach",null,[{id:"t",instrument:"ABC",side:"long",planned:false,entry:100}],[],now);
  expect(updated[0]).toMatchObject({op:"update",data:{stop:97}});
  expect(updated[0].data).not.toHaveProperty("intakeDelayMs");
});

it.skipIf(!process.env.DATABASE_URL)("claims a post once across workers, manual requests, failures and UTC days", async () => {
  const {callSheetStore:store,initSchema} = await import("../server/storage");
  await initSchema();
  const day = at.slice(0,10);
  const claims = await Promise.all([store.reserveComparison("unique",day,"shadow"),store.reserveComparison("unique",day,"manual")]);
  expect(claims.filter(Boolean)).toHaveLength(1);
  await store.finishComparison("unique",null);
  expect(await store.reserveComparison("unique","2026-03-11","manual")).toBe(false);
  expect((await store.comparisonHistory(day)).find(r=>r.post_id==="unique")?.status).toBe("failed");
  for (let n=1;n<100;n++) expect(await store.reserveComparison("budget-"+n,day,"shadow")).toBe(true);
  expect(await store.reserveComparison("over",day,"manual")).toBe(false);
});

it("measures a direct Discord message, ignoring non-Discord links and future ids", async () => {
  const {pushedTiming}=await import("../shared/intake-delay");
  const now=Date.parse(at);
  const id=String(BigInt(now-1420070400000)<<22n);
  expect(pushedTiming({link:"https://discord.com/channels/1/2/"+id},now+1200000)).toEqual({intakeDelayMs:1200000});
  expect(pushedTiming({postId:"discord__"+id},now+30000)).toEqual({intakeDelayMs:30000});
  expect(pushedTiming({postId:"discord__"+id},now-1)).toEqual({});
  expect(pushedTiming({link:"https://example.org/"+id},now)).toEqual({});
});
