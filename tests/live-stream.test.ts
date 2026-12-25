import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepStream } from "../client/src/lib/live-stream";
import { barsMissing } from "../client/src/lib/terminal";

/** A browser's WebSocket whose other end the test plays. */
class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen?: () => void;
  onmessage?: (ev: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  /** What the venue says to a question; null: the line is dead. */
  answer: string | null = '{"channel":"pong"}';
  constructor(public url: string) {
    Socket.all.push(this);
  }
  connect() {
    this.readyState = 1;
    this.onopen?.();
  }
  send(text: string) {
    this.sent.push(text);
    if (this.answer && text === ASK) setTimeout(() => this.onmessage?.({ data: this.answer! }), 50);
  }
  // As a browser does: one never connected reports an error too, and both come later.
  close() {
    const was = this.readyState;
    if (was >= 2) return;
    this.readyState = 2;
    setTimeout(() => {
      this.readyState = 3;
      if (was === 0) this.onerror?.();
      this.onclose?.();
    }, 10);
  }
}
const ASK = "are you there";
let live: boolean[] = [];
let heard: string[] = [];
let stop = () => {};
const start = () => (stop = keepStream({ url: "ws://venue", hello: "candles", ask: ASK, onText: (t) => heard.push(t), onLive: (on) => live.push(on) }));

describe("a stream kept open", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", Socket);
    Socket.all = [];
    live = [];
    heard = [];
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("replaces a connection that went silent without closing, within twenty seconds", () => {
    start();
    Socket.all[0].connect();
    Socket.all[0].onmessage!({ data: "a" });
    Socket.all[0].answer = null;
    vi.advanceTimersByTime(20_000);
    expect(Socket.all).toHaveLength(2);
    expect(live).toEqual([true, false]);
    Socket.all[1].connect();
    expect(Socket.all[1].sent).toEqual(["candles"]);
    expect(live).toEqual([true, false, true]);
    // What the old one still had to say is not heard.
    Socket.all[0].onmessage!({ data: "late" });
    expect(heard).toEqual(["a"]);
  });

  it("leaves a quiet market's connection alone, for as long as it answers", () => {
    start();
    Socket.all[0].connect();
    vi.advanceTimersByTime(3_600_000);
    expect(Socket.all).toHaveLength(1);
    expect(live).toEqual([true]);
    // Asked every so often, not every look.
    expect(Socket.all[0].sent.length).toBeLessThan(420);
  });

  it("asks before it replaces, however long it did not look (a tab in the background, a laptop asleep)", () => {
    start();
    Socket.all[0].connect();
    vi.setSystemTime(Date.now() + 1);
    // No look for ten minutes, then one.
    const later = performance.now() + 600_000;
    const now = vi.spyOn(performance, "now").mockImplementation(() => later);
    vi.advanceTimersByTime(3_000);
    expect(Socket.all[0].sent.at(-1)).toBe(ASK);
    expect(Socket.all).toHaveLength(1);
    now.mockRestore();
  });

  it("does not ask a stream that keeps talking", () => {
    start();
    Socket.all[0].connect();
    for (let i = 0; i < 60; i++) {
      Socket.all[0].onmessage!({ data: "bar" });
      vi.advanceTimersByTime(1_000);
    }
    expect(Socket.all[0].sent).toEqual(["candles"]);
  });

  it("opens again five seconds after a close, and not at all once let go", () => {
    start();
    Socket.all[0].connect();
    Socket.all[0].close();
    vi.advanceTimersByTime(5_100);
    expect(Socket.all).toHaveLength(2);
    stop();
    vi.advanceTimersByTime(120_000);
    expect(Socket.all).toHaveLength(2);
    expect(live).toEqual([true, false]);
  });

  it("starts again one that never connects, without the old one closing the new", () => {
    start();
    vi.advanceTimersByTime(21_100);
    expect(Socket.all).toHaveLength(2);
    Socket.all[1].connect();
    vi.advanceTimersByTime(1_000);
    expect(Socket.all[1].readyState).toBe(1);
    expect(live.at(-1)).toBe(true);
  });
});

describe("bars missing between the history and the live ones", () => {
  const bar = (t: number) => ({ t, o: 1, h: 1, l: 1, c: 1 });
  const live = (...ts: number[]) => new Map(ts.map((t) => [t, bar(t)]));
  it("says where they are", () => {
    expect(barsMissing([bar(1), bar(2)], live(6, 7), 1)).toBe("2|6");
    // The first live bar after the history counts, whatever came later.
    expect(barsMissing([bar(1), bar(2)], live(3, 7), 1)).toBeNull();
    expect(barsMissing([bar(1), bar(2)], live(2, 3), 1)).toBeNull();
    expect(barsMissing([bar(1), bar(2)], live(1), 1)).toBeNull();
    expect(barsMissing([], live(6), 1)).toBeNull();
  });
  it("keeps the same name while a quiet market's gap stays, so it is read for once", () => {
    expect(barsMissing([bar(2)], live(6), 1)).toBe(barsMissing([bar(1), bar(2)], live(6, 7, 8), 1));
  });
});
