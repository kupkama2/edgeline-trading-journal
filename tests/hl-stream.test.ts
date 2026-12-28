import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { followedMarket } from "../client/src/lib/terminal";

/** A browser's WebSocket whose other end the test plays. */
class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 0;
  sent: any[] = [];
  onopen?: () => void;
  onmessage?: (ev: { data: string }) => void;
  onclose?: () => void;
  constructor(public url: string) {
    Socket.all.push(this);
  }
  connect() {
    this.readyState = 1;
    this.onopen?.();
  }
  send(text: string) {
    const m = JSON.parse(text);
    if (m.method === "ping") return void this.onmessage?.({ data: '{"channel":"pong"}' });
    this.sent.push(`${m.method} ${m.subscription.coin} ${m.subscription.interval}`);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }
  bar(s: string, i: string, c: string) {
    this.onmessage?.({ data: JSON.stringify({ channel: "candle", data: { s, i, t: 1, c } }) });
  }
}
let hlCandles: typeof import("../client/src/lib/hl-stream").hlCandles;
const chart = (coin: string, tf = "15m") => {
  const got: string[] = [];
  const live: boolean[] = [];
  return { got, live, leave: hlCandles(coin, tf, { onBar: (b) => got.push(b.c), onLive: (on) => live.push(on) }) };
};

describe("one connection for every Hyperliquid chart of a tab", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", Socket);
    vi.resetModules();
    Socket.all = [];
    ({ hlCandles } = await import("../client/src/lib/hl-stream"));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens nothing at a switch of market, however many, and each chart hears its own market", () => {
    let now = chart("BTC");
    Socket.all[0].connect();
    const beside = chart("BTC", "4h");
    for (let i = 0; i < 50; i++) {
      now.leave();
      now = chart(`M${i}`);
      expect(now.live).toEqual([true]);
    }
    expect(Socket.all).toHaveLength(1);
    expect(Socket.all[0].sent.slice(0, 4)).toEqual(["subscribe BTC 15m", "subscribe BTC 4h", "unsubscribe BTC 15m", "subscribe M0 15m"]);
    Socket.all[0].bar("M49", "15m", "7");
    Socket.all[0].bar("BTC", "4h", "8");
    Socket.all[0].bar("BTC", "15m", "9");
    Socket.all[0].onmessage!({ data: "not json" });
    expect(now.got).toEqual(["7"]);
    expect(beside.got).toEqual(["8"]);
  });

  it("subscribes a market once for two charts of it, until both have left", () => {
    const a = chart("BTC");
    const b = chart("BTC");
    Socket.all[0].connect();
    expect(Socket.all[0].sent).toEqual(["subscribe BTC 15m"]);
    a.leave();
    a.leave();
    Socket.all[0].bar("BTC", "15m", "1");
    expect([a.got, b.got]).toEqual([[], ["1"]]);
    b.leave();
    expect(Socket.all[0].sent).toEqual(["subscribe BTC 15m", "unsubscribe BTC 15m"]);
  });

  it("says when it is lost, and asks for every chart again on the next connection", () => {
    const a = chart("BTC");
    Socket.all[0].connect();
    Socket.all[0].close();
    const b = chart("ETH");
    expect([a.live, b.live]).toEqual([[true, false], []]);
    vi.advanceTimersByTime(5_100);
    Socket.all[1].connect();
    expect(Socket.all[1].sent).toEqual(["subscribe BTC 15m", "subscribe ETH 15m"]);
    expect([a.live, b.live]).toEqual([[true, false, true], [true]]);
  });

  it("closes a minute after the last chart, and opens again for the next", () => {
    chart("BTC").leave();
    vi.advanceTimersByTime(30_000);
    const again = chart("BTC");
    vi.advanceTimersByTime(3 * 60_000);
    expect(Socket.all.at(-1)!.readyState).not.toBe(3);
    again.leave();
    vi.advanceTimersByTime(61_000);
    const n = Socket.all.length;
    expect(Socket.all.at(-1)!.readyState).toBe(3);
    vi.advanceTimersByTime(60_000);
    expect(Socket.all).toHaveLength(n);
    chart("BTC");
    expect(Socket.all).toHaveLength(n + 1);
  });
});

describe("which trades' own charts are drawn live", () => {
  const NOW = 1_800_000_000_000;
  const data = { pair: "xyz:GOLD", venue: "hyperliquid" as const, market: "futures" as const, interval: "15m", source: "api" as const, coveredTo: NOW, candles: [{ t: NOW - 900_000, o: 1, h: 1, l: 1, c: 1 }] };
  it("a trade that is on or waiting, on the book its bars are from", () => {
    expect(followedMarket("open", data, NOW)).toEqual({ symbol: "xyz:GOLD", feed: "hyperliquid" });
    expect(followedMarket("pending", { ...data, pair: "SOLUSDT", venue: "binance" }, NOW)).toEqual({ symbol: "SOLUSDT", feed: "binance" });
  });
  it("and no other", () => {
    expect(followedMarket("closed", data, NOW)).toBeNull();
    expect(followedMarket("open", undefined, NOW)).toBeNull();
    expect(followedMarket("open", { ...data, candles: [] }, NOW)).toBeNull();
    // Spot, a day behind, or patched with another book's bars.
    expect(followedMarket("open", { ...data, venue: "binance", market: "spot" }, NOW)).toBeNull();
    expect(followedMarket("open", { ...data, source: "archive" }, NOW)).toBeNull();
    expect(followedMarket("open", { ...data, tail: { market: "spot", from: 1, bars: 1 } }, NOW)).toBeNull();
    // A long trade on short bars: its window ends before now.
    expect(followedMarket("open", { ...data, coveredTo: NOW - 86_400_000 }, NOW)).toBeNull();
  });
});
