import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";

/**
 * What a following Fib writes to the terminal log: that price went past its start, once. A retrace writes nothing:
 * price can cross a level thousands of times a day, and the page reads only the newest hundred rows.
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

describe.skipIf(!DB)("what a following Fib writes to the terminal log", () => {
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

  it("writes nothing for a retrace, and keeps the Fib, its deeper alert and its pegged order", async () => {
    await arm([{ from: 0.786, to: 0.786 }]);
    const { db } = await import("../server/storage");
    const { terminalRules } = await import("../shared/schema");
    const at = new Date().toISOString();
    const params = { account: "test", long: true, risk: 100, source: { fib: { fibId, coeff: 0.618 } }, stopOff: 1000 };
    const [peg] = await db.insert(terminalRules).values({ userId, kind: "pegged_order", coin: "BTC", params: JSON.stringify(params), state: "{}", status: "live", createdAt: at, armedAt: at } as any).returning();
    const alert = (await rules.listRules(userId)).find((r) => r.kind === "fib_alert" && r.status === "live")!;
    const after = await newest();
    for (let i = 0; i < 6; i++) await pass(i % 2 ? 98_000 : 96_000);
    expect(await written(after)).toEqual([]);
    expect((await one(fibId)).state).toMatchObject({ a: { p: 90_000 }, b: { p: 100_000 }, following: true });
    expect((await one(peg.id)).status).toBe("live");
    // 0.786 is at 92,140.
    await pass(92_000);
    expect((await one(alert.id)).status).toBe("done");
    expect(told).toHaveLength(1);
  });

  it("writes once that price went past the start, and holds the Fib there", async () => {
    await arm();
    const after = await newest();
    await pass(89_000);
    await pass(101_000);
    await pass(89_000);
    expect(await written(after)).toEqual([["rule-fired", "price went past its start at 90000: held"]]);
    const f = await one(fibId);
    expect(f.state).toMatchObject({ a: { p: 90_000 }, b: { p: 100_000 }, following: false });
    expect(f.line).toContain("broken");
  });
});
