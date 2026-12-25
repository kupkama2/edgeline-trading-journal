import { beforeEach, describe, expect, it, vi } from "vitest";

const sent: unknown[] = [];
const told: string[] = [];
let answer: any = { status: "ok", response: { type: "order", data: { statuses: ["waitingForTrigger"] } } };

vi.mock("../server/hl-trade", () => ({
  hlMarket: async (coin: string) => ({ coin, asset: 3, szDecimals: 3 }),
  hlExchange: async (_key: string, action: unknown) => {
    sent.push(action);
    if (answer instanceof Error) throw answer;
    return answer.response;
  },
}));
vi.mock("../server/telegram", () => ({ tellOwner: async (_u: number, text: string) => (told.push(text), true) }));
vi.mock("../server/secrets", () => ({ open: (x: string) => (x === "sealed" ? "0xkey" : null) }));

const { guardStops, resetStopGuard, STOP_GRACE_MS } = await import("../server/stop-guard");

const logs: any[] = [];
const s = { logTerminal: async (row: any) => logs.push(row) } as any;
const acct = { name: "Main", hlAgentKey: "sealed" } as any;
const pos = (over: Partial<Parameters<typeof guardStops>[3][number]> = {}) => ({ coin: "ETH", long: true, size: 2, hasStop: false, stop: 3000, tradeId: 7, ...over });

beforeEach(() => {
  resetStopGuard();
  sent.length = 0;
  told.length = 0;
  logs.length = 0;
  answer = { response: { type: "order", data: { statuses: ["waitingForTrigger"] } } };
});

describe("stop guard", () => {
  it("waits out the grace, then places the journal's stop for the whole position and says so", async () => {
    await guardStops(s, acct, 1, [pos()], { ETH: 3100 }, 0);
    expect(sent).toHaveLength(0);
    await guardStops(s, acct, 1, [pos()], { ETH: 3100 }, STOP_GRACE_MS);
    expect(sent).toHaveLength(1);
    const a: any = sent[0];
    expect(a.grouping).toBe("positionTpsl");
    expect(a.orders[0]).toMatchObject({ a: 3, b: false, r: true, s: "2" });
    expect(a.orders[0].t.trigger).toMatchObject({ tpsl: "sl", triggerPx: "3000" });
    expect(told[0]).toMatch(/ETH long had no stop.*Stop placed at 3,000/);
    expect(logs[0]).toMatchObject({ action: "stop-guard", tradeId: 7, ok: true });
  });

  it("places one for a position whose stop closes only a part of it, and says that is what it was", async () => {
    await guardStops(s, acct, 1, [pos({ partStop: true })], { ETH: 3100 }, 0);
    await guardStops(s, acct, 1, [pos({ partStop: true })], { ETH: 3100 }, STOP_GRACE_MS);
    expect(sent).toHaveLength(1);
    expect(told[0]).toMatch(/ETH long had a stop on only part of it.*Stop placed at 3,000/);
  });

  it("does nothing while a stop rests", async () => {
    await guardStops(s, acct, 1, [pos({ hasStop: true })], { ETH: 3100 }, 0);
    await guardStops(s, acct, 1, [pos({ hasStop: true })], { ETH: 3100 }, STOP_GRACE_MS * 10);
    expect(sent).toHaveLength(0);
    expect(told).toHaveLength(0);
  });

  it("does not place a stop price has already gone through, and alerts", async () => {
    await guardStops(s, acct, 1, [pos({ long: false, stop: 3000 })], { ETH: 3100 }, 0);
    await guardStops(s, acct, 1, [pos({ long: false, stop: 3000 })], { ETH: 3100 }, STOP_GRACE_MS);
    expect(sent).toHaveLength(0);
    expect(told[0]).toMatch(/ETH short has NO STOP.*already through the stop 3,000/);
  });

  it("places nothing when the venue gave no price, since the stop could already be through it", async () => {
    await guardStops(s, acct, 1, [pos()], {}, 0);
    await guardStops(s, acct, 1, [pos()], {}, STOP_GRACE_MS);
    expect(sent).toHaveLength(0);
    expect(told[0]).toMatch(/ETH long has NO STOP.*no price to check the stop against/);
  });

  it("alerts once when no stop is known or no key is saved, and says when one is back", async () => {
    const p = pos({ stop: null });
    await guardStops(s, acct, 1, [p], {}, 0);
    await guardStops(s, acct, 1, [p], {}, STOP_GRACE_MS);
    await guardStops(s, acct, 1, [p], {}, STOP_GRACE_MS + 10 * 60_000);
    expect(told.filter((x) => /NO STOP.*no stop known/.test(x))).toHaveLength(1);
    await guardStops(s, acct, 1, [pos({ hasStop: true })], {}, STOP_GRACE_MS + 11 * 60_000);
    expect(told.at(-1)).toMatch(/stop back on/);

    resetStopGuard();
    told.length = 0;
    await guardStops(s, { name: "Main" } as any, 1, [pos()], { ETH: 3100 }, 0);
    await guardStops(s, { name: "Main" } as any, 1, [pos()], { ETH: 3100 }, STOP_GRACE_MS);
    expect(sent).toHaveLength(0);
    expect(told[0]).toMatch(/no API key saved/);
  });

  it("tells a refusal, and tries again only after a while", async () => {
    answer = { response: { type: "order", data: { statuses: [{ error: "Insufficient margin" }] } } };
    await guardStops(s, acct, 1, [pos()], { ETH: 3100 }, 0);
    await guardStops(s, acct, 1, [pos()], { ETH: 3100 }, STOP_GRACE_MS);
    expect(told[0]).toMatch(/NO STOP.*placing it failed: refused/);
    await guardStops(s, acct, 1, [pos()], { ETH: 3100 }, STOP_GRACE_MS + 60_000);
    expect(sent).toHaveLength(1);
    await guardStops(s, acct, 1, [pos()], { ETH: 3100 }, STOP_GRACE_MS + 6 * 60_000);
    expect(sent).toHaveLength(2);
  });

  it("forgets a position once it is closed: a new one gets its own grace", async () => {
    await guardStops(s, acct, 1, [pos()], { ETH: 3100 }, 0);
    await guardStops(s, acct, 1, [], { ETH: 3100 }, 10_000);
    await guardStops(s, acct, 1, [pos()], { ETH: 3100 }, STOP_GRACE_MS);
    expect(sent).toHaveLength(0);
  });
});

describe("a set keeps one stop and one target", () => {
  const ord = (oid: number, px: number, over: Record<string, unknown> = {}) =>
    ({ coin: "ETH", oid, side: "A", limitPx: px, sz: 1, isTrigger: true, triggerPx: px, orderType: "Stop Market", reduceOnly: true, isPositionTpsl: false, timestamp: oid, ...over }) as any;

  it("plans nothing for one order, the tightest stop or nearest target otherwise, and keeps a whole-position one", async () => {
    const { oneExitFor } = await import("../shared/hyperliquid");
    expect(oneExitFor([ord(1, 3000)], true, "sl")).toBeNull();
    expect(oneExitFor([ord(1, 3000), ord(2, 2950)], true, "sl")).toEqual({ px: 3000, keep: null, cancel: [1, 2] });
    expect(oneExitFor([ord(1, 3000), ord(2, 3050)], false, "sl")).toEqual({ px: 3000, keep: null, cancel: [1, 2] });
    expect(oneExitFor([ord(1, 3500), ord(2, 3400)], true, "tp")).toEqual({ px: 3400, keep: null, cancel: [1, 2] });
    // Moved by hand to 3050 as a whole-position stop; a later fill brought one at the old 3000.
    expect(oneExitFor([ord(1, 3050, { isPositionTpsl: true, sz: 0 }), ord(2, 3000)], true, "sl")).toEqual({ px: 3050, keep: 1, cancel: [2] });
  });

  it("puts one whole-position stop on first, then takes the fills' own off, without telling anyone", async () => {
    await guardStops(s, acct, 1, [pos({ hasStop: true, inSet: true, stops: [ord(11, 3000), ord(12, 3000)], targets: [] })], { ETH: 3100 }, 0);
    expect(sent).toHaveLength(2);
    expect((sent[0] as any).grouping).toBe("positionTpsl");
    expect((sent[0] as any).orders[0].t.trigger).toMatchObject({ tpsl: "sl", triggerPx: "3000" });
    expect(sent[1]).toEqual({ type: "cancel", cancels: [{ a: 3, o: 11 }, { a: 3, o: 12 }] });
    expect(told).toHaveLength(0);
  });

  it("cancels nothing when the whole-position stop was refused", async () => {
    answer = { response: { type: "order", data: { statuses: [{ error: "nope" }] } } };
    await guardStops(s, acct, 1, [pos({ hasStop: true, inSet: true, stops: [ord(11, 3000), ord(12, 3000)] })], { ETH: 3100 }, 0);
    expect(sent).toHaveLength(1);
  });

  it("merges the targets the same way, and leaves trades that are not a set alone", async () => {
    const tp = (oid: number) => ord(oid, 3500, { orderType: "Take Profit Market" });
    await guardStops(s, acct, 1, [pos({ hasStop: true, inSet: true, stops: [ord(11, 3000)], targets: [tp(21), tp(22)] })], { ETH: 3100 }, 0);
    expect((sent[0] as any).orders[0].t.trigger).toMatchObject({ tpsl: "tp", triggerPx: "3500" });
    expect(sent[1]).toEqual({ type: "cancel", cancels: [{ a: 3, o: 21 }, { a: 3, o: 22 }] });
    sent.length = 0;
    await guardStops(s, acct, 1, [pos({ hasStop: true, stops: [ord(11, 3000), ord(12, 3000)] })], { ETH: 3100 }, 0);
    expect(sent).toHaveLength(0);
  });
});
