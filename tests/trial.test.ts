import { describe, expect, it } from "vitest";
import { ImportQueue, WindowCap, shortWallet, trialAddress } from "../shared/trial";

/* Made-up addresses: no real wallet appears here. */
const A = "0x" + "ab".repeat(20);
const B = "0x" + "cd".repeat(20);

describe("the address field", () => {
  it("takes 0x and forty hex characters, spaces forgiven, in lower case", () => {
    expect(trialAddress(`  ${A.toUpperCase().replace("0X", "0x")} `)).toBe(A);
    expect(trialAddress(A)).toBe(A);
  });

  it("refuses anything else", () => {
    for (const bad of ["", "0x123", A + "0", A.slice(2), "0x" + "zz".repeat(20), null, 42, { address: A }]) expect(trialAddress(bad)).toBeNull();
  });

  it("shortens for display", () => {
    expect(shortWallet(A)).toBe("0xabab…abab");
  });
});

describe("imports per visitor IP", () => {
  it("allows a few a day, then says when to come back", () => {
    const cap = new WindowCap(2, 1000);
    expect(cap.allows("ip", 0)).toBe(true);
    cap.take("ip", 0);
    cap.take("ip", 100);
    expect(cap.allows("ip", 200)).toBe(false);
    expect(cap.allows("other", 200)).toBe(true);
    expect(cap.freeAt("ip", 200)).toBe(1000);
    expect(cap.allows("ip", 1000)).toBe(true);
  });
});

describe("the import line", () => {
  const gate = () => {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    return { p, open };
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("runs one at a time and says how many are ahead", async () => {
    const q = new ImportQueue<number>(1, 10);
    const g1 = gate();
    const g2 = gate();
    q.add(A, async () => (await g1.p, 1));
    q.add(B, async () => (await g2.p, 2));
    await settle();
    expect(q.view(A)?.state).toBe("running");
    expect(q.view(B)).toMatchObject({ state: "queued", ahead: 1 });
    g1.open();
    await settle();
    await settle();
    expect(q.view(A)).toMatchObject({ state: "done", result: 1 });
    expect(q.view(B)?.state).toBe("running");
    g2.open();
    await settle();
    await settle();
    expect(q.view(B)).toMatchObject({ state: "done", result: 2 });
  });

  it("does not queue the same wallet twice", async () => {
    const q = new ImportQueue<number>(1, 10);
    let runs = 0;
    const g = gate();
    q.add(A, async () => (runs++, await g.p, 1));
    expect(q.add(A, async () => (runs++, 1))).toBe(true);
    expect(q.size).toEqual({ running: 1, waiting: 0 });
    g.open();
    await settle();
    await settle();
    expect(runs).toBe(1);
  });

  it("refuses when the line is full, and reports a failure", async () => {
    const q = new ImportQueue<number>(1, 1);
    const g = gate();
    q.add("one", async () => (await g.p, 1));
    expect(q.add("two", async () => { throw new Error("venue said no"); })).toBe(true);
    expect(q.add("three", async () => 3)).toBe(false);
    g.open();
    await settle();
    await settle();
    await settle();
    expect(q.view("two")).toMatchObject({ state: "failed", error: "venue said no" });
    expect(q.view("three")).toBeNull();
  });
});
