import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readingOf } from "../shared/post-archive";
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
    { instrument: "BTC", bias: "bullish", context: "above", levels: [{ kind: "support", label: "low", price: 90 }, { kind: "odd", price: 95 }, { price: null }] },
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
});

it("the archive imports nothing that reads, writes calls or trades", () => {
  const source = readFileSync("server/post-archive.ts", "utf8") + readFileSync("shared/post-archive.ts", "utf8");
  const from = [...source.matchAll(/from "([^"]+)"/g)].map((m) => m[1]).sort();
  expect([...new Set(from)]).toEqual(["./bearer", "./call-sheet-intake", "./call-sheet-view", "./storage", "@shared/call-sheet-intake", "@shared/post-archive", "express", "zod"]);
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
    await intake.countPosts();
    expect(await store.get("meta", "intake")).toBeNull();
  });
});
