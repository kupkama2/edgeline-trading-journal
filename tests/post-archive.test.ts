import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { isLinked, readingOf } from "../shared/post-archive";
import { report } from "../server/intake-report";

// Made-up posts and a made-up coach throughout.
const model = vi.hoisted(() => vi.fn());
vi.mock("@anthropic-ai/sdk", () => ({ default: class { messages = { create: model }; } }));

const COACH = "zz-alba";
const A = "100000000000000001", B = "100000000000000002";
const link = (id: string) => `https://discord.com/channels/1/111/${id}`;
const when = new Date(Date.now() - 3600_000).toISOString();
const post = (over: object = {}) => ({ messageId: A, channelId: "111", author: "Relay", postedAt: when, receivedAt: new Date(Date.parse(when) + 60_000).toISOString(), text: "BTC long 100, stop 90", ...over });

describe("what was saved from one message", () => {
  const call = { id: "c", date: "2026-03-10", source: COACH, link: link(A), items: [
    { instrument: "BTC", link: link(A), bias: "bullish", context: "above", levels: [{ kind: "support", label: "low", price: 90 }, { kind: "odd", price: 95 }, { price: null }] },
    { instrument: "ETH", bias: "bearish", link: link(B), levels: [] },
  ] } as any;
  const trade = { id: "t", source: COACH, instrument: "BTC", side: "long", status: "open", entry: 105, entryZone: [100, 110], stop: 90, link: link(A) } as any;
  it("takes only the items and trades that link to it, a range by its two prices", () => {
    expect(readingOf(A, [call], [trade, { ...trade, link: link(B) }])).toMatchObject({
      items: [{ instrument: "BTC", levels: [{ kind: "support", price: 90 }, { kind: "pivot", price: 95 }] }],
      trades: [{ entry: 100, entryHigh: 110, stop: 90 }],
    });
  });
  it("is null when nothing links to it, and does not take a longer id for it", () => {
    expect(readingOf("999999999999999999", [call], [trade])).toBeNull();
    expect(readingOf(A, [], [{ ...trade, link: link(A) + "7" }])).toBeNull();
    // A later word on the trade is not the message that made it.
    expect(readingOf(B, [], [{ ...trade, events: [{ link: link(B) }] }])).toBeNull();
  });
  it("goes by the post an item names, and by the message in a link, not its thread", () => {
    const eth = { instrument: "ETH", bias: "bullish", postId: `discord__${B}` };
    expect(readingOf(A, [{ ...call, items: [{ ...call.items[0], link: link(A) }, eth] }], [])!.items.map((i) => i.instrument)).toEqual(["BTC"]);
    // The day's link speaks for its items only when none has its own.
    expect(readingOf(A, [{ ...call, items: [{ instrument: "BTC" }, eth] }], [])).toBeNull();
    expect(isLinked(A, [{ ...call, items: [{ instrument: "BTC" }, eth] }], [])).toBe(true);
    expect(isLinked(B, [{ ...call, items: [eth] }], [])).toBe(true);
    expect(isLinked(A, [{ ...call, link: link(B), items: [eth] }], [{ ...trade, link: link(B) }])).toBe(false);
    expect(readingOf(A, [{ ...call, items: [{ instrument: "BTC", postId: null }] } as any], [])!.items).toHaveLength(1);
    expect(readingOf(B, [{ ...call, items: [eth] }], [])!.items).toHaveLength(1);
    // A thread has the id of the message that opened it.
    const reply = { ...trade, link: `https://discord.com/channels/1/${A}/${B}` };
    expect(readingOf(A, [], [reply])).toBeNull();
    expect(readingOf(B, [], [reply])!.trades).toHaveLength(1);
  });
  it("takes the way from a bias written in words, and guesses none", () => {
    const said = (bias: unknown) => readingOf(A, [{ ...call, items: [{ instrument: "BTC", link: link(A), bias }] } as any], [])!.items[0]?.bias;
    expect(["bullish, very selective", "Bearish below 100", "range, odds of a break up", "neutral", null].map(said)).toEqual(["bullish", "bearish", "two-sided", "none", "none"]);
    expect(["bullish", "bearish", "two-sided", "none", "Long", "short (scalp)"].map(said)).toEqual(["bullish", "bearish", "two-sided", "none", "bullish", "bearish"]);
    // Another way in it, or one taken back: no reading rather than a wrong one.
    for (const bias of ["short term bullish", "long term bearish, short term bullish", "short squeeze likely", "long liquidation, bearish", "bullish/bearish", "bullish to bearish",
      "bullish HTF, bearish LTF", "bullish invalidated", "bullish, no longer", "bearish until 100", "neutral to bullish", "neutral, leaning bearish", "none yet, bullish above 100", "neutral-bullish",
      "bullish-ish", "not bullish", "constructive while it holds", "constructor", "", ["bullish"], { toString: 1 }]) expect([bias, said(bias)]).toEqual([bias, undefined]);
  });
  it("leaves out a price worked out for him, and is not stopped by a broken document", () => {
    const read = readingOf(A, [{ id: "bad", items: {}, link: link(A) } as any, { id: "worse", items: [null], link: link(A) } as any], [{ ...trade, target: 130, inferred: ["stop"] }])!;
    expect(read.trades[0]).toMatchObject({ entry: 100, target: 130 });
    expect(read.trades[0].stop).toBeUndefined();
    const worked = readingOf(A, [], [{ ...trade, side: undefined, direction: "long", inferred: ["entry"] }])!.trades[0];
    expect([worked.side, worked.entry, worked.entryHigh]).toEqual(["long", 100, 110]);
    expect(readingOf(A, [], [{ ...trade, entryZone: undefined, inferred: ["entry"] }])!.trades[0].entry).toBeUndefined();
    const levels = [{ kind: "support", price: 90, inferred: true }, { kind: "support", price: 91, confidence: "check" }, { kind: "support", price: 92 }];
    expect(readingOf(A, [{ ...call, items: [{ ...call.items[0], levels }] }], [])!.items[0].levels.map((l) => l.price)).toEqual([92]);
  });
});

it("the archive imports nothing that reads, writes calls or trades", () => {
  const source = readFileSync("server/post-archive.ts", "utf8") + readFileSync("shared/post-archive.ts", "utf8");
  const from = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]).sort();
  expect([...new Set(from)]).toEqual(["./bearer", "./call-sheet-intake", "./call-sheet-trades", "./call-sheet-view", "./storage", "@shared/call-sheet-intake", "@shared/post-archive", "express", "zod"]);
});

describe.skipIf(!process.env.DATABASE_URL)("the archive door", () => {
  const TOKEN = "a-long-personal-token-for-the-test";
  const env = { key: process.env.ANTHROPIC_API_KEY, token: process.env.CALL_SHEET_TOKEN, parse: process.env.CALL_SHEET_PARSE };
  let store: typeof import("../server/storage")["callSheetStore"];
  let intake: typeof import("../server/call-sheet-intake");
  let server: Server;
  let url = "";
  const send = async (body: unknown, token = TOKEN) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const ok = async (body: unknown) => (await send(body)).json();
  const kept = async (id = A) => JSON.parse((await store.get("posts", `discord__${id}`))!.body);
  beforeAll(async () => {
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.CALL_SHEET_TOKEN = TOKEN;
    delete process.env.CALL_SHEET_PARSE;
    const storage = await import("../server/storage");
    await storage.initSchema();
    store = storage.callSheetStore;
    intake = await import("../server/call-sheet-intake");
    const app = (await import("express")).default();
    (await import("../server/post-archive")).registerPostArchive(app);
    server = app.listen(0);
    url = `http://127.0.0.1:${(server.address() as any).port}/api/call-sheet/archive`;
  });
  beforeEach(async () => {
    model.mockReset().mockRejectedValue(new Error("a kept post was read"));
    await store.clear();
    await store.set("meta", "channels", JSON.stringify({ channels: { "111": { coach: COACH } } }), when);
    await store.set("meta", "sources", JSON.stringify({ sources: { [COACH]: { name: "Alba Quill" } } }), when);
  });
  afterAll(async () => {
    server?.close();
    await store?.clear();
    for (const [k, v] of [["ANTHROPIC_API_KEY", env.key], ["CALL_SHEET_TOKEN", env.token], ["CALL_SHEET_PARSE", env.parse]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("asks for the token and takes no status from the sender", async () => {
    expect((await send({ posts: [post()] }, "wrong")).status).toBe(401);
    expect((await send({})).status).toBe(400);
    expect((await send({ posts: [post({ messageId: "x" })] })).status).toBe(400);
    expect(await ok({ posts: [post({ status: "new", source: "userscript" })] })).toMatchObject({ stored: 1 });
    expect(await kept()).toMatchObject({ status: "archived", source: "backfill", coach: COACH });
    // A coach the sheet does not know is worked out from the channel instead.
    await ok({ posts: [post({ messageId: B, coach: "zz-nobody" })] });
    expect((await kept(B)).coach).toBe(COACH);
  });

  it("is never read or traded, whatever arrives after it", async () => {
    await ok({ posts: [post()] });
    // The same message through the reader's own door, fuller and reworded: the case that has a post read again.
    const seen = { source: "userscript" as const, messageId: A, channelId: "111", author: "Relay", postedAt: when, editedAt: new Date().toISOString(), text: "BTC long 100, stop 90, and a good deal more was said here", links: [], imageUrls: ["https://cdn.example.com/a.png"] };
    expect((await intake.ingestPost(seen)).stored).toBe(false);
    expect((await intake.ingestPost(seen, new Date(), true)).stored).toBe(false);
    await ok({ verdicts: [{ messageId: A, kind: "trade" }] });
    expect(await store.postsWaiting()).toEqual([]);
    expect(await intake.parsePending()).toBe(0);
    expect(model).not.toHaveBeenCalled();
    expect(await store.list("trades")).toEqual([]);
    expect(await store.list("calls")).toEqual([]);
    expect(await store.list("postEdits")).toEqual([]);
    expect((await kept()).status).toBe("archived");
  });

  it("is not written over by an intake that looked just before it came", async () => {
    const seen = { source: "userscript" as const, messageId: A, channelId: "111", author: "Relay", postedAt: when, text: "BTC long 100, stop 90", links: [], imageUrls: [] };
    const get = store.get.bind(store);
    const spy = vi.spyOn(store, "get").mockImplementation(async (collection, id, fresh) => {
      const row = await get(collection, id, fresh);
      if (collection === "posts" && !row) { spy.mockRestore(); expect(await ok({ posts: [post()] })).toMatchObject({ stored: 1 }); }
      return row;
    });
    expect(await intake.ingestPost(seen)).toMatchObject({ stored: false });
    expect((await kept()).status).toBe("archived");
    // Both at once, many times: whoever is first keeps it.
    for (let i = 0; i < 20; i++) {
      const messageId = `2000000000000000${String(i).padStart(2, "0")}`;
      const [a, b] = await Promise.all([intake.ingestPost({ ...seen, messageId }), ok({ posts: [post({ messageId })] })]);
      expect([a.stored, b.stored]).toEqual((await kept(messageId)).status === "new" ? [true, 0] : [false, 1]);
    }
  });

  it("does not lose a fuller copy to another write at the same moment", async () => {
    const seen = { source: "userscript" as const, messageId: A, channelId: "111", author: "Relay", postedAt: when, text: "short", links: [], imageUrls: [] as string[] };
    await intake.ingestPost(seen);
    const get = store.get.bind(store);
    const spy = vi.spyOn(store, "get").mockImplementation(async (collection, id, fresh) => {
      const row = await get(collection, id, fresh);
      if (collection === "posts") { spy.mockRestore(); await store.finishPost(id, row!.version, JSON.stringify({ ...JSON.parse(row!.body), status: "noise", links: ["https://example.com/kept"] }), when); }
      return row;
    });
    expect((await intake.ingestPost({ ...seen, imageUrls: ["https://cdn.example.com/a.png"] })).stored).toBe(true);
    // Made from the row as it stood then, not from the older one.
    expect(await kept()).toMatchObject({ status: "new", imageUrls: ["https://cdn.example.com/a.png"], links: ["https://example.com/kept"] });
  });

  it("refuses a post it cannot store, so that the sender keeps it", async () => {
    const spy = vi.spyOn(store, "addPost").mockResolvedValue(false);
    try { await expect(intake.ingestPost({ source: "userscript", messageId: A, channelId: "111", author: "x", postedAt: when, text: "short", links: [], imageUrls: [] })).rejects.toThrow("kept changing"); }
    finally { spy.mockRestore(); }
  });

  it("leaves a post the intake holds as it is", async () => {
    await intake.ingestPost({ source: "userscript", messageId: A, channelId: "111", author: "x", postedAt: when, text: "short", links: [], imageUrls: [] });
    const before = await store.get("posts", `discord__${A}`, true);
    expect(await ok({ posts: [post()], verdicts: [{ messageId: A, kind: "noise" }] })).toMatchObject({ stored: 0, left: 1, judged: 0, unjudged: [A] });
    expect((await store.get("posts", `discord__${A}`, true))?.body).toBe(before?.body);
  });

  it("keeps when it first came, and the first verdict", async () => {
    await ok({ posts: [post()] });
    expect(await ok({ posts: [post({ receivedAt: new Date().toISOString() })] })).toMatchObject({ same: 1 });
    expect(await ok({ posts: [post({ receivedAt: new Date().toISOString(), missingImages: 1 })] })).toMatchObject({ stored: 1 });
    expect(await kept()).toMatchObject({ receivedAt: post().receivedAt, missingImages: 1 });
    expect(await ok({ verdicts: [{ messageId: A, kind: "noise" }], model: "m" })).toMatchObject({ judged: 1 });
    expect(await ok({ verdicts: [{ messageId: A, kind: "trade" }] })).toMatchObject({ judged: 0, unjudged: [] });
    expect(await kept()).toMatchObject({ result: { kind: "noise" }, model: "m" });
  });

  it("takes what a later pull adds and loses nothing it had", async () => {
    const pic = "https://cdn.example.com/a.png";
    await ok({ posts: [post({ messageId: B, missingImages: 2 })] });
    await ok({ posts: [post({ messageId: B, imageUrls: [pic] })] });
    expect(await kept(B)).toMatchObject({ imageUrls: [pic], missingImages: 1 });
    await ok({ posts: [post({ missingImages: 1 })] });
    expect(await ok({ posts: [post({ imageUrls: [pic] })] })).toMatchObject({ stored: 1 });
    expect(await kept()).toMatchObject({ imageUrls: [pic] });
    expect((await kept()).missingImages).toBeUndefined();
    await ok({ posts: [post({ text: "BTC long 100, stop 90, target 130", missingImages: 2 })] });
    expect(await kept()).toMatchObject({ text: "BTC long 100, stop 90, target 130", imageUrls: [pic], missingImages: 1 });
    // The whole of it at last.
    await ok({ posts: [post({ imageUrls: [pic, pic + "?b"] })] });
    expect((await kept()).imageUrls).toEqual([pic, pic + "?b"]);
    expect((await kept()).missingImages).toBeUndefined();
    const editedAt = new Date().toISOString();
    expect(await ok({ posts: [post({ text: "BTC long 100, stop 80", editedAt })] })).toMatchObject({ stored: 1 });
    expect(await kept()).toMatchObject({ text: "BTC long 100, stop 80", editedAt });
  });

  it("adds the reading when the call or trade is saved after the verdict", async () => {
    await ok({ posts: [post()] });
    const verdict = { verdicts: [{ messageId: A, kind: "trade" }] };
    expect(await ok(verdict)).toMatchObject({ judged: 1, noReading: [A] });
    expect(await ok(verdict)).toMatchObject({ judged: 0, noReading: [A] });
    await store.set("trades", "t1", JSON.stringify({ source: COACH, instrument: "BTC", side: "long", status: "open", entry: 100, link: link(A) }), when);
    expect(await ok({ verdicts: [{ messageId: A, kind: "update" }] })).toMatchObject({ judged: 0, noReading: [] });
    // One that cannot be put in the reading's shape is said, not passed over.
    await ok({ posts: [post({ messageId: B })] });
    await store.set("trades", "t2", JSON.stringify({ source: COACH, instrument: "BTC", side: "Long", link: link(B) }), when);
    expect(await ok({ verdicts: [{ messageId: B, kind: "trade" }] })).toMatchObject({ judged: 1, noReading: [B] });
    expect((await kept(B)).reading).toBeUndefined();
    await store.set("trades", "t2", JSON.stringify({ source: COACH, instrument: "BTC", side: "long", link: link(B) }), when);
    expect(await ok({ verdicts: [{ messageId: B, kind: "trade" }] })).toMatchObject({ judged: 1, noReading: [] });
    // A day's call made from it, its items not told apart: still no noise.
    await store.set("calls", "c1", JSON.stringify({ source: COACH, date: "2026-03-10", link: link("100000000000000004"), items: [{ instrument: "BTC" }, { instrument: "ETH", link: link(B) }] }), when);
    expect(await ok({ posts: [post({ messageId: "100000000000000004" })], verdicts: [{ messageId: "100000000000000004", kind: "noise" }] })).toMatchObject({ judged: 0, unjudged: ["100000000000000004"] });
    expect(await ok(verdict)).toMatchObject({ judged: 1, noReading: [] });
    expect(await kept()).toMatchObject({ result: { kind: "trade", writes: 1 }, reading: { trades: [{ entry: 100 }] } });
  });

  it("is up for comparison once judged, with what was saved from it, and stays out of the intake's counts", async () => {
    await ok({ posts: [post(), post({ messageId: B, text: "good morning" })] });
    const rows = async () => (await store.list("posts")).map((d) => ({ id: d.id, post: JSON.parse(d.body) }));
    expect(report(await rows(), Date.now())).toMatchObject({ posts: 2, week: { saved: 2, eligible: 0 } });
    const trade = JSON.stringify({ source: COACH, instrument: "BTC", side: "long", status: "open", entry: 100, stop: 90, link: link(A) });
    await store.set("trades", "t1", trade, when);
    // Called noise though a trade came of it: no verdict.
    expect(await ok({ verdicts: [{ messageId: A, kind: "noise" }] })).toMatchObject({ judged: 0, unjudged: [A] });
    expect(await ok({ verdicts: [{ messageId: A, kind: "trade" }, { messageId: B, kind: "noise" }, { messageId: "100000000000000009", kind: "noise" }] })).toMatchObject({ judged: 2, unjudged: ["100000000000000009"] });
    expect((await kept()).reading.trades).toMatchObject([{ instrument: "BTC", entry: 100, stop: 90 }]);
    expect(report(await rows(), Date.now()).week).toEqual({ saved: 2, edited: 0, eligible: 2 });
    expect((await store.get("trades", "t1"))?.body).toBe(trade);
    // Its picture was not kept: another reader could not see what the first one saw.
    await ok({ posts: [post({ messageId: "100000000000000003", text: "gm", missingImages: 1 })], verdicts: [{ messageId: "100000000000000003", kind: "noise" }] });
    expect(report(await rows(), Date.now()).week).toEqual({ saved: 3, edited: 0, eligible: 2 });
    await intake.countPosts();
    expect(await store.get("meta", "intake")).toBeNull();
  });
});
