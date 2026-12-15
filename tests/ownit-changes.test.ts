import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A page with only what the bridge uses: messages to itself, and an origin. */
function page() {
  const t = new EventTarget();
  const w: any = {
    addEventListener: t.addEventListener.bind(t),
    removeEventListener: t.removeEventListener.bind(t),
    postMessage: (data: unknown) => queueMicrotask(() => t.dispatchEvent(Object.assign(new Event("message"), { data, source: w, origin: "https://edgeline.test" }))),
  };
  return w;
}
const toasts: any[] = [];
vi.mock("@/hooks/use-toast", () => ({ toast: (t: any) => toasts.push(t) }));
vi.mock("../client/src/lib/queryClient", () => ({ apiRequest: vi.fn(), queryClient: { invalidateQueries: vi.fn() } }));

describe("a change made on Hyperliquid, made on Ownit through the add-on", () => {
  let w: any;
  let asked: any[];
  /** The add-on's side: what it can do, and what it answers to each kind of request. */
  const addOn = (can: Record<string, boolean>, answers: Record<string, unknown> = {}) =>
    w.addEventListener("message", (ev: any) => {
      if (ev.data?.source !== "edgeline") return;
      if (ev.data.type === "hello") return w.postMessage({ source: "trade-ticket", type: "ready", version: "0.19.0", submit: true, ...can });
      asked.push(ev.data);
      const result = answers[ev.data.type] ?? { ok: true, submitted: true, text: "done." };
      w.postMessage({ source: "trade-ticket", type: `${ev.data.type}-result`, id: ev.data.id, result });
    });
  const load = async (can: Record<string, boolean>, answers?: Record<string, unknown>) => {
    addOn(can, answers);
    const bridge = await import("../client/src/lib/ownit-bridge");
    const hl = await import("../client/src/lib/terminal-hl");
    w.postMessage({ source: "edgeline", type: "hello" });
    await vi.advanceTimersByTimeAsync(5);
    return { bridge, hl };
  };
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    toasts.length = 0;
    asked = [];
    w = page();
    vi.stubGlobal("window", w);
    vi.stubGlobal("location", { origin: "https://edgeline.test" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const ALL = { exits: true, reduce: true, entry: true };

  it("moves the entry first, then the stop and target", async () => {
    const { hl } = await load(ALL);
    const p = hl.mirrorOnOwnit({ coin: "BTC", long: true, wasEntry: 100000 }, { entry: 99000, stop: 97000 });
    await vi.advanceTimersByTimeAsync(5);
    await p;
    expect(asked.map((a) => a.type)).toEqual(["ownit-entry", "ownit-exits"]);
    expect(asked[0].move).toEqual({ symbol: "BTC", isLong: true, from: "100000", to: "99000" });
    expect(asked[1].exits).toEqual({ symbol: "BTC", isLong: true, sl: "97000", tp: null });
  });
  it("leaves the entry alone with an add-on that cannot move it, and still moves the stop", async () => {
    const { hl } = await load({ exits: true });
    const p = hl.mirrorOnOwnit({ coin: "BTC", long: true, wasEntry: 100000 }, { entry: 99000, stop: 97000 });
    await vi.advanceTimersByTimeAsync(5);
    await p;
    expect(asked.map((a) => a.type)).toEqual(["ownit-exits"]);
  });
  it("does not guess the old entry when the server gave none", async () => {
    const { hl } = await load(ALL);
    await hl.mirrorOnOwnit({ coin: "BTC", long: true }, { entry: 99000 });
    expect(asked).toEqual([]);
  });
  it("takes a share off now, or at a price", async () => {
    const { hl } = await load(ALL);
    let p = hl.reduceOnOwnit({ coin: "xyz:GOLD", long: false }, 50, null);
    await vi.advanceTimersByTimeAsync(5);
    await p;
    p = hl.reduceOnOwnit({ coin: "xyz:GOLD", long: false }, 25, 4010.5);
    await vi.advanceTimersByTimeAsync(5);
    await p;
    expect(asked.map((a) => a.reduce)).toEqual([
      { symbol: "xyz:GOLD", isLong: false, pct: 50, price: null },
      { symbol: "xyz:GOLD", isLong: false, pct: 25, price: "4010.5" },
    ]);
    expect(toasts.map((t) => t.title)).toEqual(["Ownit", "Ownit"]);
  });
  it("says nothing when Ownit has no such position, and says a failure in red", async () => {
    const { hl } = await load(ALL, { "ownit-reduce": { ok: false, none: true, text: "No BTC long is open on Ownit." } });
    const p = hl.reduceOnOwnit({ coin: "BTC", long: true }, 50, null);
    await vi.advanceTimersByTimeAsync(5);
    await p;
    expect(toasts).toEqual([]);
    const second = await (async () => {
      vi.resetModules();
      asked = [];
      w = page();
      vi.stubGlobal("window", w);
      return load(ALL, { "ownit-entry": { ok: false, text: "The old BTC order at 100000 is CANCELLED and the new one was not confirmed." } });
    })();
    const q = second.hl.mirrorOnOwnit({ coin: "BTC", long: true, wasEntry: 100000 }, { entry: 99000 });
    await vi.advanceTimersByTimeAsync(5);
    await q;
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatchObject({ title: "Ownit: not done", variant: "destructive" });
  });
  it("sends nothing with an older add-on", async () => {
    const { hl } = await load({ exits: true });
    await hl.reduceOnOwnit({ coin: "BTC", long: true }, 50, null);
    expect(asked).toEqual([]);
  });
  it("stops sending and says to reload once the add-on's link is gone", async () => {
    const { hl, bridge } = await load(ALL);
    w.postMessage({ source: "trade-ticket", type: "gone" });
    await vi.advanceTimersByTimeAsync(5);
    expect(bridge.ownitLinkLost()).toBe(true);
    expect(toasts.map((t) => t.title)).toEqual(["Ownit add-on reloaded"]);
    await hl.reduceOnOwnit({ coin: "BTC", long: true }, 50, null);
    await hl.mirrorOnOwnit({ coin: "BTC", long: true, wasEntry: 1 }, { entry: 2, stop: 3 });
    expect(asked).toEqual([]);
  });
});
