import { describe, expect, it, beforeEach } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

// A browser's storage, in memory.
const mem = new Map<string, string>();
(globalThis as any).localStorage = {
  get length() {
    return mem.size;
  },
  key: (i: number) => Array.from(mem.keys())[i] ?? null,
  getItem: (k: string) => mem.get(k) ?? null,
  setItem: (k: string, v: string) => void mem.set(k, v),
  removeItem: (k: string) => void mem.delete(k),
};

const KEY = ["/api/terminal/candles?symbol=BTCUSDT&interval=15m"];
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("a chart's bars kept in the browser", () => {
  beforeEach(() => mem.clear());

  it("draws the kept bars at once and still reads the current ones", async () => {
    const { keepQueries } = await import("../client/src/lib/kept-queries");
    const old = { candles: [{ t: 1, o: 1, h: 1, l: 1, c: 1 }] };
    mem.set("edgeline.bars.v1:" + JSON.stringify(KEY), JSON.stringify({ at: Date.now() - 60_000, data: old }));
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
    keepQueries(client);
    let release!: (v: unknown) => void;
    let reads = 0;
    const obs = new QueryObserver(client, { queryKey: KEY, queryFn: () => (reads++, new Promise((r) => (release = r))) });
    const seen: unknown[] = [];
    const off = obs.subscribe((r) => seen.push(r.data));
    await tick();
    expect(client.getQueryData(KEY)).toEqual(old);
    expect(reads).toBe(1);
    const fresh = { candles: [{ t: 2, o: 2, h: 2, l: 2, c: 2 }] };
    release(fresh);
    await tick();
    expect(client.getQueryData(KEY)).toEqual(fresh);
    // And kept for next time.
    expect(JSON.parse(mem.get("edgeline.bars.v1:" + JSON.stringify(KEY))!).data).toEqual(fresh);
    off();
  });

  it("keeps an older page's bars out", async () => {
    const { keepQueries } = await import("../client/src/lib/kept-queries");
    const client = new QueryClient();
    keepQueries(client);
    const page = ["/api/terminal/candles?symbol=BTCUSDT&interval=15m&before=5"];
    await client.fetchQuery({ queryKey: page, queryFn: async () => ({ candles: [{ t: 1 }] }) });
    expect(Array.from(mem.keys()).some((k) => k.includes("before="))).toBe(false);
  });
});
