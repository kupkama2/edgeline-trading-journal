import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "http";
import { HlSocket, MAX_SUBS, type SocketLike } from "../server/hl-socket";
import { parseClearinghouseState } from "../shared/hyperliquid";

/** A WebSocket that does what the test says, and remembers what it was sent. */
class FakeSocket implements SocketLike {
  readyState = 0;
  sent: any[] = [];
  private on_: Record<string, ((...a: any[]) => void)[]> = {};
  on(ev: string, fn: (...a: any[]) => void) {
    (this.on_[ev] ??= []).push(fn);
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.readyState = 3;
    this.emit("close");
  }
  terminate() {
    this.close();
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  push(channel: string, data: unknown) {
    this.emit("message", Buffer.from(JSON.stringify({ channel, data })));
  }
  emit(ev: string, ...a: any[]) {
    for (const fn of this.on_[ev] ?? []) fn(...a);
  }
}

const subscribes = (s: FakeSocket) => s.sent.filter((m) => m.method === "subscribe").map((m) => m.subscription);

describe("the socket to Hyperliquid", () => {
  let made: FakeSocket[];
  let clock: number;
  let sock: HlSocket;
  beforeEach(() => {
    made = [];
    clock = 1_000_000;
    sock = new HlSocket(() => {
      const s = new FakeSocket();
      made.push(s);
      return s;
    }, () => clock);
  });

  it("opens with the first subscription, subscribes once it is open, and routes each book's mids to its own readers", () => {
    const main: any[] = [];
    const xyz: any[] = [];
    sock.want({ type: "allMids" }, (d) => main.push(d));
    sock.want({ type: "allMids", dex: "xyz" }, (d) => xyz.push(d));
    expect(made).toHaveLength(1);
    expect(made[0].sent).toEqual([]);
    made[0].open();
    expect(subscribes(made[0])).toEqual([{ type: "allMids" }, { type: "allMids", dex: "xyz" }]);
    expect(sock.isLive({ type: "allMids" })).toBe(false);
    made[0].push("allMids", { mids: { BTC: "100", ETH: "10" } });
    made[0].push("allMids", { mids: { "xyz:GOLD": "2000" } });
    expect(main).toEqual([{ mids: { BTC: "100", ETH: "10" } }]);
    expect(xyz).toEqual([{ mids: { "xyz:GOLD": "2000" } }]);
    expect(sock.isLive({ type: "allMids" })).toBe(true);
  });

  it("routes a candle by its coin and interval, and shares one subscription between readers", () => {
    const a: any[] = [];
    const b: any[] = [];
    const offA = sock.want({ type: "candle", coin: "BTC", interval: "1m" }, (d) => a.push(d.c));
    sock.want({ type: "candle", coin: "BTC", interval: "1m" }, (d) => b.push(d.c));
    sock.want({ type: "candle", coin: "BTC", interval: "15m" }, () => {});
    made[0].open();
    expect(subscribes(made[0])).toHaveLength(2);
    made[0].push("candle", { s: "BTC", i: "1m", t: 0, c: "101" });
    made[0].push("candle", { s: "ETH", i: "1m", t: 0, c: "9" });
    expect(a).toEqual(["101"]);
    expect(b).toEqual(["101"]);
    // One reader letting go keeps the subscription for the other.
    offA();
    expect(made[0].sent.filter((m) => m.method === "unsubscribe")).toEqual([]);
    expect(sock.size).toBe(2);
  });

  it("unsubscribes when the last reader lets go, and closes the socket after a quiet spell with nothing wanted", () => {
    const off = sock.want({ type: "allMids" }, () => {});
    made[0].open();
    off();
    off();
    expect(made[0].sent.filter((m) => m.method === "unsubscribe")).toEqual([{ method: "unsubscribe", subscription: { type: "allMids" } }]);
    expect(sock.size).toBe(0);
    made[0].push("other", {});
    clock += 60_000;
    sock.tick();
    expect(made[0].readyState).toBe(1);
    clock += 2 * 60_000;
    sock.tick();
    expect(made[0].readyState).toBe(3);
  });

  it("opens again after a drop and subscribes to everything still wanted", async () => {
    sock.want({ type: "allMids" }, () => {});
    made[0].open();
    made[0].push("allMids", { mids: { BTC: "1" } });
    made[0].close();
    expect(sock.isLive({ type: "allMids" })).toBe(false);
    // The first retry waits a second.
    await new Promise((r) => setTimeout(r, 1_100));
    expect(made).toHaveLength(2);
    made[1].open();
    expect(subscribes(made[1])).toEqual([{ type: "allMids" }]);
    sock.stop();
  });

  it("replaces a socket that has gone silent", () => {
    sock.want({ type: "allMids" }, () => {});
    made[0].open();
    clock += 91_000;
    sock.tick();
    expect(made[0].readyState).toBe(3);
    expect(made).toHaveLength(2);
    sock.stop();
  });

  it("stops subscribing past its ceiling", () => {
    for (let i = 0; i < MAX_SUBS + 5; i++) sock.want({ type: "candle", coin: `C${i}`, interval: "1m" }, () => {});
    expect(sock.size).toBe(MAX_SUBS);
    sock.stop();
  });
});

describe("a position's mark", () => {
  it("is its value over its size, and null where the venue gave no value", () => {
    const [a, b] = parseClearinghouseState({
      assetPositions: [
        { position: { coin: "BTC", szi: "-0.5", entryPx: "100000", positionValue: "49000", unrealizedPnl: "1000", leverage: { value: 5 } } },
        { position: { coin: "ETH", szi: "2", entryPx: "3000", unrealizedPnl: "0" } },
      ],
    });
    expect(a.markPx).toBeCloseTo(98000, 6);
    expect(b.markPx).toBeNull();
  });
});

describe("prices and fills, shared", () => {
  let venue: Server;
  const asked: any[] = [];
  let mids: Record<string, string> = { BTC: "100", ETH: "10" };
  let fills: any[] = [];
  let hl: typeof import("../server/hyperliquid");
  let tracker: typeof import("../server/tracker");
  let socketMod: typeof import("../server/hl-socket");
  let fake: FakeSocket | null = null;

  beforeAll(async () => {
    venue = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", async () => {
        const q = JSON.parse(body);
        asked.push(q);
        res.setHeader("content-type", "application/json");
        if (q.type === "allMids") {
          // Slow enough for two callers to meet in flight.
          await new Promise((r) => setTimeout(r, 30));
          return res.end(JSON.stringify(mids));
        }
        if (q.type === "userFillsByTime") return res.end(JSON.stringify(fills.filter((f) => f.time >= q.startTime)));
        res.end("{}");
      });
    });
    await new Promise<void>((r) => venue.listen(0, "127.0.0.1", r));
    process.env.HYPERLIQUID_BASE = `http://127.0.0.1:${(venue.address() as any).port}`;
    hl = await import("../server/hyperliquid");
    tracker = await import("../server/tracker");
    socketMod = await import("../server/hl-socket");
  });
  afterAll(async () => {
    socketMod.stopHlSocket();
    await new Promise<void>((r) => venue.close(() => r()));
  });
  beforeEach(() => {
    asked.length = 0;
    socketMod.stopHlSocket();
    hl.forgetHlLive();
    fake = null;
  });
  const startSocket = () =>
    socketMod.startHlSocket(() => {
      fake = new FakeSocket();
      return fake;
    });
  const count = (type: string) => asked.filter((q) => q.type === type).length;

  it("asks over HTTP without a socket, and callers asking at once share one request", async () => {
    const [a, b] = await Promise.all([hl.fetchAllMids(), hl.fetchAllMids()]);
    expect(a).toEqual({ BTC: 100, ETH: 10 });
    expect(b).toEqual(a);
    expect(count("allMids")).toBe(1);
    // A caller may change its copy without changing anyone else's.
    a.BTC = 1;
    expect(b.BTC).toBe(100);
  });

  it("serves every caller from the socket's last push once the book is live, and goes back to HTTP when it drops", async () => {
    startSocket();
    expect(await hl.fetchAllMids()).toEqual({ BTC: 100, ETH: 10 });
    expect(count("allMids")).toBe(1);
    fake!.open();
    expect(subscribes(fake!)).toEqual([{ type: "allMids" }]);
    fake!.push("allMids", { mids: { BTC: "101", ETH: "11" } });
    for (let i = 0; i < 5; i++) expect(await hl.fetchAllMids()).toEqual({ BTC: 101, ETH: 11 });
    expect(count("allMids")).toBe(1);
    // An order's price is read straight from the venue.
    expect(await hl.fetchAllMidsNow()).toEqual({ BTC: 100, ETH: 10 });
    fake!.close();
    expect(await hl.fetchAllMids()).toEqual({ BTC: 100, ETH: 10 });
    expect(count("allMids")).toBe(3);
  });

  it("reads the week of fills once, then only from a few minutes before the last read", async () => {
    startSocket();
    const now = 10 * 24 * 3600_000;
    const week = 7 * 24 * 3600_000;
    fills = [
      { coin: "BTC", px: "100", sz: "1", side: "B", time: now - 2 * 24 * 3600_000, startPosition: "0", tid: 1, oid: 1 },
      { coin: "BTC", px: "110", sz: "1", side: "A", time: now - 3600_000, startPosition: "1", tid: 2, oid: 2 },
    ];
    expect((await hl.fetchFillsWindow("0xabc", now - week, now)).map((f) => f.tid)).toEqual([1, 2]);
    expect(asked.at(-1).startTime).toBe(now - week);
    // A new fill arrives; the next pass asks from five minutes before the last one asked.
    fills.push({ coin: "ETH", px: "10", sz: "1", side: "B", time: now + 10_000, startPosition: "0", tid: 3, oid: 3 });
    const next = now + 20_000;
    expect((await hl.fetchFillsWindow("0xABC", next - week, next)).map((f) => f.tid)).toEqual([1, 2, 3]);
    expect(asked.at(-1).startTime).toBe(now - 5 * 60_000);
    expect(count("userFillsByTime")).toBe(2);
    // A fill seen twice is kept once; one older than the window is let go.
    const later = now + 6 * 24 * 3600_000;
    expect((await hl.fetchFillsWindow("0xabc", later - week, later)).map((f) => f.tid)).toEqual([2, 3]);
  });

  it("reads the whole window again every few hours", async () => {
    startSocket();
    const now = 10 * 24 * 3600_000;
    const week = 7 * 24 * 3600_000;
    fills = [];
    await hl.fetchFillsWindow("0xdef", now - week, now);
    const later = now + 6 * 3600_000 + 1;
    await hl.fetchFillsWindow("0xdef", later - week, later);
    expect(asked.at(-1).startTime).toBe(later - week);
  });

  it("prices a pass from its positions' marks, and asks the shared mids only for a coin it does not hold", async () => {
    expect(await tracker.passMids([{ coin: "BTC", markPx: 99 }], ["BTC"])).toEqual({ BTC: 99 });
    expect(count("allMids")).toBe(0);
    expect(await tracker.passMids([{ coin: "BTC", markPx: 99 }], ["BTC", "ETH"])).toEqual({ BTC: 99, ETH: 10 });
    expect(count("allMids")).toBe(1);
  });
});
