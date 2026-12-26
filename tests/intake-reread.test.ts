import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntakePost } from "../shared/call-sheet-intake";

// A message read once and seen again (its embed or chart drawn later, or after a follow-up), through the real store
// with the model stood in for. What comes out is what Pilot and Propr trade.
const answers: object[][] = [];
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    messages = {
      create: async () => {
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
    answers.length = 0;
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
  it("does not undo a follow-up, nor make a second trade beside it, when the first post is read again", async () => {
    await read(post(), long({ stop: 95 }));
    await read(post({ messageId: "m2", postedAt: at(30), text: "BTC in, stop to 100" }), long({ status: "open", stop: 100 }));
    await read(post({ imageUrls: IMAGE }), long({ instrument: "ETH", entry: 10, stop: 9 }), long({ stop: 95 }));
    const now = async () => (await trades()).map((t) => [t.instrument, t.status, t.stop]).sort();
    expect(await now()).toEqual([["BTC", "open", 100], ["ETH", "planned", 9]]);
    // And read once more, the market found later keeps its one trade.
    await read(post({ imageUrls: [...IMAGE, "https://cdn.example.com/2.png"] }), long({ instrument: "ETH", entry: 10, stop: 8 }), long({ stop: 95 }));
    expect(await now()).toEqual([["BTC", "open", 100], ["ETH", "planned", 8]]);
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
  it("does not open a closed trade again when a follow-up in the middle is read again", async () => {
    await read(post(), long({ status: "open", stop: 95 }));
    await read(post({ messageId: "m2", postedAt: at(30), text: "stop to entry" }), long({ status: "open", entry: null, stop: 100 }));
    await read(post({ messageId: "m3", postedAt: at(40), text: "out" }), long({ status: "win", entry: null }));
    await read(post({ messageId: "m2", postedAt: at(30), text: "stop to entry", imageUrls: IMAGE }), long({ status: "open", entry: null, stop: 100 }));
    expect(await trades()).toMatchObject([{ status: "win", stop: 100 }]);
  });
  it("counts the day's reviews to the limit and no further, however many ask at once", async () => {
    const took = await Promise.all(Array.from({ length: 12 }, () => store.reserveReview("2026-03-10", 5)));
    expect(took.filter(Boolean)).toHaveLength(5);
  });
});
