import { afterEach, describe, expect, it, vi } from "vitest";
import {
  coachForPost,
  followedFrom,
  intakeBodySchema,
  parseYoutubeFeed,
  parsedPostSchema,
  postDocId,
  silentChannels,
  videoTier,
  withHeartbeat,
  writesFor,
  type ChannelMap,
  type IntakePost,
} from "../shared/call-sheet-intake";

const DB = !!process.env.DATABASE_URL;

// Made-up coaches and channels: nothing here is anyone real.
const SOURCES = { "zz-alba": { name: "Alba Quill", short: "ALB" }, "zz-borek": { name: "Borek Vane" }, "zz-cyra": { name: "Cyra Moss" } };
const CHANNELS: ChannelMap = { "111": { coach: "zz-alba", name: "alba-desk" }, "222": { coaches: ["zz-alba", "zz-borek"], name: "streams" }, "333": { coach: "zz-cyra", name: "cyra", quiet: true } as never };
const post = (over: Partial<IntakePost> = {}): IntakePost => ({ source: "discord-bot", channelId: "111", messageId: "m1", author: "Somebody", postedAt: "2026-03-10T14:00:00.000Z", text: "", links: [], imageUrls: [], ...over });

describe("who a post is from", () => {
  it("is the channel's coach when the channel has one", () => {
    expect(coachForPost(post(), CHANNELS, SOURCES)).toBe("zz-alba");
  });
  it("is the presenter named in a shared channel, and nobody when it cannot be told", () => {
    expect(coachForPost(post({ channelId: "222", text: "Live now with Borek: ES levels" }), CHANNELS, SOURCES)).toBe("zz-borek");
    expect(coachForPost(post({ channelId: "222", author: "Alba Quill", text: "stream" }), CHANNELS, SOURCES)).toBe("zz-alba");
    expect(coachForPost(post({ channelId: "222", text: "Alba and Borek together" }), CHANNELS, SOURCES)).toBeNull();
    expect(coachForPost(post({ channelId: "222", text: "Cyra Moss today" }), CHANNELS, SOURCES)).toBeNull();
    expect(coachForPost(post({ channelId: "999", text: "hello" }), CHANNELS, SOURCES)).toBeNull();
  });
  it("reads a followed channel's webhook name", () => {
    expect(followedFrom("Some Server #zz-alba")).toEqual({ server: "Some Server", channel: "zz-alba" });
    expect(followedFrom("just a name")).toBeNull();
  });
});

describe("the intake body", () => {
  it("takes one post or a batch, and names a post by source and message", () => {
    expect(intakeBodySchema.safeParse(post()).success).toBe(true);
    expect(intakeBodySchema.safeParse({ posts: [post(), post({ messageId: "m2" })] }).success).toBe(true);
    expect(intakeBodySchema.safeParse({ posts: [] }).success).toBe(false);
    expect(intakeBodySchema.safeParse({ ...post(), source: "elsewhere" }).success).toBe(false);
    expect(postDocId(post())).toBe("discord-bot__m1");
  });
});

describe("the heartbeat", () => {
  it("moves a channel's last post forward, never back", () => {
    const a = withHeartbeat({}, post());
    expect(a.channels?.["111"].lastAt).toBe("2026-03-10T14:00:00.000Z");
    expect(withHeartbeat(a, post({ postedAt: "2026-03-10T13:00:00.000Z" }))).toBe(a);
    expect(withHeartbeat(a, post({ postedAt: "2026-03-10T15:00:00.000Z" })).channels?.["111"].lastAt).toBe("2026-03-10T15:00:00.000Z");
  });
  it("names channels quiet for over two hours on a weekday, and leaves weekends and quiet-marked channels alone", () => {
    const meta = { channels: { "111": { lastAt: "2026-03-10T10:00:00.000Z", source: "discord-bot" as const }, "222": { lastAt: "2026-03-10T13:30:00.000Z", source: "discord-bot" as const }, "333": { lastAt: "2026-03-09T10:00:00.000Z", source: "discord-bot" as const } } };
    const tue = Date.parse("2026-03-10T14:00:00.000Z");
    expect(silentChannels(meta, CHANNELS, tue).map((c) => [c.name, c.hoursQuiet])).toEqual([["alba-desk", 4]]);
    expect(silentChannels(meta, CHANNELS, Date.parse("2026-03-14T14:00:00.000Z"))).toEqual([]);
  });
});

describe("a video's tier", () => {
  const rules = [
    { coach: "zz-alba", titleMatch: "daily update", tier: "watch" as const },
    { coach: "zz-alba", tier: "skim" as const },
    { coach: "zz-borek", titleMatch: "*", tier: "log" as const },
  ];
  it("is the first rule that fits the presenter and the title", () => {
    expect(videoTier({ coach: "zz-alba", title: "Daily Update: ES and NQ" }, rules, {})).toEqual({ tier: "watch", rule: 0 });
    expect(videoTier({ coach: "zz-alba", title: "Q&A" }, rules, {})).toEqual({ tier: "skim", rule: 1 });
    expect(videoTier({ coach: "zz-borek", title: "anything" }, rules, {})).toEqual({ tier: "log", rule: 2 });
  });
  it("goes by the coach's tier when no rule fits", () => {
    expect(videoTier({ coach: "zz-cyra", title: "x" }, rules, { "zz-cyra": "t1" })).toEqual({ tier: "skim", rule: null });
    expect(videoTier({ coach: "zz-cyra", title: "x" }, rules, { "zz-cyra": "muted" })).toEqual({ tier: "skip", rule: null });
    expect(videoTier({ coach: "zz-cyra", title: "x" }, rules, {})).toEqual({ tier: "log", rule: null });
  });
});

describe("a YouTube feed", () => {
  it("reads each entry's id, title, time and channel", () => {
    const xml = `<feed><entry><yt:videoId>abcdefghijk</yt:videoId><title>Daily Update &amp; plan</title><author><name>Alba Quill</name></author><published>2026-03-10T08:00:00+00:00</published></entry><entry><title>no id</title></entry></feed>`;
    expect(parseYoutubeFeed(xml)).toEqual([{ videoId: "abcdefghijk", title: "Daily Update & plan", published: "2026-03-10T08:00:00+00:00", url: "https://www.youtube.com/watch?v=abcdefghijk", author: "Alba Quill" }]);
  });
});

describe("what a read post writes", () => {
  it("merges a call into the coach's day by instrument, files trades by post, and keeps a video by its id", () => {
    const parsed = parsedPostSchema.parse({
      kind: "call",
      confidence: 0.9,
      headline: "Range day",
      items: [{ instrument: "es", bias: "bullish", context: "holding the low", levels: [{ kind: "support", price: 5000 }] }],
      trades: [{ instrument: "BTC", side: "long", entry: 60000, stop: 59000 }],
      video: { title: "Daily Update", url: "https://youtu.be/abcdefghijk" },
    });
    const existing = { items: [{ instrument: "ES", bias: "bearish" }, { instrument: "NQ", bias: "bullish" }] };
    const w = writesFor(parsed, post({ links: ["https://example.com/x"] }), "zz-alba", existing);
    expect(w.map((x) => [x.op, x.collection, x.id])).toEqual([
      ["update", "calls", "2026-03-10__zz-alba"],
      ["set", "trades", "2026-03-10-zz-alba-m1-1"],
      ["update", "videos", "yt_abcdefghijk"],
    ]);
    const items = (w[0].data as { items: { instrument: string; bias: string }[] }).items;
    expect(items.map((i) => [i.instrument, i.bias])).toEqual([["NQ", "bullish"], ["ES", "bullish"]]);
    expect(w[1].data).toMatchObject({ source: "zz-alba", instrument: "BTC", side: "long", status: "open", entry: 60000, stop: 59000 });
    expect(w[2].data).toMatchObject({ source: "zz-alba", kind: "youtube", title: "Daily Update" });
  });
  it("is nothing for a post with nothing in it", () => {
    expect(writesFor(parsedPostSchema.parse({ kind: "noise", confidence: 1 }), post(), "zz-alba", null)).toEqual([]);
  });
});

describe.skipIf(!DB)("the intake door and the reader", () => {
  afterEach(() => {
    vi.doUnmock("@anthropic-ai/sdk");
    vi.resetModules();
  });

  it("stores each post once by token, keeps the heartbeat, and reads it into a call", async () => {
    // The model is stood in for: the first read is unsure, so the stronger one looks again.
    const seen: string[] = [];
    vi.doMock("@anthropic-ai/sdk", () => ({
      default: class {
        messages = {
          create: async (req: { model: string }) => {
            seen.push(req.model);
            const confidence = seen.length === 1 ? 0.4 : 0.95;
            return { content: [{ type: "tool_use", name: "record_post", input: { kind: "call", confidence, headline: "Range day", items: [{ instrument: "ES", bias: "bullish", context: "above the low", levels: [{ kind: "support", price: 5000 }] }] } }] };
          },
        };
      },
    }));
    const { initSchema, callSheetStore } = await import("../server/storage");
    await initSchema();
    await callSheetStore.clear();
    await callSheetStore.set("meta", "channels", JSON.stringify({ channels: CHANNELS }), new Date().toISOString());
    await callSheetStore.set("meta", "sources", JSON.stringify({ sources: SOURCES }), new Date().toISOString());
    const express = (await import("express")).default;
    const { registerCallSheetIntake, parsePending } = await import("../server/call-sheet-intake");
    const app = express();
    registerCallSheetIntake(app);
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as any).port}`;
    const TOKEN = "a-long-personal-token-for-the-test";
    const send = (body: unknown, token?: string) => fetch(`${base}/api/call-sheet/intake`, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const key = process.env.ANTHROPIC_API_KEY;
    try {
      process.env.CALL_SHEET_TOKEN = TOKEN;
      process.env.CALL_SHEET_PARSE = "off";
      expect((await send(post(), "wrong")).status).toBe(401);
      expect((await send({ text: "no source" }, TOKEN)).status).toBe(400);
      const first = await (await send({ posts: [post({ text: "ES above 5000, long the dip" }), post({ messageId: "m2", postedAt: "2026-03-10T15:00:00.000Z" })] }, TOKEN)).json();
      expect(first).toMatchObject({ received: 2, stored: 2, duplicates: 0 });
      expect((await (await send(post(), TOKEN)).json()).duplicates).toBe(1);
      const intake = JSON.parse((await callSheetStore.get("meta", "intake"))!.body);
      expect(intake.channels["111"].lastAt).toBe("2026-03-10T15:00:00.000Z");
      expect(JSON.parse((await callSheetStore.get("posts", "discord-bot__m1"))!.body).status).toBe("new");

      // The reader, switched on.
      process.env.ANTHROPIC_API_KEY = "test-key";
      delete process.env.CALL_SHEET_PARSE;
      await callSheetStore.remove("posts", "discord-bot__m2");
      expect(await parsePending()).toBe(1);
      expect(seen).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
      const stored = JSON.parse((await callSheetStore.get("posts", "discord-bot__m1"))!.body);
      expect(stored).toMatchObject({ status: "parsed", coach: "zz-alba", model: "claude-sonnet-5-5", result: { kind: "call", writes: 1 } });
      const call = JSON.parse((await callSheetStore.get("calls", "2026-03-10__zz-alba"))!.body);
      expect(call).toMatchObject({ source: "zz-alba", headline: "Range day", items: [{ instrument: "ES", bias: "bullish" }] });
      expect(await parsePending()).toBe(0);
    } finally {
      if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = key;
      delete process.env.CALL_SHEET_TOKEN;
      delete process.env.CALL_SHEET_PARSE;
      server.close();
      await callSheetStore.clear();
    }
  });

  it("turns a followed channel's webhook post into the original's ids, and gives a video its tier", async () => {
    const { postFromDiscord, withVideoTier } = await import("../server/call-sheet-intake");
    const p = postFromDiscord({ id: "900", channel_id: "local", content: "Daily Update is live https://youtu.be/abcdefghijk", timestamp: "2026-03-10T08:00:00.000Z", author: { username: "Some Server #alba-desk" }, webhook_id: "w", message_reference: { channel_id: "111", message_id: "500" }, attachments: [{ url: "https://cdn.example.com/chart.png", content_type: "image/png" }] });
    expect(p).toMatchObject({ source: "discord-bot", channelId: "111", messageId: "500", author: "Some Server #alba-desk", links: ["https://youtu.be/abcdefghijk"], imageUrls: ["https://cdn.example.com/chart.png"] });
    expect(postFromDiscord({ id: "1", channel_id: "c", content: "", timestamp: "x", author: { username: "a" } })).toBeNull();
    const w = withVideoTier({ op: "update", collection: "videos", id: "yt_abcdefghijk", data: { source: "zz-alba", title: "Daily Update" } }, [{ coach: "zz-alba", titleMatch: "daily update", tier: "watch" }], {});
    expect(w.data).toMatchObject({ watchTier: "watch", matchedRule: 0, deepRead: { state: "queued" } });
  });
});
