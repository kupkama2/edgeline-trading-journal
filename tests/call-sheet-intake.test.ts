import { afterEach, describe, expect, it, vi } from "vitest";
import {
  coachForPost,
  followedFrom,
  intakeBodySchema,
  parseYoutubeFeed,
  parsedPostSchema,
  postDocId,
  silentChannels,
  readerNews,
  slotFor,
  videoTier,
  withHeartbeat,
  withTabBeat,
  writesFor,
  type ChannelMap,
  type IntakePost,
} from "../shared/call-sheet-intake";
import { entryRange } from "../shared/call-sheet-trades";
import { closeStop, ladderZone, proprHeld } from "../shared/propr";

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
    expect(postDocId(post())).toBe("discord__m1");
    // The same Discord message through the bot or the reader's tab is one post.
    expect(postDocId(post({ source: "userscript" }))).toBe("discord__m1");
    expect(postDocId(post({ source: "youtube", messageId: "abc" }))).toBe("youtube__abc");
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
  it("counts a reader's open tab as alive on a quiet channel, and leaves unmapped channels out once there is a map", () => {
    const meta = { channels: { "111": { lastAt: "2026-03-10T08:00:00.000Z", source: "userscript" as const }, "777": { lastAt: "2026-03-10T08:00:00.000Z", source: "youtube" as const } } };
    const tue = Date.parse("2026-03-10T14:00:00.000Z");
    expect(silentChannels(meta, CHANNELS, tue).map((c) => c.channelId)).toEqual(["111"]);
    const beat = withTabBeat(meta, { source: "userscript", channelId: "111" }, new Date("2026-03-10T13:55:00.000Z"));
    expect(silentChannels(beat, CHANNELS, tue)).toEqual([]);
    // A tab that stopped beating is caught like a quiet channel.
    expect(silentChannels(beat, CHANNELS, Date.parse("2026-03-10T16:30:00.000Z")).map((c) => c.channelId)).toEqual(["111"]);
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
    const items = (w[0].data as { items: { instrument: string; bias: string; levels: { price: number }[] }[] }).items;
    expect(items.map((i) => [i.instrument, i.bias])).toEqual([["NQ", "bullish"], ["ES", "bullish"]]);
    expect(w[1].data).toMatchObject({ source: "zz-alba", instrument: "BTC", side: "long", status: "open", entry: 60000, stop: 59000 });
    expect(w[2].data).toMatchObject({ source: "zz-alba", kind: "youtube", title: "Daily Update" });
  });
  it("keeps what an earlier, fuller reading of the day gave when a later post does not say it", () => {
    const existing = { items: [{ instrument: "BTC", bias: "bullish", context: "holding the range low", lead: "Long from 95k", plan: ["Long 95,000, stop 94,000"], levels: [{ kind: "support", price: 95000 }] }] };
    const later = parsedPostSchema.parse({ kind: "call", confidence: 0.9, items: [{ instrument: "BTC", levels: [{ kind: "resistance", price: 97000 }] }] });
    const [w] = writesFor(later, post({ messageId: "m9" }), "zz-alba", existing);
    expect((w.data as { items: unknown[] }).items[0]).toMatchObject({ bias: "bullish", context: "holding the range low", lead: "Long from 95k", plan: ["Long 95,000, stop 94,000"] });
  });
  it("adds a later post's levels to the ones already called that day, and keeps the first headline", () => {
    const existing = { headline: "Morning plan", items: [{ instrument: "BTC", bias: "bullish", levels: [{ kind: "support", price: 95000 }, { kind: "resistance", price: 99000 }] }] };
    const later = parsedPostSchema.parse({ kind: "call", confidence: 0.9, headline: "Update", items: [{ instrument: "BTC", bias: "bearish", context: "lost 97k", levels: [{ kind: "resistance", price: 97000 }, { kind: "support", price: 95000 }] }] });
    const [w] = writesFor(later, post({ messageId: "m9" }), "zz-alba", existing);
    const btc = (w.data as { items: { bias: string; levels: { price: number }[] }[]; headline?: string }).items[0];
    expect(btc.bias).toBe("bearish");
    expect(btc.levels.map((l) => l.price)).toEqual([95000, 99000, 97000]);
    expect((w.data as { headline?: string }).headline).toBeUndefined();
  });
  it("closes the coach's open trade rather than opening a second", () => {
    const close = parsedPostSchema.parse({ kind: "trade", confidence: 0.9, trades: [{ instrument: "btc", side: "long", status: "win", r: 2, note: "TP hit" }] });
    const w = writesFor(close, post({ messageId: "m5" }), "zz-alba", null, [{ id: "t-open-1", instrument: "BTC", side: "long" }]);
    expect(w).toEqual([{ op: "update", collection: "trades", id: "t-open-1", data: { status: "win", r: 2, closedAt: "2026-03-10T14:00:00.000Z", note: "TP hit", lastPostId: "discord__m5" } }]);
    // No open trade on that side: a trade of its own.
    expect(writesFor(close, post({ messageId: "m5" }), "zz-alba", null, [{ id: "t-open-1", instrument: "BTC", side: "short" }])[0]).toMatchObject({ op: "set", id: "2026-03-10-zz-alba-m5-1" });
  });
  // Made-up prices, in the shape the posts come in.
  const zone = (x: object = {}) => parsedPostSchema.parse({ kind: "trade", confidence: 0.9, trades: [{ instrument: "ZEC", side: "short", status: "planned", entry: 615, entryHigh: 630, stop: 646, target: 535, invalidation: "H4 close above 646", ...x }] });
  const doc = (x: object = {}, open: Parameters<typeof writesFor>[4] = [], coach = "zz-alba") => writesFor(zone(x), post({ messageId: "m7", postedAt: "2026-12-27T14:00:00.000Z" }), coach, null, open)[0];
  it("keeps the range a coach gave to enter in, with its middle as the one price", () => {
    expect(doc().data).toMatchObject({ entry: 622.5, entryZone: [615, 630], stop: 646, target: 535, invalidation: "H4 close above 646" });
    expect(doc({ entry: 630, entryHigh: 615 }).data).toMatchObject({ entry: 622.5, entryZone: [615, 630] });
    expect(doc({ entry: 0.1, entryHigh: 0.2 }).data).toMatchObject({ entry: 0.15 });
    expect(doc().data).not.toHaveProperty("entryHigh");
    expect(entryRange(doc().data as never)).toEqual({ lo: 615, hi: 630 });
  });
  it("leaves one price as one price, and does not take a cut-short number for a range", () => {
    for (const x of [{ entryHigh: undefined }, { entryHigh: 615 }, { entryHigh: 63 }, { entryHigh: 0 }]) {
      expect(doc(x).data).toMatchObject({ entry: 615 });
      expect(doc(x).data).not.toHaveProperty("entryZone");
    }
  });
  const t = { id: "t-1", instrument: "ZEC", side: "short" as const, postId: "discord__m1", openedAt: "2026-12-26T09:00:00Z" };
  const waiting = { ...t, planned: true, entry: 622.5, zone: [615, 630] as [number, number] };
  it("does not move the entry of a trade he is in, or is out of, when the range is told again", () => {
    for (const w of [doc({ status: "open", stop: 640 }, [{ ...t, entry: 618 }]), doc({ status: "win", stop: 640 }, [waiting])]) {
      expect(w).toMatchObject({ op: "update", id: "t-1", data: { stop: 640 } });
      for (const k of ["entry", "entryZone", "invalidation"]) expect(w.data).not.toHaveProperty(k);
    }
    // The waiting call he now takes gets it, a fill he states is the entry, and one never known is filled in.
    expect(doc({ status: "open" }, [waiting]).data).toMatchObject({ status: "open", entry: 622.5, entryZone: [615, 630] });
    expect(doc({ status: "open", entry: 618, entryHigh: undefined }, [waiting]).data).toMatchObject({ entry: 618 });
    expect(doc({ status: "open", entry: 619, entryHigh: undefined }, [{ ...t, entry: 618 }]).data).toMatchObject({ entry: 619 });
    expect(doc({ status: "win" }, [t]).data).toMatchObject({ entry: 622.5 });
  });
  it("holds the ladder coach's range told again, and leaves the first call as it is", () => {
    const loma = (x: object, open: Parameters<typeof writesFor>[4]) => doc(x, open, "haven-loma");
    for (const o of [waiting, { ...t, entry: 618 }, { ...waiting, zone: [628, 640] as [number, number] }]) {
      const w = loma({}, [o]);
      expect(w).toMatchObject({ op: "set", id: "2026-12-27-haven-loma-m7-1", data: { hold: true, entryZone: [615, 630] } });
      expect(proprHeld({ ...w.data, id: w.id } as never)).toBe(true);
    }
    // Another plan, an old one, the other side, and his own post read again are not a repeat.
    for (const o of [{ ...waiting, entry: 650, zone: [640, 660] as [number, number] }, { ...waiting, openedAt: "2026-12-19T09:00:00Z" }, { ...waiting, side: "long" as const }, { ...waiting, held: true }, { ...waiting, id: "2026-12-27-haven-loma-m7-1" }]) expect(loma({}, [o]).data).not.toHaveProperty("hold");
    // A repeat read again stays one, also once the first is over.
    expect(loma({}, [{ ...waiting, id: "2026-12-27-haven-loma-m7-1", held: true, hold: true }]).data).toMatchObject({ hold: true });
    // In one post: beside the trade he is in, or a second plan; not after the one it closes.
    const both = (a: object, b: object, first: object = {}) => writesFor(parsedPostSchema.parse({ kind: "trade", confidence: 0.9, trades: [a, b].map((x) => ({ instrument: "ZEC", side: "short", stop: 660, ...x })) }), post({ messageId: "m7", postedAt: "2026-12-27T14:00:00.000Z" }), "haven-loma", null, [{ ...t, entry: 622, ...first }]).map((w) => w.data?.hold);
    expect(both({ status: "open" }, { status: "planned", entry: 620, entryHigh: 640 })).toEqual([undefined, true]);
    expect(both({ status: "planned", entry: 640, entryHigh: 650 }, { status: "planned", entry: 645, entryHigh: 655 })).toEqual([undefined, true]);
    const plan = { status: "planned", entry: 620, entryHigh: 640 };
    expect(both({ status: "closed" }, plan)).toEqual([undefined, undefined]);
    expect(both(plan, { status: "closed" })).toEqual([undefined, undefined]);
    // The same where the one he is now in was waiting, and held for its single price.
    for (const range of [{ entry: 615, entryHigh: 630 }, {}]) {
      expect(both({ status: "open", ...range }, plan, { planned: true, held: true })).toEqual([undefined, true]);
      expect(both(plan, { status: "open", ...range }, { planned: true, held: true })).toEqual([true, undefined]);
    }
    expect(both(plan, { status: "open", entry: 625 }, { planned: true, held: true, entry: 700 })).toEqual([true, undefined]);
    // Any other coach's calls go on as before.
    expect(doc({}, [waiting])).toMatchObject({ op: "set" });
    expect(doc({}, [waiting]).data).not.toHaveProperty("hold");
  });
  it("closes the trade he is in before one still waiting", () => {
    expect(doc({ status: "win", entry: undefined, entryHigh: undefined }, [{ ...waiting, id: "t-0" }, { ...t, entry: 700 }]).id).toBe("t-1");
  });
  it("lets a post read again correct itself until another has spoken", () => {
    const own = { ...t, postId: "discord__m7", entry: 615 };
    expect(doc({ status: "open" }, [own]).data).toMatchObject({ entry: 622.5, entryZone: [615, 630], invalidation: "H4 close above 646" });
    for (const k of ["entry", "invalidation"]) expect(doc({ status: "open" }, [{ ...own, lastPostId: "discord__m8" }]).data).not.toHaveProperty(k);
  });
  it("is what Propr works in parts, out on the candle's close, for the coach who trades so", () => {
    const t = { ...doc({}, [], "haven-loma").data, id: "x" } as never;
    expect(ladderZone(t)).toEqual({ near: 615, far: 630 });
    expect(closeStop(t)).toMatchObject({ tf: "4h", price: 646, dir: "above" });
    expect(proprHeld(t)).toBe(false);
    expect(proprHeld({ ...doc({ entryHigh: undefined }, [], "haven-loma").data, id: "x" } as never)).toBe(true);
  });
  it("is nothing for a post with nothing in it", () => {
    expect(writesFor(parsedPostSchema.parse({ kind: "noise", confidence: 1 }), post(), "zz-alba", null)).toEqual([]);
  });
});

describe("the stream schedule", () => {
  // Made-up slots, Prague time: two coaches both call their show "Daily Update".
  const schedule = {
    slots: [
      { days: [1, 3, 5], time: "10:00", show: "Daily Update", coach: "zz-alba" },
      { days: [2, 4], time: "14:30", show: "Daily Update", coach: "zz-borek" },
      { days: [2, 4], time: "09:30", show: "Market Update", coach: "zz-cyra" },
      { days: [5], time: "15:00", show: "Live Trading", coach: "zz-alba", confirmed: false },
    ],
    overrides: [{ date: "2026-12-15", time: "13:30", show: "Daily Update", coach: "zz-borek" }],
  };
  it("gives a stream to the coach whose slot it fits, whatever the title says", () => {
    // Monday 30 Nov 2026, 10:05 Prague (09:05 UTC): the Monday slot, though the title names nobody.
    expect(slotFor("2026-11-30T09:05:00Z", "Daily Update BTC live", schedule)?.coach).toBe("zz-alba");
    // Tuesday 1 Dec 14:11 Prague: the other coach's Daily Update.
    expect(slotFor("2026-12-01T13:11:00Z", "Daily Update", schedule)?.coach).toBe("zz-borek");
    // Tuesday 09:40: the morning slot, not the afternoon one.
    expect(slotFor("2026-12-01T08:40:00Z", "BTC + Stock Market Update", schedule)?.coach).toBe("zz-cyra");
  });
  it("follows a day's moved slot, flags an unconfirmed host, and fits nothing outside the window", () => {
    // Tuesday 15 Dec: the Daily Update moved to 13:30.
    expect(slotFor("2026-12-15T12:35:00Z", "Daily Update", schedule)).toMatchObject({ coach: "zz-borek", override: true });
    expect(slotFor("2026-12-04T14:05:00Z", "Live Trading", schedule)).toMatchObject({ coach: "zz-alba", confirmed: false });
    expect(slotFor("2026-12-02T18:00:00Z", "Daily Update", schedule)).toBeNull();
    expect(slotFor("2026-12-05T09:00:00Z", "Daily Update", schedule)).toBeNull();
    expect(slotFor("2026-12-01T13:11:00Z", "x", null)).toBeNull();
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
            if (seen.length === 3) throw Object.assign(new Error("overloaded"), { status: 529 });
            const record = { kind: "call", confidence, coach: null, headline: "Range day", items: [{ instrument: "ES", bias: "bullish", context: "above the low", levels: [{ kind: "support", label: "", price: 5000, priceHigh: null }] }], trades: [], video: null };
            return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(record) }] };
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
      expect(JSON.parse((await callSheetStore.get("posts", "discord__m1"))!.body).status).toBe("new");

      // The reader, switched on.
      process.env.ANTHROPIC_API_KEY = "test-key";
      delete process.env.CALL_SHEET_PARSE;
      await callSheetStore.remove("posts", "discord__m2");
      expect(await parsePending()).toBe(1);
      expect(seen).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
      const stored = JSON.parse((await callSheetStore.get("posts", "discord__m1"))!.body);
      expect(stored).toMatchObject({ status: "parsed", coach: "zz-alba", model: "claude-sonnet-5-5", result: { kind: "call", writes: 1 } });
      const call = JSON.parse((await callSheetStore.get("calls", "2026-03-10__zz-alba"))!.body);
      expect(call).toMatchObject({ source: "zz-alba", headline: "Range day", items: [{ instrument: "ES", bias: "bullish" }] });
      expect(await parsePending()).toBe(0);

      // A busy service: the post fails, waits, and is read again when due.
      // Sent with the reader paused, so the door's own background read does not race the test's.
      process.env.CALL_SHEET_PARSE = "off";
      await send(post({ messageId: "m3", channelId: "111", text: "NQ plan for tomorrow" }), TOKEN);
      await send(post({ messageId: "m4", channelId: "999", text: "hello", postedAt: "2026-03-10T16:00:00.000Z" }), TOKEN);
      delete process.env.CALL_SHEET_PARSE;
      const t0 = Date.now();
      expect(await parsePending(1, t0)).toBe(1);
      const failed = JSON.parse((await callSheetStore.get("posts", "discord__m3"))!.body);
      expect(failed).toMatchObject({ status: "failed", tries: 1, permanent: false });
      // A minute on, only the unmapped post is taken (and costs no read); the failed one is not due yet.
      const calls = seen.length;
      expect(await parsePending(25, t0 + 60_000)).toBe(1);
      expect(seen.length).toBe(calls);
      expect(JSON.parse((await callSheetStore.get("posts", "discord__m3"))!.body).status).toBe("failed");
      expect(await parsePending(25, t0 + 11 * 60_000)).toBe(1);
      expect(JSON.parse((await callSheetStore.get("posts", "discord__m3"))!.body).status).toBe("parsed");

      // A channel nobody mapped costs no read.
      const before = seen.length;
      await parsePending(25, t0 + 12 * 60_000);
      expect(seen.length).toBe(before);
      expect(JSON.parse((await callSheetStore.get("posts", "discord__m4"))!.body).status).toBe("unassigned");

      // The same message again with its picture drawn: the fuller copy is kept and read again.
      process.env.CALL_SHEET_PARSE = "off";
      const fuller = await (await send(post({ messageId: "m4", channelId: "999", text: "hello", postedAt: "2026-03-10T16:00:00.000Z", imageUrls: ["https://cdn.example.com/c.png"] }), TOKEN)).json();
      expect(fuller.stored).toBe(1);
      expect(JSON.parse((await callSheetStore.get("posts", "discord__m4"))!.body)).toMatchObject({ status: "new", imageUrls: ["https://cdn.example.com/c.png"] });
    } finally {
      if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = key;
      delete process.env.CALL_SHEET_TOKEN;
      delete process.env.CALL_SHEET_PARSE;
      server.close();
      await callSheetStore.clear();
    }
  });

  it("reads a range from the model's own reply, holds it when told twice, and asks for it", async () => {
    let schema: any;
    let status = "planned";
    vi.doMock("@anthropic-ai/sdk", () => ({
      default: class {
        messages = {
          create: async (req: any) => {
            schema = req.output_config.format.schema.properties.trades.items;
            const t = { instrument: "ZEC", side: "short", status, entry: 615, entryHigh: 630, stop: 646, invalidation: "H4 close above 646", target: 535, r: null, headline: "Short 615-630", note: "" };
            return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ kind: "trade", confidence: 0.9, coach: null, headline: "", items: [], trades: [t], video: null, summary: null }) }] };
          },
        };
      },
    }));
    const { initSchema, callSheetStore } = await import("../server/storage");
    await initSchema();
    await callSheetStore.clear();
    const at = "2026-12-27T08:00:00Z";
    await callSheetStore.set("meta", "channels", JSON.stringify({ channels: { ...CHANNELS, "777": { coach: "haven-loma" } } }), at);
    await callSheetStore.set("meta", "sources", JSON.stringify({ sources: SOURCES }), at);
    const { ingestPost, parsePending } = await import("../server/call-sheet-intake");
    const key = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "test-key";
    const say = async (messageId: string, hour: string) => {
      await ingestPost(post({ messageId, postedAt: `2026-12-27T${hour}:00:00Z`, channelId: "777", text: "ZEC short, entry 615-630, H4 close above 646 stop, target 535" }));
      expect(await parsePending()).toBe(1);
      return (await callSheetStore.list("trades")).map((d) => JSON.parse(d.body));
    };
    try {
      expect(await say("z1", "09")).toMatchObject([{ status: "planned", entry: 622.5, entryZone: [615, 630], stop: 646, invalidation: "H4 close above 646" }]);
      for (const k of ["entryHigh", "invalidation"]) expect(schema.required).toContain(k);
      const two = await say("z2", "10");
      expect(two.map((t) => [t.postId, t.hold, t.entryZone]).sort()).toEqual([["discord__z1", undefined, [615, 630]], ["discord__z2", true, [615, 630]]]);
      await callSheetStore.remove("trades", "2026-12-27-haven-loma-z2-1");
      // He is in at a price of his own: the range said again leaves it.
      const [d] = await callSheetStore.list("trades");
      await callSheetStore.set("trades", d.id, JSON.stringify({ ...JSON.parse(d.body), status: "open", entry: 618 }), at);
      status = "open";
      expect(await say("z3", "11")).toMatchObject([{ status: "open", entry: 618, entryZone: [615, 630], lastPostId: "discord__z3" }]);
      // The exit is of the trade he is in, not of one still waiting.
      await callSheetStore.set("trades", "2026-12-27-a-waiting", JSON.stringify({ source: "haven-loma", instrument: "ZEC", side: "short", status: "planned", entry: 700, date: "2026-12-27" }), at);
      status = "win";
      expect((await say("z4", "12")).map((t) => [t.status, t.entry]).sort()).toEqual([["planned", 700], ["win", 618]]);
    } finally {
      if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = key;
      await callSheetStore.clear();
    }
  });

  it("puts a written summary on its stream's video beside Edgeline's own, and its levels into the coach's call", async () => {
    vi.doMock("@anthropic-ai/sdk", () => ({
      default: class {
        messages = {
          create: async () => ({
            stop_reason: "end_turn",
            content: [{ type: "text", text: JSON.stringify({ kind: "video-summary", confidence: 0.9, coach: null, headline: "Daily Update summary", items: [{ instrument: "BTC", bias: "two-sided", context: "gap fill", levels: [{ kind: "support", label: "gap low", price: 59600, priceHigh: null }] }], trades: [], video: null, summary: { show: "Daily Update", videoUrl: null, text: "- BTC gap 59,600 to 60,500" } }) }],
          }),
        };
      },
    }));
    const { initSchema, callSheetStore } = await import("../server/storage");
    await initSchema();
    await callSheetStore.clear();
    const at = "2026-12-02T08:45:00Z";
    await callSheetStore.set("meta", "channels", JSON.stringify({ channels: CHANNELS }), at);
    await callSheetStore.set("meta", "sources", JSON.stringify({ sources: SOURCES }), at);
    await callSheetStore.set("videos", "yt_abcdefghijk", JSON.stringify({ source: "zz-borek", title: "Daily Update 2 Dec", date: "2026-12-02", at, tldr: "our own read", status: "new" }), at);
    const { ingestPost, parsePending } = await import("../server/call-sheet-intake");
    const key = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "test-key";
    try {
      await ingestPost(post({ channelId: "222", messageId: "s1", postedAt: "2026-12-02T10:01:00Z", text: "Daily Update 02-12 - Summary ...", url: "https://discord.com/channels/9/222/s1" }));
      expect(await parsePending()).toBe(1);
      const v = JSON.parse((await callSheetStore.get("videos", "yt_abcdefghijk"))!.body);
      expect(v).toMatchObject({ tldr: "our own read", tzSummary: "- BTC gap 59,600 to 60,500", tzSummarySource: "TZ written summary", tzSummaryMsg: "s1", tzSummaryUrl: "https://discord.com/channels/9/222/s1" });
      const call = JSON.parse((await callSheetStore.get("calls", "2026-12-02__zz-borek"))!.body);
      expect(call.items[0]).toMatchObject({ instrument: "BTC", levels: [{ price: 59600, note: "TZ summary", src: "summary" }] });
      // A second summary with no video to go on makes one from the summary.
      await ingestPost(post({ channelId: "222", messageId: "s2", postedAt: "2026-12-03T10:01:00Z", text: "Another summary" }));
      await parsePending();
      expect(JSON.parse((await callSheetStore.get("videos", "vs_s2"))!.body)).toMatchObject({ kind: "summary", title: "Daily Update (written summary)", tzSummaryMsg: "s2" });
    } finally {
      if (key === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = key;
      await callSheetStore.clear();
    }
  });

  it("turns a followed channel's webhook post into the original's ids, and gives a video its tier", async () => {
    const { postFromDiscord, withVideoTier } = await import("../server/call-sheet-intake");
    const p = postFromDiscord({ id: "900", channel_id: "local", content: "Daily Update is live https://youtu.be/abcdefghijk", timestamp: "2026-03-10T08:00:00.000Z", author: { username: "Some Server #alba-desk" }, webhook_id: "w", message_reference: { channel_id: "111", message_id: "500" }, attachments: [{ url: "https://cdn.example.com/chart.png", content_type: "image/png" }] });
    expect(p).toMatchObject({ source: "discord-bot", channelId: "111", messageId: "500", author: "Some Server #alba-desk", links: ["https://youtu.be/abcdefghijk"], imageUrls: ["https://cdn.example.com/chart.png"] });
    expect(postFromDiscord({ id: "1", channel_id: "c", content: "", timestamp: "x", author: { username: "a" } })).toBeNull();
    // A reply points at another message, but is a post of its own.
    const reply = postFromDiscord({ id: "901", channel_id: "111", content: "TP hit", timestamp: "2026-03-10T09:00:00.000Z", author: { username: "Alba Quill" }, message_reference: { channel_id: "111", message_id: "500" } });
    expect(reply).toMatchObject({ channelId: "111", messageId: "901" });
    const w = withVideoTier({ op: "update", collection: "videos", id: "yt_abcdefghijk", data: { source: "zz-alba", title: "Daily Update" } }, [{ coach: "zz-alba", titleMatch: "daily update", tier: "watch" }], {});
    expect(w.data).toMatchObject({ watchTier: "watch", matchedRule: 0, deepRead: { state: "queued" } });
  });
});

describe("the reader going silent", () => {
  const at = Date.parse("2026-03-10T14:00:00.000Z");
  const tabs = { c1: { seenAt: "2026-03-10T13:58:00.000Z", source: "discord" as const }, c2: { seenAt: "2026-03-10T13:20:00.000Z", source: "discord" as const } };
  it("says nothing while one tab is heard, or where none ever was", () => {
    expect(readerNews({ tabs }, at)).toBeNull();
    expect(readerNews({}, at)).toBeNull();
  });
  it("says down once when every tab has been silent, and up once when one is back", () => {
    const later = at + 30 * 60_000;
    expect(readerNews({ tabs }, later)?.say).toBe("down");
    expect(readerNews({ tabs, readerDownAt: "2026-03-10T14:20:00.000Z" }, later)).toBeNull();
    expect(readerNews({ tabs, readerDownAt: "2026-03-10T14:20:00.000Z" }, at)?.say).toBe("up");
  });
});
