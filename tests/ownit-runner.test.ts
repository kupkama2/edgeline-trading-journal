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
const { followOnce, passOn } = await import("../client/src/lib/ownit-runner");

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
  it("requires a deadline and a live runner and passes only the remaining time", async () => {
    await passOn(step({ expiresAt: undefined }), "me");
    await passOn(step({}), "me", Date.now(), AbortSignal.abort());
    expect(sent).toHaveLength(0);
    const expiresAt = Date.now() + 15_000;
    await passOn(step({ expiresAt }), "me");
    expect(sent[0].ticket.guard.until).toBe(expiresAt);
  });
  it("sends nothing when there is no step", async () => {
    asked.answer = () => ({ step: null });
    expect(await followOnce("browser-1")).toEqual({ problem: null, did: false });
    expect(sent.map((m) => m.type)).toEqual(["ownit-read"]);
  });
});
