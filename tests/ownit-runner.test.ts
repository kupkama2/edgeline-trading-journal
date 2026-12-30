import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnitStep } from "@shared/ownit-follow";

const asked = vi.hoisted(() => ({ posts: [] as Record<string, unknown>[], answer: (_: Record<string, unknown>): unknown => ({}) }));
vi.mock("@/lib/queryClient", () => ({
  apiRequest: async (_m: string, _u: string, body: Record<string, unknown>) => {
    asked.posts.push(body);
    const got = asked.answer(body);
    if (got instanceof Error) throw got;
    return { json: async () => got };
  },
}));

/** The page, as much of it as the add-on's bridge uses. */
const page = Object.assign(new EventTarget(), { postMessage: (_: unknown) => {} });
const origin = "http://page.test";
vi.stubGlobal("window", page);
vi.stubGlobal("location", { origin });
const { followOnce, passOn, runFollow, runSeen, SEEN } = await import("../client/src/lib/ownit-runner");

const snap = { account: "me", size: 100_000, equity: 100_000, room: 3_000, positions: [], orders: [] };
const step = (over: Partial<OwnitStep>): OwnitStep => ({ expiresAt: Date.now() + 90_000, id: "s1", key: "demo-1@1", do: "place", symbol: "ABC", isLong: true, entry: "100", size: "10", sl: "90", tp: "130", ...over }) as OwnitStep;
let sent: Record<string, any>[] = [];
/** The add-on's side: keeps what it was asked and answers it. */
const addOn = (m: Record<string, any>) => {
  if (m?.source !== "edgeline" || m.type === "hello") return;
  sent.push(m);
  const type = m.type === "ownit-ticket" ? "ownit-result" : `${m.type}-result`;
  const result = m.type === "ownit-read" ? { ok: true, text: "", snap } : { ok: true, submitted: true, pressed: true, text: "done" };
  page.dispatchEvent(Object.assign(new Event("message"), { source: page, origin, data: { source: "trade-ticket", type, id: m.id, result } }));
};
beforeEach(() => {
  sent = [];
  asked.posts = [];
  asked.answer = () => ({});
  page.postMessage = (m) => queueMicrotask(() => addOn(m as Record<string, any>));
});
afterEach(() => {
  vi.useRealTimers();
});

afterAll(() => vi.unstubAllGlobals());

describe("passing a step to the add-on", () => {
  it.each<[Partial<OwnitStep>, string, string, Record<string, unknown>]>([
    [{}, "ownit-ticket", "ticket", { entry: "100", size: "10", sl: "90", tp: "130" }],
    [{ do: "cancel" }, "ownit-cancel", "cancel", { price: "100", size: "10" }],
    [{ do: "exits", sl: "95", tp: undefined }, "ownit-exits", "exits", { sl: "95", tp: null }],
    [{ do: "reduce", pct: 50, dec: 2 }, "ownit-reduce", "reduce", { pct: 50, dec: 2 }],
    [{ do: "close", pct: 100 }, "ownit-reduce", "reduce", { pct: 100 }],
  ])("%j goes as %s, for this account and a short while only", async (over, type, part, has) => {
    const from = Date.now();
    expect((await passOn(step(over), "me")).ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].type).toBe(type);
    expect(sent[0][part]).toMatchObject({ symbol: "ABC", isLong: true, ...has, guard: { account: "me" } });
    const { until } = sent[0][part].guard;
    expect(until).toBeGreaterThan(from + 30_000);
    expect(until).toBeLessThanOrEqual(Date.now() + 90_000);
  });
  it("does one step once, and says how it went again when that did not get through", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let failed = 0;
    asked.answer = (b) => (b.do === "next" ? { step: step({}) } : failed++ < 2 ? new Error("502") : {});
    const run = followOnce("browser-1");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await run).toEqual({ problem: null, did: true });
    expect(sent.map((m) => m.type)).toEqual(["ownit-read", "ownit-ticket"]);
    expect(asked.posts[0]).toMatchObject({ do: "next", runner: "browser-1", snap, expiry: true });
    const said = asked.posts.slice(1);
    expect(said).toHaveLength(3);
    for (const b of said) expect(b).toMatchObject({ do: "result", runner: "browser-1", id: "s1", result: { ok: true, pressed: true, submitted: true } });
  });
  it("does not restart the deadline when the next response arrives late", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    asked.answer = b => {
      if (b.do !== "next") return {};
      const s = step({});
      vi.setSystemTime(Date.now() + 300_000);
      return { step: s };
    };
    await followOnce("test-only");
    expect(sent.map(m => m.type)).toEqual(["ownit-read"]);
    expect(asked.posts[1]).toMatchObject({ do: "result", result: { pressed: false } });
  });
  it("requires a deadline and a live runner, and counts it on this browser's own clock", async () => {
    await passOn(step({ expiresAt: undefined }), "me");
    await passOn(step({}), "me", Date.now(), AbortSignal.abort());
    expect(sent).toHaveLength(0);
    const since = Date.now() - 80_000;
    // A browser minutes ahead of the server still passes on what it just read.
    await passOn(step({ expiresAt: Date.now() - 300_000 }), "me", since);
    expect(sent[0].ticket.guard.until).toBe(since + 90_000);
    expect(await passOn(step({}), "me", Date.now() - 90_001)).toMatchObject({ ok: false, pressed: false });
    expect(sent).toHaveLength(1);
  });
  it("sends nothing when there is no step", async () => {
    asked.answer = () => ({ step: null });
    expect(await followOnce("browser-1")).toEqual({ problem: null, did: false });
    expect(sent.map((m) => m.type)).toEqual(["ownit-read"]);
  });
});

describe("showing Ownit while nothing is followed", () => {
  const doc = { visibilityState: "hidden" };
  let read: (() => unknown) | null = null;
  const locks = { held: false, request: async (_: string, how: LockOptions, work: (got: object | null) => Promise<unknown>) => {
    if (how.ifAvailable && locks.held) return work(null);
    while (locks.held) await new Promise((r) => setTimeout(r, 100));
    locks.held = true;
    try { return await work({}); } finally { locks.held = false; }
  } };
  let stop: AbortController;
  const go = (ms: number) => vi.advanceTimersByTimeAsync(ms);
  const reads = () => sent.filter((m) => m.type === "ownit-read").length;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("document", doc);
    vi.stubGlobal("navigator", { locks });
    doc.visibilityState = "visible";
    locks.held = false;
    read = null;
    stop = new AbortController();
    page.postMessage = (m) => queueMicrotask(() => {
      const said = read?.();
      if (!said) return addOn(m as Record<string, any>);
      sent.push(m as Record<string, any>);
      page.dispatchEvent(Object.assign(new Event("message"), { source: page, origin, data: { source: "trade-ticket", type: "ownit-read-result", id: (m as { id: string }).id, result: said } }));
    });
  });
  afterEach(async () => {
    stop.abort();
    await go(10_000);
  });
  it("reads only while Edgeline is looked at, now and then, and not where another browser just did", async () => {
    doc.visibilityState = "hidden";
    let last = 0;
    const done = vi.fn();
    void runSeen(stop.signal, () => last, done);
    await go(60_000);
    expect(reads()).toBe(0);
    doc.visibilityState = "visible";
    await go(5_000);
    expect(asked.posts).toEqual([{ do: "seen", snap }]);
    expect(done).toHaveBeenCalledTimes(1);
    await go(SEEN.every - 10_000);
    expect(reads()).toBe(1);
    last = Date.now();
    await go(60_000);
    expect(reads()).toBe(1);
    await go(SEEN.every);
    expect(reads()).toBe(2);
  });
  it("tries again soon after he used Ownit, and later after any other failure", async () => {
    read = () => ({ ok: false, text: "You are using Ownit: waiting." });
    void runSeen(stop.signal, () => 0, () => {});
    await go(SEEN.busy + 5_000);
    expect(reads()).toBe(2);
    read = () => ({ ok: false, text: "The Ownit tab was reloaded." });
    await go(SEEN.busy + 5_000);
    const n = reads();
    await go(SEEN.failed - 30_000);
    expect(reads()).toBe(n);
    await go(40_000);
    expect(reads()).toBe(n + 1);
    // Why is told once, and again only with the later tries.
    expect(asked.posts).toEqual(["You are using Ownit: waiting.", "The Ownit tab was reloaded.", "The Ownit tab was reloaded."].map((text) => ({ do: "missed", text })));
  });
  it("says why the server did not take a reading", async () => {
    asked.answer = (b) => (b.do === "seen" ? new Error('409: {"message":"Another Ownit account is shown."}') : {});
    void runSeen(stop.signal, () => 0, () => {});
    await go(1_000);
    expect(asked.posts.at(-1)).toEqual({ do: "missed", text: "Another Ownit account is shown." });
  });
  it("holds the follower back from no other tab, and reads nothing while that one runs", async () => {
    void runSeen(stop.signal, () => 0, () => {});
    await go(1_000);
    expect(reads()).toBe(1);
    doc.visibilityState = "hidden";
    const follow = new AbortController();
    asked.answer = () => ({ step: null });
    void runFollow("browser-1", follow.signal, () => {});
    await go(1_000);
    expect(asked.posts.at(-1)).toMatchObject({ do: "next", runner: "browser-1" });
    doc.visibilityState = "visible";
    asked.posts = [];
    await go(SEEN.every * 3);
    expect(asked.posts.length).toBeGreaterThan(5);
    expect(asked.posts.every((p) => p.do === "next")).toBe(true);
    follow.abort();
  });
});
