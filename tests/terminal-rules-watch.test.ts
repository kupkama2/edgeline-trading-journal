import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";

/**
 * Terminal rules against a stub Hyperliquid and a real database: a waiting order pulled when price gets to the
 * level first, a Fib that follows the high with an alert on it, and an order pegged to the Fib's level re-priced
 * on the venue as the Fib moves, until the venue refuses a re-price and the order stays where it was.
 *
 * The venue is a toy with a book: it hands out order ids, keeps the stop and target placed with an entry as its
 * children, answers batchModify in place, and serves one-minute bars from a tape the test writes.
 */
const DB = process.env.DATABASE_URL;
const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
const ACCOUNT = "HL rules test";
const WALLET = "0x00000000000000000000000000000000000a11ce";
const AGENT_KEY = "0x" + "11".repeat(32);
const M = 60_000;

interface Order {
  coin: string;
  oid: number;
  side: "B" | "A";
  limitPx: string;
  sz: string;
  isTrigger: boolean;
  triggerPx: string;
  orderType: string;
  reduceOnly: boolean;
  isPositionTpsl: boolean;
  timestamp: number;
  children: Order[];
}
const book: Order[] = [];
let nextOid = 1000;
let mid = 100_000;
let refuseModify = false;
/** Answers for the next entries sent, before they reach the book: null takes it as usual. */
const nextEntries: (null | (() => string))[] = [];
/** Run once when the bars are asked for: what he does while a pass is reading. */
let duringBars: (() => Promise<unknown>) | null = null;
/** Minute → that bar's high and low; any other minute is flat at the mid. */
const tape = new Map<number, { h: number; l: number }>();
/** How often the venue was asked for bars. */
let barReads = 0;
/** The venue refuses them. */
let failBars = false;
const exchanged: any[] = [];
/** The wallet's fills, as the venue keeps them: written by a test where an order filled. */
const fills: any[] = [];
const fillOf = (oid: number, px: number, side: "B" | "A") => ({ coin: "BTC", px: String(px), sz: "0.1", side, time: Date.now(), startPosition: "0", dir: side === "B" ? "Open Long" : "Open Short", closedPnl: "0", fee: "0", tid: oid * 10 + 1, oid, crossed: false });

const asOrder = (w: any, oid: number): Order => ({
  coin: "BTC",
  oid,
  side: w.b ? "B" : "A",
  limitPx: w.p,
  sz: w.s,
  isTrigger: "trigger" in w.t,
  triggerPx: "trigger" in w.t ? w.t.trigger.triggerPx : "0.0",
  orderType: "trigger" in w.t ? (w.t.trigger.tpsl === "sl" ? "Stop Market" : "Take Profit Market") : "Limit",
  reduceOnly: w.r,
  isPositionTpsl: false,
  timestamp: Date.now(),
  children: [],
});

function startVenue(): Promise<string> {
  const venue: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      const b = JSON.parse(body || "{}");
      const json = (x: unknown) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(x));
      };
      if (req.url === "/info") {
        if (b.type === "allMids") return json({ BTC: String(mid) });
        if (b.type === "meta") return json({ universe: [{ name: "BTC", szDecimals: 5, maxLeverage: 40 }] });
        if (b.type === "frontendOpenOrders") return json(book);
        if (b.type === "userFills" || b.type === "userFillsByTime") return json(fills);
        if (b.type === "candleSnapshot") {
          barReads++;
          if (failBars) return (res.statusCode = 500), res.end();
          const act = duringBars;
          duringBars = null;
          await act?.();
          const out: any[] = [];
          for (let t = Math.ceil(b.req.startTime / M) * M; t <= b.req.endTime; t += M) {
            const k = tape.get(t) ?? { h: mid, l: mid };
            out.push({ t, T: t + M - 1, s: "BTC", i: "1m", o: String(k.l), c: String(k.h), h: String(k.h), l: String(k.l), v: "1", n: 1 });
          }
          return json(out);
        }
        return json([]);
      }
      if (req.url === "/exchange") {
        const a = b.action;
        exchanged.push(a);
        if (a.type === "order") {
          const refuse = nextEntries.shift();
          if (refuse) return json({ status: "ok", response: { type: "order", data: { statuses: [{ error: refuse() }] } } });
          const [entry, ...exits] = a.orders;
          const o = asOrder(entry, nextOid++);
          o.children = exits.map((w: any) => asOrder(w, nextOid++));
          book.push(o);
          return json({ status: "ok", response: { type: "order", data: { statuses: [{ resting: { oid: o.oid } }, ...exits.map(() => "waitingForTrigger")] } } });
        }
        if (a.type === "cancel") {
          for (const c of a.cancels) book.splice(book.findIndex((o) => o.oid === c.o), 1);
          return json({ status: "ok", response: { type: "cancel", data: { statuses: a.cancels.map(() => "success") } } });
        }
        if (a.type === "batchModify") {
          if (refuseModify) return json({ status: "ok", response: { type: "order", data: { statuses: a.modifies.map(() => ({ error: "Order could not be modified." })) } } });
          const all = book.flatMap((o) => [o, ...o.children]);
          for (const m of a.modifies) {
            const o = all.find((x) => x.oid === m.oid)!;
            o.limitPx = m.order.p;
            o.sz = m.order.s;
            if ("trigger" in m.order.t) o.triggerPx = m.order.t.trigger.triggerPx;
          }
          return json({ status: "ok", response: { type: "order", data: { statuses: a.modifies.map((m: any) => ({ resting: { oid: m.oid } })) } } });
        }
        return json({ status: "err", response: `no ${a.type} here` });
      }
      res.statusCode = 404;
      res.end();
    });
  });
  return new Promise((r) => venue.listen(0, "127.0.0.1", () => r(`http://127.0.0.1:${(venue.address() as any).port}`)));
}

describe.skipIf(!DB)("terminal rules against a stub venue", () => {
  let userId = 0;
  let store: any;
  let rules: typeof import("../server/terminal-rules");
  /** A minute safely after every rule was armed, and the next ones, so the tape is read as new bars. */
  const start = Math.ceil(Date.now() / M) * M + 2 * M;

  beforeAll(async () => {
    process.env.HYPERLIQUID_BASE = await startVenue();
    process.env.SESSION_SECRET = `test-${stamp}-session-secret-long-enough`;
    const { initSchema, accounts, storageFor, setHlAgentKey } = await import("../server/storage");
    await initSchema();
    const acct = await accounts.create({ googleSub: `rules-${stamp}`, email: `rules-${stamp}@x.test` });
    userId = acct.id;
    store = storageFor(userId);
    const settings = await store.upsertAccountSettings({ name: ACCOUNT, feeMode: "percent", makerFee: 0.015, takerFee: 0.045, wallet: WALLET });
    const { seal } = await import("../server/secrets");
    await setHlAgentKey(settings.id, seal(AGENT_KEY));
    rules = await import("../server/terminal-rules");
  });

  /** The order rests on the stub book; its trade is written as the tracker would write it. */
  async function waitingTrade(entry: number, stop: number) {
    const { sendPlanFor } = await import("../server/terminal-hl");
    const { hlPendingKey } = await import("../shared/hyperliquid");
    const sent = await sendPlanFor(userId, { account: ACCOUNT, coin: "BTC", long: true, entry, stop, target: null, risk: 100 });
    const t = await store.createTrade({ symbol: "BTC", direction: "long", size: sent.size, sizeUnit: "base", pointValue: 1, entryPrice: sent.entry, initialStop: sent.stop, entryTime: new Date().toISOString(), status: "pending", account: ACCOUNT, externalId: hlPendingKey(ACCOUNT, sent.oid) } as any);
    return { t, oid: sent.oid };
  }
  const log = async () => (await store.listTerminalLog?.(200)) ?? [];

  it("pulls a waiting order when price gets to the level before it fills", async () => {
    const { t, oid } = await waitingTrade(95_000, 94_000);
    expect(book.some((o) => o.oid === oid)).toBe(true);
    const r = await rules.createRule(userId, { kind: "when", coin: "BTC", rules: [{ if: [{ price: 101_000 }], then: [{ cancel: t.id }] }], confirm: true });
    expect(r.params.if).toEqual([{ price: 101_000, side: "above" }]);

    await rules.checkRules(start);
    expect(book.some((o) => o.oid === oid)).toBe(true);

    mid = 101_050;
    await rules.checkRules(start + M);
    expect(book.some((o) => o.oid === oid)).toBe(false);
    expect((await store.getTrade(t.id)).status).toBe("cancelled");
    const list = await rules.listRules(userId);
    expect(list.find((x) => x.id === r.id)).toMatchObject({ status: "done", note: "cancelled long 95,000", line: "BTC if up to 101,000 → cancel long 95,000" });
    mid = 100_000;
  });

  it("places a long and a short together, and when one fills pulls the other", async () => {
    const plan = (long: boolean, entry: number, stop: number) => ({ account: ACCOUNT, coin: "BTC", long, entry, stop, target: null, risk: 100 });
    const before = book.length;
    const made = await rules.createWhen(userId, {
      kind: "when",
      coin: "BTC",
      orders: [plan(true, 98_000, 97_000), plan(false, 102_000, 103_000)],
      rules: [
        { if: [{ trade: { order: 0 }, on: "filled" }], then: [{ cancel: { order: 1 } }] },
        { if: [{ trade: { order: 1 }, on: "filled" }], then: [{ cancel: { order: 0 } }] },
      ],
    });
    expect(book.length).toBe(before + 2);
    const [longOrder, shortOrder] = book.slice(-2);
    expect(made).toHaveLength(2);
    // The tracker has not written them yet: the rules wait on the order ids, and nothing fires.
    await rules.checkRules(start + 2 * M);
    expect(book.slice(-2).map((o) => o.oid)).toEqual([longOrder.oid, shortOrder.oid]);
    // The tracker's part: both become waiting trades, then the long fills.
    const { hlPendingKey } = await import("../shared/hyperliquid");
    const write = (o: typeof longOrder, direction: string, entryPrice: number, status: string) =>
      store.createTrade({ symbol: "BTC", direction, size: 0.1, sizeUnit: "base", pointValue: 1, entryPrice, initialStop: direction === "long" ? 97_000 : 103_000, entryTime: new Date().toISOString(), status, account: ACCOUNT, externalId: hlPendingKey(ACCOUNT, o.oid) } as any);
    const longTrade = await write(longOrder, "long", 98_000, "pending");
    const shortTrade = await write(shortOrder, "short", 102_000, "pending");
    await rules.checkRules(start + 3 * M);
    expect(book.some((o) => o.oid === shortOrder.oid)).toBe(true);
    book.splice(book.indexOf(longOrder), 1);
    await store.updateTrade(longTrade.id, { status: "open" } as any);
    await rules.checkRules(start + 4 * M);
    expect(book.some((o) => o.oid === shortOrder.oid)).toBe(false);
    expect((await store.getTrade(shortTrade.id)).status).toBe("cancelled");
    const ended = (await rules.listRules(userId)).filter((x) => made.some((m) => m.id === x.id));
    expect(ended.map((x) => [x.status, x.note])).toEqual([
      ["done", "its condition can no longer happen"],
      ["done", "cancelled short 102,000"],
    ]);
    longTradeId = longTrade.id;
  });

  let longTradeId = 0;
  it("places the order armed for when the long fails, once it fails, and only once", async () => {
    const r = await rules.createRule(userId, { kind: "when", coin: "BTC", rules: [{ if: [{ trade: longTradeId, on: "loss" }], then: [{ place: { account: ACCOUNT, coin: "BTC", long: false, entry: 99_000, stop: 100_000, risk: 100 } }] }], confirm: true });
    const before = book.length;
    await rules.checkRules(start + 5 * M);
    expect(book.length).toBe(before);
    await store.updateTrade(longTradeId, { status: "closed", exitPrice: 97_000, exitTime: new Date().toISOString() } as any);
    await rules.checkRules(start + 6 * M);
    await rules.checkRules(start + 7 * M);
    expect(book.length).toBe(before + 1);
    expect(book.at(-1)).toMatchObject({ side: "A", limitPx: "99000" });
    expect((await rules.listRules(userId)).find((x) => x.id === r.id)).toMatchObject({ status: "done", note: "placed short 99,000 stop 100,000, size 0.1" });
  });

  it("will not arm a rule without the confirm", async () => {
    await expect(rules.createRule(userId, { kind: "fib", coin: "BTC", a: { t: 0, p: 90_000 }, b: { t: 0, p: 100_000 } })).rejects.toThrow();
  });

  let fibId = 0;
  let pegId = 0;
  it("follows the high with the Fib, and re-prices the order pegged to its 0.618 on the venue", async () => {
    const fib = await rules.createRule(userId, { kind: "fib", coin: "BTC", drawingId: "d-test", a: { t: start - 60 * M, p: 90_000 }, b: { t: start - M, p: 100_000 }, follow: true, until: 0.786, alerts: [{ from: 0.382, to: 0.382, text: "first pullback" }], confirm: true });
    fibId = fib.id;
    const peg = await rules.createRule(userId, { kind: "pegged_order", account: ACCOUNT, coin: "BTC", long: true, risk: 100, source: { fib: { fibId, coeff: 0.618 } }, stopOff: 1000, confirm: true });
    pegId = peg.id;
    // Placed once, at the level now: 100,000 − 10,000 × 0.618.
    const placed = book.at(-1)!;
    expect(placed.limitPx).toBe("93820");
    expect(placed.children.find((c) => c.orderType === "Stop Market")!.triggerPx).toBe("92820");
    const { hlPendingKey } = await import("../shared/hyperliquid");
    // The tracker's part: the order becomes a waiting trade.
    await store.createTrade({ symbol: "BTC", direction: "long", size: Number(placed.sz), sizeUnit: "base", pointValue: 1, entryPrice: 93_820, initialStop: 92_820, entryTime: new Date().toISOString(), status: "pending", account: ACCOUNT, externalId: hlPendingKey(ACCOUNT, placed.oid) } as any);

    // A new high in a closed minute: the Fib's high end moves to it, and the order with its level.
    tape.set(start + 12 * M, { h: 101_000, l: 100_500 });
    await rules.checkRules(start + 14 * M);
    const list = await rules.listRules(userId);
    expect(list.find((x) => x.id === fibId)).toMatchObject({ line: "BTC fib ↑ 90,000–101,000 · following" });
    expect(placed.limitPx).toBe("94202");
    expect(placed.children.find((c) => c.orderType === "Stop Market")!.triggerPx).toBe("93202");
    expect(exchanged.at(-1).type).toBe("batchModify");
    const trade = (await store.listTrades()).find((x: any) => x.externalId === hlPendingKey(ACCOUNT, placed.oid));
    expect(trade).toMatchObject({ entryPrice: 94_202, initialStop: 93_202 });
    expect(list.find((x) => x.id === pegId)!.line).toBe("BTC long on 0.618 · 94,202");
  });

  it("tells once when price first comes back to the Fib's level, wherever the Fib is by then", async () => {
    // 0.382 of 90,000 → 101,000 is 96,798.
    tape.set(start + 15 * M, { h: 100_000, l: 96_700 });
    await rules.checkRules(start + 17 * M);
    const alert = (await rules.listRules(userId)).find((x) => x.kind === "fib_alert")!;
    expect(alert).toMatchObject({ status: "done", note: "at 96798" });
  });

  it("leaves the order where it was when the venue refuses a re-price, and stops following it", async () => {
    refuseModify = true;
    tape.set(start + 18 * M, { h: 102_000, l: 101_500 });
    await rules.checkRules(start + 20 * M);
    const placed = book.at(-1)!;
    expect(placed.limitPx).toBe("94202");
    const peg = (await rules.listRules(userId)).find((x) => x.id === pegId)!;
    expect(peg.status).toBe("stopped");
    expect(peg.note).toMatch(/^re-price refused: Hyperliquid refused: Order could not be modified/);
    refuseModify = false;
  });

  it("logs each firing and each venue call", async () => {
    const { db } = await import("../server/storage");
    const { terminalLog } = await import("../shared/schema");
    const { asc, eq } = await import("drizzle-orm");
    // In the order they were written: without it Postgres may hand them back in any order.
    const rows = await db.select().from(terminalLog).where(eq(terminalLog.userId, userId)).orderBy(asc(terminalLog.id));
    const actions = rows.map((r) => r.action);
    for (const a of ["rule-armed", "rule-cancel", "rule-fired", "rule-reprice", "rule-stopped"]) expect(actions).toContain(a);
    expect(rows.filter((r) => r.action === "rule-reprice").map((r) => r.ok)).toEqual([true, false]);
    void log;
  });

  it("stops a Fib's alerts and pegs with it", async () => {
    await rules.stopRule(userId, fibId);
    const live = (await rules.listRules(userId)).filter((x) => x.status === "live");
    expect(live).toEqual([]);
  });

  const pair = () => {
    const plan = (long: boolean, entry: number, stop: number) => ({ account: ACCOUNT, coin: "BTC", long, entry, stop, target: null, risk: 100 });
    return {
      kind: "when" as const,
      coin: "BTC",
      orders: [plan(true, 98_000, 97_000), plan(false, 102_000, 103_000)],
      rules: [{ if: [{ trade: { order: 0 }, on: "filled" as const }], then: [{ cancel: { order: 1 } }] }],
    };
  };

  it("pulls the other order when one filled at once and the journal never wrote it as waiting", async () => {
    const made = await rules.createWhen(userId, pair());
    const [longOrder, shortOrder] = book.slice(-2);
    // The long filled straight away: off the book, in the fills, and no waiting trade under its order id.
    book.splice(book.indexOf(longOrder), 1);
    fills.push(fillOf(longOrder.oid, 98_000, "B"));
    await rules.checkRules(start + 30 * M);
    expect(book.some((o) => o.oid === shortOrder.oid)).toBe(false);
    expect((await rules.listRules(userId)).find((x) => x.id === made[0].id)).toMatchObject({ status: "done", note: "cancelled short 102,000" });
  });

  it("pulls the other order when the filled one's trade was deleted (filled and closed between two passes)", async () => {
    const made = await rules.createWhen(userId, pair());
    const [longOrder, shortOrder] = book.slice(-2);
    const { hlPendingKey } = await import("../shared/hyperliquid");
    const t = await store.createTrade({ symbol: "BTC", direction: "long", size: 0.1, sizeUnit: "base", pointValue: 1, entryPrice: 98_000, initialStop: 97_000, entryTime: new Date().toISOString(), status: "pending", account: ACCOUNT, externalId: hlPendingKey(ACCOUNT, longOrder.oid) } as any);
    await rules.checkRules(start + 31 * M);
    expect(book.some((o) => o.oid === shortOrder.oid)).toBe(true);
    book.splice(book.indexOf(longOrder), 1);
    fills.push(fillOf(longOrder.oid, 98_000, "B"));
    await store.deleteTrade(t.id);
    await rules.checkRules(start + 32 * M);
    expect(book.some((o) => o.oid === shortOrder.oid)).toBe(false);
    expect((await rules.listRules(userId)).find((x) => x.id === made[0].id)?.status).toBe("done");
  });

  it("ends the rule, not the trader's order, when the order it waited on went without a fill", async () => {
    const made = await rules.createWhen(userId, pair());
    const [longOrder, shortOrder] = book.slice(-2);
    book.splice(book.indexOf(longOrder), 1);
    await rules.checkRules(start + 33 * M);
    expect(book.some((o) => o.oid === shortOrder.oid)).toBe(true);
    expect((await rules.listRules(userId)).find((x) => x.id === made[0].id)).toMatchObject({ status: "done", note: "its condition can no longer happen" });
    book.splice(book.indexOf(shortOrder), 1);
  });

  it("says which order of a failed plan was pulled, and which was no longer there to pull", async () => {
    nextEntries.push(null, () => "Insufficient margin.");
    await expect(rules.createWhen(userId, pair())).rejects.toThrow(/Insufficient margin.* 1 order already placed was pulled again\.$/);
    // The first fills before the second is refused: it is not on the book to pull, and that is said.
    nextEntries.push(null, () => (book.pop(), "Insufficient margin."));
    await expect(rules.createWhen(userId, pair())).rejects.toThrow(/Look at the venue: long 98,000 was no longer resting: it may have filled\.$/);
  });

  it("keeps the ends he set while a pass was reading the bars", async () => {
    const fib = await rules.createRule(userId, { kind: "fib", coin: "BTC", drawingId: "d-moved", a: { t: start - 60 * M, p: 90_000 }, b: { t: start - M, p: 100_000 }, follow: true, until: 0.786, alerts: [], confirm: true });
    tape.set(start + 40 * M, { h: 105_000, l: 101_000 });
    duringBars = () => rules.patchFib(userId, fib.id, { a: { t: start - 50 * M, p: 95_000 }, follow: false });
    await rules.checkRules(start + 42 * M);
    expect(duringBars).toBeNull();
    const kept = (await rules.listRules(userId)).find((x) => x.id === fib.id)!;
    expect((kept.state as any).a.p).toBe(95_000);
    expect((kept.state as any).b.p).toBe(100_000);
    await rules.stopRule(userId, fib.id);
  });

  it("does not set off an alert added to a held Fib on price from before it", async () => {
    const T = start + 60 * M;
    vi.useFakeTimers({ toFake: ["Date"], now: T });
    try {
      mid = 100_000;
      const fib = await rules.createRule(userId, { kind: "fib", coin: "BTC", a: { t: T - 60 * M, p: 90_000 }, b: { t: T - M, p: 100_000 }, follow: false, until: 0.786, alerts: [], confirm: true });
      // Two minutes on price is at the level (0.382: 96,180) and back; half an hour on he adds the alert there.
      tape.set(T + 2 * M, { h: 100_000, l: 95_000 });
      vi.setSystemTime(T + 30 * M + 5_000);
      const alert = await rules.createRule(userId, { kind: "fib_alert", fibId: fib.id, from: 0.382, to: 0.382, text: "", confirm: true });
      const status = async () => (await rules.listRules(userId)).find((x) => x.id === alert.id)!.status;
      await rules.checkRules(T + 30 * M + 15_000);
      expect(await status()).toBe("live");
      tape.set(T + 31 * M, { h: 100_000, l: 96_000 });
      await rules.checkRules(T + 32 * M);
      expect(await status()).toBe("done");
      await rules.stopRule(userId, fib.id);
    } finally {
      tape.delete(T + 2 * M);
      tape.delete(T + 31 * M);
      vi.useRealTimers();
    }
  });

  it("refuses a plan that cannot be armed before a single order goes out", async () => {
    const before = book.length;
    const sent = exchanged.length;
    await expect(rules.createWhen(userId, { ...pair(), rules: [{ if: [{ at: new Date(Date.now() - 60_000).toISOString() }], then: [{ cancel: { order: 1 } }] }] })).rejects.toThrow(/already passed/);
    await expect(rules.createWhen(userId, { ...pair(), rules: [{ if: [{ trade: 999_999_999, on: "filled" }], then: [{ cancel: { order: 1 } }] }] })).rejects.toThrow(/No such trade/);
    expect(book.length).toBe(before);
    expect(exchanged.length).toBe(sent);
  });

  it("does not fire a rule he stopped", async () => {
    const made = await rules.createWhen(userId, { kind: "when", coin: "BTC", orders: [], rules: [{ if: [{ price: 110_000 }], then: [{ place: { account: ACCOUNT, coin: "BTC", long: false, entry: 111_000, stop: 112_000, risk: 100 } }] }] });
    await rules.stopRule(userId, made[0].id);
    const before = book.length;
    mid = 110_500;
    await rules.checkRules(start + 34 * M);
    mid = 100_000;
    expect(book.length).toBe(before);
    expect((await rules.listRules(userId)).find((x) => x.id === made[0].id)?.status).toBe("stopped");
  });

  it("places an order at the level of a Fib as of now, with the wick its last pass has not read", async () => {
    const T = start + 50 * M;
    tape.clear();
    vi.useFakeTimers({ toFake: ["Date"], now: T });
    try {
      mid = 100_000;
      const fib = await rules.createRule(userId, { kind: "fib", coin: "BTC", a: { t: T - 60 * M, p: 90_000 }, b: { t: T - M, p: 100_000 }, follow: true, until: 0.786, alerts: [], confirm: true });
      vi.setSystemTime(T + M + 1_000);
      await rules.checkRules();
      // Up to 102,000 and back between two passes, in the minute whose bars were read a moment ago.
      tape.set(T + M, { h: 102_000, l: 100_000 });
      vi.setSystemTime(T + M + 50_000);
      const peg = await rules.createRule(userId, { kind: "pegged_order", account: ACCOUNT, coin: "BTC", long: true, risk: 100, source: { fib: { fibId: fib.id, coeff: 0.618 } }, stopOff: 1000, confirm: true });
      // 102,000 − 12,000 × 0.618.
      expect(book.at(-1)!.limitPx).toBe("94584");
      const sent = exchanged.length;
      // The pass after it reads the same bars, and leaves the order where it is.
      await rules.checkRules();
      expect(exchanged.length).toBe(sent);
      expect(((await rules.listRules(userId)).find((x) => x.id === fib.id)!.state as any).b.p).toBe(102_000);
      await rules.stopRule(userId, peg.id).catch(() => {});
      await rules.stopRule(userId, fib.id);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("with the venue's stream", () => {
    const T = start + 80 * M;
    let ws: { readyState: number; emit: (ev: string, ...a: any[]) => void };
    const frame = (t: number, h: number, l: number) => ws.emit("message", JSON.stringify({ channel: "candle", data: { t, T: t + M - 1, s: "BTC", i: "1m", o: `${l}`, c: `${l}`, h: `${h}`, l: `${l}`, v: "1", n: 1 } }));
    const pass = async (at: number) => {
      vi.setSystemTime(at);
      barReads = 0;
      await rules.checkRules();
      return barReads;
    };
    /** A held Fib from 90,000 to 100,000 with an alert at 0.5 (95,000), read once since the stream began. */
    const watched = async (follow = false, alerts = [{ from: 0.5, to: 0.5 }], end = T - M) => {
      vi.useFakeTimers({ toFake: ["Date"], now: T });
      tape.clear();
      mid = 99_000;
      const { startHlSocket } = await import("../server/hl-socket");
      (await import("../server/bar-store")).forgetBars();
      startHlSocket(() => {
        const on: Record<string, ((...a: any[]) => void)[]> = {};
        const s = { readyState: 0, on: (ev: string, fn: any) => void (on[ev] ??= []).push(fn), send() {}, close() {}, emit: (ev: string, ...a: any[]) => on[ev]?.forEach((f) => f(...a)) };
        return (ws = s);
      });
      const fib = await rules.createRule(userId, { kind: "fib", coin: "BTC", a: { t: T - 60 * M, p: 90_000 }, b: { t: end, p: 100_000 }, follow, until: 0.786, alerts, confirm: true });
      await pass(T + M + 1_000);
      vi.setSystemTime(T + M + 2_000);
      ws.readyState = 1;
      ws.emit("open");
      frame(T + M, 99_000, 99_000);
      expect(await pass(T + M + 20_000)).toBe(1);
      const alert = async () => (await rules.listRules(userId)).filter((x) => x.kind === "fib_alert" && (x.params as any).fibId === fib.id)[0];
      return { fib, alert };
    };
    afterEach(async () => {
      for (const x of await rules.listRules(userId)) if (x.kind === "fib" && x.status === "live") await rules.stopRule(userId, x.id);
      (await import("../server/hl-socket")).stopHlSocket();
      (await import("../server/bar-store")).forgetBars();
      mid = 100_000;
      vi.useRealTimers();
    });

    it("asks the venue nothing for an alert while the stream runs, and tells of a wick between two passes", async () => {
      const { alert } = await watched();
      frame(T + 2 * M, 99_000, 99_000);
      expect(await pass(T + 2 * M + 5_000)).toBe(0);
      expect(await pass(T + 2 * M + 20_000)).toBe(0);
      expect((await alert()).status).toBe("live");
      frame(T + 2 * M, 99_000, 94_900);
      expect(await pass(T + 2 * M + 35_000)).toBe(0);
      expect(await alert()).toMatchObject({ status: "done", note: "at 95000" });
    });

    it("counts the last trades of a minute that reach the server after a pass has seen the minute end", async () => {
      const { alert } = await watched();
      frame(T + 2 * M, 99_000, 99_000);
      await pass(T + 2 * M + 45_000);
      await pass(T + 3 * M + 50);
      expect((await alert()).status).toBe("live");
      frame(T + 2 * M, 99_000, 94_900);
      frame(T + 3 * M, 99_000, 99_000);
      await pass(T + 3 * M + 15_050);
      expect((await alert()).status).toBe("done");
    });

    it("does not take the low of a minute before a new high for price coming back from it", async () => {
      const { fib, alert } = await watched(true);
      // Down to 95,300, above the level at 95,000; a minute later the high lifts the level to 95,500.
      frame(T + 2 * M, 99_000, 95_300);
      await pass(T + 2 * M + 45_000);
      frame(T + 3 * M, 101_000, 99_000);
      mid = 100_500;
      await pass(T + 3 * M + 5_000);
      await pass(T + 3 * M + 20_000);
      await pass(T + 3 * M + 35_000);
      expect(((await rules.listRules(userId)).find((x) => x.id === fib.id)!.state as any).b.p).toBe(101_000);
      expect((await alert()).status).toBe("live");
      frame(T + 3 * M, 101_000, 95_400);
      await pass(T + 3 * M + 50_000);
      expect(await alert()).toMatchObject({ status: "done", note: "at 95500" });
    });

    it.each([false, true])("tells of a level under a far end drawn to the right of the last candle (following: %s)", async (follow) => {
      const { alert } = await watched(follow, undefined, T + 600 * M);
      frame(T + 2 * M, 99_000, 99_000);
      await pass(T + 2 * M + 5_000);
      // In a minute already read once, while it is still forming.
      frame(T + 2 * M, 99_000, 94_900);
      await pass(T + 2 * M + 20_000);
      expect((await alert()).status).toBe("done");
    });

    it("still tells of a touch in a minute no pass has had, though price has moved the far end since", async () => {
      const { alert } = await watched(true);
      frame(T + 2 * M, 99_000, 99_000);
      await pass(T + 2 * M + 5_000);
      // Three minutes of bars missed, with the touch in the first, while the price alone moved the end.
      ws.readyState = 3;
      ws.emit("close");
      tape.set(T + 3 * M, { h: 99_000, l: 94_000 });
      failBars = true;
      mid = 100_500;
      await pass(T + 5 * M + 5_000);
      failBars = false;
      await pass(T + 5 * M + 20_000);
      expect((await alert()).status).toBe("done");
    });

    it("asks the venue nothing for a Fib that only follows, and still moves its end", async () => {
      const { fib } = await watched(true, []);
      let asked = 0;
      for (let i = 2; i < 5; i++) {
        frame(T + i * M, 100_000 + i * 100, 99_000);
        for (const s of [5, 20, 35, 50]) asked += await pass(T + i * M + s * 1_000);
      }
      expect(asked).toBe(0);
      expect(((await rules.listRules(userId)).find((x) => x.id === fib.id)!.state as any).b.p).toBe(100_400);
    });

    it("asks again as soon as the stream breaks, and hears of what happened meanwhile", async () => {
      const { alert } = await watched();
      frame(T + 2 * M, 99_000, 99_000);
      expect(await pass(T + 2 * M + 5_000)).toBe(0);
      ws.readyState = 3;
      ws.emit("close");
      tape.set(T + 2 * M, { h: 99_000, l: 94_900 });
      expect(await pass(T + 2 * M + 20_000)).toBe(1);
      expect((await alert()).status).toBe("done");
    });

    it("still asks the venue itself, every pass, for a Fib an order hangs on", async () => {
      const { fib } = await watched();
      const peg = await rules.createRule(userId, { kind: "pegged_order", account: ACCOUNT, coin: "BTC", long: true, risk: 100, source: { fib: { fibId: fib.id, coeff: 0.618 } }, stopOff: 1000, confirm: true });
      frame(T + 2 * M, 99_000, 99_000);
      expect(await pass(T + 2 * M + 5_000)).toBe(1);
      expect(await pass(T + 2 * M + 20_000)).toBe(1);
      // And a minute it has read from the venue is final once it has ended.
      await pass(T + 3 * M + 1_000);
      expect(((await rules.listRules(userId)).find((x) => x.id === fib.id)!.state as any).through).toBe(T + 2 * M);
      await rules.stopRule(userId, peg.id);
    });
  });

  afterAll(async () => {
    tape.clear();
  });
});
