import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntakePost } from "../shared/call-sheet-intake";

// A message read once and seen again (its embed or chart drawn later), through the real store
// with the model stood in for. What comes out is what Pilot and Propr trade.
const answers: object[][] = [];
const asked: any[] = [];
/** Runs once while the model is reading. */
let during: (() => Promise<unknown>) | undefined;
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: async (request: any) => {
        asked.push(request);
        const meanwhile = during;
        during = undefined;
        await meanwhile?.();
        const trades = answers.shift();
        if (!trades) throw new Error("read more often than expected");
        return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ kind: "trade", confidence: 0.95, coach: null, headline: "", items: [], video: null, trades }) }] };
      },
    };
  },
}));

const COACH = "zz-alba";
const at = (min: number) => new Date(Date.UTC(2026, 2, 10, 14, min)).toISOString();
const post = (over: Partial<IntakePost> = {}): IntakePost => ({ source: "userscript", channelId: "111", messageId: "m1", author: "Somebody", postedAt: at(0), text: "BTC long", links: [], imageUrls: [], ...over });
const long = (over: object = {}) => ({ instrument: "BTC", side: "long", status: "planned", entry: 100, stop: null, target: null, r: null, note: "", ...over });
const IMAGE = ["https://cdn.example.com/chart.png"];

describe.skipIf(!process.env.DATABASE_URL)("a post seen again", () => {
  let intake: typeof import("../server/call-sheet-intake");
  let store: typeof import("../server/storage")["callSheetStore"];
  const key = process.env.ANTHROPIC_API_KEY;
  beforeAll(async () => {
    process.env.ANTHROPIC_API_KEY = "test-key";
    const storage = await import("../server/storage");
    await storage.initSchema();
    store = storage.callSheetStore;
    intake = await import("../server/call-sheet-intake");
  });
  beforeEach(async () => {
    answers.length = asked.length = 0;
    await store.clear();
    await store.set("meta", "channels", JSON.stringify({ channels: { "111": { coach: COACH, name: "desk" } } }), at(0));
    await store.set("meta", "sources", JSON.stringify({ sources: { [COACH]: { name: "Alba Quill" } } }), at(0));
  });
  afterAll(async () => {
    await store?.clear();
    if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = key;
  });
  const read = async (p: IntakePost, ...trades: object[]) => {
    answers.push(trades);
    expect((await intake.ingestPost(p)).stored).toBe(true);
    expect(await intake.parsePending(25, Date.parse(at(1)))).toBe(1);
    expect(answers).toHaveLength(0);
  };
  const trades = async () => (await store.list("trades")).map((r) => ({ id: r.id, ...JSON.parse(r.body) })).sort((a, b) => a.id.localeCompare(b.id));

  it("archives the first read, repeats, richer inputs and audit-only edits independently", async () => {
    const {sql} = await import("../server/db");
    const messageId = "history-test";
    const original = post({ messageId });
    await read(original, long());
    await intake.ingestPost(original);
    await read({...original, imageUrls:IMAGE}, long({ stop: 95 }));
    const edit = {...original, editedAt:at(2), text:"SL 97"};
    await intake.ingestPost(edit, new Date(at(3)), true);
    await intake.ingestPost(edit, new Date(at(4)), true);
    const rows = await sql`SELECT body FROM intake_evidence WHERE post_id='discord__history-test' ORDER BY recorded_at`;
    const events = rows.map(row => JSON.parse(row.body));
    expect(events).toHaveLength(5);
    expect(events[0].post).toEqual(original);
    expect(events[1].attempts[0].parsed.trades[0].stop).toBeUndefined();
    expect(events[3].attempts[0].parsed.trades[0].stop).toBe(95);
    expect(events[4]).toMatchObject({lookedBack:true,post:edit});
    expect(await trades()).toMatchObject([{ stop:95 }]);
    expect(await store.postsWaiting()).toHaveLength(0);
  });
  it("stores, reads and trades a post once when its history fails or hangs, and lets one hanging write do", async () => {
    let free = () => {};
    const history = vi.spyOn(store, "appendEvidence").mockRejectedValue(new Error("no table"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await read(post(), long());
      expect(history).toHaveBeenCalledTimes(2);
      history.mockClear().mockImplementation(() => new Promise<void>((done) => { free = done; }));
      await read(post({messageId:"m2",text:"ETH long"}), long({instrument:"ETH"}));
      expect(history).toHaveBeenCalledTimes(1);
      expect(asked).toHaveLength(2);
      expect(await trades()).toHaveLength(2);
      expect(await store.postsWaiting()).toHaveLength(0);
      free();
      await new Promise(setImmediate);
      history.mockResolvedValue(undefined);
      await intake.ingestPost(post({messageId:"m3"}));
      expect(history).toHaveBeenCalledTimes(2);
    } finally { free(); history.mockRestore(); error.mockRestore(); }
  }, 15000);
  it("keeps one receipt of a post whose Discord links were only signed again", async () => {
    const {sql} = await import("../server/db");
    const signed = (ex: string) => post({ messageId:"signed-test", imageUrls:["https://cdn.discordapp.com/attachments/1/2/a.png?ex=" + ex] });
    await intake.ingestPost(signed("1"));
    await intake.ingestPost(signed("2"));
    expect(await sql`SELECT 1 FROM intake_evidence WHERE post_id='discord__signed-test'`).toHaveLength(1);
  });
  it("reads the oldest post first, also when a later one moves a stop", async () => {
    await store.set("meta","channels",JSON.stringify({channels:{"111":{coach:COACH,name:"desk"},"222":{coach:"zz-bruno",name:"other"}}}),at(0));
    await intake.ingestPost(post({messageId:"old",channelId:"222",text:"ETH plan"}));
    await intake.ingestPost(post({messageId:"new",postedAt:at(1),text:"SL to BE"}));
    answers.push([]);
    await intake.parsePending(1,Date.parse(at(2)));
    expect(asked).toHaveLength(1);
    expect(JSON.stringify(asked[0].messages)).toContain("ETH plan");
  });
  it("shows the picture to the second look at a captioned chart", async () => {
    answers.push([long()],[long({stop:95})]);
    await intake.ingestPost(post({imageUrls:IMAGE,text:"BTC long here, the plan and the levels are all on the chart"}));
    await intake.parsePending(25,Date.parse(at(1)));
    const pictures = asked.map(a => a.messages[0].content.filter((c: any) => c.type === "image").map((c: any) => c.source.url));
    expect(pictures).toEqual([[],IMAGE]);
    expect(await trades()).toMatchObject([{stop:95}]);
  });
  it("uses the optional direct reader once even with a long caption", async () => {
    vi.stubEnv("CALL_SHEET_DIRECT_OPUS","on");
    try {
      const {sql} = await import("../server/db");
      await read(post({messageId:"direct-test",text:"A long caption and a trade on a chart to be examined https://www.tradingview.com/x/ABcd1234/"}),long());
      const rows = await sql`SELECT body FROM intake_evidence WHERE post_id='discord__direct-test' AND event_key LIKE 'read:%'`;
      expect(JSON.parse(rows[0].body).attempts).toMatchObject([{model:"claude-opus-5-5",images:["https://s3.tradingview.com/snapshots/a/ABcd1234.png"]}]);
    } finally { vi.unstubAllEnvs(); }
  });

  it("takes the levels an embed drawn later gives, though its text differs", async () => {
    await read(post(), long());
    await read(post({ text: "BTC long\nEntry 100, stop 95, target 120" }), long({ stop: 95, target: 120 }));
    expect(await trades()).toMatchObject([{ status: "planned", stop: 95, target: 120 }]);
  });
  it("takes the levels a chart drawn later gives, also when the other reader words the message differently", async () => {
    await read(post({ source: "discord-bot", text: "**BTC** long", editedAt: at(0) }), long());
    await read(post({ imageUrls: IMAGE }), long({ stop: 95 }));
    expect(await trades()).toMatchObject([{ stop: 95 }]);
  });
  it("reads the fuller wording when it comes before the first reading", async () => {
    await intake.ingestPost(post());
    await intake.ingestPost(post({ text: "BTC long, stop is 90 and not 95" }));
    expect(JSON.parse((await store.get("posts", "discord__m1"))!.body)).toMatchObject({ status: "new", text: "BTC long, stop is 90 and not 95" });
  });
  it("corrects both of two trades one post gave on the same market", async () => {
    await read(post(), long({ status: "open" }), long({ status: "open", entry: 90 }));
    await read(post({ imageUrls: IMAGE }), long({ status: "open", stop: 95 }), long({ status: "open", entry: 90, stop: 85 }));
    expect(await trades()).toMatchObject([{ entry: 100, stop: 95 }, { entry: 90, stop: 85 }]);
  });
  it("makes one trade of each market when the second reading lists them in another order", async () => {
    await read(post(), long({ stop: 95 }));
    await read(post({ imageUrls: IMAGE }), long({ instrument: "ETH", entry: 10, stop: 9 }), long({ stop: 95 }));
    expect((await trades()).map((t) => t.instrument).sort()).toEqual(["BTC", "ETH"]);
  });
  it("lets a later post move the stop and then close the trade", async () => {
    await read(post(), long({ status: "open", stop: 95 }));
    await read(post({ messageId: "m2", postedAt: at(30), text: "stop to entry" }), long({ status: "open", entry: null, stop: 100 }));
    await read(post({ messageId: "m3", postedAt: at(40), text: "out, full target" }), long({ status: "win", entry: null, r: 4 }));
    expect(await trades()).toMatchObject([{ status: "win", stop: 100, r: 4, lastPostId: "discord__m3" }]);
  });
  it("closes another post's trade when the chart shows this post was the exit", async () => {
    await read(post(), long({ status: "open", stop: 95 }));
    await read(post({ messageId: "m2", postedAt: at(30) }), long());
    await read(post({ messageId: "m2", postedAt: at(30), imageUrls: IMAGE }), long({ status: "win", r: 4 }));
    expect((await trades())[0]).toMatchObject({ status: "win", r: 4 });
  });
  // The chart of an older message drawn after a newer message was read. The newest message has the last word.
  describe("after a later message spoke of the trade", () => {
    const later = (over: Partial<IntakePost> = {}) => post({ messageId: "m2", postedAt: at(30), text: "update", ...over });
    const drawn = post({ imageUrls: IMAGE });
    it("keeps the stop the later message moved", async () => {
      await read(post(), long({ status: "open", stop: 95, target: 120 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(drawn, long({ status: "open", stop: 95, target: 120 }));
      expect(await trades()).toMatchObject([{ status: "open", stop: 100, target: 120, lastPostId: "discord__m2" }]);
    });
    it("still takes from the chart what the trade lacks", async () => {
      await read(post(), long({ status: "open", entry: null }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(drawn, long({ status: "open", stop: 95, target: 120 }));
      expect(await trades()).toMatchObject([{ entry: 100, stop: 100, target: 120 }]);
    });
    it("does not put a waiting order back to its old plan", async () => {
      await read(post(), long({ stop: 95 }));
      await read(later(), long({ status: "open", stop: 98 }));
      await read(drawn, long({ stop: 95 }));
      expect(await trades()).toMatchObject([{ status: "open", stop: 98 }]);
    });
    it("does not open again a trade a later message closed", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later(), long({ status: "win", entry: null, r: 4 }));
      await read(drawn, long({ status: "open", stop: 95, target: 120 }));
      expect(await trades()).toMatchObject([{ status: "win", r: 4 }]);
    });
    it("does not open again a trade that an update, read again, had spoken of", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(later({ messageId: "m3", postedAt: at(40), text: "out" }), long({ status: "win", entry: null, r: 4 }));
      await read(later({ imageUrls: IMAGE }), long({ status: "open", stop: 100 }));
      expect(await trades()).toMatchObject([{ status: "win", r: 4 }]);
    });
    it("leaves alone the trade that was closed and corrects the one that was not", async () => {
      await read(post(), long({ status: "open", stop: 95 }), long({ status: "open", entry: 90, stop: 85 }));
      const [first, second] = await trades();
      await store.set("trades", first.id, JSON.stringify({ ...first, id: undefined, status: "win", lastPostId: "discord__m2" }), at(30));
      await store.set("posts", "discord__m2", JSON.stringify({ ...later(), status: "parsed" }), at(30));
      await read(drawn, long({ status: "open", stop: 95 }), long({ status: "open", entry: 90, stop: 86 }));
      expect(await trades()).toMatchObject([{ id: first.id, status: "win", stop: 95 }, { id: second.id, status: "open", stop: 86 }]);
    });
    it("adds the other market of a chart that lists it first, once", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      const both = [long({ instrument: "ETH", entry: 10, stop: 9 }), long({ status: "open", stop: 95 })];
      await read(drawn, ...both);
      await read(post({ imageUrls: [...IMAGE, "https://cdn.example.com/two.png"] }), ...both);
      const all = await trades();
      expect(all).toHaveLength(2);
      expect(all.find((t) => t.instrument === "BTC")).toMatchObject({ status: "open", stop: 100 });
      expect(all.find((t) => t.instrument === "ETH")).toMatchObject({ entry: 10, stop: 9 });
    });
    it("does not write a chart of another market over a closed trade", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later(), long({ status: "win", entry: null, r: 4 }));
      await read(drawn, long({ instrument: "ETH", entry: 10, stop: 9 }));
      expect(await trades()).toMatchObject([{ instrument: "BTC", status: "win", r: 4 }, { instrument: "ETH", stop: 9 }]);
    });
    it("does not close a trade made after the message was written", async () => {
      await read(post(), long({ instrument: "ETH", entry: 10, status: "open" }));
      await read(later(), long({ status: "open", stop: 95 }));
      await read(drawn, long({ instrument: "ETH", entry: 10, status: "open" }), long({ status: "win", entry: null, r: 2 }));
      expect((await trades()).find((t) => t.postId === "discord__m2")).toMatchObject({ status: "open", stop: 95 });
    });
    it("keeps a plan the chart adds at another price", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(drawn, long({ status: "open", stop: 95 }), long({ entry: 80, stop: 75 }));
      expect(await trades()).toMatchObject([{ stop: 100 }, { status: "planned", entry: 80, stop: 75 }]);
    });
    it("takes the exit he edits into the older message", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(post({ text: "BTC long, closed here for three R", editedAt: at(50) }), long({ status: "win", r: 3 }));
      expect(await trades()).toMatchObject([{ status: "win", r: 3 }]);
    });
    it("takes the stop he edits into the older message, and keeps it when a chart between the two is drawn", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(post({ text: "BTC long, stop to 110 from here on", editedAt: at(50) }), long({ status: "open", stop: 110 }));
      await read(later({ imageUrls: IMAGE }), long({ status: "open", entry: null, stop: 100 }));
      expect(await trades()).toMatchObject([{ status: "open", stop: 110 }]);
    });
    it("records the trade a chart shows though a later message only planned one", async () => {
      await read(post());
      await read(later(), long({ entry: 90 }));
      await read(drawn, long({ status: "open", stop: 95 }));
      expect(await trades()).toMatchObject([{ status: "open", entry: 100, stop: 95 }, { status: "planned", entry: 90 }]);
    });
    it("fills how the trade began into the one a later message is in", async () => {
      await read(post());
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(drawn, long({ status: "open", entry: 98, entryHigh: 102, stop: 95, target: 120 }));
      expect(await trades()).toMatchObject([{ status: "open", entry: 100, entryZone: [98, 102], stop: 100, target: 120 }]);
    });
    it("keeps how the stop works when it fills it in", async () => {
      await read(post(), long({ status: "open" }));
      await read(later(), long({ status: "open", entry: null, target: 120 }));
      await read(drawn, long({ status: "open", stop: 95, invalidation: "H4 close below 95" }));
      expect(await trades()).toMatchObject([{ stop: 95, invalidation: "H4 close below 95", target: 120 }]);
    });
    it("ends the running one of two when the exit names no price", async () => {
      await read(post(), long({ status: "open", stop: 95 }), long({ status: "open", entry: 90, stop: 85 }));
      await read(later(), long({ status: "win", entry: null }));
      await read(drawn, long({ status: "loss", entry: null }));
      expect(await trades()).toMatchObject([{ status: "win" }, { status: "loss" }]);
    });
    it.each([["side", { side: "short" }], ["price", { status: "planned", entry: 120 }]])("makes no second trade when the chart gives another %s", async (_, over) => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(drawn, long({ status: "open", ...over }));
      expect(await trades()).toMatchObject([{ side: "long", status: "open", entry: 100, stop: 100 }]);
    });
    it("closes the trade on an exit first read after a later message", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later({ messageId: "m3", postedAt: at(40) }), long({ status: "open", entry: null }));
      await read(later({ text: "out" }), long({ status: "win", entry: null, r: 4 }));
      expect(await trades()).toMatchObject([{ status: "win", r: 4 }]);
    });
    it("takes an exit its second reading shows, though the edit came without a time", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(post({ text: "BTC long, closed here for three R" }), long({ status: "win", r: 3 }));
      expect(await trades()).toMatchObject([{ status: "win", r: 3 }]);
    });
    it("goes by when a message was written if its edit was there from the start", async () => {
      await read(post({ editedAt: at(50) }), long());
      await read(later(), long({ status: "open", entry: null, stop: 98 }));
      expect(await trades()).toMatchObject([{ status: "open", stop: 98 }]);
    });
    it("corrects in place a trade the later message did not speak of", async () => {
      await read(post(), long({ status: "open", stop: 95 }), long({ instrument: "ETH", entry: 1000, stop: 900 }), long({ entry: 80, stop: 75 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(drawn, long({ status: "open", stop: 95 }), long({ instrument: "ETH", side: "short", entry: 1100, stop: 1200 }), long({ entry: 88, stop: 85 }));
      expect(await trades()).toMatchObject([{ entry: 100, stop: 100 }, { instrument: "ETH", side: "short", entry: 1100 }, { entry: 88, stop: 85 }]);
      expect(await trades()).toHaveLength(3);
    });
    it("does not give one trade the stop of another", async () => {
      await read(post());
      await read(later(), long({ status: "open", entry: 80 }));
      await read(drawn, long({ status: "open", stop: 95, target: 120 }));
      expect(await trades()).toMatchObject([{ entry: 100, stop: 95 }, { entry: 80 }]);
      expect((await trades())[1].stop).toBeUndefined();
    });
    it("takes an exit told twice for one exit", async () => {
      const both = [long({ status: "win", entry: null, stop: 85 }), long({ status: "open", entry: 90, stop: 80 })];
      await read(post(), ...both);
      await read(later(), long({ status: "open", entry: null, stop: 88 }));
      await read(drawn, ...both);
      const all = await trades();
      expect(all).toMatchObject([{ status: "win", stop: 85 }, { status: "open", entry: 90, stop: 88 }]);
    });
    it("ends the trade he is in, not the plan beside it", async () => {
      await read(post(), long({ status: "open", stop: 95 }), long({ entry: 90, stop: 85 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(drawn, long({ status: "win", entry: null }));
      expect(await trades()).toMatchObject([{ status: "win", entry: 100 }, { status: "planned", entry: 90 }]);
    });
    it("moves the stop, first read after a newer message that names none", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later({ messageId: "m3", postedAt: at(40) }), long({ status: "open", entry: null }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      expect(await trades()).toMatchObject([{ status: "open", stop: 100, lastPostId: "discord__m3" }]);
      // The first message drawn late is older than both, and the second gave the stop.
      await read(drawn, long({ status: "open", stop: 95 }));
      expect(await trades()).toMatchObject([{ status: "open", stop: 100 }]);
    });
    it("opens the plan a newer message repeats at the same price", async () => {
      await read(post());
      await read(later(), long());
      await read(drawn, long({ status: "open", stop: 95 }));
      expect(await trades()).toMatchObject([{ status: "open", entry: 100, stop: 95 }]);
    });
    it.each([[null], [100]])("tells the trade he is in from the plan beside it when the chart names no price (first entry %s)", async (entry) => {
      await read(post(), long({ status: "open", entry, stop: 95 }), long({ entry: 90, stop: 85 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(drawn, long({ status: "open", entry: null, stop: 95 }), long({ entry: 90, stop: 85 }));
      const all = await trades();
      expect(all).toMatchObject([{ status: "open", stop: 100 }, { status: "planned", entry: 90, stop: 85 }]);
      expect(all[0].entry).toBe(entry ?? undefined);
    });
    it("ends the trade the exit is of when it names no price and the other does", async () => {
      await read(post(), long({ status: "open", stop: 95 }), long({ status: "open", entry: 90, stop: 85 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(drawn, long({ status: "win", entry: null }), long({ status: "open", entry: 90, stop: 85 }));
      expect(await trades()).toMatchObject([{ status: "win", entry: 100 }, { status: "open", entry: 90 }]);
    });
    it("ends the trade and not the plan, though the exit's price is nearer the plan", async () => {
      await read(post(), long({ status: "open", stop: 95 }), long({ entry: 90, stop: 85 }));
      await read(later(), long({ status: "open", entry: null, stop: 98 }));
      await read(drawn, long({ status: "loss", entry: 94 }));
      expect(await trades()).toMatchObject([{ status: "loss" }, { status: "planned", entry: 90 }]);
    });
    it("does not change how a stop works when it moves it", async () => {
      await read(post(), long({ status: "open", stop: 95 }));
      await read(later({ messageId: "m3", postedAt: at(40) }), long({ status: "open", entry: null }));
      await read(later(), long({ status: "open", entry: null, stop: 98, invalidation: "H4 close below 98" }));
      const [t] = await trades();
      expect(t).toMatchObject({ stop: 98 });
      expect(t.invalidation).toBeUndefined();
    });
    it("takes the levels a chart gives only the plan", async () => {
      await read(post(), long(), long({ status: "open", entry: 90, stop: 85 }));
      await read(later(), long({ status: "win", entry: null }));
      await read(drawn, long({ stop: 96, target: 120 }));
      expect(await trades()).toMatchObject([{ status: "planned", entry: 100, stop: 96, target: 120 }, { status: "win", entry: 90 }]);
    });
    it("takes the levels a chart gives only the plan on the other side", async () => {
      await read(post(), long({ status: "open", stop: 95 }), long({ side: "short", entry: 120 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(drawn, long({ side: "short", entry: 120, stop: 125 }));
      expect(await trades()).toMatchObject([{ side: "long", stop: 100 }, { side: "short", status: "planned", stop: 125 }]);
    });
    it("calls off the plan an exit names by its price when the trade is over", async () => {
      await read(post(), long({ status: "open", stop: 95 }), long({ entry: 90, stop: 85 }));
      await read(later(), long({ status: "win", entry: null }));
      await read(drawn, long({ status: "closed", entry: 90 }));
      expect(await trades()).toMatchObject([{ status: "win" }, { status: "closed", entry: 90 }]);
    });
    it("leaves the plan waiting when the chart shows only the trade another message opened", async () => {
      await read(post({ messageId: "m0" }), long({ status: "open", stop: 95 }));
      const update = { messageId: "m1", postedAt: at(10) };
      await read(post(update), long({ entry: 90, stop: 85 }), long({ status: "open", entry: null, stop: 96 }));
      await read(later(), long({ status: "open", entry: null, stop: 100 }));
      await read(post({ ...update, imageUrls: IMAGE }), long({ status: "open", entry: null, stop: 96 }));
      expect(await trades()).toMatchObject([{ status: "open", stop: 100 }, { status: "planned", entry: 90, stop: 85 }]);
    });
  });
  it("counts the day's reviews to the limit and no further, however many ask at once", async () => {
    const took = await Promise.all(Array.from({ length: 12 }, () => store.reserveReview("2026-03-10", 5)));
    expect(took.filter(Boolean)).toHaveLength(5);
  });
  it("drains more than a batch without another timer or duplicate model reads", async () => {
    vi.stubEnv("CALL_SHEET_DRAIN", "on");
    try {
      for (let i=0; i<26; i++) {
        answers.push([]);
        await intake.ingestPost(post({messageId: "burst-"+i, postedAt:at(i)}));
      }
      await Promise.all([intake.runIntake(), intake.runIntake()]);
      expect(answers).toHaveLength(0);
      expect(await store.postCounts()).toEqual({parsed:26});
    } finally { vi.unstubAllEnvs(); }
  });
  it("reads one bounded batch at a time while continuous reading is not switched on", async () => {
    for (let i = 0; i < 26; i++) await intake.ingestPost(post({ messageId: "batch-" + i, postedAt: at(i) }));
    answers.push(...Array.from({ length: 26 }, () => []));
    await intake.runIntake();
    expect(answers).toHaveLength(1);
    expect(await store.postCounts()).toEqual({ parsed: 25, new: 1 });
  });
  it("reads the fuller copy at once when a chart is drawn while the message is being read", async () => {
    await intake.ingestPost(post());
    during = () => intake.ingestPost(post({ imageUrls: IMAGE }));
    answers.push([long()], [long({ stop: 95 })]);
    await intake.parsePending(25, Date.parse(at(1)));
    expect(answers).toHaveLength(0);
    expect(await trades()).toMatchObject([{ entry: 100, stop: 95 }]);
    expect(await store.postCounts()).toEqual({ parsed: 1 });
  });
  it("does not read past the day's limit for a fuller copy", async () => {
    // A day of its own: the limit is counted by the server's day.
    const later = Date.parse("2026-03-12T14:00:00Z");
    vi.stubEnv("CALL_SHEET_PARSE_DAILY_MAX", "2");
    try {
      for (const i of [0, 1]) await intake.ingestPost(post({ messageId: "cap-" + i, postedAt: at(i) }));
      during = () => intake.ingestPost(post({ messageId: "cap-0", imageUrls: IMAGE }));
      answers.push([], [], []);
      await intake.parsePending(25, later);
      expect(answers).toHaveLength(1);
      expect(await store.postCounts()).toEqual({ parsed: 1, new: 1 });
    } finally { vi.unstubAllEnvs(); }
  });
  it("keeps a fuller message queued when an older read finishes late", async () => {
    const {id} = await intake.ingestPost(post());
    const row = (await store.get("posts", id))!;
    await intake.ingestPost(post({imageUrls: IMAGE}));
    expect(await store.finishPost(id, row.version, row.body, at(1))).toBe(false);
    expect(JSON.parse((await store.get("posts", id))!.body)).toMatchObject({status:"new",imageUrls:IMAGE});
  });
  it("only lets the owner replay a saved post and leaves every stored version alone", async () => {
    const express = (await import("express")).default;
    const {registerCallSheetRoutes} = await import("../server/call-sheet-api");
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      if (req.headers.owner) (req as any).account = { isOwner:true };
      next();
    });
    registerCallSheetRoutes(app);
    const server = app.listen(0,"127.0.0.1");
    await new Promise(resolve => server.once("listening",resolve));
    try {
      const base = "http://127.0.0.1:" + (server.address() as any).port + "/api/call-sheet/intake-";
      const now = new Date().toISOString();
      const id = "discord__a";
      await store.set("posts", id, JSON.stringify({...post({messageId:"a",postedAt:now}),receivedAt:now,
        status:"noise",coach:COACH,result:{kind:"noise",writes:0}}),now);
      const stamp = () => store.stamp(["posts","trades","calls","meta","videos","brain"]);
      const before = await stamp();
      const headers = {owner:"yes","Content-Type":"application/json"};
      const replay = (owner:boolean,confirm:boolean, key = id) => fetch(base+"replay",{
        method:"POST",headers:owner ? headers : {},body:JSON.stringify({id:key,confirm}),
      });
      expect((await replay(false,true)).status).toBe(404);
      expect((await replay(true,false)).status).toBe(400);
      expect(await (await fetch(base+"report",{headers})).json()).toMatchObject({candidates:[id]});
      answers.push([long()]);
      expect(await (await replay(true,true)).json()).toMatchObject({original:{kind:"noise"},opus:{kind:"trade"}});
      expect(await stamp()).toBe(before);
      expect(answers).toHaveLength(0);
      // A chart Opus cannot open is not paid for, also when asked for by its id.
      await store.set("posts","discord__b",JSON.stringify({...post({messageId:"b",postedAt:now,text:"https://www.tradingview.com/chart/ABcd1234/"}),
        receivedAt:now,status:"noise",coach:COACH,result:{kind:"noise",writes:0}}),now);
      expect((await fetch(base+"replay",{method:"POST",headers,body:JSON.stringify({id:"discord__b",confirm:true})})).status).toBe(404);
      expect((await replay(true,true)).status).toBe(409);
      expect(await (await fetch(base+"report",{headers})).json()).toMatchObject({candidates:[],previous:[{id}]});
      // Each failed attempt consumes a slot and cannot be billed again.
      for (let i = 1; i < 100; i++) {
        const key = "discord__missing-"+i;
        await store.set("posts",key,JSON.stringify({...post({messageId:"missing-"+i,postedAt:now}),receivedAt:now,
          status:"noise",coach:COACH,result:{kind:"noise",writes:0}}),now);
        expect((await replay(true,true,key)).status).toBe(502);
        if (i===1) expect((await replay(true,true,key)).status).toBe(409);
      }
      answers.push([long()]);
      expect((await replay(true, true)).status).toBe(429);
      expect(answers).toHaveLength(1);
    } finally { server.close(); }
  });
});
