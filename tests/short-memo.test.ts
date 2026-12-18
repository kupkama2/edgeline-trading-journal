import { describe, expect, it } from "vitest";
import { shortMemo } from "../server/short-memo";

/** A read that answers when told to, so a test can hold it open. */
function held<T>() {
  let release!: (v: T) => void;
  let fail!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    release = res;
    fail = rej;
  });
  return { promise, release, fail };
}

describe("an answer kept for a few seconds", () => {
  it("is read once inside its time and again after it", async () => {
    let t = 0;
    let reads = 0;
    const m = shortMemo<number>({ ttlMs: 3_000, max: 10, now: () => t });
    const read = async () => ++reads;
    expect(await m.get("a", read)).toBe(1);
    t = 2_999;
    expect(await m.get("a", read)).toBe(1);
    t = 3_000;
    expect(await m.get("a", read)).toBe(2);
    expect(reads).toBe(2);
  });

  it("keeps one answer longer than the rest when asked to", async () => {
    let t = 0;
    let reads = 0;
    const m = shortMemo<number>({ ttlMs: 1_000, max: 10, now: () => t });
    await m.get("slow", async () => ++reads, 60_000);
    t = 59_999;
    expect(await m.get("slow", async () => ++reads, 60_000)).toBe(1);
  });

  it("shares one read between callers who ask at once, and keeps the keys apart", async () => {
    const m = shortMemo<string>({ ttlMs: 3_000, max: 10 });
    const h = held<string>();
    let reads = 0;
    const read = () => {
      reads++;
      return h.promise;
    };
    const a = m.get("acct", read);
    const b = m.get("acct", read);
    const other = m.get("other", async () => "theirs");
    h.release("book");
    expect(await Promise.all([a, b, other])).toEqual(["book", "book", "theirs"]);
    expect(reads).toBe(1);
  });

  it("reads again after forget, and does not keep a read that was under way when it was forgotten", async () => {
    const m = shortMemo<string>({ ttlMs: 60_000, max: 10 });
    expect(await m.get("acct", async () => "before")).toBe("before");
    m.forget("acct");
    expect(await m.get("acct", async () => "after")).toBe("after");

    // A read starts, an order goes out, the read lands: whoever waited gets it, nobody later does.
    m.forget("acct");
    const stale = held<string>();
    const waiting = m.get("acct", () => stale.promise);
    m.forget("acct");
    const fresh = m.get("acct", async () => "fresh");
    stale.release("stale");
    expect(await waiting).toBe("stale");
    expect(await fresh).toBe("fresh");
    expect(await m.get("acct", async () => "never read")).toBe("fresh");
  });

  it("does not keep a failure", async () => {
    const m = shortMemo<string>({ ttlMs: 60_000, max: 10 });
    await expect(m.get("acct", async () => Promise.reject(new Error("venue down")))).rejects.toThrow("venue down");
    await expect(m.get("acct", () => { throw new Error("thrown at once"); })).rejects.toThrow("thrown at once");
    expect(await m.get("acct", async () => "back")).toBe("back");
  });

  it("holds no more than its bound, the oldest answer let go first", async () => {
    const m = shortMemo<number>({ ttlMs: 60_000, max: 3 });
    for (let i = 0; i < 5; i++) await m.get(`k${i}`, async () => i);
    expect(m.size()).toBe(3);
    let reads = 0;
    await m.get("k4", async () => ++reads);
    await m.get("k2", async () => ++reads);
    expect(reads).toBe(0);
    await m.get("k0", async () => ++reads);
    expect(reads).toBe(1);
  });
});
