import { afterEach, describe, expect, it, vi } from "vitest";
import { frameBatch, nextFrame } from "../client/src/lib/frame-batch";

/** A frame that comes only when the test says so. */
function frames() {
  let due: (() => void) | null = null;
  let asked = 0;
  return {
    schedule: (run: () => void) => {
      asked++;
      due = run;
      return () => {
        due = null;
      };
    },
    frame: () => due?.(),
    get asked() {
      return asked;
    },
    get waiting() {
      return due != null;
    },
  };
}

describe("frameBatch", () => {
  it("hands over every piece, in order, once per frame", () => {
    const f = frames();
    const got: string[][] = [];
    const b = frameBatch<string>((items) => got.push(items), f.schedule);
    b.add("a");
    b.add("b");
    b.add("c");
    expect(got).toEqual([]);
    expect(f.asked).toBe(1);
    f.frame();
    expect(got).toEqual([["a", "b", "c"]]);
    b.add("d");
    expect(f.asked).toBe(2);
    f.frame();
    expect(got).toEqual([["a", "b", "c"], ["d"]]);
  });

  it("a stream of any shape ends up as the text that was sent", () => {
    const sent = Array.from({ length: 308 }, (_, i) => `piece ${i} `);
    const f = frames();
    let text = "";
    const b = frameBatch<string>((items) => (text += items.join("")), f.schedule);
    // Frames fall between pieces at uneven places, and the stream ends between two frames.
    sent.forEach((piece, i) => {
      b.add(piece);
      if (i % 7 === 3 || i % 11 === 0) f.frame();
    });
    expect(text).not.toBe(sent.join(""));
    b.flush();
    expect(text).toBe(sent.join(""));
  });

  it("flush hands over what is waiting at once, and the frame it had asked for does nothing more", () => {
    const f = frames();
    const got: number[][] = [];
    const b = frameBatch<number>((items) => got.push(items), f.schedule);
    b.add(1);
    b.add(2);
    b.flush();
    expect(got).toEqual([[1, 2]]);
    expect(f.waiting).toBe(false);
    f.frame();
    b.flush();
    expect(got).toEqual([[1, 2]]);
  });

  it("cancel drops what is waiting, and what comes after is still handed over", () => {
    const f = frames();
    const got: number[][] = [];
    const b = frameBatch<number>((items) => got.push(items), f.schedule);
    b.add(1);
    b.cancel();
    expect(f.waiting).toBe(false);
    f.frame();
    expect(got).toEqual([]);
    b.add(2);
    f.frame();
    expect(got).toEqual([[2]]);
  });

  it("a piece added while pieces are being handed over waits for the next frame", () => {
    const f = frames();
    const got: number[][] = [];
    const b = frameBatch<number>((items) => {
      got.push(items);
      if (items[0] === 1) b.add(2);
    }, f.schedule);
    b.add(1);
    f.frame();
    expect(got).toEqual([[1]]);
    f.frame();
    expect(got).toEqual([[1], [2]]);
  });
});

describe("nextFrame", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** A browser's animation frames, fired by hand; a tab in the background never fires them. */
  function browser() {
    const due = new Map<number, () => void>();
    let id = 0;
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => (due.set(++id, fn), id));
    vi.stubGlobal("cancelAnimationFrame", (n: number) => void due.delete(n));
    return { frame: () => [...due.values()].forEach((fn) => fn()), due };
  }

  it("runs once at the animation frame, and the timer behind it is called off", () => {
    vi.useFakeTimers();
    const tab = browser();
    const run = vi.fn();
    nextFrame(run);
    tab.frame();
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("in a tab that gets no animation frames, runs from the timer", () => {
    vi.useFakeTimers();
    const tab = browser();
    const run = vi.fn();
    nextFrame(run);
    vi.advanceTimersByTime(249);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(tab.due.size).toBe(0);
  });

  it("called off, runs neither way", () => {
    vi.useFakeTimers();
    const tab = browser();
    const run = vi.fn();
    nextFrame(run)();
    tab.frame();
    vi.advanceTimersByTime(1000);
    expect(run).not.toHaveBeenCalled();
  });

  it("a whole answer arrives in a background tab", () => {
    vi.useFakeTimers();
    browser();
    let text = "";
    const b = frameBatch<string>((items) => (text += items.join("")));
    for (let i = 0; i < 50; i++) {
      b.add(`${i} `);
      vi.advanceTimersByTime(20);
    }
    vi.advanceTimersByTime(250);
    expect(text).toBe(Array.from({ length: 50 }, (_, i) => `${i} `).join(""));
  });
});
