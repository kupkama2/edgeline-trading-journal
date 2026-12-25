import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepEventLine } from "../client/src/lib/event-line";

/**
 * The page's line to /api/events (client/src/lib/event-line.ts): opened again after a deploy answered it with a
 * 502, left closed when the server means no.
 */
class FakeSource extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 2;
  static made: FakeSource[] = [];
  readyState = 0;
  constructor(readonly url: string) {
    super();
    FakeSource.made.push(this);
  }
  close() {
    this.readyState = 2;
  }
  hello() {
    this.readyState = 1;
    this.dispatchEvent(new Event("hello"));
  }
  /** The browser's own retry (0), or its giving up (2). */
  fail(state: 0 | 2) {
    this.readyState = state;
    this.dispatchEvent(new Event("error"));
  }
}
const last = () => FakeSource.made[FakeSource.made.length - 1];
let answers: (number | "down")[];
let asked: number[];

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  FakeSource.made = [];
  answers = [];
  asked = [];
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    expect(init.method).toBe("HEAD");
    asked.push(Date.now());
    const a = answers.shift() ?? 502;
    if (a === "down") throw new TypeError("fetch failed");
    return { status: a };
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the line to the server's events", () => {
  it("comes back after a deploy's 502, listens on the new connection, and reads what was missed once", async () => {
    const listen = vi.fn();
    const missed = vi.fn();
    const stop = keepEventLine(listen, missed);
    last().hello();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(missed).not.toHaveBeenCalled();
    answers = [502, "down", 200];
    last().fail(2);
    await vi.advanceTimersByTimeAsync(5_000 + 10_000 + 20_000);
    expect(asked).toHaveLength(3);
    expect(FakeSource.made).toHaveLength(2);
    expect(listen).toHaveBeenLastCalledWith(last());
    last().hello();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(missed).toHaveBeenCalledTimes(1);
    stop();
  });

  it("leaves the browser's own retry alone, and still reads what was missed", async () => {
    const missed = vi.fn();
    const stop = keepEventLine(() => {}, missed);
    last().hello();
    last().fail(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(0);
    expect(FakeSource.made).toHaveLength(1);
    last().hello();
    await vi.advanceTimersByTimeAsync(3_000);
    expect(missed).toHaveBeenCalledTimes(1);
    stop();
  });

  it.each([204, 401, 403])("asks once and never again when the answer is %i", async (status) => {
    const stop = keepEventLine(() => {}, () => {});
    answers = [status];
    last().fail(2);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(asked).toHaveLength(1);
    expect(FakeSource.made).toHaveLength(1);
    stop();
  });

  it("asks a server that stays down ever less often, and tabs do not ask together", async () => {
    const stop = keepEventLine(() => {}, () => {});
    last().fail(2);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(asked.length).toBeLessThanOrEqual(64);
    expect(asked[asked.length - 1] - asked[asked.length - 2]).toBe(60_000);
    stop();
    const first = async (random: number) => {
      vi.mocked(Math.random).mockReturnValue(random);
      asked = [];
      const at = Date.now();
      const end = keepEventLine(() => {}, () => {});
      last().fail(2);
      await vi.advanceTimersByTimeAsync(8_000);
      end();
      return asked[0] - at;
    };
    expect([await first(0), await first(0.99)]).toEqual([2_500, 7_450]);
  });

  it("does nothing more once the page has let go of it", async () => {
    const missed = vi.fn();
    const stop = keepEventLine(() => {}, missed);
    answers = [200, 200];
    last().fail(2);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked).toHaveLength(0);
    expect(FakeSource.made).toHaveLength(1);
    expect(missed).not.toHaveBeenCalled();
  });
});
