import { describe, expect, it } from "vitest";
import { hlCancelAction, hlExitOrder, hlOrderAction, hlPlanOrders, hlPrice, hlSize, hlStatusWord, hlWire, sizeHlPlan } from "../shared/hl-orders";
import { hlAddressOf, signHlAction } from "../server/hl-sign";

// The venue's own SDK tests (hyperliquid-python-sdk, tests/signing_test.py): this key is theirs and holds nothing.
const KEY = "0x0123456789012345678901234567890123456789012345678901234567890123";
const big = (h: string) => BigInt(h);

describe("signing a Hyperliquid action", () => {
  it("matches the SDK on a plain action, mainnet and testnet", async () => {
    const action = { type: "dummy", num: 100000000000 };
    const main = await signHlAction(KEY, action, 0, true);
    expect(big(main.r)).toBe(big("0x53749d5b30552aeb2fca34b530185976545bb22d0b3ce6f62e31be961a59298"));
    expect(big(main.s)).toBe(big("0x755c40ba9bf05223521753995abb2f73ab3229be8ec921f350cb447e384d8ed8"));
    expect(main.v).toBe(27);
    const test = await signHlAction(KEY, action, 0, false);
    expect(big(test.r)).toBe(big("0x542af61ef1f429707e3c76c5293c80d01f74ef853e34b76efffcb57e574f9510"));
    expect(test.v).toBe(28);
  });

  it("matches the SDK on a limit order", async () => {
    const action = hlOrderAction([{ a: 1, b: true, p: hlWire(100), s: hlWire(100), r: false, t: { limit: { tif: "Gtc" } } }], "na");
    const main = await signHlAction(KEY, action, 0, true);
    expect(big(main.r)).toBe(big("0xd65369825a9df5d80099e513cce430311d7d26ddf477f5b3a33d2806b100d78e"));
    expect(big(main.s)).toBe(big("0x2b54116ff64054968aa237c20ca9ff68000f977c93289157748a3162b6ea940e"));
    expect(main.v).toBe(28);
  });

  it("matches the SDK on a stop (trigger) order", async () => {
    const action = hlOrderAction([{ a: 1, b: true, p: "100", s: "100", r: false, t: { trigger: { isMarket: true, triggerPx: "103", tpsl: "sl" } } }], "na");
    const main = await signHlAction(KEY, action, 0, true);
    expect(big(main.r)).toBe(big("0x98343f2b5ae8e26bb2587daad3863bc70d8792b09af1841b6fdd530a2065a3f9"));
    expect(big(main.s)).toBe(big("0x6b5bb6bb0633b710aa22b721dd9dee6d083646a5f8e581a20b545be6c1feb405"));
    expect(main.v).toBe(27);
  });

  it("matches the SDK with a vault address", async () => {
    const main = await signHlAction(KEY, { type: "dummy", num: 100000000000 }, 0, true, "0x1719884eb866cb12b2287399b15f7db5e7d775ea");
    expect(big(main.r)).toBe(big("0x3c548db75e479f8012acf3000ca3a6b05606bc2ec0c29c50c515066a326239"));
    expect(main.v).toBe(28);
  });

  // Made with the SDK's own sign_l1_action, vault and expires_after given.
  it("matches the SDK for a sub-account's named order that is good until a time", async () => {
    const action = hlOrderAction([{ a: 1, b: true, p: "100", s: "100", r: false, t: { limit: { tif: "Gtc" } }, c: "0x00000000000000000000000000000001" }], "na");
    const sub = await signHlAction(KEY, action, 1700000000000, true, "0x1719884eb866cb12b2287399b15f7db5e7d775ea", 1700000030000);
    expect(big(sub.r)).toBe(big("0x8ebf7f2309bed31872b3fc0145297c2a79ea968f6d37af4d42d3b44daa1be449"));
    expect(big(sub.s)).toBe(big("0x8f30adeda74886378652abdef902a61e80030e94be82f54924dc65cb500e20a"));
    expect(sub.v).toBe(27);
    const own = await signHlAction(KEY, action, 1700000000000, true, null, 1700000030000);
    expect(big(own.r)).toBe(big("0x8095aa9d3a1ba7db9f2ce651e3b5e86b2fa2fd53e7e866bb14400420706921fb"));
    expect(big(own.s)).toBe(big("0x2fe9ad873d948e63aeca4337d4b7252cdcf40821143ccc3c5d1e2913169fd9ef"));
  });

  it("names the address a key signs as", () => {
    expect(hlAddressOf(KEY)).toMatch(/^0x[0-9a-fA-F]{40}$/);
  });
});

describe("Hyperliquid prices and sizes", () => {
  it("writes numbers as the venue's wire strings", () => {
    expect(hlWire(100)).toBe("100");
    expect(hlWire(0.5)).toBe("0.5");
    expect(hlWire(46621.0)).toBe("46621");
    expect(hlWire(0.00001231)).toBe("0.00001231");
    expect(() => hlWire(0.123456789012)).toThrow();
  });

  it("rounds a price to five figures and the market's decimals", () => {
    expect(hlPrice(46621.37, 5)).toBe(46621); // BTC: whole dollars
    expect(hlPrice(123456.7, 5)).toBe(123457); // more than five figures: still a whole number
    expect(hlPrice(3780.456, 2)).toBe(3780.5);
    expect(hlPrice(27.83456, 2)).toBe(27.835);
    expect(hlPrice(0.0123456, 0)).toBe(0.012346);
    expect(hlPrice(1.234567, 4)).toBe(1.23); // 6 − 4 = two decimals at most
  });

  it("cuts a size down to the step, never up", () => {
    expect(hlSize(0.123456, 5)).toBe(0.12345);
    expect(hlSize(12.99, 0)).toBe(12);
    expect(hlSize(0.3, 1)).toBe(0.3);
  });
});

describe("a plan as Hyperliquid orders", () => {
  const plan = { asset: 0, szDecimals: 5, long: true, entry: 46621.2, stop: 46421.4, target: 47070.3, risk: 200 };

  it("sizes from the risk and keeps the loss under it", () => {
    const s = sizeHlPlan(plan);
    expect(s).toMatchObject({ entry: 46621, stop: 46421, target: 47070, size: 1, problems: [] });
    expect(s.loss).toBeLessThanOrEqual(200);
    const small = sizeHlPlan({ ...plan, risk: 70 });
    expect(small.size).toBe(0.35);
    expect(small.loss).toBeCloseTo(70, 6);
  });

  it("writes entry, target and stop in the venue's order, exits reduce-only on the other side", () => {
    const s = sizeHlPlan(plan);
    const wires = hlPlanOrders(plan.asset, true, s, plan.szDecimals);
    expect(wires.map((w) => [w.b, w.p, w.s, w.r, "trigger" in w.t ? w.t.trigger.tpsl : "limit"])).toEqual([
      [true, "46621", "1", false, "limit"],
      [false, "42363", "1", true, "tp"],
      [false, "41779", "1", true, "sl"],
    ]);
    expect(Object.keys(wires[0])).toEqual(["a", "b", "p", "s", "r", "t"]);
    expect(hlPlanOrders(0, true, { ...s, target: null }, 5)).toHaveLength(2);
  });

  it("lets a stop or target fill up to 10% past its trigger, at a price the venue takes", () => {
    const said = (long: boolean, px: number, tpsl: "tp" | "sl", dec: number) => {
      const w = hlExitOrder(0, long, px, 2, tpsl, dec);
      return ["trigger" in w.t && w.t.trigger.triggerPx, w.p];
    };
    // A short's exits buy, so the worst price is above; a long's sell, below.
    expect(said(false, 798.32, "sl", 2)).toEqual(["798.32", "878.15"]);
    expect(said(false, 716.12, "tp", 2)).toEqual(["716.12", "787.73"]);
    expect(said(true, 48058, "sl", 5)).toEqual(["48058", "43252"]);
    // No more decimals than the market allows, and never rounded back to the trigger.
    expect(said(true, 1, "sl", 0)).toEqual(["1", "0.9"]);
    expect(said(false, 0.000012, "sl", 0)).toEqual(["0.000012", "0.000013"]);
    expect(said(false, 99999, "sl", 5)).toEqual(["99999", "109999"]);
  });

  it("says why a plan cannot be sent", () => {
    expect(sizeHlPlan({ ...plan, stop: 46900 }).problems[0]).toMatch(/wrong side/);
    expect(sizeHlPlan({ ...plan, target: 46000 }).problems[0]).toMatch(/target/);
    expect(sizeHlPlan({ ...plan, risk: 0 }).problems).toContain("risk is needed");
    expect(sizeHlPlan({ ...plan, risk: 0.001 }).problems[0]).toMatch(/too small/);
    expect(sizeHlPlan({ ...plan, long: false, stop: 46900, target: 46000 }).problems).toEqual([]);
  });

  it("writes a cancel and reads the venue's answers", () => {
    expect(hlCancelAction([{ asset: 3, oid: 77 }])).toEqual({ type: "cancel", cancels: [{ a: 3, o: 77 }] });
    expect(hlStatusWord({ resting: { oid: 5 } })).toEqual({ ok: true, text: "resting", oid: 5 });
    expect(hlStatusWord("waitingForTrigger").ok).toBe(true);
    expect(hlStatusWord({ error: "Insufficient margin" })).toEqual({ ok: false, text: "Insufficient margin", oid: null });
  });
});
