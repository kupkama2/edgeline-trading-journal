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

describe("asking the add-on to reload the Ownit tab", () => {
  let w: any;
  beforeEach(() => {
    vi.useFakeTimers();
    w = page();
    vi.stubGlobal("window", w);
    vi.stubGlobal("location", { origin: "https://edgeline.test" });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  /** The add-on's side: what it says, and after how long, to a reload request. */
  const addOn = (says: { type: string; after: number; result?: unknown }[]) =>
    w.addEventListener("message", (ev: any) => {
      if (ev.data?.source !== "edgeline" || ev.data.type !== "ownit-reload") return;
      for (const s of says) setTimeout(() => w.postMessage({ source: "trade-ticket", type: s.type, id: ev.data.id, result: s.result }), s.after);
    });

  it("waits past the first four seconds once the add-on said it heard", async () => {
    const { reloadOwnitTab } = await import("../client/src/lib/ownit-bridge");
    addOn([{ type: "ownit-reloading", after: 10 }, { type: "ownit-reloaded", after: 15_000, result: { ok: true, text: "Ownit reloaded." } }]);
    const got = reloadOwnitTab();
    await vi.advanceTimersByTimeAsync(16_000);
    expect(await got).toEqual({ ok: true, text: "Ownit reloaded." });
  });
  it("says the add-on needs the update when nothing is heard in four seconds", async () => {
    const { reloadOwnitTab } = await import("../client/src/lib/ownit-bridge");
    const got = reloadOwnitTab();
    await vi.advanceTimersByTimeAsync(4_100);
    expect((await got).text).toMatch(/needs the update/);
  });
  it("gives up when the add-on heard but never finished", async () => {
    const { reloadOwnitTab } = await import("../client/src/lib/ownit-bridge");
    addOn([{ type: "ownit-reloading", after: 10 }]);
    const got = reloadOwnitTab();
    await vi.advanceTimersByTimeAsync(26_000);
    expect(await got).toEqual({ ok: false, text: "Ownit did not finish loading. Look at the Ownit tab." });
  });
  it("takes an answer that comes straight away, and the add-on's own words for a failure", async () => {
    const { reloadOwnitTab } = await import("../client/src/lib/ownit-bridge");
    addOn([{ type: "ownit-reloaded", after: 5, result: { ok: false, text: "No Ownit tab is open." } }]);
    const got = reloadOwnitTab();
    await vi.advanceTimersByTimeAsync(50);
    expect(await got).toEqual({ ok: false, text: "No Ownit tab is open." });
  });
});
