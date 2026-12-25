import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";

/**
 * What a following Fib writes to the terminal log: a turn that ended an alert or a pegged order is there, one with
 * nothing on it is not. A Fib can turn thousands of times a day, and the page reads only the newest hundred rows.
 * A stub venue (one-minute bars flat at the mid) and a real database.
 */
const DB = process.env.DATABASE_URL;
const M = 60_000;
const told: string[] = [];
vi.mock("../server/telegram", async (original) => ({
  ...(await original<typeof import("../server/telegram")>()),
  tellOwner: async (_userId: number, text: string) => {
    told.push(text);
    return true;
  },
}));

let mid = 100_000;
let venue: Server;
const startVenue = () =>
  new Promise<string>((ready) => {
    venue = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const b = JSON.parse(body || "{}");
        const out: any[] = [];
        if (b.type === "candleSnapshot") {
          const p = String(mid);
          for (let t = Math.ceil(b.req.startTime / M) * M; t <= b.req.endTime; t += M) out.push({ t, T: t + M - 1, s: "BTC", i: "1m", o: p, c: p, h: p, l: p, v: "1", n: 1 });
        }
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify(b.type === "allMids" ? { BTC: String(mid) } : out));
      });
    });
    venue.listen(0, "127.0.0.1", () => ready(`http://127.0.0.1:${(venue.address() as any).port}`));
  });

describe.skipIf(!DB)("what a Fib's turn writes to the terminal log", () => {
  let userId = 0;
  let store: any;
  let rules: typeof import("../server/terminal-rules");
  let now = Math.ceil(Date.now() / M) * M + 2 * M;
  const pass = (price: number) => {
    mid = price;
    now += M;
    return rules.checkRules(now);
  };

  beforeAll(async () => {
    process.env.HYPERLIQUID_BASE = await startVenue();
    const { initSchema, accounts, storageFor } = await import("../server/storage");
    await initSchema();
    const name = `fib-log-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    userId = (await accounts.create({ googleSub: name, email: `${name}@x.test` })).id;
    store = storageFor(userId);
    rules = await import("../server/terminal-rules");
  });
  afterAll(() => void venue?.close());

  let fibId = 0;
  const arm = async (alerts: { from: number; to: number }[] = []) => {
    mid = 100_000;
    // 0.382 of 90,000 → 100,000 is 96,180.
    fibId = (await rules.createRule(userId, { kind: "fib", coin: "BTC", a: { t: now - 60 * M, p: 90_000 }, b: { t: now - M, p: 100_000 }, follow: true, until: 0.382, alerts, confirm: true })).id;
  };
  const one = async (id: number) => (await rules.listRules(userId)).find((r) => r.id === id)!;
  /** What was written since the rules were armed, oldest first. */
  const written = async (after: number) => ((await store.listTerminalLog(200)) as any[]).filter((r) => r.id > after).reverse().map((r) => [r.action, r.response]);
  const newest = async () => ((await store.listTerminalLog(1)) as any[])[0].id as number;

  beforeEach(async () => {
    if (fibId) await rules.stopRule(userId, fibId);
    told.length = 0;
  });

  it("writes nothing for a turn with nothing on the Fib, and keeps its state", async () => {
    await arm();
    const after = await newest();
    await pass(96_000);
    expect(await written(after)).toEqual([]);
    // Turned: from the high it followed, now following the lows.
    expect((await one(fibId)).state).toMatchObject({ a: { p: 100_000 }, b: { p: 96_000 }, following: true, retraced: { p: 96_180 } });
    expect(told).toEqual([]);
  });

  it("writes the turn and the ending of an alert it ended", async () => {
    await arm([{ from: 0.786, to: 0.786 }]);
    const after = await newest();
    await pass(96_000);
    const turn = [
      ["rule-fired", "retraced to 0.382 at 96180"],
      ["rule-fired", "turned: from 100000, following the lows"],
      ["rule-ended", "the fib turned"],
    ];
    expect(await written(after)).toEqual(turn);
    // Nothing is left on it: the next turn is not written.
    await pass(98_000);
    expect((await one(fibId)).state.a.p).toBe(96_000);
    expect(await written(after)).toEqual(turn);
  });

  it("writes the turn once when it ended an alert and a pegged order, and tells the owner of the order", async () => {
    await arm([{ from: 0.786, to: 0.786 }]);
    const { db } = await import("../server/storage");
    const { terminalRules } = await import("../shared/schema");
    const at = new Date().toISOString();
    const params = { account: "test", long: true, risk: 100, source: { fib: { fibId, coeff: 0.618 } }, stopOff: 1000 };
    const [peg] = await db.insert(terminalRules).values({ userId, kind: "pegged_order", coin: "BTC", params: JSON.stringify(params), state: "{}", status: "live", createdAt: at, armedAt: at } as any).returning();
    const after = await newest();
    await pass(96_000);
    expect((await written(after)).map(([action]) => action)).toEqual(["rule-fired", "rule-fired", "rule-ended", "rule-ended"]);
    expect(await one(peg.id)).toMatchObject({ status: "done", note: "the fib turned" });
    expect(told).toEqual(["BTC: the fib turned, so the order pegged to it stopped following. It stays at its price."]);
  });

  it("keeps a real trade change in the newest hundred rows, however often the Fib turns", async () => {
    await arm();
    await store.logTerminal({ at: new Date().toISOString(), account: "test", action: "trade-changed", tradeId: null, request: "{}", response: null, ok: true });
    let turns = 0;
    let from = (await one(fibId)).state.a.p;
    for (let i = 0; i < 60; i++) {
      await pass(i % 2 ? 98_000 : 96_000);
      const a = (await one(fibId)).state.a.p;
      if (a !== from) turns++;
      from = a;
    }
    expect(turns).toBe(60);
    expect(((await store.listTerminalLog(100)) as any[]).map((r) => r.action)).toContain("trade-changed");
  });
});
