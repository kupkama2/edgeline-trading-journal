import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEND_LOG_KEEP, mergeSendLogs } from "../client/src/lib/chart-sync";

const row = (s: number, coin = "BTC") => ({ at: new Date(1_797_000_000_000 + s * 1000).toISOString(), coin, long: true, entry: 1, results: [{ venue: "HL", ok: true, text: "resting" }] });
const coins = (raw: string) => JSON.parse(raw).map((r: { coin: string }) => r.coin);

describe("two copies of the send log", () => {
  it("become one, newest first, each send once, the same whichever way round", () => {
    const a = JSON.stringify([row(3, "A2"), row(1, "OLD")]);
    const b = JSON.stringify([row(2, "B"), row(1, "OLD")]);
    expect(coins(mergeSendLogs(a, b))).toEqual(["A2", "B", "OLD"]);
    expect(mergeSendLogs(a, b)).toBe(mergeSendLogs(b, a));
    expect(mergeSendLogs(mergeSendLogs(a, b), b)).toBe(mergeSendLogs(a, b));
  });
  it("keeps the newest rows, and one copy when the other cannot be read", () => {
    const many = JSON.stringify(Array.from({ length: SEND_LOG_KEEP }, (_, i) => row(100 - i)));
    const both = JSON.parse(mergeSendLogs(many, JSON.stringify([row(200, "NEW")])));
    expect(both).toHaveLength(SEND_LOG_KEEP);
    expect(both[0].coin).toBe("NEW");
    expect(coins(mergeSendLogs("{broken", JSON.stringify([row(1, "X")])))).toEqual(["X"]);
  });
});

/** The account on the server, as server/chart-state.ts keeps it: the last body to arrive stands. */
class Account {
  rows = new Map<string, { key: string; body: string; updatedAt: string }>();
  clock = 1_797_000_000_000;
  puts = 0;
  now = () => new Date(++this.clock).toISOString();
  fetch = async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === "PUT") {
      const { key, body } = JSON.parse(init.body!);
      const updatedAt = this.now();
      this.rows.set(key, { key, body, updatedAt });
      this.puts++;
      return { ok: true, status: 200, json: async () => ({ key, updatedAt }) };
    }
    const since = new URL(url, "http://x").searchParams.get("since");
    const items = Array.from(this.rows.values()).filter((r) => !since || r.updatedAt > since);
    return { ok: true, status: 200, json: async () => ({ now: this.now(), items }) };
  };
}

const LOG = "edgeline.u7.terminal.send-log.v1";
describe("two devices sending within the same moment", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  /** One browser: its own storage and its own copy of the sync. The page's globals are its own only while it is `at` work. */
  async function device(account: Account) {
    class Storage {
      m = new Map<string, string>();
      get length() {
        return this.m.size;
      }
      key(i: number) {
        return Array.from(this.m.keys())[i] ?? null;
      }
      getItem(k: string) {
        return this.m.get(k) ?? null;
      }
      setItem(k: string, v: string) {
        this.m.set(k, String(v));
      }
      removeItem(k: string) {
        this.m.delete(k);
      }
    }
    const heard: string[] = [];
    const ls = new Storage();
    let tick = () => {};
    const at = () => {
      vi.stubGlobal("Storage", Storage);
      vi.stubGlobal("localStorage", ls);
      vi.stubGlobal("fetch", account.fetch);
      vi.stubGlobal("document", { visibilityState: "visible", addEventListener: (_: string, f: () => void) => (tick = f), removeEventListener() {} });
      vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {}, dispatchEvent: (e: CustomEvent) => heard.push(...e.detail.keys) });
    };
    at();
    vi.resetModules();
    const sync = await import("../client/src/lib/chart-sync");
    sync.startChartSync(7, false);
    const settle = () => vi.advanceTimersByTimeAsync(0);
    await settle();
    return {
      heard,
      send: (r: object) => (at(), ls.setItem(LOG, JSON.stringify([r, ...JSON.parse(ls.getItem(LOG) ?? "[]")]))),
      /** What was written goes up (1.5 s after the write). */
      up: async () => (at(), await vi.advanceTimersByTimeAsync(1_600)),
      /** The page asks what changed (every 20 s, or on coming back into view). */
      pull: async () => (at(), tick(), await settle()),
      log: () => coins(ls.getItem(LOG) ?? "[]"),
    };
  }

  it("both sends end up on both, and then nothing more is sent up", async () => {
    const account = new Account();
    const a = await device(account);
    const b = await device(account);
    a.send(row(1, "A"));
    await a.up();
    // The second device has not heard of A yet, and writes over it on the server.
    b.send(row(2, "B"));
    await b.up();
    await a.pull();
    expect(a.log()).toEqual(["B", "A"]);
    await a.up();
    await b.pull();
    expect(b.log()).toEqual(["B", "A"]);
    expect(b.heard).toContain("terminal.send-log.v1");
    const { puts } = account;
    for (const d of [a, b, a, b]) {
      await d.pull();
      await d.up();
    }
    expect(account.puts).toBe(puts);
  });

  it("a send still on its way up takes the other device's in with it", async () => {
    const account = new Account();
    const a = await device(account);
    const b = await device(account);
    a.send(row(1, "A"));
    await a.up();
    b.send(row(2, "B"));
    await b.pull();
    expect(b.log()).toEqual(["B", "A"]);
    await b.up();
    expect(coins(account.rows.get("terminal.send-log.v1")!.body)).toEqual(["B", "A"]);
  });
});
