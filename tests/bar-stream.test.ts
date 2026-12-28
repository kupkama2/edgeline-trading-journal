import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FOLLOWED_MS, forgetBars, liveBars, restoreSeries, snapshotSeries, type BarRead } from "../server/bar-store";
import type { CandleRead, Interval } from "../server/binance";
import { startHlSocket, stopHlSocket, type HlSub, type SocketLike } from "../server/hl-socket";
import { Turn } from "../server/read-turn";

const MIN = 60_000;
const T0 = Math.floor(1_800_000_000_000 / MIN) * MIN;
const FROM = T0 - 100 * MIN;
const SOL: HlSub = { type: "candle", coin: "SOL", interval: "1m" };
/** The venue's socket, the test at its other end. */
let made: Fake[] = [];
class Fake implements SocketLike {
  readyState = 0;
  sent: any[] = [];
  on_: Record<string, ((...a: any[]) => void)[]> = {};
  on(ev: string, fn: (...a: any[]) => void) {
    (this.on_[ev] ??= []).push(fn);
  }
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  emit(ev: string, ...a: any[]) {
    this.on_[ev]?.forEach((f) => f(...a));
  }
  open() {
    this.readyState = 1;
    this.emit("open");
  }
  close() {
    this.readyState = 3;
    this.emit("close");
  }
  bar(t: number, c: number, i = "1m") {
    this.emit("message", JSON.stringify({ channel: "candle", data: { t, s: "SOL", i, o: `${c}`, h: `${c}`, l: `${c}`, c: `${c}`, v: "1" } }));
  }
}
/** What the venue answers a read with: a bar a minute, closing at `price`. */
let price = 1;
let asked: { from: number; to: number }[] = [];
let during: (() => void) | null = null;
const read: BarRead = async (from, to): Promise<CandleRead> => {
  asked.push({ from, to });
  const candles = [];
  for (let t = Math.ceil(from / MIN) * MIN; t <= to; t += MIN) candles.push({ t, o: price, h: price, l: price, c: price, v: 1 });
  during?.();
  return { candles, coveredTo: to, source: "api" };
};
const ask = (stream: HlSub | undefined = SOL, from = FROM) => liveBars("SOL", "1m" as Interval, from, Date.now(), 1200, read, { staleOk: true, stream, turn: new Turn("chart") });
const last = (r: CandleRead | null) => r!.candles.at(-1)!;
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Followed, and read since the stream began: from here on the stream says it all. */
const current = async () => {
  await ask();
  made[0].open();
  made[0].bar(T0, 1);
  await later(16_000);
  await ask();
  await later(0);
  asked = [];
};

beforeEach(() => {
  vi.useFakeTimers({ now: T0 });
  made = [];
  asked = [];
  price = 1;
  during = null;
  startHlSocket(() => {
    const s = new Fake();
    made.push(s);
    return s;
  });
});
afterEach(() => {
  forgetBars();
  stopHlSocket();
  vi.useRealTimers();
});

describe("a chart's bars from the venue's stream", () => {
  it("are current without asking the venue again, the forming bar and the next", async () => {
    await current();
    made[0].bar(T0, 5);
    await later(30_000);
    expect(last(await ask())).toMatchObject({ t: T0, c: 5 });
    for (let m = 1; m <= 20; m++) {
      await later(MIN);
      made[0].bar(T0 + m * MIN, 10 + m);
      expect(last(await ask())).toMatchObject({ t: T0 + m * MIN, c: 10 + m });
    }
    expect(asked).toEqual([]);
    // The settler does not go by it: it asks the venue.
    await liveBars("SOL", "1m", FROM, Date.now(), 1200, read);
    expect(asked).toHaveLength(1);
  });

  it("are read again every half hour, from the last read on, in case something was missed", async () => {
    await current();
    const began = Date.now();
    for (let m = 1; Date.now() - began < FOLLOWED_MS; m++) {
      await later(MIN);
      made[0].bar(T0 + m * MIN, 2);
    }
    price = 3;
    await ask();
    await later(0);
    expect(asked).toEqual([{ from: T0, to: Date.now() }]);
    expect((await ask())!.candles.find((k) => k.t === T0 + 5 * MIN)!.c).toBe(3);
  });

  it("miss nothing after the stream broke: the bars in between are read before the stream counts again", async () => {
    await current();
    made[0].close();
    await later(5 * MIN);
    made.at(-1)!.open();
    made.at(-1)!.bar(T0 + 5 * MIN, 9);
    // Drawn from what is held, without a hole in it, while the rest is read.
    expect(last(await ask()).t).toBe(T0);
    await later(0);
    expect(asked).toHaveLength(1);
    const r = await ask();
    expect(r!.candles.slice(-6).map((k) => k.t)).toEqual([0, 1, 2, 3, 4, 5].map((m) => T0 + m * MIN));
  });

  it("are read again after a break too short to miss a bar: the one it broke in may have moved", async () => {
    await current();
    made[0].close();
    await later(MIN);
    made.at(-1)!.open();
    made.at(-1)!.bar(T0 + MIN, 9);
    price = 4;
    await ask();
    await later(0);
    expect(asked).toHaveLength(1);
    expect((await ask())!.candles.slice(-2).map((k) => k.c)).toEqual([4, 9]);
  });

  it("miss nothing when the read after a break waits long in the queue", async () => {
    await current();
    made[0].close();
    await later(2 * MIN);
    made.at(-1)!.open();
    made.at(-1)!.bar(T0 + 2 * MIN, 9);
    let go = () => {};
    const slow: BarRead = async (...a) => {
      const r = await read(...a);
      await new Promise<void>((done) => (go = done));
      return r;
    };
    await liveBars("SOL", "1m", FROM, Date.now(), 1200, slow, { staleOk: true, stream: SOL });
    for (let m = 3; m <= 8; m++) {
      await later(MIN);
      made.at(-1)!.bar(T0 + m * MIN, 9);
    }
    go();
    await later(0);
    expect((await ask())!.candles.slice(-9).map((k) => (k.t - T0) / MIN)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("are read from the venue by the settler after a restart, those only the stream had said", async () => {
    await current();
    for (let m = 1; m <= 20; m++) {
      await later(MIN);
      made[0].bar(T0 + m * MIN, 2);
    }
    const saved = JSON.parse(JSON.stringify(snapshotSeries()));
    expect(saved[0]).toMatchObject({ syncedAt: T0, toldAt: Date.now() });
    forgetBars();
    expect(restoreSeries(saved)).toBe(1);
    // A chart is drawn at once all the same.
    let go = () => {};
    const slow: BarRead = (...a) => new Promise<void>((done) => (go = done)).then(() => read(...a));
    expect(last(await liveBars("SOL", "1m", FROM, Date.now(), 1200, slow, { staleOk: true })).c).toBe(2);
    price = 9;
    go();
    await later(0);
    forgetBars();
    restoreSeries(saved);
    const r = await liveBars("SOL", "1m", FROM, Date.now(), 1200, read);
    expect(asked.at(-1)).toEqual({ from: T0, to: Date.now() });
    expect(r!.candles.find((k) => k.t === T0 + 5 * MIN)!.h).toBe(9);
  });

  it("are not put back by a read that was answered before the stream's last word", async () => {
    await current();
    await later(10_000);
    during = () => made[0].bar(T0, 7);
    // The settler's read, on its way as the bar moves.
    await later(10_000);
    await liveBars("SOL", "1m", FROM, Date.now(), 1200, read);
    expect(asked).toHaveLength(1);
    expect(last(await ask())).toMatchObject({ t: T0, c: 7 });
  });

  it("are asked for as before when the stream goes quiet or is not there", async () => {
    await current();
    await later(3 * MIN);
    await ask();
    await later(0);
    expect(asked).toHaveLength(1);
    stopHlSocket();
    await later(MIN);
    await ask();
    await later(0);
    expect(asked).toHaveLength(2);
  });

  it("are drawn at once when the stream breaks long after the last read", async () => {
    await current();
    for (let m = 1; m <= 20; m++) {
      await later(MIN);
      made[0].bar(T0 + m * MIN, 2);
    }
    made[0].close();
    let hold = () => {};
    const slow: BarRead = (...a) => new Promise<void>((r) => (hold = r)).then(() => read(...a));
    const r = await liveBars("SOL", "1m", FROM, Date.now(), 1200, slow, { staleOk: true, stream: SOL });
    expect(last(r).t).toBe(T0 + 20 * MIN);
    hold();
    await later(0);
  });

  it("stop being sent once nobody has asked for a while", async () => {
    await current();
    await later(16 * MIN);
    // Silent that long, the socket was replaced.
    made.at(-1)!.open();
    await liveBars("SOL5", "5m", T0 - 500 * MIN, Date.now(), 1200, read, { staleOk: true, stream: { type: "candle", coin: "SOL", interval: "5m" } });
    expect(made.at(-1)!.sent.filter((m) => m.method === "unsubscribe").map((m) => m.subscription)).toEqual([{ type: "candle", coin: "SOL", interval: "1m" }]);
  });
});
